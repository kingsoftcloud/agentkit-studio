import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DshPresetAdmission, dshPresetId } from '../src/agent-preset-admission.mjs';
import { createAgentStore } from '../src/agent-store.mjs';
import { createStudioBuild } from '../src/studio-build.mjs';
import { createAgentRoutes } from '../src/host/routes/agents.mjs';
import { restoreCloudSessionPreset, restoreLocalPresets } from '../src/preset-recovery.mjs';

function host(t, options = {}) {
  const catalog = new Set(['standard', 'custom']);
  const registry = {
    async register({ id }) {
      assert.ok(!catalog.has(id));
      catalog.add(id);
      return () => catalog.delete(id);
    },
  };
  const admission = new DshPresetAdmission({ registry, getAgent: async () => undefined, ...options });
  t.after(() => admission.dispose());
  const admit = agent => admission.ensure(agent.metadata.id, { agent });
  return { catalog, registry, admission, admit };
}

const local = (id, revision = 1) => ({
  metadata: { id, local: true, revision, name: '同名专家' }, spec: { runtime: { type: 'dsh-native' } },
});

test('deleting a local Agent retires every registered revision and Build, preserving other owners and surviving restart', async t => {
  const root = await mkdtemp(join(tmpdir(), 'studio-preset-delete-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = createAgentStore({ storeDir: join(root, 'agents') });
  const build = createStudioBuild({ storeDir: root });
  const first = await store.create({ name: '同名专家', runtimeType: 'dsh-native' });
  const id = first.metadata.id;
  await build.build({ agentId: id, agentName: first.metadata.name, revision: 1, spec: first.spec,
    metadata: first.metadata, bindings: first.bindings });
  await store.update(id, { name: '改名后' });
  const { catalog, admission, admit } = host(t);
  await restoreLocalPresets({ store, build, admission });
  assert.equal(catalog.size, 5);
  const other = await admit(local(id + '-another'));
  const team = await admit(local('team-role-012345678901234567890123'));
  const route = createAgentRoutes({ agentStorePromise: Promise.resolve(store), getAdmission: () => admission });
  const result = await route('agents/local-delete', { agentId: id });
  assert.equal(result.value.deleted, true);
  assert.deepEqual([...catalog], ['standard', 'custom', other.presetId, team.presetId]);
  assert.equal((await build.list(id)).length, 1, 'the deployment bundle must not be deleted');
  const restarted = host(t);
  await restoreLocalPresets({ store, build, admission: restarted.admission });
  assert.deepEqual([...restarted.catalog], ['standard', 'custom']);
  const restored = await store.restoreDraft({ definition: first, source: { kind: 'cloud-declaration' }, highestBuildRevision: 1 });
  assert.equal(restored.metadata.revision, 3);
  assert.ok(catalog.has((await admit(restored)).presetId));
});

test('a failed delete leaves the preset intact and a failed unmount cannot undo a successful delete', async t => {
  const agent = local('ar-local-1234567890abcdef');
  const { admission, registry, admit, catalog } = host(t);
  const register = registry.register;
  registry.register = async row => {
    const remove = await register(row);
    return () => { if (row.id.endsWith('r1')) throw Error('cannot unmount'); remove(); };
  };
  await admit(agent);
  const second = local(agent.metadata.id, 2);
  const { presetId } = await admit(second);
  const store = { get: async () => second, remove: async () => { throw Error('busy'); } };
  const route = createAgentRoutes({ agentStorePromise: Promise.resolve(store), getAdmission: () => admission });
  const remove = () => route('agents/local-delete', { agentId: agent.metadata.id });
  assert.equal((await remove()).ok, false);
  assert.ok(catalog.has(presetId));
  store.remove = async () => ({ deleted: true });
  assert.equal((await remove()).value.deleted, true);
  assert.ok(!catalog.has(presetId));
});

test('deleting a previously selected Studio preset restores the configured default without overriding another choice', async t => {
  const changes = [];
  const settings = {
    describe: () => [{ ns: 'agent-preset-registry', value: { selectedDefault: registry.defaultId }, revision: 7 }],
    mutate: async (...args) => { changes.push(args); registry.defaultId = 'standard'; },
  };
  const { catalog, registry, admission, admit } = host(t, { getSettings: () => settings });
  const id = 'ar-local-abcdef1234567890';
  registry.defaultId = (await admit(local(id))).presetId;
  await admission.releaseAgent(id, { local: true, revision: 1 });
  assert.equal(registry.defaultId, 'standard');
  assert.deepEqual([...catalog], ['standard', 'custom']);
  registry.defaultId = 'custom';
  await admit(local(id, 2));
  await admission.releaseAgent(id, { local: true, revision: 2 });
  assert.equal(registry.defaultId, 'custom');
  assert.deepEqual(changes, [['agent-preset-registry', [{ op: 'unset', path: ['selectedDefault'] }], 7]]);
});

test('deletion during registry mount retires the late result without taking the selected default or a restored revision', async t => {
  const { admission, registry, admit, catalog } = host(t);
  const id = 'ar-local-abcdef1234567890';
  registry.defaultId = (await admit(local(id))).presetId;
  const gate = Promise.withResolvers(), entered = Promise.withResolvers();
  const register = registry.register;
  registry.register = async row => { entered.resolve(); await gate.promise; return register(row); };
  const pending = admit(local(id, 2));
  await entered.promise;
  await admission.releaseAgent(id, { local: true, revision: 2 });
  gate.resolve();
  await assert.rejects(pending, { code: 'DSH_PRESET_ROUTE_UNAVAILABLE' });
  await assert.rejects(admit(local(id, 2)), { code: 'DSH_PRESET_ROUTE_UNAVAILABLE' });
  const next = await admit(local(id, 3));
  assert.deepEqual([...catalog], ['standard', 'custom', registry.defaultId, next.presetId]);
});

test('an unconfirmed ManagedRuntime delete keeps its preset, a confirmed delete also fences stale catalog replies', async t => {
  const id = 'ar-managed';
  const agent = { ...local(id), metadata: { id, local: false }, source: 'agentengine-managed-runtime',
    managedRuntime: true, deployment: { DeploymentType: 'ManagedRuntime' } };
  const { admission, admit, catalog } = host(t);
  const { presetId } = await admit(agent);
  let confirmed = false;
  const route = createAgentRoutes({
    serverClientPromise: Promise.resolve({ getAgent: async () => agent }),
    deploymentClientPromise: Promise.resolve({ forAgent: () => ({ remove: async () => ({ data: { Deleted: confirmed } }) }) }),
    getAdmission: () => admission,
  });
  const remove = () => route('agents/managed-delete', { agentId: id });
  assert.equal((await remove()).ok, false);
  assert.ok(catalog.has(presetId));
  confirmed = true;
  assert.equal((await remove()).ok, true);
  assert.ok(!catalog.has(presetId));
  await assert.rejects(admit(agent), { code: 'DSH_PRESET_ROUTE_UNAVAILABLE' });
});

test('an archived deployment only restores the requested history preset, never a sibling or a fresh admission', async t => {
  const id = 'ar-deleted';
  const snapshot = revision => ({
    ...local(id), source: 'studio-deployment', metadata: { id, local: false, revision },
    deployment: { id: 'dep_0123456789abcdef0123456789abcdef', state: 'DELETED' },
  });
  const { admission, admit, catalog } = host(t, { getAgent: async () => { throw Object.assign(Error('deleted'), { code: 'DEPLOYMENT_DELETED' }); } });
  const deployments = async () => ({ agents: { recover: async () => ({ items: [snapshot(1), snapshot(2)] }) } });
  await admission.releaseAgent(id, { local: false });
  const saved = dshPresetId(id, 2);
  await restoreCloudSessionPreset(saved, admission, deployments);
  assert.deepEqual([...catalog], ['standard', 'custom', saved]);
  await assert.rejects(restoreCloudSessionPreset(dshPresetId(id, 3), admission, deployments), { code: 'DEPLOYMENT_DELETED' });
  await assert.rejects(admit(snapshot(2)), { code: 'DSH_PRESET_ROUTE_UNAVAILABLE' });
});
