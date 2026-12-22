import { createEventTimeline } from './trace/event-timeline.mjs';
import { clock } from './trace/span-model.mjs';
import { createTraceContent } from './trace/trace-content.mjs';
import { localCallTree } from './local-call-tree.mjs';
import { createLocalTraceSpans } from './local-trace-spans.mjs';
import { createLocalTraceConversation } from './local-trace-conversation.mjs';
import { attributes, readEvent } from './local-trace-event-data.mjs';
import { createLocalTraceEventFeed } from './local-trace-event-feed.mjs';

const list = value => Array.isArray(value) ? value : [];
const number = new Intl.NumberFormat('zh-CN');
const day = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });
const STATUS_LABELS = { completed: '已完成', failed: '失败', canceled: '已取消', OK: '成功', ERROR: '失败', UNSET: '未记录' };

export function createLocalTraceFacts({ React }, hostRemote) {
  const { createElement: h } = React;
  const { fields } = createTraceContent(React);
  const { EventTimeline } = createEventTimeline(React);
  const { TrajectoryTree } = createLocalTraceSpans(React);
  const { SpanTurnText, useTraceConversation } = createLocalTraceConversation(React, hostRemote, { includeReasoning: true });
  const note = text => h('p', { className: 'ak-trace-fact-note' }, text);
  const section = (title, content) => h('section', { className: 'ak-trace-fact-section', 'aria-label': title },
    h('h4', null, title), content);

  const TraceEvents = createLocalTraceEventFeed({ React }, fields, hostRemote);

  function describeEvent(raw, index) {
    const event = readEvent(raw, index);
    const entries = Object.entries(event.payload);
    return { ...event, details: entries.length > 0 && (() => fields(entries)) };
  }

  const dateTime = ms => Number.isFinite(ms) ? day.format(ms) + ' ' + clock.format(ms) : '— —';

  function SpanDetails({ node, trace, turnText, localObservation }) {
    const span = node.span;
    const status = span.status?.code ?? span.statusCode ?? span.status;
    const statusCode = typeof status === 'number' ? (['UNSET', 'OK', 'ERROR'][status] ?? String(status))
      : typeof status === 'string' ? status : null;
    const localCall = ['AGENT', 'STEP', 'LLM', 'TOOL'].includes(node.kind);
    const basic = [
      ['Span 类型', node.kind], ['开始时间', dateTime(node.start)], ['结束时间', dateTime(node.end)],
      ['耗时', Number.isFinite(node.duration) ? number.format(node.duration) + ' ms' : '— —'],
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
      localCall && attrs.timing === 'usage' && note('历史耗时按步骤、用量上报和工具开始时间估算，含准备时间。'),
      localCall && attrs.timing === 'item' && note('按本机模型和工具事件的时间边界估算，含通信时间。'),
      localCall && attrs.timing === 'card' && note('仅记录了工具卡片的收发时间，可能包含等待结果回写的时间。'),
      turnText,
      tokens.length > 0 && section('Token 用量', fields(tokens.map(key => [labels[key], number.format(attrs[key])]))),
      section('基本信息', fields(basic)),
      spanFields.length ? h('details', { className: 'ak-trace-inspector-section' },
        h('summary', null, '属性 · ' + spanFields.length), fields(spanFields)) : null,
      events.length ? h('details', { className: 'ak-trace-inspector-section' },
        h('summary', null, '事件 · ' + events.length), h(EventTimeline, { items: events, start: node.start, pageSize: 100, describe: describeEvent })) : null);
  }

  function TraceTrajectory({ trace, agentId = trace.agentId }) {
    const turn = useTraceConversation(trace.traceId ?? trace.id, agentId);
    const tree = React.useMemo(() => localCallTree(trace, turn?.conversation), [trace, turn?.conversation]);
    return h(TrajectoryTree, { trace: tree, renderDetails: node =>
      h(SpanDetails, { trace, node, localObservation: true, turnText: h(SpanTurnText, { node, localObservation: true, ...turn }) }) });
  }

  return { TraceEvents, SpanDetails, TraceTrajectory };
}
