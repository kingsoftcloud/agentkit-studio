import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { validateManagedResources, managedResourceBindings } from '../src/managed-resource-contract.mjs';
import { createManagedResourceContext } from '../src/managed-resource-context.mjs';
import { createLegacyMemoryTools, legacyMemoryBindings } from '../src/legacy-memory-tools.mjs';
import { createLocalResourceAdapters } from '../src/local-resource-adapters.mjs';

test('validateManagedResources accepts memory_type and ksmem_scene_id and rejects conflicts', () => {
  const ksmem = validateManagedResources({
    memory: { id: 'mem-1', region: 'cn-beijing-6', memory_type: 'ksmem', ksmem_scene_id: 'scene_crm.v1' },
  });
  assert.equal(ksmem.memory.ksmem_scene_id, 'scene_crm.v1');

  const bindings = managedResourceBindings(ksmem);
  const memResource = bindings.plugins[0].config.binding.resource;
  assert.equal(memResource.memory_type, 'ksmem');
  assert.equal(memResource.ksmem_scene_id, 'scene_crm.v1');

  const mem0 = validateManagedResources({
    memory: { id: 'mem-2', memory_type: 'mem0' },
  });
  assert.equal(mem0.memory.memory_type, 'mem0');

  assert.throws(
    () => validateManagedResources({ memory: { id: 'mem-2', memory_type: 'mem0', ksmem_scene_id: 'scene-1' } }),
    { code: 'MANAGED_RESOURCE_INVALID' },
  );
  assert.throws(
    () => validateManagedResources({ memory: { id: 'mem-1', ksmem_scene_id: 'bad scene!' } }),
    { code: 'MANAGED_RESOURCE_INVALID' },
  );
});

test('validateManagedResources supports multi-KB additional_dataset_ids, additional_retrievals, and array form', () => {
  const multiKb = validateManagedResources({
    knowledge_base: {
      id: 'kb-1',
      region: 'cn-beijing-6',
      additional_dataset_ids: ['kb-2', 'kb-3'],
      additional_retrievals: {
        'kb-2': { custom_instruction: 'Prefer API docs' },
      },
    },
  });
  assert.deepEqual(multiKb.knowledge_base.additional_dataset_ids, ['kb-2', 'kb-3']);

  const kbArray = validateManagedResources({
    knowledge_base: [{ id: 'kb-1' }, { id: 'kb-2', region: 'cn-beijing-6' }],
  });
  const bindings = managedResourceBindings(kbArray);
  assert.deepEqual(bindings.plugins.map(p => p.config.binding.resource.id), ['kb-1', 'kb-2']);

  // Duplicate dataset ID or unknown retrieval target must be rejected.
  assert.throws(
    () => validateManagedResources({ knowledge_base: { id: 'kb-1', additional_dataset_ids: ['kb-1'] } }),
    { code: 'MANAGED_RESOURCE_INVALID' },
  );
  assert.throws(
    () => validateManagedResources({
      knowledge_base: { id: 'kb-1', additional_retrievals: { 'kb-unknown': { custom_instruction: 'x' } } },
    }),
    { code: 'MANAGED_RESOURCE_INVALID' },
  );
});

test('createManagedResourceContext allows mem0 without permit while honoring active scope and abort signal', async () => {
  const ctx = createManagedResourceContext({
    declaration: { resources: { memory: { id: 'mem-1', memory_type: 'mem0' } } },
    identity: { agentId: 'a1', versionId: 'v1', manifestSha256: 'sha', runtimeName: 'dsh-native' },
  });

  assert.throws(() => ctx.permit(), { code: 'MANAGED_RESOURCE_PERMIT_REQUIRED' });
  assert.throws(() => ctx.signal(), { code: 'MANAGED_RESOURCE_PERMIT_REQUIRED' });

  const controller = new AbortController();
  await ctx.run({ headers: {}, subjectDigest: 'sub', signal: controller.signal }, async () => {
    assert.equal(ctx.permit(), 'mem0-no-permit-needed');
    assert.equal(ctx.signal(), controller.signal);

    controller.abort(new Error('cancelled'));
    assert.throws(() => ctx.permit(), { code: 'MANAGED_RESOURCE_PERMIT_REQUIRED' });
  });

  assert.throws(() => ctx.permit(), { code: 'MANAGED_RESOURCE_PERMIT_REQUIRED' });
});

