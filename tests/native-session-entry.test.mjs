import test from 'node:test';
import assert from 'node:assert/strict';
import { createNativeSessionBinding } from '../src/client/dsh/session-entry.mjs';
import { registerPanelNavigation } from '../src/client/dsh/panel-navigation.mjs';

function bindingFixture(admit) {
  const calls = [];
  const navCtx = { sessions: { create: async payload => { calls.push(['create', payload]); return 'blank'; } }, uiWorkspace: { openSession: id => calls.push(['open', id]) } };
  const ctx = { remote: { agentPresets: { select: async () => ({ ok: true }) }, session: { selectModel: async payload => { calls.push(['model', payload]); return { ok: true }; } } }, layout: { selectPanel() {} } };
  const binding = createNativeSessionBinding({ navCtx, remote: ctx.remote, layout: ctx.layout, hostRemote: { ensureDshPreset: admit }, writeConversationAgent() {}, actions: { confirm: message => calls.push(['notice', message.detail]) }, console: { warn() {}, error() {} } });
  return { bind: binding.bindAgent, dispose: binding.dispose, calls, navCtx };
}

test('resource admission failure leaves no orphan Session or navigation', async () => {
  const f = bindingFixture(async () => { throw new Error('MCP certificate refused'); });
  await f.bind('agent-with-unreachable-mcp');
  assert.deepEqual(f.calls, [['notice', 'MCP certificate refused']]);
});

test('an expert example is staged in the new session before opening and releases the draft even if blocked', async () => {
  const f = bindingFixture(async () => ({ presetId: 'role' }));
  const target = {};
  let result = 'applied', retained = 0;
  f.navCtx.sessions.retain = id => {
    assert.equal(id, 'blank');
    retained++;
    return { binding: target, release: () => { retained--; } };
  };
  f.navCtx.conversation = { input: { requestDraftInitialization(binding, options) {
    assert.equal(binding, target);
    f.calls.push(['draft', options.prompt, options.whenDraftExists]);
    return result;
  } } };
  const entry = { agentId: 'expert', prompt: 'Editable example', throwOnError: true };
  await f.bind(entry);
  assert.deepEqual(f.calls.slice(-2), [['draft', entry.prompt, 'keep'], ['open', 'blank']]);
  assert.equal(retained, 0);
  result = 'blocked';
  await assert.rejects(f.bind(entry), /示例任务/);
  assert.equal(retained, 0);
  assert.equal(f.calls.filter(([event]) => event === 'open').length, 1);
});

test('workspace-free native entry needs no Agent and retains the session model without changing the default', async () => {
  const f = bindingFixture(async () => { assert.fail('native entry must not admit an Agent'); });
  await f.bind({ workspaceFree: true, modelSelection: { provider: 'gateway', model: 'chosen' } });
  assert.deepEqual(f.calls, [['create', {}], ['model', { sessionId: 'blank', provider: 'gateway', model: 'chosen', saveDefault: false }], ['open', 'blank']]);
});

test('new Agent binding creates the Session with its admitted preset before selecting the model', async () => {
  const events = [];
  const navCtx = { sessions: { create: async payload => { events.push(['create', payload]); return 'new-session'; } }, modelDirectories: { directoryFor() { throw new Error('no client scope yet'); } }, uiWorkspace: { openSession: id => events.push(['open', id]) } };
  const ctx = { remote: { agentPresets: { select: async () => { throw new Error('preset must be selected during Session creation'); } }, session: { selectModel: async payload => { events.push(['model', payload]); return { ok: true }; } }, commands: { execute: async () => ({ ok: true }) } }, layout: { selectPanel: panel => events.push(['panel', panel]) } };
  const host = { ensureDshPreset: async () => ({ presetId: 'preset-a', modelSelection: { provider: 'codex', model: 'actual-model' } }) };
  const binding = createNativeSessionBinding({ navCtx, remote: ctx.remote, layout: ctx.layout, hostRemote: host, writeConversationAgent() {}, actions: {} });
  await binding.bindAgent('agent-a');
  assert.deepEqual(events, [['create', { agentPreset: 'preset-a' }], ['model', { sessionId: 'new-session', provider: 'codex', model: 'actual-model', saveDefault: false }], ['open', 'new-session'], ['panel', null]]);
});

