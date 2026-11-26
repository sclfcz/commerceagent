/**
 * Client-side view of the canonical organization capability reference format
 * (`src/org-capability-refs.ts`). This only validates the registration form;
 * the server re-parses and re-validates every reference.
 */
export type OrgCapabilityRefKind =
  | 'skill'
  | 'host_skill'
  | 'mcp_server'
  | 'mcp_tool';

export interface ParsedOrgCapabilityRef {
  ref: string;
  kind: OrgCapabilityRefKind;
  wildcard: boolean;
  scope?: 'system' | 'user';
  id?: string;
  toolName?: string;
}

const ID_PATTERN = /^[A-Za-z0-9_.-]+$/;

function parseTypedId(
  value: string,
  prefix: 'skill:' | 'host_skill:',
): ParsedOrgCapabilityRef | null {
  const id = value.slice(prefix.length);
  if (!id) return null;
  if (id === '*') {
    return {
      ref: `${prefix}*`,
      kind: prefix === 'skill:' ? 'skill' : 'host_skill',
      wildcard: true,
    };
  }
  if (!ID_PATTERN.test(id)) return null;
  return {
    ref: `${prefix}${id}`,
    kind: prefix === 'skill:' ? 'skill' : 'host_skill',
    wildcard: false,
    id,
  };
}

export function parseOrgCapabilityRef(
  raw: string,
): ParsedOrgCapabilityRef | null {
  const value = raw.trim();
  if (!value) return null;
  if (value.startsWith('skill:')) return parseTypedId(value, 'skill:');
  if (value.startsWith('host_skill:'))
    return parseTypedId(value, 'host_skill:');
  if (!value.startsWith('mcp:')) return null;
  const rest = value.slice('mcp:'.length);
  if (rest === '*') {
    return { ref: 'mcp:*', kind: 'mcp_server', wildcard: true };
  }
  const [scope, ...tail] = rest.split(':');
  if (scope !== 'system' && scope !== 'user') return null;
  const serverAndTool = tail.join(':');
  if (!serverAndTool) return null;
  const hashIndex = serverAndTool.indexOf('#');
  if (hashIndex < 0) {
    if (!ID_PATTERN.test(serverAndTool)) return null;
    return {
      ref: `mcp:${scope}:${serverAndTool}`,
      kind: 'mcp_server',
      wildcard: false,
      scope,
      id: serverAndTool,
    };
  }
  const id = serverAndTool.slice(0, hashIndex);
  const toolName = serverAndTool.slice(hashIndex + 1);
  if (!ID_PATTERN.test(id) || !ID_PATTERN.test(toolName)) return null;
  return {
    ref: `mcp:${scope}:${id}#${toolName}`,
    kind: 'mcp_tool',
    wildcard: false,
    scope,
    id,
    toolName,
  };
}

/**
 * Whether one grant covers one reference. Mirrors `capabilityGrantCovers` in
 * `src/org-capability-refs.ts`; the server remains the authority.
 */
export function capabilityGrantCovers(
  grantRaw: string,
  refRaw: string,
): boolean {
  const grant = parseOrgCapabilityRef(grantRaw);
  const ref = parseOrgCapabilityRef(refRaw);
  if (!grant || !ref) return false;
  if (grant.wildcard) {
    if (grant.kind === 'mcp_server') {
      return ref.kind === 'mcp_server' || ref.kind === 'mcp_tool';
    }
    return grant.kind === ref.kind;
  }
  if (grant.kind === 'mcp_server' && ref.kind.startsWith('mcp')) {
    return grant.scope === ref.scope && grant.id === ref.id;
  }
  return grant.ref === ref.ref;
}

export function isGrantHeldBy(
  heldGrants: readonly string[],
  ref: string,
): boolean {
  return heldGrants.some((grant) => capabilityGrantCovers(grant, ref));
}

export function orgCapabilityKindLabel(kind: OrgCapabilityRefKind): string {
  switch (kind) {
    case 'skill':
      return 'Skill';
    case 'host_skill':
      return '宿主机 Skill';
    case 'mcp_server':
      return 'MCP Server';
    case 'mcp_tool':
      return 'MCP 工具';
  }
}

export function orgCapabilityRiskLabel(risk: string): string {
  switch (risk) {
    case 'money':
      return '资金';
    case 'write':
      return '写操作';
    default:
      return '只读';
  }
}

/** Validation message for the registration form; null means valid. */
export function orgCapabilityRefError(raw: string): string | null {
  const value = raw.trim();
  if (!value) return '请填写能力引用';
  if (value.includes('*'))
    return '登记时必须填写精确引用，通配符只用于岗位授予';
  const parsed = parseOrgCapabilityRef(value);
  if (!parsed) {
    return '格式应为 skill:<id>、host_skill:<id>、mcp:<system|user>:<id> 或 mcp:<system|user>:<id>#<tool>';
  }
  return null;
}
