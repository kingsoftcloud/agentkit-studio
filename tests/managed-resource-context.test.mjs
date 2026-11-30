import test from 'node:test';
import assert from 'node:assert/strict';
import { createManagedResourceContext, isManagedAgentKeyInvocation } from '../src/managed-resource-context.mjs';

const runtime = { identity: { agentId: 'ar-test', versionId: 'version-test', manifestSha256: 'a'.repeat(64) },
  declaration: { resources: { memory: { id: 'mem-test' } } } };
const expires = Math.floor(Date.now() / 1000) + 60;
function grant(subject) {
  return `drp1.${Buffer.from(JSON.stringify({ format: 'agentengine.dsh-memory-permit/v1', agent_id: 'ar-test',
    version_id: 'version-test', manifest_sha256: 'a'.repeat(64), memory_id: 'mem-test',
    subject_digest: subject, expires_at: expires })).toString('base64url')}.${'f'.repeat(64)}`;
}

test('parallel requests retain separate ephemeral permits and reject detached work', async () => {
  const context = createManagedResourceContext(runtime);
  assert.throws(() => context.permit(), { code: 'MANAGED_RESOURCE_PERMIT_REQUIRED' });
  const subjects = ['b'.repeat(64), 'c'.repeat(64)];
  const delayed = [];
  await Promise.all(subjects.map(async subjectDigest => context.run({
    headers: { 'x-agentengine-resource-permit': grant(subjectDigest) }, subjectDigest,
  }, async () => {
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(context.permit(), grant(subjectDigest));
    delayed.push(new Promise(resolve => setTimeout(() => {
      assert.throws(() => context.permit(), { code: 'MANAGED_RESOURCE_PERMIT_REQUIRED' }); resolve();
    }, 15)));
  })));
  await Promise.all(delayed);
  assert.throws(() => context.permit(), { code: 'MANAGED_RESOURCE_PERMIT_REQUIRED' });
  assert.equal(JSON.stringify(process.env).includes('drp1.'), false);
});

test('missing, mismatched and aborted contexts never execute resource work', async () => {
  const context = createManagedResourceContext(runtime), subjectDigest = 'b'.repeat(64);
  let executed = 0;
  const invoke = () => { executed++; };
  for (const headers of [{}, { 'x-agentengine-resource-permit': grant('c'.repeat(64)) },
    { 'x-agentengine-resource-permit': 'forged' }]) {
    await assert.rejects(context.run({ headers, subjectDigest }, invoke), { code: 'MANAGED_RESOURCE_PERMIT_REQUIRED' });
  }
  const abort = new AbortController(); abort.abort();
  await assert.rejects(context.run({ headers: { 'x-agentengine-resource-permit': grant(subjectDigest) },
    subjectDigest, signal: abort.signal }, invoke), { code: 'MANAGED_RESOURCE_PERMIT_REQUIRED' });
  assert.equal(executed, 0);
});

test('runtimes without memory retain their existing execution path', async () => {
  const context = createManagedResourceContext({ ...runtime, declaration: { resources: {} } });
  assert.equal(await context.run({}, () => 'unchanged'), 'unchanged');
});

test('KSXC uses the current caller permit even on a declaration without memory', async () => {
  const context = createManagedResourceContext({ identity: { ...runtime.identity, runtimeName: 'ksxc' }, declaration: {} });
  const subjectDigest = 'b'.repeat(64);
  const user = `aeu_${subjectDigest}`;
  const claims = { format: 'agentengine.ksxc-caller/v1', agent_id: 'ar-test', version_id: 'version-test',
    manifest_sha256: 'a'.repeat(64), memory_id: null, subject_digest: subjectDigest, expires_at: expires };
  const permit = `drp1.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${'f'.repeat(64)}`;
  const headers = { 'x-agentengine-resource-permit': permit };
  for (const voice of [{ headers: {}, subjectDigest }, { headers, subjectDigest: 'c'.repeat(64) }]) {
    await assert.rejects(context.run(voice, () => assert.fail('invalid request executed')), { code: 'KSXC_CALLER_PERMIT_REQUIRED' });
  }
  await context.run({ headers, subjectDigest }, async () => {
    assert.equal(context.ksxcPermit(user), permit);
    assert.throws(() => context.ksxcPermit(`aeu_${'c'.repeat(64)}`), { code: 'KSXC_CALLER_PERMIT_REQUIRED' });
    assert.throws(() => context.permit(), { code: 'MANAGED_RESOURCE_PERMIT_REQUIRED' });
  });
  assert.throws(() => context.ksxcPermit(user), { code: 'KSXC_CALLER_PERMIT_REQUIRED' });
});

test('KSXC Agent-key permits cannot authorize memory or a different caller mode', async () => {
  const ksxc = { ...runtime, identity: { ...runtime.identity, runtimeName: 'ksxc' } };
  const subjectDigest = 'b'.repeat(64);
  const claims = { format: 'agentengine.ksxc-agent-caller/v1', agent_id: 'ar-test', version_id: 'version-test',
    credential_generation: 'c'.repeat(32), manifest_sha256: 'a'.repeat(64), memory_id: null,
    subject_digest: subjectDigest, expires_at: expires };
  const permit = `drp1.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${'f'.repeat(64)}`;
  const headers = { 'x-agentengine-resource-permit': permit };
  const deny = () => assert.fail('invalid request executed');
  const context = createManagedResourceContext(ksxc);
  await assert.rejects(context.run({ headers, subjectDigest }, deny), { code: 'KSXC_CALLER_PERMIT_REQUIRED' });
  await context.run({ headers, subjectDigest, agentKeyCaller: true }, async () => {
    assert.equal(context.ksxcPermit(`aeu_${subjectDigest}`), permit);
    assert.equal(isManagedAgentKeyInvocation(), true);
    assert.throws(() => context.permit(), { code: 'MANAGED_RESOURCE_PERMIT_REQUIRED' });
  });
  assert.equal(isManagedAgentKeyInvocation(), false);
});
