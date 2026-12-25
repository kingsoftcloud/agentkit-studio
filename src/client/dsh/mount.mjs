import { isStudioPreset } from './agent-model-scope.mjs';
import { createTemplateCacheRow } from './template-cache-row.mjs';
import { installSessionLocations } from './session-location.mjs';
import { selectCloudPermissionPresentation } from './cloud-permission.mjs';
import { codexToolDefinition } from './codex-tool.mjs';
import { mountA2aObservation } from './a2a-observation.mjs';
import { HARNESS_SERVICE_PRESET_SUFFIX } from '../../harness-service-preset.mjs';
import { DEFAULT_KSYUN_BASE_URL, DEFAULT_KSYUN_MODEL, DSH_MODEL_SETTINGS_NS, DSH_MODEL_CREDENTIAL, modelCredentialName } from './model-bridge.mjs';
import { createNativeSessionBinding, selectSessionModel } from './session-entry.mjs';
import { registerPanelNavigation } from './panel-navigation.mjs';
import { installBridgeStartupNotice } from './startup-notice.mjs';
import { installProductCopy } from '../../product-copy.mjs';
import { installNativeToolViews } from './native-tool-view.mjs';
import { installTaskTimeline } from './task-timeline.mjs';
import { installPromptPrediction } from './prompt-prediction.mjs';
import { createTurnWaitStatus } from './turn-wait-status.mjs';
import { installModelLabel } from './model-label.mjs';
import { routeMindOverview } from '../pages/routemind-detail.mjs';
import { createKsxcVisibility } from './ksxc-visibility.mjs';
import { installMobileRemoteSettings } from './mobile-remote-settings.mjs';
import { installAgentShortcuts } from './agent-shortcuts.mjs';
import { mountTurnExecutionView } from './turn-execution-view.mjs';
import { createModelEditor } from './model-editor.mjs';
import { createModelsPage } from '../pages/models.mjs';

