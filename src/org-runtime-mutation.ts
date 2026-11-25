/**
 * Organization runtime invalidation (P3).
 *
 * An organization mutation (member role, role grants, registered capabilities,
 * profile run identity) can change the effective capability set of warm
 * Runners. The affected set is decided by the *identity hash* the runtime would
 * actually use: every candidate session is resolved twice — once with the
 * persisted facts and once with the facts the commit will leave behind — and
 * only a changed hash (or a newly unresolvable actor) stops its Runner.
 *
 * The commit runs between the two stop passes of
 * `quiesceWorkspaceRunnersAroundCommit`, so parked messages/tasks cannot start
 * with the old capabilities. A failed post-commit teardown installs the
 * persistent runtime-safety gate (fail-closed).
 */
import {
  getAllRegisteredGroups,
  getAgentProfileForWorkspace,
  getJidsByFolder,
  getOrgStore,
  listAgentsByFolder,
  readResourceOrgId,
} from './db.js';
import {
  quiesceWorkspaceRunnersAroundCommit,
  resolveEffectiveAgentProfile,
  type WorkspaceRuntimeQuiesceTarget,
} from './agent-profile-runtime.js';
import {
  applyOrgCapabilityFacts,
  loadOrgCapabilityCatalogue,
  type OrgCapabilityActorRole,
  type OrgCapabilityCatalogue,
} from './org-effective-capabilities.js';
import type { OrgRole } from './org-store.js';
import { getWebDeps } from './web-context.js';
import { logger } from './logger.js';
import type { AgentProfile, AgentProfileRunAs } from './types.js';

export interface OrgRuntimeFactOverrides {
  /** Active registered refs the commit will leave behind. */
  registeredRefs?: readonly string[];
  /** Role facts after the commit (version and grants), keyed by role id. */
  roles?: ReadonlyMap<string, { version: number; grants: readonly string[] }>;
  /**
   * Member role after the commit keyed by user id. `null` means the member is
   * removed or inactive, so a member run has no resolvable actor.
   */
  members?: ReadonlyMap<string, { roleId: string } | null>;
  /** Profile run facts after the commit keyed by profile id. */
  profiles?: ReadonlyMap<
    string,
    { runAs: AgentProfileRunAs; serviceGrants: readonly string[] }
  >;
}

interface OrgSessionCandidate {
  folder: string;
  /** Canonical key for dedupe and logging. */
  primaryJid: string;
  /**
   * Every queue key that runs this session. A workspace's main session runs
   * once per registered JID of the folder (web plus each IM group), not only
   * the `web:` one.
   */
  runtimeJids: string[];
  profile: AgentProfile;
  /** Creator for member runs; the role is resolved from this user. */
  actorUserId: string | null;
}

interface OrgFactView {
  registeredRefs: readonly string[];
  memberRole(userId: string): OrgRole | null;
  profileRun(profile: AgentProfile): {
    runAs: AgentProfileRunAs;
    grants: readonly string[];
  };
}

type CandidateResolution =
  | { kind: 'resolved'; hash: string }
  | { kind: 'no_profile' }
  | { kind: 'no_actor' };

function listOrgSessionCandidates(orgId: string): OrgSessionCandidate[] {
  const groups = getAllRegisteredGroups([orgId]);
  const workspaceJidByFolder = new Map<string, string>();
  const ownerByFolder = new Map<string, string | null>();
  for (const [jid, group] of Object.entries(groups)) {
    if (!jid.startsWith('web:')) continue;
    if (!workspaceJidByFolder.has(group.folder)) {
      workspaceJidByFolder.set(group.folder, jid);
      ownerByFolder.set(group.folder, group.created_by ?? null);
    }
  }

  const candidates: OrgSessionCandidate[] = [];
  for (const [folder, workspaceJid] of workspaceJidByFolder) {
    const ownerUserId = ownerByFolder.get(folder) ?? null;
    const mainProfile = getAgentProfileForWorkspace(folder, ownerUserId);
    if (mainProfile) {
      // Each registered JID of the folder owns a main-session Runner. IM group
      // siblings (feishu:/telegram:/...) must be stopped together with the web
      // JID; only agent virtual JIDs are excluded so that unaffected sessions
      // in the same workspace keep their warm Runner.
      const runtimeJids = Array.from(
        new Set(
          getJidsByFolder(folder).filter((jid) => !jid.includes('#agent:')),
        ),
      );
      if (!runtimeJids.includes(workspaceJid))
        runtimeJids.unshift(workspaceJid);
      candidates.push({
        folder,
        primaryJid: workspaceJid,
        runtimeJids,
        profile: mainProfile,
        actorUserId: null,
      });
    }
    for (const agent of listAgentsByFolder(folder)) {
      // SDK task projections share their parent runner; only conversation and
      // spawn sessions own a separate `{chatJid}#agent:{id}` runtime.
      if (agent.kind !== 'conversation' && agent.kind !== 'spawn') continue;
      const profile = getAgentProfileForWorkspace(
        folder,
        ownerUserId,
        agent.id,
      );
      if (!profile) continue;
      const runtimeJid = `${agent.chat_jid}#agent:${agent.id}`;
      candidates.push({
        folder,
        primaryJid: runtimeJid,
        runtimeJids: [runtimeJid],
        profile,
        actorUserId: agent.created_by ?? null,
      });
    }
  }
  return candidates;
}

