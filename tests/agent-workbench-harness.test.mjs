import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentCatalog } from '../src/agent-catalog.mjs';
import { agentPublicationStatus, localPublicationStatus, receiptPlatformVersionId } from '../src/agent-workbench-status.mjs';
import { createAgentWorkbench } from '../src/host/services/agent-workbench.mjs';

const agentId = 'ar-local-1234567890abcdef';
const cloudAgentId = 'ar-star-test';
const draft = { metadata: { id: agentId, name: 'Star', local: true, revision: 4 }, spec: { runtime: { type: 'harness' } } };
const receipt = {
  id: 'dep_' + 'a'.repeat(32), agentId, cloudAgentId, runtime: 'harness', deploymentType: 'ManagedRuntime',
  state: 'READY', revision: 4, versionId: 'update', platformVersionId: 'v1',
  versions: [{ id: 'initial', platformVersionId: 'v1' }, { id: 'update', platformVersionId: 'v2' }],
};
const serving = {
  metadata: { id: cloudAgentId, name: 'Star', status: 'RUNNING' }, spec: { runtime: { type: 'harness' } },
  source: 'agentengine-managed-runtime', managedRuntime: true,
  deployment: { state: 'RUNNING', available: true, observedVersionId: 'v2' },
};

function fixture({ receipts = [receipt], listed = [], observe = () => serving } = {}) {
  const scope = { values: { cloudRegion: 'pre-online' } };
  const store = { list: async () => [draft], get: async id => id === agentId ? draft : null };
  const catalog = createAgentCatalog({ store: async () => store, managedAgents: async () => ({ items: listed }) });
  const reads = [];
  const workbench = createAgentWorkbench({
    agentStorePromise: Promise.resolve(store), agentCatalogPromise: Promise.resolve(catalog),
    studioBuildPromise: Promise.resolve({ build: { list: async () => [] } }),
    configurationPromise: Promise.resolve({ resolve: async () => scope }),
    deployments: async () => ({ workbenchReceipts: async config => { assert.equal(config, scope); return receipts; } }),
    serverClientPromise: Promise.resolve({ getAgent: async (id, options, config) => {
      reads.push({ id, sameScope: config === scope });
      return observe();
    } }),
  });
  return { workbench, reads };
}

test('a scoped StarOrigin update is visible to the published filter and agrees with detail after version drift (#23500, #23553)', async () => {
  let observedVersionId = 'v2';
  const { workbench, reads } = fixture({ observe: () => ({ ...serving, deployment: { ...serving.deployment, observedVersionId } }) });
  for (const [version, expected] of [['v2', 'current'], ['v1', 'changed']]) {
    observedVersionId = version;
    const list = await workbench.list({ source: 'all', filter: 'linked', publication: 'published' });
    assert.equal(list.total, 1);
    assert.equal(list.statusCounts.published, 1);
    const detail = await workbench.get({ agentId });
    for (const row of [list.items[0], detail]) {
      assert.equal(agentPublicationStatus(row), 'published');
      assert.equal(row.cloudAgent.deployment.observedVersionId, version);
      assert.equal(receiptPlatformVersionId(row.deployments[0]), 'v2');
      assert.equal(localPublicationStatus(row.localAgent, row.deployments, row.cloudStatus, row.cloudAgent), expected);
    }
  }
  assert.ok(reads.every(read => read.id === cloudAgentId && read.sameScope));
});

test('a StarOrigin receipt alone cannot prove cloud availability when the exact managed target is unverified', async () => {
  for (const observe of [
    () => { throw new Error('unavailable'); },
    () => ({ ...serving, metadata: { ...serving.metadata, id: 'ar-elsewhere' } }),
    () => ({ ...serving, spec: { runtime: { type: 'codex' } } }),
    () => ({ ...serving, managedRuntime: false }),
  ]) {
    const { workbench } = fixture({ observe });
    const list = await workbench.list({ source: 'all', filter: 'linked' });
    assert.equal(list.total, 1);
    assert.equal(list.statusCounts.unknown, 1);
    assert.equal(list.items[0].cloudStatus, 'unknown');
  }
});

test('the receipt lookup does not admit cloud-only Harness agents or look up local-only drafts', async () => {
  const { workbench, reads } = fixture({ receipts: [], listed: [serving] });
  const list = await workbench.list({ source: 'all' });
  assert.deepEqual(list.items.map(row => row.presence), ['local-only']);
  assert.deepEqual(reads, []);
  await assert.rejects(workbench.get({ agentId: cloudAgentId }), { code: 'AGENT_WORKBENCH_NOT_FOUND' });
});

test('an empty managed response cannot turn an old Harness READY receipt into a live publication', async () => {
  const { workbench } = fixture({ observe: () => ({ ...serving, metadata: { id: cloudAgentId },
    deployment: { state: '', available: false, observedVersionId: null } }) });
  const list = await workbench.list({ source: 'all', filter: 'linked' });
  const detail = await workbench.get({ agentId });
  assert.equal(list.statusCounts.unknown, 1);
  for (const row of [list.items[0], detail]) {
    assert.equal(agentPublicationStatus(row), 'unknown');
    assert.equal(localPublicationStatus(row.localAgent, row.deployments, row.cloudStatus, row.cloudAgent), 'current');
  }
});
