import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentCatalog } from '../src/agent-catalog.mjs';
import { createDeploymentStore } from '../src/deployment-store.mjs';
import { createAgentRoutes } from '../src/host/routes/agents.mjs';
import { createAgentServices } from '../src/host/services/agents.mjs';
import { createStudioDeployments } from '../src/studio-deployments.mjs';
import { sha256 } from '../src/portable-resources.mjs';
import { createProductClient } from '../src/remote/control-client.mjs';

const localId = 'ar-local-0123456789abcdef';
const otherLocalId = 'ar-local-f0123456789abcde';
const cloudId = 'ar-cloud-one';
const local = { metadata: { id: localId, name: 'Local Agent', revision: 2, local: true }, spec: { runtime: { type: 'dsh-native' } } };
const cloud = {
  metadata: { id: cloudId, name: 'Cloud Agent', status: 'RUNNING' },
  spec: {
    runtime: { type: 'dsh-native', secret: 'raw-cloud-runtime-token' },
    description: 'Remote definition', instructions: { system: 'Cloud prompt' },
    bindings: { plugins: [{ config: { binding: { resource: { id: 'kb-test', kind: 'knowledge-base', token: 'raw-cloud-plugin-token' } } } }] },
  },
  source: 'agentengine-managed-runtime', managedRuntime: true,
  deployment: { state: 'RUNNING', available: true, secret: 'raw-cloud-secret' },
  QuickAccess: { ApiKey: 'raw-cloud-api-key' },
};
const receipt = (number, changes = {}) => ({
  id: 'dep_' + String(number).padStart(32, '0'),
  agentId: localId, cloudAgentId: cloudId, state: 'READY', buildId: 'build-1', revision: 1,
  ...changes,
});

function setup({ receipts = async () => [], getAgent = async () => cloud, hasLocal = true, localAgents = hasLocal ? [local] : [], managedAgents,
  releaseScope = async () => null, listLocalAgents = async () => localAgents } = {}) {
  const calls = { receipts: 0, cloud: [], local: [], frozen: [], managed: [] };
  const build = {
    list: async () => [{ id: 'build-1', revision: 1 }],
    resolve: async (agentId, buildId) => {
      calls.frozen.push([agentId, buildId]);
      return { ...local, metadata: { ...local.metadata, revision: 1 }, buildId };
    },
  };
  const store = {
    list: listLocalAgents,
    get: async agentId => { calls.local.push(agentId); return localAgents.find(agent => agent.metadata.id === agentId) || null; },
  };
  const server = { getAgent: async (id, options) => { calls.cloud.push(id); return getAgent(id, options); } };
  const catalog = createAgentCatalog({ store: async () => store, builds: build.list,
    managedAgents: managedAgents && (async query => { calls.managed.push(query); return managedAgents(); }) });
  const run = createAgentRoutes({
    agentStorePromise: Promise.resolve(store), studioBuildPromise: Promise.resolve({ build }),
    serverClientPromise: Promise.resolve(server), agentCatalogPromise: Promise.resolve(catalog),
    deployments: async () => ({ workbenchReceipts: async () => { calls.receipts++; return receipts(); }, workbenchReleaseScope: releaseScope }),
  });
  const remote = createProductClient({ rpc: { call: async (_channel, endpoint, payload, signal) => run(endpoint, payload, signal) } },
    { window: { location: { hash: '' } } });
  return { calls, remote, run };
}

test('workbench list batches scoped receipts and preserves local history, without a cloud detail request', async () => {
  const records = [
    receipt(1, { cloudAgentId: null, state: 'CREATE_UNKNOWN' }),
    receipt(2, { state: 'DELETED' }),
    receipt(3, { agentId: otherLocalId }),
  ];
  const { calls, remote, run } = setup({ receipts: async () => records });

  const result = await remote.agentWorkbenchList({ page: 1, pageSize: 1, query: 'Local' });
  assert.equal(result.total, 1);
  assert.equal(result.pageSize, 1);
  assert.deepEqual(result.items, [{
    localAgent: { ...local, builds: [{ id: 'build-1', revision: 1 }] },
    deployments: records.slice(0, 2).map(({ id, state, cloudAgentId, region, environment }) => ({ id, state, cloudAgentId, region, environment })),
    cloudStatus: 'unknown',
  }]);
  assert.equal((await run('agents/list', { source: 'local' })).value.items[0].metadata.id, localId);
  assert.equal(calls.receipts, 1);
  assert.deepEqual(calls.cloud, []);
});

