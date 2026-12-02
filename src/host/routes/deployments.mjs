/** deployments operations; authentication and lifetime belong to the dispatcher. */
import { createStudioReleaseSubmission } from '../services/studio-release-submission.mjs';

export function createDeploymentRoutes({ deployments, deploymentClientPromise }) {
    const release = createStudioReleaseSubmission({ deployments, deploymentClientPromise });
    return async (endpoint, payload, signal) => {
        if (endpoint.startsWith('deployments/')) {
            const action = endpoint.slice('deployments/'.length);
            if (action === 'release-preview') return { ok: true, value: await release.preview(payload, signal) };
            if (action === 'release-submit') return { ok: true, value: await release.submit(payload, signal) };
            if (action === 'rollback-source') return { ok: true, value: await (await deployments()).previewRollbackSource(payload, signal) };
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
            if (action === 'verify') return { ok: true, value: await service.verify(payload, signal) };
            if (action === 'verifications') return { ok: true, value: await service.verifications(payload?.deploymentId, signal) };
            if (action === 'cloudVerifications') return { ok: true, value: await service.cloudVerifications(payload?.cloudAgentId, signal) };
            const value = await service[action](['prepare', 'create', 'prepareUpdate', 'applyUpdate'].includes(action) ? payload : String(payload?.deploymentId || ''));
            return { ok: true, value };
        }
    };
}
