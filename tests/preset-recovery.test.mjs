import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DshPresetAdmission,dshPresetId} from '../src/agent-preset-admission.mjs';
import {createAgentStore} from '../src/agent-store.mjs';
import {createStudioBuild} from '../src/studio-build.mjs';
import {restoreLocalPresets,createStartupReconciler,restoreCloudSessionPreset} from '../src/preset-recovery.mjs';

test('registry retirement ignores late catalog rows and suppresses cancellation warnings', async () => {
  const received = [], warnings = [], admitted = [];
  const catalog = Promise.withResolvers();
  const control = new AbortController();
  const recovery = createStartupReconciler({
    store: { list: async () => [] }, build: {},
    deployments: async () => ({ agents: { recover: () => catalog.promise } }),
    managedAgents: signal => {
      received.push(signal);
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    },
    warn: message => warnings.push(message),
  });
  const admission = { registry: {}, ensure: async id => admitted.push(id) };
  await recovery.run(admission, control.signal);
  assert.equal(received[0], control.signal);
  control.abort();
  catalog.resolve({ items: [{ metadata: { id: 'late' } }] });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(admitted, []);
  assert.deepEqual(warnings, []);
});

test('cold session recovery admits an unlisted cloud Agent only under its saved preset', async () => {
  const agentId = 'ar-20261204192044-12345678';
  const current = {
    source: 'agentengine-managed-runtime',
    managedRuntime: true,
    metadata: { id: agentId, revision: 1 },
    deployment: { DeploymentType: 'ManagedRuntime' },
    spec: { runtime: { type: 'ksxc' } },
  };
  const lookups = [];
  const presets = [];
  const admission = new DshPresetAdmission({
    getAgent: async id => { lookups.push(id); return current; },
    registry: { register: async value => { presets.push(value.id); } },
  });
  await restoreCloudSessionPreset('standard', admission);
  await restoreCloudSessionPreset(dshPresetId('ar-local-1234567890abcdef', 1), admission);
  assert.deepEqual(lookups, []);
  const savedPreset = dshPresetId(agentId, 1);
  await restoreCloudSessionPreset(savedPreset, admission);
  assert.deepEqual(lookups, [agentId]);
  assert.deepEqual(presets, [savedPreset]);
  await assert.rejects(restoreCloudSessionPreset(dshPresetId(agentId, 2), admission),
    { code: 'DSH_PRESET_ROUTE_UNAVAILABLE' });
  assert.deepEqual(presets, [savedPreset]);
});

test('cold session recovery accepts the exact saved Studio deployment version', async () => {
  const agentId = 'ar-20261204192044-12345678';
  const version = 'upd_16a900389f484a408baf0188ae232821';
  const registered = [];
  const admission = new DshPresetAdmission({
    getAgent: async id => {
      assert.equal(id, agentId);
      return {
        source: 'studio-deployment', metadata: { id, revision: 3, local: false },
        deployment: { id: 'dep_0123456789abcdef0123456789abcdef', versionId: version },
        spec: { runtime: { type: 'dsh-native' } },
      };
    },
    registry: { register: async preset => { registered.push(preset.id); } },
  });
  const savedPreset = dshPresetId(agentId, 3, version);
  await restoreCloudSessionPreset(savedPreset, admission);
  assert.deepEqual(registered, [savedPreset]);
  await assert.rejects(restoreCloudSessionPreset(dshPresetId(agentId, 3, 'upd_previous'), admission), { code: 'DSH_PRESET_ROUTE_UNAVAILABLE' });
  assert.deepEqual(registered, [savedPreset]);
});

test('verified older builds recover both the frozen Build and the original revision preset', async () => {
  const root=await mkdtemp(join(tmpdir(),'preset-recovery-'));
  try {
    const store=createAgentStore({storeDir:join(root,'agents')}),build=createStudioBuild({storeDir:root});
    const first=await store.create({name:'Original',spec:{instructions:{system:'original'}}});
    await build.build({agentId:first.metadata.id,agentName:first.metadata.name,revision:1,spec:first.spec,bindings:first.bindings,metadata:first.metadata});
    await store.update(first.metadata.id,{name:'Latest',spec:{instructions:{system:'latest'}}});
    await rm(join(root,'agents','revisions'),{recursive:true,force:true}); // pre-history installation
    const admitted=[], options=[];
    await restoreLocalPresets({store,build,admission:{ensure:async (_id,request)=>{options.push(request); admitted.push(request.agent)}}});
    assert.equal(admitted.length,3);
    assert.equal(admitted.find(agent=>agent.metadata.revision===1&&!agent.buildId).spec.instructions.system,'original');
    assert.equal(admitted.find(agent=>agent.metadata.revision===2).spec.instructions.system,'latest');
    assert.ok(admitted.some(agent=>agent.buildId));
    assert.ok(options.every(request=>request.allowUnavailableResources === true));
    assert.equal((await store.getRevision(first.metadata.id,1)).metadata.name,'Original');
  } finally {await rm(root,{recursive:true,force:true});}
});


test('startup restores the exact historical preset even when its resources cannot be probed', async () => {
  const row = { metadata: { id: 'ar-local-0123456789abcdef', revision: 2, local: true },
    spec: { runtime: { type: 'dsh-native' }, bindings: { skills: ['retired-skill'] } } };
  const presets = new Map();
  const admission = new DshPresetAdmission({ getAgent: async () => row,
    registry: { register: async preset => { presets.set(preset.id, preset); return () => presets.delete(preset.id); } },
    getSkillDefinitions: async () => { throw new Error('Skill Space unavailable'); } });
  await restoreLocalPresets({ store: { list: async () => [row], captureRevision: async () => {}, listRevisions: async () => [row] },
    build: { list: async () => [] }, admission });
  const presetId = dshPresetId(row.metadata.id, 2);
  assert.ok(presets.has(presetId), `agent-preset/not-found: Unknown agent preset: ${presetId}`);
  const runtime = presets.get(presetId).plugins.find(row => row.name.endsWith('/dsh-runtime-plugin'));
  assert.equal(runtime.config.agentRevision, 2);
  await admission.dispose();
});

