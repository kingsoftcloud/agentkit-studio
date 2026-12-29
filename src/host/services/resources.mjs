import { join } from 'node:path';
import { ownAsyncResource } from '../runtime-bridge.mjs';
import { optionalResourceAdapter } from './optional-resource.mjs';
/** Domain construction only; state belongs to this Host scope. */
export function createResourceServices(ctx, { storeDir: studioStoreDir, portableRuntime, managedRuntime, credentialsService, serverClientPromise, resourceAdapterFactory, env: runtimeEnv }) {
    const declarationResources = managedRuntime?.declaration?.resources || {};
    // A ManagedRuntime with only inline MCP endpoints is self-contained: its
    // adapter must not wait for the optional Server/catalog or local Skill
    // domains. Those domains may be absent in a minimal production image, while
    // direct MCP discovery still has everything it needs in the manifest.
    const directManagedMcpOnly = Boolean(managedRuntime
      && Object.keys(declarationResources).every(key => key === 'mcp_servers')
      && Array.isArray(declarationResources.mcp_servers)
      && declarationResources.mcp_servers.length > 0
      && declarationResources.mcp_servers.every(item => typeof item?.endpoint === 'string' && item.endpoint && item.auth_mode !== 'oauth'));
    const skillDiscoveryPromise = directManagedMcpOnly
      ? Promise.resolve(undefined)
      : import('../../skill-discovery.mjs').then(({ createSkillDiscovery }) => createSkillDiscovery({ storeDir: join(studioStoreDir, 'skills') }));
    const resourceServerPromise = directManagedMcpOnly ? Promise.resolve(undefined) : serverClientPromise;
    const localMcpStorePromise = import('../../local-mcp-store.mjs').then(({ createLocalMcpStore }) => createLocalMcpStore({ storeDir: join(studioStoreDir, 'resources', 'mcp') }));
    const mcpProbePromise = import('../../mcp-probes.mjs').then(({ createMcpProbes }) => createMcpProbes({ storeDir: join(studioStoreDir, 'resources', 'mcp-probes'), localStore: () => localMcpStorePromise, adapters: () => resourceAdaptersPromise }));
    const resourceAdaptersPromise = ownAsyncResource(ctx, optionalResourceAdapter(Promise.all([
        skillDiscoveryPromise,
        resourceServerPromise,
        localMcpStorePromise,
    ]).then(async ([skillDiscovery, serverClient, localMcpStore]) => {
        const { createLocalResourceAdapters } = await import('../../local-resource-adapters.mjs');
        // ID-only managed MCP references must be resolved through the private
        // Server resource proxy. Keep only inline descriptors in this direct
        // store, otherwise an object with an undefined endpoint shadows the
        // proxy lookup and discovery fails with MCP_ENDPOINT_UNAVAILABLE.
        const managedMcpServers = new Map((managedRuntime?.declaration?.resources?.mcp_servers || [])
          .filter(item => typeof item?.endpoint === 'string' && item.endpoint)
          .map(item => [String(item.id), {
            resourceId: String(item.id), endpointUrl: item.endpoint, transport: item.transport || 'http',
            ...(item.env_refs ? { envRefs: item.env_refs } : {}),
            ...(item.auth_mode === 'oauth' ? { authMode: 'oauth', description: item.description, oauth: item.oauth } : {}),
          }]));
        const resourceStore = {
            get: async (id, options) => managedMcpServers.get(String(id)) || await portableRuntime?.resourceStore?.get(id) || await localMcpStore.get(id, options),
        };
        // MCP invocation identity is on by default. A third-party MCP server
        // with hand-written strict request validation can be admitted with
        // AGENTKIT_MCP_INVOCATION_IDENTITY=0 without patching the Host.
        const invocationIdentity = !/^(?:0|false|no|off)$/i.test(String(runtimeEnv?.AGENTKIT_MCP_INVOCATION_IDENTITY ?? '').trim());
        const adapters = await (resourceAdapterFactory || createLocalResourceAdapters)({ serverClient, skillDiscovery, credentials: credentialsService, resourceStore, invocationIdentity });
        if (managedRuntime?.declaration?.resources?.mcp_servers?.some(item => item.auth_mode === 'oauth')) {
            const { ManagedOAuth, oauthTool } = await import('../../oauth-harness/managed.mjs');
            const original = { listMcpTools: adapters.listMcpTools.bind(adapters), callMcpTool: adapters.callMcpTool.bind(adapters) };
            const oauth = new ManagedOAuth({ runtime: managedRuntime, env: runtimeEnv, ctx,
                directory: join(runtimeEnv.AGENTKIT_MANAGED_SESSIONS || join(runtimeEnv.AGENTKIT_HOME, 'managed-sessions'), 'oauth'), adapters: original });
            const binding = ref => managedMcpServers.get(typeof ref === 'string' ? ref : ref?.resourceId);
            adapters.listMcpTools = (ref, ...rest) => binding(ref)?.authMode === 'oauth'
                ? Promise.resolve([oauthTool(binding(ref))]) : original.listMcpTools(ref, ...rest);
            adapters.callMcpTool = (ref, name, args, options) => {
                const selected = binding(ref);
                if (selected?.authMode !== 'oauth') return original.callMcpTool(ref, name, args, options);
                if (name !== oauthTool(selected).name) throw Object.assign(new Error('MCP_TOOL_NOT_FOUND'), {code:'MCP_TOOL_NOT_FOUND'});
                return oauth.call(selected, args, options);
            };
            adapters.oauth = oauth;
            ctx.effect(() => () => oauth.close(), 'agentkit-studio: managed OAuth lifetime');
        }
        if (portableRuntime && managedRuntime) {
            const loadCloudSkill = adapters.loadSkill.bind(adapters);
            adapters.loadSkill = id => portableRuntime.localSkillIds.includes(id)
                ? portableRuntime.loadSkill(id) : loadCloudSkill(id);
        } else if (portableRuntime) {
            adapters.loadSkill = portableRuntime.loadSkill;
        }
        return adapters;
    })), 'agentkit-studio: resource adapter lifetime');
    return { skillDiscoveryPromise, localMcpStorePromise, mcpProbePromise, resourceAdaptersPromise };
}