test('Agent binding tolerates a legacy DSH host that rejects saveDefault on session model selection', async () => {
  const events = [];
  const navCtx = { sessions: { create: async payload => { events.push(['create', payload]); return 'legacy-session'; } }, uiWorkspace: { openSession: id => events.push(['open', id]) } };
  const remote = {
    session: {
      selectModel: async payload => {
        events.push(['model', payload]);
        if (Object.hasOwn(payload, 'saveDefault')) {
          const error = new Error('typert gateway: session/selectModel: wire field "request" failed boundary validation');
          error.code = 'gateway/input-invalid';
          error.details = { field: 'request' };
          throw error;
        }
        return { ok: true };
      },
    },
    commands: { execute: async () => ({ ok: true }) },
  };
  const binding = createNativeSessionBinding({ navCtx, remote, layout: { selectPanel() {} },
    hostRemote: { ensureDshPreset: async () => ({ presetId: 'legacy-preset', modelSelection: { provider: 'cloud-route', model: 'cloud-model' } }) },
    writeConversationAgent() {}, actions: {}, console: { warn() {}, error() {} } });
  await binding.bindAgent({ agentId: 'ar-legacy', throwOnError: true });
  assert.deepEqual(events, [
    ['create', { agentPreset: 'legacy-preset' }],
    ['model', { sessionId: 'legacy-session', provider: 'cloud-route', model: 'cloud-model', saveDefault: false }],
    ['model', { sessionId: 'legacy-session', provider: 'cloud-route', model: 'cloud-model' }],
    ['open', 'legacy-session'],
  ]);
});

test('entering the native session clears the old Studio panel restoration', () => {
  const storage = new Map([['active', 'agents']]); let changed;
  const window = { localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) } };
  const ctx = { effect: install => install(), layout: { panelInfo: { subscribe: callback => { changed = callback; return { unsubscribe() {} }; }, getSnapshot: () => ({ activePanelId: null }) }, selectPanel() {} } };
  let ready;
  registerPanelNavigation(ctx, { window, storageKey: 'active', panels: [], setTimeout: callback => { ready = callback; return 1; }, clearTimeout() {} });
  ready();
  changed(); assert.equal(storage.has('active'), false);
});

test('the initial empty layout projection cannot erase the panel saved for reload', () => {
  const storage = new Map([['active', 'resources']]); const selected = [];
  const window = { localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) } };
  const ctx = { effect: install => install(), layout: { panelInfo: { subscribe: callback => { callback(); return { unsubscribe() {} }; }, getSnapshot: () => ({ activePanelId: null }) }, selectPanel: id => selected.push(id) } };
  let ready;
  registerPanelNavigation(ctx, { window, storageKey: 'active', panels: [{ id: 'resources' }], setTimeout: callback => { ready = callback; return 1; }, clearTimeout() {} });
  ready(); assert.deepEqual(selected, ['resources']);
});

test('disposed native admission cannot create or navigate; a later owner still binds', async () => {
  const late = Promise.withResolvers();
  const old = bindingFixture(() => late.promise);
  const pending = old.bind('agent-old'); old.dispose();
  late.resolve({ presetId: 'old-preset' }); await pending;
  assert.deepEqual(old.calls, []);
  const next = bindingFixture(async () => ({ presetId: 'new-preset' }));
  await next.bind('agent-new');
  assert.deepEqual(next.calls, [['create', { agentPreset: 'new-preset' }], ['open', 'blank']]);
});

test('a saved panel timer and queued subscription stop when their scope closes', () => {
  let close, ready, changed; const selected = [];
  const window = { localStorage: { getItem: () => 'resources', setItem() { assert.fail('disposed scope wrote storage'); }, removeItem() { assert.fail('disposed scope wrote storage'); } } };
  const ctx = { effect: install => { close = install(); }, layout: { panelInfo: { subscribe: callback => { changed = callback; return { unsubscribe() {} }; }, getSnapshot: () => ({ activePanelId: 'agents' }) }, selectPanel: id => selected.push(id) } };
  registerPanelNavigation(ctx, { window, panels: [{ id: 'resources' }], setTimeout: callback => { ready = callback; return 1; }, clearTimeout() {} });
  close(); ready(); changed();
  assert.deepEqual(selected, []);
});

