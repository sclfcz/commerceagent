import { Hono } from 'hono';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { Variables, WebDeps } from '../web-context.js';
import { getWebDeps } from '../web-context.js';
import { authMiddleware } from '../middleware/auth.js';
import {
  AgentProfileCreateSchema,
  AgentProfileGenerateSchema,
  AgentProfilePatchSchema,
  AgentProfileRefinePromptSchema,
  AgentProfileRuntimePolicySchema,
} from '../schemas.js';
import type { AuthUser } from '../types.js';
import {
  generateAgentProfileDraft,
  refineAgentProfilePrompt,
} from '../agent-profile-generator.js';
import { logger } from '../logger.js';
import { can, getResourceOrgId, isPersonalOrgId } from '../org-acl.js';
import {
  normalizeCapabilityGrantList,
  parseOrgCapabilityRef,
} from '../org-capability-refs.js';
import {
  OrgCapabilityActorError,
  resolveOrgEffectiveAgentProfile,
} from '../org-effective-capabilities.js';
import { DATA_DIR } from '../config.js';
import { buildAgentCapabilityPreview } from '../agent-capability-preview.js';
import {
  avatarUploadBodyLimit,
  AVATAR_MAX_FILE_BYTES,
} from '../http-upload-policy.js';
import {
  getWorkspaceRuntimeJids,
  listWorkspaceGroupsForAgentProfile,
  quiesceWorkspaceRunnersAroundCommit,
  resolveEffectiveAgentProfile,
  withAgentProfileLocks,
  WorkspaceRuntimeQuiesceError,
  type WorkspaceRuntimeQuiesceTarget,
} from '../agent-profile-runtime.js';
import { sessionProfileRuntimeTarget } from '../org-runtime-mutation.js';
import {
  archiveAgentProfile,
  createAgentProfile,
  getAgentProfile,
  getAgentProfilePromptVersion,
  getAgentProfileForUser,
  getOrgStore,
  listAgentProfilesForOrg,
  getAgent,
  getAllRegisteredGroups,
  getOrCreateDefaultAgentProfile,
  getWorkspaceAgentProfileId,
  listAgentChannelMountsForProfile,
  listAgentProfilesForUser,
  listAgentsByAgentProfileId,
  listAgentProfilePromptVersions,
  listWorkspaceRuntimeSessionsByWorkspace,
  mergeAgentProfileRuntimePolicy,
  normalizeAgentProfileRuntimePolicy,
  updateAgentProfile,
} from '../db.js';
import {
  SYSTEM_CAPABILITY_LOCK_KEY,
  userCapabilityLockKey,
  withCapabilityScopeLocks,
} from '../capability-lock.js';
import {
  agentProfilePromptsFromLegacy,
  promptModeFromLegacyPreset,
} from '../agent-profile-prompts.js';
import {
  hasEmptyCustomHostSkillSelection,
  hasInvalidRuntimePolicyReferences,
  isUnauthorizedHostClaudeContext,
  isUnauthorizedHostSkills,
  validateRuntimePolicyReferences,
} from '../agent-profile-policy.js';
import {
  classifyRunContextSnapshot,
  getRunContextSnapshot,
  hashRuntimePolicy,
} from '../run-context-snapshot.js';
import {
  getDefaultProviderId,
  getProviders,
  getSystemSettings,
  type UnifiedProvider,
} from '../runtime-config.js';
import {
  summarizeProviderContinuity,
  type ProviderContinuitySummary,
} from '../session-continuity.js';

const agentProfileRoutes = new Hono<{ Variables: Variables }>();
const AVATARS_DIR = path.join(DATA_DIR, 'avatars');
const AVATAR_EXTENSIONS: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
};

function removeProfileAvatarFiles(profileId: string, keep?: string): void {
  if (!fs.existsSync(AVATARS_DIR)) return;
  const prefix = `agent-profile-${profileId}-`;
  for (const filename of fs.readdirSync(AVATARS_DIR)) {
    if (!filename.startsWith(prefix) || filename === keep) continue;
    fs.rmSync(path.join(AVATARS_DIR, filename), { force: true });
  }
}

function usesFourPartPromptPayload(input: {
  prompt_schema_version?: 2;
  soul_prompt?: string;
  agents_prompt?: string;
  tools_prompt?: string;
  prompt_mode?: 'append' | 'replace';
}): boolean {
  return (
    input.prompt_schema_version === 2 ||
    input.soul_prompt !== undefined ||
    input.agents_prompt !== undefined ||
    input.tools_prompt !== undefined ||
    input.prompt_mode !== undefined
  );
}

/** A profile is manageable only through its current organization role. */
function manageableProfile(user: AuthUser, id: string) {
  const profile = getAgentProfile(id);
  return profile &&
    profile.status === 'active' &&
    can(user, { type: 'profile', id }, 'agent.edit')
    ? profile
    : undefined;
}

/**
 * Session-level profile bindings (`agents.agent_profile_id`) own dedicated
 * `{chatJid}#agent:{id}` runtimes that workspace mappings do not cover.
 */
function sessionProfileRuntimeTargets(
  profileId: string,
): WorkspaceRuntimeQuiesceTarget[] {
  return listAgentsByAgentProfileId(profileId)
    .filter((agent) => agent.kind === 'conversation' || agent.kind === 'spawn')
    .map(sessionProfileRuntimeTarget);
}

/** A prior failed cleanup leaves a persistent queue gate worth retrying. */
function runtimeTargetsSafetyBlocked(
  deps: WebDeps,
  targets: WorkspaceRuntimeQuiesceTarget[],
): boolean {
  return targets.some((target) =>
    (target.runtimeJids ?? (target.primaryJid ? [target.primaryJid] : [])).some(
      (jid) => deps.queue.isGroupRuntimeSafetyBlocked?.(jid) ?? false,
    ),
  );
}