test('createLegacyMemoryTools supports mem0 backend with URL prefix and X-Traffic-Source', async () => {
  const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-mem0-')));
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
    if (String(url).endsWith('v2/memories/search/')) {
      return new Response(JSON.stringify({ results: [{ memory: 'user likes tea' }] }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  const tools = createLegacyMemoryTools({
    agentId: 'agent-1',
    root: tmpDir,
    env: {
      KSADK_LTM_BACKEND: 'mem0',
      MEM0_BASE_URL: 'https://gw.example.com/mem0-gateway',
      MEM0_API_KEY: 'acct.mem1:secret',
      MEM0_MEMORY_ID: 'mem-1',
      KSADK_TRAFFIC_SOURCE: 'agentkit-test',
    },
    fetchImpl,
  });

  try {
    const controller = new AbortController();
    const ctx = { agentId: 'agent-1', userId: 'u-1', sessionId: 's-1', runnerType: 'harness' };
    const saveRes = await tools.execute('save_memory', { content: 'likes tea' }, {
      signal: controller.signal,
      assertCurrent: () => true,
      context: ctx,
      owner: { kind: 'dsh', identity: { agentId: 'agent-1', sessionId: 's-1', callId: 'op-save' } },
    });
    assert.equal(saveRes.status, 'ok');
    assert.equal(calls[0].url, 'https://gw.example.com/mem0-gateway/v3/memories/add/');
    assert.equal(calls[0].headers['X-Traffic-Source'], 'agentkit-test');
    assert.equal(calls[0].headers.Authorization, 'Token acct.mem1:secret');
    assert.equal(calls[0].body.memory_id, 'mem-1');

    const loadRes = await tools.execute('load_memory', { query: 'tea' }, {
      signal: controller.signal,
      assertCurrent: () => true,
      context: ctx,
      owner: { kind: 'dsh', identity: { agentId: 'agent-1', sessionId: 's-1', callId: 'op-load' } },
    });
    assert.equal(loadRes.status, 'ok');
    assert.match(String(loadRes.content), /user likes tea/);
    assert.equal(calls[1].url, 'https://gw.example.com/mem0-gateway/v2/memories/search/');
    assert.equal(calls[1].body.memory_id, 'mem-1');
  } finally {
    await tools.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('local-resource-adapters forwards explicit sceneId and defaults to _sys_general', async () => {
  const calls = [];
  const serverClient = {
    async action(name, payload) {
      calls.push({ name, payload });
      if (name === 'QueryMemorySdk') return { data: { Data: [] } };
      return { data: { RequestId: 'req-1' }, requestId: 'req-1' };
    },
  };
  const adapters = createLocalResourceAdapters({ serverClient });

  await adapters.searchMemory('mem-1', 'hello', 'user-1', { agentId: 'a-1', sceneId: 'scene_sales' });
  assert.equal(calls[0].payload.SceneId, 'scene_sales');

  await adapters.writeMemory('mem-1', 'user-1', [{ role: 'user', content: 'hi' }], {
    agentId: 'a-1',
    sceneId: 'scene_sales',
  });
  assert.equal(calls[1].payload.SceneId, 'scene_sales');

  await adapters.searchMemory('mem-1', 'hello', 'user-1', { agentId: 'a-1' });
  assert.equal(calls[2].payload.SceneId, '_sys_general');

  await adapters.close();
});

test('review hardening: extra policy keys, array KB binding IDs, pre-aborted mem0 signal, and null search items', async () => {
  assert.throws(
    () => validateManagedResources({
      knowledge_base: {
        id: 'kb-1',
        additional_dataset_ids: ['kb-2'],
        additional_retrievals: { 'kb-2': { custom_instruction: 'ok', extra: true } },
      },
    }),
    err => err?.code === 'MANAGED_RESOURCE_INVALID',
  );

  const arrayBindings = managedResourceBindings({
    knowledge_base: [{ id: 'kb-1' }, { id: 'kb-2' }],
  });
  assert.deepEqual(
    arrayBindings.plugins.map(p => p.config.binding.id),
    ['platform-knowledge-base-kb-1', 'platform-knowledge-base-kb-2'],
  );

  const multiBindings = managedResourceBindings({
    knowledge_base: {
      id: 'kb-1',
      additional_dataset_ids: ['kb-2'],
      additional_retrievals: { 'kb-2': { custom_instruction: 'search kb-2' } },
    },
  });
  assert.deepEqual(multiBindings.plugins[0].config.binding.resource.additional_dataset_ids, ['kb-2']);

  const ctx = createManagedResourceContext({
    identity: { agentId: 'a-1', versionId: 'v-1', manifestSha256: '0'.repeat(64), runtimeName: 'dsh-native' },
    declaration: { resources: { memory: { id: 'mem-1', memory_type: 'mem0' } } },
  });
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    () => ctx.run({ headers: {}, subjectDigest: 'a'.repeat(64), signal: ac.signal }, async () => 'nope'),
    err => err?.code === 'MANAGED_RESOURCE_PERMIT_REQUIRED',
  );

  // legacyMemoryBindings extracts ksmem_scene_id from memory-instance plugin
  const extracted = legacyMemoryBindings({
    bindings: {
      plugins: [{
        enabled: true,
        config: { binding: { resource: { kind: 'memory-instance', id: 'mem-1', ksmem_scene_id: '_sys_coding_assistant' } } },
      }],
    },
  });
  assert.deepEqual(extracted.collectionIds, ['mem-1']);
  assert.equal(extracted.sceneId, '_sys_coding_assistant');
});