test('service sessions are created in the engine workspace with their admitted preset and model', async () => {
  const modelSelection = { provider: 'harness-service', model: 'Harness' };
  const workspaceRoot = '/workspace/native-agent';
  const presetId = 'preset-harness-service';
  const f = bindingFixture(async () => ({ presetId, workspaceRoot, modelSelection, serviceOwnedModel: true }));
  await f.bind({ agentId: 'agent-a', modelSelection: { provider: 'legacy', model: 'stale-default' } });
  assert.deepEqual(f.calls, [
    ['create', { cwd: workspaceRoot, agentPreset: presetId }],
    ['model', { sessionId: 'blank', ...modelSelection, saveDefault: false }],
    ['open', 'blank'],
  ]);
});

test('new Native conversations inherit the selected project and its model after a switch', async () => {
  const calls = [], workspace = label => ({ id: label, cwd: '/' + label, retainedBy: { mainView: 1 } });
  let current = workspace('project-a');
  const navCtx = {
    sessions: { list: { getSnapshot: () => ({ byId: { [current.id]: current } }) },
      create: async options => { calls.push(options); return current.id; } },
    workspaces: { list: { getSnapshot: () => ({ items: [{ workspaceId: 'workspace-' + current.id, sessionIds: [current.id] }] }) } },
    uiWorkspace: { openSession() {} },
  };
  const hostRemote = { ensureDshPreset: async (_agent, _build, _preset, cwd) => {
    assert.equal(cwd, current.cwd);
    return { presetId: 'same-native-preset', workspaceRoot: cwd, serviceOwnedModel: true,
      modelSelection: { provider: 'independent', model: current.id } };
  } };
  const remote = { session: { selectModel: async payload => { calls.push(payload.model); return { ok: true }; } } };
  const f = createNativeSessionBinding({ navCtx, remote, hostRemote, layout: { selectPanel() {} }, writeConversationAgent() {}, actions: {} });
  await f.bindAgent({ agentId: 'same-agent', throwOnError: true });
  current = workspace('project-b');
  await f.bindAgent({ agentId: 'same-agent', throwOnError: true });
  assert.deepEqual(calls, [
    { workspaceId: 'workspace-project-a', agentPreset: 'same-native-preset' }, 'project-a',
    { workspaceId: 'workspace-project-b', agentPreset: 'same-native-preset' }, 'project-b',
  ]);
});

test('a frozen StarOrigin Harness build can select a bound workspace from the binding dialog', async () => {
  const events = [];
  const navCtx = {
    sessions: {
      list: { getSnapshot: () => ({ byId: { old: { id: 'old', cwd: '/unbound', retainedBy: { mainView: 1 } } } }) },
      create: async payload => { events.push(['create', payload]); return 'new'; },
    },
    workspaces: { list: { getSnapshot: () => ({ items: [
      { path: '/unbound', workspaceId: 'old-workspace', sessionIds: ['old'] },
      { path: '/beta', workspaceId: 'beta-workspace', sessionIds: [] },
    ] }) } },
    uiWorkspace: { openSession: id => events.push(['open', id]) },
  };
  let selected = false;
  const binding = createNativeSessionBinding({
    navCtx, remote: {}, layout: { selectPanel() {} }, writeConversationAgent() {},
    hostRemote: {
      ensureDshPreset: async (agentId, buildId, _preset, cwd) => {
        events.push(['admit', agentId, buildId, cwd]);
        if (cwd === '/unbound') throw Object.assign(new Error('workspace unavailable'), { code: 'NATIVE_ENGINE_WORKSPACE_UNAVAILABLE' });
        return { presetId: 'frozen-beta' };
      },
      starHarnessStatus: async () => ({ enabled: true, workspaces: [
        { workspace: '/alpha', external: true, running: true },
        { workspace: '/beta', external: false, running: false },
        { workspace: '/offline', external: true, running: false },
      ], workspaceChoices: [{ path: '/beta', title: '验收 Beta' }] }),
    },
    actions: { confirm: async options => {
      assert.deepEqual(options.choices, [{ value: '/alpha', label: '/alpha' }, { value: '/beta', label: '验收 Beta · /beta' }]);
      return selected;
    } },
  });
  await binding.bindAgent({ agentId: 'agent', buildId: 'build-one' });
  assert.deepEqual(events, [['admit', 'agent', 'build-one', '/unbound']]);
  selected = '/beta';
  await binding.bindAgent({ agentId: 'agent', buildId: 'build-one' });
  assert.deepEqual(events.slice(1), [
    ['admit', 'agent', 'build-one', '/unbound'], ['admit', 'agent', 'build-one', '/beta'],
    ['create', { workspaceId: 'beta-workspace', agentPreset: 'frozen-beta' }], ['open', 'new'],
  ]);
});
