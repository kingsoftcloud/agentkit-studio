import { breadcrumb } from '../components/breadcrumb.mjs';
import { createObservationSessions } from './observation-sessions.mjs';
import { cloudVersionPages } from '../state/cloud-version-pages.mjs';
import { agentStatus, createAgentTableControls, agentIcon } from '../components/agent-table.mjs';
import { createFormKit } from '../components/form-kit.mjs';
import { cloudObservationError, cloudRunStatus } from '../state/cloud-trace.mjs';
import { operationalDate } from '../state/operational-data.mjs';

const ranges = { LAST_HOUR: '近 1 小时', TODAY: '今天', YESTERDAY: '昨天', LAST_7_DAYS: '近 7 天', LAST_30_DAYS: '近 30 天' };
const anomalies = { QUALITY_ANOMALY: '质量异常', SYSTEM_FAILURE: '系统失败' };
const seconds = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 });

export function createCloudTraceList({ ui, hostRemote }) {
  const { React: { createElement: h, useEffect, useRef, useState } } = ui;
  const { Table, Refresh, Pager, Filter, Sort } = createAgentTableControls(ui);
  const { Button } = createFormKit(ui);
  const SessionPicker = createObservationSessions({ ui, hostRemote });
  function CopyTrace({ id }) {
    const [hint, setHint] = useState('复制 Trace ID');
    return h('button', { type: 'button', className: 'ak-cloud-copy', title: hint, 'aria-label': hint,
      onBlur: () => setHint('复制 Trace ID'), onClick: async () => {
        try { await navigator.clipboard.writeText(id); setHint('已复制'); }
        catch { setHint('复制失败'); }
      } }, hint === '复制 Trace ID' ? agentIcon(h, 'copy') : hint === '已复制' ? '✓' : '!');
  }

  const hasDuration = trace => Number.isFinite(trace.DurationMs) && trace.DurationMs >= 0;
  function endTime(trace) {
    const end = hasDuration(trace) ? Date.parse(trace.StartedAt) + trace.DurationMs : NaN;
    return h('span', { title: '按开始时间和耗时计算' }, Number.isFinite(end) ? operationalDate(new Date(end)) : '—');
  }

  function tokens({ TokenUsage: usage }) {
    if (!usage) return '—';
    const fmt = n => n.toLocaleString('zh-CN');
    const breakdown = ['输入 ' + fmt(usage.Input), '缓存读取 ' + fmt(usage.CacheRead), '输出 ' + fmt(usage.Output)].join(' · ');
    return h('span', { title: breakdown, 'aria-label': fmt(usage.Total) + ' Tokens，' + breakdown,
      className: 'ak-cloud-tokens' }, fmt(usage.Total));
  }

  function status(trace) {
    const anomaly = anomalies[trace.AnomalyStatus];
    return h(ui.React.Fragment, null, agentStatus(h, cloudRunStatus(trace.RunStatus)),
      anomaly && h('small', { 'data-anomaly': trace.AnomalyStatus }, anomaly));
  }

  return function CloudTraceList({ agentId, agentName, onOpenTrace, visible = true, session, period, onRefresh }) {
    const [query, setQuery] = useState({ page: 1, pageSize: 20, range: 'LAST_7_DAYS', session: session?.SessionId || '', traceId: '', abnormal: false, status: 'all', sort: 'StartedAt', order: 'DESC', window: null });
    const [picking, setPicking] = useState(false);
    const [input, setInput] = useState('');
    const [result, setResult] = useState(null);
    const opener = useRef(null);
    const current = result?.agentId === agentId && result.query === query ? result : null;
    const data = current?.data;

    useEffect(() => {
      if (visible && opener.current) {
        opener.current.focus();
        opener.current = null;
      }
    }, [visible]);

    useEffect(() => {
      const controller = new AbortController();
      const request = { AgentId: agentId, Page: query.page, PageSize: query.pageSize, OnlyAbnormal: query.abnormal,
        IncludeUsage: true, SortBy: query.sort, SortOrder: query.order,
        ...(query.status === 'all' ? {} : { RunStatus: query.status }),
        ...(query.window ?? period ?? { TimeRange: query.range }) };
      if (query.traceId) request.TraceId = query.traceId;
      if (query.session) request.SessionId = query.session;
      async function load() {
        try {
          const page = await hostRemote.cloudAgentTraces(request, controller.signal);
          if (controller.signal.aborted) return;
          if (page?.AgentId !== agentId || page.Page !== query.page || page.PageSize !== query.pageSize || !Array.isArray(page.Traces)
              || !Number.isInteger(page.Total) || page.Total < 0 || !(Date.parse(page.StartTime) < Date.parse(page.EndTime))
              || page.Traces.some(trace => !trace?.TraceId || (query.traceId && trace.TraceId !== query.traceId)
                || (query.session && trace.SessionId !== query.session))) {
            throw new Error('返回的链路列表与当前查询不匹配。');
          }
          const last = Math.max(1, Math.ceil(page.Total / page.PageSize));
          if (page.Page > last) {
            setQuery({ ...query, page: last, window: { StartTime: page.StartTime, EndTime: page.EndTime } });
          } else {
            setResult({ agentId, query, data: page });
          }
        } catch (error) {
          if (!controller.signal.aborted) setResult({ agentId, query, error: error?.code === 'SESSION_SCOPE_REQUIRED'
            ? '当前账号需要按会话查询，请先选择会话。' : cloudObservationError(error, '无法读取云端链路。') });
        }
      }
      void load();
      return () => controller.abort();
    }, [agentId, query, period]);

    // Resolve only missing labels, once per trace page. Version access is
    // optional and independent of permission to view a trace.
    useEffect(() => {
      if (!data || !hostRemote.listCloudAgentVersions) return;
      const missing = new Set(data.Traces.filter(t => !t.Version && t.VersionId).map(t => t.VersionId));
      if (!missing.size) return;
      const controller = new AbortController();
      async function loadNames() {
        const labels = new Map();
        for await (const versions of cloudVersionPages(hostRemote, agentId, controller.signal)) {
          for (const row of versions) {
            if (missing.delete(row.VersionId) && typeof row.VersionName === 'string') labels.set(row.VersionId, row.VersionName);
          }
          if (!missing.size) break;
        }
        if (!controller.signal.aborted && labels.size) {
          setResult(previous => previous?.data === data ? { ...previous, labels } : previous);
        }
      }
      void loadNames().catch(() => { /* Keep the exact VersionId when the catalog is unavailable. */ });
      return () => controller.abort();
    }, [agentId, data]);

    function restart(change = {}) {
      setQuery({ ...query, ...change, page: 1, window: null });
    }
    function paginate(page, pageSize = query.pageSize) {
      if (data && (page !== query.page || pageSize !== query.pageSize)) {
        setQuery({ ...query, page, pageSize, window: { StartTime: data.StartTime, EndTime: data.EndTime } });
      }
    }
    function openTrace(trace, button) {
      opener.current = button;
      const version = trace.Version || current.labels?.get(trace.VersionId);
      onOpenTrace({ agentId, agentName, trace: version ? { ...trace, Version: version } : trace });
    }

    function sortable(key, label) {
      const ascending = query.sort === key ? query.order === 'ASC' : undefined;
      return { ascending, control: Sort({ label: '按' + label + '排序', ascending,
        onClick: () => restart({ sort: key, order: ascending ? 'DESC' : 'ASC' }) }) };
    }
    const statuses = ['SUCCEEDED', 'FAILED', 'RUNNING', 'QUEUED', 'TIMEOUT', 'CANCELLED', 'UNKNOWN'];
    const columns = [
      ['Trace ID', trace => h('div', { className: 'ak-cloud-id' },
        h('button', { type: 'button', className: 'ak-cloud-trace-link', title: trace.TraceId, 'aria-label': trace.TraceId,
          onClick: event => openTrace(trace, event.currentTarget) }, trace.TraceId), h(CopyTrace, { id: trace.TraceId }))],
      [query.status === 'all' ? '状态' : cloudRunStatus(query.status)[0], status, {
        control: Filter({ label: '筛选运行状态', value: query.status,
          options: [['all', '全部状态'], ...statuses.map(id => [id, cloudRunStatus(id)[0]])],
          onChange: event => restart({ status: event.target.value }) }) }],
      ['耗时（s）', trace => hasDuration(trace) ? seconds.format(trace.DurationMs / 1000) : '—', sortable('DurationMs', '耗时（s）')],
      ['Tokens', tokens],
      ['开始时间', trace => operationalDate(trace.StartedAt), sortable('StartedAt', '开始时间')],
      ['结束时间', endTime, sortable('EndedAt', '结束时间')],
    ];
    return h('div', { className: 'ak-observe ak-observe-workbench ak-cloud-traces' },
      picking ? h(SessionPicker, { key: agentId, agentId, onBack: () => setPicking(false),
        onSelect: session => { setPicking(false); restart({ session }); } })
        : h('section', { className: 'ak-observe-table', 'aria-label': '云端链路' },
        h('div', { className: 'ak-observe-workbench-toolbar' },
          !session && h('select', { className: 'af-select', 'aria-label': '时间范围', title: '今天和昨天按北京时间计算', value: query.range,
            onChange: event => restart({ range: event.target.value }) },
          Object.entries(ranges).map(([value, label]) => h('option', { key: value, value }, label))),
          h('label', { className: 'ak-cloud-trace-abnormal' },
            h('input', { type: 'checkbox', checked: query.abnormal, onChange: event => restart({ abnormal: event.target.checked }) }), '仅看异常'),
          h('form', { className: 'ak-cloud-trace-search', onSubmit: event => {
            event.preventDefault();
            restart({ traceId: input.trim() });
          } }, h('input', { type: 'search', className: 'af-input', 'aria-label': 'Trace ID', placeholder: '输入完整 Trace ID', value: input,
            onChange: event => {
              setInput(event.target.value);
              if (!event.target.value && query.traceId) restart({ traceId: '' });
            } }),
          h('button', { type: 'submit', 'aria-label': '搜索 Trace ID', title: '搜索 Trace ID' }, agentIcon(h, 'search'))),
          !session && hostRemote.cloudAgentSessions && Button({ variant: 'outline', size: 'sm', onClick: () => setPicking(true) }, '选择会话'),
          Refresh({ label: '刷新云端链路', onClick: () => { restart(); onRefresh?.(); } })),
        !session && query.session && h('div', { className: 'ak-cloud-scope' },
          h('span', { title: query.session }, '会话 ' + query.session),
          Button({ size: 'sm', variant: 'ghost', onClick: () => restart({ session: '' }) }, '清除会话筛选')),
        current?.error ? h('div', { role: 'alert', className: 'ak-cloud-trace-message' }, current.error,
          Button({ size: 'sm', variant: 'outline', onClick: () => setQuery({ ...query }) }, '重试'))
          : Table({ label: '云端链路列表', columns, rows: data?.Traces || [], rowKey: trace => trace.TraceId, busy: !data,
            empty: h('div', { className: 'ak-cloud-trace-message', role: 'status' },
              !data ? '正在读取云端链路…' : query.traceId ? '当前筛选范围内未找到匹配的 Trace ID。' : '当前条件下没有云端链路。') }),
        data ? h(Pager, { page: data.Page, pageSize: data.PageSize, total: data.Total, label: '云端链路',
          onChange: page => paginate(page), onSizeChange: size => paginate(1, size) }) : null));
  };
}

