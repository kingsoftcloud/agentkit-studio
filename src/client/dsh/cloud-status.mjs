import { agentFromSessionPreset, cloudAgentIdFromSessionPreset } from '../state/conversation-agent.mjs';
import { operationalDate } from '../state/operational-data.mjs';
import { createRunFailureDetails } from '../components/run-failure-details.mjs';

export function createCloudSessionStatus({
  ui: { React: { createElement: h, useEffect, useState, Fragment }, ReactDOM, ResourceDialog, buttonStyle },
  hostRemote, document = globalThis.document, window = globalThis.window, setInterval = globalThis.setInterval, clearInterval = globalThis.clearInterval
}) {
  const FailureDetails = createRunFailureDetails({ React: { createElement: h, useState } });
  const showDialog = (props, ...children) => {
    const dialog = h(ResourceDialog, { ...props, manageFocus: true }, ...children);
    // The conversation header clips its contents and is behind the chat pane.
    return ReactDOM?.createPortal && document?.body ? ReactDOM.createPortal(dialog, document.body) : dialog;
  };
  function CloudSessionStatus({ sessionId, useSessions, composerBlocks }) {
    const session = useSessions(state => state?.byId?.[sessionId]);
    const presetId = session?.projectionValues?.agentPreset;
    const cloudAgentId = cloudAgentIdFromSessionPreset(presetId);
    const [agent, setAgent] = useState(null), [open, setOpen] = useState(false), [receipt, setReceipt] = useState(null), [error, setError] = useState('');
    const [readiness, setReadiness] = useState(null), [retry, setRetry] = useState(0);
    useEffect(() => {
      if (!cloudAgentId || typeof hostRemote.cloudChatReadiness !== 'function') return;
      const controller = new AbortController();
      const { signal } = controller;
      const store = composerBlocks?.storeFor(sessionId);
      let owned;
      const block = reason => {
        const current = store?.getSnapshot();
        if (!store || current && current !== owned) return;
        owned = reason ? { reason } : undefined;
        composerBlocks.set(sessionId, owned);
      };
      const pending = '正在检查云端执行权限';
      block(pending);
      setReadiness({ sessionId, presetId, pending: true });
      hostRemote.cloudChatReadiness(sessionId, signal).then(result => {
        if (signal.aborted) return;
        if (result?.agentId !== cloudAgentId || result.presetId !== presetId) throw new Error('云端绑定已变化，请重新检查。');
        block();
        setReadiness({ sessionId, presetId, ready: true });
      }).catch(reason => {
        if (signal.aborted) return;
        const message = reason?.message || '云端对话暂不可用，请重试。';
        block('云端对话暂不可用');
        setReadiness({ sessionId, presetId, error: message, details: reason?.details });
      });
      const refresh = () => { block(pending); setRetry(value => value + 1); };
      window?.addEventListener('agentkit-studio:connection-reset', refresh);
      return () => { controller.abort(); window?.removeEventListener('agentkit-studio:connection-reset', refresh); block(); };
    }, [sessionId, presetId, cloudAgentId, retry, composerBlocks]);
    const check = readiness?.sessionId === sessionId && readiness?.presetId === presetId ? readiness : null;
    const stateChip = check?.error
      ? h('button', { type: 'button', style: buttonStyle(), title: check.error, onClick: () => setOpen(true) }, '云端不可用')
      : check?.pending ? h('span', { role: 'status' }, '正在检查云端执行权限') : null;
    const readinessError = check?.error ? h('div', null,
      h('p', { role: 'alert' }, check.error), h(FailureDetails, check.details || {}),
      h('button', { type: 'button', style: buttonStyle(), onClick: () => setRetry(value => value + 1) }, '重新检查')) : null;
    useEffect(() => {
      let active = true; setAgent(null); setReceipt(null); setOpen(false);
      (async () => {
        const first = await hostRemote.agents({ source: 'cloud', pageSize: 100 });
        const items = [...(first.items || [])];
        for (let page = 2; active && items.length < Number(first.total || 0); page++) {
          const next = await hostRemote.agents({ source: 'cloud', pageSize: 100, page });
          if (!next.items?.length) break;
          items.push(...next.items);
        }
        return { items };
      })().then(result => {
        const rows = result.items || [], id = agentFromSessionPreset(presetId, rows);
        if (active) setAgent(rows.find(item => item.metadata?.id === id) || null);
      }).catch(() => {});
      return () => { active = false; };
    }, [sessionId, presetId]);
    useEffect(() => {
      if (!open || !agent) return;
      let active = true;
      const load = async () => {
        try {
          const rows = (await hostRemote.traces(`range=7d&agentId=${encodeURIComponent(agent.metadata.id)}`)).items || [];
          if (active) { setReceipt(rows.find(item => item.sessionId === sessionId && item.executionLocation === 'cloud'
            && item.provenance?.responseId && item.provenance.actualLocation !== 'none') || null); setError(''); }
        } catch { if (active) setError('执行凭据读取失败，请稍后刷新。'); }
      };
      void load(); const timer = setInterval(() => { if (!document.hidden) void load(); }, 5000);
      return () => { active = false; clearInterval(timer); };
    }, [open, agent, sessionId]);
    const managedRuntime = agent?.source === 'agentengine-managed-runtime' || agent?.managedRuntime === true;
    // Keep the historical source-omitted shape compatible with older local
    // deployment records, while admitting the explicit ManagedRuntime row.
    if (!agent || (!managedRuntime && agent.source && agent.source !== 'studio-deployment') || !agent.deployment) {
      return h(Fragment, null, stateChip, open && readinessError
        ? showDialog({ title: '云端对话不可用', onClose: () => setOpen(false) }, readinessError)
        : null);
    }
    const deployment = agent.deployment, bindings = agent.spec?.bindings || {}, plugins = bindings.plugins || [];
    const runtimeLabel = { codex: 'Codex', 'dsh-native': 'DSH Native' }[agent.spec?.runtime?.type] || agent.framework || agent.spec?.runtime?.type || 'ManagedRuntime';
    const modelNames = (deployment.models || [deployment.model]).filter(Boolean);
    const environment = deployment.environment ? `${deployment.environment === 'pre-online' ? '预发' : deployment.environment} · ${deployment.region || '—'}` : '托管 Runtime';
    const pairs = managedRuntime
      ? [['云端 Agent', agent.metadata.id], ['Runtime', runtimeLabel], ['状态', deployment.state || agent.metadata.status || '未知'], ['当前绑定模型', modelNames.join('、') || '由托管 Runtime 决定']]
      : [['云端实例', agent.metadata.id], ['环境', environment], ['当前部署版本', `r${agent.metadata.revision} · ${deployment.buildId}`], ['当前绑定模型', modelNames.join('、')],
        ];
    pairs.push(['MCP', (bindings.mcpServers || []).map(item => typeof item === 'string' ? item : item.resourceId || item.id).join('、') || '未绑定'],
      ['Skill', (bindings.skills || []).map(item => typeof item === 'string' ? item : item.resourceId || item.id).join('、') || '未绑定']);
    pairs.push(...[['knowledge-base', '知识库'], ['memory-instance', '记忆库'], ['skill-space', 'Skill Center']].map(([kind, label]) => {
      const resource = plugins.find(item => item.config?.binding?.resource?.kind === kind)?.config.binding.resource;
      return [label, resource?.id || resource?.resourceId || '未绑定'];
    }));
    const title = managedRuntime ? '托管 Runtime 与执行凭据' : '云端 Agent 与执行凭据';
    const detail = managedRuntime ? 'AgentEngine ManagedRuntime 会话绑定' : '云端冻结版本会话绑定';
    return h(Fragment, null, h('button', { type: 'button', onClick: () => setOpen(true), title: agent.metadata.id, style: { ...buttonStyle(), fontSize: '11px', padding: '4px 8px' } }, managedRuntime ? '云端 · 托管' : '云端 · ' + (deployment.environment === 'pre-online' ? '预发' : deployment.environment)),
      stateChip,
      open ? showDialog({ title, detail, onClose: () => setOpen(false), wide: true },
        readinessError || (check?.ready ? h('p', null, '云端会话已通过身份与可用性检查。') : null),
        h('dl', { style: { display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr)', gap: '10px 18px', overflowWrap: 'anywhere' } }, pairs.map(([key, value]) => h(Fragment, { key }, h('dt', null, key), h('dd', { style: { margin: 0 } }, value)))),
        receipt ? h('div', null, h('h4', null, '最近一轮 · 云端响应已核验'), h('p', null, `${receipt.status} · ${receipt.provenance.model} · ${operationalDate(receipt.completedAt)}`),
          h('p', { style: { overflowWrap: 'anywhere', fontSize: '12px' } }, `本轮版本：r${receipt.provenance.revision || '—'} · ${receipt.provenance.buildId}`),
          receipt.provenance.resourceBindings ? h('p', { style: { fontSize: '12px', overflowWrap: 'anywhere' } }, '本轮绑定：',
            [`MCP ${(receipt.provenance.resourceBindings.mcpServers || []).join('、') || '无'}`, `Skill ${(receipt.provenance.resourceBindings.skills || []).join('、') || '无'}`,
              ...(receipt.provenance.resourceBindings.platform || []).map(item => `${{ 'knowledge-base': '知识库', 'memory-instance': '记忆库', 'skill-space': 'Skill Center' }[item.kind] || item.kind} ${item.id}`)].join(' · ')) : null,
          h('p', { style: { overflowWrap: 'anywhere', fontSize: '12px' } }, `Response ID：${receipt.provenance.responseId}`),
          receipt.provenance.resourceChecks?.length ? h('ul', null, receipt.provenance.resourceChecks.map((check, i) => h('li', { key: i }, `${check.kind} · ${check.action} · ${check.resourceId} · ${check.status}${check.hitCount !== undefined ? ` · 命中 ${check.hitCount}` : ''}${check.definitionCount !== undefined ? ` · 已加载 ${check.definitionCount} 项定义` : ''}${check.accepted !== undefined ? ` · 写入${check.accepted ? '已受理' : '未受理'}` : ''}${check.code ? ' · ' + check.code : ''} · ${check.durationMs} ms`))) : h('p', null, '本轮没有资源调用凭据。旧镜像尚不返回此信息；不能据此判定资源执行成功。'))
          : h('p', null, '可在运行观测中查看每轮的执行位置和结果。'),
        error ? h('p', { role: 'alert' }, error) : null) : null);
  }
  return CloudSessionStatus;
}
