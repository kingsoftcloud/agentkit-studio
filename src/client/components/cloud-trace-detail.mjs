import { syncAgentCaption } from './resource-dialog.mjs';
import { createNavigation } from './navigation.mjs';
import { agentStatus, createAgentTableControls } from './agent-table.mjs';
import { createFormKit } from './form-kit.mjs';
import { readEvent } from './local-trace-event-data.mjs';
import { createEventTimeline } from './trace/event-timeline.mjs';
import { elapsed, spanForest, spanTiming, time, timeRange } from './trace/span-model.mjs';
import { createSpanTree } from './trace/span-tree.mjs';
import { createTraceContent } from './trace/trace-content.mjs';
import { cloudObservationError, cloudRunStatus } from '../state/cloud-trace.mjs';
import { operationalDate } from '../state/operational-data.mjs';

const servicePageSize = 100;
const levels = {
  DEFAULT: ['常规', 'neutral'], DEBUG: ['调试', 'neutral'], INFO: ['信息', 'active'],
  WARNING: ['警告', 'warn'], WARN: ['警告', 'warn'], ERROR: ['错误', 'danger'], FATAL: ['致命', 'danger'],
};
const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 });
const spanLevel = level => Object.hasOwn(levels, level) ? levels[level] : [level || '—', 'neutral'];
const emptyResult = () => ({ root: null, entries: new Map(), total: 0, next: 1, error: null });

function cloudSpan(span, page) {
  const id = span.ObservationId;
  return { span, page, id, key: id, parentId: span.ParentObservationId, kind: span.Type,
    name: span.Name || span.Type || id, ...spanTiming(span.StartedAt, span.EndedAt) };
}

function byStart(a, b) {
  return (a.start ?? Infinity) - (b.start ?? Infinity) || a.id.localeCompare(b.id);
}

// Point observations can share a millisecond. Random observation IDs carry no ordering.
const eventOrder = ['run.started', 'model.request', 'model.attempt.ended', 'model.retry', 'model.first_token',
  'model.response', 'model.interrupted', 'tool.started', 'tool.completed', 'tool.failed', 'tool.interrupted',
  'model.step.ended', 'run.completed', 'run.failed', 'run.canceled', 'run.interrupted'];

function splitObservations(entries) {
  const rows = Array.from(entries.values());
  const parents = new Set(rows.map(row => row.parentId));
  const events = rows.filter(row => row.kind === 'EVENT').sort((a, b) =>
    (a.start ?? Infinity) - (b.start ?? Infinity) || eventOrder.indexOf(a.name) - eventOrder.indexOf(b.name));
  // Keep orphan and non-leaf observations reachable even on partial pages.
  const spans = rows.filter(row => row.kind !== 'EVENT' || parents.has(row.id) || !entries.has(row.parentId));
  return { events, roots: spanForest(spans.sort(byStart)), earliest: timeRange(rows).first };
}

