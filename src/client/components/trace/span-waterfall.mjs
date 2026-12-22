import { elapsed, formatShare, selfDuration, spanPosition } from './span-model.mjs';

export function createSpanWaterfall({ createElement: h }) {
  return function SpanWaterfall({ node, range, complete }) {
    const position = spanPosition(node, range);
    const { estimated } = node;
    const own = complete ? selfDuration(node) : null;
    const ownEstimate = estimated || node.children.some(c => c.estimated);
    const percent = position && formatShare(node.duration, range.width);
    const timing = (estimated && node.duration !== null ? '约 ' : '') + elapsed(node.duration);
    const hint = [position && '开始 +' + elapsed(position.offset), '耗时 ' + timing,
      percent && '占全程 ' + percent, own !== null && '自身耗时扣除直接子调用耗时，并行部分只扣一次'].filter(Boolean).join(' · ');
    return h('div', { className: 'ak-trace-waterfall', title: hint, 'data-kind': node.kind, 'data-estimated': estimated || undefined },
      h('div', { className: 'ak-trace-span-values' },
        h('span', null, timing),
        percent && h('span', { 'aria-label': '占全程 ' + percent }, percent),
        own !== null && h('span', { className: 'ak-trace-span-self' }, '自身' + (ownEstimate ? '约 ' : ' ') + elapsed(own))),
      position && h('div', { className: 'ak-trace-span-track', 'aria-hidden': true },
        h('i', { style: { left: 'min(' + position.left + '%, calc(100% - 2px))', width: position.width + '%' } })));
  };
}
