import assert from 'node:assert/strict';
import test from 'node:test';
import { DshPresetAdmission, dshModelSelection } from '../src/agent-preset-admission.mjs';
import { createNativeEngineRuntime } from '../src/providers/native-engine-runtime.mjs';
import { createAgentModelSelection } from '../src/host/services/model-selection.mjs';
import { createAgentRoutes } from '../src/host/routes/agents.mjs';
import { DEFAULT_KSYUN_MODEL, HARNESS_SERVICE_MODEL_PROVIDER, KSYUN_DEFAULT_ROUTE } from '../src/model-route.mjs';

function admissionFor(options = {}) {
  const admission = new DshPresetAdmission({ getAgent: () => assert.fail(), registry: { register: async () => () => {} }, ...options });
  const route = createAgentRoutes({ getAdmission: () => admission });
  const read = async (presetId, cwd) => {
    const result = await route('agents/preset-models', { presetId, cwd });
    assert.equal(result.ok, true);
    return result.value.models;
  };
  const register = async (type, bindings = {}, { id = type, revision = 1, source, ...extra } = {}) => {
    const agent = { metadata: { id, revision, local: !source }, spec: { runtime: { type }, bindings }, source, ...extra };
    return (await admission.ensure(id, { agent, cwd: '/project' })).presetId;
  };
  return { register, read };
}

test('the saved revision pins primary and fallback routes, even when another provider has the same model', async () => {
  const modelProfiles = [
    { id: 'wrong', dshProvider: 'unrelated', modelName: 'flash' },
    { id: 'chosen', dshProvider: 'chosen-route', modelName: 'flash', apiKey: 'never-return' },
    { id: 'second', dshProvider: 'chosen-route', modelName: 'pro' },
    { id: 'disabled', dshProvider: 'off', modelName: 'old', enabled: false },
  ];
  const { register, read } = admissionFor({ getActiveModel: () => ({ values: { modelProfiles } }) });
  const bindings = { modelProfileId: 'chosen', modelProfileIds: ['chosen', { resourceId: 'second' }, 'disabled'] };
  const first = await register('dsh-native', bindings);
  bindings.modelProfileIds.pop();
  bindings.modelProfileId = 'wrong';
  const second = await register('dsh-native', { modelProfileId: 'wrong' }, { revision: 2 });
  assert.deepEqual(await read(first), [{ provider: 'chosen-route', model: 'flash' }, { provider: 'chosen-route', model: 'pro' }]);
  assert.deepEqual(await read(second), [{ provider: 'unrelated', model: 'flash' }]);
  assert.deepEqual(await read('missing'), []);
  assert.deepEqual(await read(await register('codex', { modelProfileIds: ['chosen', 'gpt-test'] })),
    [{ provider: 'chosen-route', model: 'flash' }, { provider: 'agentkit-studio-codex', model: 'gpt-test' }]);
  assert.deepEqual(await read(await register('ksxc', { modelProfileId: 'ksxc-chat' })), [{ provider: 'ksxc', model: 'ksxc-chat' }]);
});

test('the legacy default binding follows the saved Kingsoft profile, without reviving a disabled binding', async () => {
  const modelProfiles = [
    { id: 'other', dshProvider: 'other', modelName: DEFAULT_KSYUN_MODEL },
    { id: 'new', dshProvider: KSYUN_DEFAULT_ROUTE, modelName: DEFAULT_KSYUN_MODEL },
    { id: 'saved', dshProvider: KSYUN_DEFAULT_ROUTE, modelName: 'saved-model', default: true },
  ];
  const { register, read } = admissionFor({ getActiveModel: () => ({ values: { modelProfiles } }) });
  const preset = await register('dsh-native', { modelProfileId: 'default' });
  assert.deepEqual(await read(preset), [{ provider: KSYUN_DEFAULT_ROUTE, model: 'saved-model' }]);
  modelProfiles.pop();
  assert.deepEqual(await read(preset), [{ provider: KSYUN_DEFAULT_ROUTE, model: DEFAULT_KSYUN_MODEL }]);
  modelProfiles.push({ id: 'default', enabled: false, modelName: 'removed' });
  assert.deepEqual(await read(preset), []);
});