/**
 * Validate `service_grants` against the profile's organization.
 *
 * Non-wildcard grants must name an active organization capability; team
 * organizations can never grant host skills; a member run identity carries no
 * service grants at all.
 */
function validateServiceGrants(input: {
  orgId: string;
  runAs: 'service' | 'member';
  grants: readonly string[];
}): { grants: string[] } | { error: string } {
  if (input.runAs === 'member' && input.grants.length > 0) {
    return { error: 'member 型智能体不能设置 service_grants' };
  }
  const parsed = input.grants.map((grant) => parseOrgCapabilityRef(grant));
  if (parsed.some((entry) => !entry)) {
    return { error: 'Invalid capability reference' };
  }
  if (
    !isPersonalOrgId(input.orgId) &&
    parsed.some((entry) => entry!.managedKind === 'host_skill')
  ) {
    return { error: '团队组织不能授予宿主机技能' };
  }
  const activeRefs = new Set(
    getOrgStore()
      .listActiveOrgCapabilities(input.orgId)
      .map((capability) => capability.ref),
  );
  for (const entry of parsed) {
    if (!entry!.wildcard && !activeRefs.has(entry!.ref)) {
      return { error: 'service_grants 必须指向组织已登记且启用的能力' };
    }
  }
  return { grants: normalizeCapabilityGrantList(input.grants) };
}

agentProfileRoutes.get('/', authMiddleware, (c) => {
  const user = c.get('user') as AuthUser;
  const requestedOrgId = c.req.query('orgId');
  if (requestedOrgId && !isPersonalOrgId(requestedOrgId)) {
    if (!can(user, { type: 'org', id: requestedOrgId }, 'agent.use')) {
      return c.json({ error: 'Not found' }, 404);
    }
    const canEdit = can(
      user,
      { type: 'org', id: requestedOrgId },
      'agent.edit',
    );
    const profiles = listAgentProfilesForOrg(requestedOrgId).map((profile) =>
      canEdit
        ? profile
        : {
            id: profile.id,
            owner_user_id: profile.owner_user_id,
            name: profile.name,
            avatar_emoji: profile.avatar_emoji,
            avatar_color: profile.avatar_color,
            avatar_url: profile.avatar_url,
            // Session-level switching needs the run identity even without
            // `agent.edit`; prompts and policy stay editor-only.
            run_as: profile.run_as,
            version: profile.version,
            is_default: profile.is_default,
            status: profile.status,
            created_at: profile.created_at,
            updated_at: profile.updated_at,
          },
    );
    return c.json({
      profiles,
      model_configs: [],
      default_model_config_id: null,
    });
  }
  const profiles = listAgentProfilesForUser(user.id);
  const providers = getProviders();
  const defaultModelConfigId = getDefaultProviderId();
  return c.json({
    profiles: profiles.map((profile) => ({
      ...profile,
      // Persisted policy is kept for editing. The effective policy includes
      // system defaults and the current role check used at execution time.
      effective_runtime_policy:
        resolveEffectiveAgentProfile(profile)?.runtime_policy ??
        profile.runtime_policy,
    })),
    model_configs: providers.map((provider) => ({
      id: provider.id,
      name: provider.name,
      type: provider.type,
      enabled: provider.enabled,
      anthropic_model: provider.anthropicModel,
      is_default: provider.id === defaultModelConfigId,
      session_continuity: summarizeProviderContinuity(provider, providers),
    })),
    default_model_config_id: defaultModelConfigId,
  });
});

interface ModelConfigWarning {
  code: 'session_continuity_unverified';
  message: string;
}

interface ModelConfigRefusal {
  error: string;
  code: 'session_continuity_failed' | 'session_continuity_unverified';
  session_continuity: ProviderContinuitySummary;
}

type ModelConfigSelection =
  | { kind: 'not_found' }
  | { kind: 'refused'; refusal: ModelConfigRefusal }
  | {
      kind: 'accepted';
      provider: UnifiedProvider;
      continuity: ProviderContinuitySummary;
      warning: ModelConfigWarning | null;
    };

/**
 * Model catalog admission. An upstream whose own resume baseline failed can
 * never back an Agent: switching to it silently drops the SDK session. An
 * upstream that was simply never probed stays selectable by default (with a
 * warning in the response) unless the deployment opts into strict mode via
 * the `blockUnverifiedModelConfigs` system setting.
 */
function resolveModelConfigSelection(
  modelConfigId: string,
): ModelConfigSelection {
  const providers = getProviders();
  const provider = providers.find((item) => item.id === modelConfigId);
  if (!provider) return { kind: 'not_found' };
  const continuity = summarizeProviderContinuity(provider, providers);
  if (continuity.status === 'failed') {
    return {
      kind: 'refused',
      refusal: {
        error: `所选模型配置「${provider.name}」未通过会话续接基线验证，切换后已有会话将无法继续。请先修复该上游，或在服务器上运行 npm run probe:session-continuity 重新验证。`,
        code: 'session_continuity_failed',
        session_continuity: continuity,
      },
    };
  }
  if (
    continuity.status === 'unverified' &&
    getSystemSettings().blockUnverifiedModelConfigs
  ) {
    return {
      kind: 'refused',
      refusal: {
        error: `当前系统要求模型配置必须通过会话续接验证，所选模型配置「${provider.name}」尚未验证。请在服务器上运行 npm run probe:session-continuity 完成验证后再选择。`,
        code: 'session_continuity_unverified',
        session_continuity: continuity,
      },
    };
  }
  return {
    kind: 'accepted',
    provider,
    continuity,
    warning:
      continuity.status === 'unverified'
        ? {
            code: 'session_continuity_unverified',
            message: `所选模型配置「${provider.name}」尚未通过会话续接验证：切换到其他模型配置时，该智能体的会话会以新会话继续，需要重新提供上下文。`,
          }
        : null,
  };
}

