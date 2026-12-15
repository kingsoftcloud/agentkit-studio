export function createAgentEdit({
  ui: { React: { createElement: h, useState, useEffect }, AgentCreatePage, EmptyState, buttonStyle },
  hostRemote
}) {
  function AgentEditPage({ agentId, layout, onBack, onSaved, onSavedForDelivery, oneClickPublication, personalExpert }) {
    const [agent, setAgent] = useState(null);
    const [error, setError] = useState('');
    const [generation, setGeneration] = useState(0);
    useEffect(() => {
      let alive = true;
      hostRemote.agent(agentId).then(value => {
        const draft = value?.draft || value;
        if (draft?.metadata?.id !== agentId) throw new Error('未能核对要编辑的 Agent，请返回后重试。');
        if (alive) setAgent(draft);
      })
        .catch(reason => { if (alive) setError(reason?.message || '读取 Agent 失败'); });
      return () => { alive = false; };
    }, [agentId, generation]);
    if (agent?.metadata?.id !== agentId) return h(EmptyState, { title: error || '正在读取 Agent', detail: '读取当前版本和已有绑定。', action: h('button', { onClick: onBack, style: buttonStyle() }, personalExpert ? '返回我的专家' : '返回 Agents') });
    return h(AgentCreatePage, { key: `${agentId}:${agent.metadata?.revision}:${generation}`, initialAgent: agent, layout, onBack, onCreated: onSaved, onSavedForDelivery, oneClickPublication,
      personalExpert, onReload: () => { setAgent(null); setError(''); setGeneration(value => value + 1); } });
  }
  return AgentEditPage;
}