test('cloud deployments and managed defaults never borrow choices from another deployment', async () => {
  const { register, read } = admissionFor();
  const provider = 'agentkit-studio-cloud';
  const deployment = { id: 'dep_' + 'a'.repeat(32), model: '1214', models: ['1214', 'backup'] };
  const preset = await register('codex', {}, { source: 'studio-deployment', deployment, id: 'deployed' });
  deployment.models.push('1017');
  assert.deepEqual(await read(preset), [{ provider, model: '1214' }, { provider, model: 'backup' }]);
  for (const type of ['codex', 'ksxc']) {
    const managed = await register(type, {}, { source: 'agentengine-managed-runtime', managedRuntime: true,
      deployment: { DeploymentType: 'ManagedRuntime', model: 'irrelevant' } });
    assert.deepEqual(await read(managed), [{ provider, model: type === 'ksxc' ? 'agentengine-ksxc-default' : 'agentengine-runtime-default' }]);
  }
});

test('Studio-managed Harness selects the Agent primary and keeps bound alternatives after reopening', async () => {
  const cwd = process.cwd();
  const workspace = { workspaceRoot: cwd, managed: true,
    modelSelection: { provider: HARNESS_SERVICE_MODEL_PROVIDER, model: 'workspace-default' } };
  const runtime = createNativeEngineRuntime({ stateRoot: cwd, env: {},
    starHarness: { enabled: true, routes: [workspace], route: () => workspace } });
  const settings = { values: { modelProfiles: [
    { id: 'other', dshProvider: 'other-route', modelName: 'second' },
    { id: 'primary', dshProvider: 'fixture', modelName: 'first' },
    { id: 'alternate', dshProvider: 'fixture', modelName: 'second' },
  ] } };
  const agent = { metadata: { id: 'test-harness', revision: 1, local: true },
    spec: { runtime: { type: 'harness' }, bindings: { modelProfileId: 'primary', modelProfileIds: ['primary', 'alternate', 'gateway-only'] } } };
  const admission = new DshPresetAdmission({ getAgent: async () => agent, registry: { register: async () => () => {} },
    getActiveModel: async () => settings,
    getModelSelection: createAgentModelSelection({ dshModelSelection, agentStorePromise: { captureRevision() {} },
      models: { settings: () => settings.values, profile: modelName => ({ id: 'primary', modelName }) } }),
    resolveHarnessWorkspace: dir => runtime.serviceWorkspace(dir) });
  const first = await admission.ensure(agent.metadata.id, { cwd });
  const choices = [{ provider: 'fixture', model: 'first' }, { provider: 'fixture', model: 'second' }];
  assert.deepEqual(first.modelSelection, choices[0]);
  assert.deepEqual(await admission.modelChoices(first.presetId, cwd), choices);
  const reopened = await admission.ensure(agent.metadata.id, { cwd, requestedPresetId: first.presetId });
  assert.equal(reopened.reused, true);
  assert.deepEqual(await admission.modelChoices(reopened.presetId, cwd), choices);
  const admit = (revision, spec, options) => admission.ensure(agent.metadata.id, { cwd, ...options,
    agent: { ...agent, metadata: { ...agent.metadata, revision }, spec: { ...agent.spec, ...spec } } });
  const missing = { bindings: { modelProfileId: 'gateway-only' } };
  const history = await admit(2, missing, { allowUnavailableResources: true });
  assert.deepEqual(await admission.modelChoices(history.presetId, cwd), []);
  await assert.rejects(admit(2, missing), { code: 'NATIVE_ENGINE_MODEL_UNAVAILABLE' });
  const pinned = { sub_agents: [{ name: 'reader', instructions: 'Read', model_profile_id: 'primary' }] };
  const withChild = await admit(3, pinned);
  pinned.sub_agents[0].model_profile_id = 'alternate';
  assert.deepEqual(await admission.modelChoices(withChild.presetId, cwd), [choices[0]]);
  await assert.rejects(admit(4, pinned), { code: 'NATIVE_ENGINE_CHILD_MODEL_UNAVAILABLE' });
  const alias = await admit(5, { bindings: { modelProfileId: 'first' } });
  assert.deepEqual(alias.modelSelection, choices[0]);
  const legacy = await admit(6, { bindings: {} });
  assert.deepEqual(legacy.modelSelection, workspace.modelSelection);
  assert.deepEqual(await admission.modelChoices(legacy.presetId, cwd), [workspace.modelSelection]);
});

