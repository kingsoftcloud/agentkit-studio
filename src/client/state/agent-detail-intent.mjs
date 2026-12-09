// DSH may mount the destination panel before or after selecting it.
export const AGENT_DETAIL_EVENT = 'agentkit-studio:open-agent-detail';
const pending = new WeakMap();

export function requestAgentDetail(agent, window) {
  pending.set(window, agent);
  window.dispatchEvent(new CustomEvent(AGENT_DETAIL_EVENT));
}

export function peekAgentDetail(window) {
  return pending.get(window);
}

export function consumeAgentDetail(window) {
  const agent = pending.get(window);
  pending.delete(window);
  return agent;
}