export function mountStudio(ctx, app) {
  const { ui, authoring, connectionOwner, hostRemote, actions, documentEffects, createDshModelBridge, writeConversationAgent, window, CustomEvent } = app;
  const { React, BRAND, PANELS, StudioMark, StudioWordmark, AgentContextSelector, CloudPermissionPresentation, CloudSessionStatus, CodexPluginMarketItem, StarHarnessItem, CredentialOnboarding, ModelSettingsSection, StudioShell, StudioPanelIcon, StudioSettingsLauncher } = ui;
  const { createElement: h } = React;
  const mobileRemoteHostOrigin = window.__AGENTKIT_STUDIO__?.mobileRemoteHostOrigin;
  const pairedMobileView = Boolean(mobileRemoteHostOrigin && window.location?.origin === mobileRemoteHostOrigin);
  const studioPresets = !pairedMobileView && !ui.agentPresetsUnavailable;
  installNativeToolViews(ctx, React);
  const onPresetAdmitted = installTaskTimeline(ctx, { ui, hostRemote }, ui.installHarnessTimeline);
  installPromptPrediction(ctx, { React, h, window });
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register(
    { name: 'conversation.input.dock', id: 'agentkit-studio-turn-wait', order: 90 }, createTurnWaitStatus(React),
  ));
  installModelLabel(ctx, { React, ReactDOM: ui.ReactDOM, Tag: ui.Tag, hostRemote, window, pairedMobileView });
  const { adoptProductDocumentTitle, adoptProductDocumentBrand, installResponsiveStyles, installStudioFormStyles, installWindowDragRegion } = documentEffects;
  const { openAgentAuthoring } = authoring;
  ctx.effect(() => () => app.dispose(), 'agentkit-studio:application-owner');
  ctx.inject(['locale'], copyCtx => {
    copyCtx.effect(() => installProductCopy(copyCtx.locale), 'agentkit-studio:product-copy');
  });

  ctx.effect(() => authoring.mount(), 'agentkit-studio:authoring-owner');
  ctx.uiConversation.events.register(codexToolDefinition);
  ctx.effect(() => mountA2aObservation(ctx, { React }).dispose, 'agentkit-studio: A2A observation view');
  ctx.effect(() => mountTurnExecutionView(ctx, React), 'agentkit-studio: turn execution details');
  // The conversation presentation slot owns Native turns as a whole. Adding
  // an engine-event iframe here renders a second process view inside DSH's
  // default transcript (and repeats its status, usage and error surfaces).
  // Settings owns first-run coordination. Registering here makes the
  // guide visible in the real DSH onboarding path and gives the shell a
  // stable entry it can reopen after the user chose “later”.
  if (!pairedMobileView) {
    ctx.slots.inject('settings.onboarding', () => ctx.slots.register({
      name: 'settings.onboarding', id: 'agentkit-studio-credential', order: 20,
    }, props => h(CredentialOnboarding, { ...props, dshModel: createDshModelBridge(ctx) })));
  }
  ctx.effect(() => {
    const release = connectionOwner.bind(ctx.connection);
    // The Host can connect after the guide mounted: notify it to re-check so a
    // first run does not stay on the connecting state.
    window.dispatchEvent(new CustomEvent('agentkit-studio:credential-recheck'));
    return release;
  }, 'agentkit-studio:remote-connection');
  if (!pairedMobileView && typeof hostRemote.mobileRemoteStatus === 'function') {
    installMobileRemoteSettings(ctx, { React, Switch: ui.Switch, hostRemote, window });
  }
  ctx.on('connection/reset', () => { window.dispatchEvent(new CustomEvent('agentkit-studio:credential-recheck')); window.dispatchEvent(new CustomEvent('agentkit-studio:connection-reset')); });
  // DSH owns the single global plugin center: its own 已安装 / 发现 tabs are the
  // market, so Studio contributes no market row of its own. Codex stays an
  // official plugin item through the same public plugin-manager slot.
  ctx.slots.inject('plugins.item', () => ctx.slots.register({
    name: 'plugins.item', id: 'agentkit-codex-plugin-market', order: 90, label: 'Codex 插件',
  }, props => h(CodexPluginMarketItem, props)));
  ctx.slots.inject('plugins.item', () => ctx.slots.register({
    name: 'plugins.item', id: 'agentkit-star-harness', order: 91, label: 'StarOrigin Harness',
  }, props => h(StarHarnessItem, props)));
  ctx.slots.inject('plugins.item.detail', () => ctx.slots.register({
    name: 'plugins.item.detail', key: 'agentkit-star-harness',
  }, props => h(StarHarnessItem, { ...props, view: 'page' })));
  ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
    name: 'plugins.bundle.config', key: 'routemind-studio',
  }, () => routeMindOverview(h, window.document)));
  ctx.effect(() => {
    const open = () => ctx.layout?.selectPanel?.('plugins');
    window.addEventListener('agentkit-studio:open-plugin-center', open);
    return () => window.removeEventListener('agentkit-studio:open-plugin-center', open);
  }, 'agentkit-studio:plugin-center-navigation');
  // Schedule is a capability, not a hard requirement for the fixed
  // dsh-v0.2.2-rc.1 host. Older profiles can still expose the Studio
  // product surface and all model/agent/resource surfaces while the automation
  // panel reports that its host service is unavailable.
  // `remote.schedule` is optional across pinned DSH hosts. Cordis proxies
  // reject reading an undeclared property, so keep the optional remote
  // behind the explicit host capability boundary instead of probing it.
  const scheduleRemote = null;
  const encodedAgentId = value => encodeURIComponent(String(value))
    .replace(/%/g, '_').replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 180) || 'unknown';
  const presetIdForAgent = agent => {
    const id = String(agent?.metadata?.id || agent?.id || '').trim();
    const revision = Number(agent?.metadata?.revision || agent?.revision || 1) || 1;
    return id ? `agentkit-studio-agent-${encodedAgentId(id)}-r${revision}` : '';
  };
  // The official DSH preset picker calls the public agentPresets Remote
  // directly, so the Studio selector cannot be the only place that
  // applies an Agent's model and permission defaults. Observe the same
  // public selection event and project the Agent binding onto the blank
  // Session after DSH has accepted the preset.
  const applying = new Map();
  const applyNativeAgentDefaults = async (sessionId, selectedPreset) => {
    applying.delete(sessionId);
    if (app.closed() || !isStudioPreset(selectedPreset)) return;
    const token = {};
    applying.set(sessionId, token);
    const superseded = () => app.closed() || applying.get(sessionId) !== token;
    try {
      const roster = await hostRemote.agents();
      if (superseded()) return;
      const session = ctx.sessions?.list?.getSnapshot?.().byId?.[sessionId];
      const presetId = String(selectedPreset || session?.projectionValues?.agentPreset || '');
      const agent = (roster?.items || []).find(item => {
        const base = presetIdForAgent(item);
        return base && (base === presetId || base + HARNESS_SERVICE_PRESET_SUFFIX === presetId);
      });
      if (!agent) return;
      const agentId = String(agent?.metadata?.id || agent?.id || '').trim();
      const admission = await hostRemote.ensureDshPreset(agentId, '', presetId, session?.cwd ?? null);
      if (superseded()) return;
      onPresetAdmitted?.(sessionId, admission);
      if (admission.modelSelection) {
        const selected = await selectSessionModel(ctx.remote, { sessionId, ...admission.modelSelection, saveDefault: false });
        if (superseded()) return;
        if (!selected?.ok) console.warn('[agentkit-studio] Agent model selection failed:', selected.error?.message || selected.error);
      }
      const permission = await ctx.remote?.commands?.execute?.(sessionId, '/permission workspace-write', []);
      if (permission && permission.ok === false) console.warn('[agentkit-studio] Agent permission default was not applied:', permission.error?.message || permission.error);
    } catch (error) {
      console.warn('[agentkit-studio] Native Agent session defaults unavailable:', error?.message || error);
    } finally {
      if (applying.get(sessionId) === token) applying.delete(sessionId);
    }
  };
  if (studioPresets) {
    ctx.effect(() => {
      const unsubscribe = ctx.remote.$on?.('agent-preset/selected', (sessionId, selectedPreset) => { void applyNativeAgentDefaults(sessionId, selectedPreset); });
      return () => unsubscribe?.();
    }, 'agentkit-studio:native-agent-session-defaults');
  }
  ctx.effect(() => adoptProductDocumentTitle(), 'agentkit-studio: document title');
  ctx.effect(() => adoptProductDocumentBrand(), 'agentkit-studio: document favicon');
  if (pairedMobileView) {
    ctx.effect(() => {
      const root = window.document.documentElement;
      root.setAttribute('data-agentkit-mobile-remote', '');
      return () => root.removeAttribute('data-agentkit-mobile-remote');
    }, 'agentkit-studio: paired mobile layout');
  }
  ctx.effect(() => installResponsiveStyles(), 'agentkit-studio: responsive layout');
  ctx.effect(() => installStudioFormStyles(), 'agentkit-studio: native forms');
  ctx.effect(() => installBridgeStartupNotice({ window }), 'agentkit-studio: bridge startup notice');
  ctx.effect(() => installWindowDragRegion(), 'agentkit-studio: window drag region');
  ctx.slots.inject('settings.general.group.data.item', () => ctx.slots.register(
    { name: 'settings.general.group.data.item', id: 'agentkit-template-cache', order: 95 }, createTemplateCacheRow(React, hostRemote),
  ));
  // Only the launcher changes. DSH owns the dialog, keyboard shortcut and section registry.
  ctx.slots.inject('settings.launcher', () => ctx.slots.register(
    {
      name: 'settings.launcher', locale: 'settings', priority: -20,
      inject: () => ({ getSections: () => ctx.slots.entries('settings.section').map(entry => entry.options) }),
    }, StudioSettingsLauncher,
  ));
  // DSH owns the official composer and its native session.prompt path.
  // Studio does not inject a sink or bridge into InputHub. The authoring
  // tools registered by the Host let this native conversation create and
  // refine a reviewed Agent draft. A selected no-resource dsh-native
  // Agent is admitted through the public DSH preset Remote. Harness,
  // Codex and resource-bearing revisions add a preset-scoped provider
  // listener; the DSH Session, loop and renderer stay in charge.
  // Replace the official DSH brand row through its public slots. This
  // preserves the frame while giving the product its own identity.
  ctx.slots.inject('sidebar.brand.mark', () => ctx.slots.register(
    { name: 'sidebar.brand.mark' },
    ({ size }) => h('span', { style: { display: 'inline-flex', color: BRAND.accentStrong } }, h(StudioMark, { size: size || 24, title: '' })),
  ));
  ctx.slots.inject('sidebar.brand.name', () => ctx.slots.register(
    { name: 'sidebar.brand.name' },
    () => h('span', { style: { color: BRAND.ink, fontSize: '13px', fontWeight: 600, letterSpacing: '-0.02em' } }, h(StudioWordmark)),
  ));
  // Paired browsers use DSH's own picker and never query the desktop control plane.
  if (!pairedMobileView) {
    ctx.slots.inject('conversation.hero.brand.mark', () => ctx.slots.register(
      { name: 'conversation.hero.brand.mark' },
      () => h('span', { className: 'ak-welcome-mascot-pair', 'aria-hidden': true },
        h('img', { className: 'ak-welcome-mascot ak-welcome-mascot-light', src: '/agentkit/assets/agent-workbench/welcome-mascot.png',
          width: 80, height: 80, alt: '', draggable: false }),
        h('img', { className: 'ak-welcome-mascot ak-welcome-mascot-dark', src: '/agentkit/assets/agent-workbench/welcome-mascot-dark.png',
          width: 80, height: 80, alt: '', draggable: false }),
      ),
    ));
  }
  if (studioPresets) {
    installSessionLocations(ctx, h);
    // Leave the Host's own preset picker intact when Studio cannot bind an agent.
    // The session-scoped hero slot shares its confirmed selection with the heading.
    ctx.slots.inject('conversation.hero.agentPreset', () => ctx.slots.register(
      { name: 'conversation.hero.agentPreset', locale: 'conversation', priority: -20 },
      function Welcome(props) {
        React.useEffect(() => {
          // The Host coalesces reads by session. Start while the composer is
          // empty and leave any failure or retry to the timeline on send.
          if (ui.installHarnessTimeline && props.sessionId)
            void ctx.sessions.refreshProjections?.(props.sessionId).catch(() => {});
        }, [props.sessionId]);
        return h(ui.WelcomeHeading, { ...props, key: props.sessionId });
      },
    ));
    ctx.slots.inject('conversation.input.left', () => ctx.slots.register(
      { name: 'conversation.input.left', id: 'agentkit-studio-welcome-agent', order: -10 },
      props => h(AgentContextSelector, { ...props, studioRemote: ctx.remote, modelDirectories: ctx.get('modelDirectories'), onPresetAdmitted }),
    ));
  }
  ctx.slots.inject('conversation.input.permission.presentation', () => ctx.slots.register({
    name: 'conversation.input.permission.presentation', id: 'agentkit-cloud-permission',
    select: selectCloudPermissionPresentation,
  }, CloudPermissionPresentation));
  // Both session actions load the desktop owner's Agent catalog on mount.
  if (!pairedMobileView) {
    ctx.inject(['conversation'], scope => scope.slots.inject('conversation.session.header.actions', () => scope.slots.register(
      { name: 'conversation.session.header.actions', id: 'agentkit-studio-cloud-status', order: -10 },
      props => h(CloudSessionStatus, { ...props, composerBlocks: scope.conversation.blocks }),
    )));
    const requestNativeSessionStop = sessionId => ctx.remote.session.cancel({ sessionId });
    ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register(
      { name: 'conversation.session.header.actions', id: 'agentkit-studio-native-children', order: -9 },
      props => h(ui.NativeChildPanel, { ...props, requestSessionStop: requestNativeSessionStop }),
    ));
  }

  // Studio's primary surfaces use the DSH panel list. The schedule launcher
  // is owned by DSH, and workspace tools can be reached from Overview.
  // A direct jump can choose an initial tab. Subsequent sidebar visits always
  // use that panel's own default. Keep this transient selection in this view.
  let pendingEntry;
  // Sidebar activations must return the Agents hub to its list even from a
  // deep workbench drill-down. Programmatic jumps carry an entry instead, so
  // they are excluded from the reset for a short settling window.
  let programmaticAgentsNav = 0;
  const navigateStudio = (target, kind) => {
    if (target === 'experts') { target = 'agents'; kind = 'square'; }
    if (target === 'agents') {
      kind = ['teams', 'experts', 'square'].includes(kind) ? kind : 'mine';
      window.dispatchEvent(new CustomEvent('agentkit-studio:agent-view', { detail: kind }));
    }
    const discover = target === 'discover';
    if (discover) target = 'resource-hub';
    const next = PANELS.find(item => item.page === target || item.id === target);
    if (next) {
      if (next.page === 'agents') programmaticAgentsNav = Date.now();
      pendingEntry = { page: next.page, kind: discover ? undefined : kind, discover: discover ? kind || 'all' : undefined };
      ctx.layout.selectPanel(next.id);
    }
  };
  if (!pairedMobileView) installAgentShortcuts(ctx, { window, CustomEvent, actions, navigateStudio });
  // Agents are bound from the Studio Agents page. Admit the preset,
  // create its Session, select it before the first turn, then hand the
  // Session to DSH's own navigation service. This keeps the native
  // composer visible from the first frame and makes binding an explicit
  // action rather than a side effect of opening a custom chat page.
  ctx.inject(['uiWorkspace', 'sessions', 'modelDirectories', 'workspaces', 'conversation'], navCtx => {
    const binding = createNativeSessionBinding({ navCtx, remote: ctx.remote, layout: ctx.layout, hostRemote, writeConversationAgent, onPresetAdmitted, actions, isActive: () => !app.closed() });
    const release = actions.registerBinding(binding.bindAgent);
    const releaseSession = actions.registerSessionOpener(sessionId => { if (app.closed()) return; navCtx.uiWorkspace.openSession(sessionId); ctx.layout.selectPanel(null); }, navCtx.sessions.list);
    return () => { binding.dispose(); release(); releaseSession(); };
  });
  ctx.inject(['uiWorkspace', 'sessions', 'conversation'], authoringCtx => {
    authoringCtx.effect(() => {
      let opening = false;
      const openAuthoring = async () => {
        if (opening) return;
        opening = true;
        try { await openAgentAuthoring(authoringCtx); }
        catch (error) {
          if (!app.closed()) actions.confirm({ title: '无法打开创建会话', detail: error?.message || '请稍后重试', confirmLabel: '知道了' });
        } finally { opening = false; }
      };
      window.addEventListener('agentkit-studio:open-authoring', openAuthoring);
      return () => window.removeEventListener('agentkit-studio:open-authoring', openAuthoring);
    }, 'agentkit-studio:authoring-entry');
  });
  const dshModel = createDshModelBridge(ctx);
  if (!pairedMobileView) {
    function StudioPanel({ panel }) {
      const [entry] = React.useState(() => pendingEntry);
      React.useEffect(() => { if (entry === pendingEntry) pendingEntry = undefined; }, [entry]);
      // #23919: selecting 「智能体」 in the sidebar — including a re-click while
      // the panel is already open — tells the Agents hub to fall back to its
      // list. Programmatic navigation is excluded by the settling window.
      React.useEffect(() => {
        if (panel.page !== 'agents' || !ctx.layout?.panelInfo?.subscribe?.()) return;
        return ctx.layout.panelInfo.subscribe(() => {
          const info = ctx.layout.panelInfo.getSnapshot?.();
          const id = String(info?.activePanelId || '');
          // Only a selection into (or a re-click on) the Agents panel resets.
          if (id !== panel.id) return;
          if (Date.now() - programmaticAgentsNav < 500) return;
          window.dispatchEvent(new CustomEvent('agentkit-studio:agent-nav-reset'));
        });
      }, [panel.page]);
      return h(StudioShell, { page: panel.page, onNavigate: navigateStudio, scheduleRemote, dshModel,
        initialEntry: entry?.page === panel.page ? entry : undefined });
    }
    const sidebarPanels = PANELS.filter(panel => !['operations', 'schedules'].includes(panel.page));
    PANELS.forEach(panel => {
      ctx.slots.inject('main', () => ctx.slots.register(
        { name: 'main', key: panel.id },
        () => h(StudioPanel, { key: panel.id, panel }),
      ));
    });
    sidebarPanels.forEach((panel, index) => {
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register(
        { name: 'sidebar.panellist', id: panel.id, order: 1 + index, label: panel.label },
        props => h(StudioPanelIcon, { ...props, glyph: panel.glyph, panelId: panel.id }),
      ));
    });
    registerPanelNavigation(ctx, { window });
  }

  // Import existing Studio models into a new DSH profile once. Subsequent
  // edits, including removing the last provider, belong to native settings.
  let modelSyncInFlight = null;
  const syncModelFromStudioHost = async () => {
    if (app.closed()) return;
    if (modelSyncInFlight) return modelSyncInFlight;
    modelSyncInFlight = (async () => {
      try {
        const document = await dshModel.describe();
        const namespace = document.namespaces?.find(item => item.ns === DSH_MODEL_SETTINGS_NS);
        // Even an empty user provider map is an intentional native settings state.
        if (!namespace) return;
        if (Object.hasOwn(namespace.user || {}, 'providers')) {
          await dshModel.migrateKingsoftCompat(namespace);
          return;
        }
        // Keep the DSH write-only credential reference warm even when the
        // Settings modal has never been opened in this profile.
        await hostRemote.syncModelCredential();
        if (app.closed()) return;
        const settings = await hostRemote.settings();
        if (app.closed()) return;
        if (settings?.modelProfiles?.length && settings.modelProfiles.every(profile => profile.dshProvider)) return;
        if (settings?.configurationSources && !settings.modelConfigured
          && !Object.keys(settings.configurationSources).some(key => key.startsWith('model'))) return;
        const profiles = Array.isArray(settings?.modelProfiles) && settings.modelProfiles.length
          ? settings.modelProfiles.filter(profile => !profile.dshProvider).map((profile, index) => ({ ...profile, credentialName: modelCredentialName(profile, index) }))
          : [{ provider: settings?.modelProvider || 'ksyun', modelName: settings?.modelName || DEFAULT_KSYUN_MODEL, baseUrl: settings?.modelBaseUrl || DEFAULT_KSYUN_BASE_URL, credentialName: DSH_MODEL_CREDENTIAL }];
        const active = profiles.find(profile => profile.enabled !== false && profile.default === true && profile.modelName)
          || profiles.find(profile => profile.enabled !== false && profile.modelName);
        if (!active?.modelName) return;
        await dshModel.applyProfiles({ profiles, keys: {}, initialize: true });
      } catch (reason) {
        // DSH remains usable when the optional Studio Host is offline;
        // the settings surface reports the actionable error on demand.
        console.warn('[agentkit-studio] model sync skipped:', reason?.message || reason);
      } finally {
        modelSyncInFlight = null;
      }
    })();
    return modelSyncInFlight;
  };
  if (!pairedMobileView) {
    void syncModelFromStudioHost();
    ctx.on('connection/reset', () => { void syncModelFromStudioHost(); });
    ctx.slots.inject('settings.section', () => ctx.slots.register({
      name: 'settings.section', id: 'agentkit-cloud-credentials', order: 190, label: '云端凭证',
    }, () => h(ModelSettingsSection, { mode: 'cloud' })));
    const ksxc = createKsxcVisibility({ hostRemote, window, CustomEvent });
    ctx.effect(ksxc.start, 'agentkit-studio: KSXC gateway visibility');
    ctx.slots.inject('settings.general.group.interaction.item', () => ctx.slots.register(
      { name: 'settings.general.group.interaction.item', id: 'agentkit-prompt-prediction', order: 95 }, ui.StudioPromptPrediction,
    ));
    if (window.dshDesktop?.telemetry) ctx.slots.inject('settings.general.group.data.item', () => ctx.slots.register(
      { name: 'settings.general.group.data.item', id: 'agentkit-privacy', order: 96 }, ui.StudioPrivacySettings,
    ));
    ctx.slots.inject('settings.section', () => ctx.slots.register({
      name: 'settings.section', id: 'agentkit-about', order: 1000, label: '关于',
    }, () => h(ui.StudioAbout, { studioPresets })));
    ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
      name: 'settings.section.icon', id: 'agentkit-about',
    }, ({ size }) => h(ui.InfoIcon, { size })));
    if (studioPresets) ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
      name: 'settings.section.icon', id: 'agent-presets', priority: -20,
    }, ui.StudioPresetIcon));
    if (window.dshDesktop?.updates) ctx.slots.inject('settings.general.group.updates.item', () => ctx.slots.register(
      { name: 'settings.general.group.updates.item', id: 'agentkit-update', order: 102 }, ui.StudioUpdate,
    ));
    for (const [id, Icon] of [
      ['agentkit-cloud-credentials', ui.settingsIcons?.IconShieldOutlineRegular],
      ['agentkit-studio-mobile-remote', ui.settingsIcons?.IconRemoteConnectionOutlineRegular],
    ]) {
      if (Icon) ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
        name: 'settings.section.icon', id,
      }, ({ size }) => h(Icon, { size })));
    }
    const ModelsPage = createModelsPage(ui, createModelEditor({ remote: ctx.remote, hostRemote }), window, ksxc);
    ctx.slots.inject('settings.section', () => ctx.slots.register({
      name: 'settings.section', id: 'models', order: 10, label: '模型',
    }, ModelsPage));
  }
}
