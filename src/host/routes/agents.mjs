/** agents operations; authentication and lifetime belong to the dispatcher. */
import { STUDIO_DEFAULT_AUTHORING_RUNTIME } from '../../authoring-defaults.mjs';
import { releaseAgentPresets } from '../../agent-preset-admission.mjs';
import { deletionState } from '../../deployment-versions.mjs';
import { clampExecutionMode, readExecutionMode } from '../../execution-policy.mjs';
import { createCloudSessionRoutes } from '../../cloud-session-operations.mjs';
import { KSXC_CLOUD_WPS_AUTH, KSXC_ENV_AUTH, ksxcAuthEnvironment } from '../../ksxc-auth-env.mjs';
import { ksxcCloudWpsModels, ksxcEnvironmentModels } from '../services/ksxc-auth-env.mjs';
import { ksxcAgentPreference } from '../services/ksxc.mjs';
import { assertKsxcCatalogModel } from '../../providers/ksxc-runtime.mjs';
import { createAgentWorkbench } from '../services/agent-workbench.mjs';
import { createAgentAvatars } from '../services/agent-avatars.mjs';
import { submitCloudAgentUpdate } from './server.mjs';
import { cloudRouteUnavailable, normalizeFailureStage, traceIdentifier } from '../../cloud-chat-contract.mjs';

