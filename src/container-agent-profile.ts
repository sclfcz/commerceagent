import { resolveEffectiveAgentProfile } from './agent-profile-runtime.js';
import { buildAgentProfilePrompt } from './agent-profile-prompts.js';
import type { ContainerInput } from './container-runner.js';
import type { OrgEffectiveCapabilities } from './org-effective-capabilities.js';
import type { AgentProfile } from './types.js';

/**
 * The single projection from an (org-resolved) AgentProfile to ContainerInput.
 *
 * Invariant: with no registered organization capability the organization layer
 * passes the platform policy through and emits neither `runAs` nor
 * `disallowedTools`, so ContainerInput stays byte-identical to the platform
 * layer.
 */
export function toContainerAgentProfile(
  profile: AgentProfile | undefined,
  capabilities?: OrgEffectiveCapabilities | null,
): ContainerInput['agentProfile'] | undefined {
  // With capabilities the caller already ran both layers; re-running the
  // platform resolver would overwrite the organization identity hash.
  if (!capabilities) profile = resolveEffectiveAgentProfile(profile);
  if (!profile) return undefined;
  return {
    id: profile.id,
    name: profile.name,
    version: profile.version,
    isDefault: profile.is_default,
    identityHash: profile.identity_hash,
    identityPrompt: buildAgentProfilePrompt(profile),
    includeClaudePreset: profile.prompt_mode === 'append',
    modelConfigId: profile.model_config_id,
    runtimePolicy: capabilities?.resolvedPolicy ?? profile.runtime_policy,
    ...(capabilities?.runAs === 'member' ? { runAs: 'member' as const } : {}),
    ...(capabilities && capabilities.disallowedTools.length > 0
      ? { disallowedTools: capabilities.disallowedTools }
      : {}),
    ...(capabilities?.managedMcpServers
      ? { orgManagedMcpServers: capabilities.managedMcpServers }
      : {}),
  };
}
