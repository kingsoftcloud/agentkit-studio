export const AUTHORING_PROMPT = '我想通过对话创建一个 Agent。先了解用途、使用场景和输出要求，信息不足时逐步澄清，每轮最多问两个关键问题；根据讨论持续更新草稿，展示名称、运行时、提示词和实际可用的资源绑定。我明确确认草稿后再创建，不要提前创建，也不要编造资源。我的需求是：';

/** Native navigation owns Session creation; this owner only stages the prompt. */
export function createNativeAuthoring({
  writeConversationAgent,
  events = globalThis.window,
  createEvent = type => new CustomEvent(type),
}) {
  let generation = 0;
  let closed = false;
  let scopeOwner;
  const dispose = () => {
    closed = true;
    generation++;
    scopeOwner = undefined;
  };
  return {
    mount() {
      closed = false;
      generation++;
      const token = {};
      scopeOwner = token;
      return () => { if (scopeOwner === token) dispose(); };
    },
    request() { if (!closed) events.dispatchEvent(createEvent('agentkit-studio:open-authoring')); },
    async openAgentAuthoring({ uiWorkspace, sessions, conversation }) {
      if (closed) return;
      const owner = ++generation;
      await uiWorkspace.openWorkspace(null, sessionId => {
        if (closed || owner !== generation) return;
        const binding = sessions.binding(sessionId);
        // Prepare the retained Session before the native composer opens and restores its caret.
        if (!binding || conversation.input.requestDraftInitialization(binding, {
          prompt: AUTHORING_PROMPT, whenDraftExists: 'keep',
        }) === 'blocked') throw new Error('暂时无法预填 Agent 创建提示词，请重试。');
        writeConversationAgent('', sessionId);
      });
    },
    dispose,
  };
}
