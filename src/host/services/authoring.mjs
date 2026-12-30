import { listStudioResources, paginateResources } from '../../resource-catalog.mjs';

export function createAuthoringServices({ serverClientPromise, localMcpStorePromise, skillDiscoveryPromise, getModels, getTemplateAuthoring }) {
  const authoringRemoteFactory = async signal => ({
    exchangeSession: async () => {},
    resources: async search => {
      const query = Object.fromEntries(new URLSearchParams(search));
      const { kind } = query;
      if (kind === 'model') {
        // Use the same live profiles as native Sessions. Gateway-only entries
        // cannot identify a configured connection for a new Agent.
        const models = getModels();
        const { modelProfiles } = await models.settings();
        const enabled = modelProfiles.filter(profile => profile.enabled !== false);
        const resolved = await Promise.allSettled(enabled.map(profile => models.profile(profile.id)));
        return paginateResources(enabled.flatMap((profile, index) => resolved[index].value?.id === profile.id
          ? [{ resourceId: profile.id, name: profile.displayName || profile.modelName || profile.id, contract: { model: profile.modelName } }]
          : []), query);
      }
      if (kind !== 'skill' && kind !== 'mcp') return { items: [] };
      return listStudioResources({
        query: { ...query, ...(kind === 'skill' ? { source: 'local' } : { catalog: 'custom-mcp' }) },
        localMcpStore: await localMcpStorePromise, skillDiscovery: await skillDiscoveryPromise,
        serverClient: await serverClientPromise, signal,
      });
    },
    quickAuthorAgent: async payload => {
      const record = await getTemplateAuthoring().create({ ...payload, bindings: payload?.spec?.bindings || {} });
      return { metadata: record.metadata, spec: record.spec };
    },
  });
  return { authoringRemoteFactory };
}