function selectionWarning(selection: ModelConfigSelection | undefined): {
  warnings?: ModelConfigWarning[];
} {
  return selection?.kind === 'accepted' && selection.warning
    ? { warnings: [selection.warning] }
    : {};
}

agentProfileRoutes.post('/', authMiddleware, async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => ({}));
  const parsed = AgentProfileCreateSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid request body' }, 400);
  }
  const orgId = parsed.data.org_id ?? getOrgStore().getPersonalOrgId(user.id);
  if (!orgId || !can(user, { type: 'org', id: orgId }, 'agent.edit')) {
    return c.json({ error: 'Not found' }, 404);
  }
  if (
    !isPersonalOrgId(orgId) &&
    (parsed.data.runtime_policy?.context?.source === 'host_claude' ||
      parsed.data.runtime_policy?.skills?.host?.mode === 'custom' ||
      parsed.data.runtime_policy?.skills?.host?.mode === 'inherit')
  ) {
    return c.json({ error: '团队智能体不能使用宿主机上下文或宿主机技能' }, 409);
  }
  if (isUnauthorizedHostClaudeContext(user, parsed.data.runtime_policy)) {
    return c.json({ error: 'host_claude context requires an admin role' }, 403);
  }
  if (isUnauthorizedHostSkills(user, parsed.data.runtime_policy)) {
    return c.json({ error: 'host skills require an admin role' }, 403);
  }
  const modelSelection = parsed.data.model_config_id
    ? resolveModelConfigSelection(parsed.data.model_config_id)
    : undefined;
  if (modelSelection?.kind === 'not_found') {
    return c.json({ error: '所选模型配置不存在' }, 400);
  }
  if (modelSelection?.kind === 'refused') {
    return c.json(modelSelection.refusal, 400);
  }
  const runAs = parsed.data.run_as ?? 'service';
  if (
    !isPersonalOrgId(orgId) &&
    parsed.data.service_grants?.some(
      (grant) => parseOrgCapabilityRef(grant)?.managedKind === 'host_skill',
    )
  ) {
    return c.json({ error: '团队组织不能授予宿主机技能' }, 400);
  }
  const grantCheck = validateServiceGrants({
    orgId,
    runAs,
    grants: parsed.data.service_grants ?? [],
  });
  if ('error' in grantCheck) return c.json({ error: grantCheck.error }, 400);
  const runtimePolicy = normalizeAgentProfileRuntimePolicy(
    parsed.data.runtime_policy,
  );
  runtimePolicy.skills.host ??= { mode: 'disabled', ids: [] };
  if (hasEmptyCustomHostSkillSelection(runtimePolicy)) {
    return c.json(
      { error: 'Custom host skills require at least one selected skill' },
      400,
    );
  }
  return withCapabilityScopeLocks(
    [SYSTEM_CAPABILITY_LOCK_KEY, userCapabilityLockKey(user.id)],
    () => {
      const invalidReferences = validateRuntimePolicyReferences(
        user.id,
        runtimePolicy,
        user.role === 'admin',
      );
      if (hasInvalidRuntimePolicyReferences(invalidReferences)) {
        return c.json(
          {
            error: 'Runtime policy references unavailable capabilities',
            invalid_runtime_policy: invalidReferences,
          },
          400,
        );
      }
      const profile = createAgentProfile({
        orgId,
        ownerUserId: user.id,
        name: parsed.data.name,
        ...(usesFourPartPromptPayload(parsed.data)
          ? {
              identityPrompt: parsed.data.identity_prompt ?? '',
              soulPrompt: parsed.data.soul_prompt ?? '',
              agentsPrompt: parsed.data.agents_prompt ?? '',
              toolsPrompt: parsed.data.tools_prompt ?? '',
            }
          : {
              identityPrompt: '',
              soulPrompt: '',
              agentsPrompt: parsed.data.identity_prompt ?? '',
              toolsPrompt: '',
            }),
        promptMode:
          parsed.data.prompt_mode ??
          promptModeFromLegacyPreset(parsed.data.include_claude_preset),
        avatarEmoji: parsed.data.avatar_emoji,
        avatarColor: parsed.data.avatar_color,
        modelConfigId: parsed.data.model_config_id,
        runtimePolicy,
        runAs,
        serviceGrants:
          parsed.data.service_grants === undefined
            ? runAs === 'member'
              ? []
              : undefined
            : grantCheck.grants,
      });
      return c.json({ profile, ...selectionWarning(modelSelection) }, 201);
    },
  );
});

agentProfileRoutes.post('/generate', authMiddleware, async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const parsed = AgentProfileGenerateSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid request body' }, 400);
  }

  try {
    const draft = await generateAgentProfileDraft(parsed.data.description);
    return c.json({ draft });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'AI 解析失败，请重试或手动填写';
    logger.warn(
      { err, descriptionLen: parsed.data.description.length },
      'Failed to generate Agent profile draft',
    );
    return c.json({ error: message }, message.includes('未配置') ? 503 : 502);
  }
});

