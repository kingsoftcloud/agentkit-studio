// DSH 0.4 lists connectors under My plugins. Older Hosts expose a separate tab.
export function createDshConnectorLinks({ slots, layout }, { createElement: h, useSyncExternalStore }) {
  const has = (slot, id) => slots.entries(slot).some(entry => entry.options.id === id);
  const sections = listen => slots.subscribe('plugins.section.detail', listen);
  const tabs = listen => slots.subscribe('plugins.tab', listen);
  const panels = listen => slots.subscribe('sidebar.panellist', listen);
  return function DshConnectorLinks() {
    const section = useSyncExternalStore(sections, () => slots.entries('plugins.section.detail').some(entry => entry.options.key === 'connectors'));
    const tab = useSyncExternalStore(tabs, () => has('plugins.tab', 'connectors'));
    const im = useSyncExternalStore(panels, () => has('sidebar.panellist', 'im-bots'));
    return h('div', { className: 'rl-hint' },
      h('span', null, '这里的 MCP 可绑定到 Studio 智能体。', section ? '本机连接器在「插件 → 我的 → 连接器」中管理。' : tab && '本机连接器在「插件 → 连接器」中管理。'),
      (section || tab) && h('button', { type: 'button', onClick: () => layout.selectPanel('plugins') }, '打开插件页 ↗'),
      im && h('button', { type: 'button', onClick: () => layout.selectPanel('im-bots') }, '管理 IM 机器人 ↗'));
  };
}
