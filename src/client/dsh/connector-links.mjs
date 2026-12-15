// RC.2 exposes the plugin list, but no public API to select a contributed tab.
export function createDshConnectorLinks({ slots, layout }, { createElement: h, useSyncExternalStore }) {
  const has = (slot, id) => slots.entries(slot).some(entry => entry.options.id === id);
  const plugins = listen => slots.subscribe('plugins.tab', listen);
  const panels = listen => slots.subscribe('sidebar.panellist', listen);
  return function DshConnectorLinks() {
    const connectors = useSyncExternalStore(plugins, () => has('plugins.tab', 'connectors'));
    const im = useSyncExternalStore(panels, () => has('sidebar.panellist', 'im-bots'));
    return h('div', { className: 'rl-hint' },
      h('span', null, '这里的 MCP 可绑定到 Studio 智能体。', connectors && '本机连接器在「插件 → 连接器」中管理。'),
      connectors && h('button', { type: 'button', onClick: () => layout.selectPanel('plugins') }, '打开插件页 ↗'),
      im && h('button', { type: 'button', onClick: () => layout.selectPanel('im-bots') }, '管理 IM 机器人 ↗'));
  };
}