agentProfileRoutes.post(
  '/:id/effective-capabilities',
  authMiddleware,
  async (c) => {
    const user = c.get('user') as AuthUser;
    const id = c.req.param('id');
    const existing = manageableProfile(user, id);
    if (!existing) return c.json({ error: '智能体配置不存在' }, 404);
    const body = (await c.req.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;
    const parsedPolicy =
      body.runtime_policy === undefined
        ? { success: true as const, data: undefined }
        : AgentProfileRuntimePolicySchema.safeParse(body.runtime_policy);
    if (!parsedPolicy.success)
      return c.json({ error: 'Invalid runtime policy' }, 400);
    if (isUnauthorizedHostClaudeContext(user, parsedPolicy.data)) {
      return c.json(
        { error: 'host_claude context requires an admin role' },
        403,
      );
    }
    if (isUnauthorizedHostSkills(user, parsedPolicy.data)) {
      return c.json({ error: 'host skills require an admin role' }, 403);
    }

    const previewRuntimePolicy =
      parsedPolicy.data === undefined
        ? existing.runtime_policy
        : mergeAgentProfileRuntimePolicy(
            existing.runtime_policy,
            parsedPolicy.data,
          );
    if (
      parsedPolicy.data?.skills?.host !== undefined &&
      isUnauthorizedHostSkills(user, previewRuntimePolicy)
    ) {
      return c.json({ error: 'host skills require an admin role' }, 403);
    }
    if (hasEmptyCustomHostSkillSelection(previewRuntimePolicy)) {
      return c.json(
        { error: 'Custom host skills require at least one selected skill' },
        400,
      );
    }

    const platformPreview = resolveEffectiveAgentProfile({
      ...existing,
      runtime_policy: previewRuntimePolicy,
    })!;
    let orgPreview:
      | ReturnType<typeof resolveOrgEffectiveAgentProfile>
      | undefined;
    try {
      orgPreview = resolveOrgEffectiveAgentProfile(platformPreview, {
        actorUserId: user.id,
      });
    } catch (err) {
      if (!(err instanceof OrgCapabilityActorError)) throw err;
      orgPreview = undefined;
    }
    const previewProfile = orgPreview?.profile ?? platformPreview;
    const workspaceJid =
      typeof body.workspace_jid === 'string' && body.workspace_jid.trim()
        ? body.workspace_jid.trim()
        : undefined;
    let workspace:
      | {
          jid: string;
          group: ReturnType<typeof getAllRegisteredGroups>[string];
        }
      | undefined;
    if (workspaceJid) {
      const group = getAllRegisteredGroups()[workspaceJid];
      const defaultProfile = getOrCreateDefaultAgentProfile(user.id);
      const mappedProfileId = group
        ? (getWorkspaceAgentProfileId(group.folder) ?? defaultProfile.id)
        : undefined;
      if (
        !group ||
        !workspaceJid.startsWith('web:') ||
        group.created_by !== user.id ||
        mappedProfileId !== id
      ) {
        return c.json({ error: '该工作区不属于此智能体' }, 400);
      }
      workspace = { jid: workspaceJid, group };
    }

    const preview = buildAgentCapabilityPreview({
      profile: previewProfile,
      workspace,
      ownerRole: user.role,
      orgGate: orgPreview?.capabilities ?? null,
    });
    const runtimeSessionId = body.runtime_session_id;
    if (runtimeSessionId !== undefined) {
      if (
        !workspace ||
        typeof runtimeSessionId !== 'string' ||
        !runtimeSessionId.trim()
      ) {
        return c.json(
          {
            error:
              'runtime_session_id requires a workspace and nonempty string',
          },
          400,
        );
      }
      const session = getAgent(runtimeSessionId);
      if (!session || session.chat_jid !== workspace.jid) {
        return c.json({ error: 'Runtime session not found' }, 404);
      }
    }
    const runContext = workspace
      ? getRunContextSnapshot(
          workspace.jid,
          runtimeSessionId as string | undefined,
        )
      : null;
    return c.json({
      preview,
      run_context: runContext,
      run_context_status: classifyRunContextSnapshot(runContext, {
        agentProfile: {
          id: existing.id,
          version: existing.version,
          identityHash: previewProfile.identity_hash,
          runtimePolicyHash: hashRuntimePolicy(previewProfile.runtime_policy),
        },
        skillManifestHash: preview.skills.manifestHash,
        mcpManifestHash: preview.mcp.manifestHash,
      }),
    });
  },
);

agentProfileRoutes.post(
  '/:id/avatar',
  authMiddleware,
  avatarUploadBodyLimit,
  async (c) => {
    const user = c.get('user') as AuthUser;
    const id = c.req.param('id');
    const profile = manageableProfile(user, id);
    if (!profile) return c.json({ error: '智能体配置不存在' }, 404);
    if (profile.is_default) {
      return c.json(
        { error: 'Configure the main CommerceAgent avatar in system settings' },
        400,
      );
    }
    if (!(c.req.header('content-type') || '').includes('multipart/form-data')) {
      return c.json({ error: 'Expected multipart/form-data' }, 400);
    }
    const formData = await c.req.formData();
    const file = formData.get('avatar');
    if (!file || !(file instanceof File)) {
      return c.json({ error: 'No avatar file provided' }, 400);
    }
    if (file.size > AVATAR_MAX_FILE_BYTES) {
      return c.json({ error: 'File too large (max 3MB)' }, 413);
    }
    const extension = AVATAR_EXTENSIONS[file.type];
    if (!extension) {
      return c.json(
        { error: 'Unsupported image type. Use jpg, png, gif or webp' },
        400,
      );
    }

    fs.mkdirSync(AVATARS_DIR, { recursive: true });
    const filename = `agent-profile-${id}-${randomBytes(4).toString('hex')}${extension}`;
    const destination = path.join(AVATARS_DIR, filename);
    const temporary = `${destination}.tmp`;
    fs.writeFileSync(temporary, Buffer.from(await file.arrayBuffer()));
    fs.renameSync(temporary, destination);
    const avatarUrl = `/api/auth/avatars/${filename}`;
    const updated = updateAgentProfile(id, profile.owner_user_id, {
      avatarUrl,
    });
    removeProfileAvatarFiles(id, filename);
    return c.json({ profile: updated, avatarUrl });
  },
);

agentProfileRoutes.delete('/:id/avatar', authMiddleware, (c) => {
  const user = c.get('user') as AuthUser;
  const id = c.req.param('id');
  const profile = manageableProfile(user, id);
  if (!profile) return c.json({ error: '智能体配置不存在' }, 404);
  if (profile.is_default) {
    return c.json(
      { error: 'Configure the main CommerceAgent avatar in system settings' },
      400,
    );
  }
  const updated = updateAgentProfile(id, profile.owner_user_id, {
    avatarUrl: null,
  });
  removeProfileAvatarFiles(id);
  return c.json({ profile: updated });
});

agentProfileRoutes.post('/:id/refine-prompt', authMiddleware, async (c) => {
  const user = c.get('user') as AuthUser;
  const id = c.req.param('id');
  const profile = manageableProfile(user, id);
  if (!profile) return c.json({ error: '智能体配置不存在' }, 404);

  const body = await c.req.json().catch(() => ({}));
  const parsed = AgentProfileRefinePromptSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid request body' }, 400);
  }

  try {
    const currentPrompts = parsed.data.current_prompts
      ? {
          ...parsed.data.current_prompts,
          prompt_mode: profile.prompt_mode,
        }
      : agentProfilePromptsFromLegacy(
          parsed.data.current_prompt,
          profile.include_claude_preset,
        );
    const refinement = await refineAgentProfilePrompt({
      agentName: profile.name,
      currentPrompts,
      currentPrompt:
        parsed.data.current_prompt ??
        parsed.data.current_prompts?.agents_prompt,
      section: parsed.data.section,
      message: parsed.data.message,
      history: parsed.data.history,
    });
    return c.json({ refinement });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'AI 调整失败，请重试或手动修改';
    logger.warn(
      {
        err,
        agentProfileId: id,
        messageLen: parsed.data.message.length,
      },
      'Failed to refine Agent profile prompt',
    );
    return c.json({ error: message }, message.includes('未配置') ? 503 : 502);
  }
});