test('historical preset recovery does not wait for new-session model admission', async () => {
  const records = ['1111111111111111', '2222222222222222'].map(id => ({
    metadata: { id: `ar-local-${id}`, revision: 1, local: true },
    spec: { runtime: { type: 'harness' }, bindings: { modelProfileId: 'directory-model' } },
  }));
  const presets = new Map();
  let release;
  const validation = new Promise(resolve => { release = resolve; });
  const selection = { provider: 'configured-route', model: 'directory-model' };
  const admission = new DshPresetAdmission({ getAgent: async id => records.find(row => row.metadata.id === id),
    getModelSelection: async () => { await validation; return selection; },
    registry: { register: async preset => { presets.set(preset.id, preset); return () => presets.delete(preset.id); } },
  });
  const recovery = restoreLocalPresets({
    store: { list: async () => records, captureRevision: async () => {}, listRevisions: async id => records.filter(row => row.metadata.id === id) },
    build: { list: async () => [] }, admission,
  });
  await new Promise(resolve => setImmediate(resolve));
  const recoveredWhileValidationPending = records.every(row => presets.has(dshPresetId(row.metadata.id, 1) + '-harness-service'));
  release();
  await recovery;
  try {
    assert.equal(recoveredWhileValidationPending, true, 'restoring persisted definitions must not require an external model directory for a new Session');
    const result = await admission.ensure(records[0].metadata.id);
    assert.deepEqual(result.modelSelection, selection, 'explicit admission must still resolve the requested model even after restoration');
    assert.equal(result.reused, true);
  } finally { await admission.dispose(); }
});

for (const earlyRegistry of [true, false]) test(`startup waits for local restoration with registry arriving ${earlyRegistry ? 'before' : 'after'} admission`, async () => {
  let admission, release;
  const admitted = [];
  const row = { metadata: { id: 'ar-local-0123456789abcdef', revision: 1 } };
  const gate = new Promise(resolve => { release = resolve; });
  const reconciler = createStartupReconciler({
    store: Promise.resolve({ list: async () => [row], captureRevision: async () => {}, listRevisions: async () => [row] }),
    build: Promise.resolve({ build: { list: async () => [] } }),
    getAdmission: () => admission,
    deployments: () => new Promise(() => {}), // offline cloud cannot delay local readiness
  });
  if (earlyRegistry) await reconciler.run();
  admission = { registry: {}, ensure: async (id) => { await gate; admitted.push(id); } };
  let ready = false;
  const first = reconciler.run().then(() => { ready = true; });
  const second = reconciler.run();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ready, false);
  release();
  await Promise.all([first, second]);
  assert.deepEqual(admitted, [row.metadata.id]);
});

test('a replacement registry recovers while the retiring registry is still settling', async () => {
  let release;
  const oldGate = new Promise(resolve => { release = resolve; });
  const row = { metadata: { id: 'ar-local-0123456789abcdef', revision: 1 } };
  const admitted = [];
  const reconciler = createStartupReconciler({
    store: Promise.resolve({ list: async () => [row], captureRevision: async () => {}, listRevisions: async () => [row] }),
    build: Promise.resolve({ build: { list: async () => [] } }), deployments: () => new Promise(() => {}),
  });
  const old = reconciler.run({ registry: {}, ensure: () => oldGate });
  await reconciler.run({ registry: {}, ensure: async id => { admitted.push(id); } });
  assert.deepEqual(admitted, [row.metadata.id]);
  release();
  await old;
});

test('recovery restores the independent route and legacy IDs can only use it', async () => {
  const row = {
    metadata: { id: 'ar-local-0123456789abcdef', revision: 2, local: true },
    spec: { runtime: { type: 'harness' }, bindings: { tools: ['read_workspace_file', 'run_command', 'component_status'] } },
  };
  const presets = new Map();
  const legacy = { provider: 'legacy', model: 'configured' };
  const modelSelection = { provider: 'harness-service', model: 'Harness' };
  const workspaceRoot = '/workspace/native-agent';
  const admission = new DshPresetAdmission({
    getAgent: async () => row,
    getModelSelection: async () => legacy,
    resolveHarnessWorkspace: () => ({ workspaceRoot, modelSelection }),
    registry: { register: async preset => { presets.set(preset.id, preset); return () => presets.delete(preset.id); } },
  });
  try {
    await restoreLocalPresets({
      store: { list: async () => [row], captureRevision: async () => {}, listRevisions: async () => [row] },
      build: { list: async () => [] }, admission,
    });
    const id = dshPresetId(row.metadata.id, 2);
    const original = await admission.ensure(row.metadata.id, { requestedPresetId: id });
    const service = await admission.ensure(row.metadata.id, { cwd: workspaceRoot });
    assert.deepEqual([...presets.keys()], [service.presetId, id]);
    assert.equal(original.runtime, 'native-engine');
    assert.deepEqual(original.modelSelection, modelSelection);
    assert.equal(service.runtime, 'native-engine');
    assert.equal(service.workspaceRoot, workspaceRoot);
    assert.deepEqual(service.modelSelection, modelSelection);
    assert.equal(service.reused, true);
    const tools = id => presets.get(id).plugins.find(plugin => plugin.id === 'studio-runtime').config.toolBindings;
    assert.deepEqual(tools(original.presetId), ['component_status']);
    assert.deepEqual(tools(service.presetId), ['component_status']);
  } finally { await admission.dispose(); }
});
