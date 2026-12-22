import { chatIcon } from './chat-icon.mjs';

// Compact controls follow the workbench's type, color and menu conventions.
const paths = {
  clock: 'M12 7v5l3 2M21 12a9 9 0 1 1-9-9 9 9 0 0 1 9 9Z',
  play: 'M6 5.6a1 1 0 0 1 1.5-.9l11 6.4a1 1 0 0 1 0 1.8l-11 6.4a1 1 0 0 1-1.5-.9Z',
  down: 'm6 9 6 6 6-6',
  search: 'M17.5 10.5a7 7 0 1 1-14 0 7 7 0 0 1 14 0ZM16 16l5 5',
  board: 'M3 5h18v14H3zM9 5v14M15 5v14',
  list: 'M8 5h13M8 12h13M8 19h13M3 5h.5M3 12h.5M3 19h.5',
  add: 'M5 12h14M12 5v14',
  more: 'M5 12h.1M12 12h.1M19 12h.1',
  succeeded: 'm5 12 4.5 4.5L19 7',
  failed: 'm6 6 12 12M6 18 18 6',
  chat: 'M4 4h16a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-9l-5 4v-4H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1ZM7 9h10M7 13h6',
  next: 'M6 18 18 6M7 6h11v11',
};

export function scheduleIcon(h, name, size = 16) {
  if (name === 'chat') return chatIcon(h, size);
  return h('svg', { 'aria-hidden': true, viewBox: '0 0 24 24', width: size, height: size,
    fill: 'none', stroke: 'currentColor', strokeWidth: name === 'more' ? 3.5 : 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' },
  h('path', { d: paths[name] }));
}

export function scheduleTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const pad = n => String(n).padStart(2, '0');
  const prefix = date.getFullYear() !== now.getFullYear() ? date.getFullYear() + '/' : '';
  const day = date.toDateString() === now.toDateString() ? '今天' : prefix + (date.getMonth() + 1) + '/' + date.getDate();
  return day + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds());
}

export function scheduleToolbar(h, { section, setSection, count, query, setQuery, viewMode, setViewMode }) {
  return h('div', { className: 'ak-schedule-bar' },
    h('div', { className: 'ak-schedule-views', role: 'group', 'aria-label': '自动化视图' },
      h('button', { type: 'button', 'aria-pressed': section === 'tasks', onClick: () => setSection('tasks') },
        '全部任务', h('span', null, count)),
      h('button', { type: 'button', 'aria-pressed': section === 'history', onClick: () => setSection('history') }, '执行记录')),
    h('div', { className: 'ak-schedule-tools' },
      h('label', { className: 'ak-schedule-search' }, scheduleIcon(h, 'search'),
        h('input', { type: 'search', value: query, onChange: event => setQuery(event.target.value),
          placeholder: '搜索任务或提示词', 'aria-label': '搜索自动化' })),
      section === 'tasks' && h('div', { className: 'ak-schedule-modes', role: 'group', 'aria-label': '任务布局' },
        ['list', 'board'].map(mode => {
          const title = mode === 'list' ? '列表视图' : '看板视图';
          return h('button', { key: mode, type: 'button', 'aria-label': title, title,
            'aria-pressed': viewMode === mode, onClick: () => setViewMode(mode) }, scheduleIcon(h, mode));
        }))));
}

export function scheduleCard({ h, Menu, MenuItemButton, task, status, label, latest, frequency, notice, busy, active, history,
  menuOpen, setMenuOpen, onDetail, onHistory, onRun, onEdit, onDelete, toggle }) {
  const name = task.displayName || task.taskId;
  const prompt = task.command?.payload?.content;
  const next = task.enabled && task.nextRunAt;
  const last = latest?.completedAt || latest?.startedAt || latest?.scheduledFor;
  const state = latest?.state ?? latest?.status;
  const menu = h(Menu, { open: menuOpen, portal: true, align: 'end', listClassName: 'studio-menu ak-schedule-menu',
    onClose: () => setMenuOpen(false), anchor: h('button', { type: 'button', className: 'ak-schedule-more',
      title: '更多操作', 'aria-label': '更多操作 ' + name, 'aria-haspopup': 'menu', 'aria-expanded': menuOpen,
      onClick: () => setMenuOpen(!menuOpen) }, scheduleIcon(h, 'more', 18)) },
    [['详情', onDetail], ['编辑', onEdit], ['删除', onDelete]].map(([text, action]) =>
      h(MenuItemButton, { key: text, onSelect: () => { setMenuOpen(false); action(); } },
        h('span', { className: text === '删除' ? 'ak-schedule-delete' : undefined }, text))));
  return h('section', { key: task.taskId, className: 'studio-task-row ak-schedule-card', 'aria-label': name },
    h('div', { className: 'ak-schedule-head' },
      h('span', { className: 'ak-schedule-clock' }, scheduleIcon(h, 'clock', 20)),
      h('div', { className: 'ak-schedule-title' },
        h('button', { type: 'button', title: '查看任务详情', onClick: onDetail }, name),
        h('span', { 'data-state': status, className: 'ak-schedule-label' }, label)),
      h('div', { className: 'ak-schedule-controls' },
        h('button', { type: 'button', className: 'ak-schedule-run', onClick: onRun, disabled: busy || task.enabled === false },
          scheduleIcon(h, 'play', 15), busy ? '提交中…' : '执行一次'),
        h('button', { type: 'button', role: 'switch', 'aria-checked': task.enabled !== false, 'aria-label': '启用自动化 ' + name,
          title: task.enabled === false ? '启用任务' : '暂停任务', className: 'studio-task-switch', onClick: toggle, disabled: busy }), menu),
      prompt && h('p', { className: 'ak-schedule-prompt', title: prompt }, prompt)),
    notice,
    h('div', { className: 'ak-schedule-foot' },
      h('span', null, frequency),
      h('span', { className: 'ak-schedule-due' }, next ? '下次执行 ' + scheduleTime(next)
        : last ? '最近执行 ' + scheduleTime(last) : '未安排下一次执行'),
      !active && ['succeeded', 'completed'].includes(state) && h('span', { className: 'ak-schedule-last' }, '上次成功'),
      h('button', { type: 'button', onClick: onHistory, 'aria-expanded': active },
        active ? '收起记录' : '执行记录', scheduleIcon(h, 'down', 14))),
    active && h('div', { className: 'studio-task-history' }, history));
}
