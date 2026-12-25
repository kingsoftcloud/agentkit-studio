import { redactDiagnosticText } from '../../diagnostic-text.mjs';
import { time } from './trace/span-model.mjs';
import { createEventTimeline } from './trace/event-timeline.mjs';
import { createFormKit } from './form-kit.mjs';
import { buildLocalTraceEvents, canShowEventBody, eventsForSpan, eventTokenUsage, hasEventBody, isSegmentedCall, isTurnTextEvent, matchesEventTurn } from './local-trace-event-data.mjs';
import { createLocalTraceConversation } from './local-trace-conversation.mjs';

const FAMILIES = { all: '全部', run: '运行', turn: '对话', model: '模型', tool: '工具', other: '其他', error: '异常' };
const PAGE = 50;
const number = new Intl.NumberFormat('zh-CN');

export function createLocalTraceEventFeed({ React }, fields, hostRemote) {
  const { Button } = createFormKit({ React });
  const { createElement: h, useMemo, useState } = React;
  const { EventTurnText, useTraceConversation, recordedEventBody } = createLocalTraceConversation(React, hostRemote, { includeReasoning: true });

  function fieldEntries(event) {
    const entries = Object.entries(event.payload);
    if (!isTurnTextEvent(event.type)) return entries;
    // Length and body are already rendered beside the event.
    return entries.filter(([key]) => !(key === 'text' && hasEventBody(event))
      && !(key === 'chars' && event.summary));
  }

  const { EventTimeline, eventTime, more } = createEventTimeline(React);

  function Usage({ usage }) {
    const { input, output, total } = usage;
    const split = Number.isFinite(input) && Number.isFinite(output) && input + output > 0;
    return h('span', { className: 'ak-event-usage' },
      Number.isFinite(total) && h('b', null, number.format(total) + ' Tokens'),
      split && h('span', { className: 'ak-event-usage-bar', 'aria-hidden': true },
        h('i', { style: { width: 100 * input / (input + output) + '%' } })),
      Number.isFinite(input) && h('span', null, '输入 ' + number.format(input)),
      Number.isFinite(output) && h('span', null, '输出 ' + number.format(output)));
  }

  function FragmentDetails({ event }) {
    const [open, setOpen] = useState(false);
    const entries = fieldEntries(event);
    return h('li', null,
      h('div', { className: 'ak-event-fragment-head' }, eventTime(event.time),
        h('span', null, event.summary || event.label),
        entries.length > 0 && Button({ variant: 'link', 'aria-expanded': open, onClick: () => setOpen(!open) }, open ? '收起字段' : '查看字段')),
      canShowEventBody(event) && recordedEventBody(event),
      open && fields(entries));
  }

  function Fragments({ events }) {
    const [limit, setLimit] = useState(PAGE);
    return h(React.Fragment, null,
      h('ol', { className: 'ak-event-fragments', 'aria-label': '逐条记录' }, events.slice(0, limit).map(event =>
        h(FragmentDetails, { key: event.key, event }))),
      more(events.length - limit, () => setLimit(limit + PAGE), '条'));
  }

  function describeGroup(group, trace, turn, requestTurn, summaryOnly) {
    const { events, label, type, family, failed } = group;
    const event = events[0], count = events.length;
    const reasoning = type === 'turn.reasoning';
    const tool = type.startsWith('tool.') && trace.executionLocation === 'local' && trace.traceId?.startsWith('dsh_')
      && (event.payload.callId || event.raw.callId);
    const dialogue = reasoning || isTurnTextEvent(type) || Boolean(tool);
    const canExpand = !summaryOnly && (dialogue || count > 1 || Object.keys(event.payload).length > 0);
    const usage = type === 'model.usage' && eventTokenUsage(event.payload);
    const hasUsage = usage && [usage.input, usage.output, usage.total].some(Number.isFinite);
    return {
      key: group.key, type: redactDiagnosticText(type), family, failed, label: redactDiagnosticText(label), count, time: event.time,
      meta: event.source && h('span', { className: 'ak-event-source', title: redactDiagnosticText(event.spanId) || undefined }, redactDiagnosticText(event.source)),
      preview: hasUsage ? h(Usage, { usage }) : group.summary && h('span', { className: 'ak-event-preview' }, redactDiagnosticText(group.summary)),
      onExpand() {
        if (dialogue && events.some(item => !canShowEventBody(item)) && events.every(item => matchesEventTurn(item, trace))) requestTurn(true);
      },
      details: canExpand && (() => {
        const entries = count === 1 ? fieldEntries(event) : [];
        return h(React.Fragment, null,
          dialogue && h(EventTurnText, { group, trace, ...turn }),
          !reasoning && (count > 1 ? h(Fragments, { events }) : entries.length > 0 && fields(entries)));
      }),
    };
  }

  function TraceEvents({ trace, span }) {
    const [requested, requestTurn] = useState(false);
    // Receipt and Span diagnostics must never load a local conversation or
    // expose arbitrary provider payloads from the retained record.
    const summaryOnly = Boolean(span) || trace.executionLocation !== 'local'
      || trace.provenance?.actualLocation === 'cloud' || trace.provenance?.localConversationUnavailable;
    const legacy = trace.traceId?.startsWith('dsh_') && trace.executionLocation === 'local'
      && (!trace.events?.some(e => e.event_type === 'turn.reasoning')
        || trace.events.some(e => e.event_type === 'tool.started' && !e.payload?.callId)
        || trace.spans?.some(isSegmentedCall));
    const turn = useTraceConversation(trace.traceId, trace.agentId, !summaryOnly && (requested || legacy));
    const groups = useMemo(() => span
      ? buildLocalTraceEvents({ events: eventsForSpan(trace, span) })
      : buildLocalTraceEvents(trace, summaryOnly ? null : turn.conversation), [trace, span, summaryOnly, turn.conversation]);
    const [filter, setFilter] = useState('all');
    const counts = useMemo(() => {
      const counts = { all: 0, error: 0 };
      for (const group of groups) {
        const n = group.events.length;
        counts.all += n;
        counts[group.family] = (counts[group.family] || 0) + n;
        if (group.failed) counts.error += n;
      }
      return counts;
    }, [groups]);
    const selected = counts[filter] ? filter : 'all';
    const visible = useMemo(() => selected === 'all' ? groups : groups.filter(g => selected === 'error' ? g.failed : g.family === selected), [groups, selected]);
    const start = time(span?.startedAt ?? trace.startedAt);
    if (!groups.length) return h('p', { className: 'ak-trace-fact-note', 'data-trace-view': 'events' },
      span ? '此 Span 暂无关联事件。' : '本次运行没有记录事件。');
    return h('div', { className: 'ak-trace-fact-view ak-event-feed', 'data-trace-view': 'events' },
      h('div', { className: 'ak-event-toolbar' }, h('h4', null, '事件时间线'),
        h('div', { role: 'group', 'aria-label': '筛选事件' }, Object.entries(FAMILIES).filter(([id]) => counts[id]).map(([id, title]) =>
          Button({ key: id, variant: 'ghost', size: 'sm', 'data-filter': id, 'aria-pressed': selected === id,
            onClick: () => setFilter(id) }, title, h('span', null, number.format(counts[id])))))),
      h(EventTimeline, { key: selected, items: visible, start, describe: group => describeGroup(group, trace, turn, requestTurn, summaryOnly) }));
  }
  return TraceEvents;
}