test('unified workbench joins exact cloud receipts and searches and filters before paging', async () => {
  const unresolvedId = 'ar-local-0123456789abc000';
  const orphanId = 'ar-cloud-orphan';
  const sameNameId = 'ar-cloud-same-name';
  const draft = id => ({ ...local, metadata: { ...local.metadata, id } });
  const { remote, calls } = setup({
    localAgents: [local, draft(otherLocalId), draft(unresolvedId)],
    receipts: async () => [
      receipt(1, { runtime: 'dsh-native' }),
      receipt(2, { cloudAgentId: 'ar-cloud-pending', state: 'UPDATE_UNKNOWN' }),
      receipt(3, { agentId: otherLocalId, cloudAgentId: 'ar-cloud-deleted', state: 'DELETED' }),
      receipt(4, { agentId: unresolvedId, cloudAgentId: null, state: 'CREATE_UNKNOWN' }),
      receipt(5, { agentId: 'ar-local-0123456789abc009', cloudAgentId: orphanId, runtime: 'codex', agentName: 'Retained instance' }),
    ],
    managedAgents: async () => ({ items: [cloud, { ...cloud, metadata: { id: sameNameId, name: local.metadata.name } }], warnings: [] }),
  });
  const result = await remote.agentWorkbenchList({ source: 'all' });
  const byId = new Map(result.items.map(row => [row.agent.metadata.id, row]));
  assert.equal(result.total, 5);
  assert.equal(byId.has(cloudId), false);
  assert.equal(byId.get(localId).presence, 'linked');
  assert.equal(byId.get(localId).cloudStatus, 'selection-required');
  assert.deepEqual(byId.get(localId).agent, byId.get(localId).localAgent);
  assert.equal(byId.get(localId).cloudAgent.metadata.id, cloudId);
  assert.doesNotMatch(JSON.stringify(byId.get(localId).cloudAgent), /raw-cloud/);
  assert.equal(byId.get(otherLocalId).presence, 'local-only');
  assert.equal(byId.get(unresolvedId).presence, 'unknown');
  assert.equal(byId.get(orphanId).presence, 'cloud-only');
  assert.equal(byId.get(orphanId).agent.deployment.id, receipt(5).id);
  assert.equal(byId.get(orphanId).localAgent, null);
  assert.equal(byId.get(sameNameId).presence, 'cloud-only');
  assert.equal(byId.has('ar-cloud-deleted'), false);

  const searched = await remote.agentWorkbenchList({ source: 'all', filter: 'linked', query: 'Cloud Agent', pageSize: 1 });
  assert.equal(searched.total, 1);
  assert.equal(searched.items[0].agent.metadata.id, localId);
  const localOnly = await remote.agentWorkbenchList({ source: 'all', filter: 'local-only', query: 'Local Agent', pageSize: 1 });
  assert.equal(localOnly.total, 1);
  assert.equal(localOnly.items[0].agent.metadata.id, otherLocalId);
  assert.equal(calls.receipts, 3);
  assert.equal(calls.managed.length, 3);
  assert.equal(calls.managed.every(query => query.query === '' && query.preservePartial), true);
  assert.deepEqual(calls.cloud, []);
});

test('unified workbench keeps partial cloud rows and warns when associations are unavailable or ambiguous', async () => {
  const warnings = [{ code: 'CLOUD_CATALOG_UNAVAILABLE', message: 'partial' }];
  const { remote } = setup({
    receipts: async () => { throw Error('scope unavailable'); },
    managedAgents: async () => ({ items: [cloud], warnings }),
  });
  const unscoped = await remote.agentWorkbenchList({ source: 'all' });
  assert.equal(unscoped.total, 2);
  assert.equal(unscoped.items.every(row => row.presence === 'unknown'), true);
  assert.deepEqual(unscoped.warnings.map(warning => warning.code), ['CLOUD_CATALOG_UNAVAILABLE', 'DEPLOYMENT_SCOPE_UNAVAILABLE']);
  assert.equal((await remote.agentWorkbenchList({ source: 'all', filter: 'local-only' })).total, 0);

  const ambiguous = setup({
    receipts: async () => [receipt(1), receipt(2, { agentId: otherLocalId })],
    managedAgents: async () => ({ items: [cloud], warnings: [] }),
  });
  const result = await ambiguous.remote.agentWorkbenchList({ source: 'all' });
  assert.equal(result.total, 2);
  assert.equal(result.items.every(row => row.presence === 'unknown'), true);
  assert.deepEqual(result.warnings.map(warning => warning.code), ['DEPLOYMENT_LINK_AMBIGUOUS']);
});

