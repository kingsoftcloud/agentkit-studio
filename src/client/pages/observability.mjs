import { breadcrumb } from '../components/breadcrumb.mjs';
import { publicFailureContent, redactDiagnosticText } from '../../diagnostic-text.mjs';
import { createStatusText } from '../components/status-text.mjs';
import { createRunFailureDetails } from '../components/run-failure-details.mjs';
import { operationalCollection, operationalDate, operationalId, operationalLabel } from '../state/operational-data.mjs';
import { recentAgentSessions } from '../state/observed-agent-sessions.mjs';
import { BRAND as DEFAULT_BRAND } from '../theme.mjs';

const EMBEDDED_RANGES = [['24h', '近 24 小时'], ['7d', '近 7 天'], ['30d', '近 30 天']];
const STATUSES = [['all', '全部状态'], ['success', '已完成'], ['failed', '失败'], ['active', '运行中']];
const STATUS_LABELS = {
  SUCCEEDED: ['ok', '成功'], SUCCESS: ['ok', '成功'], COMPLETED: ['ok', '已完成'],
  FAILED: ['err', '失败'], ERROR: ['err', '失败'], INTERRUPTED: ['err', '已中断'],
  CANCELED: ['neutral', '已取消'], CANCELLED: ['neutral', '已取消'],
  RUNNING: ['run', '运行中'], PENDING: ['warn', '等待中'], QUEUED: ['warn', '排队中'],
};

// Older local traces store the originating event separately from its projected Span.
function eventsForSpan(trace, span) {
  if (Array.isArray(span.events)) return span.events;
  if (!Array.isArray(trace?.events)) return [];
  const id = span.spanId || span.id;
  return trace.events.filter(event => {
    if (!event) return false;
    const eventSpanId = event.spanId || event.span_id;
    if (eventSpanId) return id === eventSpanId;
    return event.seq != null && event.seq === span.attributes?.seq && event.at === span.startedAt
      && (event.event_type || event.type) === span.name;
  }).map(event => ({ name: event.event_type || event.type, at: event.at, seq: event.seq }));
}

