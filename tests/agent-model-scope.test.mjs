import assert from 'node:assert/strict';
import test from 'node:test';
import { DshPresetAdmission } from '../src/agent-preset-admission.mjs';
import { createAgentRoutes } from '../src/host/routes/agents.mjs';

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

test('the same Harness preset uses only the model belonging to the session workspace', async () => {
  const { register, read } = admissionFor({ resolveHarnessWorkspace: cwd => cwd && ({
    workspaceRoot: cwd, modelSelection: { provider: 'engine', model: cwd.slice(1), extra: 'private' },
  }) });
  const id = await register('harness', { modelProfileId: 'unused' });
  assert.deepEqual(await read(id, '/a'), [{ provider: 'engine', model: 'a' }]);
  assert.deepEqual(await read(id, '/b'), [{ provider: 'engine', model: 'b' }]);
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