agentProfileRoutes.patch('/:id', authMiddleware, async (c) => {
  const user = c.get('user') as AuthUser;
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => ({}));
  const parsed = AgentProfilePatchSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid request body' }, 400);
  }
  if (isUnauthorizedHostClaudeContext(user, parsed.data.runtime_policy)) {
    return c.json({ error: 'host_claude context requires an admin role' }, 403);
  }
  if (isUnauthorizedHostSkills(user, parsed.data.runtime_policy)) {
    return c.json({ error: 'host skills require an admin role' }, 403);
  }
  if (
    parsed.data.name === undefined &&
    parsed.data.identity_prompt === undefined &&
    parsed.data.soul_prompt === undefined &&
    parsed.data.agents_prompt === undefined &&
    parsed.data.tools_prompt === undefined &&
    parsed.data.prompt_mode === undefined &&
    parsed.data.include_claude_preset === undefined &&
    parsed.data.avatar_emoji === undefined &&
    parsed.data.avatar_color === undefined &&
    parsed.data.model_config_id === undefined &&
    parsed.data.runtime_policy === undefined &&
    parsed.data.run_as === undefined &&
    parsed.data.service_grants === undefined
  ) {
    return c.json({ error: 'No changes provided' }, 400);
  }
  return withCapabilityScopeLocks(
    [SYSTEM_CAPABILITY_LOCK_KEY, userCapabilityLockKey(user.id)],
    () =>
      withAgentProfileLocks([id], async () => {
        // Membership mutations for this profile use the same lock. Reading the
        // profile and workspace snapshot here prevents a new A-owned workspace
        // from being published between snapshot and post-commit cleanup.
        const existing = manageableProfile(user, id);
        if (!existing) return c.json({ error: '智能体配置不存在' }, 404);
        const profileOrgId = getResourceOrgId({
          type: 'profile',
          id: existing.id,
        });
        if (!profileOrgId) return c.json({ error: '智能体配置不存在' }, 404);
        const nextRunAs = parsed.data.run_as ?? existing.run_as;
        let nextServiceGrants = parsed.data.service_grants;
        if (nextRunAs === 'member') {
          if (nextServiceGrants && nextServiceGrants.length > 0) {
            return c.json(
              { error: 'member 型智能体不能设置 service_grants' },
              400,
            );
          }
          nextServiceGrants = [];
        }
        if (nextServiceGrants !== undefined) {
          const grantCheck = validateServiceGrants({
            orgId: profileOrgId,
            runAs: nextRunAs,
            grants: nextServiceGrants,
          });
          if ('error' in grantCheck)
            return c.json({ error: grantCheck.error }, 400);
          nextServiceGrants = grantCheck.grants;
        }
        const modelSelection = parsed.data.model_config_id
          ? resolveModelConfigSelection(parsed.data.model_config_id)
          : undefined;
        if (modelSelection?.kind === 'not_found') {
          return c.json({ error: '所选模型配置不存在' }, 400);
        }
        if (modelSelection?.kind === 'refused') {
          return c.json(modelSelection.refusal, 400);
        }

        const effectiveRuntimePolicy =
          parsed.data.runtime_policy === undefined
            ? existing.runtime_policy
            : mergeAgentProfileRuntimePolicy(
                existing.runtime_policy,
                parsed.data.runtime_policy,
              );
        if (
          parsed.data.runtime_policy?.skills?.host !== undefined &&
          isUnauthorizedHostSkills(user, effectiveRuntimePolicy)
        ) {
          return c.json({ error: 'host skills require an admin role' }, 403);
        }
        if (hasEmptyCustomHostSkillSelection(effectiveRuntimePolicy)) {
          return c.json(
            { error: 'Custom host skills require at least one selected skill' },
            400,
          );
        }
        const invalidReferences = validateRuntimePolicyReferences(
          user.id,
          effectiveRuntimePolicy,
          user.role === 'admin',
        );
        if (hasInvalidRuntimePolicyReferences(invalidReferences)) {
          return c.json(
            {
              error: 'Runtime policy references unavailable capabilities',
              invalid_runtime_policy: invalidReferences,
            },
            400,
          );
        }

        // Direct DB/API consumers created before v48 may still have content in the
        // old identity column. Migrated and newly-created legacy HTTP profiles put
        // that all-purpose prompt in AGENTS. Route legacy PATCHes to whichever
        // representation the profile currently uses so retries remain no-ops.
        const legacyPromptTargetsIdentity =
          existing.identity_prompt.length > 0 &&
          existing.agents_prompt.length === 0;

        const sensitiveConfigurationChanged =
          (parsed.data.name !== undefined &&
            parsed.data.name !== existing.name) ||
          (usesFourPartPromptPayload(parsed.data)
            ? (parsed.data.identity_prompt !== undefined &&
                parsed.data.identity_prompt !== existing.identity_prompt) ||
              (parsed.data.soul_prompt !== undefined &&
                parsed.data.soul_prompt !== existing.soul_prompt) ||
              (parsed.data.agents_prompt !== undefined &&
                parsed.data.agents_prompt !== existing.agents_prompt) ||
              (parsed.data.tools_prompt !== undefined &&
                parsed.data.tools_prompt !== existing.tools_prompt)
            : parsed.data.identity_prompt !== undefined &&
              parsed.data.identity_prompt !==
                (legacyPromptTargetsIdentity
                  ? existing.identity_prompt
                  : existing.agents_prompt)) ||
          ((parsed.data.prompt_mode !== undefined ||
            parsed.data.include_claude_preset !== undefined) &&
            (parsed.data.prompt_mode ??
              promptModeFromLegacyPreset(parsed.data.include_claude_preset)) !==
              existing.prompt_mode) ||
          (parsed.data.runtime_policy !== undefined &&
            JSON.stringify(effectiveRuntimePolicy) !==
              JSON.stringify(
                normalizeAgentProfileRuntimePolicy(existing.runtime_policy),
              )) ||
          (parsed.data.model_config_id !== undefined &&
            parsed.data.model_config_id !== existing.model_config_id) ||
          (parsed.data.run_as !== undefined &&
            parsed.data.run_as !== existing.run_as) ||
          (parsed.data.service_grants !== undefined &&
            JSON.stringify(nextServiceGrants) !==
              JSON.stringify(existing.service_grants));

        let invalidatedRuntimeJids = 0;
        const fourPartPromptPayload = usesFourPartPromptPayload(parsed.data);
        const commit = () => {
          const promptUpdates = fourPartPromptPayload
            ? {
                identityPrompt: parsed.data.identity_prompt,
                soulPrompt: parsed.data.soul_prompt,
                agentsPrompt: parsed.data.agents_prompt,
                toolsPrompt: parsed.data.tools_prompt,
              }
            : {
                ...(legacyPromptTargetsIdentity
                  ? { identityPrompt: parsed.data.identity_prompt }
                  : { agentsPrompt: parsed.data.identity_prompt }),
              };
          return updateAgentProfile(id, existing.owner_user_id, {
            name: parsed.data.name,
            ...promptUpdates,
            promptMode:
              parsed.data.prompt_mode ??
              (parsed.data.include_claude_preset === undefined
                ? undefined
                : promptModeFromLegacyPreset(
                    parsed.data.include_claude_preset,
                  )),
            avatarEmoji: parsed.data.avatar_emoji,
            avatarColor: parsed.data.avatar_color,
            modelConfigId: parsed.data.model_config_id,
            runtimePolicy: parsed.data.runtime_policy,
            runAs: parsed.data.run_as,
            serviceGrants: nextServiceGrants,
          });
        };
        let profile;
        const deps = getWebDeps();
        const profileWorkspaces = deps
          ? listWorkspaceGroupsForAgentProfile(existing.owner_user_id, id)
          : [];
        const runtimeTargets: WorkspaceRuntimeQuiesceTarget[] = [
          ...profileWorkspaces.map((workspace) => ({
            folder: workspace.group.folder,
            primaryJid: workspace.jid,
          })),
          ...(deps ? sessionProfileRuntimeTargets(id) : []),
        ];
        const runtimeWasSafetyBlocked =
          deps != null && runtimeTargetsSafetyBlocked(deps, runtimeTargets);
        const shouldQuiesce =
          sensitiveConfigurationChanged || runtimeWasSafetyBlocked;
        const targets = shouldQuiesce ? runtimeTargets : [];
        if (shouldQuiesce && deps && targets.length > 0) {
          try {
            const result = await quiesceWorkspaceRunnersAroundCommit(
              deps,
              targets,
              {
                reason: `Agent profile ${id} sensitive configuration changed`,
                onPostCommitFailure: (runtimeJids) =>
                  deps.queue.blockGroupsForRuntimeSafety?.(
                    runtimeJids,
                    `Agent profile ${id} runtime cleanup failed after configuration commit`,
                  ),
              },
              commit,
            );
            profile = result.value;
            invalidatedRuntimeJids = result.runtimeJids.length;
            deps.queue.unblockGroupsForRuntimeSafety?.(result.runtimeJids);
          } catch (err) {
            if (!(err instanceof WorkspaceRuntimeQuiesceError)) throw err;
            const persistedProfile = err.persisted
              ? (err.committedValue as ReturnType<typeof commit>)
              : undefined;
            logger.error(
              { err, agentProfileId: id, persisted: err.persisted },
              err.persisted
                ? 'Agent profile persisted but post-commit runtime cleanup failed'
                : 'Agent profile update aborted before persistence',
            );
            return c.json(
              {
                error: err.persisted
                  ? '智能体配置已更新，但运行时清理失败；请重试相同请求'
                  : '无法停止活动工作区；智能体配置未更新',
                persisted: err.persisted,
                retryable: true,
                profile: persistedProfile,
              },
              503,
            );
          }
        } else {
          profile = commit();
        }
        if (!profile) return c.json({ error: '智能体配置不存在' }, 404);

        return c.json({
          profile,
          invalidated_runtime_jids: invalidatedRuntimeJids,
          ...selectionWarning(modelSelection),
        });
      }),
  );
});

