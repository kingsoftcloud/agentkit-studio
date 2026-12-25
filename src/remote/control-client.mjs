import { callStudioOperation } from '../contracts/transport.mjs';

/** Accept the legacy control-plane list shape (a bare item array) beside the
 * current `{ items, catalog }` market envelope, so an older Web deployment
 * still renders the market instead of showing an empty list. */
function dshPluginMarketList(value) {
    return Array.isArray(value) ? { items: value, catalog: null } : value;
}

/** Shared product transport; credentials and providers remain in the Host. */
export function createProductClient(connection, { window = globalThis.window } = {}, extend) {
    const config = window.__AGENTKIT_STUDIO__ || {};
    const directServer = () => Boolean(connection?.rpc?.call) && (!config.controlPlane || config.controlPlane === 'agentengine-server');
    const useScheduleBridge = scope => scope === 'cloud' || directServer();
    const cloudScheduleScope = scope => scope === 'cloud' ? { scope } : {};
    // DSH embeds the product panel in an opaque srcdoc frame.  Packaged
    // local Hosts may omit the global control-plane marker even though the
    // authenticated Connection RPC is available.  Resource mutations must
    // still use the Node Host bridge in that mode; falling back to the old
    // REST surface loses local credentials before an MCP can be created.
    const bridgeAvailable = () => Boolean(connection?.rpc?.call);
    const localMcpId = resourceId => String(resourceId || '').startsWith('mcp-local-');
    const baseUrl = String(config.hostUrl || 'http://127.0.0.1:8789').replace(/\/$/, '');
    const streamBaseUrl = () => directServer() ? window.location.origin : baseUrl;
    let csrfToken = config.csrfToken || null;
    // `ksadk studio` puts its short-lived Host handoff in the launch URL
    // fragment (`#session=...`). Packaged DSH runs inject the same value
    // through `__AGENTKIT_STUDIO__`; accepting both keeps authoring routes
    // usable in either launch mode without a long-lived browser credential.
    const launchSessionToken = (() => {
        try {
            const params = new URLSearchParams(String(window.location.hash || '').replace(/^#/, ''));
            return params.get('session') || null;
        }
        catch {
            return null;
        }
    })();
    const sessionToken = config.sessionToken || launchSessionToken;
    let exchangePromise = null;
    async function ensureSession() {
        if (!sessionToken || csrfToken)
            return null;
        if (!exchangePromise) {
            exchangePromise = (async () => {
                const result = await request('/api/v1/system/session', { method: 'POST', body: JSON.stringify({ token: sessionToken }) });
                csrfToken = result?.csrfToken || csrfToken;
                return result;
            })().finally(() => { exchangePromise = null; });
        }
        return exchangePromise;
    }
    async function request(path, init = {}) {
        if (directServer() && path !== '/api/v1/system/session') {
            // In directServer mode no local Studio Host serves the REST
            // surface. Failing fast with a typed error beats a doomed fetch to
            // the default hostUrl that reports as "Studio Host 不可达".
            const unavailable = new Error(`云端控制面暂未提供 REST 合同（${path}）；该接口需 AgentEngine Server 开放对应 Action 或本地 Studio Host`);
            unavailable.code = 'CLOUD_CONTRACT_UNAVAILABLE';
            unavailable.details = { path };
            throw unavailable;
        }
        if (path !== '/api/v1/system/session' && sessionToken && !csrfToken)
            await ensureSession();
        const method = init.method || 'GET';
        if (method !== 'GET' && method !== 'HEAD' && !sessionToken) {
            const unavailable = new Error('Studio 本地会话未注入，请通过 Studio Host 启动 DSH');
            unavailable.code = 'HOST_SESSION_MISSING';
            throw unavailable;
        }
        const headers = new Headers(init.headers || {});
        headers.set('Accept', 'application/json');
        if (init.body !== undefined && !headers.has('Content-Type') && !(typeof FormData !== 'undefined' && init.body instanceof FormData))
            headers.set('Content-Type', 'application/json');
        if (method !== 'GET' && method !== 'HEAD' && csrfToken)
            headers.set('X-CSRF-Token', csrfToken);
        if (sessionToken)
            headers.set('X-AgentKit-Session', sessionToken);
        let response;
        try {
            response = await window.fetch(streamBaseUrl() + path, { ...init, method, headers, credentials: 'include' });
        }
        catch (error) {
            const unavailable = new Error('Studio Host 不可达');
            unavailable.code = 'HOST_UNAVAILABLE';
            unavailable.cause = error;
            throw unavailable;
        }
        const text = await response.text();
        let payload = null;
        if (text) {
            try {
                payload = JSON.parse(text);
            }
            catch {
                payload = { detail: text.slice(0, 256) };
            }
        }
        if (!response.ok) {
            const raw = payload?.error || payload || {};
            const error = new Error(raw.message || payload?.message || payload?.detail || ('Host request failed (' + response.status + ')'));
            error.code = raw.code || 'HOST_REQUEST_FAILED';
            error.status = response.status;
            error.details = raw.details;
            throw error;
        }
        return payload;
    }
    async function serverAction(action, payload = {}, signal) {
        if (!connection?.rpc?.call) {
            const error = new Error('AgentEngine Server 连接不可用');
            error.code = 'SERVER_CONNECTION_MISSING';
            throw error;
        }
        const result = await callStudioOperation(connection, 'server/action', { action, payload }, signal);
        if (!result?.ok) {
            const error = new Error(result?.error?.message || `${action} 请求失败`);
            error.code = result?.error?.code || 'SERVER_ACTION_FAILED';
            error.details = result?.error?.details;
            throw error;
        }
        return result.value;
    }
    // Cloud control-plane contract gaps must surface as typed, actionable
    // errors — never as the misleading local-Studio-Host "unreachable".
    function cloudUnsupported(what) {
        const error = new Error(`云端控制面暂未提供${what}合同；该资源面在 AgentEngine Server 开放对应 Action 前不可用`);
        error.code = 'CLOUD_CONTRACT_UNAVAILABLE';
        return Promise.reject(error);
    }
    // Local studio operations (builds/tasks) run inside the plugin Node
    // host; this helper reaches them over the authenticated bridge with a
    // local-Host REST fallback for packaged hosts.
    async function studioBridgeOperation(endpoint, payload, signal) {
        if (connection?.rpc?.call) {
            const result = await callStudioOperation(connection, endpoint, payload, signal);
            if (!result?.ok) {
                const error = new Error(result?.error?.message || 'Studio 本地任务请求失败');
                error.code = result?.error?.code || 'STUDIO_OPERATION_FAILED';
                error.status = result?.error?.details?.status || result?.error?.status;
                error.details = result?.error?.details;
                if (error.details?.reasonCode) error.reasonCode = error.details.reasonCode;
                throw error;
            }
            return result.value;
        }
        throw Object.assign(new Error('Studio 本地任务需要已连接的 Studio Host'), { code: 'HOST_CONNECTION_MISSING' });
    }
    async function runTemplateWorkflow(payload, onProgress = () => {}) {
      let operation = await studioBridgeOperation('template-workflows/start', payload);
      while (operation.status === 'running') {
        onProgress({ ...operation.progress, requestId: operation.requestId, cancellable: operation.cancellable });
        await new Promise(resolve => setTimeout(resolve, 180));
        operation = await studioBridgeOperation('template-workflows/status', { requestId: operation.requestId });
      }
      if (operation.status !== 'succeeded') throw Object.assign(new Error(operation.error?.message || '模板操作被中断，可重新尝试'), { code: operation.error?.code || 'TEMPLATE_OPERATION_FAILED' });
      return operation.result;
    }
    async function ensureDshPreset(agentId, buildId = '', presetId, cwd) {
        if (!connection?.rpc?.call) {
            const error = new Error('DSH Agent preset 准入需要已连接的 Studio Host');
            error.code = 'DSH_PRESET_HOST_CONNECTION_MISSING';
            throw error;
        }
        const result = await callStudioOperation(connection, 'agents/ensure-preset', { agentId, ...(buildId ? { buildId } : {}), ...(presetId ? { presetId } : {}), ...(cwd === undefined ? {} : { cwd }) });
        if (!result?.ok) {
            const error = new Error(result?.error?.message || 'DSH Agent preset 准入失败');
            error.code = result?.error?.code || 'DSH_PRESET_ADMISSION_FAILED';
            error.details = result?.error?.details;
            throw error;
        }
        return result.value;
    }
    async function syncModelCredential() {
        if (!connection?.rpc?.call)
            return { configured: false, source: 'host-unavailable' };
        const result = await callStudioOperation(connection, 'server/action', { action: 'models/sync-credential', payload: {} });
        if (!result?.ok) {
            const error = new Error(result?.error?.message || 'Studio 模型凭证同步失败');
            error.code = result?.error?.code || 'MODEL_CREDENTIAL_SYNC_FAILED';
            throw error;
        }
        return result.value || { configured: false, source: 'missing' };
    }
    async function modelCredentialStatus(signal) {
        if (!connection?.rpc?.call)
            throw Object.assign(new Error('Studio Host 尚未连接，请稍后重试'), { code: 'HOST_CONNECTION_MISSING' });
        const result = await callStudioOperation(connection, 'server/action', { action: 'models/credential-status', payload: {} }, signal);
        if (!result?.ok) {
            const error = new Error(result?.error?.message || 'Studio 模型凭证状态不可用');
            error.code = result?.error?.code || 'MODEL_CREDENTIAL_STATUS_FAILED';
            throw error;
        }
        return result.value || { configured: false, source: 'missing' };
    }
    async function studioCall(action, payload = {}, signal) {
        const result = await callStudioOperation(connection, 'server/action', { action, payload }, signal);
        if (!result?.ok)
            throw Object.assign(new Error(result?.error?.message || 'Studio 请求失败'), { code: result?.error?.code });
        return result.value;
    }
    // Skill discovery runs locally inside the plugin Node host over the
    // same authenticated bridge; the legacy Studio Host REST routes are
    // kept for a local-Host deployment only. Declared in factory scope so
    // every hostRemote method can reach it.
    async function skillBridgeCall(endpoint, payload = {}, signal) {
        if (connection?.rpc?.call) {
            const result = await callStudioOperation(connection, endpoint, payload, signal);
            if (!result?.ok) {
                const error = new Error(result?.error?.message || '本地 Skill 操作失败');
                error.code = result?.error?.code || 'SKILL_DISCOVERY_FAILED';
                error.details = result?.error?.details;
                throw error;
            }
            return result.value;
        }
        const bridgeByEndpoint = {
            'skills/discover': payload => request('/api/v1/catalog/skills:discover', { method: 'POST', body: JSON.stringify(payload) }),
            'skills/preview-discovered': ({ inspectionToken, candidateId, path }) => request('/api/v1/catalog/skills/discoveries/' + encodeURIComponent(inspectionToken) + '/candidates/' + encodeURIComponent(candidateId) + '/files' + (path ? '?path=' + encodeURIComponent(path) : '')),
            'skills/commit-discovered': ({ inspectionToken, candidateId, overwrite }) => request('/api/v1/catalog/skills/discoveries/' + encodeURIComponent(inspectionToken) + ':commit', { method: 'POST', body: JSON.stringify({ candidateId, overwrite }) }),
            'skills/preview-installed': ({ resourceId, path }) => request('/api/v1/catalog/skills/' + encodeURIComponent(resourceId) + '/files' + (path ? '?path=' + encodeURIComponent(path) : '')),
        };
        return bridgeByEndpoint[endpoint](payload);
    }
    return {
        computerConnection: signal => studioBridgeOperation('host/computer', {}, signal),
        get baseUrl() { return baseUrl; },
        health: signal => directServer() ? Promise.resolve({ status: 'ok', source: 'agentengine-server', controlPlane: true }) : request('/api/v1/system/health', { signal }),
        bootstrap: signal => directServer() ? Promise.resolve({ workspaceReady: true, source: 'agentengine-server' }) : request('/api/v1/system/bootstrap', { signal }),
        settings: signal => studioCall('settings/get', {}, signal),
        modelCatalog: profileId => studioCall('models/catalog', { profileId }),
        capabilityCatalog: () => studioCall('models/capability-catalog', {}),
        modelCatalogWithCards: profileId => studioBridgeOperation('models/catalog', { profileId, includeCards: true }),
        modelCards: () => studioBridgeOperation('models/cards', {}),
        probeModelEndpoint: payload => studioCall('models/probe', payload || {}),
        probeModelWire: (payload, signal) => studioBridgeOperation('models/wire', payload || {}, signal),
        probeModelEfforts: (payload, signal) => studioBridgeOperation('models/efforts', payload, signal),
        updateSettings: payload => studioCall('settings/update', payload),
        runtimes: signal => directServer()
            ? Promise.resolve({ items: [{ runtimeType: 'dsh-native', label: 'DSH Native Harness', source: 'dsh' }], source: 'dsh' })
            : request('/api/v1/catalog/runtimes', { signal }),
        // `/api/v1/agents` is an older collection endpoint in some Hosts and
        // returns an array; normalize it to the Studio `{ items }` contract.
        agentExecutionPolicy: agentId => studioBridgeOperation('agents/execution-policy', { agentId }),
        agentWorkbenchList: ({ page = 1, pageSize = 20, query = '', source, filter, publication, sort, includeAvatars, preferCached } = {}, signal) =>
            studioBridgeOperation('agents/workbench-list', {
                page, limit: pageSize, query, source, filter, publication, sort,
                ...(typeof preferCached === 'boolean' ? { preferCached } : {}),
                ...(includeAvatars === false ? { includeAvatars } : {}),
            }, signal),
        agentWorkbench: ({ agentId, deploymentId, preferCached, recoverSnapshot } = {}, signal) =>
            studioBridgeOperation('agents/workbench', { agentId, deploymentId, ...(preferCached === true ? { preferCached: true } : {}),
                ...(recoverSnapshot === true ? { recoverSnapshot: true } : {}) }, signal),
        previewCloudDraftRestore: (cloudAgentId, deploymentId, signal) => studioBridgeOperation('agents/restore-preview', { cloudAgentId, deploymentId }, signal),
        restoreCloudDraft: (cloudAgentId, deploymentId, proof, signal) => studioBridgeOperation('agents/restore-local', { cloudAgentId, deploymentId, proof }, signal),
        setAgentAvatar: (agentId, avatarUrl, signal) => studioBridgeOperation('agents/avatar-set', { agentId, avatarUrl }, signal),
        setAgentExecutionMode: (agentId, permissionMode) => studioBridgeOperation('agents/execution-policy-set', { agentId, permissionMode }),
        managedCloudSessions: (payload, signal) => studioBridgeOperation('agents/cloud-sessions', payload, signal),
        cloudSession: (payload, signal) => studioBridgeOperation('agents/cloud-session', payload, signal),
        sendCloudSession: (payload, signal) => studioBridgeOperation('agents/cloud-session-send', payload, signal),
        cancelCloudSession: (payload, signal) => studioBridgeOperation('agents/cloud-session-cancel', payload, signal),
        decideCloudSessionApproval: (payload, signal) => studioBridgeOperation('agents/cloud-session-approval', payload, signal),
        nativeDshTarget: signal => studioBridgeOperation('agents/cloud-session-native-target', {}, signal),
        observeCloudNativeDsh: (payload, signal) => studioBridgeOperation('agents/cloud-session-native-observe', payload, signal),
        agents: async ({ page = 1, pageSize = 50, query = '', source = 'all', includeAvatars = false } = {}) => {
            // DSH Web renders plugin UI in an opaque srcdoc frame.  Use the
            // authenticated Connection carrier for the local control plane;
            // direct cross-origin fetch is blocked before the DSH Host can answer.
            if (connection?.rpc?.call) {
                try {
                    const result = await callStudioOperation(connection, 'agents/list', { page, limit: pageSize, query, source, ...(includeAvatars ? { includeAvatars: true } : {}) });
                    if (result?.ok)
                        return Array.isArray(result.value) ? { items: result.value, page, pageSize } : result.value;
                    const error = new Error(result?.error?.message || 'Agent catalog unavailable');
                    error.code = result?.error?.code || 'HOST_REQUEST_FAILED';
                    throw error;
                }
                catch (serverError) {
                    // The local DSH Host remains a valid authoring/runtime fallback
                    // when the optional AgentEngine Server is offline. This does not
                    // fabricate data: the same authenticated Host catalog is read.
                    try {
                        const payload = await request('/api/v1/agents?' + new URLSearchParams({ limit: String(Math.min(pageSize, 100)), page: String(page), source, ...(query ? { query } : {}) }).toString());
                        return Array.isArray(payload) ? { items: payload } : payload;
                    }
                    catch {
                        throw serverError;
                    }
                }
            }
            const payload = await request('/api/v1/agents?' + new URLSearchParams({ limit: String(Math.min(pageSize, 100)), page: String(page), source, ...(query ? { query } : {}) }).toString());
            return Array.isArray(payload) ? { items: payload } : payload;
        },
        agent: id => directServer()
            ? (async () => {
                if (String(id).startsWith('ar-local-')) {
                    const local = await studioBridgeOperation('agents/local-get', { agentId: id });
                    if (local?.metadata?.id !== id) throw new Error('当前工作区找不到所选草稿。');
                    const builds = await studioBridgeOperation('builds/list', { agentId: id });
                    return { ...local, builds: Array.isArray(builds?.items) ? builds.items : [] };
                }
                const detail = await serverAction('GetAgent', { AgentId: id });
                try {
                    const local = await studioBridgeOperation('builds/list', { agentId: id });
                    return { ...detail, builds: Array.isArray(local?.items) ? local.items : [] };
                }
                catch {
                    return detail;
                }
            })()
            : request('/api/v1/agents/' + encodeURIComponent(id)),
        ensureDshPreset,
        presetModels: (presetId, cwd, signal) => studioBridgeOperation('agents/preset-models', { presetId, cwd }, signal),
        cloudChatReadiness: (sessionId, signal) => studioBridgeOperation('agents/cloud-chat-readiness', { sessionId, recover: true }, signal),
        cloudChatInteraction: (payload, signal) => studioBridgeOperation('agents/cloud-chat-interaction', payload, signal),
        syncModelCredential,
        modelCredentialStatus,
        teams: (action, payload = {}) => studioBridgeOperation(`teams/${action}`, payload),
        teamTemplates: (action, payload = {}) => studioBridgeOperation(`team-templates/${action}`, payload),
        templates: (query = {}) => studioBridgeOperation('templates/list', query),
        prepareTemplate: ref => studioBridgeOperation('templates/prepare', ref),
        planTemplateSummon: payload => studioBridgeOperation('templates/summon-plan', payload),
        summonTemplate: payload => studioBridgeOperation('templates/summon', payload),
        runTemplateWorkflow,
        cancelTemplateWorkflow: requestId => studioBridgeOperation('template-workflows/cancel', { requestId }),
        templateDefinition: ref => studioBridgeOperation('template-workflows/detail', ref),
        templateCache: () => studioBridgeOperation('template-workflows/cache', {}),
        clearTemplateCache: () => studioBridgeOperation('template-workflows/clearCache', {}),
        templateAvatar: ref => studioBridgeOperation('templates/avatar', ref),
        templateResources: query => studioBridgeOperation('template-resources/list', query),
        installTemplateResource: ref => studioBridgeOperation('template-resources/install', ref),
        prepareTemplateResource: ref => studioBridgeOperation('template-resources/prepare', ref),
        exportTemplate: (agentId, revision) => studioBridgeOperation('templates/export', { agentId, revision }),
        quickAuthorAgent: payload => directServer()
            ? studioBridgeOperation('agents/create-local', payload)
            : request('/api/v1/authoring/quick', { method: 'POST', body: JSON.stringify(payload) }),
        updateAgent: (id, spec, revision, name, ksxcCredentials) => directServer() && String(id).startsWith('ar-local-')
            ? studioBridgeOperation('agents/update-local', { agentId: id, spec, name, expectedRevision: revision, ...(ksxcCredentials === undefined ? {} : { ksxcCredentials }) })
            : directServer()
                ? studioBridgeOperation('agents/update-cloud', { agentId: id, spec, revision, name })
                : request('/api/v1/agents/' + encodeURIComponent(id) + (name ? '?name=' + encodeURIComponent(name) : ''), {
                    method: 'PUT',
                    headers: { 'If-Match': String(revision) },
                    body: JSON.stringify(spec),
                }),
        deleteLocalAgent: id => directServer() ? studioBridgeOperation('agents/local-delete', { agentId: id }) : Promise.reject(Object.assign(new Error('本地 Agent 删除需要 Studio Host'), { code: 'HOST_CONNECTION_MISSING' })),
        deleteManagedAgent: id => bridgeAvailable()
            ? studioBridgeOperation('agents/managed-delete', { agentId: id })
            : Promise.reject(Object.assign(new Error('删除托管 Runtime 需要已连接的 Studio Host'), { code: 'HOST_CONNECTION_MISSING' })),
        createBuild: (id, revision, idempotencyKey) => directServer()
            ? studioBridgeOperation('builds/create', { agentId: id, revision, idempotencyKey })
            : request('/api/v1/agents/' + encodeURIComponent(id) + '/builds', {
                method: 'POST',
                headers: { 'Idempotency-Key': idempotencyKey },
                body: JSON.stringify({ revision }),
            }),
        codexModels: () => studioBridgeOperation('models/codex'),
        exportPortableBuild: (agentId, buildId) => studioBridgeOperation('builds/export-portable', { agentId, buildId }),
        downloadBuild: (agentId, buildId) => studioBridgeOperation('builds/download', { agentId, buildId }),
        buildDefinition: (agentId, buildId, signal) => studioBridgeOperation('builds/definition', { agentId, buildId }, signal),
        prepareCloudRollback: (payload, signal) => studioBridgeOperation('agents/rollback-preview', payload, signal),
        applyCloudRollback: (payload, signal) => studioBridgeOperation('agents/rollback-version', payload, signal),
        prepareDeploymentUpdate: payload => studioBridgeOperation('deployments/prepareUpdate', payload),
        applyDeploymentUpdate: payload => studioBridgeOperation('deployments/applyUpdate', payload),
        verifyDeployment: (payload, signal) => studioBridgeOperation('deployments/verify', payload, signal),
        deploymentVerifications: (deploymentId, signal) => studioBridgeOperation('deployments/verifications', { deploymentId }, signal),
        prepareDeployment: payload => studioBridgeOperation('deployments/prepare', payload),
        preparePublication: (payload, signal) => studioBridgeOperation('deployments/preparePublication', payload, signal),
        publishAgent: payload => studioBridgeOperation('deployments/publish', payload),
        agentPublications: (agentId, signal, limit) => studioBridgeOperation('deployments/publications', { agentId, limit }, signal),
        refreshDeployment: (deploymentId, signal) => studioBridgeOperation('deployments/refresh', { deploymentId }, signal),
        repairDeploymentAccess: deploymentId => studioBridgeOperation('deployments/repairAccess', { deploymentId }),
        reconcileDeployment: deploymentId => studioBridgeOperation('deployments/reconcile', { deploymentId }),
        deploymentLogs: (deploymentId, signal) => studioBridgeOperation('deployments/logs', { deploymentId }, signal),
        runtimeInstances: (agentId, signal) => studioBridgeOperation('deployments/runtimeLogs', { agentId, listOnly: true }, signal),
        runtimeLogs: (agentId, instance, signal, release, range) => studioBridgeOperation('deployments/runtimeLogs', { agentId, instance, release, range }, signal),
        removeDeployment: deploymentId => studioBridgeOperation('deployments/remove', { deploymentId }),
        createDeployment: (buildId, payload, idempotencyKey) => directServer() ? studioBridgeOperation('deployments/create', { ...payload, buildId, idempotencyKey }) : request('/api/v1/builds/' + encodeURIComponent(buildId) + '/deployments', {
            method: 'POST',
            headers: { 'Idempotency-Key': idempotencyKey },
            body: JSON.stringify(payload),
        }),
        deployments: ({ agentId = '', deploymentId = '' } = {}) => directServer()
            ? studioBridgeOperation('deployments/list', agentId ? { scopeAgentId: agentId, ...(deploymentId ? { scopeDeploymentId: deploymentId } : {}) } : {})
            : request('/api/v1/deployments'),
        operations: ({ resourceId = '' } = {}) => directServer()
            ? studioBridgeOperation('operations/list', resourceId ? { resourceId } : {}).then(value => ({ items: Array.isArray(value?.items) ? value.items : [] }))
            : request('/api/v1/workspaces/operations'),
        cancelOperation: id => directServer()
            ? studioBridgeOperation('operations/cancel', { operationId: id })
            : request('/api/v1/operations/' + encodeURIComponent(id) + ':cancel', { method: 'POST' }),
        resources: options => {
            const value = typeof options === 'string' ? { kind: options, limit: 200 } : (options || {});
            if (!value.kind && bridgeAvailable())
                return Promise.reject(Object.assign(new Error('请选择资源类型'), { code: 'INVALID_RESOURCE_KIND' }));
            if (directServer()) {
                // Resource catalogs with a public Server Action read from the
                // authenticated control plane. The model catalog comes from the
                // configured model gateway's OpenAI-compatible /models endpoint
                // (same discovery the legacy Studio used) via the Node-side
                // model service. `skill` is the locally-imported skill catalog —
                // a local-Host contract with no cloud Action; the platform skill
                // workspace list lives under the `skill-space` kind instead.
                const cloudActions = {
                    mcp: 'ListMCPs',
                    'knowledge-base': 'ListKnowledgeBases',
                    'memory-instance': 'ListMemoryInstances',
                };
                const action = cloudActions[value.kind];
                if (value.kind === 'mcp') {
                    // MCPs can be authored in the local Host catalog. Merge that
                    // catalog with the cloud Action instead of sending a write/read
                    // request to a REST contract that direct Server mode does not
                    // expose.
                    return studioBridgeOperation('resources/list', value);
                }
                if (action) {
                    return serverAction(action, { Page: 1, PageSize: Math.min(Number(value.limit || 200), 100) })
                        .catch(() => request('/api/v1/catalog/resources?' + new URLSearchParams({ kind: value.kind, limit: String(value.limit || 20), ...(value.cursor ? { cursor: value.cursor } : {}), ...(value.query ? { query: value.query } : {}) }).toString()));
                }
                if (value.kind === 'model') {
                    return studioBridgeOperation('resources/list', value);
                }
                if (value.kind === 'tool' || value.kind === 'skill')
                    return studioBridgeOperation('resources/list', value);
            }
            if (value.kind === 'mcp' && bridgeAvailable())
                return studioBridgeOperation('resources/list', value);
            const params = new URLSearchParams();
            if (value.kind)
                params.set('kind', value.kind);
            params.set('limit', String(value.limit || 20));
            if (value.cursor)
                params.set('cursor', value.cursor);
            if (value.query)
                params.set('query', value.query);
            if (value.status)
                params.set('status', value.status);
            if (value.source)
                params.set('source', value.source);
            if (value.sort)
                params.set('sort', value.sort);
            if (value.kind === 'model' && value.runtimeType)
                params.set('runtimeType', value.runtimeType);
            return request('/api/v1/catalog/resources?' + params.toString());
        },
        // Resource lifecycle routes intentionally stay Host-owned.  The
        // catalog page uses these public contracts to create/probe MCPs and
        // to inspect/commit local Skills; it never writes the workspace from
        // the browser itself.
        createMcpResource: payload => bridgeAvailable()
            ? studioBridgeOperation('mcp/create', payload)
            : request('/api/v1/catalog/mcp-servers', { method: 'POST', body: JSON.stringify(payload) }),
        updateMcpResource: (resourceId, payload) => (bridgeAvailable() && localMcpId(resourceId))
            ? studioBridgeOperation('mcp/update', { resourceId, ...payload })
            : request('/api/v1/catalog/mcp-servers/' + encodeURIComponent(resourceId), { method: 'PUT', body: JSON.stringify(payload) }),
        createModelResource: payload => bridgeAvailable() ? studioBridgeOperation('models/create', payload) : request('/api/v1/catalog/model-profiles', { method: 'POST', body: JSON.stringify(payload) }),
        createToolResource: payload => request('/api/v1/catalog/tools', { method: 'POST', body: JSON.stringify(payload) }),
        deleteResource: (resourceId, scope = 'local', kind) => bridgeAvailable()
            ? studioBridgeOperation('resources/delete', { resourceId, scope, ...(kind ? { kind } : {}) })
            : kind === 'skill' ? Promise.reject(new Error('移除本地 Skill 需要连接 Studio Host'))
                : scope === 'cloud' ? Promise.reject(new Error('删除云端 MCP 需要连接 Studio Host'))
                    : request('/api/v1/catalog/resources/' + encodeURIComponent(resourceId), { method: 'DELETE' }),
        probeMcpResource: (resourceId, timeoutSeconds = 15) => (bridgeAvailable() && (localMcpId(resourceId) || directServer()))
            ? studioBridgeOperation('mcp/probe', { resourceId, timeoutSeconds })
            : request('/api/v1/catalog/mcp-servers/' + encodeURIComponent(resourceId) + ':probe?timeoutSeconds=' + encodeURIComponent(timeoutSeconds), { method: 'POST' }),
        // Skill discovery runs locally inside the plugin Node host over the
        // same authenticated bridge; the legacy Studio Host REST routes are
        // kept for a local-Host deployment only.
        discoverSkills: (scanPaths = [], { fromInstalled = false } = {}) => skillBridgeCall('skills/discover', {
            scanPaths: Array.isArray(scanPaths) ? scanPaths : [], ...(fromInstalled ? { fromInstalled: true } : {}),
        }),
        previewDiscoveredSkill: (inspectionToken, candidateId, path = '') => skillBridgeCall('skills/preview-discovered', { inspectionToken, candidateId, path }),
        commitDiscoveredSkill: (inspectionToken, candidateId, overwrite = false) => skillBridgeCall('skills/commit-discovered', { inspectionToken, candidateId, overwrite }),
        previewInstalledSkill: (resourceId, path = '') => skillBridgeCall('skills/preview-installed', { resourceId, path }),
        manageCloudResource: (payload, signal) => bridgeAvailable()
            ? studioBridgeOperation('platform/manage', payload, signal)
            : Promise.reject(new Error('云端资源管理需要连接 Studio Host')),
        platformResources: (kind, signal) => bridgeAvailable()
            ? studioBridgeOperation('platform/resources', { kind }, signal)
            : request('/api/v1/platform-resources?kind=' + encodeURIComponent(kind), { signal }),
        bootstrapPlatformResources: () => bridgeAvailable()
            ? Promise.reject(Object.assign(new Error('请在设置中配置云端凭证后刷新资源目录'), { code: 'CLOUD_CONFIGURATION_REQUIRED' }))
            : request('/api/v1/resource-connections:bootstrap', { method: 'POST' }),
        schedules: (agentId, scope = 'local', signal) => useScheduleBridge(scope) ? studioBridgeOperation('schedules/list', { agentId, scope }, signal) : request(agentId ? '/api/v1/agents/' + encodeURIComponent(agentId) + '/schedules' : '/api/v1/schedules', { signal }),
        scheduleOccurrences: (taskId, agentId, scope) => useScheduleBridge(scope) ? studioBridgeOperation('schedules/occurrences', { taskId, agentId, ...cloudScheduleScope(scope) }) : request(agentId
            ? '/api/v1/agents/' + encodeURIComponent(agentId) + '/schedules/' + encodeURIComponent(taskId) + '/occurrences'
            : '/api/v1/schedules/' + encodeURIComponent(taskId) + '/occurrences'),
        scheduleOccurrenceSession: async (taskId, agentId, occurrenceId, signal) => {
            const result = await studioBridgeOperation('schedules/occurrences', { scope: 'cloud', taskId, agentId, sessionFor: occurrenceId }, signal);
            return result.session;
        },
        createSchedule: (agentId, payload, scope) => useScheduleBridge(scope) ? studioBridgeOperation('schedules/create', { agentId, spec: payload, ...cloudScheduleScope(scope) }) : request('/api/v1/agents/' + encodeURIComponent(agentId) + '/schedules', { method: 'POST', body: JSON.stringify(payload) }),
        updateSchedule: (agentId, taskId, payload, scope) => useScheduleBridge(scope) ? studioBridgeOperation('schedules/update', { agentId, taskId, patch: payload, ...cloudScheduleScope(scope) }) : request('/api/v1/agents/' + encodeURIComponent(agentId) + '/schedules/' + encodeURIComponent(taskId), { method: 'PUT', body: JSON.stringify(payload) }),
        deleteSchedule: (agentId, taskId, scope) => useScheduleBridge(scope) ? studioBridgeOperation('schedules/delete', { taskId, agentId, ...cloudScheduleScope(scope) }) : request('/api/v1/agents/' + encodeURIComponent(agentId) + '/schedules/' + encodeURIComponent(taskId), { method: 'DELETE' }),
        runSchedule: (agentId, taskId, scope) => useScheduleBridge(scope) ? studioBridgeOperation('schedules/run', { taskId, agentId, ...cloudScheduleScope(scope) }) : request('/api/v1/agents/' + encodeURIComponent(agentId) + '/schedules/' + encodeURIComponent(taskId) + ':run', { method: 'POST' }),
        // Lifecycle calls must live on the base product client: the DSH plugin
        // surface mounts this object directly (no compatibility extension), so
        // compatibility-methods-only keys would be missing at runtime.
        // `refresh` re-reads the release catalog for Settings. `gatewayOnly`
        // keeps background visibility polling off credential and payload I/O.
        ksxcStatus: (signal, { refresh = false, gatewayOnly = false } = {}) => studioBridgeOperation('ksxc/status', { ...(gatewayOnly && { gatewayOnly }), ...(refresh && { refresh }) }, signal),
        ksxcInstallStart: version => studioBridgeOperation('ksxc/install-start', { version }),
        ksxcInstallStatus: requestId => studioBridgeOperation('ksxc/install-status', { requestId }),
        ksxcActivate: version => studioBridgeOperation('ksxc/activate', { version }),
        ksxcEnable: enabled => studioBridgeOperation('ksxc/enable', { enabled }),
        ksxcRollback: () => studioBridgeOperation('ksxc/rollback', {}),
        ksxcUseTerminal: () => studioBridgeOperation('ksxc/login', { source: 'terminal' }),
        ksxcLogin: () => studioBridgeOperation('ksxc/login', {}),
        ksxcLoginResult: (id, signal) => studioBridgeOperation('ksxc/login-result', { id }, signal),
        ksxcLoginCancel: id => studioBridgeOperation('ksxc/login-cancel', { id }),
        ksxcDisconnect: () => studioBridgeOperation('ksxc/disconnect', {}),
        ksxcModels: signal => studioBridgeOperation('ksxc/models', {}, signal),
        ksxcEnvironmentModels: (payload, signal) => studioBridgeOperation('ksxc/environment-models', payload, signal),
        ksxcCloudWpsModels: signal => studioBridgeOperation('ksxc/cloud-wps-models', {}, signal),
        ksxcCloudAuth: (payload, signal) => studioBridgeOperation('ksxc/cloud-auth', payload, signal),
        listCloudAgentVersions: (agentId, page, signal, pageSize = 10) => serverAction('ListVersions', { AgentId: agentId, Page: page, PageSize: pageSize }, signal),
        cloudReleaseHistory: (agentId, page, pageSize, signal) => serverAction('ListAgentActivations', { AgentId: agentId, Page: page, PageSize: pageSize }, signal),
        cloudReleaseDetail: (agentId, releaseId, signal) => serverAction('GetAgentDelivery', { AgentId: agentId, ReleaseId: releaseId }, signal),
        cloudVersionDiff: (agentId, from, to, page, pageSize, signal) => serverAction('GetAgentVersionDiff', { AgentId: agentId, FromVersionId: from, ToVersionId: to, Page: page, PageSize: pageSize }, signal),
        ksxcCloudStatus: signal => serverAction('GetKsxcConnection', {}, signal),
        ksxcCloudLogin: () => serverAction('CreateKsxcConnection'),
        ksxcCloudLoginResult: (id, signal) => serverAction('GetKsxcConnectionResult', { AttemptId: id }, signal),
        ksxcCloudDisconnect: async () => {
            const result = await serverAction('DeleteKsxcConnection');
            // The shared Server revokes the encrypted connection. Clear every
            // local managed-Pod cache as well because the browser surface may
            // not carry the authoritative caller id to the Host.
            if (bridgeAvailable()) await studioBridgeOperation('ksxc/cache-clear', {});
            return result;
        },
        starHarnessStatus: (options = {}, signal) => studioBridgeOperation('star-harness/status', options, signal),
        installStarHarness: version => studioBridgeOperation('star-harness/install', { version }),
        enableStarHarness: enabled => studioBridgeOperation('star-harness/enable', { enabled }),
        bindStarHarness: (workspace, profileId) => studioBridgeOperation('star-harness/bind', { workspace, profileId }),
        unbindStarHarness: workspace => studioBridgeOperation('star-harness/unbind', { workspace }),
        mobileRemoteStatus: signal => studioBridgeOperation('mobile-remote/status', {}, signal),
        setMobileRemoteEnabled: (enabled, signal) => studioBridgeOperation('mobile-remote/set-enabled', { enabled }, signal),
        createMobileRemotePairing: signal => studioBridgeOperation('mobile-remote/pair', {}, signal),
        manageMobileRemote: (action, id, signal) => studioBridgeOperation('mobile-remote/manage', { action, id }, signal),
        codexPlugins: () => bridgeAvailable() ? studioBridgeOperation('plugins/codex-list', {}) : request('/api/v1/plugin-ecosystems/codex/plugins'),
        inspectCodexPlugin: pluginId => studioBridgeOperation('plugins/codex-inspect', { pluginId }),
        installCodexPlugin: (pluginId, marketplaceName) => bridgeAvailable() ? studioBridgeOperation('plugins/codex-install', { pluginId, marketplaceName }) : request('/api/v1/plugin-ecosystems/codex/plugins/' + encodeURIComponent(pluginId) + ':install', {
            method: 'POST', body: JSON.stringify({ marketplaceName: marketplaceName || undefined, acceptUndeclaredPermissions: true }),
        }),
        uninstallCodexPlugin: pluginId => bridgeAvailable() ? studioBridgeOperation('plugins/codex-remove', { pluginId }) : request('/api/v1/plugin-ecosystems/codex/plugins/' + encodeURIComponent(pluginId), { method: 'DELETE' }),
        putCredential: (name, value) => bridgeAvailable()
            ? studioBridgeOperation('credentials/put', { name, value, persistence: 'session' })
            : request('/api/v1/credentials/' + encodeURIComponent(name), { method: 'PUT', body: JSON.stringify({ value, persistence: 'session' }) }),
        deleteCredential: name => bridgeAvailable()
            ? studioBridgeOperation('credentials/delete', { name })
            : request('/api/v1/credentials/' + encodeURIComponent(name), { method: 'DELETE' }),
        evaluationSets: (scope, signal) => scope
            ? studioBridgeOperation('evaluations/agent-evalsets', scope, signal)
            : directServer() ? studioBridgeOperation('evaluations/evalsets', {}) : request('/api/v1/evaluation-files'),
        evaluationSet: (payload, signal) => studioBridgeOperation('evaluations/evalset', payload, signal),
        copyEvaluationSet: payload => studioBridgeOperation('evaluations/copy-evalset', payload),
        deleteEvaluationSet: payload => studioBridgeOperation('evaluations/delete-evalset', payload),
        evaluationTargets: (query = '') => directServer() ? studioBridgeOperation('evaluations/targets', {}) : request('/api/v1/evaluation-targets' + (query ? '?' + query : '')),
        evaluation: id => directServer() ? studioBridgeOperation('evaluations/get', { runId: id }) : request('/api/v1/evaluations/' + encodeURIComponent(id)),
        evaluationRun: id => directServer() ? studioBridgeOperation('evaluations/get', { runId: id }) : request('/api/v1/evaluation-runs/' + encodeURIComponent(id)),
        evaluationCaseTrace: (payload, signal) => studioBridgeOperation('evaluations/case-trace', payload, signal),
        evaluationCaseOutput: (payload, signal) => studioBridgeOperation('evaluations/case-output', payload, signal),
        evaluationRuns: (query = '', signal) => directServer() ? studioBridgeOperation('evaluations/list', Object.fromEntries(new URLSearchParams(query)), signal) : request('/api/v1/evaluation-runs' + (query ? '?' + query : ''), { signal }),
        createEvaluation: (payload, idempotencyKey) => (payload?.evalsetRevision || directServer()) ? studioBridgeOperation('evaluations/create', payload) : request('/api/v1/evaluations', { method: 'POST', headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined, body: JSON.stringify(payload) }),
        importEvaluationFile: async (body, scope) => {
            if (!scope && !directServer())
                return request('/api/v1/evaluation-files', { method: 'POST', body });
            const file = typeof body?.get === 'function' ? body.get('file') : null;
            if (file?.size > 1024 * 1024)
                throw new Error('EvalSet 文件超过 1 MiB 上限');
            const content = file?.text ? await file.text() : typeof body === 'string' ? body : JSON.stringify(body);
            const payload = { content, fileName: file?.name || 'uploaded.yaml' };
            return scope ? studioBridgeOperation('evaluations/agent-import', { ...scope, ...payload })
                : studioBridgeOperation('evaluations/import', payload);
        },
        tracesOverview: (query = '', signal) => directServer() ? studioBridgeOperation('traces/overview', Object.fromEntries(new URLSearchParams(query)), signal) : request('/api/v1/traces/overview' + (query ? '?' + query : ''), { signal }),
        traces: (query = '', signal) => directServer() ? studioBridgeOperation('traces/list', Object.fromEntries(new URLSearchParams(query)), signal) : request('/api/v1/traces' + (query ? '?' + query : ''), { signal }),
        trace: id => directServer() ? studioBridgeOperation('traces/get', { traceId: id }) : request('/api/v1/traces/' + encodeURIComponent(id)),
        traceConversation: (traceId, agentId, signal, includeReasoning = false) => studioBridgeOperation('traces/conversation',
            { traceId, agentId, ...(includeReasoning && { includeReasoning: true }) }, signal),
        traceOtlp: id => directServer() ? studioBridgeOperation('traces/otlp', { traceId: id }) : request('/api/v1/traces/' + encodeURIComponent(id) + '/otlp'),
        cloudSessions: (agentId, page, pageSize, signal) => studioBridgeOperation('traces/cloud-sessions', { agentId, page, pageSize }, signal),
        cloudAgentSessions: (payload, signal) => studioBridgeOperation('traces/cloud-agent-sessions', payload, signal),
        cloudAgentTraces: (payload, signal) => studioBridgeOperation('traces/cloud-agent-traces', payload, signal),
        cloudAgentTrace: (payload, signal) => studioBridgeOperation('traces/cloud-agent-trace', payload, signal),
        cloudTurns: (agentId, sessionId, signal) => studioBridgeOperation('traces/cloud-turns', { agentId, sessionId }, signal),
        cloudTurnDiagnosis: ({ agentId, sessionId, runId } = {}, signal) =>
            studioBridgeOperation('traces/cloud-turn-diagnosis', { agentId, sessionId, runId }, signal),
        exportSessionLog: (id, query = '') => directServer() ? studioBridgeOperation('sessions/export-log', { sessionId: id }) : request('/api/v1/sessions/' + encodeURIComponent(id) + ':export' + (query ? '?' + query : '')),
        nativeChildHistory: (payload, signal) => studioBridgeOperation('sessions/native-child-history', payload, signal),
        injectNativeSession: (payload, signal) => studioBridgeOperation('sessions/native-inject', payload, signal),
    nativeRecoveryStatus: (payload, signal) => studioBridgeOperation('sessions/native-recovery-status', payload, signal),
        resumeNativeRun: (payload, signal) => studioBridgeOperation('sessions/native-recovery-resume', payload, signal),
        reviewNativeBackground: (payload, signal) => studioBridgeOperation('sessions/native-background-review', payload, signal),
        retireNativeResources: (payload, signal) => studioBridgeOperation('sessions/native-resource-retire', payload, signal),
        reconcileNativeTool: (payload, signal) => studioBridgeOperation('sessions/native-recovery-reconcile', payload, signal),
        repairNativeWorkspace: (payload, signal) => studioBridgeOperation('sessions/native-workspace-repair', payload, signal),
        nativeConversationStatus: (payload, signal) => studioBridgeOperation('sessions/native-conversation-status', payload, signal),
        rewindNativeConversation: (payload, signal) => studioBridgeOperation('sessions/native-conversation-rewind', payload, signal),
        previewNativeConversationWorkspace: (payload, signal) => studioBridgeOperation('sessions/native-conversation-workspace-preview', payload, signal),
        controlNativeA2aTask: (payload, signal) => studioBridgeOperation('sessions/native-a2a-control', payload, signal),
        dshA2aTaskHistory: (payload, signal) => studioBridgeOperation('sessions/dsh-a2a-history', payload, signal),
        controlDshA2aTask: (payload, signal) => studioBridgeOperation('sessions/dsh-a2a-control', payload, signal),
        nativeChildResult: (payload, signal) => studioBridgeOperation('sessions/native-child-result', payload, signal),
        nativeChildFile: (payload, signal) => studioBridgeOperation('sessions/native-child-file', payload, signal),
        nativeCommandOutput: (payload, signal) => studioBridgeOperation('sessions/native-command-output', payload, signal),
        nativeApprovalStatus: (payload, signal) => studioBridgeOperation('sessions/native-approval-status', payload, signal),
        decideNativeApproval: (payload, signal) => studioBridgeOperation('sessions/native-approval-decision', payload, signal),
        promoteNativeChild: (payload, signal) => studioBridgeOperation('sessions/native-child-promote', payload, signal),
        sendNativeChildInput: (payload, signal) => studioBridgeOperation('sessions/native-child-send', payload, signal),
        cancelNativeChild: (payload, signal) => studioBridgeOperation('sessions/native-child-cancel', payload, signal),
        ...(extend ? extend({ connection, window, directServer, bridgeAvailable, studioBridgeOperation, serverAction, request, streamBaseUrl, sessionToken, ensureSession, getCsrfToken: () => csrfToken }) : {}),
    };
}