test('an independently restored release joins the exact cloud Agent without creating a deployment link', async () => {
  const authorityScope = 'a'.repeat(64);
  const environment = 'pre-online';
  const restored = { ...local, metadata: { ...local.metadata, restoreSource: {
    type: 'release', cloudAgentId: cloudId, authorityScope, environment, releaseId: 'release-one', releaseGeneration: 4,
  } } };
  let scope = { authorityScope, environment };
  const { remote } = setup({ localAgents: [restored], managedAgents: async () => ({ items: [cloud] }), releaseScope: async () => scope });
  const unified = await remote.agentWorkbenchList({ source: 'all', filter: 'linked', query: 'Cloud Agent' });
  assert.equal(unified.total, 1);
  assert.equal(unified.items[0].localAgent.metadata.id, localId);
  assert.equal(unified.items[0].cloudAgent.metadata.id, cloudId);
  assert.deepEqual(unified.items[0].deployments, []);
  for (const agentId of [localId, cloudId]) {
    const detail = await remote.agentWorkbench({ agentId });
    assert.equal(detail.localAgent.metadata.id, localId);
    assert.equal(detail.cloudAgent.metadata.id, cloudId);
    assert.equal(detail.cloudStatus, 'available');
    assert.equal(detail.selectedDeploymentId, null);
    assert.equal(detail.frozenAgent, null);
    assert.deepEqual(detail.deployments, []);
    assert.deepEqual(detail.restoredReleaseTarget, { cloudAgentId: cloudId, environment });
  }

  for (const newScope of [{ authorityScope: 'b'.repeat(64), environment }, { authorityScope, environment: 'online' }]) {
    scope = newScope;
    const unlinked = await remote.agentWorkbenchList({ source: 'all' });
    assert.equal(unlinked.total, 2);
    assert.equal(unlinked.items.find(row => row.agent.metadata.id === localId).cloudAgent, null);
    assert.equal((await remote.agentWorkbench({ agentId: localId })).cloudAgent, null);
    assert.equal((await remote.agentWorkbench({ agentId: cloudId })).localAgent, null);
  }
  const duplicate = { ...restored, metadata: { ...restored.metadata, id: otherLocalId } };
  const ambiguous = setup({ localAgents: [restored, duplicate], managedAgents: async () => ({ items: [cloud] }),
    releaseScope: async () => ({ authorityScope, environment }) });
  assert.equal((await ambiguous.remote.agentWorkbenchList({ source: 'all', filter: 'linked' })).total, 0);
  assert.equal((await ambiguous.remote.agentWorkbench({ agentId: cloudId })).localAgent, null);
});

test('a formally attached physical candidate stays under its restored logical Agent', async () => {
  const authorityScope = 'a'.repeat(64);
  const environment = 'pre-online';
  const restored = { ...local, metadata: { ...local.metadata, restoreSource: {
    type: 'release', cloudAgentId: cloudId, authorityScope, environment,
  } } };
  const candidateCloudId = 'ar-new-candidate';
  const candidateCloud = { ...cloud, metadata: { ...cloud.metadata, id: candidateCloudId } };
  const candidate = receipt(1, { cloudAgentId: candidateCloudId, formalReleaseLogicalAgentId: cloudId, runtime: 'dsh-native' });
  let scopedAuthority = authorityScope;
  const { remote } = setup({ localAgents: [restored], receipts: async () => [candidate],
    managedAgents: async () => ({ items: [cloud, candidateCloud] }),
    getAgent: async id => id === cloudId ? cloud : candidateCloud,
    releaseScope: async () => ({ authorityScope: scopedAuthority, environment }),
  });
  const result = await remote.agentWorkbenchList({ source: 'all' });
  assert.equal(result.total, 1);
  assert.equal(result.items[0].cloudAgent.metadata.id, cloudId);
  assert.equal(result.items[0].deployments[0].formalReleaseLogicalAgentId, cloudId);
  for (const agentId of [localId, cloudId]) {
    const detail = await remote.agentWorkbench({ agentId });
    assert.equal(detail.selectedDeploymentId, null);
    assert.equal(detail.cloudAgent.metadata.id, cloudId);
    assert.deepEqual(detail.restoredReleaseTarget, { cloudAgentId: cloudId, environment });
    assert.deepEqual(detail.deployments, [candidate]);
  }
  const physical = await remote.agentWorkbench({ agentId: localId, deploymentId: candidate.id });
  assert.equal(physical.selectedDeploymentId, candidate.id);
  assert.equal(physical.cloudAgent.metadata.id, candidateCloudId);
  scopedAuthority = 'b'.repeat(64);
  const unconfirmed = await remote.agentWorkbench({ agentId: localId });
  assert.equal(unconfirmed.cloudAgent, null);
  assert.equal(unconfirmed.restoredReleaseTarget, undefined);
  assert.equal(unconfirmed.cloudStatus, 'unknown');
});