agentProfileRoutes.get('/:id/prompt-versions', authMiddleware, (c) => {
  const user = c.get('user') as AuthUser;
  const id = c.req.param('id');
  const profile = manageableProfile(user, id);
  if (!profile) return c.json({ error: '智能体配置不存在' }, 404);
  return c.json({
    versions: listAgentProfilePromptVersions(id, profile.owner_user_id),
  });
});

agentProfileRoutes.post(
  '/:id/prompt-versions/:version/restore',
  authMiddleware,
  async (c) => {
    const user = c.get('user') as AuthUser;
    const id = c.req.param('id');
    const version = Number(c.req.param('version'));
    if (!Number.isSafeInteger(version) || version < 1) {
      return c.json({ error: 'Invalid prompt version' }, 400);
    }

    return withAgentProfileLocks([id], async () => {
      const existing = manageableProfile(user, id);
      if (!existing) return c.json({ error: '智能体配置不存在' }, 404);
      const target = getAgentProfilePromptVersion(
        id,
        existing.owner_user_id,
        version,
      );
      if (!target) return c.json({ error: 'Prompt version not found' }, 404);

      const promptChanged =
        target.identity_prompt !== existing.identity_prompt ||
        target.soul_prompt !== existing.soul_prompt ||
        target.agents_prompt !== existing.agents_prompt ||
        target.tools_prompt !== existing.tools_prompt ||
        target.prompt_mode !== existing.prompt_mode;
      const commit = () =>
        updateAgentProfile(id, existing.owner_user_id, {
          identityPrompt: target.identity_prompt,
          soulPrompt: target.soul_prompt,
          agentsPrompt: target.agents_prompt,
          toolsPrompt: target.tools_prompt,
          promptMode: target.prompt_mode,
          changeSource: 'restore',
          restoredFromVersion: version,
        });

      let profile;
      let invalidatedRuntimeJids = 0;
      const deps = getWebDeps();
      const profileWorkspaces = deps
        ? listWorkspaceGroupsForAgentProfile(user.id, id)
        : [];
      const runtimeTargets: WorkspaceRuntimeQuiesceTarget[] = [
        ...profileWorkspaces.map((workspace) => ({
          folder: workspace.group.folder,
          primaryJid: workspace.jid,
        })),
        ...(deps ? sessionProfileRuntimeTargets(id) : []),
      ];
      const runtimeWasSafetyBlocked =
        deps != null && runtimeTargetsSafetyBlocked(deps, runtimeTargets);
      const shouldQuiesce = promptChanged || runtimeWasSafetyBlocked;
      const targets = shouldQuiesce ? runtimeTargets : [];
      if (shouldQuiesce && deps && targets.length > 0) {
        try {
          const result = await quiesceWorkspaceRunnersAroundCommit(
            deps,
            targets,
            {
              reason: `Agent profile ${id} prompt version restored`,
              onPostCommitFailure: (runtimeJids) =>
                deps.queue.blockGroupsForRuntimeSafety?.(
                  runtimeJids,
                  `Agent profile ${id} runtime cleanup failed after prompt restore`,
                ),
            },
            commit,
          );
          profile = result.value;
          invalidatedRuntimeJids = result.runtimeJids.length;
          deps.queue.unblockGroupsForRuntimeSafety?.(result.runtimeJids);
        } catch (err) {
          if (!(err instanceof WorkspaceRuntimeQuiesceError)) throw err;
          return c.json(
            {
              error: err.persisted
                ? 'Prompt version was restored, but runtime cleanup failed; retry the same request'
                : 'Failed to quiesce active workspaces; prompt version was not restored',
              persisted: err.persisted,
              retryable: true,
              profile: err.persisted ? err.committedValue : undefined,
            },
            503,
          );
        }
      } else {
        profile = promptChanged ? commit() : existing;
      }

      return c.json({
        profile,
        restored_from_version: version,
        invalidated_runtime_jids: invalidatedRuntimeJids,
      });
    });
  },
);

