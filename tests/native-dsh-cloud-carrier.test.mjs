import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { chmod, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';
import { readSse } from '../src/sse.mjs';
import { createNativeDshCloudCarrier } from '../src/host/services/native-dsh-cloud.mjs';

const AgentId = 'ar-native-fixture', SessionId = 'owned-session', versionId = 'fixture-version';
const manifestSha256 = 'a'.repeat(64), token = 'private-developer-fixture-scope';
const data = { AgentId, SessionId };
const nativeId = 'internal-native-session';
const scope = { agentId: AgentId, sessionId: SessionId };

async function fixture(t) {
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'studio-native-dsh-carrier-'));
  const path = join(directory, 'carrier.json');
  const requests = [], frames = [];
  const releaseRun = Promise.withResolvers(), finished = Promise.withResolvers(), closed = Promise.withResolvers();
  let disconnectedBeforeTerminal = false, version = versionId, session = data;
  const ws = new WebSocketServer({ noServer: true });
  const server = createServer(async (req, res) => {
    const name = req.url.split('/').at(-1);
    const chunks = [];
    for await (const bytes of req) chunks.push(bytes);
    const input = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
    requests.push({ name, input, permissionMode: req.headers['x-agentkit-permission-mode'] });
    assert.equal(req.headers.authorization, `Bearer ${token}`);
    assert.equal(req.headers['x-agentengine-subject-id'], 'dev-owner');
    assert.equal(req.headers['x-agentengine-target-version-id'], versionId);
    assert.equal(req.headers['x-agentengine-manifest-sha256'], manifestSha256);
    if (name === 'RunAgent') {
      res.once('close', () => { disconnectedBeforeTerminal = !res.writableFinished; closed.resolve(); });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"type":"response.created"}\n\n');
      await releaseRun.promise;
      if (res.destroyed) return;
      res.end('data: {"type":"response.completed"}\n\n', () => finished.resolve());
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    if (name === 'runtime') res.end(JSON.stringify({ format: 'agentengine.managed-runtime/v1', status: 'ready',
      runtimeName: 'dsh-native', agentId: AgentId, versionId: version, manifestSha256 }));
    else res.end(JSON.stringify({ Code: 0, Action: name, Data: name === 'GetSession' ? { Session: session }
      : name === 'GetNativeDshAddress' ? { SessionId, Address: { kind: 'session', sessionId: nativeId } } : { SessionId } }));
  });
  server.on('upgrade', (req, socket, head) => {
    assert.equal(req.url, '/api/remote.mux');
    assert.equal(req.headers.authorization, `Bearer ${token}`);
    assert.equal(req.headers['x-auth-agent-id'], AgentId);
    assert.equal(req.headers['x-agentkit-dsh-session-id'], SessionId);
    ws.handleUpgrade(req, socket, head, peer => peer.on('message', bytes => {
      const frame = JSON.parse(bytes);
      frames.push(frame);
      if (frame.type !== 'open') return;
      for (const cursor of [7, 8]) {
        peer.send(JSON.stringify({ type: 'item', streamId: frame.streamId, value: {
          cursor, active: true, running: cursor === 8, queue: [{ content: 'private' }], pendingInput: [],
        } }));
      }
    }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    releaseRun.resolve();
    for (const peer of ws.clients) peer.terminate();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  const config = { origin: 'http://127.0.0.1:' + server.address().port, token, ...scope, agentName: 'DEV fixture', versionId, manifestSha256,
    principal: { identityNamespace: 'business', businessTenantId: 'fixture-tenant', subjectType: 'user', subjectId: 'dev-owner' } };
  const save = overrides => writeFile(path, JSON.stringify({ ...config, ...overrides }), { mode: 0o600 });
  await save({});
  return { path, directory, save, requests, frames, releaseRun, finished, closed, disconnectedBeforeTerminal: () => disconnectedBeforeTerminal,
    staleVersion: () => { version = 'stale'; }, moveSession: () => { session = { ...data, SessionId: 'other-session' }; } };
}

test('native DSH carrier verifies its private file, deployment and exact owned session before authorizing', async t => {
  const upstream = await fixture(t);
  const link = join(upstream.directory, 'linked.json');
  await symlink(upstream.path, link);
  await assert.rejects(createNativeDshCloudCarrier(link), { code: 'STUDIO_NATIVE_DSH_CONFIG_INVALID' });
  await chmod(upstream.path, 0o644);
  await assert.rejects(createNativeDshCloudCarrier(upstream.path), { code: 'STUDIO_NATIVE_DSH_CONFIG_INVALID' });
  await chmod(upstream.path, 0o600);
  await upstream.save({ origin: 'http://example.invalid' });
  await assert.rejects(createNativeDshCloudCarrier(upstream.path), { code: 'STUDIO_NATIVE_DSH_CONFIG_INVALID' });
  assert.deepEqual(upstream.requests, []);
  await upstream.save({});

  const carrier = await createNativeDshCloudCarrier(upstream.path);
  t.after(() => carrier.close());
  assert.deepEqual(carrier.target, { id: AgentId, name: 'DEV fixture', sessionId: SessionId });
  assert.deepEqual(await carrier.action('ListSessions', { AgentId, Page: 1 }), { data: { Total: 1, Sessions: [data] } });
  assert.deepEqual(await carrier.action('ListSessions', { AgentId, Page: 2 }), { data: { Total: 1, Sessions: [] } });
  assert.ok(!upstream.requests.some(request => request.name === 'ListSessions'));
  const before = upstream.requests.length;
  for (const call of [carrier.action('GetSession', { SessionId: 'other-session' }), carrier.action('CreateSession', data),
    carrier.observe({ ...scope, agentId: 'other-agent' })]) await assert.rejects(call, /STUDIO_NATIVE_DSH_/);
  assert.equal(upstream.requests.length, before);

  upstream.staleVersion();
  await assert.rejects(carrier.getAgent(AgentId), { code: 'STUDIO_NATIVE_DSH_ATTESTATION_FAILED', status: 409 });
  upstream.moveSession();
  await assert.rejects(carrier.action('GetSession', { SessionId }), { code: 'STUDIO_NATIVE_DSH_SCOPE_NOT_FOUND', status: 404 });
});

test('native DSH carrier privately drains an admitted RunAgent and returns only native observation metadata', async t => {
  const upstream = await fixture(t);
  const carrier = await createNativeDshCloudCarrier(upstream.path);
  t.after(() => carrier.close());
  const stream = await carrier.streamAction('RunAgent', { ...data, InvocationId: 'one-turn', Messages: [{ role: 'user', content: 'hello' }],
    ApiFormat: 'responses', Stream: true, ContinueOnDisconnect: true });
  const admission = readSse(stream.body);
  assert.deepEqual((await admission.next()).value, { type: 'response.created' });
  await admission.return();
  upstream.releaseRun.resolve();
  await Promise.race([upstream.finished.promise, once(AbortSignal.timeout(1500), 'abort').then(() => assert.fail('Runtime stream was not drained'))]);
  assert.equal(upstream.disconnectedBeforeTerminal(), false);
  const calls = upstream.requests.filter(request => request.name === 'RunAgent');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].input.ContinueOnDisconnect, undefined);
  assert.equal(calls[0].permissionMode, undefined);

  assert.deepEqual(await carrier.observe({ ...scope, after: 7 }), { available: true, cursor: 8, active: true, running: true });
  assert.equal(upstream.frames.find(frame => frame.type === 'open').endpoint, 'session/observeState');
  assert.equal(upstream.frames.find(frame => frame.type === 'open').payload.args.request.sessionId, nativeId);
  await carrier.action('SubmitInteraction', { ...data, InteractionAction: 'reject' });
  assert.equal(upstream.requests.at(-1).input.Action, 'reject');
  assert.equal(upstream.requests.at(-1).input.InteractionAction, undefined);
});

test('direct Studio approval turns narrow only their own RunAgent to the read-only sandbox', async t => {
  const upstream = await fixture(t);
  const carrier = await createNativeDshCloudCarrier(upstream.path);
  t.after(() => carrier.close());
  upstream.releaseRun.resolve();
  const run = controls => carrier.streamAction('RunAgent', { ...data, InvocationId: 'turn', Stream: true,
    Messages: [{ role: 'user', content: 'test' }], ApiFormat: 'responses', Metadata: { agentengine: controls } });
  const ask = { tool_approval_mode: 'ask', permission_mode: 'read-only' };
  await (await run(ask)).text();
  await carrier.action('GetSession', data);
  const calls = upstream.requests.filter(request => request.name === 'RunAgent');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].permissionMode, 'read-only');
  assert.deepEqual(calls[0].input.Metadata.agentengine, ask);
  assert.ok(upstream.requests.every(r => r.name === 'RunAgent' || r.permissionMode === undefined));
  for (const permission_mode of ['workspace-write', 'danger-full-access', 'unknown', null, ['read-only']]) {
    await assert.rejects(run({ ...ask, permission_mode }), { code: 'STUDIO_NATIVE_DSH_ACTION_UNSUPPORTED' });
  }
  assert.equal(upstream.requests.filter(r => r.name === 'RunAgent').length, 1);
});

test('disposing the Host carrier cancels a detached Runtime stream and prevents new requests', async t => {
  const upstream = await fixture(t);
  const carrier = await createNativeDshCloudCarrier(upstream.path);
  t.after(() => carrier.close());
  const response = await carrier.streamAction('RunAgent', { ...data, InvocationId: 'one-turn', Messages: [{ role: 'user', content: 'hello' }],
    ApiFormat: 'responses', Stream: true });
  const admission = readSse(response.body);
  assert.equal((await admission.next()).value.type, 'response.created');
  await admission.return();
  carrier.close();
  await Promise.race([upstream.closed.promise, once(AbortSignal.timeout(1500), 'abort').then(() => assert.fail('detached stream outlived Host'))]);
  assert.equal(upstream.disconnectedBeforeTerminal(), true);
  await assert.rejects(carrier.getAgent(AgentId), { code: 'STUDIO_NATIVE_DSH_CLOSED' });
});
