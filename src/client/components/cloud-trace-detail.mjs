import { createAgentTableControls } from './agent-table.mjs';
import { createFormKit } from './form-kit.mjs';
import { spanForest } from './local-trace-spans.mjs';
import { cloudObservationError, cloudRunStatus } from '../state/cloud-trace.mjs';
import { operationalDate } from '../state/operational-data.mjs';

const servicePageSize = 100;
const levelNames = { DEFAULT: '常规', DEBUG: '调试', INFO: '信息', WARNING: '警告', WARN: '警告', ERROR: '错误', FATAL: '致命' };
const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 });
const shortDuration = ms => Number.isFinite(ms) && ms >= 0 ? (ms < 1000 ? number.format(ms) + ' ms' : number.format(ms / 1000) + ' s') : '—';
const displayLevel = level => (Object.hasOwn(levelNames, level) ? levelNames[level] : level) || '—';
const emptyResult = () => ({ root: null, entries: new Map(), total: 0, next: 1, error: null });
const emptyValue = value => value == null ? '—' : String(value);

function spanDuration(row) {
  const start = Date.parse(row.StartedAt), end = Date.parse(row.EndedAt);
  return Number.isFinite(end - start) && end >= start ? end - start : null;
}

function forestEntries(entries, collapsed) {
  const nodes = Array.from(entries.values(), entry => ({ ...entry, id: entry.span.ObservationId, parentId: entry.span.ParentObservationId, children: [] }));
  nodes.sort((a, b) => Date.parse(a.span.StartedAt) - Date.parse(b.span.StartedAt) || a.id.localeCompare(b.id));
  const stack = spanForest(nodes).reverse().map(node => ({ node, depth: 0 }));
  const visible = [];
  while (stack.length) {
    const item = stack.pop();
    visible.push(item);
    if (collapsed.has(item.node.id)) continue;
    const children = item.node.children;
    for (let i = children.length - 1; i >= 0; i--) stack.push({ node: children[i], depth: item.depth + 1 });
  }
  return visible;
}

