/**
 * Deterministic model-facing MCP tool name disambiguation.
 *
 * Non-colliding tool names are preserved verbatim for full backwards
 * compatibility. When multiple bound MCP servers (or a builtin tool and an
 * MCP server) expose the same tool name, colliding entries receive a stable
 * server-scoped suffix (bounded to 64 characters) while callers retain the
 * original upstream MCP tool name (`mcpToolName` / `boundName`) for execution.
 */
export function disambiguateMcpToolName(rawName, resourceId, seenNames) {
  const base = String(rawName || '').trim();
  if (!base) return '';
  if (!seenNames?.has(base)) return base;
  const stripped = String(resourceId || '').trim().replace(/^mcp[_-]/i, '');
  const slug = stripped.replace(/[^A-Za-z0-9_-]/g, '_').replace(/^_+|_+$/g, '').slice(0, 8) || 'mcp';
  const makeCandidate = suffix => {
    const maxBase = Math.max(1, 64 - suffix.length);
    return `${base.slice(0, maxBase)}${suffix}`;
  };
  let candidate = makeCandidate(`__${slug}`);
  let index = 2;
  while (seenNames.has(candidate)) {
    candidate = makeCandidate(`__${slug}_${index++}`);
  }
  return candidate;
}
