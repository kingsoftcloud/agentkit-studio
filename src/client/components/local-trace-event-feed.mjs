import { buildLocalTraceEvents, canShowEventBody, eventTokenUsage, hasEventBody, isTurnTextEvent, matchesEventTurn } from './local-trace-event-data.mjs';
import { createLocalTraceConversation } from './local-trace-conversation.mjs';

const FAMILIES = { all: '全部', run: '运行', turn: '对话', model: '模型', tool: '工具', other: '其他', error: '异常' };
const PAGE = 50;
const number = new Intl.NumberFormat('zh-CN');
const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3, hourCycle: 'h23' });

export function createLocalTraceEventFeed({ React }, fields, hostRemote) {
  const { createElement: h, useMemo, useState } = React;
  const { EventTurnText, useTraceConversation, recordedEventBody } = createLocalTraceConversation(React, hostRemote, { includeReasoning: true });

  function fieldEntries(event) {
    const entries = Object.entries(event.payload);
    if (!isTurnTextEvent(event.type)) return entries;
    // Length and body are already rendered beside the event.
    return entries.filter(([key]) => !(key === 'text' && hasEventBody(event))
      && !(key === 'chars' && event.summary));
  }

  function eventTime(time) {
    return Number.isFinite(time) && h('time', { dateTime: new Date(time).toISOString() }, clock.format(time));
  }

  function more(remaining, onClick, unit) {
    return remaining > 0 && h('button', { type: 'button', className: 'ak-trace-fact-action', onClick },
      '显示更多（剩余 ' + number.format(remaining) + ' ' + unit + '）');
  }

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
        entries.length > 0 && h('button', { type: 'button', 'aria-expanded': open, onClick: () => setOpen(!open) }, open ? '收起字段' : '查看字段')),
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

  function EventRow({ group, trace, start, turn, requestTurn }) {
    const [open, setOpen] = useState(false);
    const { events, label, type, family, failed } = group;
    const event = events[0], count = events.length;
    const reasoning = type === 'turn.reasoning';
    const tool = type.startsWith('tool.') && trace.executionLocation === 'local' && trace.traceId?.startsWith('dsh_')
      && (event.payload.callId || event.raw.callId);
    const dialogue = reasoning || isTurnTextEvent(type) || Boolean(tool);
    const canExpand = dialogue || count > 1 || Object.keys(event.payload).length > 0;
    const toggle = () => {
      if (!open && dialogue && events.some(item => !canShowEventBody(item)) && events.every(item => matchesEventTurn(item, trace))) requestTurn(true);
      setOpen(!open);
    };
    const offset = Number.isFinite(start) && Number.isFinite(event.time) ? event.time - start : null;
    const usage = type === 'model.usage' && eventTokenUsage(event.payload);
    const hasUsage = usage && [usage.input, usage.output, usage.total].some(Number.isFinite);
    const entries = open && count === 1 ? fieldEntries(event) : [];
    return h('li', { 'data-event-type': type, 'data-event-count': count, 'data-family': family, 'data-failed': failed || undefined },
      h('div', { className: 'ak-event-main' },
        h('span', { className: 'ak-event-offset' }, offset === null ? '—' : (offset >= 0 ? '+' : '') + number.format(offset) + ' ms'),
        h('span', { className: 'ak-event-pin', 'aria-hidden': true }),
        h('div', { className: 'ak-event-body' },
          h('div', { className: 'ak-event-head' },
            canExpand ? h('button', { type: 'button', className: 'ak-event-trigger', 'aria-expanded': open, onClick: toggle },
              h('strong', null, label), count > 1 && h('span', { className: 'ak-event-count' }, count + ' 条'), h('i', { 'aria-hidden': true }))
              : h('strong', null, label),
            type && type !== label && h('code', null, type),
            event.source && h('span', { className: 'ak-event-source', title: event.spanId || undefined }, event.source)),
          hasUsage ? h(Usage, { usage }) : group.summary && h('span', { className: 'ak-event-preview' }, group.summary)),
        eventTime(event.time)),
      open && h('div', { className: 'ak-event-expanded' },
        dialogue && h(EventTurnText, { group, trace, ...turn }),
        !reasoning && (count > 1 ? h(Fragments, { events }) : entries.length > 0 && fields(entries))));
  }

  function TraceEvents({ trace }) {
    const [requested, requestTurn] = useState(false);
    const legacy = trace.traceId?.startsWith('dsh_') && trace.executionLocation === 'local'
      && !trace.events?.some(e => e.event_type === 'turn.reasoning');
    const turn = useTraceConversation(trace.traceId, trace.agentId, requested || legacy);
    const groups = useMemo(() => buildLocalTraceEvents(trace, turn.conversation), [trace, turn.conversation]);
    const [filter, setFilter] = useState('all');
    const [limit, setLimit] = useState(PAGE);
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
    const start = Date.parse(trace.startedAt);
    if (!groups.length) return h('p', { className: 'ak-trace-fact-note', 'data-trace-view': 'events' }, '本次运行没有记录事件。');
    return h('div', { className: 'ak-trace-fact-view ak-event-feed', 'data-trace-view': 'events' },
      h('div', { className: 'ak-event-toolbar' }, h('h4', null, '事件时间线'),
        h('div', { role: 'group', 'aria-label': '筛选事件' }, Object.entries(FAMILIES).filter(([id]) => counts[id]).map(([id, title]) =>
          h('button', { key: id, type: 'button', 'data-filter': id, 'aria-pressed': selected === id,
            onClick: () => { setFilter(id); setLimit(PAGE); } }, title, h('span', null, number.format(counts[id])))))),
      h('ol', { className: 'ak-event-list', 'aria-label': '事件时间线' }, visible.slice(0, limit).map(group =>
        h(EventRow, { key: group.key, group, trace, start, turn, requestTurn }))),
      more(visible.length - limit, () => setLimit(limit + PAGE), '行'));
  }
  return TraceEvents;
}
