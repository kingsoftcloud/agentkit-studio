import { createFormKit } from './form-kit.mjs';
import { chatIcon } from './chat-icon.mjs';

const assetPath = '/agentkit/assets/agent-workbench/';
const layers = {
  add: ['add', 'add-cross'],
  refresh: ['refresh-top', 'refresh-bottom'],
  edit: ['edit-box', 'edit-stroke'],
  'status-filter': ['status-filter', 'filter-chevron'],
};

export function agentIcon(h, name) {
  if (name === 'chat') {
    return h('span', { className: 'ak-agent-icon', 'data-icon': name, 'aria-hidden': true }, chatIcon(h, 16));
  }
  if (name === 'back') {
    return h('span', { className: 'ak-agent-icon', 'data-icon': name, 'aria-hidden': true },
      h('svg', { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' },
        h('path', { d: 'M19 12H5' }),
        h('path', { d: 'm12 19-7-7 7-7' })));
  }
  return h('span', { className: 'ak-agent-icon', 'data-icon': name, 'aria-hidden': true },
    (layers[name] || [name]).map(layer => h('img', { key: layer, src: assetPath + layer + '.svg', alt: '', draggable: false })));
}

export function agentStatus(h, [label, tone], title) {
  return h('span', { className: 'ak-workbench-status', 'data-tone': tone, title },
    tone === 'loading' || tone === 'run' ? agentIcon(h, 'loading') : h('i', { className: 'ak-agent-status-dot', 'aria-hidden': true }), label);
}

export function createAgentTableControls(ui) {
  const { React: { createElement: h } } = ui;
  const { Button, Input, Select } = createFormKit(ui);

  function SearchField({ label, placeholder, value, onChange, submitLabel }) {
    return h(submitLabel ? 'div' : 'label', { className: 'ak-agent-search-box' },
      Input({ type: 'search', className: 'ak-agent-search', value, onChange, placeholder, 'aria-label': label }),
      submitLabel ? Button({ type: 'submit', variant: 'ghost', 'aria-label': submitLabel, title: submitLabel }, agentIcon(h, 'search'))
        : agentIcon(h, 'search'));
  }

  function Search({ refreshLabel, busy, onRefresh, ...field }) {
    return h('div', { className: 'ak-agent-tools' }, SearchField(field),
      Refresh({ label: refreshLabel, disabled: busy, onClick: onRefresh }));
  }

  function Refresh({ label, disabled, onClick }) {
    return Button({ className: 'ak-agent-refresh studio-refresh-control', variant: 'ghost', 'aria-label': label, title: label, disabled, onClick },
      agentIcon(h, 'refresh'));
  }

  function Table({ label, regionLabel = label + '表格滚动区域', columns, rows, rowKey, empty, busy, onRowClick, className = 'studio-tbl' }) {
    return h('div', { className: 'studio-table-scroll ak-workbench-table-scroll', role: 'region', tabIndex: 0, 'aria-label': regionLabel },
      h('table', { className, 'aria-label': label },
        h('thead', null, h('tr', null, columns.map(([name, , { hint, control, ascending } = {}]) =>
          h('th', { key: name, scope: 'col', title: hint, 'aria-sort': ascending == null ? undefined : ascending ? 'ascending' : 'descending' },
            h('div', { className: 'ak-agent-column-heading' }, name, control))))),
        h('tbody', { 'aria-busy': busy }, rows.length ? rows.map(row => h('tr', {
          key: rowKey(row), onClick: onRowClick && (event => {
            if (!event.target.closest('button, a, input, select, textarea') && !event.currentTarget.ownerDocument.getSelection()?.toString()) onRowClick(row);
          }),
        },
          columns.map(([name, cell]) => h('td', { key: name }, cell(row)))))
          : h('tr', null, h('td', { className: 'ak-agent-table-empty', colSpan: columns.length }, empty)))));
  }

  function Filter({ label, value, options, onChange }) {
    return h('label', { className: 'ak-agent-table-filter', 'data-active': value !== 'all' || undefined },
      agentIcon(h, 'status-filter'), h('select', { value, onChange, 'aria-label': label, title: label },
        options.map(([id, name]) => h('option', { key: id, value: id }, name))));
  }

  function Sort({ label, ascending, onClick }) {
    return Button({ size: 'sm', variant: 'ghost', className: 'ak-agent-table-sort', 'aria-label': label, 'data-ascending': ascending, onClick },
      agentIcon(h, 'sort'));
  }

  function Pager({ page, pageSize, total, onChange, onSizeChange, label = '记录' }) {
    const last = Math.max(1, Math.ceil(total / pageSize));
    const firstInnerPage = Math.min(last - 4, Math.max(2, page - 1));
    const pages = last <= 7 ? Array.from({ length: last }, (_, i) => i + 1)
      : [1, ...Array.from({ length: 4 }, (_, i) => firstInnerPage + i), last];
    const go = value => { if (Number.isInteger(value) && value >= 1 && value <= last) onChange(value); };
    const relative = (step, description) => Button({ variant: 'ghost', size: 'sm', className: 'ak-agent-page-arrow',
      'data-direction': step > 0 ? 'next' : 'previous', 'aria-label': `${label} ${description}`,
      disabled: page + step < 1 || page + step > last, onClick: () => go(page + step) }, agentIcon(h, 'pager-chevron'));
    return h('div', { className: 'studio-list-footer ak-agent-directory-pager', 'data-studio-pager': 'true' },
      h('span', null, `共 ${total} 条`),
      h('div', null,
        relative(-1, '上一页'),
        pages.map((value, i) => h('span', { key: value, className: 'ak-agent-page-option' },
          i > 0 && value - pages[i - 1] > 1 ? h('span', { 'aria-hidden': true }, '…') : null,
          Button({ size: 'sm', 'aria-label': `第 ${value} 页`, 'aria-current': value === page ? 'page' : undefined, onClick: () => go(value) }, value))),
        relative(1, '下一页'),
        Select({ className: 'ak-agent-page-size', 'aria-label': '每页显示数量', value: String(pageSize),
          onChange: event => onSizeChange(Number(event.target.value)) },
        [10, 20, 50].map(size => h('option', { key: size, value: size }, `${size} 条 / 页`))),
        last > 1 ? h('form', { className: 'ak-agent-page-jump', onSubmit: event => {
          event.preventDefault();
          go(event.currentTarget.elements.pageNumber.valueAsNumber);
        } }, h('label', null, '前往', h('input', { key: page, type: 'number', name: 'pageNumber', 'aria-label': '前往页码',
          className: 'af-input', min: 1, max: last, defaultValue: page, required: true }))) : null));
  }

  return { Table, Refresh, SearchField, Search, Filter, Sort, Pager };
}