agentProfileRoutes.delete('/:id', authMiddleware, async (c) => {
  const user = c.get('user') as AuthUser;
  const id = c.req.param('id');
  return withAgentProfileLocks([id], () => {
    // Target-profile validation in create/migrate is repeated under this same
    // lock, so either archive wins and publication is rejected, or membership
    // wins and archive observes the mapping and returns 409.
    const target = manageableProfile(user, id);
    if (!target) return c.json({ error: '智能体配置不存在' }, 404);
    const result = archiveAgentProfile(id, target.owner_user_id);
    if (result === 'not_found') {
      return c.json({ error: '智能体配置不存在' }, 404);
    }
    if (result === 'is_default') {
      return c.json({ error: '不能删除内置的 CommerceAgent 智能体' }, 400);
    }
    if (result === 'has_workspaces') {
      return c.json(
        {
          error: '该智能体仍拥有工作区；请先迁移或删除这些工作区',
        },
        409,
      );
    }
    if (result === 'has_mounts') {
      return c.json(
        {
          error: '该智能体仍有消息渠道挂载；请先解绑',
        },
        409,
      );
    }
    return c.json({ success: true });
  });
});

agentProfileRoutes.post('/:id/runtime-cleanup', authMiddleware, async (c) => {
  const user = c.get('user') as AuthUser;
  const id = c.req.param('id');
  return withCapabilityScopeLocks(
    [SYSTEM_CAPABILITY_LOCK_KEY, userCapabilityLockKey(user.id)],
    () =>
      withAgentProfileLocks([id], async () => {
        const profile = manageableProfile(user, id);
        if (!profile) return c.json({ error: '智能体配置不存在' }, 404);

        const deps = getWebDeps();
        const profileWorkspaces = deps
          ? listWorkspaceGroupsForAgentProfile(profile.owner_user_id, id)
          : [];
        if (!deps) {
          return c.json({
            success: true,
            cleaned_runtime_jids: 0,
            runtime_cleanup_pending: false,
          });
        }
        const targets: WorkspaceRuntimeQuiesceTarget[] = [
          ...profileWorkspaces.map((workspace) => ({
            folder: workspace.group.folder,
            primaryJid: workspace.jid,
          })),
          ...sessionProfileRuntimeTargets(id),
        ];
        if (targets.length === 0) {
          return c.json({
            success: true,
            cleaned_runtime_jids: 0,
            runtime_cleanup_pending: false,
          });
        }
        const runtimeJids = Array.from(
          new Set(
            targets.flatMap(
              (target) =>
                target.runtimeJids ??
                getWorkspaceRuntimeJids(deps, target.folder, target.primaryJid),
            ),
          ),
        );
        try {
          const result = await quiesceWorkspaceRunnersAroundCommit(
            deps,
            targets,
            {
              reason: `Retry pending runtime cleanup for Agent profile ${id}`,
              onPostCommitFailure: (failedRuntimeJids) =>
                deps.queue.blockGroupsForRuntimeSafety?.(
                  failedRuntimeJids,
                  `Agent profile ${id} runtime cleanup retry failed`,
                ),
            },
            () => undefined,
          );
          deps.queue.unblockGroupsForRuntimeSafety?.(result.runtimeJids);
          return c.json({
            success: true,
            cleaned_runtime_jids: result.runtimeJids.length,
            runtime_cleanup_pending: false,
          });
        } catch (err) {
          if (!(err instanceof WorkspaceRuntimeQuiesceError)) throw err;
          // Keep the profile fail-closed even if a cleanup-only retry fails
          // before its no-op commit. The original configuration is already
          // durable, so every user can safely retry this owner-scoped endpoint.
          deps.queue.blockGroupsForRuntimeSafety?.(
            runtimeJids,
            `Agent profile ${id} runtime cleanup retry failed`,
          );
          logger.error(
            { err, agentProfileId: id },
            'Agent profile runtime cleanup retry failed',
          );
          return c.json(
            {
              error: '工作区运行时清理失败，请重试',
              retryable: true,
              runtime_cleanup_pending: true,
            },
            503,
          );
        }
      }),
  );
});

