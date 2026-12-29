import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { readClientSource } from './helpers/client-source.mjs';
import { mountStudio } from '../src/client/dsh/mount.mjs';
import { createProductClient } from '../src/remote/control-client.mjs';
import React from 'react';
import * as ReactDOM from 'react-dom';
import { compatibleHarnessUI, installTaskTimeline } from '../src/client/dsh/task-timeline.mjs';

test('without an active Harness UI, Studio keeps the Host conversation renderer', () => {
  const ctx = { get slots() { assert.fail('The Host presentation slot must be left alone'); } };
  assert.doesNotThrow(() => installTaskTimeline(ctx, {}));
});

test('only a Host with whole-conversation presentation receives the signed Harness UI', () => {
  const module = { installTaskTimeline() {}, createNativeChildPanel() {} };
  for (const slots of [{}, { snapshot: () => [] }, { snapshot: () => [{ type: 'slot', name: 'conversation.chat', kind: 'single' }] },
    { snapshot: name => [{ type: 'slot', name, kind: 'chain' }] }])
    assert.equal(compatibleHarnessUI(slots, module), undefined);
  const supported = { snapshot: name => [{ type: 'slot', name, kind: 'single' }] };
  assert.equal(compatibleHarnessUI(supported, module), module);
  assert.equal(compatibleHarnessUI(supported, null), undefined);
});

test('Studio disables the independent DSH account welcome and recharge flow', async () => {
  const entries = parse(await readFile(resolve(import.meta.dirname, '../cordis.patch.yml'), 'utf8'));
  assert.equal(entries.find(entry => entry.id === 'ui-settings-account')?.disabled, true);
});

test('Studio leaves the connector mount to its optional bundle and disables account-only notifications', async () => {
  const entries = parse(await readFile(resolve(import.meta.dirname, '../cordis.patch.yml'), 'utf8'));
  assert.equal(entries.find(entry => entry.id === 'ui-account-notifications')?.disabled, true);
  const connector = '@deepseek-ai/dsh-client-ui-connectors';
  assert.ok(entries.flatMap(entry => entry.insert ?? [entry])
    .every(entry => entry.id !== 'client-ui-connectors' && entry.name !== connector));
  const packageJson = JSON.parse(await readFile(resolve(import.meta.dirname, '../package.json'), 'utf8'));
  assert.ok(!packageJson.dsh.client.inject.includes(connector));
});

test('Studio configures the existing DSH Agent preset registry', async () => {
  const entries = parse(await readFile(resolve(import.meta.dirname, '../cordis.patch.yml'), 'utf8'));
  const inserted = entries.flatMap(entry => entry.insert ?? []);
  assert.ok(!inserted.some(entry => entry.id === 'agent-preset-registry'),
    'dsh-web-app already inserts the registry; a second row blocks settings writes');
  assert.equal(entries.find(entry => entry.id === 'agent-preset-registry')?.config?.default, 'standard');
});

const clientSource = await readClientSource();

test('Studio mounts the official plugin navigation provider required by optional DSH UI bundles', async () => {
  const packageJson = JSON.parse(await readFile(resolve(import.meta.dirname, '../package.json'), 'utf8'));
  const patch = await readFile(resolve(import.meta.dirname, '../cordis.patch.yml'), 'utf8');
  assert.ok(packageJson.dsh?.client?.inject?.includes('@deepseek-ai/dsh-client-ui-plugin-manager'));
  assert.doesNotMatch(patch, /- id: ui-plugin-manager\s*\n\s*disabled: true/);
});

test('Studio keeps the official Sidebar Browser active for in-app HTTP(S) links', async () => {
  const patch = await readFile(resolve(import.meta.dirname, '../cordis.patch.yml'), 'utf8');
  assert.match(patch, /- id: ui-sidebar-browser[\s\S]*?\n\s*disabled: false/);
});

test('Studio conversation surface does not ship the legacy DSH hero copy', () => {
  assert.doesNotMatch(clientSource, /探索未至之境|预览版/);
});

