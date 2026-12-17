export function createSettingsLauncher({
  ui: { React: { createElement: h, useEffect, useState }, IconSettingsOutlineMedium, InfoIcon, Tooltip, Menu },
  icons: { IconDatabaseOutlineRegular, IconShieldOutlineRegular, IconRemoteConnectionOutlineRegular, IconChevronUpOutlineRegular },
  window = globalThis.window
}) {
  const shortcuts = [
    ['models', IconDatabaseOutlineRegular],
    ['agentkit-cloud-credentials', IconShieldOutlineRegular],
    ['remote-connection', IconRemoteConnectionOutlineRegular],
    ['agentkit-studio-mobile-remote', IconRemoteConnectionOutlineRegular],
  ];

  function StudioSettingsLauncher({ wide, settingsOpen, settingsShortcut, openSettings, openOnboarding, getSections, t }) {
    const label = t('trigger');
    const [expanded, setExpanded] = useState(false);
    const open = expanded && !settingsOpen;
    useEffect(() => { if (settingsOpen) setExpanded(false); }, [settingsOpen]);
    useEffect(() => {
      const show = event => {
        setExpanded(false);
        if (['models', 'agentkit-cloud-credentials'].includes(event?.detail)) openSettings?.(event.detail);
        else openSettings?.();
      };
      const guide = () => {
        setExpanded(false);
        openOnboarding?.('agentkit-studio-credential');
      };
      window.addEventListener('agentkit-studio:open-settings', show);
      window.addEventListener('agentkit-studio:credential-onboarding', guide);
      return () => {
        window.removeEventListener('agentkit-studio:open-settings', show);
        window.removeEventListener('agentkit-studio:credential-onboarding', guide);
      };
    }, [openSettings, openOnboarding]);

    // Only offer sections provided by the current Host. Web and Desktop own different remote pages.
    const items = [];
    if (open) {
      const sections = getSections();
      for (const [id, Icon] of shortcuts) {
        const section = sections.find(item => item.id === id);
        if (!section) continue;
        const title = typeof section.label === 'function' ? section.label() : section.label;
        if (title) items.push({ id, label: title, icon: h(Icon, { size: 15 }) });
      }
      if (items.length) items.push({ type: 'separator', id: 'divider' });
      if (sections.some(section => section.id === 'agentkit-about')) items.push({
        id: 'agentkit-about', label: label === 'Settings' ? 'About AgentKit Studio' : '关于 AgentKit Studio',
        icon: h(InfoIcon, { size: 15 }),
      });
      items.push({
        id: 'all', label: ({ 设置: '全部设置', Settings: 'All settings' })[label] ?? label,
        icon: h(IconSettingsOutlineMedium, { size: 15 }), shortcut: settingsShortcut,
      });
    }
    return h(Menu, {
      open, side: 'top', align: 'start', portal: true, minWidthFromAnchor: true, autoFocus: true, className: 'agentkit-settings-anchor',
      listClassName: 'agentkit-settings-menu', items,
      onClose: () => setExpanded(false),
      onSelect: id => {
        setExpanded(false);
        if (id === 'all') openSettings();
        else openSettings(id);
      },
      anchor: h(Tooltip, { disabled: open || settingsOpen || wide, label, shortcutKeys: settingsShortcut?.keys },
        h('button', {
          type: 'button', className: 'agentkit-settings-launcher', 'data-wide': wide,
          'aria-label': label, 'aria-keyshortcuts': settingsShortcut?.aria, 'aria-haspopup': 'menu', 'aria-expanded': open, onClick: () => setExpanded(value => !value),
        }, h(IconSettingsOutlineMedium, { size: wide ? 16 : 18 }), wide && h('span', null, label),
        wide && h(IconChevronUpOutlineRegular, { size: 14, 'aria-hidden': true }))),
    });
  }
  return StudioSettingsLauncher;
}
