import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentAvatarStore } from '../src/agent-avatar-store.mjs';
import { createAgentRoutes } from '../src/host/routes/agents.mjs';
import { createProductClient } from '../src/remote/control-client.mjs';

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAACXBIWXMAAAABAAAAAQBPJcTWAAAAGUlEQVR4nGNkYPjLQApgIUn1qIZRDUNKAwBmBgE7sGyA7wAAAABJRU5ErkJggg==';
const jpeg = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYyLjExLjEwMAD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABMAAEBAAAAAAAAAAAAAAAAAAAABwEBAQAAAAAAAAAAAAAAAAAABQcQAQAAAAAAAAAAAAAAAAAAAAARAQAAAAAAAAAAAAAAAAAAAAD/wAARCAAQABADASIAAhEAAxEA/9oADAMBAAIRAxEAPwCOAL+Kf//Z';
const webp = 'data:image/webp;base64,UklGRjgAAABXRUJQVlA4ICwAAACQAQCdASoQABAAAgA0JaACdLoAA5gA/vmTb/+QH/+QH/+QH/8gP+IXeyAwAA==';
const localId = 'ar-local-0123456789abcdef';
const standaloneId = 'ar-cloud-standalone';
const linkedId = 'ar-cloud-linked';
const localAgent = { metadata: { id: localId, name: 'Local', revision: 3, local: true } };
const cloud = id => ({ metadata: { id, name: id, status: 'RUNNING' }, spec: { runtime: { type: 'dsh-native' } },
  source: 'agentengine-managed-runtime', managedRuntime: true });
const receipt = { id: 'dep_0123456789abcdef0123456789abcdef', agentId: localId, cloudAgentId: linkedId, state: 'READY', buildId: 'build-1' };

async function tempStore(t) {
  const storeDir = await mkdtemp(join(tmpdir(), 'studio-agent-avatar-'));
  t.after(() => rm(storeDir, { recursive: true, force: true }));
  return { storeDir, store: createAgentAvatarStore({ storeDir }) };
}

test('avatar preferences retain PNG, JPEG and WebP across a store reopen and reset independently', async t => {
  const { store, storeDir } = await tempStore(t);
  for (const image of [png, jpeg, webp]) {
    assert.equal(await store.set('local', localId, image), image);
    assert.equal(await createAgentAvatarStore({ storeDir }).get('local', localId), image);
  }
  const names = await readdir(storeDir);
  assert.equal(names.length, 1);
  if (process.platform !== 'win32') assert.equal((await stat(join(storeDir, names[0]))).mode & 0o777, 0o600);
  assert.equal(await store.get('another-account', localId), null);
  assert.equal(await store.set('local', localId, null), null);
  assert.equal(await store.get('local', localId), null);
});

test('avatar validation rejects wrong type, truncation, bad encoding and excessive dimensions or size', async t => {
  const { store } = await tempStore(t);
  await store.set('local', localId, webp);
  const prefix = 'data:image/png;base64,';
  const bytes = Buffer.from(png.slice(prefix.length), 'base64');
  bytes.writeUInt32BE(4096, 16);
  const invalid = [
    ['data:image/svg+xml;base64,PHN2Zz4=', 'AGENT_AVATAR_INVALID'],
    [png.replace('image/png', 'image/jpeg'), 'AGENT_AVATAR_INVALID'],
    [prefix + bytes.subarray(0, 24).toString('base64'), 'AGENT_AVATAR_INVALID'],
    [prefix + 'YQ=', 'AGENT_AVATAR_INVALID'],
    [prefix + bytes.toString('base64'), 'AGENT_AVATAR_DIMENSIONS'],
    [prefix + Buffer.alloc(256 * 1024 + 1).toString('base64'), 'AGENT_AVATAR_TOO_LARGE'],
  ];
  for (const [image, code] of invalid) await assert.rejects(store.set('local', localId, image), { code });
  assert.equal(await store.get('local', localId), webp);
});

