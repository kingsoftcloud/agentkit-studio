const STORAGE_KEY = 'agentkit-studio:conversation-agent';
export { cloudAgentIdFromSessionPreset } from '../../cloud-chat-contract.mjs';

export function isLocalSessionPreset(presetId) {
  return /^agentkit-studio-agent-(?:ar-local-[a-f0-9]{16}|team-role-[a-f0-9]{24})-r[1-9]\d*(?:-|_|$)/.test(presetId);
}

/** Match durable preset identity; display storage never overrides execution. */
export function agentFromSessionPreset(presetId, agents) {
  if (typeof presetId !== 'string') return null;
  const agent = agents.find(item => {
    const id = item?.metadata?.id || item?.id;
    if (!id) return false;
    const encoded = encodeURIComponent(String(id)).replace(/%/g, '_').replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 180) || 'unknown';
    return presetId.startsWith(`agentkit-studio-agent-${encoded}-r`);
  });
  return agent?.metadata?.id || agent?.id || null;
}

export function createConversationAgentState({
  storage = () => globalThis.window.localStorage,
  events = globalThis.window,
  createEvent = (type, detail) => new CustomEvent(type, { detail }),
  now = Date.now,
} = {}) {
  const key = sessionId => sessionId ? `${STORAGE_KEY}:${sessionId}` : STORAGE_KEY;
  const read = sessionId => {
    if (!sessionId) return null;
    try {
      const value = JSON.parse(storage().getItem(key(sessionId)));
      return typeof value?.agentId === 'string' && value.agentId ? value : null;
    } catch { return null; }
  };
  return {
    readConversationAgent: sessionId => read(sessionId)?.agentId ?? null,
    readConversationAgentName: sessionId => read(sessionId)?.name || '',
    writeConversationAgent(agentId, sessionId, name) {
      const previous = read(sessionId);
      const value = { agentId: agentId || null, updatedAt: now() };
      if (agentId) value.name = name ?? (previous?.agentId === agentId ? previous.name : '') ?? '';
      try { storage().setItem(key(sessionId), JSON.stringify(value)); } catch { /* private mode */ }
      events.dispatchEvent(createEvent('agentkit-studio:conversation-context-change', { ...value, sessionId }));
    },
  };
}
