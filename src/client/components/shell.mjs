import { BRAND as DEFAULT_BRAND, PANELS as DEFAULT_PANELS } from '../theme.mjs';

export function createStudioShell({
  ui: { React: { createElement: h, useEffect, useState, useRef }, Pill, StudioAgentHub, DomainPage, OperationsWorkspace, AutomationPage, OverviewPage, ResourcesPage, StudioTemplateSquare, BRAND = DEFAULT_BRAND, PANELS = DEFAULT_PANELS },
  hostRemote, documentEffects
}) {
  function HostStatusPill() {
    const [status, setStatus] = useState('loading');
    useEffect(() => {
      let alive = true;
      const probe = async () => {
        try {
          const result = await hostRemote.health();
          if (alive && result?.status === 'ok') { setStatus('ready'); return; }
        } catch { /* The session exchange can race on the first panel mount. */ }
        try {
          const result = await hostRemote.bootstrap();
          if (alive) setStatus(result?.workspaceReady === false ? 'error' : 'ready');
        } catch {
          if (alive) setStatus('error');
        }
      };
      void probe();
      return () => { alive = false; };
    }, []);
    return h('span', { className: 'studio-host-status' },
      h('span', { 'aria-hidden': 'true', className: 'studio-status-dot', style: { background: status === 'ready' ? 'var(--dsw-alias-state-success-primary, #36865a)' : 'var(--dsw-alias-state-warn-primary, #946200)' } }),
      status === 'ready' ? 'Host 已连接' : status === 'loading' ? '读取 Host' : 'Host 待接入');
  }

  function StudioShell({ scheduleRemote, dshModel, page = 'overview', onNavigate, initialEntry, action }) {
    // All Studio panels share the same title band within the Host's chrome.
    useEffect(() => documentEffects?.installMacWindowDragStrip?.(), []);
    const activeNav = PANELS.find(item => item.page === page) || PANELS[0];
    const library = page === 'resource-hub';
    const frame = useRef(null);
    const [discover, setDiscover] = useState(initialEntry?.discover);
    const [managed, setManaged] = useState({ kind: initialEntry?.kind, source: 'all' });
    useEffect(() => { if (library && frame.current) frame.current.scrollTop = 0; }, [discover, library]);
    const showManaged = kind => {
      if (kind === 'skill' || kind === 'mcp') setManaged({ kind, source: 'local' });
      setDiscover(undefined);
    };
    const content = {
      overview: [OverviewPage, { onNavigate }],
      agents: [StudioAgentHub, { onNavigate, dshModel, initialView: initialEntry?.kind }],
      'resource-hub': discover
        ? [StudioTemplateSquare, { initialKind: discover, dshModel, onManage: showManaged, onNavigate }]
        : [ResourcesPage, { initialKind: managed.kind, initialSource: managed.source,
          onSelection: setManaged, onDiscover: setDiscover }],
      schedules: [AutomationPage, { scheduleRemote, legacyLocalOnly: true }],
      operations: [OperationsWorkspace],
    }[page] || [DomainPage, { page }];
    return h('div', {
      'data-agentkit-studio': 'product-application',
      'data-studio-page-frame': true,
      'data-studio-page': page,
      'data-library-view': library ? (discover ? 'discover' : 'manage') : undefined,
      ref: frame,
      style: { height: '100%', minHeight: 0, minWidth: 0, overflow: 'auto', background: 'var(--dsw-alias-bg-base, #ffffff)', color: BRAND.ink, fontFamily: 'inherit' },
    },
    h('main', { 'data-studio-shell-main': 'true', className: 'studio-page', style: { width: '100%', minWidth: 0, boxSizing: 'border-box', maxWidth: 'var(--studio-page-max-width, 960px)', margin: '0 auto', padding: '0 var(--studio-page-inline-padding, clamp(24px, 4vw, 48px)) var(--studio-page-bottom-padding, 48px)' } },
      page !== 'agents' && h('header', { 'data-studio-header': 'true', style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 'var(--studio-page-header-gap, 16px)', marginBottom: 'var(--studio-page-header-bottom, 24px)' } },
        library ? h('nav', { 'aria-label': '资源库视图', className: 'ak-library-switch' },
          h('button', { type: 'button', 'aria-pressed': !discover, onClick: () => showManaged() }, '我的资源'),
          h('button', { type: 'button', 'aria-pressed': !!discover, onClick: () => setDiscover('all') }, '发现'))
          : h('div', null,
          h('h1', { style: { color: BRAND.ink, margin: 0, fontSize: 'var(--studio-page-title-size, 20px)', lineHeight: 'var(--studio-page-title-line-height, 28px)', fontWeight: 500 } }, activeNav.label)),
        h('div', { className: 'studio-page-actions' }, page !== 'overview' && h(HostStatusPill), action || null)),
      h(...content)));
  }

  function StudioPanelIcon({ size, active, glyph, panelId }) {
    const icons = {
      'studio-overview': ['ak-iconfont-kpc', 'k-icon-home'],
      'studio-agents': ['ak-iconfont-starflow', 'k-icon-agentdevelopmentplatform'],
      'studio-resources': ['ak-iconfont-starflow', 'k-icon-resouremanagement'],
      'studio-operations': ['ak-iconfont-starflow', 'k-icon-agentengine'],
    };
    const [fontClass, iconClass] = icons[panelId] || ['ak-iconfont-kpc', 'k-icon-home'];
    return h('span', {
      'aria-hidden': 'true',
      'data-studio-panel-id': panelId || undefined,
      style: { display: 'inline-grid', placeItems: 'center', width: String(size) + 'px', height: String(size) + 'px', borderRadius: '5px', color: active ? BRAND.accentStrong : 'currentColor', background: active ? BRAND.accentSoft : 'transparent', fontSize: size >= 18 ? '16px' : '14px', fontWeight: 700 },
    }, h('span', { className: `ak-iconfont ${fontClass} ${iconClass}`, style: { width: '100%', height: '100%', fontSize: size >= 18 ? '16px' : '14px' } }));
  }

  function SettingsRow({ label, value, detail, tone = 'neutral' }) {
    return h('div', {
      'data-studio-settings-row': true,
      className: 'studio-srow',
    },
    h('div', null,
      h('div', { className: 'agentkit-check-label' }, label),
      detail && h('div', { className: 'agentkit-form-note' }, detail)),
    h('span', { 'data-tone': tone }, value));
  }
  return { HostStatusPill, StudioShell, StudioPanelIcon, SettingsRow };
}
