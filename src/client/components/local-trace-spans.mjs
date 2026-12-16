import { localRunShare } from './local-run-metrics.mjs';

export const SPAN_LABELS = {
  run: 'Agent 运行', 'turn.input': '用户输入', 'turn.text': '文本输出', 'turn.reasoning': '推理',
  'model.request': '模型请求', 'model.usage': '模型用量', 'tool.started': '开始工具调用',
  'tool.completed': '工具调用完成', 'tool.failed': '工具调用失败', 'resource.checked': '资源检查',
};

const PAGE_SIZE = 100;
const OTEL_KINDS = ['UNSPECIFIED', 'INTERNAL', 'SERVER', 'CLIENT', 'PRODUCER', 'CONSUMER'];
const clock = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3, hourCycle: 'h23',
});

function time(value) {
  const ms = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? ms : null;
}

function elapsed(ms) {
  if (ms == null) return '—';
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toLocaleString('zh-CN', { maximumFractionDigits: 3 })} s`;
}

function textAttribute(attributes, key) {
  const value = Array.isArray(attributes) ? attributes.find(entry => entry?.key === key)?.value : attributes?.[key];
  const text = value?.stringValue ?? value;
  return typeof text === 'string' ? text : undefined;
}

function spanRows(trace) {
  const items = [trace?.spans, trace?.trajectory, trace?.toolCalls].find(list => Array.isArray(list) && list.length) || [];
  const traceService = textAttribute(trace?.resource?.attributes ?? trace?.resource, 'service.name');
  const services = new Map();
  for (const resource of trace?.otlp?.resourceSpans || []) {
    const service = textAttribute(resource?.resource?.attributes, 'service.name');
    if (!service) continue;
    for (const scope of resource.scopeSpans || []) {
      for (const span of scope.spans || []) if (span?.spanId) services.set(span.spanId, service);
    }
  }
  return items.filter(item => item != null).map((span, index) => {
    const id = span.spanId || span.id || span.callId;
    const name = String(span.name || span.spanName || span.event_type || span.type || (typeof span === 'string' ? span : 'Span'));
    const start = time(span.startedAt ?? span.startTime ?? span.at);
    const end = time(span.endedAt ?? span.endTime);
    const duration = end !== null && start !== null && end >= start ? end - start
      : Number.isFinite(span.durationMs) && span.durationMs >= 0 ? span.durationMs : null;
    const rawKind = textAttribute(span.attributes, 'openinference.span.kind') || span.kind;
    const kind = typeof rawKind === 'number' ? OTEL_KINDS[rawKind] : typeof rawKind === 'string' ? rawKind : undefined;
    const service = textAttribute(span.attributes, 'service.name') || (typeof span.serviceName === 'string' && span.serviceName)
      || services.get(id) || traceService;
    return { span, index, id, parentId: span.parentSpanId || span.parentId, name, start, end, duration, kind, service, children: [] };
  });
}

// A broken parent link or cycle in an older record must not hide any of its spans.
export function spanForest(rows) {
  const byId = new Map();
  for (const node of rows) if (node.id && !byId.has(node.id)) byId.set(node.id, node);
  const parents = new Map(rows.map(node => [node, byId.get(node.parentId)]));
  const visited = new Set();
  for (const node of rows) {
    if (visited.has(node)) continue;
    let current = node;
    const chain = new Set();
    while (current && !visited.has(current)) {
      visited.add(current);
      chain.add(current);
      const parent = parents.get(current);
      if (chain.has(parent)) parents.delete(current);
      current = parent;
    }
  }
  const roots = [];
  for (const node of rows) (parents.get(node)?.children || roots).push(node);
  return roots;
}

function timeRange(rows) {
  let first = Infinity;
  let last = -Infinity;
  for (const { start, duration } of rows) if (start !== null) {
    first = Math.min(first, start);
    last = Math.max(last, start + (duration ?? 0));
  }
  return { first, width: Number.isFinite(first) ? last - first : null };
}

// Child calls may overlap. Only subtract their union inside the parent window.
export function selfDuration(node) {
  if (node.start === null || node.duration === null || !node.children.length) return null;
  const end = node.start + node.duration;
  const intervals = [];
  for (const child of node.children) {
    if (child.start === null || child.duration === null) return null;
    intervals.push([Math.max(node.start, child.start), Math.min(end, child.start + child.duration)]);
  }
  let cursor = node.start, covered = 0;
  for (const [start, stop] of intervals.sort((a, b) => a[0] - b[0])) {
    covered += Math.max(0, stop - Math.max(start, cursor));
    cursor = Math.max(cursor, stop);
  }
  return Math.max(0, node.duration - covered);
}

export function createLocalTraceSpans({ createElement: h, Fragment, useMemo, useState }) {
  function Waterfall({ node, range }) {
    const offset = node.start === null ? null : node.start - range.first;
    const left = range.width ? 100 * offset / range.width : 0;
    const measured = offset !== null && node.duration !== null;
    const width = measured && range.width ? 100 * node.duration / range.width : 0;
    const estimated = node.span.attributes?.timing === 'step';
    const own = selfDuration(node);
    const ownEstimate = estimated || node.children.some(c => c.span.attributes?.timing === 'step');
    const percent = measured && range.width ? localRunShare(node.duration, range.width) : null;
    const timing = (estimated && node.duration !== null ? '约 ' : '') + elapsed(node.duration);
    const hint = [offset !== null && '开始 +' + elapsed(offset), '耗时 ' + timing,
      percent && '占全程 ' + percent, own !== null && '自身耗时扣除直接子调用耗时，并行部分只扣一次'].filter(Boolean).join(' · ');
    return h('div', { className: 'ak-local-waterfall', title: hint, 'data-kind': node.kind, 'data-estimated': estimated || undefined },
      h('div', { className: 'ak-local-span-values' },
        h('span', null, timing),
        percent && h('span', { 'aria-label': '占全程 ' + percent }, percent),
        own !== null && h('span', { className: 'ak-local-span-self' }, '自身' + (ownEstimate ? '约 ' : ' ') + elapsed(own))),
      measured && h('div', { className: 'ak-local-span-track', 'aria-hidden': true },
        h('i', { style: { left: 'min(' + left + '%, calc(100% - 2px))', width: width + '%' } })));
  }

  function TreeLevel({ nodes, depth, view }) {
    const [requested, setPage] = useState(0);
    const pages = Math.ceil(nodes.length / PAGE_SIZE);
    const page = Math.min(requested, pages - 1);
    const start = page * PAGE_SIZE;
    return h(Fragment, null, nodes.slice(start, start + PAGE_SIZE).map((node, i) =>
      h(Branch, { key: node.index, node, depth, view, initiallyOpen: view.small ? depth < 2 : depth === 0 && i === 0 })),
    pages > 1 && h('tr', null, h('td', { colSpan: view.hasService ? 4 : 3 },
      h('div', { className: 'ak-local-span-pager', role: 'group', 'aria-label': '同级 Span 分页' },
        h('span', null, `${start + 1}–${Math.min(start + PAGE_SIZE, nodes.length)} / ${nodes.length}`),
        h('button', { type: 'button', disabled: !page, onClick: () => setPage(page - 1) }, '上一页'),
        h('button', { type: 'button', disabled: page + 1 === pages, onClick: () => setPage(page + 1) }, '下一页')))));
  }

  function Branch({ node, depth, view, initiallyOpen }) {
    const [open, setOpen] = useState(initiallyOpen);
    const selected = node === view.selected;
    // 单步运行直接展示调用，原始父子关系仍用于计算自身耗时。
    const [step] = node.children;
    const singleStep = node.children.length === 1 && step.span.groupOnly && step.children.length > 0;
    const children = singleStep ? step.children : node.children;
    const hasChildren = children.length > 0;
    const title = [node.name, Object.hasOwn(SPAN_LABELS, node.name) && SPAN_LABELS[node.name], node.id].filter(Boolean).join(' · ');
    return h(Fragment, null,
      h('tr', { 'data-span-id': node.id, 'data-depth': depth, 'data-selected': selected || undefined, onClick: () => view.select(node.index) },
        h('td', null, h('div', { className: 'ak-local-span-name', style: { '--depth': Math.min(depth, 8) } },
          hasChildren ? h('button', { type: 'button', className: 'ak-local-span-toggle', 'aria-expanded': open,
            'aria-label': (open ? '收起 ' : '展开 ') + node.name, onClick: event => { event.stopPropagation(); setOpen(!open); } }, h('i', { 'aria-hidden': true }))
            : h('span', { className: 'ak-local-span-leaf', 'aria-hidden': true }),
          h('button', { type: 'button', className: 'ak-local-span-select', title, 'aria-label': node.name, 'aria-pressed': selected },
            h('strong', null, node.kind === 'AGENT' && node.name === 'run' ? 'Agent 运行' : node.name)),
          node.span.status === 'ERROR' && h('span', { className: 'ak-local-span-error' }, '失败'),
          node.kind && h('span', { className: 'ak-local-span-kind', 'data-kind': node.kind, title: node.kind }, node.kind))),
        h('td', null, h(Waterfall, { node, range: view.range })),
        h('td', null, node.start === null ? '—' : h('time', { dateTime: new Date(node.start).toISOString(),
          title: new Date(node.start).toLocaleString('zh-CN') }, clock.format(node.start))),
        view.hasService && h('td', { className: 'ak-local-span-service', title: node.service }, node.service || '—')),
      hasChildren && open && h(TreeLevel, { nodes: children, depth: depth + 1, view }));
  }

  function TrajectoryTree({ trace, renderDetails }) {
    const [selectedIndex, select] = useState(null);
    const { rows, roots, range, hasService } = useMemo(() => {
      const rows = spanRows(trace);
      return { rows, roots: spanForest(rows), range: timeRange(rows), hasService: rows.some(node => node.service) };
    }, [trace]);
    if (!rows.length) return h('p', null, '当前记录没有执行轨迹。');
    const selected = rows[selectedIndex] || roots[0];
    const view = { selected, select, range, hasService, small: rows.length <= PAGE_SIZE };
    return h('div', { className: 'ak-local-trajectory' },
      h('div', { className: 'ak-local-span-split' },
        h('div', { className: 'ak-local-span-scroll' },
          h('table', { className: 'ak-local-span-table', 'aria-label': '执行轨迹', 'data-service': hasService || undefined },
            h('thead', null, h('tr', null,
              h('th', { scope: 'col' }, 'Span'), h('th', { scope: 'col' },
                h('div', { className: 'ak-local-span-scale' }, '耗时 / 占全程',
                  range.width !== null && h('small', null, '0 – ' + elapsed(range.width)))),
              h('th', { scope: 'col' }, '开始时间'), hasService && h('th', { scope: 'col' }, '服务名'))),
            h('tbody', null, h(TreeLevel, { nodes: roots, depth: 0, view })))),
        renderDetails && h('div', { className: 'ak-local-span-inspection', key: selected.index }, renderDetails(selected))));
  }
  return { TrajectoryTree };
}