test('Agent context selector uses the DSH Connection catalog and official session admission seam', () => {
  assert.match(clientSource, /callStudioOperation\(connection, 'agents\/list'/);
  assert.match(clientSource, /callStudioOperation\(connection, 'agents\/ensure-preset'/);
  assert.match(clientSource, /agentPresets\.select\(sessionId, admission\.presetId\)/);
  assert.match(clientSource, /typeof selectedPreset === 'object' && selectedPreset\.ok === false/);
  assert.match(clientSource, /conversation\.hero\.agentPreset/);
  assert.match(clientSource, /会话已开始，Agent 已锁定/);
  assert.match(clientSource, /actions\.bindAgent/);
  assert.match(clientSource, /'对话'/);
  assert.match(clientSource, /uiWorkspace\.openSession\(sessionId\)/);
  assert.match(clientSource, /h\(Menu, /);
  assert.match(clientSource, /createConversationAgentState/);
});

test('Agent authoring reuses the native composer and starts a fresh session from Agents', async () => {
  assert.match(clientSource, /openAgentAuthoring/);
  assert.match(clientSource, /持续更新草稿/);
  assert.match(clientSource, /我明确确认草稿后再创建/);
  assert.match(clientSource, /conversation\.input\.requestDraftInitialization/);
  assert.doesNotMatch(clientSource, /function ConversationalAgentCreatePage/);
});

function studioFixture() {
  const registered = [], injected = [], effects = [];
  const composer = Object.freeze({ name: 'parent-native-composer' });
  const commandUi = Object.freeze({ name: 'parent-native-commands' });
  const sessions = Object.freeze({ name: 'parent-native-sessions' });
  const noop = () => {};
  const ctx = {
    conversation: composer, commandUi, sessions, remote: {}, connection: {}, layout: {},
    effect(_apply, label) { effects.push(label); },
    on: noop,
    inject(_dependencies, apply) { return apply(ctx); },
    uiConversation: { events: { register: noop } },
    slots: {
      snapshot: name => [{ type: 'slot', name, kind: 'single' }],
      inject(name, register) { injected.push(name); return register(); },
      register(options) { registered.push(options); return noop; },
    },
    provide() { assert.fail('parent composer services must not be replaced'); },
  };
  const hostOrigin = 'https://studio.agent.example.com';
  const window = { location: { origin: 'http://127.0.0.1:19462' }, __AGENTKIT_STUDIO__: { mobileRemoteHostOrigin: hostOrigin } };
  const app = {
    ui: { React, ReactDOM, BRAND: {}, PANELS: [{ id: 'studio-overview', page: 'overview' }, { id: 'studio-schedules', page: 'schedules', label: '本地 Agent 计划' }, { id: 'studio-operations', page: 'operations' }] },
    authoring: { openAgentAuthoring: noop }, connectionOwner: {}, hostRemote: {},
    actions: { registerBinding: () => noop, registerSessionOpener: () => noop }, documentEffects: {},
    createDshModelBridge: () => ({}), writeConversationAgent: noop,
    window, CustomEvent: class {}, closed: () => true,
  };
  return { ctx, app, registered, injected, effects, composer, commandUi, sessions, window, hostOrigin };
}

test('Studio synchronizes Host defaults and warms model settings before opening the modal, including after reconnect', async () => {
  const { ctx, app } = studioFixture();
  const resets = [], calls = [];
  const namespaces = [{ ns: 'llm-pi-ai', user: {} }];
  ctx.on = (event, handler) => { if (event === 'connection/reset') resets.push(handler); };
  app.window.dispatchEvent = () => {};
  app.closed = () => false;
  app.createDshModelBridge = () => ({
    describe: async () => ({ namespaces }),
    applyProfiles: async ({ profiles }) => calls.push(profiles[0].modelName),
  });
  app.hostRemote = createProductClient({ rpc: {
    async call(_channel, operation, payload) {
      assert.equal(operation, 'server/action');
      calls.push(payload.action);
      return { ok: true, value: payload.action === 'settings/get' ? { modelName: 'host-model' } : {} };
    },
  } }, { window: app.window });
  ctx.remote.settings = { describe: async () => {
    calls.push('read settings');
    return { ok: true, value: { namespaces } };
  } };
  ctx.remote.llm = { listConfigurableProviders: async () => ({ ok: true, value: [] }) };
  const check = async () => {
    await new Promise(setImmediate);
    assert.deepEqual(calls.splice(0), ['models/sync-credential', 'settings/get', 'host-model', 'read settings']);
  };
  mountStudio(ctx, app);
  await check();
  for (const reset of resets) reset();
  await check();
});

test('parent Studio mounting preserves local composer services and never installs an assistant attachment entry', () => {
  const { ctx, app, registered, injected, effects, composer, commandUi, sessions, window, hostOrigin } = studioFixture();
  mountStudio(ctx, app);
  assert.ok(registered.some(entry => entry.name === 'conversation.hero.agentPreset'), 'native authoring entry remains installed');
  assert.ok(registered.some(entry => entry.name === 'main' && entry.key === 'studio-overview'), 'declared panel remains installed');
  assert.ok(registered.some(entry => entry.name === 'main' && entry.key === 'studio-operations'), 'workspace tools remain routable');
  assert.ok(!registered.some(entry => entry.name === 'sidebar.panellist' && entry.id === 'studio-operations'), 'workspace tools are a secondary surface');
  assert.ok(registered.some(entry => entry.name === 'main' && entry.key === 'studio-schedules'));
  assert.ok(!registered.some(entry => entry.name === 'sidebar.panellist' && ['studio-schedules', 'schedules'].includes(entry.id)),
    'the original DSH scheduler owns the only schedule launcher');
  const headerActions = registered.filter(entry => entry.name === 'conversation.session.header.actions').map(entry => entry.id);
  assert.ok(headerActions.includes('agentkit-studio-cloud-status'));
  assert.ok(headerActions.includes('agentkit-studio-native-children'));
  assert.ok(!headerActions.includes('agentkit-studio-native-approval'), 'the conversation header must not poll the retired approval API');
  assert.deepEqual(registered.filter(entry => entry.name === 'conversation.input.left').map(entry => entry.id), ['agentkit-studio-welcome-agent']);
  assert.equal(registered.some(entry => entry.id === 'studio.assistant.attachment'), false);
  assert.equal(ctx.conversation, composer);
  assert.equal(ctx.commandUi, commandUi);
  assert.equal(ctx.sessions, sessions);
  assert.equal(registered.some(entry => entry.id === 'agentkit.native-engine-view'), false);
  assert.ok(registered.some(entry => entry.name === 'settings.section' && entry.id === 'agentkit-cloud-credentials'));
  assert.ok(!registered.some(entry => entry.name === 'settings.section' && entry.id === 'agentkit-studio'));
  assert.ok(registered.some(entry => entry.name === 'settings.general.group.interaction.item' && entry.id === 'agentkit-prompt-prediction'));
  assert.ok(registered.some(entry => entry.name === 'settings.section' && entry.id === 'agentkit-about'));
  assert.ok(registered.some(entry => entry.name === 'settings.section.icon' && entry.id === 'agent-presets'));
  assert.ok(!registered.some(entry => entry.id === 'agentkit-privacy'), 'Web does not show a desktop-only telemetry row');
  assert.equal(registered.filter(entry => entry.name === 'settings.section' && entry.id === 'models').length, 1);
  assert.ok(effects.includes('agentkit-studio: KSXC gateway visibility'));

  registered.length = effects.length = 0;
  mountStudio(ctx, { ...app, ui: { ...app.ui, agentPresetsUnavailable: true }, window: { ...window, dshDesktop: { telemetry: {} } } });
  assert.ok(registered.some(entry => entry.name === 'settings.general.group.data.item' && entry.id === 'agentkit-privacy'));
  assert.ok(!registered.some(entry => entry.name === 'conversation.hero.agentPreset'));
  assert.ok(!registered.some(entry => entry.id === 'agentkit-studio-welcome-agent'));
  assert.ok(!effects.includes('agentkit-studio:native-agent-session-defaults'));
  assert.ok(registered.some(entry => entry.name === 'settings.section' && entry.id === 'agentkit-cloud-credentials'));
  assert.ok(registered.some(entry => entry.name === 'main' && entry.key === 'studio-overview'));

  registered.length = effects.length = 0;
  window.location.origin = hostOrigin;
  app.hostRemote.modelCards = () => assert.fail('paired devices must not read the desktop model card catalog');
  mountStudio(ctx, app);

  assert.ok(registered.some(entry => entry.name === 'conversation.input.model.label'));
  assert.ok(!effects.includes('agentkit-studio:model-cards'));
  assert.ok(!registered.some(entry => entry.name === 'conversation.hero.agentPreset'), 'paired phone keeps the DSH native preset picker');
  assert.ok(!registered.some(entry => entry.id === 'agentkit-cloud-credentials'));
  assert.ok(!registered.some(entry => entry.id === 'agentkit-about'), 'paired phone cannot inspect local setup');
  assert.ok(!registered.some(entry => entry.id === 'agentkit-studio-welcome-agent'));
  for (const id of ['agentkit-studio-cloud-status', 'agentkit-studio-native-children']) {
    assert.ok(!registered.some(entry => entry.id === id), `${id} must not request the owner's Agent list on a paired phone`);
  }
  assert.ok(registered.some(entry => entry.id === 'agentkit-cloud-permission'));
  assert.ok(!effects.includes('agentkit-studio: KSXC gateway visibility'));
});

test('model settings keep multiple providers and profiles independently configurable', () => {
  assert.match(clientSource, /modelProfiles/);
  assert.match(clientSource, /添加提供商/);
  assert.match(clientSource, /移除提供商/);
  assert.match(clientSource, /从目录添加模型/);
  assert.match(clientSource, /modelProfileKeys/);
  assert.match(clientSource, /starflow\.console\.ksyun\.com\/#\/apiKey/);
  assert.match(clientSource, /applyProfiles/);
  assert.match(clientSource, /input: profile\.input \|\| \[\'text\'\]/);
});

test('bound Agents use the official DSH native conversation surface', () => {
  assert.doesNotMatch(clientSource, /function BoundAgentConversationPage/);
  assert.doesNotMatch(clientSource, /onOpenConversation/);
  assert.match(clientSource, /actions\.registerBinding/);
  assert.match(clientSource, /const sessionOptions = admission \? \{ agentPreset: admission\.presetId \} : \{\}/);
  assert.match(clientSource, /navCtx\.sessions\.create\(sessionOptions\)/);
  assert.match(clientSource, /uiWorkspace\.openSession\(sessionId\)/);
});

test('resource catalogs route cloud-backed kinds through Server Actions and fail typed on contract gaps', () => {
  assert.match(clientSource, /const bridgeAvailable = \(\) => Boolean\(connection\?\.rpc\?\.call\)/);
  assert.match(clientSource, /mcp: 'ListMCPs'/);
  assert.match(clientSource, /'knowledge-base': 'ListKnowledgeBases'/);
  assert.match(clientSource, /'memory-instance': 'ListMemoryInstances'/);
  // The model catalog auto-discovers through the model gateway's
  // OpenAI-compatible /models endpoint via the Node-side model service —
  // the same discovery the legacy Studio used.
  assert.match(clientSource, /modelCatalog: profileId => studioCall\('models\/catalog'/);
  assert.match(clientSource, /value\.kind === 'model'[\s\S]*?studioBridgeOperation\('resources\/list', value\)/);
  // Tool and Skill catalogs are now routed through the authenticated Studio
  // bridge, which can merge the local workspace catalog with cloud Skill
  // Spaces instead of rejecting them as an unsupported cloud surface.
  assert.match(clientSource, /value\.kind === 'tool' \|\| value\.kind === 'skill'/);
  assert.match(clientSource, /studioBridgeOperation\('resources\/list', value\)/);
  assert.match(clientSource, /resources\/list/);
  assert.match(clientSource, /value\.kind === 'mcp' && bridgeAvailable\(\)/);
  assert.match(clientSource, /localMcpId = resourceId => String\(resourceId \|\| ''\)\.startsWith\('mcp-local-'\)/);
  assert.doesNotMatch(clientSource, /cloudUnsupported\('Tool 目录'\)/);
});

test('direct REST surface fails typed instead of probing the absent local Studio Host', () => {
  assert.match(clientSource, /if \(directServer\(\) && path !== '\/api\/v1\/system\/session'\)/);
  assert.match(clientSource, /if \(directServer\(\) && !path\.startsWith\('\/agentkit\/'\)\)/);
  assert.doesNotMatch(clientSource, /deployments: \(\) => request\('\/api\/v1\/deployments'\)/);
});

test('Delivery surface uses a Host-owned deployment preflight and explicit billable confirmation', () => {
  assert.match(clientSource, /const directServerMode = Boolean\(window\.__AGENTKIT_STUDIO__\?\.controlPlane === 'agentengine-server'\)/);
  assert.match(clientSource, /CloudDeploymentPanel/);
  assert.match(clientSource, /deployments\/prepare/);
  assert.match(clientSource, /确认创建云端实例/);
  assert.match(clientSource, /previewId: preview\.previewId/);
});

test('resource-bound Agents use the same native DSH preset bridge as model-only Agents', async () => {
  const selector = await readFile(new URL('../src/client/dsh/agent-selector.mjs', import.meta.url), 'utf8');
  assert.match(selector, /resourceBound\(selectedRecord\)/);
  assert.match(selector, /已绑定原生会话适配器/);
});

test('platform resource picker does not refetch on every render', async () => {
  const picker = await readFile(new URL('../src/client/pages/platform-resource-picker.mjs', import.meta.url), 'utf8');
  assert.match(picker, /agentkit-studio:local-agent-changed/);
  assert.doesNotMatch(picker, /window\.removeEventListener\('agentkit-studio:local-agent-changed', changed\);\s*\}, \[load\]\)/);
});

test('native bridge intercepts the DSH stream without rewriting the visible model route', async () => {
  const pluginSource = await readFile(resolve(import.meta.dirname, '../src/providers/dsh-runtime-plugin.mjs'), 'utf8');
  const hostSource = (await Promise.all(['../src/host/bootstrap.mjs', '../src/host/routes/agents.mjs', '../src/host/routes/http.mjs'].map(path => readFile(resolve(import.meta.dirname, path), 'utf8')))).join('\n');
  assert.match(hostSource, /ctx\.on\('llm\/stream', routeDshRuntime\)/);
  assert.doesNotMatch(pluginSource, /ctx\.on\('llm\/stream'/);
  assert.doesNotMatch(pluginSource, /provider:\s*'agentkit-studio'/);
  assert.doesNotMatch(pluginSource, /agent\/request/);
});

test('model-only local Agent admission can use the native DSH session UI', async () => {
  const hostSource = (await Promise.all(['../src/host/bootstrap.mjs', '../src/host/routes/agents.mjs', '../src/host/routes/http.mjs'].map(path => readFile(resolve(import.meta.dirname, path), 'utf8')))).join('\n');
  const admissionSource = await readFile(resolve(import.meta.dirname, '../src/agent-preset-admission.mjs'), 'utf8');
  assert.match(clientSource, /studioRemote\.agentPresets\.select\(sessionId, admission\.presetId\)/);
  assert.match(hostSource, /localStore\.get\(agentId\)/);
  assert.match(hostSource, /getAdmission\(\)\.ensure\(agentId, \{ cwd: payload\?\.cwd,/);
  assert.match(admissionSource, /suppliedAgent \|\| await this\.getAgent/);
  assert.match(admissionSource, /mode: bridge \? 'studio-bridge' : 'dsh-native'/);
});

test('cloud Agent execution remains available through the control-plane bridge', async () => {
  const hostSource = (await Promise.all(['../src/host/bootstrap.mjs', '../src/host/routes/agents.mjs', '../src/host/routes/http.mjs'].map(path => readFile(resolve(import.meta.dirname, path), 'utf8')))).join('\n');
  assert.match(hostSource, /CreateSession/);
  assert.match(hostSource, /RunAgent/);
  assert.match(hostSource, /createDshRuntimeAdapter/);
  assert.match(hostSource, /streamAction\('RunAgent'/);
});

test('directServer Agent authoring persists through the Host bridge', async () => {
  const hostSource = (await Promise.all(['../src/host/bootstrap.mjs', '../src/host/routes/agents.mjs', '../src/host/routes/http.mjs'].map(path => readFile(resolve(import.meta.dirname, path), 'utf8')))).join('\n');
  assert.match(clientSource, /studioBridgeOperation\('agents\/create-local', payload\)/);
  assert.match(clientSource, /studioBridgeOperation\('agents\/update-cloud'/);
  assert.match(clientSource, /cloudEditing/);
  assert.match(hostSource, /'agents\/create-local'/);
  assert.match(hostSource, /'agents\/update-cloud'/);
  assert.match(hostSource, /if \(endpoint === 'agents\/create-local'\)/);
  assert.match(hostSource, /if \(endpoint === 'agents\/update-cloud'\)/);
  assert.match(hostSource, /buildCloudAgentUpdate/);
  assert.match(hostSource, /templateAuthoring\.create\(\{/);
});

test('Studio domains use the DSH left panel list and filter-chip tabs', () => {
  assert.match(clientSource, /ctx\.slots\.register\(\s*\{ name: 'main', key: panel\.id \}/s);
  assert.match(clientSource, /ctx\.slots\.register\(\s*\{ name: 'sidebar\.panellist', id: panel\.id/s);
  assert.match(clientSource, /className: 'studio-tabs'/);
  assert.match(clientSource, /function StudioPageTabs/);
});

test('Studio automation surface keeps Host-backed task management affordances', () => {
  assert.match(clientSource, /hostRemote\.schedules\(embeddedAgentId \|\| undefined, scope\)/);
  assert.match(clientSource, /hostRemote\.createSchedule/);
  assert.match(clientSource, /hostRemote\.scheduleOccurrences/);
  assert.match(clientSource, /每日简报/);
  assert.match(clientSource, /列表视图/);
  assert.match(clientSource, /执行中/);
  assert.match(clientSource, /需关注/);
  assert.match(clientSource, /Automation detail/);
  assert.match(clientSource, /taskPageSize/);
  assert.match(clientSource, /studioBridgeOperation\('schedules\/run'/);
});

test('Studio automation surface does not hide DSH session schedules', () => {
  assert.match(clientSource, /remote\.schedule/);
  assert.match(clientSource, /scheduleRemote\?\.catalog/);
  assert.match(clientSource, /DSH 原生会话自动化/);
  assert.match(clientSource, /与 Host Agent 自动化分开存储/);
  assert.match(clientSource, /当前会话还没有 DSH 原生自动化/);
  assert.match(clientSource, /schedule_create/);
});

test('operations pages expose the old Studio operational workflows', () => {
  assert.match(clientSource, /function EvaluationPage/);
  assert.match(clientSource, /hostRemote\.evaluationTargets/);
  assert.match(clientSource, /hostRemote\.evaluationRun/);
  assert.match(clientSource, /开始评测/);
  assert.match(clientSource, /function ObservabilityPage/);
  assert.match(clientSource, /hostRemote\.tracesOverview/);
  assert.match(clientSource, /OTLP 投影/);
  assert.match(clientSource, /evalsetPage/);
  assert.match(clientSource, /targetPage/);
  assert.match(clientSource, /reference_match@v1/);
  assert.match(clientSource, /失败时停止/);
  assert.match(clientSource, /timeoutSeconds/);
  assert.match(clientSource, /hostRemote\.agents\(\)/);
  assert.match(clientSource, /按 Agent 筛选/);
  assert.match(clientSource, /attributes/);
  assert.match(clientSource, /resource/);
  assert.match(clientSource, /function OperationalPager/);
});

test('Delivery waits for local build and deployment operations before refreshing state', () => {
  assert.match(clientSource, /const waitForOperation = async operationId/);
  assert.match(clientSource, /await waitForOperation\(result\?\.operationId\)/);
  assert.match(clientSource, /operation\?\.result\?\.buildId/);
});

test('operational pages keep the old Studio hierarchy without stacked duplicate headers', () => {
  assert.match(clientSource, /function OperationalPageHeading/);
  assert.match(clientSource, /function OperationalPanel/);
  assert.match(clientSource, /function OperationalBars/);
  assert.match(clientSource, /运行趋势/);
  assert.match(clientSource, /DSH 原生会话自动化 \$\{nativeTasks.length\} · 展开查看/);
});

test('Studio preserves the Codex plugin lifecycle adapter', () => {
  assert.match(clientSource, /codexPlugins: \(\) => bridgeAvailable\(\) \? studioBridgeOperation\('plugins\/codex-list'/);
  assert.match(clientSource, /hostRemote\.installCodexPlugin/);
  assert.match(clientSource, /hostRemote\.uninstallCodexPlugin/);
  assert.match(clientSource, /data-codex-plugin-center/);
  assert.match(clientSource, /section\('已安装'/);
  assert.match(clientSource, /section\('插件目录'/);
});

test('the official DSH plugin center is the only market', () => {
  // DSH owns the market: its 我的 / 发现 tabs read the official plugin index.
  // Studio contributes no market row of its own, so no DSH plugin surface may
  // appear in the client.
  assert.doesNotMatch(clientSource, /agentkit-dsh-plugin-market/);
  assert.doesNotMatch(clientSource, /function DshPluginMarketItem/);
  assert.doesNotMatch(clientSource, /plugins\/dsh-list/);
  assert.doesNotMatch(clientSource, /plugins\/dsh-discover/);
  assert.doesNotMatch(clientSource, /id: 'marketplace', label: '插件市场'/);
  // Codex stays an official plugin item through the same public slot.
  assert.match(clientSource, /agentkit-codex-plugin-market/);
  assert.match(clientSource, /function CodexPluginMarketItem/);
});

test('resource surface exposes real MCP and Skill lifecycle actions', () => {
  assert.doesNotMatch(clientSource, /保存到 Agent Revision/);
  assert.match(clientSource, /hostRemote\.createModelResource/);
  assert.match(clientSource, /hostRemote\.createToolResource/);
  assert.match(clientSource, /hostRemote\.deleteResource/);
  assert.match(clientSource, /hostRemote\.createMcpResource/);
  assert.match(clientSource, /hostRemote\.updateMcpResource/);
  assert.match(clientSource, /hostRemote\.probeMcpResource/);
  assert.match(clientSource, /编辑凭证/);
  assert.match(clientSource, /hostRemote\.discoverSkills/);
  assert.match(clientSource, /hostRemote\.commitDiscoveredSkill/);
  assert.match(clientSource, /hostRemote\.previewInstalledSkill/);
  assert.match(clientSource, /扫描本地 Skill/);
  assert.match(clientSource, /查看文件/);
  assert.match(clientSource, /查看工具/);
  assert.match(clientSource, /发现本地 Skill/);
  assert.match(clientSource, /Skill 文件树/);
  assert.match(clientSource, /McpToolsDialog/);
});

test('the global Agent list exposes bounded pagination', () => {
  assert.match(clientSource, /hostRemote\.agentWorkbenchList\(\{ source: 'all', filter, publication, sort, page, pageSize, query, includeAvatars: false \}, controller\.signal\)/);
  assert.doesNotMatch(clientSource, /const hydratedAgents = await Promise\.all\(listedAgents\.map/);
  assert.match(clientSource, /ak-agent-directory-scroll/);
  assert.match(clientSource, /data-studio-pager/);
  assert.match(clientSource, /installResponsiveStyles/);
});

test('host-facing settings use product-neutral Studio Host wording', () => {
  assert.match(clientSource, /label: 'Studio Host'/);
  assert.doesNotMatch(clientSource, /label: 'KsADK Host'/);
});

test('Studio owns the browser favicon and uses line icons for product panels', () => {
  assert.match(clientSource, /adoptProductDocumentBrand/);
  assert.match(clientSource, /agentkit-studio: document favicon/);
  assert.match(clientSource, /AGENTKIT_STUDIO_MARK_BODY as STUDIO_MARK_BODY/);
  assert.match(clientSource, /dangerouslySetInnerHTML: \{ __html: STUDIO_MARK_BODY \}/);
  assert.match(clientSource, /encodeURIComponent\(STUDIO_MARK_SVG\)/);
  assert.match(clientSource, /studio-overview/);
  assert.match(clientSource, /studio-resources/);
  assert.match(clientSource, /data-overview-agent/);
  assert.match(clientSource, /studio-overview-grid/);
  assert.match(clientSource, /RUNTIME_LABELS\[runtime\]/);
});