function withRoleOverrides(
  role: OrgRole,
  overrides: OrgRuntimeFactOverrides,
): OrgRole {
  const roleOverride = overrides.roles?.get(role.id);
  return roleOverride
    ? {
        ...role,
        version: roleOverride.version,
        capability_grants: [...roleOverride.grants],
      }
    : role;
}

function beforeFacts(orgId: string): OrgFactView {
  const store = getOrgStore();
  return {
    registeredRefs: store
      .listActiveOrgCapabilities(orgId)
      .map((capability) => capability.ref),
    memberRole: (userId) => store.getActiveMemberRole(orgId, userId) ?? null,
    profileRun: (profile) => ({
      runAs: profile.run_as,
      grants: profile.service_grants,
    }),
  };
}

function afterFacts(
  orgId: string,
  overrides: OrgRuntimeFactOverrides,
  before: OrgFactView,
): OrgFactView {
  const store = getOrgStore();
  return {
    registeredRefs: overrides.registeredRefs ?? before.registeredRefs,
    memberRole: (userId) => {
      if (overrides.members?.has(userId)) {
        const member = overrides.members.get(userId);
        if (!member) return null;
        const role = store.getOrgRole(orgId, member.roleId);
        return role ? withRoleOverrides(role, overrides) : null;
      }
      const role = store.getActiveMemberRole(orgId, userId);
      return role ? withRoleOverrides(role, overrides) : null;
    },
    profileRun: (profile) => {
      const override = overrides.profiles?.get(profile.id);
      return override
        ? { runAs: override.runAs, grants: override.serviceGrants }
        : { runAs: profile.run_as, grants: profile.service_grants };
    },
  };
}

function resolveCandidate(
  candidate: OrgSessionCandidate,
  orgId: string,
  facts: OrgFactView,
  catalogue: OrgCapabilityCatalogue,
): CandidateResolution {
  const effective = resolveEffectiveAgentProfile(candidate.profile);
  if (!effective) return { kind: 'no_profile' };
  const run = facts.profileRun(effective);
  let actorRole: OrgCapabilityActorRole | null = null;
  let grants: readonly string[] = run.grants;
  if (run.runAs === 'member') {
    if (!candidate.actorUserId) return { kind: 'no_actor' };
    const role = facts.memberRole(candidate.actorUserId);
    if (!role) return { kind: 'no_actor' };
    actorRole = { key: role.key, name: role.name, version: role.version };
    grants = role.capability_grants;
  }
  const resolved = applyOrgCapabilityFacts({
    effectiveProfile:
      run.runAs === effective.run_as
        ? effective
        : { ...effective, run_as: run.runAs },
    orgId,
    registeredRefs: facts.registeredRefs,
    grants,
    actorRole,
    catalogue,
  });
  return { kind: 'resolved', hash: resolved.profile.identity_hash };
}

function identityChanged(
  before: CandidateResolution,
  after: CandidateResolution,
): boolean {
  if (before.kind === 'no_profile' && after.kind === 'no_profile') return false;
  if (before.kind === 'no_profile' || after.kind === 'no_profile') return true;
  const beforeMissingActor = before.kind === 'no_actor';
  const afterMissingActor = after.kind === 'no_actor';
  if (beforeMissingActor && afterMissingActor) return false;
  if (beforeMissingActor || afterMissingActor) return true;
  return before.hash !== after.hash;
}

function runtimeTarget(
  candidate: OrgSessionCandidate,
): WorkspaceRuntimeQuiesceTarget {
  return {
    folder: candidate.folder,
    primaryJid: candidate.primaryJid,
    runtimeJids: candidate.runtimeJids,
  };
}

/** Every candidate session runtime owned by the organization. */
function listOrgSessionTargets(orgId: string): WorkspaceRuntimeQuiesceTarget[] {
  const targets = new Map<string, WorkspaceRuntimeQuiesceTarget>();
  for (const candidate of listOrgSessionCandidates(orgId)) {
    if (readResourceOrgId('profile', candidate.profile.id) !== orgId) continue;
    targets.set(candidate.primaryJid, runtimeTarget(candidate));
  }
  return Array.from(targets.values());
}

