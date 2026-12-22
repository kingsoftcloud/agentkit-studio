export const clock = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3, hourCycle: 'h23',
});

export function time(value) {
  const ms = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? ms : null;
}

const durationNumber = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 });
export function elapsed(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  return ms < 1000 ? durationNumber.format(ms) + ' ms' : durationNumber.format(ms / 1000) + ' s';
}

const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 2 });

export function formatShare(count, total) {
  const share = count / total;
  if (count > 0 && share < 0.0001) return '<0.01%';
  if (count < total && share > 0.9999) return '>99.99%';
  return percent.format(share);
}

export function spanTiming(startValue, endValue, durationMs) {
  const start = time(startValue);
  const end = time(endValue);
  const duration = end !== null && start !== null && end >= start ? end - start
    : Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : null;
  return { start, end, duration };
}

// A broken parent link or cycle in an older record must not hide any of its spans.
export function spanForest(entries) {
  const rows = entries.map(entry => ({ ...entry, children: [] }));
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

export function timeRange(rows) {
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

// Walk iteratively so deeply nested traces don't exhaust the stack.
export function visibleSpans(roots, collapsed) {
  const stack = roots.map(node => ({ node, depth: 0 })).reverse();
  const visible = [];
  while (stack.length) {
    const item = stack.pop();
    visible.push(item);
    if (collapsed.has(item.node.key)) continue;
    const children = item.node.children;
    for (let i = children.length - 1; i >= 0; i--) stack.push({ node: children[i], depth: item.depth + 1 });
  }
  return visible;
}

// The whole trace is the reference, even when pages are still loading.
// Don't invent a position from an incomplete or inconsistent interval.
export function spanPosition({ start, duration }, { first, width }) {
  if (![start, duration, first, width].every(Number.isFinite) || width <= 0 || duration < 0) return null;
  const offset = start - first;
  if (offset < 0 || offset + duration > width) return null;
  return { offset, left: 100 * offset / width, width: 100 * duration / width };
}