test('an external Harness keeps its own workspace model even when the Agent binds local profiles', async () => {
  const { register, read } = admissionFor({
    getActiveModel: () => ({ values: { modelProfiles: [{ id: 'unused', dshProvider: 'local', modelName: 'local' }] } }),
    resolveHarnessWorkspace: cwd => cwd && ({
      workspaceRoot: cwd, modelSelection: { provider: 'engine', model: cwd.slice(1), extra: 'private' },
    }),
  });
  const id = await register('harness', { modelProfileId: 'unused' });
  assert.deepEqual(await read(id, '/a'), [{ provider: 'engine', model: 'a' }]);
  assert.deepEqual(await read(id, '/b'), [{ provider: 'engine', model: 'b' }]);
});

test('retrying an unavailable Agent only restores its own choices and cannot undo a later switch', async () => {
  const { scopeSessionModels } = await import('../src/client/dsh/agent-model-scope.mjs');
  let current, calls = 0;
  const directory = { setModelScope(scope) { current = scope; return () => { current = undefined; }; } };
  const host = { async presetModels() {
    if (++calls === 1) throw new Error('temporary outage');
    return { models: [{ provider: 'chosen', model: 'chat' }] };
  } };
  const release = scopeSessionModels(directory, host, 'agentkit-studio-agent-a-r1', '/work');
  await Promise.resolve();
  assert.equal(current.accepts('other', 'chat'), false);
  const retry = current.retry;
  await retry();
  assert.equal(current.accepts('chosen', 'chat'), true);
  assert.equal(current.accepts('other', 'chat'), false);
  release();
  await retry();
  assert.equal(calls, 2);
  assert.equal(current, undefined);
});

test('a late Agent response cannot expose models from the previous selection or change ordinary Sessions', async () => {
  const { scopeSessionModels } = await import('../src/client/dsh/agent-model-scope.mjs');
  let current;
  const directory = { setModelScope(scope) {
    current = scope;
    return () => { if (current === scope) current = undefined; };
  } };
  const first = Promise.withResolvers(), second = Promise.withResolvers();
  const requests = [first, second];
  const host = { presetModels: () => requests.shift().promise };
  const clearA = scopeSessionModels(directory, host, 'agentkit-studio-agent-a-r1', '/work');
  assert.equal(current.accepts('first', 'model'), false);
  clearA();
  const clearB = scopeSessionModels(directory, host, 'agentkit-studio-agent-b-r1', '/work');
  second.resolve({ models: [{ provider: 'second', model: 'model' }] });
  await second.promise;
  first.resolve({ models: [{ provider: 'first', model: 'model' }] });
  await first.promise;
  assert.equal(current.accepts('first', 'model'), false);
  assert.equal(current.accepts('second', 'model'), true);
  assert.equal(current.accepts('second', 'other'), false);
  assert.equal(current.saveDefault, false);
  clearB();
  const release = scopeSessionModels(directory, host, 'standard');
  assert.equal(current.accepts('agentkit-studio-cloud', 'deployment'), false);
  assert.equal(current.accepts('first', 'model'), true);
  assert.equal(current.accepts('second', 'other'), true);
  release();
  assert.equal(current, undefined);
});

test('clearing the Agent restores a valid previous choice including its effort, without changing the default', async () => {
  const { restoreOrdinaryModel } = await import('../src/client/dsh/agent-model-scope.mjs');
  const saved = [];
  const remote = {
    models: { catalog: async () => ({ ok: true, value: { default: { provider: 'work', model: 'default' }, groups: [
      { id: 'agentkit-studio-cloud', models: [{ id: 'default' }] }, { id: 'work', models: [{ id: 'default' }, { id: 'chosen' }] },
    ] } }) },
    session: { selectModel: async payload => { saved.push(payload); return { ok: true }; } },
  };
  await restoreOrdinaryModel(remote, 's', { provider: 'work', model: 'chosen', reasoningEffort: 'max' });
  await restoreOrdinaryModel(remote, 's', { provider: 'agentkit-studio-cloud', model: 'default' });
  assert.deepEqual(saved, [{ sessionId: 's', provider: 'work', model: 'chosen', reasoningEffort: 'max', saveDefault: false },
    { sessionId: 's', provider: 'work', model: 'default', saveDefault: false }]);
});
