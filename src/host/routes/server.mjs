/** server operations; authentication and lifetime belong to the dispatcher. */
const releaseReads = new Set(['ListVersions', 'ListAgentActivations', 'GetAgentVersionDiff', 'GetAgentDelivery']);

// The editor and the generic Action route must check the exact target and use
// the same cloud configuration through submission, even if settings change.
export async function submitCloudAgentUpdate({ configurationPromise, deploymentClientPromise, serverClient }, body, signal) {
    const configuration = await (await configurationPromise).resolve();
    await (await deploymentClientPromise).checkDeploymentPermission('update', body.AgentId, { signal, configuration });
    return serverClient.action('UpdateAgent', body, { signal }, configuration);
}

export function createServerActionRoutes({ serverClientPromise, deploymentClientPromise, models, syncModelCredential, describeGlobalModelCredential, configurationPromise, credentialsService }) {
    return async (endpoint, payload, signal) => {
        const serverClient = await serverClientPromise;
        if (endpoint === 'server/action') {
            const action = String(payload?.action || '');
            const body = payload?.payload && typeof payload.payload === 'object' ? payload.payload : {};
            // Raw MCP details may carry service credentials. Cloud mutations
            // also require the account-bound confirmation from platform/manage.
            if (action === 'GetMCP' || action === 'DeleteMCP')
                throw Object.assign(new Error('请在「我的资源」里查看或管理云端 MCP'), { code: 'ACTION_NOT_ALLOWED' });
            if (action === 'settings/get')
                return { ok: true, value: await models.settings() };
            if (action === 'settings/update')
                return { ok: true, value: await models.save(body) };
            if (action === 'models/catalog')
                return { ok: true, value: await models.catalog(String(body.profileId || '')) };
            if (action === 'models/probe')
                return { ok: true, value: await models.probe(body) };
            // The settings form's「探测接口」button. Read-only: it reports a
            // wire and never writes the profile.
            if (action === 'models/wire')
                return { ok: true, value: await models.probeWire(body, signal) };
            if (action === 'models/sync-credential')
                return { ok: true, value: await syncModelCredential() };
            if (action === 'models/credential-status')
                return { ok: true, value: await describeGlobalModelCredential({ configuration: await configurationPromise, credentials: credentialsService }) };
            if (action === 'GetAgent') {
                const value = await serverClient.getAgent(String(body.AgentId || body.agentId || ''));
                return { ok: true, value };
            }
            const resourceKinds = { ListKnowledgeBases: 'knowledge-base', ListMemoryInstances: 'memory-instance', ListMCPs: 'mcp', ListSkillWorkspaces: 'skill-space' };
            if (resourceKinds[action]) {
                const value = await serverClient.listResource(resourceKinds[action], body);
                return { ok: true, value };
            }
            if (action === 'UpdateAgent') {
                const value = await submitCloudAgentUpdate({ configurationPromise, deploymentClientPromise, serverClient }, body, signal);
                return { ok: true, value: value.data, requestId: value.requestId };
            }
            const value = releaseReads.has(action) ? await serverClient.action(action, body, { signal }) : await serverClient.action(action, body);
            return { ok: true, value: value.data, requestId: value.requestId };
        }
    };
}
