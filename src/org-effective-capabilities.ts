/**
 * Organization-level capability ceiling.
 *
 * Runs *after* `resolveEffectiveAgentProfile()` (the platform layer). It
 * intersects the platform-effective selection with what the organization has
 * registered and what the run identity was granted:
 *
 *   effective = platformCeiling(profile)
 *             ∩ orgCeiling(org)                    // registered, active, per kind
 *             ∩ (service ? profile.service_grants : actor.role grants)
 *
 * Only kinds the organization registered at least one active capability for
 * are managed. With no registration at all this function returns the profile
 * untouched: same runtime policy, same identity hash, same ContainerInput.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  bindCommerceAgentPlatformIdentityHash,
  resolveEffectiveAgentProfile,
} from './agent-profile-runtime.js';
import { DATA_DIR } from './config.js';
import {
  computeAgentProfileIdentityHash,
  getAgent,
  getOrgMemberImIdentity,
  getOrgStore,
  getUserById,
  readResourceOrgId,
} from './db.js';
import {
  capabilityGrantCovers,
  normalizeCapabilityGrantList,
  orgCapabilityRefToSdkToolName,
  parseOrgCapabilityRef,
  type OrgManagedKind,
} from './org-capability-refs.js';
import { getEffectiveExternalDir } from './runtime-config.js';
import {
  loadManagedMcpLayers,
  parseManagedMcpReference,
  type ManagedMcpScope,
} from './mcp-utils.js';
import type {
  AgentProfile,
  AgentProfileRunAs,
  AgentProfileRuntimePolicy,
} from './types.js';

export interface OrgCapabilityActorRole {
  key: string;
  name: string;
  version: number;
}

export interface OrgCapabilityCatalogue {
  skills: string[];
  hostSkills: string[];
  mcp: Array<{ scope: ManagedMcpScope; id: string }>;
}

export type OrgCapabilityBlockReason = 'org_not_registered' | 'not_granted';

export interface BlockedOrgCapability {
  ref: string;
  kind: 'skill' | 'host_skill' | 'mcp_server' | 'mcp_tool';
  reason: OrgCapabilityBlockReason;
  scope?: ManagedMcpScope;
  id?: string;
  toolName?: string;
}

export interface OrgEffectiveCapabilities {
  /** True when at least one capability kind is managed by the organization. */
  active: boolean;
  managedKinds: OrgManagedKind[];
  runAs: AgentProfileRunAs;
  /** Platform policy with managed Skill selections filtered. MCP mode is kept. */
  resolvedPolicy: AgentProfileRuntimePolicy;
  /**
   * Managed MCP servers the run may mount. `null` means MCP is not managed and
   * the platform resolution applies unchanged.
   */
  managedMcpServers: { system: string[]; user: string[] } | null;
  blocked: BlockedOrgCapability[];
  /** SDK tool names (`mcp__<server>__<tool>`) the runner must disallow. */
  disallowedTools: string[];
  grantedRefs: string[];
  actorRole: OrgCapabilityActorRole | null;
}

export class OrgCapabilityActorError extends Error {
  constructor(message = 'This Agent requires an organization member identity') {
    super(message);
    this.name = 'OrgCapabilityActorError';
  }
}

export class OrgCapabilityConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OrgCapabilityConfigError';
  }
}

