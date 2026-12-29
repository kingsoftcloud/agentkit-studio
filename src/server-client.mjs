import { deploymentRejections, createDeploymentPermissionCheck, deploymentGatewayError, deploymentPermissionMessages, deploymentRoleError } from './deployment-permission.mjs';
import { buildCloudHeaders, resolveTrafficSource, STUDIO_SOURCE_HEADERS } from './cloud-headers.mjs';
import { hostFetch } from './http-fetch.mjs';
/** Node client for the existing AgentEngine public Action API. */
import { randomUUID, createHash } from 'node:crypto';
import { bootstrapStatus, createBootstrapRetry } from './cloud-bootstrap-retry.mjs';
import aws4 from 'aws4';
import { createCloudIdentityResolver } from './cloud-identity.mjs';
import { customMcpConnection } from './custom-mcp.mjs';
import { cloudMcpCredential, createCloudResourceManager, managementActions } from './cloud-resource-management.mjs';
import { createCloudEndpointPolicy } from './cloud-endpoints.mjs';
import { ksxcChatFailure, KSXC_ORIGIN_CHANGE_FAILURE } from './ksxc-auth-env.mjs';
import { STUDIO_MANAGED_RUNTIME_TYPES } from './runtime-types.mjs';

const API_VERSION = '2024-06-12';
const OBSERVATION_ACTIONS = new Set(['ListAgentSessions', 'ListAgentTraces', 'GetAgentTrace']);
const OBSERVATION_ERRORS = new Map([
  ['TRACE_RANGE_TOO_LARGE', '筛选或排序范围超过 5,000 条，请缩小时间范围或选择会话。'],
  ['INVALID_ARGUMENT', '云端链路查询参数无效'],
  ['UNAUTHENTICATED', '云端身份验证失败'],
  ['ACTION_FORBIDDEN', '当前账号无权读取该 Agent 的链路'],
  ['SESSION_SCOPE_REQUIRED', '当前账号只能查询指定会话的链路，请输入会话 ID'],
  ['CONTENT_FORBIDDEN', '当前账号无权读取链路正文'],
  ['RESOURCE_NOT_FOUND', '未找到可访问的云端链路'],
  ['OBSERVABILITY_BINDING_UNAVAILABLE', '该 Agent 的云端观测项目尚未就绪'],
  ['RATE_LIMITED', '云端观测请求过于频繁，请稍后重试'],
  ['UPSTREAM_ERROR', '云端观测服务返回异常'],
  ['UPSTREAM_UNAVAILABLE', '云端观测数据暂不可用'],
  ['UPSTREAM_TIMEOUT', '读取云端观测数据超时'],
]);
const MANAGED_AGENT_READ_ROUTE_TTL_MS = 60_000;

const KSXC_WPS_FAILURES = new Map([
  ['KSXC_WPS_CONNECTION_REQUIRED', { status: 409, message: '请先在「设置 → 模型 → 提供商 → KSXC → 托管 Agent」登录 WPS 企业账号。' }],
  ['KSXC_WPS_AUTH_REJECTED', { status: 403, message: 'WPS 企业账号授权已失效，请在「设置 → 模型 → 提供商 → KSXC → 托管 Agent」重新登录。' }],
  ['KSXC_CALLER_IDENTITY_REQUIRED', { status: 403, message: '请使用有此 Agent 管理权限的个人账号关联 WPS 授权。' }],
  ['VERSION_CONFLICT', { status: 409, code: 'KSXC_AUTH_VERSION_CHANGED', message: '云端实例版本已变化，请重新读取凭据状态后提交。' }],
]);

export class AgentEngineError extends Error {
  constructor(code, message, { status = 0, requestId = '', action = '' } = {}) {
    super(message); this.code = code; this.status = status; this.requestId = requestId; this.action = action;
  }
}

const SERVER_ACTIONS = new Set([
  'ListStudioTemplates', 'GetStudioTemplate', 'GetStudioTemplateDownload', 'GetStudioTemplateCatalogCapabilities',
  'ListAgents', 'GetAgent', 'UpdateAgent', 'ListVersions', 'ListAgentActivations', 'GetAgentDelivery', 'GetAgentVersionDiff',
  'CreateSession', 'ListKnowledgeBases', 'ListMemoryInstances', 'ListMCPs',
  'GetMCP', 'DeleteMCP', 'RetrieveKnowledge',
  'QueryMemorySdk', 'CreateMemorySdk', 'ListMemories', 'UpdateMemory', 'DeleteMemory',
  'ListSkillWorkspaces', 'ListAgentModels', 'GetAgentUiBootstrap', 'ListSessions', 'GetSession',
  'ListSessionMessages', 'ListSessionEvents', 'ListAgentSchedules', 'GetAgentSchedule',
  'ListAgentScheduleOccurrences', 'GetObservabilityOverview', 'ListAgentRuntimeStats',
  'RunAgent', 'CancelRun', 'ResumeRun', 'SubmitInteraction', 'SubmitAgentControl',
  'CreateKsxcConnection', 'GetKsxcConnectionResult', 'GetKsxcConnection', 'DeleteKsxcConnection',
  // Credential actions remain host-owned and never reach the browser bridge.
  'ListAgentApiKeys', 'CreateAgentApiKey',
]);

const SKILL_SERVICE_ACTIONS = new Set([
  'ListSkillSpaces', 'ListAvailablePremadeSkills', 'ListSkillsBySpaceId', 'GetSkillDownloadUrl', 'GetPremadeSkillDownloadUrl',
]);

function normalizeAgent(item = {}) {
  // Local Studio's REST catalog returns the same normalized `metadata/spec`
  // shape consumed by the browser, while cloud Action responses use the
  // Basic/ComponentConfig envelope below. Preserve the local shape instead
  // of dropping its identity when the shared GetAgent Action is unavailable.
  if (item && typeof item === 'object' && (item.metadata || item.spec)) {
    const metadata = item.metadata || {};
    const spec = item.spec || {};
    const id = metadata.id || item.id || '';
    const name = metadata.name || item.name || id;
    const runtimeType = String(spec.runtime?.type || item.runtime?.type || item.framework || 'dsh-native').toLowerCase();
    return {
      ...item,
      id,
      name,
      description: metadata.description || item.description || spec.description || '',
      metadata: { ...metadata, id, name },
      spec: { ...spec, runtime: { ...(spec.runtime || {}), type: runtimeType }, bindings: spec.bindings || {} },
      source: 'agentengine-server',
    };
  }
  const basic = item.Basic || item.basic || item;
  // ListAgents returns a flat projection while GetAgent returns the nested
  // Deployment envelope. Keep one normalized shape for both so the Host can
  // identify API-created ManagedRuntime rows without a detail request per card.
  const deployment = item.Deployment || item.deployment || (
    item.DeploymentType || item.ArtifactType || item.Framework || item.framework
      ? {
        DeploymentType: item.DeploymentType || item.deploymentType || item.ArtifactType,
        Framework: item.Framework || item.framework,
        Region: item.Region || item.region,
        Status: item.Status || item.status,
        Phase: item.Phase || item.phase,
        ReadyReplicas: item.ReadyReplicas || item.readyReplicas || 0,
        Replicas: item.Replicas || item.replicas || 0,
        ComponentConfig: item.ComponentConfig || item.componentConfig,
      }
      : {}
  );
  const component = item.ComponentConfig || item.componentConfig || item.Advanced?.ComponentConfig || deployment.ComponentConfig || deployment.componentConfig || {};
  const id = basic.AgentId || basic.agentId || basic.id || item.AgentId || item.agentId || item.id;
  const name = basic.Name || basic.name || item.Name || item.name || id;
  const creator = [basic.Creator, basic.creator, item.Creator, item.creator].find(value => typeof value === 'string' && value.trim());
  const metadata = {
    ...(creator ? { ownerName: creator.trim() } : {}),
    ...(['studio', 'console'].includes(item.Source || basic.Source) ? { creationSource: item.Source || basic.Source } : {}),
    id, name, description: basic.Description || basic.description || item.Description || item.description || '',
    revision: Number(basic.Revision || basic.revision || item.Revision || item.revision || 1),
    status: basic.Status || basic.status || item.Status || item.status,
    phase: basic.Phase || basic.phase || item.Phase || item.phase,
    createdAt: basic.CreatedAt || basic.created_at || item.CreatedAt || item.created_at,
    updatedAt: basic.UpdatedAt || basic.updated_at || item.UpdatedAt || item.updated_at,
  };
  // GetAgent puts the deployed framework under Deployment while ListAgents
  // usually exposes it on Basic.Framework. Preserve that server-owned
  // runtime when opening the edit page; otherwise every cloud Agent falls
  // back to the misleading DSH Native label.
  const runtimeType = String(item.HarnessRuntimeKind || item.harnessRuntimeKind || basic.Framework || basic.framework || item.Framework || item.framework || deployment.Framework || deployment.framework || deployment.RuntimeConfig?.Name || deployment.ManagedRuntimeConfig?.RuntimeName || 'dsh-native').toLowerCase();
  const knowledge = component.KnowledgeBase || component.knowledge_base || component.knowledgeBase;
  const memory = component.Memory || component.memory;
  const skill = component.SkillWorkspace || component.skill_workspace || component.skillWorkspace;
  const plugins = [];
  if (knowledge?.Id || knowledge?.id) plugins.push({ config: { binding: { resource: { kind: 'knowledge-base', id: knowledge.Id || knowledge.id, name: knowledge.Name || knowledge.name, region: knowledge.Region || knowledge.region } } } });
  if (memory?.Id || memory?.id) plugins.push({ config: { binding: { resource: { kind: 'memory-instance', id: memory.Id || memory.id, name: memory.Name || memory.name, region: memory.Region || memory.region } } } });
  if (skill?.Id || skill?.id) plugins.push({ config: { binding: { resource: { kind: 'skill-space', id: skill.Id || skill.id, name: skill.Name || skill.name, region: skill.Region || skill.region } } } });
  const managedRuntime = String(deployment.DeploymentType || deployment.deploymentType || item.DeploymentType || item.deploymentType || '').toLowerCase() === 'managedruntime';
  const status = String(metadata.status || '').toUpperCase();
  const available = ['RUNNING', 'UPDATING', 'READY', 'AVAILABLE'].includes(status);
  const state = item.DeploymentState;
  const observedVersionId = state?.Ready === true && state.DesiredVersionId === state.ObservedVersionId
    && typeof state.ObservedVersionId === 'string' ? state.ObservedVersionId : null;
  // A failed switch may leave the previous version RUNNING. Only attribute
  // that failure to the desired version; keep the raw platform error private.
  const failedVersionId = state?.Ready === false && state.Phase === 'FAILED' && typeof state.DesiredVersionId === 'string'
    ? state.DesiredVersionId : undefined;
  const systemPrompt = item.SystemPrompt ?? item.systemPrompt ?? deployment.SystemPrompt ?? deployment.systemPrompt;
  const spec = { runtime: { type: runtimeType }, bindings: { plugins } };
  const model = item.ModelConfig?.Model ?? deployment.ModelConfig?.Model;
  if (typeof model === 'string' && model.trim() && model.length <= 256) spec.model = model.trim();
  const memoryEnabled = item.MemoryConfig?.Enabled ?? deployment.MemoryConfig?.Enabled;
  if (typeof memoryEnabled === 'boolean') spec.memory = { enabled: memoryEnabled };
  if (typeof systemPrompt === 'string') spec.instructions = { system: systemPrompt };
  spec.description = metadata.description;
  return {
    id, name, description: metadata.description, status: metadata.status, phase: metadata.phase,
    framework: basic.Framework || basic.framework || item.Framework || item.framework,
    region: basic.Region || basic.region || item.Region || item.region,
    metadata: { ...metadata, local: false }, spec,
    deployment: { ...deployment, ...(managedRuntime ? { state: status, available, observedVersionId, failedVersionId } : {}) },
    builds: Array.isArray(item.Builds || item.builds) ? (item.Builds || item.builds) : [],
    ...(item.Network ? { network: { publicAccess: item.Network.EnablePublicAccess, vpcAccess: item.Network.EnableVpcAccess,
      vpcName: item.Network.VpcName, subnetName: item.Network.SubnetName } } : {}),
    managedRuntime,
    source: managedRuntime ? 'agentengine-managed-runtime' : 'agentengine-server',
  };
}

