import { createAgentTableControls } from '../agent-table.mjs';
import { createFormKit } from '../form-kit.mjs';
import { clock, elapsed, visibleSpans } from './span-model.mjs';
import { createSpanWaterfall } from './span-waterfall.mjs';

const SIBLING_LIMIT = 100;

export function createSpanTree(React) {
  const { createElement: h, Fragment, useMemo, useState } = React;
  const { Button } = createFormKit({ React });
  const { Pager } = createAgentTableControls({ React });
  const SpanWaterfall = createSpanWaterfall(React);

  function SpanRow({ node, depth, view, open, toggle, relation }) {
    const selected = node.key === view.selectedKey;
    const select = () => view.onSelect(node.key);
    const start = node.start === null ? null : new Date(node.start);
    return h('tr', { 'data-span-id': node.id, 'data-depth': depth, 'data-selected': selected || undefined,
      onClick: view.popup ? undefined : select },
      h('td', null, h('div', { className: 'ak-trace-span-name', style: { '--depth': Math.min(depth, 8) } },
        node.children.length ? Button({ variant: 'ghost', className: 'ak-trace-span-toggle', 'aria-expanded': open,
          'aria-label': (open ? '收起 ' : '展开 ') + node.name, onClick: event => { event.stopPropagation(); toggle(); } }, h('i', { 'aria-hidden': true }))
          : h('span', { className: 'ak-trace-span-leaf', 'aria-hidden': true }),
        Button({ variant: view.popup ? 'link' : 'ghost', className: 'ak-trace-span-select', title: node.title || node.name,
          'aria-label': node.name, 'aria-pressed': view.popup ? undefined : selected,
          'aria-haspopup': view.popup ? 'dialog' : undefined, onClick: view.popup ? select : undefined },
          h('strong', null, node.label || node.name)),
        node.failed && h('span', { className: 'ak-trace-span-error' }, '失败'),
        node.kind && h('span', { className: 'ak-trace-span-kind', 'data-kind': node.kind, title: node.kind }, node.kind)),
      relation && h('small', { className: 'ak-trace-span-relation', title: node.parentId }, relation)),
      view.renderLevel && h('td', null, view.renderLevel(node)),
      h('td', null, h(SpanWaterfall, { node, range: view.range, complete: view.complete })),
      h('td', null, start ? h('time', { dateTime: start.toISOString(), title: start.toLocaleString('zh-CN') },
        view.formatStart ? view.formatStart(start) : clock.format(start)) : '—'),
      view.hasService && h('td', { className: 'ak-trace-span-service', title: node.service }, node.service || '—'));
  }

  function Table({ view, children }) {
    const { label, range, hasService, renderLevel } = view;
    return h('div', { className: 'ak-trace-span-scroll' },
      h('table', { className: 'ak-trace-span-table', 'aria-label': label, 'data-service': hasService || undefined },
        h('thead', null, h('tr', null,
          h('th', { scope: 'col' }, 'Span'), renderLevel && h('th', { scope: 'col' }, '级别'),
          h('th', { scope: 'col' }, h('div', { className: 'ak-trace-span-scale' },
            range.width > 0 ? '耗时 / 占全程' : '耗时',
            range.width > 0 && h('small', null, '0 – ' + elapsed(range.width)))),
          h('th', { scope: 'col' }, '开始时间'), hasService && h('th', { scope: 'col' }, '服务名'))),
        h('tbody', null, children)));
  }

  function Branch({ node, depth, view, initiallyOpen }) {
    const [open, setOpen] = useState(initiallyOpen);
    // Skip a sole grouping step only for display. It still contributes to self time.
    const [step] = node.children;
    const children = node.children.length === 1 && step.groupOnly && step.children.length ? step.children : node.children;
    return h(Fragment, null,
      h(SpanRow, { node, depth, view, open, toggle: () => setOpen(!open) }),
      open && children.length > 0 && h(Siblings, { nodes: children, depth: depth + 1, view }));
  }

  function Siblings({ nodes, depth, view }) {
    const [requested, setPage] = useState(0);
    const pages = Math.ceil(nodes.length / SIBLING_LIMIT);
    const page = Math.min(requested, pages - 1);
    const start = page * SIBLING_LIMIT;
    return h(Fragment, null, nodes.slice(start, start + SIBLING_LIMIT).map((node, i) =>
      h(Branch, { key: node.key, node, depth, view, initiallyOpen: view.total <= SIBLING_LIMIT ? depth < 2 : depth === 0 && i === 0 })),
    pages > 1 && h('tr', null, h('td', { colSpan: view.columns },
      h('div', { className: 'ak-trace-span-pager', role: 'group', 'aria-label': '同级 Span 分页' },
        h('span', null, `${start + 1}–${Math.min(start + SIBLING_LIMIT, nodes.length)} / ${nodes.length}`),
        Button({ variant: 'outline', size: 'sm', disabled: !page, onClick: () => setPage(page - 1) }, '上一页'),
        Button({ variant: 'outline', size: 'sm', disabled: page + 1 === pages, onClick: () => setPage(page + 1) }, '下一页')))));
  }

  function VisiblePages({ roots, view }) {
    const [collapsed, setCollapsed] = useState(() => new Set());
    const [pageSize, setPageSize] = useState(20), [page, setPage] = useState(1);
    const visible = useMemo(() => visibleSpans(roots, collapsed), [roots, collapsed]);
    const currentPage = Math.min(page, Math.max(1, Math.ceil(visible.length / pageSize)));
    const rows = visible.slice((currentPage - 1) * pageSize, currentPage * pageSize);
    const onPage = new Set(rows.map(({ node }) => node.id));
    function toggle(key) {
      const next = new Set(collapsed);
      if (!next.delete(key)) next.add(key);
      setCollapsed(next);
    }
    return h(Fragment, null,
      h(Table, { view }, rows.length ? rows.map(({ node, depth }) =>
        h(SpanRow, { key: node.key, node, depth, view, open: !collapsed.has(node.key), toggle: () => toggle(node.key),
          relation: view.describeParent?.(node, depth, onPage) }))
        : h('tr', null, h('td', { colSpan: view.columns }, view.empty))),
      visible.length > 0 && Pager({ page: currentPage, pageSize, total: visible.length, label: 'Span', onChange: setPage,
        onSizeChange: size => { setPage(1); setPageSize(size); } }));
  }

  // Sibling paging keeps each branch independent. Visible paging counts the
  // expanded rows across the whole tree, including ancestors on earlier pages.
  return function SpanTree({ roots, pagination = 'siblings', complete = true, ...options }) {
    const columns = 3 + Number(Boolean(options.hasService)) + Number(Boolean(options.renderLevel));
    const view = { ...options, columns, complete };
    return pagination === 'visible' ? h(VisiblePages, { roots, view })
      : h(Table, { view }, h(Siblings, { nodes: roots, depth: 0, view }));
  };
}
