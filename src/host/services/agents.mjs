import { join } from 'node:path';
import { createAgentAvatarStore } from '../../agent-avatar-store.mjs';
/** Domain construction only; state belongs to this Host scope. */
export function createAgentServices({ storeDir: studioStoreDir, studioBuildPromise, deployments, serverClientPromise, managedRuntime, validateAgent }) {
    const agentAvatarStore = managedRuntime ? null : createAgentAvatarStore({ storeDir: join(studioStoreDir, 'agent-avatars') });
    const agentStorePromise = managedRuntime
        ? import('../../managed-runtime-definition.mjs').then(({ createManagedAgentStore }) => createManagedAgentStore(managedRuntime))
        : import('../../agent-store.mjs').then(({ createAgentStore }) => createAgentStore({ storeDir: join(studioStoreDir, 'agents'), validateAgent }));
    const agentCatalogPromise = import('../../agent-catalog.mjs').then(({ createAgentCatalog }) => createAgentCatalog({ store: () => agentStorePromise,
        builds: async (id) => (await studioBuildPromise).build.list(id), deployments: async () => (await deployments()).agents.list(),
        managedAgents: async query => {
            if (!serverClientPromise) return { items: [], warnings: [] };
            const items = [];
            try {
                const client = await serverClientPromise;
                let page = 1;
                let total = 0;
                do {
                    const options = { page, pageSize: 100, query: query.query || '', remoteOnly: true, managedRuntimeOnly: true };
                    const result = query.signal ? await client.listAgents(options, { signal: query.signal }) : await client.listAgents(options);
                    items.push(...(result.items || []));
                    total = Number(result.total) || items.length;
                    page += 1;
                } while (items.length < total && page < 100);
                const warnings = query.preservePartial && items.length < total
                    ? [{ code: 'CLOUD_CATALOG_INCOMPLETE', message: '托管 Runtime 列表只读取到部分结果' }] : [];
                return { items, warnings };
            } catch (error) {
                query.signal?.throwIfAborted();
                return { items: query.preservePartial ? items : [], warnings: [{ code: error?.code || 'CLOUD_CATALOG_UNAVAILABLE', message: '托管 Runtime 列表暂不可读取' }] };
            }
        } }));
    const listLocalBuildTargets = async () => { const studio = await studioBuildPromise; const agents = await (await agentStorePromise).list(); return (await Promise.all(agents.map(async (agent) => (await studio.build.list(agent.metadata.id)).map(build => ({ ...build, name: `${agent.metadata.name} · Revision ${build.revision}` }))))).flat().filter(build => build.status === 'SUCCEEDED'); };
    return { agentStorePromise, agentCatalogPromise, agentAvatarStore, listLocalBuildTargets };
}