test('avatar RPC uses current cloud scope and projects persisted preferences without definition writes', async t => {
  const { store } = await tempStore(t);
  let scope = 'account-one';
  const cloudReads = [];
  const serverClient = {
    async getAgent(id) {
      cloudReads.push(id);
      if (id === 'ar-unknown') throw new Error('not found');
      return cloud(id);
    },
    action: () => assert.fail('Avatar must not write a server Agent'),
  };
  const run = createAgentRoutes({
    agentAvatarStore: store,
    agentStorePromise: Promise.resolve({ get: async id => id === localId ? localAgent : null, update: () => assert.fail('Avatar must not write a draft') }),
    agentCatalogPromise: Promise.resolve({ list: async ({ source }) => ({
      items: source === 'local' ? [localAgent] : [
        cloud(standaloneId),
        { ...cloud(linkedId), source: 'studio-deployment', deployment: { id: receipt.id, agentId: localId } },
      ],
    }), inventory: async () => ({ local: [localAgent], cloud: [cloud(standaloneId), cloud(linkedId)], warnings: [] }),
    withBuilds: async item => ({ ...item, builds: [] }) }),
    studioBuildPromise: Promise.resolve({ build: { list: async () => [], resolve: async () => ({ buildId: 'build-1' }) } }),
    deployments: async () => ({
      workbenchScope: async () => scope,
      workbenchReceipts: async () => scope === 'account-one' ? [receipt] : [],
    }),
    serverClientPromise: Promise.resolve(serverClient),
  });
  const remote = createProductClient({ rpc: { call: (_channel, endpoint, payload, signal) => run(endpoint, payload, signal) } },
    { window: { location: { hash: '' } } });

  assert.deepEqual(await remote.setAgentAvatar(localId, png), { agentId: localId, avatarUrl: png });
  const list = await remote.agentWorkbenchList();
  assert.equal(list.items[0].localAgent.avatarUrl, png);
  assert.equal(list.items[0].localAgent.metadata.revision, 3);
  assert.deepEqual(cloudReads, []);
  assert.equal((await remote.agentWorkbench({ agentId: localId })).cloudAgent.avatarUrl, png);
  assert.equal((await remote.agents({ source: 'cloud' })).items[1].avatarUrl, undefined);
  assert.equal((await remote.agents({ source: 'cloud', includeAvatars: true })).items[1].avatarUrl, png);
  await remote.setAgentAvatar(linkedId, jpeg);
  assert.equal((await remote.agentWorkbenchList()).items[0].localAgent.avatarUrl, jpeg);

  await remote.setAgentAvatar(standaloneId, webp);
  assert.equal((await remote.agentWorkbench({ agentId: standaloneId })).avatarUrl, webp);
  const unified = await remote.agentWorkbenchList({ source: 'all' });
  const linked = unified.items.find(row => row.presence === 'linked');
  assert.equal(linked.agent.avatarUrl, jpeg);
  assert.equal(linked.cloudAgent.avatarUrl, jpeg);
  assert.equal(unified.items.find(row => row.agent.metadata.id === standaloneId).agent.avatarUrl, webp);
  const textOnly = await remote.agentWorkbenchList({ source: 'all', includeAvatars: false });
  assert.deepEqual(textOnly.items.map(row => row.agent.metadata.id), unified.items.map(row => row.agent.metadata.id));
  assert.equal(textOnly.items.every(row => !row.agent.avatarUrl && !row.cloudAgent?.avatarUrl), true);
  scope = 'account-two';
  assert.equal((await remote.agentWorkbench({ agentId: standaloneId })).avatarUrl, null);
  await remote.setAgentAvatar(standaloneId, png);
  scope = 'account-one';
  assert.equal((await remote.agentWorkbench({ agentId: standaloneId })).avatarUrl, webp);
  await assert.rejects(remote.setAgentAvatar('ar-unknown', png), { code: 'AGENT_AVATAR_AGENT_UNAVAILABLE' });
  await assert.rejects(remote.setAgentAvatar('ar-local-fedcba9876543210', png), { code: 'AGENT_AVATAR_AGENT_UNAVAILABLE' });
  await remote.setAgentAvatar(linkedId, null);
  assert.equal((await remote.agentWorkbenchList()).items[0].localAgent.avatarUrl, undefined);
});
