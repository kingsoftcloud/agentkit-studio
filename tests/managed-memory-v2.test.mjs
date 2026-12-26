import assert from 'node:assert/strict';
import test from 'node:test';
import { createManagedResourceContext } from '../src/managed-resource-context.mjs';
import { createManagedResourceClient } from '../src/managed-resource-client.mjs';
import { createLocalResourceAdapters } from '../src/local-resource-adapters.mjs';
import { createCodexResourceContext } from '../src/providers/codex-resource-context.mjs';
import { managedResourceBindings } from '../src/managed-resource-contract.mjs';

const permit = claims => `drp1.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${'a'.repeat(64)}`;

test('managed resource client projects a v2 memory partition from the permit', async () => {
  let sent;
  const client = createManagedResourceClient({
    runtime: {
      identity: { agentId: 'xw-test', versionId: 'ver-1', manifestSha256: 'a'.repeat(64) },
      declaration: { resources: { memory: { id: 'mem-abc123' } } },
    },
    env: { AGENTENGINE_RESOURCE_SERVER_URL: 'https://resource.example/', AGENTKIT_RUNTIME_TOKEN: 'token' },
    getResourcePermit: () => permit({
      format: 'agentengine.dsh-memory-permit/v2', agent_id: 'xw-test', version_id: 'ver-1',
      manifest_sha256: 'a'.repeat(64), memory_id: 'mem-abc123', partition_version: 'v2',
      resource_account_id: '1234567890', subject_ref: 'aeu_c36aa5cba663b1a16fbb7dad207132f693553d0ca8767c4e1b089ea94efe0d43',
      subject_digest: 'b'.repeat(64), issued_at: 1, expires_at: 9999999999, nonce: 'c'.repeat(32), account_id: '1234567890',
    }),
    fetchImpl: async (_url, options) => {
      sent = JSON.parse(options.body);
      return new Response(JSON.stringify({ Code: 0, Data: { Memories: [] }, RequestId: 'req-1' }), { status: 200 });
    },
  });
  await client.action('QueryMemorySdk', { MemoryCollectionId: 'mem-abc123', AgentUserId: 'legacy', Query: 'hello' });
  assert.equal(sent.AgentUserId, 'mp1-c101faf3891929df05f0eddbc9e8ce40');
});

test('managed Harness uses the active cloud permit for v2 memory across Sessions', async t => {
  const agentId = 'ar-harness', memory = { id: 'mem-fixture' };
  const record = { metadata: { id: agentId, local: true }, source: 'managed-runtime', managedRuntime: { runtimeName: 'harness' },
    spec: { runtime: { type: 'native-engine' }, bindings: managedResourceBindings({ memory }), memory: { enabled: true,
      contract: { format: 'agentengine.memory-contract/v1', partition_version: 'v2', subject_policy: 'agent' } } } };
  const runtime = { identity: { agentId, runtimeName: 'harness', versionId: 'v1', manifestSha256: 'a'.repeat(64) },
    declaration: { resources: { memory } } };
  const scope = createManagedResourceContext(runtime);
  const asSubject = (subjectDigest, invoke) => {
    const header = permit({ format: 'agentengine.dsh-memory-permit/v2', partition_version: 'v2',
      agent_id: agentId, memory_id: memory.id, version_id: runtime.identity.versionId, manifest_sha256: runtime.identity.manifestSha256,
      resource_account_id: 'fixture-account', subject_ref: 'aeu_' + subjectDigest, subject_digest: subjectDigest,
      expires_at: Math.floor(Date.now() / 1000) + 60 });
    return scope.run({ subjectDigest, headers: { 'x-agentengine-resource-permit': header } }, invoke);
  };
  const stored = new Map();
  const serverClient = createManagedResourceClient({
    runtime, getResourcePermit: scope.permit,
    env: { AGENTENGINE_RESOURCE_SERVER_URL: 'https://resource.example/', AGENTKIT_RUNTIME_TOKEN: 'token' },
    fetchImpl: async (url, options) => {
      const body = JSON.parse(options.body);
      if (url.pathname.endsWith('/CreateMemorySdk')) stored.set(body.AgentUserId, body.Data.Conversation[0].Content[0].Text);
      const fact = stored.get(body.AgentUserId);
      return Response.json({ Code: 0, RequestId: 'receipt', Data: { Memories: fact ? [{ content: fact }] : [] } });
    },
  });
  const resources = createLocalResourceAdapters({ serverClient });
  t.after(() => resources.close());
  const context = createCodexResourceContext({ agentStore: { get: async () => record }, builds: {}, resources });
  const turn = (sessionId, input) => context({ agentId, runtime: 'native-engine', nativeService: true, sessionId, input, userId: 'host' });
  await assert.rejects(turn('s0', 'read'), { code: 'MANAGED_RESOURCE_PERMIT_REQUIRED' });
  await asSubject('a'.repeat(64), async () => {
    const first = await turn('s1', '请记住我的主题色是蓝色');
    assert.equal((await first.writeMemory('收到')).accepted, true);
  });
  const second = await asSubject('a'.repeat(64), () => turn('s2', '主题色是什么'));
  assert.equal(second.memoryHitCount, 1);
  assert.match(second.systemPrompt, /蓝色/);
  await assert.rejects(second.writeMemory('outside the turn'), { code: 'MANAGED_RESOURCE_PERMIT_REQUIRED' });
  const other = await asSubject('b'.repeat(64), () => turn('s3', '主题色是什么'));
  assert.equal(other.memoryHitCount, 0);
  assert.doesNotMatch(other.systemPrompt, /蓝色/);
});
