/**
 * Canonical organization capability references.
 *
 * One string format is shared by `org_capabilities.ref`, `org_roles.
 * capability_grants` and `agent_profiles.service_grants` (the same format the
 * v72 migration wrote):
 *
 *   skill:<id>                  user Skill
 *   host_skill:<id>             host ~/.claude Skill
 *   mcp:<scope>:<id>            managed MCP server (scope: system | user)
 *   mcp:<scope>:<id>#<tool>     one tool of that server
 *
 * Inherited selections are only valid as grants: `skill:*`, `host_skill:*`,
 * `mcp:*`. A bare `*` is deliberately not part of the format.
 */

export const ORG_CAPABILITY_WILDCARDS = [
  'skill:*',
  'host_skill:*',
  'mcp:*',
] as const;

export type OrgCapabilityKind =
  | 'skill'
  | 'host_skill'
  | 'mcp_server'
  | 'mcp_tool';
export type OrgManagedKind = 'skill' | 'host_skill' | 'mcp';
export type OrgMcpScope = 'system' | 'user';

export interface ParsedOrgCapabilityRef {
  /** Normalized reference string. */
  ref: string;
  kind: OrgCapabilityKind;
  managedKind: OrgManagedKind;
  wildcard: boolean;
  scope?: OrgMcpScope;
  id?: string;
  toolName?: string;
}

const ID_PATTERN = /^[A-Za-z0-9_.-]+$/;
const TOOL_PATTERN = /^[A-Za-z0-9_.-]+$/;

function parseTypedId(
  raw: string,
  prefix: 'skill:' | 'host_skill:',
): ParsedOrgCapabilityRef | null {
  if (!raw.startsWith(prefix)) return null;
  const id = raw.slice(prefix.length);
  if (id === '*') {
    return {
      ref: `${prefix}*`,
      kind: prefix === 'skill:' ? 'skill' : 'host_skill',
      managedKind: prefix === 'skill:' ? 'skill' : 'host_skill',
      wildcard: true,
    };
  }
  if (!ID_PATTERN.test(id)) return null;
  return {
    ref: `${prefix}${id}`,
    kind: prefix === 'skill:' ? 'skill' : 'host_skill',
    managedKind: prefix === 'skill:' ? 'skill' : 'host_skill',
    wildcard: false,
    id,
  };
}

/**
 * Parse and normalize a capability reference. Returns null for a second
 * format (for example `system:<id>`), unknown wildcards or malformed ids.
 */
export function parseOrgCapabilityRef(
  raw: unknown,
): ParsedOrgCapabilityRef | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value) return null;
  const skill = parseTypedId(value, 'skill:');
  if (skill) return skill;
  const hostSkill = parseTypedId(value, 'host_skill:');
  if (hostSkill) return hostSkill;

  if (!value.startsWith('mcp:')) return null;
  const rest = value.slice('mcp:'.length);
  if (rest === '*') {
    return {
      ref: 'mcp:*',
      kind: 'mcp_server',
      managedKind: 'mcp',
      wildcard: true,
    };
  }
  const [scopeRaw, ...tail] = rest.split(':');
  if (scopeRaw !== 'system' && scopeRaw !== 'user') return null;
  const serverAndTool = tail.join(':');
  if (!serverAndTool) return null;
  const hashIndex = serverAndTool.indexOf('#');
  if (hashIndex < 0) {
    if (!ID_PATTERN.test(serverAndTool)) return null;
    return {
      ref: `mcp:${scopeRaw}:${serverAndTool}`,
      kind: 'mcp_server',
      managedKind: 'mcp',
      wildcard: false,
      scope: scopeRaw,
      id: serverAndTool,
    };
  }
  const id = serverAndTool.slice(0, hashIndex);
  const toolName = serverAndTool.slice(hashIndex + 1);
  if (!ID_PATTERN.test(id) || !TOOL_PATTERN.test(toolName)) return null;
  return {
    ref: `mcp:${scopeRaw}:${id}#${toolName}`,
    kind: 'mcp_tool',
    managedKind: 'mcp',
    wildcard: false,
    scope: scopeRaw,
    id,
    toolName,
  };
}

export function normalizeOrgCapabilityRef(raw: unknown): string | null {
  return parseOrgCapabilityRef(raw)?.ref ?? null;
}

/** SDK tool name for a tool-level reference: `mcp__<server>__<tool>`. */
export function orgCapabilityRefToSdkToolName(raw: unknown): string | null {
  const parsed = parseOrgCapabilityRef(raw);
  if (!parsed || parsed.kind !== 'mcp_tool') return null;
  return `mcp__${parsed.id}__${parsed.toolName}`;
}

/**
 * Whether one grant covers one capability reference.
 *
 * - `skill:*` / `host_skill:*` cover every exact reference of that kind.
 * - `mcp:*` covers every MCP server and tool reference.
 * - `mcp:<scope>:<id>` covers that server and all of its tool references.
 * - A tool reference covers only itself.
 */
export function capabilityGrantCovers(
  grantRaw: unknown,
  refRaw: unknown,
): boolean {
  const grant = parseOrgCapabilityRef(grantRaw);
  const ref = parseOrgCapabilityRef(refRaw);
  if (!grant || !ref) return false;
  if (grant.wildcard) return grant.managedKind === ref.managedKind;
  if (grant.kind === 'mcp_server' && ref.managedKind === 'mcp') {
    return grant.scope === ref.scope && grant.id === ref.id;
  }
  return grant.ref === ref.ref;
}

export function capabilityRefsCoveredBy(
  grants: readonly string[],
  ref: string,
): boolean {
  return grants.some((grant) => capabilityGrantCovers(grant, ref));
}

/** Canonical grant list: parsed, de-duplicated, sorted. */
export function normalizeCapabilityGrantList(
  grants: readonly unknown[] | null | undefined,
): string[] {
  if (!grants) return [];
  const normalized = grants
    .map((grant) => normalizeOrgCapabilityRef(grant))
    .filter((grant): grant is string => Boolean(grant));
  return [...new Set(normalized)].sort();
}