export function createCloudTraceDetail(ui, hostRemote) {
  const { React: { createElement: h, Fragment, useMemo, useEffect, useState, useRef } } = ui;
  const { Refresh, Pager } = createAgentTableControls(ui);
  const { Button } = createFormKit(ui);

  async function readPage(scope, page, includeContent, signal) {
    const data = await hostRemote.cloudAgentTrace({ AgentId: scope.agentId, TraceId: scope.traceId,
      IncludeContent: includeContent, Page: page, PageSize: servicePageSize }, signal);
    if (data?.AgentId !== scope.agentId || data?.Trace?.TraceId !== scope.traceId
        || (scope.sessionId && data.Trace.SessionId !== scope.sessionId)) {
      throw Object.assign(new Error('返回的链路与当前 Agent、会话或 Trace 不匹配。'), { code: 'TRACE_SCOPE_MISMATCH' });
    }
    if (data.ContentIncluded !== includeContent || data.Page !== page || data.PageSize !== servicePageSize
        || !Number.isInteger(data.Total) || data.Total < 0 || !Array.isArray(data.Observations)
        || data.Observations.some(node => typeof node?.ObservationId !== 'string' || !node.ObservationId)
        || (data.NextPage !== null && data.NextPage !== page + 1)) {
      throw new Error('云端链路分页响应无效。');
    }
    return data;
  }

  function Content({ scope, spanId, servicePage }) {
    const [attempt, setAttempt] = useState(0), [result, setResult] = useState(null);
    useEffect(() => {
      if (!attempt) return;
      const controller = new AbortController();
      async function read() {
        try {
          const data = await readPage(scope, servicePage, true, controller.signal);
          const record = spanId ? data.Observations.find(node => node.ObservationId === spanId) : data.Trace;
          if (!record) throw new Error('节点所在页已变化，请刷新链路。');
          if (!controller.signal.aborted) setResult({ record });
        } catch (error) {
          if (!controller.signal.aborted) setResult({ error: cloudObservationError(error, '正文读取失败。') });
        }
      }
      void read();
      return () => controller.abort();
    }, [attempt, scope, spanId, servicePage]);
    const load = () => { setResult(null); setAttempt(i => i + 1); };
    if (!attempt) return h('button', { className: 'ak-cloud-span-link', type: 'button', onClick: load }, '查看脱敏正文');
    if (!result) return h('p', { role: 'status' }, '正在读取正文…');
    if (result.error) return h('p', { role: 'alert' }, result.error, ' ', h('button', { type: 'button', onClick: load }, '重试'));
    const fields = [['输入', result.record.Input], ['输出', result.record.Output]];
    if (result.record.StatusMessage) fields.push(['诊断信息', result.record.StatusMessage]);
    return h('div', { className: 'ak-cloud-span-content' }, fields.map(([label, value]) => h('section', { key: label, 'aria-label': label },
      h('h5', null, label), h('pre', null, value == null ? '无可展示内容' : typeof value === 'string' ? value || '（空字符串）' : JSON.stringify(value, null, 2)))));
  }

  function Facts({ fields }) {
    return h('dl', null, fields.map(([label, value]) => h('div', { key: label },
      h('dt', null, label), h('dd', null, emptyValue(value)))));
  }

  function SpanDialog({ entry, scope, result, onClose }) {
    const ref = useRef(null);
    const body = useRef(null);
    const [tab, setTab] = useState('基本信息');
    function selectTab(name) {
      if (name === tab) return;
      body.current.scrollTop = 0;
      setTab(name);
    }
    useEffect(() => {
      const dialog = ref.current;
      dialog.showModal();
      return () => dialog.close();
    }, []);
    const node = entry.span;
    const tabs = ['基本信息', '事件', '属性'];
    const events = useMemo(() => Array.from(result.entries.values(), row => row.span)
      .filter(child => child.ParentObservationId === node.ObservationId && child.ObservationId !== node.ObservationId && child.Type === 'EVENT')
      .sort((a, b) => Date.parse(a.StartedAt) - Date.parse(b.StartedAt)), [node, result.entries]);
    const facts = [
      ['Span 类型', node.Type], ['级别', displayLevel(node.Level)],
      ['开始时间', operationalDate(node.StartedAt)], ['结束时间', operationalDate(node.EndedAt)],
      ['耗时', shortDuration(spanDuration(node))],
    ];
    if (node.Model) facts.push(['模型', node.Model]);
    const attributes = [['Span ID', node.ObservationId], ['Trace ID', scope.traceId]];
    if (node.ParentObservationId) attributes.push(['父节点 ID', node.ParentObservationId]);
    if (node.TurnNumber != null) attributes.push(['轮次', node.TurnNumber]);
    if (node.StepNumber != null) attributes.push(['步骤', node.StepNumber]);
    const usage = node.TokenUsage;
    if (usage) attributes.push(['输入 Tokens', number.format(usage.Input)], ['缓存读取 Tokens', number.format(usage.CacheRead)],
      ['输出 Tokens', number.format(usage.Output)], ['总 Tokens', number.format(usage.Total)]);
    const title = node.Name || node.Type || node.ObservationId;
    return h('dialog', { ref, className: 'ak-span-dialog', 'aria-label': 'Span 详情 · ' + title,
      onCancel: event => { event.preventDefault(); onClose(); },
      onClick: event => { if (event.target === event.currentTarget) onClose(); } },
      h('div', { className: 'ak-span-shell' },
        h('header', null, h('h3', null, title),
          h('button', { type: 'button', className: 'ak-span-close', 'aria-label': '关闭节点详情', onClick: onClose }, '×')),
        h('div', { className: 'ak-span-tabs', role: 'tablist', 'aria-label': '节点详情' },
          tabs.map((name, index) => h('button', { type: 'button', key: name, role: 'tab',
            'aria-selected': tab === name, tabIndex: tab === name ? 0 : -1, onClick: () => selectTab(name),
            onKeyDown: event => {
              const next = { ArrowLeft: (index + 2) % 3, ArrowRight: (index + 1) % 3, Home: 0, End: 2 }[event.key];
              if (!Number.isInteger(next)) return;
              event.preventDefault();
              selectTab(tabs[next]);
              event.currentTarget.parentElement.children[next].focus();
            } }, name))),
        h('div', { ref: body, className: 'ak-span-body', tabIndex: 0 },
          h('section', { hidden: tab !== '基本信息', role: 'tabpanel', 'aria-label': '基本信息' },
            h(Facts, { fields: facts }),
            h(Content, { scope, spanId: node.ObservationId, servicePage: entry.page })),
          tab === '事件' && h('section', { role: 'tabpanel', 'aria-label': '事件' },
            result.next != null && h('p', { role: 'status' }, result.error ? '节点加载不完整，可关闭弹窗后重试。' : '正在读取关联事件…'),
            events.length ? h('ol', null, events.map(event => h('li', { key: event.ObservationId },
              h('time', null, operationalDate(event.StartedAt)), h('strong', null, event.Name || event.ObservationId),
              h('span', { className: 'ak-cloud-span-state', 'data-tone': event.Level }, displayLevel(event.Level)))))
              : result.next == null && h('div', { className: 'ak-span-empty' },
                h('span', { className: 'ak-empty-illustration', 'aria-hidden': true }), '暂无关联事件')),
          tab === '属性' && h('section', { role: 'tabpanel', 'aria-label': '属性' }, h(Facts, { fields: attributes }))),
        h('footer', null, Button({ variant: 'outline', size: 'sm', onClick: onClose }, '关闭'))));
  }

  function Inspector({ root, scope, trace, onClose }) {
    const fields = [
      ['Trace ID', root.TraceId], ['Session ID', root.SessionId], ['Invocation ID', root.InvocationId],
      ...(trace?.VersionId || trace?.Version ? [['版本', trace.Version], ['版本 ID', trace.VersionId]] : []),
      ['开始时间', operationalDate(root.StartedAt)], ['耗时', shortDuration(root.DurationMs)],
    ];
    return h('section', { className: 'ak-cloud-span-inspector', 'aria-label': '链路信息' },
      h('header', null, h('h4', null, root.Name || '链路信息'),
        h('button', { className: 'ak-cloud-span-link', type: 'button', onClick: onClose }, '收起详情')),
      h(Facts, { fields }), h(Content, { scope, servicePage: 1 }));
  }

  function TraceView({ agentId, trace, agentName, sessionId, onBack }) {
    const traceId = trace.TraceId;
    const scope = useMemo(() => ({ agentId, traceId, sessionId }), [agentId, traceId, sessionId]);
    const [request, setRequest] = useState({ start: 1 }), [result, setResult] = useState(emptyResult);
    const [selection, setSelection] = useState(null), [collapsed, setCollapsed] = useState(() => new Set());
    const [pageSize, setPageSize] = useState(20), [page, setPage] = useState(1);
    useEffect(() => {
      const controller = new AbortController();
      async function read() {
        let next = request.start;
        try {
          while (next != null) {
            const current = next;
            const data = await readPage(scope, current, false, controller.signal);
            if (controller.signal.aborted) return;
            setResult(previous => {
              const entries = new Map(previous.entries);
              for (const span of data.Observations) {
                if (!entries.has(span.ObservationId)) entries.set(span.ObservationId, { span, page: current });
              }
              return { root: data.Trace, entries, next: data.NextPage, total: data.Total, error: null };
            });
            next = data.NextPage;
          }
        } catch (error) {
          if (controller.signal.aborted) return;
          const denied = [401, 403, 404].includes(error.status) || error.code === 'TRACE_SCOPE_MISMATCH';
          setResult(previous => ({ ...(denied ? emptyResult() : previous), error: cloudObservationError(error, '链路读取失败。'), next: denied ? 1 : next }));
          if (denied) setSelection(null);
        }
      }
      void read();
      return () => controller.abort();
    }, [scope, request]);

    const refresh = () => { setSelection(null); setResult(emptyResult()); setPage(1); setCollapsed(new Set()); setRequest({ start: 1 }); };
    const retry = () => { setResult(previous => ({ ...previous, error: null })); setRequest({ start: result.next }); };
    const toggle = id => setCollapsed(previous => {
      const updated = new Set(previous);
      if (updated.has(id)) updated.delete(id); else updated.add(id);
      return updated;
    });
    const visible = useMemo(() => forestEntries(result.entries, collapsed), [result.entries, collapsed]);
    const currentPage = Math.min(page, Math.max(1, Math.ceil(visible.length / pageSize)));
    const rows = visible.slice((currentPage - 1) * pageSize, currentPage * pageSize);
    const onPage = new Set(rows.map(({node}) => node.id));
    const rootMs = result.root?.DurationMs;
    const closeInspector = () => setSelection(null);
    const isLoading = result.next != null && !result.error;
    return h('section', { className: 'ak-observe ak-cloud-trace-detail', 'aria-label': '云端链路详情' },
      h('header', { className: 'ak-cloud-trace-head' },
        h('nav', { 'aria-label': '链路导航' }, h('button', { className: 'ak-cloud-span-link', type: 'button', 'aria-label': '返回链路列表', autoFocus: true, onClick: onBack }, '链路列表'),
          agentName && h('span', { className: 'ak-cloud-trace-crumb', title: agentName }, agentName),
          h('h1', { className: 'ak-cloud-trace-crumb', title: traceId, 'aria-current': 'page' }, traceId),
          trace.RunStatus && h('span', { className: 'ak-cloud-span-state', 'data-tone': trace.RunStatus }, cloudRunStatus(trace.RunStatus)[0])),
        h('div', null, result.root && h('button', { className: 'ak-cloud-span-link', type: 'button', 'aria-pressed': selection?.root || false,
          onClick: () => setSelection(selection?.root ? null : { root: true }) }, '链路信息'),
          Refresh({ label: '刷新链路', onClick: refresh }))),
      result.error && h('p', { role: 'alert' }, result.root ? '链路部分加载。' : '', result.error, ' ', h('button', { type: 'button', onClick: retry }, '重试')),
      isLoading && h('p', { role: 'status' }, result.root ? '正在加载节点（已读取 ' + result.entries.size + ' / ' + result.total + '）…' : '正在读取云端链路…'),
      result.root && h(Fragment, null,
        selection?.spanId && result.entries.has(selection.spanId) && h(SpanDialog, {
          key: selection.spanId, entry: result.entries.get(selection.spanId), result, scope, onClose: closeInspector }),
        selection?.root && h(Inspector, { root: result.root, trace, scope, onClose: closeInspector }),
        h('div', { className: 'ak-cloud-span-scroll' }, h('table', { className: 'ak-cloud-span-table', 'aria-label': '云端 Span 调用树' },
          h('thead', null, h('tr', null, ['Span', '级别', '耗时', '开始时间'].map(label => h('th', { key: label, scope: 'col' }, label)))),
          h('tbody', null, rows.length ? rows.map(({ node, depth }) => {
            const span = node.span, name = span.Name || span.Type || node.id, ms = spanDuration(span);
            const selected = node.id === selection?.spanId;
            let relation = null;
            if (node.parentId && depth === 0) relation = result.entries.has(node.parentId) ? '父子关系循环' : result.next != null ? '父节点尚未加载' : '父节点未上报';
            else if (node.parentId && !onPage.has(node.parentId)) relation = '父节点 · ' + (result.entries.get(node.parentId)?.span.Name || node.parentId);
            return h('tr', { key: node.id, 'data-span-id': node.id, 'data-depth': depth, 'data-selected': selected || undefined },
              h('td', null, h('div', { className: 'ak-cloud-span-name', style: { '--depth': Math.min(depth, 8) } },
                node.children.length ? h('button', { type: 'button', className: 'ak-cloud-span-toggle', 'aria-expanded': !collapsed.has(node.id),
                  'aria-label': (collapsed.has(node.id) ? '展开 ' : '收起 ') + name, onClick: () => toggle(node.id) }, h('i', { 'aria-hidden': true }))
                  : h('span', { className: 'ak-cloud-span-leaf', 'aria-hidden': true }),
                h('button', { className: 'ak-cloud-span-link', title: name, type: 'button', 'aria-haspopup': 'dialog',
                  onClick: () => setSelection(selected ? null : { spanId: node.id }) }, name), h('small', { 'data-type': span.Type }, span.Type)),
                relation && h('small', { className: 'ak-cloud-span-relation', title: node.parentId }, relation)),
              h('td', null, h('span', { className: 'ak-cloud-span-state', 'data-tone': span.Level }, displayLevel(span.Level))),
              h('td', null, h('div', { className: 'ak-cloud-span-time' },
                rootMs > 0 && ms != null && h('span', { className: 'ak-cloud-span-bar', 'aria-hidden': true }, h('i', { style: { width: Math.min(100, ms / rootMs * 100) + '%' } })),
                shortDuration(ms))),
              h('td', null, h('time', { dateTime: span.StartedAt }, operationalDate(span.StartedAt))));
          }) : h('tr', null, h('td', { colSpan: 4 }, isLoading || result.error ? '暂无已加载节点。' : '这条链路暂无 Span。'))))),
        visible.length > 0 && Pager({ page: currentPage, pageSize, total: visible.length, label: 'Span', onChange: setPage,
          onSizeChange: size => { setPage(1); setPageSize(size); } })));
  }

  return function CloudTraceDetail(props) {
    const sessionId = props.sessionId || props.trace.SessionId || undefined;
    return h(TraceView, { ...props, sessionId, key: JSON.stringify([props.agentId, props.trace.TraceId, sessionId]) });
  };
}