export function createAgentRoutes({ agentStorePromise, agentCatalogPromise, agentAvatarStore, studioBuildPromise, configurationPromise, deployments, deploymentClientPromise, getAdmission, serverClientPromise, templateAuthoring, cloudExecutionModes, ksxcAuthDrafts, cloudChat, getNativeDshCarrier }) {
    const cloudSessions = createCloudSessionRoutes({ serverClientPromise, getNativeDshCarrier });
    const workbench = createAgentWorkbench({ agentStorePromise, agentCatalogPromise, studioBuildPromise, configurationPromise, deployments, serverClientPromise });
    const avatars = agentAvatarStore && createAgentAvatars({ store: agentAvatarStore, agentStorePromise, deployments, workbench });
    async function restoreDraft(payload, signal, commit) {
        const sourceChanged = () => ({ ok: false, error: { code: 'AGENT_RESTORE_SOURCE_CHANGED', message: '云端来源或核对结果已变化，请重新检查恢复来源' } });
        if (commit && (typeof payload?.proof !== 'string' || !/^[a-f0-9]{64}$/.test(payload.proof))) return sourceChanged();
        try {
            const store = await agentStorePromise;
            const candidate = await (await deployments()).draftRestoreSource(payload || {}, signal);
            const { definition, source, proof } = candidate;
            const { id: localAgentId, name: agentName } = definition.metadata;
            if (await store.get(localAgentId)) {
                return { ok: false, error: { code: 'AGENT_RESTORE_DRAFT_EXISTS', message: '当前工作区已存在同一个 Agent 的草稿', details: { agentId: localAgentId } } };
            }
            if (!commit) return { ok: true, value: { ...source, localAgentId, agentName, proof } };
            if (proof !== payload.proof) return sourceChanged();
            const record = await store.restoreDraft(candidate, { signal });
            workbench.invalidate();
            return { ok: true, value: { localAgentId, cloudAgentId: source.cloudAgentId, deploymentId: source.deploymentId, revision: record.metadata.revision } };
        } catch (error) {
            signal?.throwIfAborted();
            if (commit && error?.code === 'AGENT_RESTORE_SOURCE_UNAVAILABLE') return sourceChanged();
            const trusted = error?.code?.startsWith('AGENT_RESTORE_');
            return { ok: false, error: { code: trusted ? error.code : 'AGENT_RESTORE_FAILED',
                message: trusted ? error.message : '本地草稿恢复未完成', ...(trusted && error.details ? { details: error.details } : {}) } };
        }
    }
    return async (endpoint, payload, signal) => {
        if (endpoint.startsWith('agents/cloud-session')) return cloudSessions(endpoint, payload, signal);
        const serverClient = await serverClientPromise;
        if (endpoint === 'agents/restore-preview') return restoreDraft(payload, signal, false);
        if (endpoint === 'agents/restore-local') return restoreDraft(payload, signal, true);
        if (endpoint === 'agents/avatar-set') {
            if (!avatars) return { ok: false, error: { code: 'AGENT_AVATAR_UNAVAILABLE', message: '当前 Studio 不支持自定义头像' } };
            try {
                return { ok: true, value: await avatars.set(payload, signal) };
            } catch (error) {
                signal?.throwIfAborted();
                const expected = error?.code?.startsWith('AGENT_AVATAR_');
                return { ok: false, error: { code: expected ? error.code : 'AGENT_AVATAR_WRITE_FAILED', message: expected ? error.message : '头像保存失败，请重试' } };
            }
        }
        if (endpoint === 'agents/local-delete') {
            const store = await agentStorePromise;
            try {
                const record = await store.get(String(payload?.agentId || ''));
                if (!record)
                    return { ok: false, error: { code: 'AGENT_NOT_FOUND', message: '本地 Agent 不存在', details: {} } };
                const removed = await store.remove(String(payload.agentId));
                workbench.invalidate();
                ksxcAuthDrafts?.delete(record.metadata.id);
                await releaseAgentPresets(getAdmission, record.metadata.id,
                    { local: true, revision: removed?.revision ?? record.metadata.revision });
                return { ok: true, value: { agentId: String(payload.agentId), deleted: true } };
            }
            catch (error) {
                return { ok: false, error: { code: error?.code || 'LOCAL_AGENT_FAILED', message: error instanceof Error ? error.message : String(error), details: {} } };
            }
        }
        if (endpoint === 'agents/create-local' || endpoint === 'agents/local-get' || endpoint === 'agents/update-local') {
            const store = await agentStorePromise;
            try {
                const id = String(payload?.agentId || '');
                const spec = payload?.spec;
                const usesEnvironment = spec?.runtime?.type === 'ksxc' && spec.runtime.authMode === KSXC_ENV_AUTH;
                const usesCloudWps = spec?.runtime?.type === 'ksxc' && spec.runtime.authMode === KSXC_CLOUD_WPS_AUTH;
                let environment, catalog;
                if (usesEnvironment) {
                    environment = payload.ksxcCredentials === undefined && ksxcAuthDrafts?.has(id)
                        ? ksxcAuthDrafts.get(id) : ksxcAuthEnvironment(payload.ksxcCredentials);
                    catalog = await ksxcEnvironmentModels(serverClient, environment, signal);
                } else if (usesCloudWps) {
                    catalog = await ksxcCloudWpsModels(serverClient, signal);
                }
                if (catalog) assertKsxcCatalogModel(catalog.items.map(({ resourceId }) => ({ id: resourceId })), ksxcAgentPreference(spec));
                if (endpoint === 'agents/create-local') {
                    const record = await templateAuthoring.create({
                        templateSource: payload?.templateSource,
                        name: payload?.name,
                        ...(payload?.slug === undefined ? {} : { slug: payload.slug }),
                        runtimeType: payload?.runtimeType || payload?.spec?.runtime?.type || STUDIO_DEFAULT_AUTHORING_RUNTIME,
                        description: payload?.description || payload?.spec?.description || '',
                        spec: payload?.spec || {},
                        bindings: payload?.bindings || payload?.spec?.bindings || {},
                    }, { ksxcCatalog: catalog });
                    workbench.invalidate();
                    if (usesEnvironment) ksxcAuthDrafts?.set(record.metadata.id, environment);
                    return { ok: true, value: { ...record, builds: [] } };
                }
                if (endpoint === 'agents/local-get')
                    return { ok: true, value: await store.get(String(payload?.agentId || '')) };
                const record = await store.update(String(payload?.agentId || ''), {
                    name: payload?.name, description: payload?.description ?? spec?.description,
                    spec: payload?.spec, bindings: payload?.bindings,
                    ...(payload?.expectedRevision === undefined ? {} : { expectedRevision: payload.expectedRevision }),
                }, { assertCurrent: () => !signal?.aborted });
                workbench.invalidate();
                if (usesEnvironment) ksxcAuthDrafts?.set(id, environment);
                else if (record.spec?.runtime?.authMode !== KSXC_ENV_AUTH) ksxcAuthDrafts?.delete(id);
                return { ok: true, value: { ...record, builds: [] } };
            }
            catch (error) {
                signal?.throwIfAborted();
                return { ok: false, error: { code: error?.code || 'LOCAL_AGENT_FAILED', message: error instanceof Error ? error.message : String(error), details: error?.details || {} } };
            }
        }
        if (endpoint === 'agents/update-cloud') {
            const agentId = String(payload?.agentId || '').trim();
            if (!agentId)
                return { ok: false, error: { code: 'INVALID_AGENT_ID', message: 'AgentId 不能为空', details: {} } };
            const { buildCloudAgentUpdate } = await import('../../server-client.mjs');
            const update = buildCloudAgentUpdate(agentId, {
                spec: payload?.spec || {},
                name: payload?.name,
                description: payload?.spec?.description,
            });
            await submitCloudAgentUpdate({ configurationPromise, deploymentClientPromise, serverClient }, update, signal);
            workbench.invalidate();
            try {
                return { ok: true, value: await serverClient.getAgent(agentId, { signal }) };
            }
            catch {
                return { ok: true, value: { metadata: { id: agentId, name: update.Name || agentId, revision: Number(payload?.revision || 1) + 1 }, spec: payload?.spec || {} } };
            }
        }
        if (endpoint === 'agents/rollback-preview') return { ok: true, value: await (await deployments()).prepareCloudRollback(payload, signal) };
        if (endpoint === 'agents/rollback-version') {
            try { return { ok: true, value: await (await deployments()).applyCloudRollback(payload, signal) }; }
            finally { workbench.invalidate(); }
        }
        if (endpoint === 'agents/managed-delete') {
            const agentId = String(payload?.agentId || '').trim();
            if (!/^ar-[A-Za-z0-9-]+$/.test(agentId)) {
                return { ok: false, error: { code: 'INVALID_AGENT_ID', message: 'AgentId 无效', details: {} } };
            }
            try {
                // API-created Studio Runtime rows have no local deployment
                // receipt. Read the server-owned identity first, then allow
                // the destructive deployment client only for ManagedRuntime;
                // an arbitrary cloud Agent must never become deletable merely
                // because its ID was pasted into the Studio UI.
                const agent = await serverClient.getAgent(agentId, { signal });
                const managed = agent?.managedRuntime === true
                    || String(agent?.deployment?.DeploymentType || agent?.deployment?.deploymentType || '').toLowerCase() === 'managedruntime';
                if (!managed) return { ok: false, error: { code: 'MANAGED_RUNTIME_REQUIRED', message: '仅支持删除通过 AgentEngine API 创建的 ManagedRuntime', details: { agentId } } };
                if (!deploymentClientPromise) return { ok: false, error: { code: 'CLOUD_DELETE_UNAVAILABLE', message: '云端删除客户端不可用', details: { agentId } } };
                const result = await (await deploymentClientPromise).forAgent(agentId).remove({ signal });
                const payload = result?.data ?? result;
                const state = deletionState(payload, agentId);
                if (!state) {
                    return { ok: false, error: { code: 'MANAGED_RUNTIME_DELETE_UNCONFIRMED', message: '暂时无法确认删除结果，请刷新列表核对实例状态。', details: { agentId } } };
                }
                workbench.invalidate();
                await releaseAgentPresets(getAdmission, agentId, { local: false });
                if (state === 'DELETING') return { ok: true, value: { agentId, state, deleted: false } };
                return { ok: true, value: { agentId, deleted: true, result: payload } };
            }
            catch (error) {
                return { ok: false, error: { code: error?.code || 'MANAGED_RUNTIME_DELETE_FAILED', message: error instanceof Error ? error.message : String(error), details: error?.details || {} } };
            }
        }
        if (endpoint === 'agents/list') {
            const result = await (await agentCatalogPromise).list(payload, { signal });
            return { ok: true, value: avatars && payload?.includeAvatars === true ? await avatars.catalog(result) : result };
        }
        if (endpoint === 'agents/workbench-list' || endpoint === 'agents/workbench') {
            try {
                if (endpoint === 'agents/workbench-list') {
                    const result = await workbench.list(payload, signal);
                    return { ok: true, value: avatars && payload?.includeAvatars !== false ? await avatars.list(result) : result };
                }
                const result = await workbench.get(payload, signal, { cache: true });
                return { ok: true, value: avatars ? await avatars.detail(result) : result };
            } catch (error) {
                signal?.throwIfAborted();
                return { ok: false, error: { code: error?.code || 'AGENT_WORKBENCH_UNAVAILABLE', message: error?.code ? error.message : 'Agent 工作台暂不可读取' } };
            }
        }
        if (endpoint === 'agents/execution-policy') {
            const agentId = String(payload?.agentId || '').trim();
            if (!agentId) return { ok: false, error: { code: 'INVALID_AGENT_ID', message: 'AgentId 不能为空', details: {} } };
            const connection = await (await deployments()).agents.connect(agentId, { conversation: true, signal });
            return { ok: true, value: { agentId, buildId: connection.agent.deployment.buildId,
                executionPolicy: connection.executionPolicy || null,
                allowedPermissionModes: connection.allowedPermissionModes || [],
                ...(connection.defaultPermissionMode ? { defaultPermissionMode: connection.defaultPermissionMode } : {}),
                executionModeSwitching: connection.executionModeSwitching === true,
                selectedPermissionMode: cloudExecutionModes ? await cloudExecutionModes.get(agentId) : null } };
        }
        if (endpoint === 'agents/execution-policy-set') {
            const agentId = String(payload?.agentId || '').trim();
            if (!agentId) return { ok: false, error: { code: 'INVALID_AGENT_ID', message: 'AgentId 不能为空', details: {} } };
            const mode = readExecutionMode(payload?.permissionMode);
            if (!mode) return { ok: false, error: { code: 'CLOUD_EXECUTION_MODE_INVALID', message: '云端执行权限无效', details: {} } };
            if (!cloudExecutionModes) return { ok: false, error: { code: 'CLOUD_EXECUTION_MODE_UNAVAILABLE', message: '云端执行权限尚未启用', details: {} } };
            // Verify ownership and the frozen image declaration before persisting.
            const connection = await (await deployments()).agents.connect(agentId, { conversation: true, signal });
            if (connection.executionModeSwitching !== true) return { ok: false, error: { code: 'CLOUD_EXECUTION_MODE_UNSUPPORTED', message: '当前云端镜像尚不支持切换执行权限，请更新实例镜像版本', details: {} } };
            const allowed = connection.allowedPermissionModes || [];
            const clamped = clampExecutionMode(mode, allowed.at(-1));
            if (!allowed.includes(clamped)) return { ok: false, error: { code: 'CLOUD_EXECUTION_MODE_DENIED', message: '该权限超出部署声明范围', details: {} } };
            const selectedPermissionMode = await cloudExecutionModes.set(agentId, clamped);
            return { ok: true, value: { agentId, selectedPermissionMode,
                allowedPermissionModes: allowed, executionPolicy: connection.executionPolicy || null } };
        }
        if (endpoint === 'agents/cloud-chat-readiness' || endpoint === 'agents/cloud-chat-interaction') {
            try {
                if (!cloudChat) throw cloudRouteUnavailable();
                const sessionId = traceIdentifier(payload?.sessionId);
                if (!sessionId) throw cloudRouteUnavailable();
                return { ok: true, value: await cloudChat.forSession(sessionId, signal, endpoint === 'agents/cloud-chat-interaction'
                    ? { interaction: payload } : { recover: payload.recover === true }) };
            } catch (error) {
                signal?.throwIfAborted();
                return { ok: false, error: { code: error?.code || 'CLOUD_CHAT_CHECK_FAILED',
                    message: error?.message || '云端对话暂不可用。',
                    details: { requestId: traceIdentifier(error?.requestId), failureStage: normalizeFailureStage(error?.failureStage) } } };
            }
        }
        if (endpoint === 'agents/preset-models') {
            const models = await getAdmission().modelChoices(payload?.presetId, payload?.cwd);
            return { ok: true, value: { models } };
        }
        if (endpoint === 'agents/ensure-preset') {
            let agentId = String(payload?.agentId || '').trim();
            if (!agentId)
                return { ok: false, error: { code: 'INVALID_AGENT_ID', message: 'AgentId 不能为空', details: {} } };
            try {
                const localStore = await agentStorePromise;
                const local = await localStore.get(agentId);
                const buildId = String(payload?.buildId || '').trim();
                const build = buildId ? await (await studioBuildPromise).build.resolve(agentId, buildId) : null;
                const value = local
                    ? await getAdmission().ensure(agentId, { cwd: payload?.cwd, requestedPresetId: payload?.presetId,
                        agent: build ? { ...build, metadata: { ...local.metadata, ...build.metadata, local: true } } : local })
                    : await getAdmission().ensure(agentId);
                if (value.local === false && cloudChat) await cloudChat.check({ agentId, presetId: value.presetId, signal });
                return { ok: true, value };
            }
            catch (error) {
                return { ok: false, error: {
                        code: error?.code || 'DSH_PRESET_ADMISSION_FAILED',
                        message: error instanceof Error ? error.message : String(error),
                        details: { ...error?.details, ...(traceIdentifier(error?.requestId) ? { requestId: error.requestId } : {}),
                            ...(normalizeFailureStage(error?.failureStage) ? { failureStage: error.failureStage } : {}) },
                    } };
            }
        }
        if (endpoint === 'agents/conversation-surface') {
            // A cloud Agent can run through the existing Session/Run Actions. A
            // local Studio Build is not required for this transport; Build is a
            // separate deployment concern and remains explicitly unsupported.
            const agentId = String(payload?.agentId || '').trim();
            if (!agentId)
                return { ok: false, error: { code: 'INVALID_AGENT_ID', message: 'AgentId 不能为空', details: {} } };
            try {
                const agent = await serverClient.getAgent(agentId, { signal });
                const sessionId = String(payload?.sessionId || '').trim();
                if (!sessionId)
                    return { ok: false, error: { code: 'INVALID_SESSION_ID', message: 'SessionId 不能为空', details: { agentId } } };
                try {
                    await serverClient.action('GetSession', { SessionId: sessionId }, { signal });
                }
                catch (error) {
                    if (error?.status !== 404)
                        throw error;
                    await serverClient.action('CreateSession', { AgentId: agentId, SessionId: sessionId, Tags: { source: 'agentkit-studio' } }, { signal });
                }
                const history = await serverClient.action('ListSessionEvents', { AgentId: agentId, SessionId: sessionId, Limit: 200 }, { signal });
                return { ok: true, value: { agentId, sessionId, transport: 'agentengine-action', events: history.data?.Events || [], watermark: history.data?.AfterSeqId || 0 } };
            }
            catch (error) {
                return { ok: false, error: {
                        code: error?.code === 'SERVER_ACTION_FAILED' && error?.status === 404 ? 'AGENT_NOT_FOUND' : (error?.code || 'CONVERSATION_SURFACE_FAILED'),
                        message: error instanceof Error ? error.message : String(error),
                        details: error?.details || {},
                    } };
            }
        }
    };
}
