import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentCatalog } from '../src/agent-catalog.mjs';
import { localPublicationStatus } from '../src/agent-workbench-status.mjs';
import { createDeploymentStore } from '../src/deployment-store.mjs';
import { createAgentRoutes } from '../src/host/routes/agents.mjs';
import { createAgentServices } from '../src/host/services/agents.mjs';
import { createStudioDeployments } from '../src/studio-deployments.mjs';
import { sha256 } from '../src/portable-resources.mjs';
import { createProductClient } from '../src/remote/control-client.mjs';
import { createAgentEngineClient } from '../src/server-client.mjs';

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

function setup({ receipts = async () => [], deploymentService, getAgent = async () => cloud, hasLocal = true, localAgents = hasLocal ? [local] : [], managedAgents, configuration } = {}) {
  const calls = { receipts: 0, cloud: [], local: [], frozen: [], managed: [] };
  const build = {
    list: async () => [{ id: 'build-1', revision: 1 }],
    resolve: async (agentId, buildId) => {
      calls.frozen.push([agentId, buildId]);
      return { ...local, metadata: { ...local.metadata, revision: 1 }, buildId };
    },
  };
  const store = {
    list: async () => localAgents,
    get: async agentId => { calls.local.push(agentId); return localAgents.find(agent => agent.metadata.id === agentId) || null; },
  };
  const server = { getAgent: async (id, options, config) => { calls.cloud.push(id); return getAgent(id, options, config); } };
  const catalog = createAgentCatalog({ store: async () => store, builds: build.list,
    managedAgents: managedAgents && (async query => { calls.managed.push(query); return managedAgents(); }) });
  const run = createAgentRoutes({
    agentStorePromise: Promise.resolve(store), studioBuildPromise: Promise.resolve({ build }),
    serverClientPromise: Promise.resolve(server), agentCatalogPromise: Promise.resolve(catalog),
    configurationPromise: configuration && Promise.resolve(configuration),
    deployments: async () => deploymentService ?? { workbenchReceipts: async config => { calls.receipts++; return receipts(config); } },
  });
  const remote = createProductClient({ rpc: { call: async (_channel, endpoint, payload, signal) => run(endpoint, payload, signal) } },
    { window: { location: { hash: '' } } });
  return { calls, remote, run };
}

test('managed receipts preserve live version and safe cloud fields without inventing an available instance', async () => {
  const managed = receipt(1, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime', versionId: 'local-v2',
    revision: 2, platformVersionId: 'v1', versions: [{ id: 'local-v2', platformVersionId: 'v2' }] });
  const remoteAgent = { ...cloud, deployment: { ...cloud.deployment, observedVersionId: 'v1',
    ModelConfig: { Model: 'cloud-kscc', ApiKey: 'raw-cloud-secret' } }, spec: { ...cloud.spec,
    bindings: { modelProfileId: 'profile-kscc' }, memory: { enabled: true, token: 'raw-cloud-secret' } } };
  let items = [remoteAgent];
  const { remote } = setup({ receipts: async () => [managed], getAgent: async () => remoteAgent,
    managedAgents: async () => ({ items, warnings: [] }) });
  const all = { source: 'all' };
  const [linked] = (await remote.agentWorkbenchList(all)).items;
  assert.equal(linked.cloudAgent.deployment.observedVersionId, 'v1');
  assert.equal(linked.deployments[0].platformVersionId, 'v2');
  const detail = await remote.agentWorkbench({ agentId: localId });
  assert.equal(detail.frozenAgent, null);
  assert.equal(detail.warnings.at(-1).code, 'CLOUD_VERSION_CHANGED');
  assert.equal(detail.cloudAgent.spec.model, 'cloud-kscc');
  assert.equal(detail.cloudAgent.spec.bindings.modelProfileId, 'profile-kscc');
  assert.deepEqual(detail.cloudAgent.spec.memory, { enabled: true });
  assert.doesNotMatch(JSON.stringify(detail.cloudAgent), /raw-cloud/);
  items = [];
  const missing = await remote.agentWorkbenchList(all);
  assert.equal(missing.items[0].cloudStatus, 'unknown');
  assert.equal(missing.statusCounts.unknown, 1);
  assert.equal(missing.items[0].deployments[0].cloudAgentId, cloudId);
});

