import { localCallTree } from './local-call-tree.mjs';
import { createLocalTraceSpans, SPAN_LABELS } from './local-trace-spans.mjs';
import { createLocalTraceConversation } from './local-trace-conversation.mjs';
import { attributes } from './local-trace-event-data.mjs';
import { createLocalTraceEventFeed } from './local-trace-event-feed.mjs';

const list = value => Array.isArray(value) ? value : [];
const number = new Intl.NumberFormat('zh-CN');
const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3, hourCycle: 'h23' });
const day = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });
const EVENT_NAMES = {
  'run.started': '运行开始', 'run.completed': '运行完成', 'run.failed': '运行失败',
  'run.canceled': '运行取消', 'assistant/message': '模型回复', 'assistant/attempt': '模型尝试结束', ...SPAN_LABELS,
};

const STATUS_LABELS = { completed: '已完成', failed: '失败', canceled: '已取消', OK: '成功', ERROR: '失败', UNSET: '未记录' };

export function createLocalTraceFacts({ React }, hostRemote) {
  const { createElement: h, useState } = React;
  const { TrajectoryTree } = createLocalTraceSpans(React);
  const { SpanTurnText } = createLocalTraceConversation(React, hostRemote);
  const note = text => h('p', { className: 'ak-trace-fact-note' }, text);
  const section = (title, content) => h('section', { className: 'ak-trace-fact-section', 'aria-label': title },
    h('h4', null, title), content);

  function displayValue(value) {
    if (value == null) return '—';
    if (typeof value !== 'object') return String(value);
    const entries = Object.entries(value);
    return entries.length ? h('details', { className: 'ak-trace-subfields' },
      h('summary', null, entries.length + (Array.isArray(value) ? ' 项' : ' 个字段')), fields(entries)) : '空';
  }

  function fields(entries, empty = '暂无属性') {
    if (!entries.length) return note(empty);
    return h('dl', { className: 'ak-trace-fact-fields' }, entries.map(([key, value]) =>
      h('div', { key }, h('dt', null, key), h('dd', null, displayValue(value)))));
  }

  const TraceEvents = createLocalTraceEventFeed({ React }, fields, hostRemote);

  function SpanEvents({ events, start }) {
    const [limit, setLimit] = useState(100);
    return h(React.Fragment, null,
      h('ol', { className: 'ak-trace-event-line' }, events.slice(0, limit).map((event, i) => eventRow(event, i, start))),
      events.length > limit && h('button', { type: 'button', className: 'ak-trace-fact-action', onClick: () => setLimit(n => n + 100) },
        '显示更多事件（剩余 ' + number.format(events.length - limit) + ' 条）'));
  }

  function eventRow(event, index, start) {
    const type = String(event?.event_type || event?.type || event?.name || (typeof event === 'string' ? event : ''));
    const date = event?.at ?? event?.timestamp ?? event?.time;
    const time = new Date(date ?? (event?.timeUnixNano ? Number(event.timeUnixNano) / 1e6 : NaN)).getTime();
    const payload = event?.payload ?? attributes(event?.attributes ?? event?.data);
    const label = type === 'tool.completed' && payload.status === 'failed' ? '工具调用失败' : Object.hasOwn(EVENT_NAMES, type) ? EVENT_NAMES[type] : null;
    return h('li', { key: index, 'data-kind': type.split('.')[0] },
      h('div', { className: 'ak-trace-event-head' }, h('strong', null, label || type || '事件'),
        label ? h('code', null, type) : null,
        Number.isFinite(time) ? h('time', { dateTime: new Date(time).toISOString(), title: new Date(time).toLocaleString('zh-CN') }, clock.format(time)) : null),
      Number.isFinite(start) && time >= start ? h('small', null, '+' + number.format(time - start) + ' ms') : null,
      Object.keys(payload).length ? h('details', { className: 'ak-trace-event-data' }, h('summary', null, '事件字段'), fields(Object.entries(payload))) : null);
  }

  const dateTime = ms => Number.isFinite(ms) ? day.format(ms) + ' ' + clock.format(ms) : '—';

  function SpanDetails({ node, trace, turnText, localObservation }) {
    const span = node.span;
    const status = span.status?.code ?? span.statusCode ?? span.status;
    const statusCode = typeof status === 'number' ? (['UNSET', 'OK', 'ERROR'][status] ?? String(status))
      : typeof status === 'string' ? status : null;
    const localCall = ['AGENT', 'STEP', 'LLM', 'TOOL'].includes(node.kind);
    const basic = [
      ['Span 类型', node.kind], ['开始时间', dateTime(node.start)], ['结束时间', dateTime(node.end)],
      ['耗时', Number.isFinite(node.duration) ? number.format(node.duration) + ' ms' : '—'],
      ['状态', localCall && Object.hasOwn(STATUS_LABELS, statusCode) ? STATUS_LABELS[statusCode] : statusCode], ...(node.service ? [['服务名', node.service]] : []),
    ];
    const labels = { step: '步骤', attempt: '请求序号', inputTokens: '输入 Tokens', outputTokens: '输出 Tokens', callId: '调用 ID' };
    const attrs = attributes(span.attributes);
    const tokens = localObservation && node.kind === 'LLM' ? ['inputTokens', 'outputTokens'].filter(key => Number.isFinite(attrs[key])) : [];
    const spanFields = Object.entries(attrs).filter(([key]) => !localCall || key !== 'timing' && !tokens.includes(key))
      .map(([key, value]) => [localCall && Object.hasOwn(labels, key) ? labels[key] : key, value]);
    const attached = list(span.events);
    const traceEvents = list(trace.events).length ? trace.events : list(trace.event);
    const events = attached.length || !node.id ? attached : traceEvents.filter(e => (e?.spanId ?? e?.span_id) === node.id);
    return h('aside', { key: node.index, className: 'ak-trace-span-inspector ak-trace-fact-view', 'aria-label': 'Span 详情', 'data-span-id': node.id },
      h('header', null, h('h4', null, node.name), node.id ? h('code', null, node.id) : null),
      localCall && span.attributes?.timing === 'step' && note('未记录请求起点。耗时从步骤开始或上次尝试结束算起，包含准备时间。'),
      turnText,
      tokens.length > 0 && section('Token 用量', fields(tokens.map(key => [labels[key], number.format(attrs[key])]))),
      section('基本信息', fields(basic)),
      spanFields.length ? h('details', { className: 'ak-trace-inspector-section' },
        h('summary', null, '属性 · ' + spanFields.length), fields(spanFields)) : null,
      events.length ? h('details', { className: 'ak-trace-inspector-section' },
        h('summary', null, '事件 · ' + events.length), h(SpanEvents, { events, start: node.start })) : null);
  }

  function TraceTrajectory({ trace, turn, localObservation = false }) {
    const tree = React.useMemo(() => localCallTree(trace, turn?.conversation), [trace, turn?.conversation]);
    return h(TrajectoryTree, { trace: tree, renderDetails: node =>
      h(SpanDetails, { trace, node, localObservation, turnText: h(SpanTurnText, { node, localObservation, ...turn }) }) });
  }

  return { TraceEvents, SpanDetails, TraceTrajectory };
}