test('standalone cloud detail remains authorized when the local draft inventory is unavailable', async () => {
  let scopeReads = 0;
  const { remote, calls } = setup({
    listLocalAgents: async () => { throw Error('local draft inventory is unavailable'); },
    releaseScope: async () => { scopeReads++; return null; },
  });
  const detail = await remote.agentWorkbench({ agentId: cloudId });
  assert.equal(detail.cloudStatus, 'available');
  assert.equal(detail.cloudAgent.metadata.id, cloudId);
  assert.equal(detail.localAgent, null);
  assert.deepEqual(detail.deployments, []);
  assert.deepEqual(calls.cloud, [cloudId]);
  assert.equal(scopeReads, 0);
});

test('unified inventory keeps the verified first Server page when a later page fails', async t => {
  const storeDir = await mkdtemp(join(tmpdir(), 'studio-workbench-partial-'));
  t.after(() => rm(storeDir, { recursive: true, force: true }));
  const { agentCatalogPromise } = createAgentServices({
    storeDir,
    deployments: async () => ({ agents: { list: async () => ({ items: [], warnings: [] }) } }),
    serverClientPromise: Promise.resolve({ listAgents: async ({ page }) => {
      if (page > 1) throw Error('later cloud page unavailable');
      return { items: [cloud], total: 2 };
    } }),
  });
  const catalog = await agentCatalogPromise;
  const unified = await catalog.inventory({ includeDeploymentProjections: false });
  assert.deepEqual(unified.cloud, [cloud]);
  assert.equal(unified.warnings[0].code, 'CLOUD_CATALOG_UNAVAILABLE');
  const legacy = await catalog.list({ source: 'cloud' });
  assert.deepEqual(legacy.items, []);
  assert.equal(legacy.warnings[0].code, 'CLOUD_CATALOG_UNAVAILABLE');
});

test('workbench multiple targets have no default and explicit choice reads only the matching cloud identity', async () => {
  const first = receipt(1);
  const second = receipt(2, { cloudAgentId: 'ar-cloud-two', buildId: 'build-2' });
  const { calls, remote } = setup({
    receipts: async () => [first, second, receipt(3, { agentId: otherLocalId })],
    getAgent: async id => ({ ...cloud, metadata: { ...cloud.metadata, id } }),
  });
  const unselected = await remote.agentWorkbench({ agentId: localId });
  assert.equal(unselected.cloudStatus, 'selection-required');
  assert.equal(unselected.selectedDeploymentId, null);
  assert.equal(unselected.frozenAgent, null);
  assert.deepEqual(unselected.deployments, [first, second]);
  assert.deepEqual(calls.cloud, []);
  await assert.rejects(remote.agentWorkbench({ agentId: localId, deploymentId: receipt(3).id }), { code: 'AGENT_WORKBENCH_NOT_FOUND' });

  const selected = await remote.agentWorkbench({ agentId: localId, deploymentId: second.id });
  assert.equal(selected.selectedDeploymentId, second.id);
  assert.equal(selected.frozenAgent.buildId, 'build-2');
  assert.equal(selected.cloudAgent.id, second.cloudAgentId);
  assert.equal(selected.cloudAgent.spec.description, 'Remote definition');
  assert.equal(selected.cloudAgent.spec.instructions.system, 'Cloud prompt');
  assert.equal(selected.cloudAgent.spec.bindings.plugins[0].config.binding.resource.id, 'kb-test');
  assert.equal(selected.cloudStatus, 'available');
  assert.deepEqual(calls.frozen, [[localId, 'build-2']]);
  assert.deepEqual(calls.cloud, [second.cloudAgentId]);
  assert.doesNotMatch(JSON.stringify(selected.cloudAgent), /raw-cloud/);
});

