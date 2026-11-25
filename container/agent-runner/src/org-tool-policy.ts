/**
 * Organization-blocked tools arrive from the host already resolved. The runner
 * only forwards them to the SDK; it never widens or re-derives the list.
 */
export function resolveInputDisallowedTools(input: {
  agentProfile?: { disallowedTools?: string[] };
}): string[] | undefined {
  const tools = input.agentProfile?.disallowedTools;
  if (!tools || tools.length === 0) return undefined;
  return [...new Set(tools)];
}
