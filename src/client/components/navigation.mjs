import { BRAND as DEFAULT_BRAND } from '../theme.mjs';

export function createNavigation({
  ui: { React: { createElement: h }, BRAND = DEFAULT_BRAND },
}) {
  function StudioSubnav({ items, value, onChange, variant, ariaLabel }) {
    if (variant === 'segmented') return h('nav', { 'aria-label': ariaLabel || 'Studio 二级导航', className: 'ak-segmented studio-tabs' },
      items.map(item => h('button', { key: item.id, type: 'button', disabled: item.disabled, onClick: () => onChange(item.id), 'aria-current': value === item.id ? 'page' : undefined }, item.label)));
    return h('nav', {
      'aria-label': ariaLabel || 'Studio 二级导航',
      'data-studio-tabs': 'true',
      'data-studio-drag-region': 'true',
      // DSH only honours its own `[data-window-drag]` hook; the Studio marker
      // alone does not survive the shell's no-drag rules.
      'data-window-drag': 'true',
      className: 'studio-chips',
    }, items.map(item => h('button', {
      key: item.id,
      type: 'button',
      onClick: () => onChange(item.id),
      'aria-current': value === item.id ? 'page' : undefined,
    }, item.label)));
  }

  function StudioPageTabs({ items, value, onChange, ariaLabel, keyboard = false }) {
    return h('nav', {
      'aria-label': ariaLabel || '页面标签',
      'data-studio-tabs': 'true',
      'data-studio-drag-region': 'true',
      // DSH only honours its own `[data-window-drag]` hook; the Studio marker
      // alone does not survive the shell's no-drag rules.
      'data-window-drag': 'true',
      role: 'tablist',
      className: 'studio-tabs',
    }, items.map((item, index) => h('button', {
      key: item.id,
      type: 'button',
      role: 'tab',
      tabIndex: keyboard ? (value === item.id ? 0 : -1) : undefined,
      onKeyDown: keyboard ? event => {
        const count = items.length;
        const next = { ArrowLeft: (index + count - 1) % count, ArrowRight: (index + 1) % count, Home: 0, End: count - 1 }[event.key];
        if (!Number.isInteger(next)) return;
        event.preventDefault();
        onChange(items[next].id);
        event.currentTarget.parentElement.children[next].focus();
      } : undefined,
      'aria-selected': value === item.id,
      onClick: () => onChange(item.id),
    }, item.label)));
  }
  return { StudioSubnav, StudioPageTabs };
}