export function createObservabilityPage({ ui, hostRemote, actions, window = globalThis.window, document = globalThis.document }) {
  const { React: { createElement: h, useEffect, useRef, useState, Fragment }, EmptyState, Metric, OperationalBars, OperationalPageHeading,
    OperationalPager, OperationalTable, OperationalToolbar, ResourceDialog, StudioPageTabs, buttonStyle, inputStyle, operationalStatus, BRAND = DEFAULT_BRAND } = ui;
  const Pill = createStatusText(h);
  const { Search, Filter, Sort, Pager } = createAgentTableControls(ui);
  const FailureDetails = createRunFailureDetails({ React: { createElement: h, useState } });
  const locationLabel = row => row?.provenance?.actualLocation === 'none' ? '待确认'
    : row?.executionLocation === 'cloud' ? '云端 · 本机留存凭据' : '本地';
  function ObservabilityPage({ focus, onClearFocus, embedded = false } = {}) {
    const [clearedFocus, setClearedFocus] = useState(null);
    const scope = focus?.section === 'observe' && focus.agentId && ['local', 'cloud'].includes(focus.source)
      && focus !== clearedFocus ? focus : null;
    const cloudRun = embedded && scope?.source === 'cloud';
    const localRun = embedded && scope?.source === 'local';
    const [snapshot, setSnapshot] = useState(null);
    const [sessionList, setSessionList] = useState(null);
    const [error, setError] = useState('');
    const [range, setRange] = useState(embedded ? '7d' : '24h');
    const [query, setQuery] = useState('');
    const [agentFilter, setAgentFilter] = useState('all');
    const [statusFilter, setStatusFilter] = useState('all');
    const [page, setPage] = useState(0);
    const [localPageSize, setLocalPageSize] = useState(20);
    const [traceSort, setTraceSort] = useState(null);
    const [selectedRecord, setSelected] = useState(null);
    const [selectedSpan, setSelectedSpan] = useState(null);
    const [spanTab, setSpanTab] = useState(null);
    const [detailTab, setDetailTab] = useState('spans');
    const [raw, setRaw] = useState(null);
    const [detailLoading, setDetailLoading] = useState(false);
    const listRequest = useRef(0);
    const detailRequest = useRef(0);
    const drawerTrigger = useRef(null);
    const pageSize = localRun ? localPageSize : 12;
    const localSearch = localRun ? query.trim() : '';
    const requestKey = JSON.stringify([range, scope?.agentId, scope?.source, localSearch]);
    const current = snapshot?.key === requestKey ? snapshot : null;
    const { status = 'loading', overview, traces = [], agents = [], issue = '' } = current || {};
    const inScope = trace => !scope || (String(trace?.agentId || trace?.AgentId || '') === scope.agentId
      && (trace?.executionLocation || 'local') === scope.source);
    const selected = inScope(selectedRecord) ? selectedRecord : null;
    const closeTrace = () => {
      detailRequest.current++;
      setSelected(null);
      if (drawerTrigger.current?.isConnected) drawerTrigger.current.focus();
      drawerTrigger.current = null;
    };

    const load = async (search = query) => {
      const request = ++listRequest.current;
      setSnapshot({ key: requestKey, status: 'loading' });
      setError('');
      const filters = new URLSearchParams({ range });
      if (scope) {
        filters.set('agentId', scope.agentId);
        filters.set('executionLocation', scope.source);
      }
      const qs = new URLSearchParams(filters);
      qs.set('limit', '200');
      if (search.trim()) qs.set('query', search.trim());
      const result = await Promise.allSettled([
        cloudRun ? Promise.resolve(null) : hostRemote.tracesOverview(filters.toString()),
        hostRemote.traces(qs.toString()),
        scope ? Promise.resolve(null) : hostRemote.agents(),
      ]);
      if (request !== listRequest.current) return;
      if (result[1].status === 'rejected' && (cloudRun || result[0].status === 'rejected')) {
        setSnapshot({ key: requestKey, status: 'error', issue: (cloudRun ? result[1] : result[0]).reason?.message || '观测 Host 不可用' });
        return;
      }
      setSnapshot({
        key: requestKey,
        status: 'ready',
        overview: result[0].status === 'fulfilled' ? result[0].value : null,
        traces: result[1].status === 'fulfilled' ? operationalCollection(result[1].value, ['items', 'traces']).filter(inScope) : [],
        agents: result[2].status === 'fulfilled' ? operationalCollection(result[2].value, ['items', 'agents']) : [],
        listUnavailable: result[1].status === 'rejected',
        issue: result.some(item => item.status === 'rejected') ? '部分观测数据暂不可用。' : '',
      });
    };

    useEffect(() => {
      setQuery(''); setStatusFilter('all'); setPage(0); closeTrace();
      return () => { detailRequest.current++; };
    }, [scope]);
    useEffect(() => {
      if (embedded && !scope) return;
      const timer = localSearch ? setTimeout(() => { void load(localSearch); }, 200) : null;
      if (!timer) void load('');
      return () => { clearTimeout(timer); listRequest.current++; };
    }, [embedded, requestKey, scope]);
    useEffect(() => {
      if (scope?.source !== 'local' || !actions?.subscribeSessionList) {
        setSessionList(null);
        return;
      }
      const update = () => setSessionList(actions.sessionListSnapshot());
      const unsubscribe = actions.subscribeSessionList(update);
      update();
      return unsubscribe;
    }, [scope?.source]);
    useEffect(() => {
      if (status !== 'ready' || !traces.some(trace => ['RUNNING', 'PENDING', 'QUEUED'].includes(String(trace?.status || '').toUpperCase()))) return undefined;
      const timer = window.setInterval(() => { if (!document.hidden) void load(localRun ? localSearch : embedded ? '' : undefined); }, 5000);
      return () => window.clearInterval(timer);
    }, [status, traces, localSearch]);

    const filtered = traces.filter(trace => {
      const haystack = [operationalId(trace), trace?.runId, trace?.provenance?.responseId, trace?.sessionId, trace?.agentId, trace?.status, trace?.name, trace?.agentName]
        .join(' ')
        .toLowerCase();
      const state = String(trace?.status || '').toUpperCase();
      const statusMatch = statusFilter === 'all' || (statusFilter === 'active' ? ['RUNNING', 'PENDING', 'QUEUED'].includes(state) : statusFilter === 'failed' ? ['FAILED', 'ERROR', 'INTERRUPTED'].includes(state) : ['SUCCEEDED', 'COMPLETED', 'SUCCESS'].includes(state));
      const traceAgentId = String(trace?.agentId || trace?.AgentId || '');
      return statusMatch && (agentFilter === 'all' || traceAgentId === agentFilter) && (!query.trim() || haystack.includes(query.trim().toLowerCase()));
    });
    if (localRun && traceSort) filtered.sort((a, b) => {
      const from = a[traceSort.key], to = b[traceSort.key];
      if (!Number.isFinite(from)) return Number.isFinite(to) ? 1 : 0;
      if (!Number.isFinite(to)) return -1;
      return (from - to) * (traceSort.ascending ? 1 : -1);
    });
    const currentPage = Math.min(page, Math.max(0, Math.ceil(filtered.length / pageSize) - 1));
    const rows = filtered.slice(currentPage * pageSize, (currentPage + 1) * pageSize);

    const openTrace = async trace => {
      const request = ++detailRequest.current;
      const id = operationalId(trace);
      if (embedded) drawerTrigger.current = document.activeElement;
      setError('');
      setSelected(trace);
      setSelectedSpan(null);
      setSpanTab(null);
      setRaw(null);
      setDetailTab(embedded ? 'summary' : 'spans');
      setDetailLoading(true);
      try {
        const detail = await hostRemote.trace(id);
        if (request !== detailRequest.current) return;
        if (!detail || operationalId(detail) !== id || !inScope(detail)) throw new Error('该 Trace 的详细记录暂不可用。');
        setSelected(detail);
        setSelectedSpan(detail?.spans?.[0] || null);
      } catch (reason) {
        if (request === detailRequest.current) setError(reason?.message || 'Trace 详情读取失败');
      } finally {
        if (request === detailRequest.current) setDetailLoading(false);
      }
    };

    const loadRaw = async () => {
      if (!selected) return;
      const request = detailRequest.current;
      try {
        const evidence = await hostRemote.traceOtlp(operationalId(selected));
        if (!evidence) throw new Error('该 Trace 暂无 OTLP 投影。');
        if (request === detailRequest.current) setRaw(evidence);
      } catch (reason) {
        if (request === detailRequest.current) setError(reason?.message || 'OTLP 读取失败');
      }
    };
    const exportSession = async () => {
      const sessionId = selected?.sessionId || selected?.SessionId;
      if (!sessionId) { setError('当前 Trace 没有 Session ID，无法导出会话日志。'); return; }
      try {
        const payload = await hostRemote.exportSessionLog(sessionId);
        const blob = new Blob([payload?.content ?? (typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2))], { type: payload?.contentType || 'application/json' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a'); link.href = url; link.download = payload?.filename || `${sessionId}-session.json`; link.click(); URL.revokeObjectURL(url);
      } catch (reason) { setError(reason?.message || '会话日志导出失败'); }
    };

    const summary = [
      [embedded ? '运行次数' : '留存记录', overview?.total ?? overview?.totalRuns ?? '—', embedded ? '本机留存记录' : EMBEDDED_RANGES.find(([id]) => id === range)?.[1]],
      ['完成率', overview?.successRate == null ? '—' : `${Math.round(Number(overview.successRate) * 100)}%`, '已完成运行'],
      ['平均耗时', overview?.avgDurationMs == null ? '—' : `${Math.round(Number(overview.avgDurationMs))} ms`, '按记录的起止时间计算'],
      ['Token 用量', overview?.totalTokens ?? overview?.tokens ?? '—', '输入与输出合计'],
    ];

    const requestMetrics = (selected?.events || []).filter(event => event.event_type === 'model.request').map(event => event.payload);
    const requestDetail = h('div', { style: { display: 'grid', gap: '10px', maxHeight: '36vh', overflow: 'auto' } },
      h('p', { style: { color: BRAND.inkMuted, fontSize: '12px', margin: 0 } }, '字符数反映请求体大小，不等于 Token 用量；这里只保存统计，不保存提示词正文。'),
      requestMetrics.length ? requestMetrics.map((item, index) => h('div', { key: item.requestId || index, style: { padding: '12px', border: '.5px solid ' + BRAND.border, borderRadius: '10px' } },
        h('strong', { style: { color: BRAND.ink, fontSize: '12px' } }, `请求 ${index + 1} · ${item.model || '—'}`),
        h('div', { style: { color: BRAND.inkMuted, fontSize: '12px', marginTop: '8px', lineHeight: 1.8 } },
          `总计 ${Number(item.requestChars || 0).toLocaleString()} 字符 · ${Number(item.requestBytes || 0).toLocaleString()} 字节`,
          h('br'), `工具定义 ${Number(item.toolsChars || 0).toLocaleString()} 字符（${item.toolCount ?? '—'} 个工具）`,
          h('br'), `系统提示词 ${Number(item.instructionsChars || 0).toLocaleString()} 字符 · 对话内容 ${Number(item.conversationChars || 0).toLocaleString()} 字符`)))
        : h('p', { style: { color: BRAND.inkMuted, fontSize: '12px' } }, '此记录没有请求体统计。当前仅新运行的 Codex Chat Completions 代理提供该统计；不代表请求大小为零。'));
    const cloudReceipt = selected?.executionLocation === 'cloud';
    const responseId = cloudReceipt ? selected?.provenance?.responseId : undefined;
    const tokenUsage = selected?.tokenUsage || selected?.usage;
    const statusDisplay = value => {
      const status = STATUS_LABELS[String(value || '').toUpperCase()];
      if (localRun && status) return h('span', { className: 'ak-workbench-status', 'data-tone': status[0] === 'err' ? 'danger' : status[0] },
        status[0] === 'run' ? agentIcon(h, 'loading') : h('i', { className: 'ak-agent-status-dot', 'aria-hidden': true }), status[1]);
      return embedded && status ? h('span', { className: 'studio-st ak-observe-status', 'data-tone': status[0] }, status[1]) : operationalStatus(value);
    };
    const runId = trace => trace?.executionLocation === 'cloud' && trace.runId === operationalId(trace) ? undefined : trace?.runId;
    const detailSummary = [
      ['状态', statusDisplay(selected?.status)],
      ['执行位置', locationLabel(selected)],
      ['Agent ID', selected?.agentId || selected?.AgentId], ['Session ID', selected?.sessionId || selected?.SessionId],
      ['Run ID', runId(selected) !== responseId ? runId(selected) : undefined], ['云端响应 ID', responseId],
      ['开始时间', selected?.startedAt && operationalDate(selected.startedAt)],
      ['结束时间', selected?.completedAt && operationalDate(selected.completedAt)],
      ['耗时', Number.isFinite(selected?.durationMs) ? `${selected.durationMs} ms` : undefined],
      ['输入 Tokens', tokenUsage?.inputTokens], ['输出 Tokens', tokenUsage?.outputTokens],
      ['总 Tokens', selected?.totalTokens ?? tokenUsage?.totalTokens],
    ];
    const evidence = (value, empty) => value && Object.keys(value).length
      ? h('pre', { className: 'ak-span-evidence' }, redactDiagnosticText(JSON.stringify(publicFailureContent(value), null, 2), 8192))
      : h('p', { className: 'ak-observe-notice' }, empty);
    const spanDetails = selectedSpan && spanTab ? h('section', { className: 'ak-observe-drawer-section', 'aria-label': 'Span 详情' },
      breadcrumb(h, { parent: 'Span 列表', current: selectedSpan.name || selectedSpan.spanName || 'Span', onBack: () => setSpanTab(null) }),
      h(StudioPageTabs, { value: spanTab, onChange: setSpanTab, items: [{ id: 'basic', label: '基本信息' }, { id: 'events', label: '事件' },
        { id: 'attrs', label: '属性' }], ariaLabel: 'Span 详情视图' }),
      spanTab === 'events' ? evidence(eventsForSpan(selected, selectedSpan), '此 Span 暂无事件') : spanTab === 'attrs' ? evidence(selectedSpan.attributes, '此 Span 暂无属性')
        : h('dl', { className: 'ak-observe-facts' }, [['Span ID', selectedSpan.spanId || selectedSpan.id], ['父 Span', selectedSpan.parentSpanId],
          ['Span 类型', selectedSpan.kind], ['状态', typeof selectedSpan.status === 'object' ? selectedSpan.status?.code : selectedSpan.status],
          ['开始时间', selectedSpan.startedAt && operationalDate(selectedSpan.startedAt)], ['结束时间', (selectedSpan.endedAt || selectedSpan.completedAt) && operationalDate(selectedSpan.endedAt || selectedSpan.completedAt)],
          ['耗时', selectedSpan.durationMs != null ? selectedSpan.durationMs + ' ms' : null]]
          .filter(([, value]) => value != null && value !== '').map(([label, value]) => h('div', { key: label }, h('dt', null, label), h('dd', null, value))))) : null;
    const detailContent = detailTab === 'summary' ? h('dl', { className: 'ak-observe-facts' }, detailSummary
      .filter(([, value]) => value !== undefined && value !== null && value !== '')
      .map(([label, value]) => h('div', { key: label }, h('dt', null, label), h('dd', null, value))))
      : detailTab === 'requests' ? requestDetail : detailTab === 'raw'
      ? h(Fragment, null,
          h('button', { type: 'button', onClick: loadRaw, style: buttonStyle() }, '读取 OTLP'),
          raw
            ? h('pre', { style: { maxHeight: '32vh', overflow: 'auto', whiteSpace: 'pre-wrap', color: BRAND.ink, fontSize: '11px', lineHeight: 1.5 } }, JSON.stringify(raw, null, 2))
            : h('p', { style: { color: BRAND.inkMuted, fontSize: '12px' } }, '点击读取 Studio 生成的 OTLP 投影。'))
      : detailTab === 'events'
        ? evidence(selectedSpan ? eventsForSpan(selected, selectedSpan) : selected?.events || selected?.event, '暂无事件')
        : detailTab === 'attributes'
          ? evidence(selectedSpan?.attributes, '暂无属性')
          : detailTab === 'resource'
            ? h('pre', { style: { maxHeight: '32vh', overflow: 'auto', whiteSpace: 'pre-wrap', color: BRAND.ink, fontSize: '11px', lineHeight: 1.5 } }, JSON.stringify({ executionLocation: selected?.executionLocation || 'local', provenance: selected?.provenance, resource: selected?.resource || selected?.scope || {} }, null, 2))
            : detailTab === 'trajectory'
              ? h('pre', { style: { maxHeight: '32vh', overflow: 'auto', whiteSpace: 'pre-wrap', color: BRAND.ink, fontSize: '11px', lineHeight: 1.5 } }, JSON.stringify(selected?.trajectory || selected?.toolCalls || selected?.spans || [], null, 2))
              : spanDetails || h('div', { style: { display: 'grid', gap: '8px', maxHeight: '32vh', overflow: 'auto' } },
                  (selected?.spans || []).map((span, index) => h(
                    'button',
                    {
                      key: operationalId(span, String(index)),
                      type: 'button',
                      className: embedded ? 'ak-observe-span' : undefined,
                      'aria-pressed': embedded ? selectedSpan === span : undefined,
                      onClick: () => { setSelectedSpan(span); if (embedded) setSpanTab('basic'); },
                      style: { border: '.5px solid ' + BRAND.border, borderRadius: '9px', padding: '9px 10px', display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: '10px', textAlign: 'left', color: BRAND.ink, background: selectedSpan === span ? BRAND.accentSoft : BRAND.surface, cursor: 'pointer' },
                    },
                    h('div', null,
                      h('strong', { style: { color: BRAND.ink, fontSize: '12px' } }, span?.name || span?.spanName || 'Span'),
                      h('div', { style: { color: BRAND.inkMuted, fontSize: '10px', marginTop: '3px' } }, `${span?.spanId || span?.id || '—'} · ${span?.durationMs ?? '—'} ms`)),
                    operationalStatus(span?.status || 'unknown'),
                  )));

    const localSessionId = (selected?.executionLocation || 'local') === 'local' ? selected?.sessionId || selected?.SessionId : null;
    const canOpenLocalSession = id => Boolean(id && actions?.openSession && actions.sessionListSnapshot?.()?.ids.includes(id));
    const openLocalSession = id => {
      if (canOpenLocalSession(id)) actions.openSession(id);
    };
    const drawerTitle = cloudRun && responseId ? '云端运行详情' : 'Trace 详情';
    const traceDetail = selected
      ? h(ResourceDialog, {
        title: embedded ? drawerTitle : `Trace 详情 · ${operationalId(selected)}`,
        detail: embedded ? responseId || operationalId(selected) : `${operationalDate(selected.startedAt || selected.createdAt)} · ${String(selected.status || 'unknown').toLowerCase()}`,
        wide: true, placement: embedded ? 'right' : undefined, onClose: closeTrace,
      },
          h('div', { className: embedded ? 'ak-observe-drawer-layout' : undefined, style: { display: 'grid', gap: '10px' } },
            h('div', { className: embedded ? 'ak-observe-drawer-actions' : undefined, style: { display: 'flex', justifyContent: 'flex-end', gap: '8px' } },
              canOpenLocalSession(localSessionId)
                ? h('button', { type: 'button', className: embedded ? 'ak-observe-button' : undefined, style: embedded ? undefined : buttonStyle(), onClick: () => openLocalSession(localSessionId) }, '打开本地会话') : null,
              h('button', { type: 'button', className: embedded ? 'ak-observe-button' : undefined, onClick: exportSession, disabled: embedded && !(selected.sessionId || selected.SessionId), style: embedded ? undefined : { ...buttonStyle(), background: BRAND.surface } }, '导出本机 Session')),
            embedded && error ? h('p', { className: 'ak-observe-notice', role: 'status' }, error) : null,
            selected.provenance?.failureStage || selected.provenance?.errorCode ? h(FailureDetails, {
              requestId: selected.provenance.requestId, failureStage: selected.provenance.failureStage,
            }) : null,
            detailLoading
              ? h('p', { style: { color: BRAND.inkMuted } }, embedded ? '正在读取 Trace…' : '正在读取 Span…')
              : h(Fragment, null,
                  h(StudioPageTabs, { value: detailTab, onChange: next => { setSpanTab(null); setDetailTab(next); }, items: [...(embedded ? [{ id: 'summary', label: '摘要' }] : []), { id: 'spans', label: `Spans ${selected?.spans?.length || 0}` }, { id: 'attributes', label: '属性' }, { id: 'events', label: '事件' }, { id: 'resource', label: '资源' }, { id: 'trajectory', label: '轨迹' }, { id: 'requests', label: `模型请求${requestMetrics.length ? ' ' + requestMetrics.length : ''}` }, { id: 'raw', label: 'OTLP 投影' }], ariaLabel: 'Trace 详情视图' }),
                  embedded
                    ? h('section', { className: 'ak-observe-drawer-section', 'aria-label': detailTab === 'summary' ? '基本信息' : 'Trace 证据' },
                      detailTab === 'summary' ? h('h3', null, '基本信息') : null,
                      detailTab === 'spans' && !selected.spans?.length ? h('p', null, '当前记录没有 Span。') : detailContent)
                    : detailContent)))
      : null;

    const durationColumn = { id: 'duration', label: '耗时', cell: row => row?.durationMs == null ? '—' : `${row.durationMs} ms` };
    const tokensColumn = { id: 'tokens', label: 'Tokens', cell: row => row?.totalTokens ?? row?.usage?.totalTokens ?? '—' };
    const startColumn = { id: 'startedAt', label: '开始时间', cell: row => operationalDate(row?.startedAt || row?.startTime || row?.createdAt) };
    const columns = [
      { id: 'trace', label: 'Trace', cell: row => h('div', null, h('strong', null, row?.name || operationalId(row)), h('div', { style: { color: BRAND.inkMuted, fontSize: '10px', marginTop: '3px', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' } }, operationalId(row))) },
      { id: 'location', label: '执行位置', cell: locationLabel },
      { id: 'agent', label: 'Agent / Run', cell: row => `${row?.agentId || '—'} · ${row?.runId || '—'}` },
      { id: 'status', label: '状态', cell: row => operationalStatus(row?.status) },
      durationColumn, tokensColumn, startColumn,
    ];
    const code = value => h('code', null, value || '—');
    const asDetail = row => h('button', { type: 'button', className: 'ak-observe-button', onClick: () => openTrace(row) }, '查看详情');
    const tableColumns = embedded ? [
      ...(cloudRun ? [
        { id: 'run', label: 'Run / 响应 ID', cell: row => code(row?.provenance?.responseId || runId(row)) },
        { id: 'session', label: 'Session ID', cell: row => code(row?.sessionId || row?.SessionId) },
      ] : [
        { id: 'trace', label: 'Trace', cell: row => code(operationalId(row)) },
        { id: 'run', label: 'Run', cell: row => code(runId(row)) },
      ]),
      { id: 'status', label: cloudRun ? '运行状态' : '状态', cell: row => statusDisplay(row?.status) },
      ...(cloudRun ? [startColumn, durationColumn] : [durationColumn, tokensColumn, startColumn]),
      { id: 'action', label: '操作', cell: asDetail },
    ] : columns;

    let emptyTrace = '这台设备还没有观测记录。';
    if (current?.listUnavailable) emptyTrace = '观测列表暂不可用，请重新读取。';
    else if (query.trim() || statusFilter !== 'all' || (!scope && agentFilter !== 'all')) emptyTrace = '未找到符合筛选条件的观测记录。';
    else if (scope?.source === 'cloud') emptyTrace = '这台设备还没有该云端 Agent 的执行凭据。';
    else if (scope) emptyTrace = '这台设备还没有该本地 Agent 的观测记录。';
    const clearScope = () => {
      setClearedFocus(focus);
      setAgentFilter('all');
      onClearFocus?.();
    };
    const nativeSessions = scope?.source === 'local' ? recentAgentSessions(sessionList, scope.agentId) : [];
    const nativeEvidence = nativeSessions.length ? h('section', { className: embedded ? 'ak-observe-native' : 'studio-panel studio-panel-padded', 'aria-label': '关联的本地会话' },
      h('h3', { style: { margin: '0 0 10px', fontSize: '14px' } }, '关联的本地会话'),
      h(OperationalTable, { rows: nativeSessions, columns: [
        { id: 'session', label: '会话', cell: row => row.displayTitle || row.id },
        { id: 'updated', label: '最近活动', cell: row => operationalDate(row.updatedAt) },
        { id: 'open', label: '操作', cell: row => h('button', { type: 'button', className: embedded ? 'ak-observe-button' : undefined, style: embedded ? undefined : buttonStyle(), onClick: () => openLocalSession(row.id) }, '打开会话') },
      ] })) : null;
    if (embedded && !scope) return h(EmptyState, { icon: '!', title: 'Agent 观测范围不可用' });
    if (localRun) {
      const number = value => Number.isFinite(value) ? value.toLocaleString() : '—';
      const count = value => {
        if (!Number.isFinite(value)) return '—';
        const scale = value > 1e9 ? 1e6 : value > 1e6 ? 1e3 : 1;
        if (scale === 1) return number(value);
        const full = number(value);
        return h('abbr', { className: 'ak-observe-count', tabIndex: 0, title: full, 'aria-label': full },
          (value / scale).toLocaleString(undefined, { maximumFractionDigits: 1 }) + (scale === 1e6 ? 'm' : 'k'));
      };
      const seconds = value => Number.isFinite(value) ? number(Math.round(value / 10) / 100) : '—';
      const metrics = [
        ['运行次数', count(overview?.totalRuns ?? overview?.total), '本机留存记录'],
        ['完成率', Number.isFinite(overview?.successRate) ? `${(overview.successRate * 100).toFixed(1)}%` : '—', `失败 ${number(overview?.failedRuns)}`],
        ['平均耗时（s）', seconds(overview?.avgDurationMs), `P95 ${seconds(overview?.p95DurationMs)} s`],
        ['Token 用量', count(overview?.totalTokens), `输入 ${number(overview?.inputTokens)} · 输出 ${number(overview?.outputTokens)}`],
      ];
      const sort = (key, label) => Sort({ label, ascending: traceSort?.key === key ? traceSort.ascending : undefined,
        onClick: () => { setTraceSort({ key, ascending: traceSort?.key === key ? !traceSort.ascending : false }); setPage(0); } });
      const headings = [
        ['Trace ID'], ['状态', Filter({ label: '运行状态', value: statusFilter, options: STATUSES,
          onChange: event => { setStatusFilter(event.target.value); setPage(0); } })],
        ['耗时（s）', sort('durationMs', '按耗时排序'), 'durationMs'],
        ['Tokens', sort('totalTokens', '按 Token 用量排序'), 'totalTokens'],
      ];
      return h('section', { className: 'studio-operational-surface ak-observe ak-observe-workbench', 'data-observe-source': 'local', 'aria-label': '本地观测' },
        h('div', { className: 'ak-observe-metrics', 'aria-label': '运行指标' }, metrics.map(([label, value, detail]) =>
          h('article', { key: label }, h('div', null, label), h('strong', null, value), h('small', null, detail)))),
        h('section', { className: 'ak-observe-table', 'aria-label': '本地 Trace' },
          h('div', { className: 'ak-observe-workbench-toolbar' },
            h('div', { className: 'ak-observe-ranges', role: 'group', 'aria-label': '时间范围' },
              EMBEDDED_RANGES.map(([id, label]) => h('button', { key: id, type: 'button', 'aria-pressed': id === range,
                onClick: () => { setRange(id); setPage(0); } }, label))),
            Search({ label: '搜索 Trace 或 Run', placeholder: '请输入 Trace ID', value: query, busy: status === 'loading',
              onChange: event => { setQuery(event.target.value); setPage(0); }, refreshLabel: '刷新观测', onRefresh: () => void load(localSearch) })),
          status === 'loading' ? h('p', { className: 'ak-observe-notice', role: 'status' }, '正在读取观测数据…') : null,
          status === 'error' ? h(EmptyState, { title: '观测暂不可用', detail: issue }) : null,
          status === 'ready' ? h(Fragment, null,
            h('div', { className: 'studio-table-scroll ak-workbench-table-scroll', tabIndex: 0, role: 'region', 'aria-label': 'Trace 表格滚动区域' },
              h('table', { className: 'studio-tbl', 'aria-label': 'Trace 记录' },
                h('thead', null, h('tr', null, headings.map(([label, control, key]) => h('th', { key: label, scope: 'col',
                  'aria-sort': key && traceSort?.key === key ? (traceSort.ascending ? 'ascending' : 'descending') : undefined },
                h('div', { className: 'ak-agent-column-heading' }, label, control))))),
                h('tbody', null, rows.length ? rows.map(row =>
                  h('tr', { key: operationalId(row) },
                    h('td', null, h('button', { type: 'button', className: 'af-btn ak-agent-text-action', onClick: () => openTrace(row) }, operationalId(row))),
                    h('td', null, statusDisplay(row.status)), h('td', null, seconds(row.durationMs)), h('td', null, count(row.totalTokens))))
                  : h('tr', null, h('td', { colSpan: headings.length, className: 'ak-agent-table-empty' }, emptyTrace))))),
            rows.length ? Pager({ page: currentPage + 1, pageSize, total: filtered.length, onChange: value => setPage(value - 1),
              onSizeChange: size => { setLocalPageSize(size); setPage(0); } }) : null,
            (error && !selected) || issue ? h('p', { className: 'ak-observe-notice', role: 'status' }, error && !selected ? error : issue) : null) : null),
        nativeEvidence, traceDetail);
    }
    if (embedded) {
      const abnormalOnly = statusFilter === 'failed';
      const updateStatus = value => { setStatusFilter(value); setPage(0); };
      return h('section', { className: 'studio-operational-surface ak-observe', 'data-observe-source': scope.source, 'aria-label': cloudRun ? '云端运行' : '本地观测' },
        h('div', { className: 'ak-observe-toolbar' },
          cloudRun ? h('button', { type: 'button', role: 'switch', className: 'ak-observe-switch', 'aria-checked': abnormalOnly, onClick: () => updateStatus(abnormalOnly ? 'all' : 'failed') },
            h('span', { 'aria-hidden': 'true' }), '仅看异常') : null,
          h('input', { type: 'search', value: query, onChange: event => { setQuery(event.target.value); setPage(0); }, placeholder: cloudRun ? '搜索 Run ID / Session ID' : '搜索 Trace / Run', 'aria-label': cloudRun ? '搜索 Run 或 Session' : '搜索 Trace 或 Run' }),
          h('select', { value: range, onChange: event => { setRange(event.target.value); setPage(0); }, 'aria-label': '时间范围' },
            EMBEDDED_RANGES.map(([id, label]) => h('option', { key: id, value: id }, label))),
          cloudRun ? null : h('select', { value: statusFilter, onChange: event => updateStatus(event.target.value), 'aria-label': '运行状态' },
            STATUSES.map(([id, label]) => h('option', { key: id, value: id }, label))),
          cloudRun ? h('span', { className: 'ak-observe-source' }, '本机留存凭据') : null,
          h('button', { type: 'button', className: 'ak-observe-button ak-observe-refresh', disabled: status === 'loading', onClick: () => void load('') }, '刷新')),
        status === 'loading' ? h('p', { className: 'ak-observe-notice', role: 'status' }, cloudRun ? '正在读取本机留存的云端执行凭据…' : '正在读取观测数据…') : null,
        status === 'error' ? h(EmptyState, { icon: '!', title: '观测暂不可用', detail: issue }) : null,
        status === 'ready' ? h(Fragment, null,
          cloudRun ? null : h('div', { className: 'ak-observe-metrics' }, summary.map(([label, value, detail]) => h('article', { key: label },
            h('div', null, label), h('strong', null, value), h('small', null, detail)))),
          h('section', { className: 'ak-observe-table', 'aria-label': cloudRun ? '云端运行凭据' : '本地 Trace' },
            h(OperationalTable, { columns: tableColumns, rows, empty: emptyTrace })),
          filtered.length > pageSize ? h(OperationalPager, { page, pageSize, total: filtered.length, onChange: setPage }) : null,
          (error && !selected) || issue ? h('p', { className: 'ak-observe-notice', role: 'status' }, error && !selected ? error : issue) : null) : null,
        nativeEvidence,
        traceDetail);
    }
    return h('div', { className: 'studio-operational-surface' },
      h(OperationalPageHeading, { title: '观测', detail: scope ? undefined : '按时间、Agent、Run 和 Session 查看本机留存的 Trace。', action: scope
        ? h('button', { type: 'button', style: buttonStyle(), onClick: clearScope }, '查看全部 Agent')
        : h(Pill, { tone: status === 'ready' ? 'accent' : 'signal' }, status === 'ready' ? 'Trace Store 已连接' : '读取中') }),
      scope ? h('p', { className: 'af-note' }, `${scope.source === 'cloud' ? '云端执行 · 本机留存凭据' : '本地观测'} · ${scope.agentId}`) : null,
      nativeEvidence,
      status === 'loading' ? h(EmptyState, { icon: '·', title: '正在读取观测数据', detail: '读取聚合指标和 Trace 列表。' }) : null,
      status === 'error' ? h(EmptyState, { icon: '!', title: '观测暂不可用', detail: issue, action: h('button', { type: 'button', onClick: () => void load(), style: buttonStyle() }, '重新读取') }) : null,
      status === 'ready' ? h(Fragment, null,
        h('div', { className: 'studio-stats studio-panel', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '10px', marginBottom: '14px' } }, summary.map(item => h(Metric, { key: item[0], label: item[0], value: String(item[1]), detail: item[2] }))),
        overview?.buckets ? h(OperationalBars, { buckets: overview.buckets }) : null,
        !scope && overview?.cloud ? h('div', { style: { color: BRAND.inkMuted, fontSize: '12px', marginBottom: '12px' } }, `云端账号汇总 · 会话 ${overview.cloud.sessionCount ?? '—'} · Tokens ${overview.cloud.tokenCount ?? '—'} · 错误 ${overview.cloud.errorCount ?? '—'}`) : null,
        h(OperationalToolbar, { onRefresh: () => void load(), busy: status === 'loading' },
          h('input', { value: query, onChange: event => { setQuery(event.target.value); setPage(0); }, placeholder: '搜索 Trace、Run、Session 或 Agent', style: { ...inputStyle(), maxWidth: '300px' } }),
          h('select', { value: range, onChange: event => { setRange(event.target.value); setPage(0); }, style: { ...inputStyle(), width: '110px' } }, h('option', { value: '24h' }, '24 小时'), h('option', { value: '7d' }, '7 天')),
          scope ? null : h('select', { value: agentFilter, onChange: event => { setAgentFilter(event.target.value); setPage(0); }, 'aria-label': '按 Agent 筛选', style: { ...inputStyle(), width: '170px' } }, h('option', { value: 'all' }, '全部 Agent'), agents.map(item => h('option', { key: operationalId(item), value: operationalId(item) }, operationalLabel(item, operationalId(item))))),
          h('select', { value: statusFilter, onChange: event => { setStatusFilter(event.target.value); setPage(0); }, 'aria-label': '观测状态筛选', style: { ...inputStyle(), width: '110px' } }, h('option', { value: 'all' }, '全部状态'), h('option', { value: 'active' }, '进行中'), h('option', { value: 'success' }, '已完成'), h('option', { value: 'failed' }, '失败')),
          h(Pill, { tone: 'neutral' }, `${filtered.length} 条 Trace`)),
        h(OperationalTable, { columns, rows, empty: emptyTrace, onRowClick: openTrace }),
        h(OperationalPager, { page, pageSize, total: filtered.length, onChange: setPage }),
        error || issue ? h('div', { role: 'status', style: { marginTop: '10px', color: BRAND.signal, fontSize: '12px' } }, error || issue) : null,
        traceDetail)
      : null);
  }
  return ObservabilityPage;
}
import { agentIcon, createAgentTableControls } from '../components/agent-table.mjs';