agentProfileRoutes.get('/:id/workspaces', authMiddleware, async (c) => {
  const user = c.get('user') as AuthUser;
  const id = c.req.param('id');
  return withAgentProfileLocks([id], () => {
    const profile = manageableProfile(user, id);
    if (!profile) return c.json({ error: '智能体配置不存在' }, 404);

    const profileOrgId = getResourceOrgId({ type: 'profile', id });
    const groups = getAllRegisteredGroups();
    const workspaces = Object.entries(groups)
      .filter(([jid, group]) => {
        if (!jid.startsWith('web:')) return false;
        if (
          !profileOrgId ||
          getResourceOrgId({ type: 'group', id: jid }) !== profileOrgId
        ) {
          return false;
        }
        if (!can(user, { type: 'group', id: jid }, 'workspace.edit')) {
          return false;
        }
        const mapped =
          getWorkspaceAgentProfileId(group.folder) ??
          (group.is_home && group.created_by
            ? getOrCreateDefaultAgentProfile(group.created_by).id
            : null);
        return mapped === id;
      })
      .map(([jid, group]) => ({
        jid,
        name: group.name,
        folder: group.folder,
        is_home: !!group.is_home,
        execution_mode: group.executionMode ?? 'container',
        added_at: group.added_at,
        runtime_sessions: listWorkspaceRuntimeSessionsByWorkspace(jid).map(
          (session) => ({
            runtime_agent_id: session.runtime_agent_id,
            sdk_session_id: session.sdk_session_id,
            provider_id: session.provider_id,
            agent_profile_id: session.agent_profile_id,
            agent_profile_version: session.agent_profile_version,
            identity_hash: session.identity_hash,
            updated_at: session.updated_at,
          }),
        ),
      }));
    const workspaceJids = new Set(workspaces.map((workspace) => workspace.jid));
    const channelMounts = listAgentChannelMountsForProfile(id)
      .filter((mount) => workspaceJids.has(mount.workspace_jid))
      .map((mount) => ({
        channel_jid: mount.channel_jid,
        channel_type: mount.channel_type,
        workspace_jid: mount.workspace_jid,
        workspace_folder: mount.workspace_folder,
        session_id: mount.session_id ?? null,
        routing_mode: mount.routing_mode,
        reply_policy: mount.reply_policy,
        activation_mode: mount.activation_mode,
        audience_mode: mount.audience_mode,
        owner_im_id: mount.owner_im_id ?? null,
        updated_at: mount.updated_at,
      }));
    const deps = getWebDeps();
    const runtimeCleanupPending =
      deps != null &&
      [
        ...listWorkspaceGroupsForAgentProfile(user.id, id).flatMap(
          (workspace) =>
            getWorkspaceRuntimeJids(
              deps,
              workspace.group.folder,
              workspace.jid,
            ),
        ),
        ...sessionProfileRuntimeTargets(id).flatMap(
          (target) => target.runtimeJids ?? [],
        ),
      ].some((jid) => deps.queue.isGroupRuntimeSafetyBlocked?.(jid) ?? false);

    return c.json({
      profile,
      workspaces,
      channel_mounts: channelMounts,
      runtime_cleanup_pending: runtimeCleanupPending,
    });
  });
});

export default agentProfileRoutes;
