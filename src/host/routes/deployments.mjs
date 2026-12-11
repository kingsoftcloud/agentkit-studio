/** deployments operations; authentication and lifetime belong to the dispatcher. */
export function createDeploymentRoutes({ deployments }) {
    return async (endpoint, payload, signal) => {
        if (endpoint.startsWith('deployments/')) {
            const action = endpoint.slice('deployments/'.length);
            const { scopeAgentId, scopeDeploymentId } = payload || {};
            if (action === 'list' && (scopeAgentId !== undefined || scopeDeploymentId !== undefined)) {
                if (typeof scopeAgentId !== 'string' || !scopeAgentId.trim()
                    || (scopeDeploymentId !== undefined && (typeof scopeDeploymentId !== 'string' || !scopeDeploymentId.trim()))) {
                    return { ok: false, error: { code: 'DEPLOYMENT_SCOPE_INVALID', message: '部署查询范围无效' } };
                }
                try {
                    const receipts = await (await deployments()).workbenchReceipts();
                    signal?.throwIfAborted();
                    return { ok: true, value: { items: receipts.filter(item => item.agentId === scopeAgentId
                        && (scopeDeploymentId === undefined || item.id === scopeDeploymentId)) } };
                } catch {
                    signal?.throwIfAborted();
                    return { ok: false, error: { code: 'DEPLOYMENT_SCOPE_UNAVAILABLE', message: '当前云端范围的部署记录暂不可读取' } };
                }
            }
            const service = await deployments();
            if (action === 'runtimeLogs') return { ok: true, value: await service.runtimeLogs(payload, signal) };
            if (action === 'logs') return { ok: true, value: await service.logs(String(payload?.deploymentId || '')) };
            if (action === 'preparePublication') return { ok: true, value: await service.preparePublication(payload, signal) };
            if (action === 'publish') return { ok: true, value: await service.publish(payload, signal) };
            if (action === 'publications') return { ok: true, value: await service.publications(payload?.agentId, signal, payload?.limit) };
            if (action === 'verify') return { ok: true, value: await service.verify(payload, signal) };
            if (action === 'verifications') return { ok: true, value: await service.verifications(payload?.deploymentId, signal) };
            const value = await service[action](['prepare', 'create', 'prepareUpdate', 'applyUpdate'].includes(action) ? payload : String(payload?.deploymentId || ''));
            return { ok: true, value };
        }
    };
}
