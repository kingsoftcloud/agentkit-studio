// Match products and service dependencies, not the CDN serving a logo or an archive.
const outsideCatalog = /腾讯\s*云|天御|腾讯组学|混元|tencent[-_.\s]*cloud|cloud\.tencent\.com|myqcloud\.com|cloudbase|tencent[-_]dlc|tchouse|(?:^|[^a-z])(?:qcloud|tccli|tcloud|cloudq|andonq|migraq|hunyuan)(?![a-z])/i;

export function isStudioTemplate(item) {
  const { id, name, description, tags, examples, roles, preset, dependencies, dependencySummary } = item;
  return !outsideCatalog.test(JSON.stringify([id, name, description, tags, examples, roles, preset,
    dependencies?.mcp, dependencies?.skills, dependencySummary?.skill, item.origin?.sourceId]));
}

export function resourcePage(items, { kind, query, limit, cursor, browse, topic } = {}, metadata = {}) {
  const needle = String(query || '').trim().toLowerCase();
  const topics = new Set();
  const matching = items.filter(item => {
    if (item.kind !== kind || (browse && (item.availability?.state === 'blocked' || !isStudioTemplate(item)))) return false;
    if (needle && ![item.name, item.description, item.preset?.key, item.topic, item.deliverable,
      ...item.tags || [], ...item.roles?.map(role => role.label) || []].join(' ').toLowerCase().includes(needle)) return false;
    if (item.topic) topics.add(item.topic);
    return !topic || item.topic === topic;
  });
  const page = Math.max(1, Math.trunc(Number(cursor)) || 1);
  const size = Math.max(1, Math.min(1000, Math.trunc(Number(limit)) || 60));
  const end = page * size;
  return { ...metadata, ...(browse && { topics: [...topics] }), items: matching.slice(end - size, end), total: matching.length,
    hasMore: end < matching.length, nextCursor: end < matching.length ? String(page + 1) : null };
}

export function selectCollection(directory, requested) {
  if (!requested) return directory;
  const featured = item => item.collection === 'studio';
  const hasFeatured = directory.items.some(featured);
  const hasCommunity = directory.items.some(item => !featured(item));
  const collection = hasFeatured && (!hasCommunity || requested === 'studio') ? 'studio' : 'community';
  const items = directory.items.filter(item => featured(item) === (collection === 'studio'));
  return { ...directory, items, total: items.length, collection, hasCollections: hasFeatured && hasCommunity };
}
