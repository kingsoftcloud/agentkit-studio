export const TURN_EXECUTION_EVENT = 'agentkit/turn-execution';
export const CLOUD_PROVIDER = 'agentkit-studio-cloud';
export const MANAGED_KSXC_MODEL = 'agentengine-ksxc-default';
export const MANAGED_CLOUD_MODEL = 'agentengine-runtime-default';
// Keep a Web version distinct from Studio's local deployment version IDs.
export const PLATFORM_VERSION_PREFIX = 'platform-';
// Only the frozen deployment owns model choices. API-managed Agents route
// through the matching runtime default even if another deployment lists more.
export function cloudAgentModels(agent) {
  if (agent.managedRuntime === true && agent.source !== 'studio-deployment') {
    return [agent.spec?.runtime?.type === 'ksxc' ? MANAGED_KSXC_MODEL : MANAGED_CLOUD_MODEL];
  }
  const deployment = agent.deployment || {};
  const primary = deployment.model || deployment.Model || deployment.modelName;
  const models = Array.isArray(deployment.models) ? deployment.models : [];
  return [...new Set([primary, ...models].filter(id => typeof id === 'string').map(id => id.trim()).filter(Boolean))];
}

const active = new Set(['starting', 'started', 'running', 'in_progress', 'resuming', 'pending', 'queued', 'waiting',
  'paused', 'awaiting_input', 'waiting_for_approval', 'waiting_for_input']);
export const isActiveCloudTurn = status => active.has(status);

export function cloudAgentIdFromSessionPreset(presetId) {
  if (typeof presetId !== 'string') return null;
  // Local records always use ar-local-. Old cloud presets and current
  // deployment-specific presets both carry the platform Agent ID.
  return /^agentkit-studio-agent-(ar-(?!local-)[A-Za-z0-9_-]+?)-r[1-9]\d*(?:-|_|$)/.exec(presetId)?.[1] ?? null;
}

export function cloudRouteUnavailable() {
  return Object.assign(new Error('云端会话的运行路由不可用。请重新打开该云端 Agent，或在连接恢复后重试。'), {
    code: 'CLOUD_CHAT_ROUTE_UNAVAILABLE', failureStage: 'routing',
  });
}

// Older Responses producers omit some of these fields. Check every explicit
// binding before a delta, tool call or approval can reach this conversation.
export function cloudStreamGuard({ agentId, sessionId, invocationId }, mismatch = cloudRouteUnavailable) {
  let responseId;
  const verifyResponse = id => {
    if (id == null) return;
    if (typeof id !== 'string' || !id || responseId && id !== responseId) throw mismatch();
    responseId = id;
  };
  const verify = part => {
    if (!part) return;
    if (part.session_id != null && part.session_id !== sessionId
      || part.invocation_id != null && part.invocation_id !== invocationId
      || part.metadata?.agentengine?.invocation_id != null && part.metadata.agentengine.invocation_id !== invocationId
      || part.metadata?.agentkit?.agentId != null && part.metadata.agentkit.agentId !== agentId) throw mismatch();
    verifyResponse(part.response_id);
  };
  const verifyItem = item => {
    verify(item);
    if (item?.type === 'message' && Array.isArray(item.content)) item.content.forEach(verify);
  };
  return event => {
    const type = event?.type || event?.event;
    if (!event?.response && /^response\.(created|in_progress|completed)$/i.test(type)) verifyResponse(event.id);
    verifyResponse(event?.response?.id);
    verify(event);
    verify(event?.response);
    verify(event?.part);
    verifyItem(event?.item);
    // A tool result also has an output array. Its payload is opaque data.
    if (/^response\.completed$/i.test(type)) {
      if (Array.isArray(event.output)) event.output.forEach(verifyItem);
      if (Array.isArray(event.response?.output)) event.response.output.forEach(verifyItem);
    }
  };
}

export function traceIdentifier(value) {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value) ? value : undefined;
}

// Signed deployments use different session and run IDs on the wire. Never
// join by name, timestamp, response suffix, or half of an identity pair.
export function cloudTraceRunId(trace, agentId, sessionId) {
  const source = trace?.provenance;
  if (!agentId || !sessionId || trace?.executionLocation !== 'cloud' || trace.agentId !== agentId
    || (source?.actualLocation && source.actualLocation !== 'cloud')
    || (source?.cloudAgentId && source.cloudAgentId !== agentId)) return;
  if (source && (Object.hasOwn(source, 'cloudSessionId') || Object.hasOwn(source, 'cloudInvocationId'))) {
    return source.cloudSessionId === sessionId ? traceIdentifier(source.cloudInvocationId) : undefined;
  }
  return trace.sessionId === sessionId ? traceIdentifier(trace.runId) : undefined;
}

export const failureStageLabels = Object.freeze({
  routing: '路由检查', authorization: '身份与授权', resources: '资源准备', dispatch: '提交云端运行',
  stream: '读取运行结果', model: '模型请求', tool: '工具调用', execution: '执行',
});

export function normalizeFailureStage(value) {
  return typeof value === 'string' && Object.hasOwn(failureStageLabels, value) ? value : undefined;
}

export const cloudChatError = (code, message, failureStage, requestId) =>
  Object.assign(new Error(message), { code, failureStage, requestId: traceIdentifier(requestId) });

export function verifyCloudChatBootstrap(result, agentId) {
  const info = result?.data;
  if (info?.Agent?.AgentId !== agentId || typeof info.AuthorizationScopeKey !== 'string' || !info.AuthorizationScopeKey.trim()) {
    throw cloudChatError('CLOUD_CHAT_IDENTITY_UNVERIFIED', '云端返回的 Agent 或当前身份范围无法核验。', 'authorization', result?.requestId);
  }
  if (info.Stream !== true || !Array.isArray(info.ApiFormats) || !info.ApiFormats.includes('responses')
    || !Array.isArray(info.Modules) || !info.Modules.includes('Chat')
    || info.SharePermissions?.Interactive === false || info.Capabilities?.HostedChat?.Enabled === false) {
    throw cloudChatError('CLOUD_CHAT_UNAVAILABLE', '当前云端 Agent 未开放可用的流式对话。', 'routing', result?.requestId);
  }
  return info;
}