export function createObservedSessionPage({ ui, hostRemote }) {
  const { React: { createElement: h, useMemo, useState } } = ui;
  const { Button } = createFormKit(ui);
  const List = createCloudTraceList({ ui, hostRemote });
  const interval = 30 * 86400000;
  return function ObservedSessionPage({ agentId, agentName, session, onBack, onOpenTrace, visible }) {
    const [now, setNow] = useState(Date.now);
    const [offset, setOffset] = useState(() => Math.max(0, Math.floor((now - Date.parse(session.UpdatedAt)) / interval)));
    const period = useMemo(() => {
      const end = now - offset * interval;
      return { StartTime: new Date(end - interval).toISOString(), EndTime: new Date(end).toISOString() };
    }, [now, offset]);
    const older = Date.parse(period.StartTime) > Date.parse(session.CreatedAt);
    return h('section', { className: 'ak-workbench ak-observed-session', 'aria-label': '云端会话详情' },
      breadcrumb(h, { parent: '云端会话', current: '会话详情', onBack, autoFocus: true }),
      h('section', { className: 'ak-workbench-card', 'aria-label': '会话基本信息' },
        h('h2', null, '会话基本信息'),
        h('dl', { className: 'ak-session-facts' }, [
          ['会话 ID', session.SessionId], ['所属 Agent', agentName || agentId],
          ['创建时间', operationalDate(session.CreatedAt)], ['最近活动', operationalDate(session.UpdatedAt)],
        ].map(([label, value]) => h('div', { key: label }, h('dt', null, label), h('dd', null, value))))),
      h('div', { className: 'ak-workbench-row' },
        h('h2', null, '关联链路'),
        h('span', { className: 'ak-cloud-session-hint' }, operationalDate(period.StartTime), ' — ', operationalDate(period.EndTime)),
        older && Button({ variant: 'ghost', size: 'sm', onClick: () => setOffset(offset + 1) }, '前 30 天'),
        offset > 0 && Button({ variant: 'ghost', size: 'sm', onClick: () => setOffset(offset - 1) }, '后 30 天')),
      h(List, { key: offset, agentId, agentName, session, period, onOpenTrace, visible, onRefresh: () => setNow(Date.now()) }));
  };
}