test('the workbench identifies the failed platform target without disclosing the error payload', async () => {
  const state = { Ready: false, Phase: 'FAILED', ObservedVersionId: 'v2', DesiredVersionId: 'v1',
    Error: { Message: 'private-deployment-log' } };
  const client = createAgentEngineClient({
    configuration: { resolve: async () => ({ values: { cloudServerUrl: 'http://127.0.0.1:8789', cloudServiceToken: 'local-token' } }) },
    fetchImpl: async () => Response.json({ Code: 0, Data: {
      Basic: { AgentId: cloudId, Status: 'RUNNING', Framework: 'dsh-native' },
      Deployment: { DeploymentType: 'ManagedRuntime' }, DeploymentState: state,
    } }),
  });
  const { remote } = setup({ receipts: async () => [], getAgent: client.getAgent });
  const read = async () => (await remote.agentWorkbench({ agentId: cloudId })).cloudAgent;
  const failed = await read();
  assert.equal(failed.deployment.failedVersionId, 'v1');
  assert.equal(failed.deployment.observedVersionId, null);
  assert.doesNotMatch(JSON.stringify(failed), /private-deployment-log/);
  state.Phase = 'DEPLOYING';
  assert.equal((await read()).deployment.failedVersionId, undefined);
});

test('a new Web version shows the live definition and explains the cloud chat target (#24406)', async () => {
  const managed = receipt(1, { name: cloud.metadata.name, runtime: 'dsh-native', deploymentType: 'ManagedRuntime', platformVersionId: 'studio-v1' });
  const { remote } = setup({ receipts: async () => [managed], getAgent: async () => ({
    ...cloud, deployment: { ...cloud.deployment, observedVersionId: 'web-v2' },
  }) });
  const detail = await remote.agentWorkbench({ agentId: localId });
  assert.equal(detail.frozenAgent, null);
  assert.equal(detail.cloudAgent.deployment.observedVersionId, 'web-v2');
  assert.equal(detail.cloudAgent.spec.instructions.system, 'Cloud prompt');
  assert.match(detail.warnings.at(-1).message, /对话将使用当前云端版本/);
});

test('a known cloud rollback restores the frozen build only after deployment verification', async () => {
  let current = receipt(1, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime', versionId: 'second',
    buildId: 'build-2', revision: 2, versions: [{ id: 'initial', platformVersionId: 'v1' }, { id: 'second', platformVersionId: 'v2' }] });
  let verified = false;
  const { remote } = setup({
    getAgent: async () => ({ ...cloud, deployment: { ...cloud.deployment, observedVersionId: 'v1' } }),
    deploymentService: {
      workbenchReceipts: async () => [current],
      refresh: async id => {
        assert.equal(id, current.id);
        if (!verified) throw Error('verification unavailable');
        current = { ...current, versionId: 'initial', revision: 1, buildId: 'build-1' };
        return current;
      },
    },
  });
  const read = () => remote.agentWorkbench({ agentId: cloudId });
  const blocked = await read();
  assert.equal(blocked.frozenAgent, null);
  assert.equal(blocked.warnings.at(-1).code, 'CLOUD_VERSION_CHANGED');
  verified = true;
  const restored = await read();
  assert.deepEqual(restored.warnings, []);
  assert.equal(restored.frozenAgent.buildId, 'build-1');
  assert.equal(restored.deployments[0].versionId, 'initial');
  assert.equal(restored.localAgent.metadata.revision, 2);
});