test('unavailable receipt scope and failed cloud reads never look like a confirmed absence', async () => {
  const offline = async () => { throw new Error('offline'); };
  const unscoped = setup({ receipts: offline });
  const list = await unscoped.remote.agentWorkbenchList();
  assert.equal(list.items[0].cloudStatus, 'unknown');
  assert.equal(list.warnings[0].code, 'DEPLOYMENT_SCOPE_UNAVAILABLE');
  const localDetail = await unscoped.remote.agentWorkbench({ agentId: localId });
  assert.equal(localDetail.cloudStatus, 'unknown');
  assert.equal(localDetail.localAgent.metadata.id, localId);
  assert.deepEqual(unscoped.calls.cloud, []);

  const unknownTarget = receipt(1, { cloudAgentId: null, state: 'CREATE_UNKNOWN' });
  const unknown = setup({ receipts: async () => [unknownTarget], getAgent: offline });
  const pending = await unknown.remote.agentWorkbench({ agentId: localId });
  assert.equal(pending.selectedDeploymentId, unknownTarget.id);
  assert.equal(pending.cloudStatus, 'unknown');
  assert.deepEqual(unknown.calls.cloud, []);

  const linked = setup({ receipts: async () => [receipt(1)], getAgent: offline });
  const detail = await linked.remote.agentWorkbench({ agentId: localId });
  assert.equal(detail.cloudStatus, 'unknown');
  assert.equal(detail.warnings[0].code, 'CLOUD_AGENT_UNAVAILABLE');
  assert.equal(detail.frozenAgent.buildId, 'build-1');
  assert.deepEqual(linked.calls.cloud, [cloudId]);
});

test('standalone cloud view enforces the catalog runtime policy and never treats cloud identity as local', async () => {
  const unrelated = receipt(1, { cloudAgentId: 'ar-cloud-other' });
  const { remote, calls } = setup({ receipts: async () => [unrelated] });
  const detail = await remote.agentWorkbench({ agentId: cloudId });
  assert.equal(detail.cloudAgent.metadata.id, cloudId);
  assert.equal(detail.localAgent, null);
  assert.deepEqual(detail.deployments, []);
  assert.deepEqual(calls.local, []);
  await assert.rejects(remote.agentWorkbench({ agentId: 'ar-local-invalid' }), { code: 'INVALID_AGENT_ID' });
  await assert.rejects(remote.agentWorkbench({ agentId: cloudId, deploymentId: unrelated.id }), { code: 'AGENT_WORKBENCH_NOT_FOUND' });

  const unsupported = setup({ getAgent: async () => ({ ...cloud, spec: { runtime: { type: 'harness' } } }) });
  await assert.rejects(unsupported.remote.agentWorkbench({ agentId: cloudId }), { code: 'AGENT_WORKBENCH_NOT_FOUND' });
  const mismatch = setup({ getAgent: async () => ({ ...cloud, metadata: { id: 'ar-cloud-other' } }) });
  const result = await mismatch.remote.agentWorkbench({ agentId: cloudId });
  assert.equal(result.cloudAgent, null);
  assert.equal(result.cloudStatus, 'unknown');
  assert.equal(result.warnings[0].code, 'CLOUD_AGENT_ID_MISMATCH');
});

test('the workbench receipt reader excludes other account and region scopes without altering the shared list', async t => {
  const storeDir = await mkdtemp(join(tmpdir(), 'studio-workbench-receipts-'));
  t.after(() => rm(storeDir, { recursive: true, force: true }));
  const store = createDeploymentStore({ storeDir });
  const cloudServerUrl = 'https://test.example';
  let values = { cloudServerUrl, cloudRegion: 'cn-beijing-6', cloudAccessKey: 'fake-key-one', cloudSecretKey: 'fake-secret' };
  const service = createStudioDeployments({ storeDir, configuration: { resolve: async () => ({ values }) } });
  const insert = async (region, accessKey, request) => (await store.create({
    credentialScope: sha256(JSON.stringify([cloudServerUrl, region, '', accessKey])),
    agentId: localId, buildId: 'build-1', revision: 1, image: {},
  }, request)).record;
  const current = await insert('cn-beijing-6', 'fake-key-one', 'current-scope');
  const otherAccount = await insert('cn-beijing-6', 'fake-key-two', 'account-scope');
  const otherRegion = await insert('cn-shanghai-2', 'fake-key-one', 'region-scope');

  assert.deepEqual((await service.workbenchReceipts()).map(item => item.id), [current.id]);
  assert.equal((await service.workbenchReceipts())[0].cloudAgentId, null);
  assert.equal((await service.workbenchReceipts())[0].state, 'PREPARED');
  assert.deepEqual(new Set((await service.list()).items.map(item => item.id)), new Set([current.id, otherAccount.id, otherRegion.id]));
  values = { ...values, cloudAccessKey: 'fake-key-two' };
  assert.deepEqual((await service.workbenchReceipts()).map(item => item.id), [otherAccount.id]);
  values = { ...values, cloudSecretKey: '' };
  await assert.rejects(service.workbenchReceipts(), { code: 'DEPLOYMENT_SCOPE_UNAVAILABLE' });
});