/**
 * Translate the Studio binding snapshot into the public AgentEngine update
 * contract.  The cloud API owns ComponentConfig; local MCP/Skill/Tool and
 * model profile IDs are Host concepts and must never be silently serialized
 * as an apparently successful cloud update.
 */
export function buildCloudAgentUpdate(agentId, { spec = {}, name = '', description = '' } = {}) {
  const id = String(agentId || '').trim();
  if (!id) throw new AgentEngineError('INVALID_AGENT_ID', 'AgentId 不能为空');
  const bindings = spec?.bindings && typeof spec.bindings === 'object' ? spec.bindings : {};
  const unsupported = [];
  for (const [key, label] of [['mcpServers', 'MCP'], ['skills', '本地 Skill'], ['tools', 'Tool'], ['modelProfileIds', '模型']]) {
    const value = key === 'modelProfileIds' && !Array.isArray(bindings[key])
      ? (bindings.modelProfileId ? [bindings.modelProfileId] : []) : bindings[key];
    if ((Array.isArray(value) && value.length) || (value && !Array.isArray(value))) unsupported.push(label);
  }
  if (unsupported.length) {
    throw new AgentEngineError('CLOUD_BINDING_UNSUPPORTED', `云端 Agent 不能通过 ComponentConfig 保存${unsupported.join('、')}绑定；请在云端运行时配置中管理`, { action: 'UpdateAgent' });
  }
  const components = { KnowledgeBase: null, Memory: null, SkillWorkspace: null };
  const componentFields = { 'knowledge-base': 'KnowledgeBase', 'memory-instance': 'Memory', 'skill-space': 'SkillWorkspace' };
  for (const binding of Array.isArray(bindings.plugins) ? bindings.plugins : []) {
    const resource = binding?.config?.binding?.resource || {};
    const field = componentFields[String(resource.kind || '').trim()];
    const resourceId = String(resource.id || resource.resourceId || '').trim();
    if (!field || !resourceId) continue;
    components[field] = {
      Id: resourceId,
      ...(resource.name ? { Name: String(resource.name) } : {}),
    };
  }
  // AgentEngine accepts a legacy top-level ComponentConfig for compatibility,
  // but its public BFF contract is Advanced.ComponentConfig.  Sending the
  // binding only in the canonical envelope keeps the request from being
  // interpreted as a legacy override and lets the server regenerate the
  // component runtime environment (KB/Memory/Skill Space) for the next run.
  const payload = { AgentId: id, Advanced: { ComponentConfig: components } };
  if (name !== undefined && String(name).trim()) payload.Name = String(name).trim();
  if (description !== undefined) payload.Description = String(description || '');
  const systemPrompt = spec?.instructions?.system;
  if (systemPrompt !== undefined) {
    const prompt = String(systemPrompt);
    if (prompt.length > 100000) throw new AgentEngineError('CLOUD_PROMPT_INVALID', '云端 Agent Prompt 不能超过 100000 个字符', { action: 'UpdateAgent' });
    payload.SystemPrompt = prompt;
  }
  return payload;
}

const customMcpActions = new Set(['DescribeMcpServers']);

/** The general Studio client intentionally excludes deployment mutations. */
export function createAgentEngineClient(options) {
  const client = createClient(options, SERVER_ACTIONS);
  const management = createClient(options, managementActions);
  const { customMcpServers } = createClient(options, customMcpActions);
  return { ...client, customMcpServers, manageCloudResource: createCloudResourceManager(options, management) };
}

/** Host-only KOP reader. The generic server/action bridge cannot call these actions. */
export function createCloudObservationClient(options) {
  const { action } = createClient(options, OBSERVATION_ACTIONS);
  return { action };
}

/** A trusted Host SDK endpoint is distinct from the generic Studio server URL.
 * It grants only the resource SDK actions, never deployment or agent control. */
