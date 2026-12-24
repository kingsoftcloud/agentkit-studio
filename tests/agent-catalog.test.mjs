import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentCatalog } from '../src/agent-catalog.mjs';
const row = (id, type = 'dsh-native', createdAt = '') => ({ metadata: { id, name: id, createdAt }, spec: { runtime: { type } } });
const store = items => async () => ({ list: async () => items });
const unexpectedCloud = async () => { throw Error('Historical cloud catalog must not be queried'); };

test('catalog excludes historical frameworks before counting, sorting, searching and paging', async () => {
  const newest = row('newest', 'codex', '2026-10-08T00:00:00Z');
  const old = row('old', 'harness', '2026-10-07T00:00:00Z');
  const catalog = createAgentCatalog({ store: store([old, ...['adk', 'langchain', 'langgraph', 'openclaw', 'hermes'].map(type => row(type, type)), newest]), server: unexpectedCloud });
  const result = await catalog.list({ source: 'local', limit: 1 });
  assert.deepEqual(result.items, [newest]);
  assert.equal(result.total, 2);
  assert.deepEqual((await catalog.list({ page: 2, limit: 1 })).items, [old]);
  assert.equal((await catalog.list({ query: 'openclaw' })).total, 0);
  assert.equal((await catalog.list({ query: 'NEWEST' })).total, 1);
});

test('cloud tab stays empty until Studio deployment provenance is available', async () => {
  const catalog = createAgentCatalog({ store: unexpectedCloud, server: unexpectedCloud });
  const result = await catalog.list({ source: 'cloud' });
  assert.deepEqual(result.items, []);
  assert.equal(result.total, 0);
  await assert.rejects(catalog.list({ source: 'invalid' }), { code: 'INVALID_QUERY' });
});

test('selector can page past 100 local Agents without including legacy cloud Codex rows', async () => {
  const local = Array.from({ length: 121 }, (_, i) => row(`local-${String(i).padStart(3, '0')}`));
  const catalog = createAgentCatalog({ store: store(local), server: unexpectedCloud });
  const first = await catalog.list({ limit: 100 });
  const second = await catalog.list({ page: 2, limit: 100 });
  assert.equal(first.total, 121);
  assert.deepEqual([...first.items, ...second.items], local);
});

test('catalog preserves real build history on supported local Agents', async () => {
  const built = { id: 'build-a', revision: 1, status: 'SUCCEEDED' };
  const catalog = createAgentCatalog({ store: store([row('local-a')]), builds: async id => {
    assert.equal(id, 'local-a'); return [built];
  } });
  assert.deepEqual((await catalog.list()).items[0].builds, [built]);
});

test('workbench inventory starts reading local drafts while the cloud catalog is pending', async () => {
  const draft = row('local-a');
  const cloud = Promise.withResolvers();
  let readLocal = false;
  const catalog = createAgentCatalog({
    store: async () => ({ list: async () => { readLocal = true; return [draft]; } }),
    managedAgents: () => cloud.promise,
  });
  const result = catalog.inventory({ includeDeploymentProjections: false });
  await new Promise(resolve => setImmediate(resolve));
  const readBeforeCloud = readLocal;
  cloud.resolve({ items: [], warnings: [] });
  assert.deepEqual((await result).local, [draft]);
  assert.equal(readBeforeCloud, true);
});

test('cloud rows come only from deployment receipts, share sorting and never load local build history by cloud ID', async () => {
  const deployed = { ...row('cloud-new', 'codex', '2026-10-08T00:00:00Z'), source: 'studio-deployment', deployment: { id: 'deployment' } };
  const local = row('local-old', 'harness', '2026-10-07T00:00:00Z');
  const catalog = createAgentCatalog({ store: store([local]), deployments: async () => ({ items: [deployed, row('legacy', 'codex')], warnings: ['unreadable build'] }),
    builds: async id => { assert.equal(id, 'local-old'); return []; } });
  assert.equal((await catalog.list({ source: 'cloud' })).total, 1);
  assert.deepEqual((await catalog.list()).items.map(item => item.metadata.id), ['cloud-new', 'local-old']);
  assert.equal((await catalog.list({ source: 'cloud', query: 'legacy' })).total, 0);
  assert.deepEqual((await catalog.list({ source: 'local' })).warnings, []);
});

test('search matches name and ID only: a description-only keyword finds nothing (#23852)', async () => {
  const agent = { metadata: { id: 'ar-local-abc', name: '工单助手', description: '企业知识库问答与资料检索' },
    spec: { runtime: { type: 'dsh-native' }, description: '检索排障专用描述词' } };
  const catalog = createAgentCatalog({ store: store([agent]) });
  assert.equal((await catalog.list({ query: '工单助手' })).total, 1);
  assert.equal((await catalog.list({ query: 'AR-LOCAL-ABC' })).total, 1);
  assert.equal((await catalog.list({ query: '知识库' })).total, 0, 'description keyword must not match');
  assert.equal((await catalog.list({ query: '检索排障' })).total, 0, 'spec description keyword must not match');
});

test('cloud catalog admits API-created Codex and DSH ManagedRuntime rows without treating them as Studio deployments', async () => {
  const managed = id => ({ id, metadata: { id, name: id, createdAt: '2026-10-09T00:00:00Z', local: false },
    spec: { runtime: { type: id === 'managed-codex' ? 'codex' : 'dsh-native' } },
    source: 'agentengine-managed-runtime', managedRuntime: true,
    deployment: { DeploymentType: 'ManagedRuntime', state: 'RUNNING', available: true } });
  const catalog = createAgentCatalog({ store: unexpectedCloud, deployments: async () => ({ items: [], warnings: [] }),
    managedAgents: async () => ({ items: [managed('managed-codex'), managed('managed-dsh'), { ...managed('managed-harness'), spec: { runtime: { type: 'harness' } } }], warnings: [] }) });
  const result = await catalog.list({ source: 'cloud' });
  assert.deepEqual(result.items.map(item => item.metadata.id), ['managed-codex', 'managed-dsh']);
  assert.equal(result.items.every(item => item.source === 'agentengine-managed-runtime'), true);
});