test('the list verifies an omitted running version for a published local draft, like the detail page', async () => {
  const managed = receipt(1, { deploymentType: 'ManagedRuntime', revision: 2, platformVersionId: 'cloud-v2' });
  let observedVersionId = 'cloud-v2';
  let observedId = cloudId;
  let verify = true;
  const { remote, calls } = setup({
    receipts: async () => [managed],
    managedAgents: async () => ({ items: [cloud], warnings: [] }),
    getAgent: async () => {
      if (!verify) throw Error('GetAgent unavailable');
      return { ...cloud, metadata: { ...cloud.metadata, id: observedId },
        deployment: { ...cloud.deployment, observedVersionId } };
    },
  });
  const state = ({ localAgent, deployments, cloudStatus, cloudAgent }) =>
    localPublicationStatus(localAgent, deployments, cloudStatus, cloudAgent);
  const list = async () => (await remote.agentWorkbenchList({ source: 'all', filter: 'linked' })).items[0];
  const listed = await list();
  assert.equal(state(listed), 'current');
  assert.deepEqual(calls.cloud, [cloudId]);
  assert.equal(state(await remote.agentWorkbench({ agentId: localId })), 'current');

  observedVersionId = 'cloud-v1';
  assert.equal(state(await list()), 'changed');
  assert.equal(state(await remote.agentWorkbench({ agentId: localId })), 'changed');

  observedId = 'ar-another-agent';
  assert.equal(state(await list()), 'unknown');

  verify = false;
  const unchecked = await list();
  assert.equal(state(unchecked), 'unknown');
  assert.equal(unchecked.cloudAgent.metadata.status, 'RUNNING');
});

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
    deployments: records.slice(0, 2).map(({ id, state, cloudAgentId, region, environment, revision }) => ({ id, state, cloudAgentId, region, environment, revision })),
    cloudStatus: 'unknown',
  }]);
  assert.equal((await run('agents/list', { source: 'local' })).value.items[0].metadata.id, localId);
  assert.equal(calls.receipts, 1);
  assert.deepEqual(calls.cloud, []);
});

test('an imported declaration and its managed Agent stay one scoped row across both detail entry points', async () => {
  const values = { cloudAccessKey: 'key-a', cloudSecretKey: 'secret', cloudRegion: 'pre-online' };
  const scope = sha256(JSON.stringify(['https://aicp.api.ksyun.com', 'pre-online', '', 'key-a']));
  const id = 'ar-local-' + sha256(JSON.stringify([scope, cloudId])).slice(0, 16);
  const imported = { ...local, metadata: { ...local.metadata, id, name: 'Edited locally',
    restoreSource: { kind: 'cloud-declaration', cloudAgentId: cloudId, deploymentId: null, cloudVersionId: 'v1' } } };
  const sameName = { ...local, metadata: { ...local.metadata, name: cloud.metadata.name } };
  const { remote, calls } = setup({ localAgents: [imported, sameName], managedAgents: async () => ({ items: [cloud] }),
    configuration: { resolve: async () => ({ values: { ...values } }) } });
  const all = { source: 'all' };
  const result = await remote.agentWorkbenchList(all);
  assert.equal(result.total, 2);
  for (const query of [cloudId, id, 'Edited locally']) {
    const linked = await remote.agentWorkbenchList({ ...all, filter: 'linked', query });
    assert.equal(linked.total, 1);
    assert.equal(linked.items[0].localAgent.metadata.id, id);
    assert.equal(linked.items[0].cloudAgent.metadata.id, cloudId);
    assert.deepEqual(linked.items[0].deployments, []);
  }
  assert.deepEqual((await remote.agentWorkbenchList({ ...all, filter: 'local-only' })).items.map(row => row.agent.metadata.id), [localId]);
  assert.deepEqual(calls.cloud, []);
  for (const agentId of [id, cloudId]) {
    const detail = await remote.agentWorkbench({ agentId });
    assert.equal(detail.localAgent.metadata.id, id);
    assert.equal(detail.cloudAgent.metadata.id, cloudId);
    assert.equal(detail.selectedDeploymentId, null);
  }
  values.cloudAccessKey = 'key-b';
  assert.equal((await remote.agentWorkbenchList({ ...all, filter: 'linked' })).total, 0);
  assert.equal((await remote.agentWorkbench({ agentId: cloudId })).localAgent, null);
  const before = calls.cloud.length;
  const foreign = await remote.agentWorkbench({ agentId: id });
  assert.equal(foreign.cloudAgent, null);
  assert.equal(calls.cloud.length, before);
});

test('a failed attempt before the first receipt is filterable and agrees with detail (#23851)', async () => {
  const { remote } = setup({ deploymentService: {
    workbenchReceipts: async () => [],
    workbenchPublicationFailures: async () => new Set([localId]),
  } });
  const list = await remote.agentWorkbenchList({ source: 'all', publication: 'failed', pageSize: 1 });
  assert.equal(list.total, 1);
  assert.equal(list.statusCounts.failed, 1);
  assert.equal(list.items[0].publicationFailed, true);
  const detail = await remote.agentWorkbench({ agentId: localId });
  assert.equal(detail.publicationFailed, true);
  assert.equal(detail.deployments.length, 0);
});