/**
 * Candidate sessions whose effective identity hash changes under the planned
 * mutation, expressed as exact runtime-JID quiesce targets.
 */
export function listOrgRuntimeMutationTargets(
  orgId: string,
  overrides: OrgRuntimeFactOverrides,
): WorkspaceRuntimeQuiesceTarget[] {
  const organization = getOrgStore().getOrganization(orgId);
  if (!organization) return [];
  const before = beforeFacts(orgId);
  const after = afterFacts(orgId, overrides, before);
  const catalogue = loadOrgCapabilityCatalogue(organization.owner_user_id);

  const targets = new Map<string, WorkspaceRuntimeQuiesceTarget>();
  for (const candidate of listOrgSessionCandidates(orgId)) {
    if (readResourceOrgId('profile', candidate.profile.id) !== orgId) continue;
    const previous = resolveCandidate(candidate, orgId, before, catalogue);
    const next = resolveCandidate(candidate, orgId, after, catalogue);
    if (!identityChanged(previous, next)) continue;
    targets.set(candidate.primaryJid, runtimeTarget(candidate));
  }
  return Array.from(targets.values());
}

/**
 * Runtimes still behind a persistent safety gate from an earlier failed
 * post-commit cleanup. A retried mutation usually changes nothing any more, so
 * they must be found by gate state rather than by hash difference.
 */
function blockedOrgRuntimeTargets(
  orgId: string,
): WorkspaceRuntimeQuiesceTarget[] {
  const deps = getWebDeps();
  if (!deps) return [];
  return listOrgSessionTargets(orgId).filter((target) =>
    (target.runtimeJids ?? []).some(
      (jid) => deps.queue.isGroupRuntimeSafetyBlocked?.(jid) ?? false,
    ),
  );
}

/** Quiesce targets for one session whose AgentProfile selection changed. */
export function sessionProfileRuntimeTarget(agent: {
  id: string;
  chat_jid: string;
  group_folder: string;
}): WorkspaceRuntimeQuiesceTarget {
  const runtimeJid = `${agent.chat_jid}#agent:${agent.id}`;
  return {
    folder: agent.group_folder,
    primaryJid: runtimeJid,
    runtimeJids: [runtimeJid],
  };
}

/** Stop, commit, stop again and release parked work for an explicit target set. */
export async function mutateOrgRuntimeTargetsAroundQuiesce<T>(
  targets: WorkspaceRuntimeQuiesceTarget[],
  reason: string,
  commit: () => Promise<T> | T,
): Promise<{ value: T; invalidatedRuntimeJids: number }> {
  const deps = getWebDeps();
  if (!deps || targets.length === 0) {
    return { value: await commit(), invalidatedRuntimeJids: 0 };
  }
  const result = await quiesceWorkspaceRunnersAroundCommit(
    deps,
    targets,
    {
      reason,
      onPostCommitFailure: (runtimeJids) =>
        deps.queue.blockGroupsForRuntimeSafety?.(
          runtimeJids,
          `${reason}: post-commit runtime cleanup failed`,
        ),
    },
    commit,
  );
  deps.queue.unblockGroupsForRuntimeSafety?.(result.runtimeJids);
  return {
    value: result.value,
    invalidatedRuntimeJids: result.runtimeJids.length,
  };
}

/** Work out the affected sessions, then quiesce them around the commit. */
export async function mutateOrgAroundRuntimeQuiesce<T>(
  orgId: string,
  overrides: OrgRuntimeFactOverrides,
  reason: string,
  commit: () => Promise<T> | T,
): Promise<{ value: T; invalidatedRuntimeJids: number }> {
  // A retry after a failed post-commit cleanup must release the gates left by
  // the earlier attempt even though the requested facts no longer change.
  const blocked = blockedOrgRuntimeTargets(orgId);
  const targets = [
    ...listOrgRuntimeMutationTargets(orgId, overrides),
    ...blocked,
  ];
  if (blocked.length > 0) {
    logger.info(
      { orgId, reason, blocked: blocked.length },
      'Retrying pending organization runtime cleanup',
    );
  }
  return mutateOrgRuntimeTargetsAroundQuiesce(targets, reason, commit);
}

/** Repair a persistent runtime-safety gate left by a failed post-commit pass. */
export async function repairOrgRuntimeSafetyBlock(
  orgId: string,
  reason: string,
): Promise<number> {
  const deps = getWebDeps();
  if (!deps) return 0;
  const targets = blockedOrgRuntimeTargets(orgId);
  if (targets.length === 0) return 0;
  logger.info({ orgId, reason }, 'Repairing organization runtime safety block');
  return (
    await mutateOrgRuntimeTargetsAroundQuiesce(
      targets,
      `${reason}: retrying pending runtime cleanup`,
      () => undefined,
    )
  ).invalidatedRuntimeJids;
}
