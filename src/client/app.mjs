import { createStudioPrimitives } from "./components/primitives.mjs";
import { BRAND, PANELS, ALLOWED_RUNTIME_TYPES, RUNTIME_LABELS } from "./theme.mjs";
import { createProductClient } from "./remote/product-client.mjs";
import { createConfirmation } from "./components/confirmation.mjs";
import { createCredentialOnboarding } from "./pages/credential-onboarding.mjs";
import { createStartChecks } from "./pages/start-checks.mjs";
import { createOverviewPage } from "./pages/overview.mjs";
import { createAgentSelector, createWelcomeHeading } from "./dsh/agent-selector.mjs";
import { createCloudPermissionPresentation } from './dsh/cloud-permission.mjs';
import { createCloudSessionStatus } from "./dsh/cloud-status.mjs";
import { createNativeChildPanel } from "./dsh/native-children.mjs";
import { createNavigation } from "./components/navigation.mjs";
import { createRuntimeCatalogPage } from "./pages/runtime-catalog.mjs";
import { createNativeAuthoringButton } from "./dsh/native-authoring.mjs";
import { createAgentPages } from "./pages/agents.mjs";
import { createPlatformResourcePicker } from "./pages/platform-resource-picker.mjs";
import { createAgentEdit } from "./pages/agent-edit.mjs";
import { createAgentForm } from "./pages/agent-form.mjs";
import { createFormStyles } from "./components/form-styles.mjs";
import { createDomainPage } from "./pages/domain.mjs";
import { createResourceDialog } from "./components/resource-dialog.mjs";
import { createResourceDialogs } from "./components/resource-dialogs.mjs";
import { createResourcePages } from "./pages/resources.mjs";
import { createCodexPluginPages } from "./pages/codex-plugins.mjs";
import { createKsxcSettings } from './pages/ksxc-settings.mjs';
import { createStarHarnessPage } from "./pages/star-harness.mjs";
import { createDeliveryPages } from "./pages/delivery.mjs";
import { DEPLOYMENT_LABELS } from "./state/deployment.mjs";
import { createScheduleDelivery } from "./components/schedule-delivery.mjs";
import { createAutomationPage } from "./pages/automation.mjs";
import { createOperationsWorkspace } from "./pages/operations.mjs";
import { createOperationalComponents } from "./components/operational.mjs";
import { createEvaluationPage } from "./pages/evaluation.mjs";
import { createObservabilityPage } from "./pages/observability.mjs";
import { createChannelsPage } from "./pages/channels.mjs";
import { createStudioShell } from "./components/shell.mjs";
import { createProductDocumentEffects } from "./dsh/product-document.mjs";
import { createModelBridge } from "./dsh/model-bridge.mjs";
import { createModelSettingsSection } from "./pages/model-settings.mjs";
import { createStudioSettingsSection } from "./pages/studio-settings.mjs";
import { createSettingsLauncher } from "./components/settings-launcher.mjs";
import { createConnectionOwner } from "./state/connection.mjs";
import { createConversationAgentState } from "./state/conversation-agent.mjs";
import { createNativeAuthoring } from "./state/native-authoring.mjs";
import { readProductVersions } from "./state/product-versions.mjs";
import { createStudioActions } from "./state/actions.mjs";

import { createExpertPages } from './pages/expert-catalog.mjs';
import { createTemplateSquare } from './pages/template-square.mjs';
import { createStudioTeamPages } from './pages/studio-teams.mjs';
import { createTemplateResourcePages } from './pages/template-resource-library.mjs';