export function createAicpResourceClient({ origin, trafficSource = 'agentkit', ...options }) {
  let endpoint;
  try { if (origin) endpoint = new URL(origin); } catch { /* stable configuration error below */ }
  if (origin && (!endpoint || !['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password
    || endpoint.pathname !== '/' || endpoint.search || endpoint.hash)) {
    throw new AgentEngineError('AICP_RESOURCE_ENDPOINT_INVALID', 'SDK 地址须为不含凭据、路径或查询的 HTTP(S) origin');
  }
  let source;
  try { source = resolveTrafficSource(trafficSource); }
  catch { throw new AgentEngineError('AICP_RESOURCE_TRAFFIC_SOURCE_INVALID', '请求来源须为可打印 ASCII 字符'); }
  const { action, bindMemoryWriter } = createClient(options, new Set(['RetrieveKnowledge', 'QueryMemorySdk', 'CreateMemorySdk', 'ListSessions']), endpoint ?? null, source);
  return { action, bindMemoryWriter };
}

/**
 * Node-only deployment transport. The caller owns the durable deployment
 * receipt and must reconcile an unknown create result before sending again.
 * Keep this surface separate from the browser's generic Action bridge.
 */
export function createAgentEngineDeploymentClient(options) {
  const { action, inspectIdentity, checkDeploymentPermission } = createClient(options, new Set([
    'CheckIamRole', 'CreateAgentProduct', 'UploadCode', 'GetPresignedUrl', 'GetAgent', 'ListVersions', 'UpdateAgent', 'RollbackVersion',
    'ListInstances', 'GetAgentLogs', 'DeleteAgent', 'GetClientBootstrapConfig', 'ListAgents',
    'ListAgentSchedules', 'GetAgentSchedule', 'ListAgentScheduleOccurrences', 'GetSession', 'ListSessionMessages',
    'CreateAgentSchedule', 'UpdateAgentSchedule', 'DeleteAgentSchedule', 'RunAgentSchedule',
  ]));
  return {
    inspectIdentity, checkDeploymentPermission,
    findByName: (name, request) => action('ListAgents', { Name: String(name), Page: 1, PageSize: 100 }, request),
    getBootstrapConfig: ({ region, runtime, clientVersion = '0.0.1' } = {}, request) => action('GetClientBootstrapConfig', {
      Product: 'agentkit-studio', ClientType: 'studio', ClientVersion: clientVersion,
      ...(region ? { Region: region } : {}), ...(runtime ? { Framework: runtime } : {}),
    }, request),
    getManagedRuntimeCatalog: ({ region, runtime, clientVersion } = {}, request) => action('GetClientBootstrapConfig', {
      Product: 'agentengine', ClientType: 'server', ClientVersion: clientVersion, Region: region, Framework: runtime,
    }, request),
    createAgent: (payload, request, configuration) => action('CreateAgentProduct', payload, request, configuration),
    uploadCode: (payload, request) => action('UploadCode', payload, request),
    getUploadUrl: (filename, request) => action('GetPresignedUrl', { Filename: filename }, request),
    forAgent(agentId, fixedConfiguration) {
      if (typeof agentId !== 'string' || !/^ar-[A-Za-z0-9-]+$/.test(agentId)) {
        throw new AgentEngineError('INVALID_AGENT_ID', '部署需要有效的云端 AgentId');
      }
      const scoped = (name, payload = {}, request) => {
        if (payload.AgentId && payload.AgentId !== agentId) throw new AgentEngineError('DEPLOYMENT_AGENT_MISMATCH', '请求与部署记录的 AgentId 不一致');
        return action(name, { ...payload, AgentId: agentId }, request, fixedConfiguration);
      };
      return {
        get: (payload, request) => scoped('GetAgent', payload, request),
        update: (payload, request) => scoped('UpdateAgent', payload, request),
        versions: (payload, request) => scoped('ListVersions', payload, request),
        rollbackVersion: (payload, request) => scoped('RollbackVersion', payload, request),
        instances: (payload, request) => scoped('ListInstances', payload, request),
        logs: (payload, request) => scoped('GetAgentLogs', payload, request),
        schedules: {
          list: request => scoped('ListAgentSchedules', {}, request),
          get: (taskId, request) => scoped('GetAgentSchedule', { TaskId: taskId }, request),
          occurrences: (taskId, request) => scoped('ListAgentScheduleOccurrences', { TaskId: taskId, Limit: 100 }, request),
          session: (sessionId, request) => scoped('GetSession', { SessionId: sessionId }, request),
          messages: (sessionId, query, request) => scoped('ListSessionMessages', {
            ...query, SessionId: sessionId, Limit: 100, IncludeAttachments: false, IncludeReasoning: false,
          }, request),
          create: (payload, request) => scoped('CreateAgentSchedule', payload, request),
          update: (taskId, payload, request) => scoped('UpdateAgentSchedule', { ...payload, TaskId: taskId }, request),
          remove: (taskId, request) => scoped('DeleteAgentSchedule', { TaskId: taskId }, request),
          run: (taskId, request) => scoped('RunAgentSchedule', { TaskId: taskId }, request),
        },
        // Removal retains audit history and never deletes shared artifacts.
        remove: request => scoped('DeleteAgent', { HardDelete: false, SyncDeleteKs3: false, SyncDeleteKcr: false, SyncDeleteKlog: false }, request),
      };
    },
  };
}

// JSON actions need the deadline through body consumption, but must release
// the timer when a response or a cancelled Host scope ends the request early.
function actionDeadline(timeoutMs, signal) {
  const controller = new AbortController();
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const timer = setTimeout(() => controller.abort(new DOMException('The operation timed out', 'TimeoutError')), timeoutMs);
  timer.unref?.();
  const dispose = () => {
    clearTimeout(timer);
    combined.removeEventListener('abort', dispose);
  };
  if (combined.aborted) dispose();
  else combined.addEventListener('abort', dispose, { once: true });
  return { signal: combined, dispose };
}

/** AK/SK stay in Node; redirects and implicit mutation retries are disabled. */
function createClient({ configuration, credentials, fetchImpl = hostFetch, timeoutMs = 15000, streamTimeoutMs = Math.max(timeoutMs, 180000), sessionToken = '', serverUrl = '', innerKopUrl = '', innerIamUrl = '' }, allowedActions, resourceOrigin = null, resourceTrafficSource = null) {
  let endpoints, deploymentIdentity, managedReadRoute;
  const supportsDeploymentIdentity = allowedActions.has('CreateAgentProduct');
  // Local Studio mounts these clients before using the optional cloud connection.
  function resolveEndpointPolicy() {
    try { return endpoints ??= createCloudEndpointPolicy({ innerKopUrl, innerIamUrl }); }
    catch (error) { throw new AgentEngineError('SERVER_URL_INVALID', error.message); }
  }
  const resolveBase = values => {
    const value = resourceOrigin || values.cloudServerUrl || serverUrl || resolveEndpointPolicy().publicKop;
    try { return new URL(value); }
    catch { throw new AgentEngineError('SERVER_URL_INVALID', '控制面地址无效'); }
  };
  function resolveDeploymentIdentity(values, options) {
    deploymentIdentity ??= createCloudIdentityResolver({ fetchImpl, timeoutMs, endpointPolicy: resolveEndpointPolicy() });
    return deploymentIdentity.resolve({ ...values, cloudServerUrl: values.cloudServerUrl || serverUrl }, options);
  }
  async function inspectIdentity(options) {
    if (!supportsDeploymentIdentity) throw new AgentEngineError('ACTION_NOT_ALLOWED', '操作人核验仅用于部署客户端');
    const { values } = await configuration.resolve();
    return resolveDeploymentIdentity(values, options);
  }
  async function listLocalAgents({ page = 1, pageSize = 20, query = '' } = {}, options = {}) {
    const { values } = await configuration.resolve();
    const base = resolveBase(values);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname) || !sessionToken) {
      throw new AgentEngineError('SERVER_ACTION_FAILED', '本地 Agent 列表接口不可用', { status: 404, action: 'ListAgents' });
    }
    // The local Studio registry already returns the complete AgentDraft,
    // including runtime and resource bindings. Keep that catalog local: the
    // browser must not fan out to a server Action per row just to render
    // capability counts. Build history remains a detail concern of Delivery.
    const limit = Math.min(200, Math.max(page * pageSize, pageSize));
    const params = new URLSearchParams({ limit: String(limit) });
    if (String(query || '').trim()) params.set('query', String(query).trim());
    const url = new URL(`/api/v1/agents?${params.toString()}`, base);
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'GET',
        headers: { Accept: 'application/json', 'X-AgentKit-Session': sessionToken },
        redirect: 'error',
        signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new AgentEngineError('SERVER_UNAVAILABLE', '本地 Host 请求未完成，请检查连接', { action: 'ListAgents' });
    }
    let payload;
    try { payload = await response.json(); }
    catch { throw new AgentEngineError('SERVER_INVALID_RESPONSE', '本地 Host 未返回有效 JSON', { status: response.status, action: 'ListAgents' }); }
    if (!response.ok || !payload || typeof payload !== 'object' || !Array.isArray(payload.items)) {
      throw new AgentEngineError('SERVER_INVALID_RESPONSE', '本地 Agent 列表格式不兼容', { status: response.status, action: 'ListAgents' });
    }
    const items = payload.items.map(item => ({ ...normalizeAgent(item), source: 'local-studio' }));
    const start = (page - 1) * pageSize;
    const nextCursor = payload.nextCursor || null;
    // The local catalog is cursor-backed rather than total-count-backed. If
    // another cursor exists, expose a conservative lower bound that keeps the
    // next-page control enabled; the following read refines the bound again.
    return {
      items: items.slice(start, start + pageSize),
      total: items.length + (nextCursor ? 1 : 0),
      page,
      pageSize,
      nextCursor,
      source: 'local-studio',
      requestId: String(response.headers.get('x-request-id') || ''),
    };
  }

  async function getLocalAgent(agentId, options = {}, fixedConfiguration) {
    const { values } = fixedConfiguration ?? await configuration.resolve();
    const base = resolveBase(values);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname) || !sessionToken) {
      throw new AgentEngineError('SERVER_ACTION_FAILED', '本地 Agent 详情接口不可用', { status: 404, action: 'GetAgent' });
    }
    const url = new URL(`/api/v1/agents/${encodeURIComponent(agentId)}`, base);
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'GET',
        headers: { Accept: 'application/json', 'X-AgentKit-Session': sessionToken },
        redirect: 'error',
        signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new AgentEngineError('SERVER_UNAVAILABLE', 'Server 请求未完成，请检查连接；写请求不会自动重试', { action: 'GetAgent' });
    }
    let payload;
    try { payload = await response.json(); }
    catch { throw new AgentEngineError('SERVER_INVALID_RESPONSE', 'Server 未返回有效 JSON', { status: response.status, action: 'GetAgent' }); }
    if (!response.ok || !payload || typeof payload !== 'object') {
      throw new AgentEngineError('SERVER_ACTION_FAILED', 'GetAgent 请求失败', { status: response.status, action: 'GetAgent' });
    }
    return { ...normalizeAgent(payload.draft || payload.agent || payload), requestId: String(response.headers.get('x-request-id') || '') };
  }

  const action = (name, payload, options, fixedConfiguration) => performAction(name, payload, options, fixedConfiguration);
  async function performAction(name, payload = {}, { signal, apiVersion = API_VERSION, requestId = randomUUID(), templateEnvironment, preserveEnvelope = false, workbenchDetail = false } = {}, fixedConfiguration, permissionCheck = false) {
    if (!/^[A-Z][A-Za-z0-9]+$/.test(name)) throw new AgentEngineError('INVALID_ACTION', '无效 Server Action');
    if (!allowedActions.has(name)) throw new AgentEngineError('ACTION_NOT_ALLOWED', `Studio 当前不开放 ${name}`);
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(requestId)) throw new AgentEngineError('INVALID_REQUEST_ID', '请求 ID 必须是 UUID');
    const resolved = fixedConfiguration ?? await configuration.resolve();
    if (templateEnvironment !== undefined && (!['pre-online','online'].includes(templateEnvironment) || !['ListStudioTemplates','GetStudioTemplate','GetStudioTemplateDownload','GetStudioTemplateCatalogCapabilities'].includes(name))) throw new AgentEngineError('INVALID_TEMPLATE_ENVIRONMENT', '模板环境仅可用于模板读取接口');
    const values = templateEnvironment ? {...resolved.values, cloudRegion:templateEnvironment==='online'?'cn-beijing-6':templateEnvironment, cloudCustomSource:templateEnvironment==='pre-online'?'pre':''} : resolved.values;
    const endpoints = resolveEndpointPolicy();
    const base = resolveBase(values);
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname);
    const observation = OBSERVATION_ACTIONS.has(name);
    if (observation && !endpoints.isKop(base)) {
      throw new AgentEngineError('CLOUD_OBSERVATION_GATEWAY_UNAVAILABLE', '云端链路查询需要 AICP 网关');
    }
    // The official inner AICP endpoint is HTTP, also used by the explicit
    // inner-account fallback below. An explicitly configured inner endpoint
    // must have the same contract. A separate Host resource SDK client may
    // pin its own exact origin; generic Studio URLs grant no signing authority.
    const officialInner = endpoints.isInnerKop(base) || Boolean(resourceOrigin && base.origin === resourceOrigin.origin);
    if (base.username || base.password || base.search || base.hash || base.pathname !== '/' ||
      (base.protocol !== 'https:' && !(base.protocol === 'http:' && (loopback || officialInner)))) {
      throw new AgentEngineError('SERVER_URL_INVALID', '控制面地址须为 HTTPS origin；HTTP 仅限本机或官方 AICP 内网入口');
    }
    if (permissionCheck && !endpoints.isKop(base)) throw new AgentEngineError('DEPLOYMENT_PERMISSION_UNVERIFIED', deploymentPermissionMessages.DEPLOYMENT_PERMISSION_UNVERIFIED);
    const managedRead = (name === 'ListAgents' && payload?.DeploymentType === 'ManagedRuntime') || (name === 'GetAgent' && workbenchDetail === true);
    const routeKey = managedRead && !resourceOrigin && endpoints.isPublicKop(base)
      ? createHash('sha256').update(JSON.stringify([base.origin, endpoints.innerKop?.origin, apiVersion,
        values.cloudAccessKey, values.cloudSecretKey, values.cloudSessionToken, values.cloudAccountId,
        values.cloudRegion, values.cloudCustomSource])).digest('hex')
      : null;
    // Resolve credentials once. A signed bootstrap and its possible inner-account
    // fallback share the same deadline and at most one transient retry.
    const bootstrap = name === 'GetAgentUiBootstrap';
    const readDeadline = routeKey || bootstrap ? actionDeadline(timeoutMs, signal) : null;
    const retry = bootstrap ? createBootstrapRetry(readDeadline.signal, timeoutMs) : null;
    const requestAgainst = async (requestBase, allowInnerFallback = true) => {
      const kop = endpoints.isKop(requestBase) || Boolean(resourceOrigin && requestBase.origin === resourceOrigin.origin);
      // `pre-online` is a logical environment, not a signing region: KOP and
      // AWS4 require a real region (cn-beijing-6) plus the X-KSC-CUSTOM-SOURCE
      // marker. Signing with the literal value makes KOP reject the request.
      const controlRegion = values.cloudRegion?.toLowerCase() === 'pre-online'
        ? 'cn-beijing-6'
        : (values.cloudRegion || 'cn-beijing-6');
      // The official ksyun AICP client carries the common KOP fields in the
      // JSON body when IsPostJson is enabled. Keep these fields on the signed
      // request as well; resource Actions such as QueryMemorySdk otherwise
      // respond with a misleading 404 even though the Action route exists.
      // SubmitInteraction's strict Server schema accepts the outer Action
      // with InteractionAction, while the other KOP fields stay in the signed
      // request metadata.
      let requestPayload = payload;
      if (kop) {
        requestPayload = name === 'SubmitInteraction' ? { ...payload, Action: name } : {
          ...payload, Service: 'aicp', Action: name, Version: apiVersion,
          SdkVersion: 'agentkit-studio', Region: controlRegion, Accesskey: values.cloudAccessKey,
        };
      }
      const body = JSON.stringify(requestPayload);
      const headers = buildCloudHeaders({ 'Content-Type': 'application/json', Accept: 'application/json',
        'X-Ksc-Request-Id': requestId, 'X-Ksc-Region': controlRegion,
        ...STUDIO_SOURCE_HEADERS }, resourceTrafficSource);
      if (values.cloudAccountId) headers['X-Ksc-Account-Id'] = values.cloudAccountId;
      const url = new URL(kop ? `/?Action=${name}&Version=${apiVersion}` : `/agentengine/api/v1/${name}`, requestBase);
      if (kop) {
        if (!values.cloudAccessKey || !values.cloudSecretKey) throw new AgentEngineError('CLOUD_CREDENTIALS_MISSING', '请在「云端凭证」中配置 AK/SK');
        if (supportsDeploymentIdentity && ['CheckIamRole', 'CreateAgentProduct', 'UpdateAgent', 'RollbackVersion', 'DeleteAgent', 'CreateAgentSchedule', 'UpdateAgentSchedule', 'DeleteAgentSchedule', 'RunAgentSchedule'].includes(name)) {
          const identity = await resolveDeploymentIdentity(values, { signal });
          if ((name === 'CreateAgentProduct' || name.includes('Schedule')) && identity.kind !== 'subaccount') {
            throw new AgentEngineError('CLOUD_SUBACCOUNT_REQUIRED', '云端创建需要已核验的子账号 AK/SK；不会使用主账号创建资源');
          }
          if (identity.userUuid) headers['X-Ksc-User-uuid'] = identity.userUuid;
          if (identity.accountId) headers['X-Ksc-Account-Id'] = identity.accountId;
          else delete headers['X-Ksc-Account-Id']; // Let KOP derive the root owner; do not assert an unverified configured ID.
        }
        if (values.cloudRegion?.toLowerCase() === 'pre-online') headers['X-KSC-CUSTOM-SOURCE'] = values.cloudCustomSource || 'pre';
        Object.assign(headers, { 'X-Action': name, 'X-Version': apiVersion });
        if (permissionCheck) url.searchParams.set('DryRun', 'true');
        const signedRequest = aws4.sign({ host: url.host, path: url.pathname + url.search, method: 'POST',
          service: 'aicp', region: controlRegion, headers, body },
        { accessKeyId: values.cloudAccessKey, secretAccessKey: values.cloudSecretKey,
          sessionToken: values.cloudSessionToken });
        // aws4 signs and returns the request object; it does not replace the
        // caller's plain header map. Copy the generated Authorization, Host and
        // date headers into the fetch request or KOP reports MissingAccesskey.
        Object.assign(headers, signedRequest.headers);
      } else {
        // Custom server origins must have their own credential. Never sign them using cloud AK/SK.
        if (values.cloudServiceToken) headers.Authorization = `Bearer ${values.cloudServiceToken}`;
        // The local AgentEngine Studio server protects its shared Action API
        // with the short-lived Studio session. Keep this on the Node side so
        // the browser never has to proxy a server credential through a
        // renderer request. The token is intentionally only attached to
        // loopback origins; remote custom origins still require their own
        // explicit service token.
        if (loopback && sessionToken) headers['X-AgentKit-Session'] = sessionToken;
        else if (!loopback && !values.cloudServiceToken) throw new AgentEngineError('SERVER_CREDENTIALS_MISSING', '自定义 Server 需要专属服务凭证');
      }
      const deadline = readDeadline ?? actionDeadline(timeoutMs, signal);
      let response, envelope;
      let responseText = '';
      try {
        response = await fetchImpl(url, { method: 'POST', headers, body, redirect: 'error', signal: deadline.signal });
        responseText = await response.text();
      } catch (error) {
        // Once the gateway has rejected admission, a broken error body
        // cannot turn that decision into a retryable socket failure.
        if (bootstrap && response && !response.ok && !signal?.aborted) {
          throw new AgentEngineError(response.status === 429 ? 'SERVER_RATE_LIMITED' : 'SERVER_ACTION_FAILED',
            `${name} 请求失败（${response.status}）`, { action: name, requestId: response.headers.get('x-request-id') || requestId, status: response.status });
        }
        if (bootstrap && !deadline.signal.aborted) {
          const cause = error?.cause?.code || error?.code;
          if (/^(CERT_|ERR_TLS_|UNABLE_TO_(GET|VERIFY)_|SELF_SIGNED_CERT|DEPTH_ZERO_SELF_SIGNED_CERT)/.test(cause || '')) {
            throw new AgentEngineError('DEPLOYMENT_TLS_UNTRUSTED', '无法验证云端对话入口证书', { action: name, requestId });
          }
          if (await retry.afterTransportError(cause)) {
            return requestAgainst(requestBase, allowInnerFallback);
          }
        }
        if ((permissionCheck || name === 'CheckIamRole') && !signal?.aborted) {
          const code = permissionCheck ? 'DEPLOYMENT_PERMISSION_UNVERIFIED' : 'DEPLOYMENT_IAM_ROLE_UNVERIFIED';
          throw new AgentEngineError(code, deploymentPermissionMessages[code], { action: name, requestId });
        }
        throw new AgentEngineError(signal?.aborted ? 'REQUEST_CANCELLED' : 'SERVER_UNAVAILABLE',
          signal?.aborted ? '请求已取消' : 'Server 请求未完成，请检查连接；写请求不会自动重试', { action: name, requestId });
      } finally {
        if (!readDeadline) deadline.dispose();
      }
      try { envelope = responseText ? JSON.parse(responseText) : null; }
      catch { envelope = null; }
      if (bootstrap && await retry.afterResponse(response, envelope)) {
        return requestAgainst(requestBase, allowInnerFallback);
      }
      if (bootstrap && retry.expired()) {
        throw new AgentEngineError(signal?.aborted ? 'REQUEST_CANCELLED' : 'SERVER_UNAVAILABLE',
          signal?.aborted ? '请求已取消' : '云端对话检查超时', { action: name, requestId });
      }
      // KOP emits XML for the same inner-account transport denial on both
      // regular Actions and streaming Actions. Keep the fallback symmetric so
      // a fresh cloud Session can be admitted before its first RunAgent.
      const xmlMessage = responseText.match(/<Message>([^<]{0,400})<\/Message>/i)?.[1] || '';
      const upstreamMessage = String(envelope?.Error?.Message || envelope?.Message || xmlMessage).toLowerCase();
      if (allowInnerFallback && endpoints.isPublicKop(requestBase) && endpoints.innerKop && response.status === 403 && upstreamMessage.includes('inner account')) {
        // Some account keys are restricted to the intranet AICP endpoint. This
        // is endpoint selection, not a retry of a mutating action: reuse the
        // same request id only at the transport layer and never fallback on
        // arbitrary 4xx responses.
        // The intranet AICP endpoint serves plain HTTP on the inner network
        // (matching the legacy SDK client); HTTPS there presents a certificate
        // for another SAN and fails with ERR_TLS_CERT_ALTNAME_INVALID.
        const result = await requestAgainst(endpoints.innerKop, false);
        if (routeKey && !signal?.aborted && (name === 'ListAgents' ? Array.isArray(result.data?.Agents)
          : result.data && normalizeAgent(result.data).id === payload.AgentId)) {
          managedReadRoute = { key: routeKey, expiresAt: Date.now() + MANAGED_AGENT_READ_ROUTE_TTL_MS };
        }
        return result;
      }
      const responseRequestId = String(envelope?.RequestId || envelope?.ResponseMetadata?.RequestId || response.headers.get('x-request-id') || requestId);
      const gatewayCode = envelope?.Error?.Code || envelope?.ResponseMetadata?.Error?.Code || (!envelope && responseText.match(/<Code>([A-Za-z0-9.]+)<\/Code>/)?.[1]);
      const info = { status: response.status, action: name, requestId: responseRequestId };
      if (name === 'CheckIamRole') {
        const failure = deploymentRoleError(response.status, envelope, gatewayCode);
        if (failure) throw new AgentEngineError(failure, deploymentPermissionMessages[failure], info);
        return { requestId: responseRequestId };
      }
      if (kop && ['ListAgents', 'GetAgent', 'ListAgentSchedules'].includes(name)) {
        const failure = deploymentGatewayError(gatewayCode, response.status);
        if (failure === 'DEPLOYMENT_PERMISSION_DENIED') throw new AgentEngineError('CLOUD_ACCESS_DENIED', '当前账号没有查看此云端资源的权限', info);
        if (failure) throw new AgentEngineError(failure, deploymentPermissionMessages[failure], info);
      }
      if (kop && ['CreateAgentProduct', 'UpdateAgent', 'RollbackVersion'].includes(name)) {
        if (permissionCheck && response.status === 412 && gatewayCode === 'DryRunOperation') return { requestId: responseRequestId };
        const failure = deploymentGatewayError(gatewayCode, response.status) || (permissionCheck && 'DEPLOYMENT_PERMISSION_UNVERIFIED');
        if (failure) throw new AgentEngineError(failure, deploymentPermissionMessages[failure], info);
      }
      if (kop && ['InvalidActionOrVesion', 'InvalidActionOrVersion'].includes(observation ? gatewayCode : envelope?.Error?.Code)) {
        throw new AgentEngineError('SERVER_ACTION_NOT_REGISTERED',
          `云端网关尚未开放 ${name}（API ${apiVersion}）；请发布对应 Action 后重试`,
          info);
      }
      if (!envelope) throw new AgentEngineError('SERVER_INVALID_RESPONSE', 'Server 未返回有效 JSON', { status: response.status, action: name, requestId: responseRequestId });
      const nativeResource = ['RetrieveKnowledge', 'QueryMemorySdk', 'CreateMemorySdk', 'ListMemories', 'UpdateMemory', 'DeleteMemory'].includes(name)
        || ((allowedActions === managementActions || allowedActions === customMcpActions) && apiVersion === '2025-11-14')
        || (preserveEnvelope && name === 'ListSessions');
      if (bootstrap && response.ok && bootstrapStatus(envelope.Code) === null) {
        throw new AgentEngineError('SERVER_INVALID_RESPONSE', '云端对话检查返回无效状态', info);
      }
      const codeValid = envelope?.Code == null ? nativeResource : [0, 200].includes(Number(envelope.Code));
      if (!response.ok || !envelope || !codeValid || envelope.Error || envelope.ResponseMetadata?.Error) {
        const status = !response.ok ? response.status : Number(envelope?.Code) || 502;
        if (observation && envelope.Action === name && OBSERVATION_ERRORS.has(envelope.ReasonCode)) {
          const error = new AgentEngineError(envelope.ReasonCode, OBSERVATION_ERRORS.get(envelope.ReasonCode),
            { status, requestId: responseRequestId, action: name });
          error.reasonCode = envelope.ReasonCode;
          throw error;
        }
        if ((name === 'RollbackVersion' || (name === 'UpdateAgent' && payload.DeploymentType === 'ManagedRuntime'))
          && payload.ExpectedVersionId && status === 409
          && [envelope.Data?.Error?.Code, envelope.Error?.Code, envelope.ResponseMetadata?.Error?.Code].includes('VERSION_CONFLICT')) {
          throw new AgentEngineError('DEPLOYMENT_PREVIEW_STALE', '云端运行版本已变化，请重新检查部署',
            { status, requestId: responseRequestId, action: name });
        }
        if (name === 'UpdateAgent' && status === KSXC_ORIGIN_CHANGE_FAILURE.status
          && [envelope?.ReasonCode, envelope?.Message, envelope?.Error?.Code].includes(KSXC_ORIGIN_CHANGE_FAILURE.code)) {
          const { code, message } = KSXC_ORIGIN_CHANGE_FAILURE;
          throw new AgentEngineError(code, message, { status, requestId: responseRequestId, action: name });
        }
        if ((name === 'CreateAgentProduct' || name === 'UpdateAgent') && payload.KsxcWpsLink || name === 'ListAgentModels' && payload.KsxcWpsCatalog) {
          for (const reason of [envelope?.ReasonCode, envelope?.Message, envelope?.Error?.Code, envelope?.ResponseMetadata?.Error?.Code]) {
            const known = KSXC_WPS_FAILURES.get(reason);
            if (known?.status === status) throw new AgentEngineError(known.code ?? reason, known.message,
              { status, requestId: responseRequestId, action: name });
          }
        }
        // Only explicit rejections from the matching write may unlock a new attempt.
        // Gateway timeouts, generic conflicts and responses carrying a target remain ambiguous.
        if (['CreateAgentProduct', 'UpdateAgent', 'DeleteAgent'].includes(name) && !permissionCheck
          && !envelope.Data?.AgentId && !envelope.Data?.TargetVersionId && !envelope.Data?.InstanceId
          && (!envelope.Action || envelope.Action === name) && Number(envelope.Code) === status) {
          if (status === 409 && envelope.Data?.Error?.Code === 'AGENT_LIFECYCLE_BUSY'
            && (name !== 'DeleteAgent' || (envelope.Action === name && !envelope.Data.Accepted))) {
            const code = name === 'DeleteAgent' ? 'DEPLOYMENT_DELETE_BUSY' : 'AGENT_LIFECYCLE_BUSY';
            throw new AgentEngineError(code, deploymentRejections[code], { ...info, status });
          }
          if (name === 'DeleteAgent' && envelope.Action === name && [400, 422].includes(status)
            && (envelope.Data == null || (!envelope.Data.Accepted && ['INVALID_PARAMETER', 'INVALID_ARGUMENT', 'VALIDATION_ERROR'].includes(envelope.Data.Error?.Code)))) {
            throw new AgentEngineError('DEPLOYMENT_DELETE_REJECTED', deploymentRejections.DEPLOYMENT_DELETE_REJECTED, { ...info, status });
          }
          if (envelope.Action === name && ['CreateAgentProduct', 'UpdateAgent'].includes(name)
            && payload.DeploymentType === 'ManagedRuntime' && [400, 422].includes(status)) {
            const reason = envelope.Data?.Error?.Code ?? envelope.ReasonCode ?? gatewayCode;
            const code = envelope.Message === 'MANAGED_MANIFEST_INVALID: invalid description'
              ? 'DEPLOYMENT_DESCRIPTION_REJECTED'
              : reason === 'MANAGED_MANIFEST_INVALID' ? reason : null;
            if (code) throw new AgentEngineError(code, deploymentRejections[code], { ...info, status });
          }
          if (name !== 'DeleteAgent' && envelope.Action === name && [400, 422].includes(status)
            && ['INVALID_PARAMETER', 'INVALID_ARGUMENT', 'VALIDATION_ERROR'].includes(envelope.Data?.Error?.Code)) {
            throw new AgentEngineError('DEPLOYMENT_INPUT_REJECTED', deploymentRejections.DEPLOYMENT_INPUT_REJECTED, { ...info, status });
          }
        }
        // Upstream messages can echo input or credentials. Keep the renderer error bounded and metadata-only.
        if (name === 'DeleteAgent') {
          const message = { 401: '云端凭证已失效，请更新凭证后重试。', 403: '当前账号无权删除此实例，请核对账号和权限。',
            404: '未找到该云端实例，请刷新列表。', 409: '实例状态已变化，请刷新后核对删除结果。',
            429: '删除请求过于频繁，请稍后刷新列表。' }[status];
          throw new AgentEngineError(status === 429 ? 'SERVER_RATE_LIMITED' : 'SERVER_ACTION_FAILED',
            message || `暂时无法确认删除结果（${status}），请刷新列表核对实例状态。`, { ...info, status });
        }
        throw new AgentEngineError(status === 429 ? 'SERVER_RATE_LIMITED' : 'SERVER_ACTION_FAILED',
          `${name} 请求失败（${status}）`, { status, requestId: responseRequestId, action: name });
      }
      if (observation && (envelope.Action !== name || envelope.Code !== 200)) {
        throw new AgentEngineError('SERVER_INVALID_RESPONSE', '云端观测响应与请求不匹配', { status: 502, requestId: responseRequestId, action: name });
      }
      const cloudMcp = kop && name === 'GetMCP' && envelope.Data?.mcp_id === payload.Id && envelope.Data?.enable_auth === true;
      return { data: preserveEnvelope ? envelope : nativeResource ? (envelope.Data ?? envelope) : envelope.Data,
        requestId: responseRequestId, ...(cloudMcp && { studioCredentialRef: cloudMcpCredential(values, serverUrl, payload.Id) }) };
    };
    try {
      // List and detail can reuse the route of a successful signed workbench read.
      const learnedRoute = managedReadRoute;
      if (routeKey && learnedRoute?.key === routeKey && learnedRoute.expiresAt > Date.now()) {
        try {
          return await requestAgainst(endpoints.innerKop, false);
        } catch (error) {
          if (signal?.aborted || (error?.code !== 'SERVER_UNAVAILABLE' && error?.status !== 403)) throw error;
          if (managedReadRoute === learnedRoute) managedReadRoute = undefined;
          if (readDeadline?.signal.aborted) throw error;
          return await requestAgainst(base, false);
        }
      }
      return await requestAgainst(base, !resourceOrigin);
    } finally {
      readDeadline?.dispose();
    }
  }

  /**
   * Skill Service is an AICP KOP GET surface. Keep it separate from the
   * AgentEngine POST Action path so the request method, query canonicalization
   * and signing remain explicit. The returned payload is still normalized to
   * the same `{ data, requestId }` envelope used by `action()`.
   */
  async function skillAction(name, params = {}, { signal, apiVersion = API_VERSION } = {}, fixedConfiguration) {
    if (!SKILL_SERVICE_ACTIONS.has(name) && !(allowedActions === managementActions && name === 'GetSkillSpace')) {
      throw new AgentEngineError('ACTION_NOT_ALLOWED', `Studio 当前不开放 ${name}`);
    }
    const { values } = fixedConfiguration ?? await configuration.resolve();
    const endpoints = resolveEndpointPolicy();
    const base = resolveBase(values);
    if (!endpoints.isKop(base)) throw new AgentEngineError('SKILL_SERVICE_UNAVAILABLE', 'Skill Service 需要 AICP 云端凭证');
    const controlRegion = values.cloudRegion?.toLowerCase() === 'pre-online' ? 'cn-beijing-6' : (values.cloudRegion || 'cn-beijing-6');
    const query = new URLSearchParams({ Action: name, Version: apiVersion });
    for (const [key, value] of Object.entries(params || {})) {
      if (value === undefined || value === null || value === '') continue;
      query.set(key, String(value));
    }
    const requestAgainst = async requestBase => {
      const url = new URL(`/?${query.toString()}`, requestBase);
      if (!values.cloudAccessKey || !values.cloudSecretKey) throw new AgentEngineError('CLOUD_CREDENTIALS_MISSING', '请在「云端凭证」中配置 AK/SK');
      const headers = {
        Accept: 'application/json',
        'X-Action': name,
        'X-Version': apiVersion,
        'X-Ksc-Region': controlRegion,
        ...STUDIO_SOURCE_HEADERS,
      };
      if (values.cloudAccountId) headers['X-Ksc-Account-Id'] = values.cloudAccountId;
      if (values.cloudRegion?.toLowerCase() === 'pre-online') headers['X-KSC-CUSTOM-SOURCE'] = values.cloudCustomSource || 'pre';
      const signed = aws4.sign({ host: url.host, path: url.pathname + url.search, method: 'GET', headers, region: controlRegion, service: 'aicp' }, {
        accessKeyId: values.cloudAccessKey, secretAccessKey: values.cloudSecretKey, sessionToken: values.cloudSessionToken,
      });
      Object.assign(headers, signed.headers);
      let response;
      try {
        response = await fetchImpl(url, { method: 'GET', headers, redirect: 'error', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs) });
      } catch {
        throw new AgentEngineError(signal?.aborted ? 'REQUEST_CANCELLED' : 'SERVER_UNAVAILABLE', signal?.aborted ? '请求已取消' : 'Skill Service 请求未完成，请检查连接', { action: name });
      }
      let envelope;
      try { envelope = await response.json(); }
      catch { throw new AgentEngineError('SERVER_INVALID_RESPONSE', 'Skill Service 未返回有效 JSON', { status: response.status, action: name }); }
      const message = String(envelope?.Error?.Message || envelope?.Message || '').toLowerCase();
      if (endpoints.isPublicKop(requestBase) && endpoints.innerKop && response.status === 403 && message.includes('inner account')) {
        return requestAgainst(endpoints.innerKop);
      }
      if (!response.ok || !envelope || ![0, 200].includes(Number(envelope.Code)) || envelope.Code == null) {
        const status = !response.ok ? response.status : Number(envelope?.Code) || 502;
        throw new AgentEngineError(status === 429 ? 'SERVER_RATE_LIMITED' : 'SKILL_SERVICE_FAILED', `${name} 请求失败（${status}）`, { status, requestId: String(envelope?.RequestId || ''), action: name });
      }
      return { data: envelope.Data || envelope.data || {}, requestId: String(envelope.RequestId || envelope.request_id || '') };
    };
    return requestAgainst(base);
  }

  // Streaming Server Actions use the same Node-only credential boundary as
  // action(). Keep this separate from the JSON envelope parser: RunAgent's
  // Stream=true response is an OpenAI-compatible SSE body, not an Action
  // envelope. The browser only receives the Host's authenticated stream.
  async function streamAction(name, payload = {}, { signal, requestId = randomUUID() } = {}, overrideBase = null) {
    if (!SERVER_ACTIONS.has(name)) throw new AgentEngineError('ACTION_NOT_ALLOWED', `Studio 当前不开放 ${name}`);
    const { values } = await configuration.resolve();
    const endpoints = resolveEndpointPolicy();
    const base = resolveBase(values);
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname);
    if (base.username || base.password || base.search || base.hash || base.pathname !== '/' ||
      (base.protocol !== 'https:' && !(base.protocol === 'http:' && (loopback || endpoints.isInnerKop(base))))) {
      throw new AgentEngineError('SERVER_URL_INVALID', '控制面地址须为 HTTPS origin；HTTP 仅限本机或运行时配置的内网入口');
    }
    const body = JSON.stringify(payload);
    const requestBase = overrideBase || base;
    const kop = endpoints.isKop(requestBase);
    const controlRegion = values.cloudRegion?.toLowerCase() === 'pre-online' ? 'cn-beijing-6' : (values.cloudRegion || 'cn-beijing-6');
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(requestId)) throw new AgentEngineError('INVALID_REQUEST_ID', '请求 ID 必须是 UUID');
    const headers = { 'Content-Type': 'application/json', Accept: 'text/event-stream', 'X-Ksc-Request-Id': requestId, 'X-Ksc-Region': controlRegion, ...STUDIO_SOURCE_HEADERS };
    if (values.cloudAccountId) headers['X-Ksc-Account-Id'] = values.cloudAccountId;
    const url = new URL(kop ? `/?Action=${name}&Version=${API_VERSION}` : `/agentengine/api/v1/${name}`, requestBase);
    if (kop) {
      if (!values.cloudAccessKey || !values.cloudSecretKey) throw new AgentEngineError('CLOUD_CREDENTIALS_MISSING', '请在「云端凭证」中配置 AK/SK');
      if (values.cloudRegion?.toLowerCase() === 'pre-online') headers['X-KSC-CUSTOM-SOURCE'] = values.cloudCustomSource || 'pre';
      Object.assign(headers, { 'X-Action': name, 'X-Version': API_VERSION });
      Object.assign(headers, aws4.sign({ host: url.host, path: url.pathname + url.search, method: 'POST', headers, body, service: 'aicp', region: controlRegion }, {
        accessKeyId: values.cloudAccessKey, secretAccessKey: values.cloudSecretKey, sessionToken: values.cloudSessionToken,
      }).headers);
    } else {
      if (values.cloudServiceToken) headers.Authorization = `Bearer ${values.cloudServiceToken}`;
      if (loopback && sessionToken) headers['X-AgentKit-Session'] = sessionToken;
      else if (!loopback && !values.cloudServiceToken) throw new AgentEngineError('SERVER_CREDENTIALS_MISSING', '自定义 Server 需要专属服务凭证');
    }
    let response;
    try {
      // A RunAgent stream can spend longer in hosted runtime admission when
      // the Agent has a knowledge, memory, or Skill context. Keep the normal
      // control-plane timeout for JSON actions, but give the streaming call a
      // separate bounded window so a slow first token is not reported as a
      // connection failure.
      const requestSignal = signal
        ? AbortSignal.any([signal, AbortSignal.timeout(streamTimeoutMs)])
        : AbortSignal.timeout(streamTimeoutMs);
      response = await fetchImpl(url, { method: 'POST', headers, body, redirect: 'error', signal: requestSignal });
    } catch {
      throw new AgentEngineError(signal?.aborted ? 'REQUEST_CANCELLED' : 'SERVER_UNAVAILABLE', signal?.aborted ? '请求已取消' : 'Server 请求未完成，请检查连接；写请求不会自动重试', { action: name, requestId });
    }
    const contentType = String(response.headers.get('content-type') || '').toLowerCase();
    if (!response.ok || !response.body || (contentType && !contentType.includes('text/event-stream'))) {
      const text = await response.text().catch(() => '');
      let envelope = null; try { envelope = text ? JSON.parse(text) : null; } catch {}
      // KOP returns an XML ErrorResponse for transport-level denials, while
      // normal Action errors are JSON. Parse only the bounded message fields
      // needed for the inner-account endpoint fallback; never surface the
      // response body to the renderer.
      const xmlMessage = text.match(/<Message>([^<]{0,400})<\/Message>/i)?.[1] || '';
      const upstreamMessage = String(envelope?.Error?.Message || envelope?.Message || xmlMessage).toLowerCase();
      if (endpoints.isPublicKop(requestBase) && endpoints.innerKop && response.status === 403 && upstreamMessage.includes('inner account')) {
        return streamAction(name, payload, { signal, requestId }, endpoints.innerKop);
      }
      requestId = String(envelope?.RequestId || envelope?.ResponseMetadata?.RequestId || response.headers.get('x-request-id') || requestId);
      // Only a matching Action rejection is conclusive. A bare gateway 400
      // cannot tell us whether the upstream invocation was accepted.
      if (name === 'RunAgent' && envelope?.Action === name && [400, 422].includes(Number(envelope.Code))
        && (response.ok || response.status === Number(envelope.Code)) && envelope.Data == null) {
        throw new AgentEngineError('CLOUD_INPUT_REJECTED', '本轮消息未通过云端校验，未执行。请检查消息内容后重新发送。',
          { status: Number(envelope.Code), requestId, action: name });
      }
      if (name === 'RunAgent' && (response.status === 403 || response.ok && Number(envelope?.Code) === 403)) {
        const failure = ksxcChatFailure(envelope?.ReasonCode, envelope?.Error?.Code, envelope?.ResponseMetadata?.Error?.Code,
          envelope?.Message, envelope?.detail);
        if (failure) throw new AgentEngineError(failure.code, failure.message, { status: failure.status, requestId, action: name });
      }
      if (name === 'RunAgent' && (response.status === 409 || (response.ok && Number(envelope?.Code) === 409))) {
        // A conflict can mean the previous turn was admitted. Never replay it
        // automatically or expose the untrusted response body in the chat.
        const reason = String(envelope?.ReasonCode || envelope?.Error?.Code || '');
        const message = envelope?.Data?.Status === 'FREEZE' ? '云端 Agent 已冻结，请先在云端恢复运行。'
          : upstreamMessage.includes('target dsh agent version is not ready') ? '云端版本尚未就绪，请等待版本生效后重试。'
          : reason === 'INVOCATION_SESSION_MISMATCH' ? '当前轮次与云端会话不匹配，请重新打开会话并核对记录。'
          : upstreamMessage.includes('approval interaction is no longer pending') ? '审批已结束，请刷新会话查看最新结果。'
          : '云端暂未接受本轮请求，请先刷新会话核对执行结果，避免重复提交。';
        throw new AgentEngineError('SERVER_ACTION_FAILED', message, { status: 409, requestId, action: name });
      }
      if (response.ok && response.body && !contentType.includes('text/event-stream')) {
        const code = Number(envelope?.Code);
        const status = Number.isFinite(code) && code > 0 ? code : response.status || 502;
        const errorCode = envelope?.Error || envelope?.ResponseMetadata?.Error || (Number.isFinite(code) && code > 0)
          ? (status === 429 ? 'SERVER_RATE_LIMITED' : 'SERVER_ACTION_FAILED')
          : 'SERVER_INVALID_RESPONSE';
        throw new AgentEngineError(errorCode, `${name} 未返回事件流（${status}）`, { status, requestId, action: name });
      }
      throw new AgentEngineError('SERVER_ACTION_FAILED', `${name} 请求失败（${response.status}）`, { status: response.status, requestId, action: name });
    }
    return response;
  }
  async function getObservabilityOverview({ range = '24h' } = {}, options) {
    const hours = { '1h': 1, '6h': 6, '24h': 24, '7d': 168, '30d': 720 }[String(range || '24h')] || 24;
    const end = Date.now();
    const result = await action('GetObservabilityOverview', { StartTime: end - hours * 3600 * 1000, EndTime: end }, options);
    return result.data || {};
  }

  async function listAgentRuntimeStats({ Page = 1, PageSize = 50 } = {}, options) {
    const end = Date.now();
    const result = await action('ListAgentRuntimeStats', { Page, PageSize, StartTime: end - 24 * 3600 * 1000, EndTime: end }, options);
    return result.data || {};
  }

  async function listAgents({ page = 1, pageSize = 20, query = '', remoteOnly = false, managedRuntimeOnly = false } = {}, options, fixedConfiguration) {
    if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100
      || typeof query !== 'string' || typeof remoteOnly !== 'boolean' || typeof managedRuntimeOnly !== 'boolean') {
      throw new AgentEngineError('INVALID_QUERY', '分页参数无效');
    }
    // A packaged/local Studio Host is the owner of its on-disk AgentDraft
    // registry. Read that complete local catalog first so a local Agent row
    // does not depend on AgentEngine Server capabilities or N detail calls.
    if (!remoteOnly && !managedRuntimeOnly) {
      try {
        const local = await listLocalAgents({ page, pageSize, query }, options);
        return local;
      } catch (error) {
        if (!(error?.status === 404 || error?.code === 'SERVER_ACTION_FAILED')) throw error;
      }
    }
    const result = await performAction('ListAgents', {
      Page: page, PageSize: pageSize, ...(query.trim() ? { Name: query.trim() } : {}),
      ...(managedRuntimeOnly ? { DeploymentType: 'ManagedRuntime', Framework: STUDIO_MANAGED_RUNTIME_TYPES } : {}),
    }, options, fixedConfiguration);
    if (!Array.isArray(result.data?.Agents)) throw new AgentEngineError('SERVER_INVALID_RESPONSE', 'Server Agent 列表格式不兼容');
    return { items: result.data.Agents.map(item => ({
      ...normalizeAgent(item), updatedAt: item.UpdatedAt || item.updatedAt,
    })), total: result.data.Total, page: result.data.Page || page, pageSize: result.data.PageSize || pageSize,
    requestId: result.requestId, source: 'agentengine-server' };
  }
  async function getAgent(agentId, options, fixedConfiguration) {
    if (typeof agentId !== 'string' || !agentId.trim()) throw new AgentEngineError('INVALID_AGENT_ID', 'AgentId 不能为空');
    try {
      const result = await performAction('GetAgent', { AgentId: agentId.trim() }, options, fixedConfiguration);
      return { ...normalizeAgent(result.data), requestId: result.requestId };
    } catch (error) {
      // Older local Studio servers expose the same resource through their
      // REST catalog but have not yet mounted the shared Web Action name.
      // Keep the public Action API first, then use that authenticated local
      // read-only seam instead of reporting a misleading network failure.
      if (error?.status === 404 && sessionToken) return getLocalAgent(agentId.trim(), options, fixedConfiguration);
      throw error;
    }
  }
  // The Web custom MCP catalog is account-scoped. Its ParamConfig may
  // contain secrets. Only expose identity and availability to the renderer.
  async function customMcpServers({ id, signal } = {}) {
    const resolved = await configuration.resolve();
    if (!resolveEndpointPolicy().isKop(resolveBase(resolved.values))) return null;
    const { data } = await action('DescribeMcpServers', id ? { McpServerIds: [id] } : {},
      { apiVersion: '2025-11-14', signal }, resolved);
    if (!Array.isArray(data?.McpServers)) throw new AgentEngineError('SERVER_INVALID_RESPONSE', '自定义 MCP 目录返回格式不兼容');
    const active = data.McpServers.filter(item => typeof item?.McpServerId === 'string' && item.McpServerId &&
      (!id || item.McpServerId === id) && item.State === 'Active');
    if (id) return active.length === 1 ? customMcpConnection(active[0], resolved.values, serverUrl) : null;
    return Promise.all(active.map(async item => {
      const connection = customMcpConnection(item, resolved.values, serverUrl);
      const ref = connection?.credentialRef;
      return { resourceId: item.McpServerId, name: item.McpServerName || item.McpServerId, catalog: 'custom-mcp',
        description: '云端自定义 MCP',
        ...(!connection ? { disabled: true, unavailableReason: '暂不支持此 MCP 的地址或认证方式' } : {}),
        ...(ref ? { credentialRef: ref, configured: !!(await credentials?.describe?.(ref))?.configured } : {}) };
    }));
  }

  async function listResource(kind, payload = {}, options) {
    const actions = {
      'knowledge-base': 'ListKnowledgeBases',
      'memory-instance': 'ListMemoryInstances',
      mcp: 'ListMCPs',
      'skill-space': 'ListSkillWorkspaces',
    };
    const name = actions[kind];
    if (!name) throw new AgentEngineError('INVALID_RESOURCE_KIND', '不支持的资源类型');
    const result = await action(name, payload, options);
    const raw = result.data || {};
    const candidates = raw.Items || raw.items || raw.Records || raw.records || raw[name.replace(/^List/, '')] || [];
    if (!Array.isArray(candidates)) throw new AgentEngineError('SERVER_INVALID_RESPONSE', `${name} 返回格式不兼容`);
    // MCP list and create share a response model. Only creation may expose
    // a service key. Never forward that field into the renderer's directory.
    return { items: candidates.map(({ api_key, apiKey, ApiKey, APIKey, ...item }) => ({
      ...item,
      id: item.Id || item.id || item.mcp_id || item.ResourceId || item.resourceId || item.InstanceId || item.instanceId,
      resourceId: item.Id || item.id || item.mcp_id || item.ResourceId || item.resourceId || item.InstanceId || item.instanceId,
      name: item.Name || item.name || item.DisplayName || item.displayName || item.Id || item.id,
      region: item.Region || item.region,
      status: item.Status || item.status,
      disabled: Boolean(item.Disabled ?? item.disabled),
    })), total: raw.Total ?? raw.TotalCount ?? raw.total ?? candidates.length, requestId: result.requestId, source: 'agentengine-server' };
  }

  /**
   * Read the local AgentEngine catalog when the Python Server exposes the
   * workspace-backed resource contract.  Cloud Action APIs intentionally do
   * not pretend to expose this catalog: Tool resources in particular are
   * authored by the local Studio workspace and have no ListTools Action.
   */
  async function listCatalogResources({ kind = '', query = '', limit = 100, cursor = '', source = '', status = '' } = {}, options = {}) {
    const { values } = await configuration.resolve();
    let base;
    try { base = new URL(values.cloudServerUrl || serverUrl || 'http://127.0.0.1:8789'); }
    catch { throw new AgentEngineError('SERVER_URL_INVALID', '控制面地址无效'); }
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname);
    if (!loopback || !sessionToken) {
      throw new AgentEngineError('CATALOG_UNAVAILABLE', '当前连接没有可用的本地 AgentEngine 资源目录', { status: 404, action: 'CatalogResources' });
    }
    const params = new URLSearchParams();
    if (kind) params.set('kind', String(kind));
    if (query) params.set('query', String(query));
    params.set('limit', String(Math.min(200, Math.max(1, Number(limit) || 100))));
    if (cursor) params.set('cursor', String(cursor));
    if (source) params.set('source', String(source));
    if (status) params.set('status', String(status));
    const url = new URL(`/api/v1/catalog/resources?${params.toString()}`, base);
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'GET',
        headers: { Accept: 'application/json', 'X-AgentKit-Session': sessionToken },
        redirect: 'error',
        signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new AgentEngineError(options.signal?.aborted ? 'REQUEST_CANCELLED' : 'CATALOG_UNAVAILABLE', options.signal?.aborted ? '请求已取消' : '本地 AgentEngine 资源目录不可用', { action: 'CatalogResources' });
    }
    let payload;
    try { payload = await response.json(); }
    catch { throw new AgentEngineError('SERVER_INVALID_RESPONSE', '本地资源目录未返回有效 JSON', { status: response.status, action: 'CatalogResources' }); }
    if (!response.ok || !payload || !Array.isArray(payload.items)) {
      throw new AgentEngineError('CATALOG_UNAVAILABLE', '本地 AgentEngine 资源目录请求失败', { status: response.status, action: 'CatalogResources' });
    }
    return { ...payload, source: 'agentengine-server', requestId: String(response.headers.get('x-request-id') || '') };
  }
  async function bindMemoryWriter() {
    if (!allowedActions.has('CreateMemorySdk')) throw new AgentEngineError('ACTION_NOT_ALLOWED', '此客户端不能写入记忆');
    const resolved = structuredClone(await configuration.resolve()), values = resolved.values;
    const endpoints = resolveEndpointPolicy();
    // Only the connection's public identity is persisted. Credentials remain
    // in this closure; later settings edits cannot move an admitted write.
    const binding = { contract: 'agentkit.cloud-memory-transport/v1', origin: resolveBase(values).origin,
      region: values.cloudRegion || '', customSource: values.cloudCustomSource || '', trafficSource: resourceTrafficSource || 'agentkit',
      fallbackOrigin: endpoints.innerKop?.origin || '',
      principalDigest: createHash('sha256').update(JSON.stringify([
        values.cloudAccessKey || '', values.cloudServiceToken || '', values.cloudAccountId || '',
      ])).digest('hex') };
    return { binding, write: (payload, options) => performAction('CreateMemorySdk', payload, options, resolved) };
  }
  return {
    getObservabilityOverview, listAgentRuntimeStats, action, skillAction, streamAction, bindMemoryWriter,
    ...(supportsDeploymentIdentity ? { inspectIdentity, checkDeploymentPermission: createDeploymentPermissionCheck(performAction, AgentEngineError, configuration) } : {}),
    ...(allowedActions === customMcpActions ? { customMcpServers } : {}),
    listAgents, getAgent, listResource, listCatalogResources,
  };
}
