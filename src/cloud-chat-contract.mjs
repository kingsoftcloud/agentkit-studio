export const TURN_EXECUTION_EVENT = 'agentkit/turn-execution';
export const MANAGED_CLOUD_MODEL = 'agentengine-runtime-default';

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

export function traceIdentifier(value) {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value) ? value : undefined;
}

export const failureStageLabels = Object.freeze({
  routing: '路由检查', authorization: '身份与授权', resources: '资源准备', dispatch: '提交云端运行',
  stream: '读取运行结果', model: '模型请求', tool: '工具调用', execution: '执行',
});

export function normalizeFailureStage(value) {
  return typeof value === 'string' && Object.hasOwn(failureStageLabels, value) ? value : undefined;
}
