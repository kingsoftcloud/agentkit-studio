import { createFormKit } from '../form-kit.mjs';
import { clock } from './span-model.mjs';

const number = new Intl.NumberFormat('zh-CN');

export function createEventTimeline(React) {
  const { createElement: h, useState, Fragment } = React;
  const { Button } = createFormKit({ React });

  function eventTime(time) {
    return Number.isFinite(time) && h('time', { dateTime: new Date(time).toISOString(), title: new Date(time).toLocaleString('zh-CN') }, clock.format(time));
  }

  function more(remaining, onClick, unit) {
    return remaining > 0 && Button({ variant: 'outline', size: 'sm', className: 'ak-trace-fact-action', onClick },
      '显示更多（剩余 ' + number.format(remaining) + ' ' + unit + '）');
  }

  function EventRow({ start, event }) {
    const [open, setOpen] = useState(false);
    const { time, type, family, failed, label, count = 1, meta, preview, details, onExpand } = event;
    const offset = Number.isFinite(start) && Number.isFinite(time) ? time - start : null;
    const toggle = () => {
      if (!open) onExpand?.();
      setOpen(!open);
    };
    return h('li', { 'data-event-type': type, 'data-event-count': count, 'data-family': family, 'data-failed': failed || undefined },
      h('div', { className: 'ak-event-main' },
        h('span', { className: 'ak-event-offset' }, offset === null ? '—' : (offset >= 0 ? '+' : '') + number.format(offset) + ' ms'),
        h('span', { className: 'ak-event-pin', 'aria-hidden': true }),
        h('div', { className: 'ak-event-body' },
          h('div', { className: 'ak-event-head' },
            details ? Button({ variant: 'ghost', className: 'ak-event-trigger', 'aria-expanded': open, onClick: toggle },
              h('strong', null, label), count > 1 && h('span', { className: 'ak-event-count' }, count + ' 条'), h('i', { 'aria-hidden': true }))
              : h('strong', null, label),
            type && type !== label && h('code', null, type), meta),
          preview),
        eventTime(time)),
      open && details && h('div', { className: 'ak-event-expanded' }, details()));
  }

  function EventTimeline({ items, start, describe, pageSize = 50 }) {
    const [limit, setLimit] = useState(pageSize);
    return h(Fragment, null,
      h('ol', { className: 'ak-event-list', 'aria-label': '事件时间线' }, items.slice(0, limit).map((item, index) => {
        const event = describe(item, index);
        return h(EventRow, { key: event.key, event, start });
      })),
      more(items.length - limit, () => setLimit(limit + pageSize), '行'));
  }

  return { EventTimeline, eventTime, more };
}