function listDirectoryIds(root: string): string[] {
  try {
    return fs
      .readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

function ownerCanUseAdminOnlySystemMcp(ownerUserId: string): boolean {
  const owner = getUserById(ownerUserId);
  return owner?.role === 'admin' && owner.status === 'active';
}

export function loadOrgCapabilityCatalogue(
  ownerUserId: string,
): OrgCapabilityCatalogue {
  const managedMcp = loadManagedMcpLayers(ownerUserId, {
    allowAdminOnlySystemMcp: ownerCanUseAdminOnlySystemMcp(ownerUserId),
  });
  return {
    skills: listDirectoryIds(path.join(DATA_DIR, 'skills', ownerUserId)),
    hostSkills: listDirectoryIds(
      path.join(getEffectiveExternalDir(), 'skills'),
    ),
    mcp: [
      ...Object.keys(managedMcp.system).map((id) => ({
        scope: 'system' as const,
        id,
      })),
      ...Object.keys(managedMcp.user).map((id) => ({
        scope: 'user' as const,
        id,
      })),
    ],
  };
}

function policyRefForMcp(scope: ManagedMcpScope, id: string): string {
  return scope === 'system' ? `system:${id}` : id;
}

function skillRef(id: string): string {
  return `skill:${id}`;
}

function hostSkillRef(id: string): string {
  return `host_skill:${id}`;
}

function mcpRef(scope: ManagedMcpScope, id: string): string {
  return `mcp:${scope}:${id}`;
}

function serverSelectedFromPolicy(
  policy: AgentProfileRuntimePolicy['mcp'],
  reference: string,
): boolean {
  if (policy.mode !== 'custom') return false;
  return policy.ids.includes(reference);
}

function grantsCover(grants: readonly string[], ref: string): boolean {
  return grants.some((grant) => capabilityGrantCovers(grant, ref));
}

/**
 * Pure intersection. Callers pass the platform-effective profile, the active
 * organization registrations, the run identity's grants and the available
 * catalogue.
 */
export function computeOrgEffectiveCapabilities(input: {
  profile: AgentProfile;
  runAs: AgentProfileRunAs;
  /** Active registrations of the profile's organization. */
  registeredRefs: readonly string[];
  /** service_grants or the actor role's capability_grants. */
  grants: readonly string[];
  actorRole?: OrgCapabilityActorRole | null;
  catalogue: OrgCapabilityCatalogue;
  /** Team organizations never receive host capabilities. */
  teamOrganization: boolean;
}): OrgEffectiveCapabilities {
  const { profile, runAs, catalogue } = input;
  const grants = normalizeCapabilityGrantList(input.grants);
  const registered = new Set(
    input.registeredRefs
      .map((ref) => parseOrgCapabilityRef(ref))
      .filter((parsed) => parsed && !parsed.wildcard)
      .map((parsed) => parsed!.ref),
  );
  const managedKinds: OrgManagedKind[] = [];
  const blocked: BlockedOrgCapability[] = [];

  const skillsManaged = [...registered].some(
    (ref) => parseOrgCapabilityRef(ref)?.managedKind === 'skill',
  );
  const hostManaged =
    !input.teamOrganization &&
    [...registered].some(
      (ref) => parseOrgCapabilityRef(ref)?.managedKind === 'host_skill',
    );
  const mcpManaged = [...registered].some(
    (ref) => parseOrgCapabilityRef(ref)?.managedKind === 'mcp',
  );
  if (skillsManaged) managedKinds.push('skill');
  if (hostManaged) managedKinds.push('host_skill');
  if (mcpManaged) managedKinds.push('mcp');

  const policy = profile.runtime_policy;
  let nextSkills = policy.skills;

  if (skillsManaged) {
    const selection =
      policy.skills.mode === 'custom'
        ? policy.skills.ids
        : policy.skills.mode === 'inherit'
          ? catalogue.skills
          : [];
    const blockedSkillIds: string[] = [];
    const allowed: string[] = [];
    for (const id of selection) {
      const ref = skillRef(id);
      const isRegistered = registered.has(ref);
      const isGranted = grantsCover(grants, ref);
      if (isRegistered && isGranted) {
        allowed.push(id);
      } else {
        blockedSkillIds.push(id);
        blocked.push({
          ref,
          kind: 'skill',
          reason: isRegistered ? 'not_granted' : 'org_not_registered',
          id,
        });
      }
    }
    nextSkills = {
      ...nextSkills,
      mode: policy.skills.mode === 'disabled' ? 'disabled' : 'custom',
      ids:
        policy.skills.mode === 'disabled' ? [] : [...new Set(allowed)].sort(),
    };
  }

  if (hostManaged) {
    const hostPolicy = policy.skills.host ?? {
      mode: 'disabled' as const,
      ids: [],
    };
    const selection =
      hostPolicy.mode === 'custom'
        ? hostPolicy.ids
        : hostPolicy.mode === 'inherit'
          ? catalogue.hostSkills
          : [];
    const allowed: string[] = [];
    for (const id of selection) {
      const ref = hostSkillRef(id);
      const isRegistered = registered.has(ref);
      const isGranted = grantsCover(grants, ref);
      if (isRegistered && isGranted) {
        allowed.push(id);
      } else {
        blocked.push({
          ref,
          kind: 'host_skill',
          reason: isRegistered ? 'not_granted' : 'org_not_registered',
          id,
        });
      }
    }
    nextSkills = {
      ...nextSkills,
      host: {
        mode: hostPolicy.mode === 'disabled' ? 'disabled' : 'custom',
        ids: hostPolicy.mode === 'disabled' ? [] : [...new Set(allowed)].sort(),
      },
    };
  } else if (input.teamOrganization && policy.skills.host) {
    // Team organizations can never surface host skills, even if a legacy
    // profile selected them before the platform layer rewrote the context.
    nextSkills = {
      ...nextSkills,
      host: { mode: 'disabled', ids: policy.skills.host.ids },
    };
  }

  let nextMcp = policy.mcp;
  let managedMcpServers: { system: string[]; user: string[] } | null = null;
  const mountedServers = new Set<string>();
  const registeredToolRefs = [...registered].filter(
    (ref) => parseOrgCapabilityRef(ref)?.kind === 'mcp_tool',
  );
  /** A granted tool mounts its server so that tool can run; siblings stay blocked. */
  const hasGrantedTool = (scope: ManagedMcpScope, id: string): boolean =>
    registeredToolRefs.some((ref) => {
      const parsed = parseOrgCapabilityRef(ref);
      return (
        parsed?.scope === scope && parsed.id === id && grantsCover(grants, ref)
      );
    });
  if (mcpManaged) {
    const allow: Array<{ scope: ManagedMcpScope; id: string }> = [];
    for (const entry of catalogue.mcp) {
      const ref = mcpRef(entry.scope, entry.id);
      if (
        (registered.has(ref) && grantsCover(grants, ref)) ||
        hasGrantedTool(entry.scope, entry.id)
      ) {
        allow.push(entry);
        mountedServers.add(`${entry.scope}:${entry.id}`);
      } else {
        blocked.push({
          ref,
          kind: 'mcp_server',
          reason: registered.has(ref) ? 'not_granted' : 'org_not_registered',
          scope: entry.scope,
          id: entry.id,
        });
      }
    }
    managedMcpServers = {
      system: allow.filter((e) => e.scope === 'system').map((e) => e.id),
      user: allow.filter((e) => e.scope === 'user').map((e) => e.id),
    };
    if (policy.mcp.mode === 'custom') {
      const allowedPolicyRefs = new Set(
        allow.map((entry) => policyRefForMcp(entry.scope, entry.id)),
      );
      nextMcp = {
        ...policy.mcp,
        ids: policy.mcp.ids.filter((reference) => {
          const parsed = parseManagedMcpReference(reference);
          return allowedPolicyRefs.has(
            policyRefForMcp(parsed.scope, parsed.id),
          );
        }),
      };
    }
    // Inherit keeps its mode so plugin/context MCP discovery is untouched; the
    // managed layer filter passed to the runtime performs the intersection.
  }

  const disallowedTools = new Set<string>();
  for (const ref of registered) {
    const parsed = parseOrgCapabilityRef(ref);
    if (!parsed || parsed.kind !== 'mcp_tool' || !parsed.scope || !parsed.id)
      continue;
    if (grantsCover(grants, ref)) continue;
    // A tool-level registration only blocks a tool on a server the run would
    // actually mount. `inherit` mounts every allowed managed server; `custom`
    // mounts the servers its filtered selection kept.
    const serverMounted =
      mountedServers.has(`${parsed.scope}:${parsed.id}`) &&
      (policy.mcp.mode === 'inherit' ||
        serverSelectedFromPolicy(
          nextMcp,
          policyRefForMcp(parsed.scope, parsed.id),
        ));
    if (!serverMounted) continue;
    const sdkName = orgCapabilityRefToSdkToolName(ref);
    if (sdkName) disallowedTools.add(sdkName);
    blocked.push({
      ref,
      kind: 'mcp_tool',
      reason: 'not_granted',
      scope: parsed.scope,
      id: parsed.id,
      toolName: parsed.toolName,
    });
  }

  const active = managedKinds.length > 0;

  return {
    active,
    managedKinds,
    runAs,
    resolvedPolicy: {
      ...policy,
      skills: nextSkills,
      mcp: nextMcp,
    },
    managedMcpServers,
    blocked,
    disallowedTools: [...disallowedTools].sort(),
    grantedRefs: grants,
    actorRole: input.actorRole ?? null,
  };
}

/**
 * Canonical runtime fingerprint.
 *
 * The organization facts only enter the hash once they can actually change the
 * effective capability set: an organization with no registered capability and
 * a service identity produces exactly the platform hash (invariant 1).
 */
export function computeOrgEffectiveIdentityHash(
  profile: AgentProfile,
  capabilities: OrgEffectiveCapabilities,
): string {
  const base = computeAgentProfileIdentityHash(
    profile,
    capabilities.resolvedPolicy,
    profile.name,
    profile.model_config_id,
  );
  const withPlatform = profile.is_default
    ? bindCommerceAgentPlatformIdentityHash(base)
    : base;
  const suffix: Record<string, unknown> = {};
  if (capabilities.runAs === 'member') {
    suffix.run_as = 'member';
    suffix.actor_role = capabilities.actorRole
      ? {
          key: capabilities.actorRole.key,
          version: capabilities.actorRole.version,
        }
      : null;
  }
  if (capabilities.active) {
    suffix.granted = capabilities.grantedRefs;
    suffix.disallowed_tools = capabilities.disallowedTools;
    // The effective mount set and blocked catalogue can change without touching
    // `resolvedPolicy` (MCP inherit mode), so they belong in the fingerprint.
    suffix.managed_mcp = capabilities.managedMcpServers
      ? {
          system: [...capabilities.managedMcpServers.system].sort(),
          user: [...capabilities.managedMcpServers.user].sort(),
        }
      : null;
    suffix.blocked = [
      ...new Set(capabilities.blocked.map((e) => e.ref)),
    ].sort();
  }
  if (Object.keys(suffix).length === 0) return withPlatform;
  return createHash('sha256')
    .update(`${withPlatform}\0${JSON.stringify(suffix)}`, 'utf8')
    .digest('hex');
}

export interface ResolvedOrgAgentProfile {
  profile: AgentProfile;
  capabilities: OrgEffectiveCapabilities;
}

/**
 * Apply an explicit organization fact set to a platform-resolved profile.
 *
 * `resolveOrgEffectiveAgentProfile()` reads these facts from the database; P3
 * runtime invalidation feeds the *projected* before/after facts through the
 * same function so a mutation's affected set is decided by the identical
 * identity hash, never by a second comparison rule.
 */
export function applyOrgCapabilityFacts(input: {
  /** Profile after `resolveEffectiveAgentProfile()` (platform layer). */
  effectiveProfile: AgentProfile;
  orgId: string;
  registeredRefs: readonly string[];
  grants: readonly string[];
  actorRole?: OrgCapabilityActorRole | null;
  catalogue: OrgCapabilityCatalogue;
}): ResolvedOrgAgentProfile {
  const capabilities = computeOrgEffectiveCapabilities({
    profile: input.effectiveProfile,
    runAs: input.effectiveProfile.run_as,
    registeredRefs: input.registeredRefs,
    grants: input.grants,
    actorRole: input.actorRole ?? null,
    catalogue: input.catalogue,
    teamOrganization: !input.orgId.startsWith('personal:'),
  });
  return {
    profile: {
      ...input.effectiveProfile,
      runtime_policy: capabilities.resolvedPolicy,
      identity_hash: computeOrgEffectiveIdentityHash(
        input.effectiveProfile,
        capabilities,
      ),
    },
    capabilities,
  };
}

/**
 * Resolve the run identity. The platform layer runs first; the organization
 * intersection is applied to its result.
 */
export function resolveOrgEffectiveAgentProfile(
  platformProfile: AgentProfile | undefined,
  options: { actorUserId?: string | null } = {},
): ResolvedOrgAgentProfile | undefined {
  const effective = resolveEffectiveAgentProfile(platformProfile);
  if (!effective) return undefined;
  const orgId = readResourceOrgId('profile', effective.id);
  if (!orgId) {
    throw new OrgCapabilityConfigError(
      `AgentProfile ${effective.id} has no organization`,
    );
  }
  const store = getOrgStore();
  const registeredRefs = store
    .listActiveOrgCapabilities(orgId)
    .map((capability) => capability.ref);

  let actorRole: OrgCapabilityActorRole | null = null;
  let grants: string[];
  if (effective.run_as === 'member') {
    if (!options.actorUserId) throw new OrgCapabilityActorError();
    const role = store.getActiveMemberRole(orgId, options.actorUserId);
    if (!role) throw new OrgCapabilityActorError();
    actorRole = { key: role.key, name: role.name, version: role.version };
    grants = role.capability_grants;
  } else {
    grants = effective.service_grants;
  }

  return applyOrgCapabilityFacts({
    effectiveProfile: effective,
    orgId,
    registeredRefs,
    grants,
    actorRole,
    catalogue: loadOrgCapabilityCatalogue(effective.owner_user_id),
  });
}

/**
 * Resolve the member identity of a run.
 *
 * A member-type conversation has exactly one user: its creator. The actor is
 * therefore always the creator, and the turn must prove that the message came
 * from that same person. Web messages carry the sender's user id; IM messages
 * resolve the sender through `org_member_im_identities`. A missing or different
 * sender returns null (the caller refuses the turn) — there is deliberately no
 * fallback to the service identity or to the creator.
 */
export function resolveOrgCapabilityActorUserId(input: {
  /** The runtime conversation whose creator owns the member identity. */
  runtimeAgentId?: string | null;
  /** Channel account of an IM message; omitted for Web messages. */
  channelAccountId?: string | null;
  /** Native sender ids in preference order (openId, userId, unionId). */
  senderImIds?: readonly (string | null | undefined)[];
  /** Authenticated Web sender's user id. */
  webSenderUserId?: string | null;
}): string | null {
  if (!input.runtimeAgentId) return null;
  const creator = getAgent(input.runtimeAgentId)?.created_by;
  if (!creator) return null;
  if (input.channelAccountId) {
    for (const senderImId of input.senderImIds ?? []) {
      if (!senderImId) continue;
      const identity = getOrgMemberImIdentity(
        input.channelAccountId,
        senderImId,
      );
      if (identity) return identity.user_id === creator ? creator : null;
    }
    return null;
  }
  if (input.webSenderUserId) {
    return input.webSenderUserId === creator ? creator : null;
  }
  return null;
}

/**
 * Member-type conversation source rule.
 *
 * - Web turns are accepted only when every message came from the creator.
 * - IM direct messages resolve the sender's bound organization identity and
 *   must point at the creator.
 * - IM groups and topics are refused outright: a member-type conversation has
 *   exactly one user and no shared context may borrow its grants.
 */
export function resolveConversationMemberActorUserId(input: {
  runtimeAgentId: string;
  channelContext?: {
    chat: { type?: string | null };
    channelAccountId?: string | null;
    sender?: {
      openId?: string | null;
      userId?: string | null;
      unionId?: string | null;
    } | null;
  } | null;
  messageSenders?: readonly (string | null | undefined)[];
}): string | null {
  const channelContext = input.channelContext;
  if (!channelContext) {
    const senders = new Set(
      (input.messageSenders ?? []).filter(
        (sender): sender is string => !!sender && sender !== '__system__',
      ),
    );
    return resolveOrgCapabilityActorUserId({
      runtimeAgentId: input.runtimeAgentId,
      webSenderUserId: senders.size === 1 ? [...senders][0] : null,
    });
  }
  if (channelContext.chat.type !== 'p2p') return null;
  return resolveOrgCapabilityActorUserId({
    runtimeAgentId: input.runtimeAgentId,
    channelAccountId: channelContext.channelAccountId,
    senderImIds: [
      channelContext.sender?.openId,
      channelContext.sender?.userId,
      channelContext.sender?.unionId,
    ],
  });
}