export function createCloudTraceDetail(ui, hostRemote) {
  const { React: { createElement: h, Fragment, useMemo, useEffect, useState, useRef } } = ui;
  const { Refresh } = createAgentTableControls(ui);
  const { Button } = createFormKit(ui);
  const { EventTimeline } = createEventTimeline(ui.React);
  const { fields, valueBlock } = createTraceContent(ui.React);
  const SpanTree = createSpanTree(ui.React);
  const { StudioPageTabs } = createNavigation({ ui });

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
    if (!attempt) return Button({ variant: 'link', className: 'ak-cloud-span-link', onClick: load }, '查看脱敏正文');
    if (!result) return h('p', { role: 'status' }, '正在读取正文…');
    if (result.error) return h('p', { role: 'alert' }, result.error, ' ', Button({ variant: 'outline', size: 'sm', onClick: load }, '重试'));
    const contents = [['输入', result.record.Input], ['输出', result.record.Output]];
    if (result.record.StatusMessage) contents.push(['诊断信息', result.record.StatusMessage]);
    return h('div', { className: 'ak-cloud-span-content' }, contents.map(([label, value]) =>
      h(Fragment, { key: label }, valueBlock(label, value, { missing: '无可展示内容' }))));
  }

  function spanAttributes(node, traceId) {
    const attributes = [['Span ID', node.ObservationId], ['Trace ID', traceId]];
    if (node.ParentObservationId) attributes.push(['父节点 ID', node.ParentObservationId]);
    if (node.TurnNumber != null) attributes.push(['轮次', node.TurnNumber]);
    if (node.StepNumber != null) attributes.push(['步骤', node.StepNumber]);
    const usage = node.TokenUsage;
    if (usage) attributes.push(['输入 Tokens', number.format(usage.Input)], ['缓存读取 Tokens', number.format(usage.CacheRead)],
      ['输出 Tokens', number.format(usage.Output)], ['总 Tokens', number.format(usage.Total)]);
    return fields(attributes);
  }

  function describeEvent(event, traceId, parent) {
    const level = spanLevel(event.span.Level);
    const description = readEvent({ name: event.name, time: event.start }, event.id);
    return { ...description, failed: description.failed || level[1] === 'danger',
      meta: h(Fragment, null, parent && h('span', { className: 'ak-event-source' }, parent.name), agentStatus(h, level)),
      details: () => spanAttributes(event.span, traceId) };
  }

  function Events({ entry, scope, result, events, start }) {
    const items = entry ? events.filter(child => child.parentId === entry.id && child.id !== entry.id) : events;
    return h(Fragment, null,
      result.next != null && h('p', { role: 'status' }, result.error ? '节点加载不完整，请重试。' : '正在读取关联事件…'),
      items.length ? h(EventTimeline, { items, start: entry ? entry.start : start,
        describe: event => describeEvent(event, scope.traceId, !entry && result.entries.get(event.parentId)) })
        : result.next == null && h('div', { className: 'ak-span-empty' },
          h('span', { className: 'ak-empty-illustration', 'aria-hidden': true }),
          entry ? '该节点未上报独立事件。' : '该链路未上报独立事件。'));
  }

  function SpanDialog({ entry, scope, result, events, onClose }) {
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
      const restoreCaption = syncAgentCaption(dialog);
      return () => { dialog.close(); restoreCaption?.(); };
    }, []);
    const node = entry.span;
    const tabs = ['基本信息', '事件', '属性'];
    const facts = [
      ['Span 类型', node.Type], ['级别', spanLevel(node.Level)[0]],
      ['开始时间', operationalDate(node.StartedAt)], ['结束时间', operationalDate(node.EndedAt)],
      ['耗时', elapsed(entry.duration)],
    ];
    if (node.Model) facts.push(['模型', node.Model]);
    const title = entry.name;
    return h('dialog', { ref, className: 'ak-span-dialog', 'aria-label': 'Span 详情 · ' + title,
      onCancel: event => { event.preventDefault(); onClose(); },
      onClick: event => { if (event.target === event.currentTarget) onClose(); } },
      h('div', { className: 'ak-span-shell' },
        h('header', null, h('h3', null, title),
          Button({ variant: 'ghost', className: 'ak-span-close', 'aria-label': '关闭节点详情', onClick: onClose }, '×')),
        h(StudioPageTabs, { items: tabs.map(id => ({ id, label: id })), value: tab,
          onChange: selectTab, ariaLabel: '节点详情', keyboard: true }),
        h('div', { ref: body, className: 'ak-span-body', tabIndex: 0 },
          h('section', { hidden: tab !== '基本信息', role: 'tabpanel', 'aria-label': '基本信息' },
            fields(facts),
            h(Content, { scope, spanId: node.ObservationId, servicePage: entry.page })),
          tab === '事件' && h('section', { role: 'tabpanel', 'aria-label': '事件' },
            h(Events, { entry, scope, result, events })),
          tab === '属性' && h('section', { role: 'tabpanel', 'aria-label': '属性' }, spanAttributes(node, scope.traceId))),
        h('footer', null, Button({ variant: 'outline', size: 'sm', onClick: onClose }, '关闭'))));
  }

  function Inspector({ root, scope, trace, onClose, start }) {
    const summary = [
      ['开始时间', operationalDate(start)], ['耗时', elapsed(root.DurationMs)],
      ...(trace?.Version ? [['版本', trace.Version]] : []),
    ];
    const identifiers = [
      ['Trace ID', root.TraceId], ['Session ID', root.SessionId], ['Invocation ID', root.InvocationId],
      ...(trace?.VersionId ? [['版本 ID', trace.VersionId]] : []),
    ];
    const title = root.Name === 'run ' + root.InvocationId ? '链路信息' : root.Name || '链路信息';
    return h('section', { className: 'ak-cloud-span-inspector', 'aria-label': '链路信息' },
      h('header', null, h('h4', null, title),
        Button({ variant: 'link', className: 'ak-cloud-span-link', onClick: onClose }, '收起详情')),
      fields(summary), fields(identifiers),
      h(Content, { scope, servicePage: 1 }));
  }

  function TraceView({ agentId, trace, agentName, sessionId, onBack }) {
    const traceId = trace.TraceId;
    const scope = useMemo(() => ({ agentId, traceId, sessionId }), [agentId, traceId, sessionId]);
    const [request, setRequest] = useState({ start: 1 }), [result, setResult] = useState(emptyResult);
    const [selection, setSelection] = useState(null);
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
                if (!entries.has(span.ObservationId)) entries.set(span.ObservationId, cloudSpan(span, current));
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

    const refresh = () => { setSelection(null); setResult(emptyResult()); setRequest({ start: 1 }); };
    const retry = () => { setResult(previous => ({ ...previous, error: null })); setRequest({ start: result.next }); };
    const { roots, events, earliest } = useMemo(() => splitObservations(result.entries), [result.entries]);
    // The first span ingested can be a short tool call that finished before its parent.
    const first = time(Math.min(time(result.root?.StartedAt) ?? Infinity, earliest));
    const duration = result.root?.DurationMs;
    const range = { first, width: first !== null && Number.isFinite(duration) && duration >= 0 ? duration : null };
    function describeParent(node, depth, onPage) {
      if (!node.parentId) return;
      const parent = result.entries.get(node.parentId);
      if (!depth) return parent ? '父子关系循环' : result.next != null ? '父节点尚未加载' : '父节点未上报';
      if (!onPage.has(node.parentId)) return '父节点 · ' + (parent?.span.Name || node.parentId);
    }
    const closeInspector = () => setSelection(null);
    const isLoading = result.next != null && !result.error;
    return h('section', { className: 'ak-observe ak-cloud-trace-detail', 'aria-label': '云端链路详情' },
      h('header', { className: 'ak-cloud-trace-head' },
        h('nav', { 'aria-label': '链路导航' }, Button({ variant: 'link', className: 'ak-cloud-span-link', 'aria-label': '返回链路列表', autoFocus: true, onClick: onBack }, '链路列表'),
          agentName && h('span', { className: 'ak-cloud-trace-crumb', title: agentName }, agentName),
          h('h1', { className: 'ak-cloud-trace-crumb', title: traceId, 'aria-current': 'page' }, traceId),
          trace.RunStatus && agentStatus(h, cloudRunStatus(trace.RunStatus))),
        h('div', null, result.root && Button({ variant: 'link', className: 'ak-cloud-span-link', 'aria-pressed': selection?.events || false,
          onClick: () => setSelection(selection?.events ? null : { events: true }) }, '事件', events.length ? ' (' + events.length + ')' : ''),
        result.root && Button({ variant: 'link', className: 'ak-cloud-span-link', 'aria-pressed': selection?.root || false,
          onClick: () => setSelection(selection?.root ? null : { root: true }) }, '链路信息'),
          Refresh({ label: '刷新链路', onClick: refresh }))),
      result.error && h('p', { role: 'alert' }, result.root ? '链路部分加载。' : '', result.error, ' ', Button({ variant: 'outline', size: 'sm', onClick: retry }, '重试')),
      isLoading && h('p', { role: 'status' }, result.root ? '正在加载节点（已读取 ' + result.entries.size + ' / ' + result.total + '）…' : '正在读取云端链路…'),
      result.root && h(Fragment, null,
        selection?.spanId && result.entries.has(selection.spanId) && h(SpanDialog, {
          key: selection.spanId, entry: result.entries.get(selection.spanId), result, events, scope, onClose: closeInspector }),
        selection?.events && h('section', { className: 'ak-cloud-span-inspector', 'aria-label': '链路事件' },
          h('header', null, h('h4', null, '事件时间线'),
            Button({ variant: 'link', className: 'ak-cloud-span-link', onClick: closeInspector }, '收起事件')),
          h(Events, { scope, result, events, start: first })),
        selection?.root && h(Inspector, { root: result.root, trace, scope, start: first, onClose: closeInspector }),
        h(SpanTree, {
          label: '云端 Span 调用树', roots, range, pagination: 'visible', complete: result.next === null,
          popup: true, selectedKey: selection?.spanId, onSelect: spanId => setSelection({ spanId }),
          renderLevel: node => agentStatus(h, spanLevel(node.span.Level)), formatStart: operationalDate, describeParent,
          empty: isLoading || result.error ? '暂无已加载节点。' : '这条链路暂无 Span。',
        })));
  }

  return function CloudTraceDetail(props) {
    const sessionId = props.sessionId || props.trace.SessionId || undefined;
    return h(TraceView, { ...props, sessionId, key: JSON.stringify([props.agentId, props.trace.TraceId, sessionId]) });
  };
}