test('a failed create without an instance never binds the draft or masks a later success (#23851)', async () => {
  const failed = receipt(1, { state: 'FAILED', cloudAgentId: null });
  const ready = receipt(2, { deploymentType: 'ManagedRuntime', revision: 2 });
  let receipts = [failed];
  const { remote } = setup({ receipts: async () => receipts,
    managedAgents: async () => ({ items: receipts.length === 1 ? [] : [cloud], warnings: [] }) });
  const before = await remote.agentWorkbenchList({ source: 'all', publication: 'failed' });
  assert.equal(before.total, 1);
  assert.equal(before.items[0].cloudStatus, 'not-linked');
  const draft = await remote.agentWorkbench({ agentId: localId });
  assert.equal(draft.selectedDeploymentId, null);
  assert.equal(draft.cloudStatus, 'not-linked');
  receipts = [ready, failed];
  const after = await remote.agentWorkbenchList({ source: 'all', publication: 'published' });
  assert.equal(after.total, 1);
  assert.equal(after.statusCounts.failed ?? 0, 0);
  const detail = await remote.agentWorkbench({ agentId: localId });
  assert.equal(detail.selectedDeploymentId, ready.id);
  assert.equal(detail.cloudStatus, 'available');
  assert.equal(localPublicationStatus(detail.localAgent, detail.deployments, detail.cloudStatus, detail.cloudAgent), 'current');
});

test('a failed submission and the currently serving version are verified separately (#23500, #23851)', async () => {
  const ready = receipt(1, { deploymentType: 'ManagedRuntime', revision: 2, platformVersionId: 'cloud-v2' });
  const { remote } = setup({ deploymentService: {
    workbenchReceipts: async () => [ready], workbenchPublicationFailures: async () => new Set([localId]),
  }, managedAgents: async () => ({ items: [cloud], warnings: [] }),
  getAgent: async () => ({ ...cloud, deployment: { ...cloud.deployment, observedVersionId: 'cloud-v2' } }) });
  const [listed] = (await remote.agentWorkbenchList({ source: 'all', publication: 'failed' })).items;
  const detail = await remote.agentWorkbench({ agentId: localId });
  for (const row of [listed, detail]) {
    assert.equal(row.publicationFailed, true);
    assert.equal(localPublicationStatus(row.localAgent, row.deployments, row.cloudStatus, row.cloudAgent), 'current');
  }
});

