/** Catalog Studio-owned revisions and explicitly supported cloud runtimes. */
import { isRoutableRuntimeType, isManagedRuntimeType } from './runtime-contract.mjs';
function createdAt(item) {
  return Date.parse(String(item.metadata?.createdAt || item.createdAt || '').replace(/([+-]\d{2}:\d{2})Z$/, '$1')) || 0;
}
export const catalogAgentId = item => item.metadata?.id || item.id;
// Search matches name and ID only (#23852): a keyword unique to the
// description must not surface the Agent.
export const catalogAgentMatches = (item, needle) => !needle || [
  catalogAgentId(item), item.metadata?.slug, item.metadata?.name,
].filter(Boolean).join(' ').toLowerCase().includes(needle);
export const compareCatalogAgents = (a, b) => createdAt(b) - createdAt(a) || String(a.metadata?.id).localeCompare(String(b.metadata?.id));
export const catalogPagination = ({ page, limit }) => ({
  page: Math.max(1, Math.floor(Number(page) || 1)), pageSize: Math.min(100, Math.max(1, Math.floor(Number(limit) || 50))),
});
export function createAgentCatalog({ store, builds, deployments, managedAgents }) {
  async function inventory({ source = 'all', needle = '', includeDeploymentProjections = true, signal, configuration } = {}) {
    if (!['all', 'local', 'cloud'].includes(source)) throw Object.assign(new Error('Agent 来源无效'), { code: 'INVALID_QUERY' });
    const cloud = source === 'local' || !deployments || !includeDeploymentProjections ? { items: [], warnings: [] } : await deployments();
    const [managed, local] = await Promise.all([
      source === 'local' || !managedAgents ? { items: [], warnings: [] } : managedAgents({
        page: 1, pageSize: 100, query: needle, preservePartial: !includeDeploymentProjections, signal, ...(configuration ? { configuration } : {}),
      }),
      source === 'cloud' ? [] : Promise.resolve().then(store).then(localStore => localStore.list()),
    ]);
    const managedItems = (managed.items || []).filter(item => item.source === 'agentengine-managed-runtime'
      && item.managedRuntime === true && isManagedRuntimeType(item.spec?.runtime?.type));
    // A Studio deployment is also present in Server's Agent list. Prefer its
    // durable receipt because it carries the frozen version provenance needed
    // by the Studio cloud transport.
    const cloudItems = new Map();
    for (const item of [...(cloud.items || []).filter(item => item.source === 'studio-deployment' && item.deployment?.id), ...managedItems]) {
      const id = String(catalogAgentId(item));
      if (!cloudItems.has(id)) cloudItems.set(id, item);
    }
    const routable = item => isRoutableRuntimeType(item.spec?.runtime?.type);
    return { local: local.filter(routable), cloud: [...cloudItems.values()].filter(routable), warnings: [...(cloud.warnings || []), ...(managed.warnings || [])] };
  }

  const withBuilds = async item => !builds || item.source === 'studio-deployment' || item.source === 'agentengine-managed-runtime'
    ? item : { ...item, builds: await builds(catalogAgentId(item)) };

  async function list(query = {}) {
    const source = query.source || 'all';
    const { page, pageSize } = catalogPagination(query);
    const needle = String(query.query || '').trim().toLowerCase();
    const result = await inventory({ source, needle });
    const rows = [...result.local, ...result.cloud].filter(item => catalogAgentMatches(item, needle)).sort(compareCatalogAgents);
    const items = rows.slice((page - 1) * pageSize, page * pageSize);
    return { items: await Promise.all(items.map(withBuilds)), total: rows.length, page, pageSize, warnings: result.warnings, source: 'studio-catalog', collection: source };
  }
  return { list, inventory, withBuilds };
}
