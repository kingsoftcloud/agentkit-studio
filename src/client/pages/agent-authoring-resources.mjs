export async function authoringResources(hostRemote, kind, runtime, signal) {
  const query = { kind, limit: 200, ...(kind === 'mcp' ? { catalog: 'custom-mcp' }
    : kind === 'skill' ? { source: 'local' }
    : runtime === 'harness' ? { runtimeType: runtime } : {}) };
  const first = await hostRemote.resources(query);
  const items = [...first.items];
  let cursor = first.nextCursor;
  while (cursor && !signal.aborted) {
    const page = await hostRemote.resources({ ...query, cursor });
    items.push(...page.items);
    cursor = page.nextCursor;
  }
  return { ...first, items };
}