test('publication filters and updated-time ordering apply to the entire scoped catalog', async () => {
  const withDate = (id, updatedAt) => ({ ...local, metadata: { ...local.metadata, id, updatedAt } });
  const { remote } = setup({
    localAgents: [withDate(localId, '2026-12-01T08:00:00Z'), withDate(otherLocalId, '2026-12-05T08:00:00Z')],
    receipts: async () => [receipt(1, { runtime: 'dsh-native' })],
  });
  const query = { source: 'all', sort: 'updated-desc', pageSize: 1 };
  const newest = await remote.agentWorkbenchList(query);
  assert.equal(newest.items[0].agent.metadata.id, otherLocalId);
  assert.deepEqual(newest.statusCounts, { published: 1, unpublished: 1 });
  const published = await remote.agentWorkbenchList({ ...query, publication: 'published' });
  assert.equal(published.total, 1);
  assert.equal(published.items[0].agent.metadata.id, localId);
  assert.equal((await remote.agentWorkbenchList({ ...query, sort: 'updated-asc' })).items[0].agent.metadata.id, localId);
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
  assert.equal(calls.managed.length, 2);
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

test('unified inventory keeps the verified first Server page when a later page fails', async t => {
  const storeDir = await mkdtemp(join(tmpdir(), 'studio-workbench-partial-'));
  t.after(() => rm(storeDir, { recursive: true, force: true }));
  const { agentCatalogPromise } = createAgentServices({
    storeDir,
    deployments: async () => ({ agents: { list: async () => ({ items: [], warnings: [] }) } }),
    serverClientPromise: Promise.resolve({ listAgents: async ({ page, remoteOnly, managedRuntimeOnly }) => {
      assert.equal(remoteOnly, true);
      assert.equal(managedRuntimeOnly, true);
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

test('a Web-deleted cloud Agent retires its receipt on detail read and re-opens publication (#23497)', async () => {
  const configuration = { resolve: async () => ({ values: { cloudServerUrl: 'https://test.example', cloudRegion: 'cn-beijing-6', cloudAccessKey: 'fake-key', cloudSecretKey: 'fake-secret' } }) };
  const gone = status => () => { throw Object.assign(new Error(`GetAgent 请求失败（${status}）`), { status }); };

  const records = [receipt(1, { revision: 2 })];
  const deploymentService = {
    workbenchReceipts: async () => records.map(row => ({ ...row })),
    refresh: async id => {
      const record = records.find(row => row.id === id);
      if (!record) return null;
      record.state = 'DELETED';
      return { ...record };
    },
  };
  const deleted = setup({ deploymentService, getAgent: gone(404), configuration });
  const detail = await deleted.remote.agentWorkbench({ agentId: localId });
  assert.equal(detail.deployments[0].state, 'DELETED', 'a definitive 404 retires the stale receipt');
  assert.equal(detail.cloudStatus, 'not-linked');
  assert.deepEqual(detail.warnings, [], 'the retired read reports the reconciled state without a cloud warning');
  assert.equal(localPublicationStatus(detail.localAgent, detail.deployments, detail.cloudStatus, detail.cloudAgent), 'changed',
    'the draft becomes publishable again instead of staying gray');
  assert.deepEqual(deleted.calls.cloud, [cloudId], 'the reconciled re-read skips the dead cloud target');

  for (const status of [403, 503]) {
    const uncertain = setup({ receipts: async () => [receipt(1, { revision: 2 })], getAgent: gone(status), configuration });
    const stale = await uncertain.remote.agentWorkbench({ agentId: localId });
    assert.equal(stale.deployments[0].state, 'READY', `a ${status} answer must not retire the receipt`);
    assert.equal(stale.cloudStatus, 'unknown');
    assert.match(JSON.stringify(stale.warnings), /云端 Agent 状态暂不可读取/);
    assert.equal(localPublicationStatus(stale.localAgent, stale.deployments, stale.cloudStatus, stale.cloudAgent), 'current',
      'an uncertain cloud answer keeps the conservative published state');
  }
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

test('detail snapshots expire and are isolated by credential and deployment target', async t => {
  let now = 50_000;
  t.mock.method(Date, 'now', () => now);
  let values = { cloudAccessKey: 'example-key', cloudSecretKey: 'example-secret', cloudSessionToken: 'first' };
  let unavailable = false;
  const target = receipt(1);
  const { calls, remote } = setup({
    configuration: { resolve: async () => ({ values }) },
    receipts: async config => { assert.equal(config.values, values); return [target]; },
    getAgent: async (_id, options, config) => {
      assert.equal(options.workbenchDetail, true);
      assert.equal(config.values, values);
      if (unavailable) throw new Error('cloud read failed');
      return { ...cloud, metadata: { ...cloud.metadata, name: `revision-${now}` } };
    },
  });
  const query = { agentId: cloudId, preferCached: true };
  const first = await remote.agentWorkbench(query);
  assert.equal(first.cached, undefined);
  now += 100;
  assert.deepEqual(await remote.agentWorkbench(query), { ...first, cached: true });
  assert.deepEqual(calls.cloud, [cloudId]);

  assert.equal((await remote.agentWorkbench({ agentId: cloudId })).cloudAgent.metadata.name, `revision-${now}`);
  assert.equal((await remote.agentWorkbench({ ...query, deploymentId: target.id })).cached, undefined);
  assert.equal((await remote.agentWorkbench({ ...query, deploymentId: target.id })).cached, true);
  values = { ...values, cloudSessionToken: 'second' };
  assert.equal((await remote.agentWorkbench(query)).cached, undefined);
  assert.equal((await remote.agentWorkbench(query)).cached, true);
  now += 10_000;
  const expired = await remote.agentWorkbench(query);
  assert.equal(expired.cached, undefined);
  assert.equal(expired.cloudAgent.metadata.name, `revision-${now}`);
  assert.equal(calls.cloud.length, 5);

  unavailable = true;
  assert.equal((await remote.agentWorkbench({ agentId: cloudId })).cloudStatus, 'unknown');
  const failed = await remote.agentWorkbench(query);
  assert.equal(failed.cached, undefined);
  assert.equal(failed.cloudStatus, 'unknown');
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

test('a signed-out workspace can search and reopen an unpublished template without exposing deployment receipts', async t => {
  const storeDir = await mkdtemp(join(tmpdir(), 'studio-workbench-local-id-'));
  t.after(() => rm(storeDir, { recursive: true, force: true }));
  const configuration = { resolve: async () => ({ values: {} }) };
  const deployments = createStudioDeployments({ storeDir, configuration });
  const ledger = createDeploymentStore({ storeDir });
  const pending = (await ledger.create({ agentId: otherLocalId, credentialScope: 'other-account' }, 'other-account-create')).record;
  const draft = { ...local, metadata: { ...local.metadata, slug: 'Studio-Editor' } };
  const otherDraft = { ...local, metadata: { ...local.metadata, id: otherLocalId } };
  const { remote } = setup({ localAgents: [draft, otherDraft], configuration, deploymentService: deployments });
  const list = await remote.agentWorkbenchList({ source: 'all', filter: 'local-only', query: 'studio-editor' });
  assert.equal(list.total, 1);
  assert.equal(list.items[0].localAgent.metadata.slug, 'Studio-Editor');
  assert.equal(list.items[0].cloudStatus, 'not-linked');
  assert.equal((await remote.agentWorkbench({ agentId: localId })).cloudStatus, 'not-linked');
  const other = await remote.agentWorkbench({ agentId: otherLocalId });
  assert.equal(other.cloudStatus, 'unknown');
  assert.deepEqual(other.deployments, []);
  assert.equal((await remote.agentWorkbenchList({ source: 'all', filter: 'local-only' })).total, 1);
  await ledger.update(pending.id, { state: 'DELETED' });
  assert.equal((await remote.agentWorkbenchList({ source: 'all', filter: 'local-only' })).total, 2);
});

test('overview recent lists reuse complete snapshots only inside the same credential scope', async () => {
  let scope = 'a';
  let observed = 0;
  const { remote, calls } = setup({
    configuration: { resolve: async () => ({ values: { cloudRegion: 'test', cloudSessionToken: scope } }) },
    managedAgents: async () => ({ items: [cloud], warnings: ++observed === 3 ? [{ code: 'UNAVAILABLE' }] : [] }),
  });
  const options = { source: 'all', pageSize: 5, sort: 'updated-desc', includeAvatars: false, preferCached: true };
  assert.equal((await remote.agentWorkbenchList(options)).total, 2);
  assert.equal((await remote.agentWorkbenchList(options)).cached, true);
  assert.equal(calls.managed.length, 1);
  assert.equal(calls.managed[0].configuration.values.cloudSessionToken, 'a');
  scope = 'b';
  assert.equal((await remote.agentWorkbenchList(options)).cached, undefined);
  assert.equal(calls.managed[1].configuration.values.cloudSessionToken, 'b');
  assert.equal((await remote.agentWorkbenchList({ ...options, preferCached: false })).warnings.length, 1);
  assert.equal((await remote.agentWorkbenchList(options)).cached, undefined);
  assert.equal(calls.managed.length, 4);
});

test('a transient refresh may retain the verified cloud definition only for its original scope and TTL', async t => {
  let now = 1_000, status = 200;
  let values = { cloudRegion: 'cn-beijing-6', cloudAccessKey: 'scope-one', cloudSecretKey: 'test-secret' };
  t.mock.method(Date, 'now', () => now);
  const target = receipt(1);
  const { remote } = setup({
    configuration: { resolve: async () => ({ values }) }, receipts: async () => [target],
    getAgent: async () => {
      if (status !== 200) throw Object.assign(new Error('read failed'), { status });
      return cloud;
    },
  });
  const read = options => remote.agentWorkbench({ agentId: cloudId, deploymentId: target.id, ...options });
  assert.equal((await read({})).cloudAgent.metadata.id, cloudId);
  status = 503;
  const stale = await read({ recoverSnapshot: true });
  assert.equal(stale.stale, true);
  assert.equal(stale.cloudStatus, 'unknown');
  assert.equal(stale.cloudAgent.metadata.id, cloudId);
  now += 10_001;
  assert.equal((await read({ recoverSnapshot: true })).cloudAgent, null);

  status = 200;
  await read({});
  status = 403;
  assert.equal((await read({ recoverSnapshot: true })).cloudAgent, null);
  assert.equal((await read({ preferCached: true })).cached, undefined);
  status = 200;
  await read({});
  status = 503;
  values = { ...values, cloudAccessKey: 'scope-two' };
  assert.equal((await read({ recoverSnapshot: true })).cloudAgent, null);
});
