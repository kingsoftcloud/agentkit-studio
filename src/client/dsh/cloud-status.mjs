import { locationIcon } from './session-location.mjs';
import { agentFromSessionPreset, cloudAgentIdFromSessionPreset, isLocalSessionPreset } from '../state/conversation-agent.mjs';
import { cloudTaskState, createAnswerDrafts, createCloudTask } from './cloud-task.mjs';
import { BRAND } from '../theme.mjs';
import { operationalDate } from '../state/operational-data.mjs';
import { createRunFailureDetails } from '../components/run-failure-details.mjs';

export function createCloudSessionStatus({
  ui: { React: { createElement: h, useEffect, useRef, useState, Fragment }, ReactDOM, ResourceDialog, buttonStyle },
  hostRemote, document = globalThis.document, window = globalThis.window, setInterval = globalThis.setInterval, clearInterval = globalThis.clearInterval
}) {
  const drafts = createAnswerDrafts(window);
  const CloudTask = createCloudTask({ React: { createElement: h, useEffect, useRef, useState }, buttonStyle, hostRemote, drafts });
  const FailureDetails = createRunFailureDetails({ React: { createElement: h, useState } });
  const showDialog = (props, ...children) => {
    const dialog = h(ResourceDialog, { ...props, manageFocus: true }, ...children);
    // The conversation header clips its contents and is behind the chat pane.
    return ReactDOM?.createPortal && document?.body ? ReactDOM.createPortal(dialog, document.body) : dialog;
  };
  function CloudSessionStatus({ sessionId, useSessions, composerBlocks }) {
    const session = useSessions(state => state?.byId?.[sessionId]);
    const presetId = session?.projectionValues?.agentPreset;
    const local = isLocalSessionPreset(presetId);
    const cloudAgentId = cloudAgentIdFromSessionPreset(presetId);
    const [connection, setConnection] = useState(0);
    const key = JSON.stringify([sessionId, presetId, connection]);
    const [record, setAgent] = useState(null), [dialog, setDialog] = useState(null);
    const [expanded, setExpanded] = useState(null);
    const agent = record?.key === key ? record.agent : null, open = dialog === key;
    const setOpen = value => { setDialog(value ? key : null); if (!value) setExpanded(null); };
    const [receipt, setReceipt] = useState(null), [error, setError] = useState('');
    const [readiness, setReadiness] = useState(null), [retry, setRetry] = useState(0);
    const [acknowledged, setAcknowledged] = useState(null);
    const previous = useRef(null);
    const refresh = () => setRetry(value => value + 1);
    const running = session?.running === true;
    useEffect(() => {
      if (!cloudAgentId || typeof hostRemote.cloudChatReadiness !== 'function') return;
      const controller = new AbortController();
      const { signal } = controller;
      const store = composerBlocks?.storeFor(sessionId);
      let owned, busy = false, polling = running;
      const block = reason => {
        const current = store?.getSnapshot();
        if (!store || current && current !== owned || current?.reason === reason) return;
        owned = reason ? { reason } : undefined;
        composerBlocks.set(sessionId, owned);
      };
      const pending = '正在检查云端执行权限';
      const load = async () => {
        if (busy || signal.aborted) return;
        busy = true;
        try {
          const result = await hostRemote.cloudChatReadiness(sessionId, signal);
          if (signal.aborted) return;
          if (result?.agentId !== cloudAgentId || result.presetId !== presetId
            || (result.recovery || result.sessionId != null) && result.sessionId !== sessionId) throw new Error('云端绑定已变化，请重新检查。');
          const task = result.recovery, state = cloudTaskState(task);
          if (previous.current?.key === key) {
            for (const card of previous.current.pending || []) {
              if (!task?.pending?.some(next => next.draftId === card.draftId)) drafts.remove(card);
            }
          }
          previous.current = { key, pending: task?.pending };
          polling = running || state?.running;
          block(task?.status === 'unconfirmed' && task.traceId && task.traceId === acknowledged ? undefined : state?.block || undefined);
          setReadiness({ key, ready: true, task, running });
        } catch (reason) {
          if (signal.aborted) return;
          block('云端对话暂不可用');
          setReadiness({ key, error: reason?.message || '云端对话暂不可用，请重试。', details: reason?.details });
        } finally { busy = false; }
      };
      const reset = () => {
        controller.abort();
        block(pending);
        // A transport reset can reconnect to the very same Host. Hide the
        // card now, but only an exact, re-authorized draftId can reload it.
        previous.current = null;
        setAcknowledged(null);
        setConnection(value => value + 1);
      };
      block(pending);
      setReadiness(current => current?.key === key && current.ready && current.running === running
        ? current : { key, pending: true });
      void load();
      const timer = setInterval(() => { if (polling && !document?.hidden) void load(); }, 4000);
      const visible = () => { if (!document?.hidden) void load(); };
      window?.addEventListener('agentkit-studio:connection-reset', reset);
      document?.addEventListener?.('visibilitychange', visible);
      return () => {
        controller.abort();
        window?.removeEventListener('agentkit-studio:connection-reset', reset);
        document?.removeEventListener?.('visibilitychange', visible);
        clearInterval(timer);
        block();
      };
    }, [key, cloudAgentId, running, retry, composerBlocks, acknowledged]);
    const check = readiness?.key === key ? readiness : null;
    const task = check?.task, state = cloudTaskState(task);
    const admitted = !cloudAgentId || !hostRemote.cloudChatReadiness || check?.ready === true;
    const showReceipt = open && admitted && (!task || expanded === key);
    const cloudButton = (description, text, warning = false) => h('button', {
      type: 'button', className: 'ak-session-location-action', title: description, 'aria-label': description,
      'aria-haspopup': 'dialog', onClick: () => setOpen(true), style: warning ? { color: BRAND.signal } : undefined,
    }, locationIcon(h, 'cloud', 17, true), text);
    const stateChip = check?.error
      ? cloudButton('云端不可用 · ' + check.error, '云端不可用', true)
      : check?.pending ? h('span', { role: 'status' }, '正在检查云端执行权限')
        : state ? cloudButton('云端任务 · ' + state.label + (state.hint ? ' · ' + state.hint : ''), state.label, !!state.block) : null;
    const readinessError = check?.error ? h('div', null,
      h('p', { role: 'alert' }, check.error), h(FailureDetails, check.details || {}),
      h('button', { type: 'button', style: buttonStyle(), onClick: refresh }, '重新检查')) : null;
    const taskView = state ? h(CloudTask, { key, task, identity: { sessionId, agentId: cloudAgentId, presetId }, refresh,
      acknowledged: acknowledged === task.traceId, acknowledge: () => { setAcknowledged(task.traceId); setOpen(false); } }) : null;
    useEffect(() => {
      let active = true; setAgent(null); setReceipt(null); setError(''); setOpen(false);
      if (local || !presetId?.startsWith('agentkit-studio-agent-') || presetId.startsWith('agentkit-studio-agent-ar-local-')) return;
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
        const rows = result.items || [], id = cloudAgentId || agentFromSessionPreset(presetId, rows);
        if (active) setAgent({ key, agent: rows.find(item => item.metadata?.id === id) });
      }).catch(() => {});
      return () => { active = false; };
    }, [key]);
    useEffect(() => {
      if (!showReceipt || !agent || !hostRemote.traces) return;
      const controller = new AbortController();
      const { signal } = controller;
      const agentId = agent.metadata.id;
      let busy = false;
      const load = async () => {
        if (busy || signal.aborted) return;
        busy = true;
        try {
          const query = new URLSearchParams({ range: '7d', agentId, sessionId, executionLocation: 'cloud', limit: '1' });
          const rows = (await hostRemote.traces(query.toString(), signal)).items || [];
          if (signal.aborted) return;
          const latest = rows.find(item => item.agentId === agentId && item.sessionId === sessionId && item.executionLocation === 'cloud');
          const proof = latest?.provenance;
          setReceipt(proof?.responseId && (!proof.actualLocation || proof.actualLocation === 'cloud')
            && (!proof.cloudAgentId || proof.cloudAgentId === agentId) ? latest : null);
          setError('');
        } catch {
          if (!signal.aborted) { setReceipt(null); setError('执行凭据读取失败，请稍后刷新。'); }
        } finally { busy = false; }
      };
      void load();
      const timer = setInterval(() => { if (!document?.hidden) void load(); }, 5000);
      return () => { controller.abort(); clearInterval(timer); };
    }, [showReceipt, agent, sessionId]);
    if (local) {
      return h('span', { className: 'ak-session-location-action', title: '当前会话绑定本地智能体' }, locationIcon(h, 'local', 17));
    }
    const managedRuntime = agent?.source === 'agentengine-managed-runtime' || agent?.managedRuntime === true;
    // Keep the historical source-omitted shape compatible with older local
    // deployment records, while admitting the explicit ManagedRuntime row.
    if (!admitted || !agent || (!managedRuntime && agent.source && agent.source !== 'studio-deployment') || !agent.deployment) {
      const bound = cloudAgentId ? h('span', { className: 'ak-session-location-action', title: '当前会话绑定云端智能体' }, locationIcon(h, 'cloud', 17)) : null;
      return h(Fragment, null, stateChip || bound, open && (readinessError || taskView || check?.pending)
        ? showDialog({ title: readinessError ? '云端对话不可用' : '云端任务', onClose: () => setOpen(false) },
          readinessError || taskView || '正在核对任务…')
        : null);
    }
    const deployment = agent.deployment, bindings = agent.spec?.bindings || {}, plugins = bindings.plugins || [];
    const runtimeLabel = { codex: 'Codex', 'dsh-native': 'DSH Native' }[agent.spec?.runtime?.type] || agent.framework || agent.spec?.runtime?.type || 'ManagedRuntime';
    const modelNames = (deployment.models || [deployment.model]).filter(Boolean);
    const environment = deployment.environment ? `${deployment.environment === 'pre-online' ? '预发' : deployment.environment} · ${deployment.region || '— —'}` : '托管 Runtime';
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
    const scope = managedRuntime ? '托管' : deployment.environment === 'pre-online' ? '预发' : deployment.environment;
    const label = ['云端智能体', scope, agent.metadata.id, '查看执行凭据'].filter(Boolean).join(' · ');
    return h(Fragment, null, stateChip || cloudButton(label, deployment.environment === 'pre-online' ? '预发' : null),
      open ? showDialog({ title: taskView ? '云端任务' : title,
        detail: taskView ? agent.metadata.name || agent.metadata.id : detail, onClose: () => setOpen(false), wide: !taskView },
        taskView || (check?.ready ? h('p', null, '云端会话已通过身份与可用性检查。') : null),
        h(taskView ? 'details' : Fragment, taskView ? { onToggle: event => setExpanded(event.currentTarget.open ? key : null) } : null,
        taskView ? h('summary', { tabIndex: 0, style: { cursor: 'pointer', fontSize: 13, color: BRAND.inkMuted } }, '查看会话绑定与执行凭据') : null,
        h('dl', { style: { display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr)', gap: '10px 18px', overflowWrap: 'anywhere' } }, pairs.map(([key, value]) => h(Fragment, { key }, h('dt', null, key), h('dd', { style: { margin: 0 } }, value)))),
        showReceipt && receipt && !running && !state?.running && (!task?.traceId || task.traceId === receipt.traceId) ? h('div', null, h('h4', null, '本机留存 · 已核验响应来源'), h('p', null, `${receipt.status} · ${receipt.provenance.model} · ${operationalDate(receipt.completedAt)}`),
          h('p', { style: { overflowWrap: 'anywhere', fontSize: '12px' } }, `本轮版本：r${receipt.provenance.revision || '— —'} · ${receipt.provenance.buildId}`),
          receipt.provenance.resourceBindings ? h('p', { style: { fontSize: '12px', overflowWrap: 'anywhere' } }, '本轮绑定：',
            [`MCP ${(receipt.provenance.resourceBindings.mcpServers || []).join('、') || '无'}`, `Skill ${(receipt.provenance.resourceBindings.skills || []).join('、') || '无'}`,
              ...(receipt.provenance.resourceBindings.platform || []).map(item => `${{ 'knowledge-base': '知识库', 'memory-instance': '记忆库', 'skill-space': 'Skill Center' }[item.kind] || item.kind} ${item.id}`)].join(' · ')) : null,
          h('p', { style: { overflowWrap: 'anywhere', fontSize: '12px' } }, `Response ID：${receipt.provenance.responseId}`),
          receipt.provenance.resourceChecks?.length ? h('ul', null, receipt.provenance.resourceChecks.map((check, i) => h('li', { key: i }, `${check.kind} · ${check.action} · ${check.resourceId} · ${check.status}${check.hitCount !== undefined ? ` · 命中 ${check.hitCount}` : ''}${check.definitionCount !== undefined ? ` · 已加载 ${check.definitionCount} 项定义` : ''}${check.accepted !== undefined ? ` · 写入${check.accepted ? '已受理' : '未受理'}` : ''}${check.code ? ' · ' + check.code : ''} · ${check.durationMs} ms`))) : h('p', null, '本轮没有资源调用凭据。旧镜像尚不返回此信息；不能据此判定资源执行成功。'))
          : h('p', null, '可在运行观测中查看每轮的执行位置和结果。'),
        error ? h('p', { role: 'alert' }, error) : null)) : null);
  }
  return CloudSessionStatus;
}