/** Build one presentation graph and one set of owners for each apply(ctx). */
export function createStudioApp({ DshConnectorLinks, React, ReactDOM, primitives, ConversationNodeAssembler, nativeModules, harnessUI, harnessUIDescriptor, harnessUIError }, { window = globalThis.window, document = globalThis.document, CustomEvent = globalThis.CustomEvent, MutationObserver = globalThis.MutationObserver } = {}) {
  let closed = false;

  /** Show only the value just typed; stored credentials are never read back. */
  const { SecretInput, StudioMark, StudioWordmark, Pill, SectionHeading, OperationalPageHeading, OperationalPanel, ContentIntro, Metric, EmptyState, DisabledAction } = createStudioPrimitives({ React, ReactDOM });
  const { inputStyle, buttonStyle, pagerButtonStyle } = createFormStyles(BRAND);
  const ResourceDialog = createResourceDialog({ React, buttonStyle });
  const { IconSettingsOutlineMedium, IconChevronDownOutlineRegular, IconInfoOutlineRegular, Menu, MenuItemButton, Input, Tooltip, Modal, MarkdownText, MarkdownDelegateProvider, DisclosureRow, StateDot, ImageLightbox, FileTypeIcon, Button, Tag } = primitives;
  const ui = { React, ReactDOM, BRAND, PANELS, ALLOWED_RUNTIME_TYPES, RUNTIME_LABELS, DEPLOYMENT_LABELS, SecretInput, StudioMark, StudioWordmark, Pill, SectionHeading, OperationalPageHeading, OperationalPanel, ContentIntro, Metric, EmptyState, DisabledAction, inputStyle, buttonStyle, pagerButtonStyle, ResourceDialog, IconSettingsOutlineMedium, IconChevronDownOutlineRegular, InfoIcon: IconInfoOutlineRegular, Menu, MenuItemButton, Input, Tooltip, Modal, MarkdownText, MarkdownDelegateProvider, DisclosureRow, StateDot, ImageLightbox, FileTypeIcon, Button, Tag };
  const { STUDIO_VERSION, STUDIO_PLUGIN_VERSION, DSH_VERSION } = readProductVersions(window.__AGENTKIT_STUDIO__);
  const connectionOwner = createConnectionOwner();
  const hostRemote = createProductClient(connectionOwner.connection, { window });
  const { readConversationAgent, readConversationAgentName, writeConversationAgent } = createConversationAgentState({ events: window, storage: () => window.localStorage, createEvent: (type, detail) => new CustomEvent(type, { detail }) });

  const confirmation = createConfirmation({ document });
  const actions = createStudioActions({ confirm: confirmation.confirm });
  const authoring = createNativeAuthoring({ writeConversationAgent, events: window, createEvent: type => new CustomEvent(type) });
  const NativeAuthoringButton = createNativeAuthoringButton({ React, authoring, MenuItemButton });
  ui.NativeAuthoringButton = NativeAuthoringButton;
  const PlatformResourcePicker = createPlatformResourcePicker({ ui, hostRemote, window });
  ui.PlatformResourcePicker = PlatformResourcePicker;
  const AgentCreatePage = createAgentForm({ ui, hostRemote, actions, window });
  ui.AgentCreatePage = AgentCreatePage;
  const AgentEditPage = createAgentEdit({ ui, hostRemote });
  ui.AgentEditPage = AgentEditPage;
  Object.assign(ui, createNavigation({ ui }));
  Object.assign(ui, createOperationalComponents({ ui }));
  ui.StartChecks = createStartChecks({ ui, hostRemote, window, CustomEvent });
  ui.agentPresetsUnavailable = window.__AGENTKIT_STUDIO__?.hostCompatibility?.features?.['agent-presets']?.available === false;
  ui.OverviewPage = createOverviewPage({ ui, hostRemote, actions, window, CustomEvent });
  ui.WelcomeHeading = createWelcomeHeading({ React, window, readConversationAgentName });
  ui.AgentContextSelector = createAgentSelector({ ui, hostRemote, readConversationAgent, writeConversationAgent });
  ui.CloudPermissionPresentation = createCloudPermissionPresentation({ ui, hostRemote, window });
  ui.CloudSessionStatus = createCloudSessionStatus({ ui, hostRemote, document, window });
  ui.NativeChildPanel = createNativeChildPanel({ ui, hostRemote }, harnessUI?.createNativeChildPanel);
  ui.installHarnessTimeline = harnessUI?.installTaskTimeline;
  ui.harnessUIDescriptor = harnessUIDescriptor;
  ui.harnessPresentationUnavailable = Boolean(harnessUIDescriptor && !harnessUI && !harnessUIError);
  ui.harnessUIError = harnessUIError;
  ui.RuntimeCatalogPage = createRuntimeCatalogPage({ ui, hostRemote, window, CustomEvent });
  ui.DomainPage = createDomainPage({ ui });
  Object.assign(ui, createResourceDialogs({ ui, hostRemote, window, CustomEvent }));
  Object.assign(ui, createResourcePages({ ui, hostRemote, actions, window }));
  Object.assign(ui, createCodexPluginPages({ ui, hostRemote }));
  ui.KsxcSettings = createKsxcSettings({ React, hostRemote, window });
  ui.StarHarnessItem = createStarHarnessPage({ ui, hostRemote, window, Switch: primitives.Switch, Button: primitives.Button, RefreshIcon: primitives.IconRefreshOutlineRegular });
  Object.assign(ui, createDeliveryPages({ ui, hostRemote, actions, window, document }));
  Object.assign(ui, createScheduleDelivery({ ui, hostRemote }));
  Object.assign(ui, createAutomationPage({ ui, hostRemote, actions, window, document }));
  ui.EvaluationPage = createEvaluationPage({ ui, hostRemote, window, document });
  ui.ObservabilityPage = createObservabilityPage({ ui, hostRemote, actions, window, document });
  ui.ChannelsPage = createChannelsPage({ ui, hostRemote, actions, window });
  Object.assign(ui, createOperationsWorkspace({ ui, window }));
  const documentEffects = createProductDocumentEffects({ window, document, MutationObserver });
  const { createDshModelBridge: makeModelBridge } = createModelBridge({ hostRemote });
  const createDshModelBridge = ctx => makeModelBridge(ctx, { isActive: () => !closed });
  ui.ModelSettingsSection = createModelSettingsSection({ ui, hostRemote, window, CustomEvent });
  Object.assign(ui, createCredentialOnboarding({ ui, hostRemote, window, document }));
  Object.assign(ui, createAgentPages({ ui, hostRemote, actions, window }));
  Object.assign(ui, createExpertPages({ ui, hostRemote, actions, window, CustomEvent }));
  Object.assign(ui, createTemplateSquare({ ui, hostRemote, window, CustomEvent }));
  Object.assign(ui, createStudioTeamPages({ ui, hostRemote, actions, window, CustomEvent }));
  Object.assign(ui, createTemplateResourcePages({ ui, hostRemote, actions, DshConnectorLinks, window, CustomEvent }));
  Object.assign(ui, createStudioShell({ ui, hostRemote, documentEffects }));
  ui.StudioSettingsLauncher = createSettingsLauncher({ ui, window });
  ui.StudioSettingsSection = createStudioSettingsSection({ ui, hostRemote, window, Switch: primitives.Switch, versions: { STUDIO_VERSION, STUDIO_PLUGIN_VERSION, DSH_VERSION } });


  return {
    ui: Object.freeze(ui), window, CustomEvent, authoring, connectionOwner, hostRemote, actions, documentEffects, createDshModelBridge, writeConversationAgent,
    closed: () => closed,
    dispose() { if (closed) return; closed = true; actions.dispose(); confirmation.dispose(); authoring.dispose(); connectionOwner.dispose(); },
  };
}
