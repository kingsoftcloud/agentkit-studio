import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import WebSocket, { WebSocketServer } from 'ws';
import { managedRuntimePrincipal } from '../src/managed-runtime-identity.mjs';
import { createManagedRuntimeActions } from '../src/managed-runtime-actions.mjs';
import { createManagedApprovalRegistry } from '../src/managed-runtime-approval.mjs';
import { managedConversationPolicy } from '../src/execution-policy.mjs';
import { startBuildRuntimeHttp } from '../src/build-runtime-http.mjs';
import { readSse } from '../src/sse.mjs';
import { createManagedResourceIdentityResolver } from '../src/managed-resource-identity.mjs';
import { createRuntimeBridge } from '../src/host/runtime-bridge.mjs';
import { bindDshAgentRoute, createDshRuntimeAdapter } from '../src/providers/dsh-runtime.mjs';
import { createManagedResourceContext } from '../src/managed-resource-context.mjs';
import { createStudioNativeDshClient } from '../src/managed-dsh-remote-client.mjs';
import { createFrozenResponseProjection } from '../src/frozen-response-projection.mjs';

const token = 'managed-action-component-private-token';
const ownerHeaders = subject => ({ 'x-agentengine-identity-namespace': 'business', 'x-agentengine-business-tenant-id': 'tenant',
  'x-agentengine-subject-type': 'user', 'x-agentengine-subject-id': subject });
const runtime = { identity: { agentId: 'ar-managed', versionId: 'version-1', manifestSha256: 'a'.repeat(64), runtimeName: 'dsh-native', runtimeVersion: 'studio-1' },
  declaration: { name: 'fixture' }, agent: {} };

async function setup(t, { onRun, withResourceContext, repairColdOpenTurn = false, runLog, observability, harnessFrames = [], harnessView, ksxcRuntime, nativeDshServices, managedResourceContext, useProjection, runtimeName = ksxcRuntime ? 'ksxc' : 'dsh-native' } = {}) {
  const deployed = runtimeName === runtime.identity.runtimeName ? runtime : { ...runtime, identity: { ...runtime.identity, runtimeName } };
  const root = await mkdtemp(join(tmpdir(), 'managed-actions-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const stored = new Map(), live = new Map();
  let creates = 0, modelCalls = 0, flushed = 0, reads = 0, observationsDisposed = 0;
  const observedEvents = id => {
    const events = structuredClone(stored.get(id).events);
    // DSH cold observations balance interrupted turns in memory. The durable
    // read handle still returns the original shorter physical log.
    if (repairColdOpenTurn && !live.has(id) && events.some(event => event.type === 'turn/start')
      && events.at(-1)?.type !== 'turn/end') events.push({ type: 'turn/end', seq: events.length,
      time: events.at(-1).time + 1, data: { reason: { kind: 'interrupted' } } });
    return events;
  };
  const controller = {
    projections: async ({ sessionId }) => stored.has(sessionId) ? { kind: 'sequenced', asOfSeq: observedEvents(sessionId).length - 1,
      values: { sessionListMetadata: { lastPromptAt: stored.get(sessionId).events.findLast(event => event.type === 'user/message')?.time } } } : null,
    create: async ({ sessionId }) => {
      creates++; stored.set(sessionId, { header: { id: sessionId, createdAt: Date.now() }, events: [] });
      live.set(sessionId, { id: sessionId }); return { sessionId };
    },
    resolveAgent: async id => ({ agent: { session: { id, snapshotEvents: () => observedEvents(id), append: (type, data) => append(id, [{ type, data }]) } } }),
    selectModel: async () => {}, cancel: () => {},
  };
  const persistence = {
    stat: async id => stored.has(id) ? { header: stored.get(id).header, eventCount: stored.get(id).events.length,
      sizeBytes: stored.get(id).sizeBytes ?? 1024, formatStatus: 'current' } : undefined,
    open: async id => ({ header: stored.get(id).header, read: async (offset, length) => { reads++; return { events: stored.get(id).events.slice(offset, offset + length) }; }, close: async () => {} }),
  };
  const services = { ...nativeDshServices, sessionController: controller, sessionPersistence: persistence,
    sessionQuery: { observeSession: async id => {
      const events = observedEvents(id);
      return { header: stored.get(id).header, cursor: events.length - 1, events,
        [Symbol.dispose]: () => { observationsDisposed++; } };
    } },
    sessions: { get: id => live.get(id), flush: async () => { flushed++; return true; } }, agents: { withoutInitiator: work => work(), list: () => [] } };
  const ctx = { get: name => services[name] };
  const append = (id, entries) => {
    const events = stored.get(id).events;
    for (const event of entries) events.push({ ...event, seq: events.length, time: Date.now() + events.length });
  };
  const runner = async request => {
    const previous = stored.get(request.sessionId).events.find(event => event.type === 'user/message' && event.data.source.rpcId === request.occurrenceId);
    if (previous) {
      if (previous.data.content[0].text !== request.input) throw Object.assign(Error('conflict'), { code: 'RUNTIME_REQUEST_CONFLICT', status: 409 });
      return { output: `answer:${request.input}` };
    }
    await onRun?.(request);
    modelCalls++;
    if (request.input === 'pending') {
      append(request.sessionId, [{ type: 'turn/start', data: {} },
        { type: 'user/message', data: { source: { rpcId: request.occurrenceId }, content: [{ type: 'text', text: request.input }] } }]);
      return new Promise((_, reject) => {
        const stop = () => { append(request.sessionId, [{ type: 'turn/end', data: { reason: { kind: 'aborted' } } }]); reject(request.signal.reason); };
        if (request.signal.aborted) stop(); else request.signal.addEventListener('abort', stop, { once: true });
      });
    }
    append(request.sessionId, [
      { type: 'turn/start', data: { turn: modelCalls } },
      { type: 'user/message', data: { source: { rpcId: request.occurrenceId }, content: [{ type: 'text', text: request.input }] } },
      ...harnessFrames,
      { type: 'assistant/attempt', data: { message: { content: [{ type: 'text', text: 'discarded' }] } } },
      { type: 'tool/call', data: { callId: 'call', name: 'lookup', arguments: '{}' } },
      { type: 'tool/result', data: { message: { source: { callId: 'call' }, content: [{ type: 'text', text: 'found' }] } } },
      { type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: 'checked' }, { type: 'text', text: `answer:${request.input}` }] } } },
      { type: 'turn/end', data: { turn: modelCalls, reason: { kind: 'completed' } } },
    ]);
    for (const frame of harnessFrames) request.onFrame?.({ kind: 'event', value: frame });
    request.onFrame?.({ kind: 'assistant', value: { type: 'chunk', attemptId: 'one', chunk: { type: 'text-delta', index: 0, text: `answer:${request.input}` } } });
    request.onFrame?.({ kind: 'assistant', value: { type: 'end', attemptId: 'one', outcome: { kind: 'committed', eventType: 'assistant/message' } } });
    return { output: `answer:${request.input}`, tokenUsage: { inputTokens: 10, outputTokens: 5 } };
  };
  let server;
  const { policy: executionPolicy, allowedModes: allowedPermissionModes, maximum: executionPolicyMax } = managedConversationPolicy(runtimeName);
  const approval = createManagedApprovalRegistry({ ctx });
  t.after(() => approval.dispose());
  const start = async () => {
    const actions = await createManagedRuntimeActions({ ctx, runtime: deployed, ksxcRuntime, managedResourceContext, model: 'model', models: ['model'], directory: root,
      approval, executionPolicy, allowedPermissionModes,
      env: nativeDshServices ? { AGENTKIT_MANAGED_DSH_REMOTE: '1' } : {},
      admit: async () => ({ presetId: 'managed-preset' }) });
    server = await startBuildRuntimeHttp({ agentId: runtime.identity.agentId, managedIdentity: deployed.identity, platformActions: actions, token, runner, withResourceContext, runLog, observability, harnessView,
      approval, executionPolicy, executionPolicyMax,
      ...(useProjection ? { responseProjection: createFrozenResponseProjection({ getService: ctx.get }) } : {}),
      model: 'model', port: 0, validatePrevious: async previous => {
        if (!stored.get(previous.sessionId)?.events.some(event => event.data?.source?.rpcId === previous.occurrenceId)) throw Object.assign(Error('absent'), { status: 404 });
      } });
  };
  await start(); t.after(() => server.close());
  const post = async (path, body, user = 'alice', extra = {}) => fetch(`http://127.0.0.1:${server.address.port}${path}`, {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json',
      'x-agentengine-target-version-id': runtime.identity.versionId, 'x-agentengine-manifest-sha256': runtime.identity.manifestSha256,
      ...ownerHeaders(user), ...extra }, body: JSON.stringify(body),
  });
  const action = (name, body, user, extra) => post(`/agentengine/api/v1/${name}`, { AgentId: 'ar-managed', ...body }, user, extra);
  const run = (text, id, session = 'public-session', user = 'alice') => post('/v1/responses', { input: text, session_id: session, request_id: id }, user);
  return { action, post, run, stored, live, append, root, get origin() { return `http://127.0.0.1:${server.address.port}`; },
    restart: async () => { await server.close(); await start(); },
    counts: () => ({ creates, modelCalls, flushed, reads, observationsDisposed }), services };
}

test('managed DSH native read and observe use one-session non-owner Remote permissions after platform admission', async t => {
  let policy, policyKind, disposed = 0;
  const calls = [];
  const scope = (request, kind) => {
    assert.equal(request.namespace, 'session');
    assert.equal(request.peer.principal.kind, policyKind);
    assert.equal(request.peer.interactions, 'none');
    const bindings = policy.bindings(request.peer.principal);
    assert.equal(bindings.length, 1);
    const { role, resource } = bindings[0];
    assert.equal(resource.kind, 'session');
    assert.equal(resource.id, kind === 'events' ? request.args.request.address.sessionId : request.args.request.sessionId);
    assert.notEqual(resource.id, 'public-session');
    assert.ok(role.actions.includes('session/' + kind));
    assert.ok(!role.actions.includes('session/prompt'));
    calls.push(kind);
  };
  const nativeState = { cursor: 4, active: true, running: false, pendingInput: ['approval'], queue: [{ content: 'private queue' }] };
  const nativeDshServices = {
    connection: { createPeer: ({ principal, interactions }) => ({ principal, interactions, dispose: async () => {
      assert.deepEqual(policy.bindings(principal), []); disposed++;
    } }) },
    remoteAccess: { registerPolicy: (kind, registered) => { policyKind = kind; policy = registered; } },
    typertGateway: {
      invoke: async request => {
        scope(request, request.method);
        if (request.method === 'state') return nativeState;
        return { cursor: 4, hasMore: false, records: [
          { type: 'user/message', seq: 1, data: { source: { kind: 'context', rpcId: 'pinned' }, content: [{ type: 'text', text: 'private context' }] } },
          { type: 'user/message', seq: 2, data: { source: { kind: 'user', rpcId: 'pinned' }, content: [{ type: 'text', text: 'question' }] } },
          { type: 'assistant/message', seq: 4, data: { message: { content: [{ type: 'reasoning', text: 'private reasoning' }, { type: 'text', text: 'answer' }] } } },
        ].map(event => ({ type: 'event', event })) };
      },
      stream: async function* (request) { scope(request, 'observeState'); yield nativeState; yield { ...nativeState, cursor: 5 }; },
    },
  };
  const api = await setup(t, { nativeDshServices });
  const subject = { SessionId: 'public-session' };
  assert.equal((await api.action('CreateSession', subject)).status, 200);
  assert.equal((await api.action('GetNativeDshState', subject, 'bob')).status, 404);
  assert.equal((await api.action('ObserveNativeDshState', subject, 'alice', { 'x-agentengine-target-version-id': 'stale' })).status, 409);
  assert.equal((await api.action('GetNativeDshState', subject, 'alice', { authorization: 'Bearer wrong' })).status, 401);
  assert.equal((await api.action('ListNativeDshMessages', { ...subject, NativeSessionId: 'untrusted' })).status, 400);
  assert.deepEqual(calls, []);

  const state = { ...subject, cursor: 4, active: true, running: false, queued: 1, pendingInput: ['approval'] };
  assert.deepEqual((await (await api.action('GetNativeDshState', subject)).json()).Data, state);
  assert.deepEqual((await (await api.action('ListNativeDshMessages', { ...subject, ThroughSeq: 4, BeforeSeq: 5, MaxMessages: 10 })).json()).Data, {
    ...subject, cursor: 4, hasMore: false, messages: [{ seq: 2, role: 'user', text: 'question' }, { seq: 4, role: 'assistant', text: 'answer' }],
  });
  const watch = await api.action('ObserveNativeDshState', subject);
  assert.match(watch.headers.get('content-type'), /text\/event-stream/);
  const frames = (await watch.text()).split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));
  assert.deepEqual(frames, [state, { ...state, cursor: 5 }]);
  assert.deepEqual(calls, ['state', 'events', 'observeState']);
  assert.equal(disposed, 3);
});

test('managed native DSH remains disabled by default', async t => {
  const api = await setup(t);
  const subject = { SessionId: 'public-session' };
  for (const name of ['GetNativeDshAddress', 'GetNativeDshState', 'ListNativeDshMessages', 'ObserveNativeDshState']) {
    const response = await api.action(name, subject);
    assert.equal(response.status, 404);
    assert.equal((await response.json()).ReasonCode, 'RUNTIME_ACTION_UNSUPPORTED');
  }
});

test('managed native Mux uses a one-use loopback grant and revokes the session Peer on deletion', async t => {
  const backend = createServer(), ws = new WebSocketServer({ noServer: true });
  backend.listen(0, '127.0.0.1');
  await once(backend, 'listening');
  let provider, policy, upgrades = 0, grantEvidence, lastPeer;
  t.after(async () => {
    for (const socket of ws.clients) socket.terminate();
    await new Promise(resolve => backend.close(resolve));
  });
  backend.on('upgrade', (req, socket, head) => {
    upgrades++;
    const facts = { headers: req.headers, method: req.method, transport: 'upgrade', url: 'http://placeholder' + req.url };
    lastPeer = provider.authenticate(facts);
    grantEvidence = { singleUse: provider.authenticate(facts) === undefined,
      rootBearerForwarded: req.headers.authorization !== undefined,
      ownerForwarded: req.headers['x-agentengine-subject-id'] !== undefined };
    if (!lastPeer) { socket.destroy(); return; }
    ws.handleUpgrade(req, socket, head, client => client.on('message', bytes => {
      const frame = JSON.parse(bytes);
      if (frame.type === 'open') client.send(JSON.stringify({ type: 'item', streamId: frame.streamId,
        value: { cursor: 3, active: true, running: false, queue: [{ content: 'private queue' }], pendingInput: [] } }));
    }));
  });
  const api = await setup(t, { nativeDshServices: {
    connection: { createPeer: options => {
      const lifetime = new AbortController();
      return { ...options, signal: lifetime.signal, dispose: async () => lifetime.abort() };
    } },
    'connection.authentication': { register: value => { provider = value; } },
    remoteAccess: { registerPolicy: (_, value) => { policy = value; } },
    webServer: { getOrigin: () => 'http://127.0.0.1:' + backend.address().port },
    typertGateway: { invoke() {}, stream() {} },
  } });
  const SessionId = 'public-session';
  assert.equal((await api.action('CreateSession', { SessionId })).status, 200);
  const open = (user = 'alice', extra = {}) => new WebSocket(api.origin.replace('http:', 'ws:') + '/api/remote.mux', {
    headers: { authorization: `Bearer ${token}`, 'x-auth-agent-id': runtime.identity.agentId,
      'x-agentkit-dsh-session-id': SessionId, 'x-agentengine-target-version-id': runtime.identity.versionId,
      'x-agentengine-manifest-sha256': runtime.identity.manifestSha256, ...ownerHeaders(user), ...extra },
  });
  for (const [status, user, headers] of [[404, 'bob'], [401, 'alice', { origin: 'https://example.invalid' }],
    [409, 'alice', { 'x-agentengine-manifest-sha256': 'f'.repeat(64) }]]) {
    const rejected = open(user, headers);
    await assert.rejects(once(rejected, 'open', { signal: AbortSignal.timeout(2000) }), new RegExp('response: ' + status));
  }
  assert.equal(upgrades, 0);
  const studio = createStudioNativeDshClient({ agentId: runtime.identity.agentId, sessionId: SessionId,
    action: async (name, payload) => ({ data: (await (await api.action(name, payload)).json()).Data }),
    streamAction: () => assert.fail('read-only native Mux'), openMux: () => open(),
  });
  const stream = studio.observe({ signal: AbortSignal.timeout(3000) });
  try {
    assert.deepEqual((await stream.next()).value, { cursor: 3, active: true, running: false, queued: 1, pendingInput: [] });
    assert.deepEqual(grantEvidence, { singleUse: true, rootBearerForwarded: false, ownerForwarded: false });
    assert.equal(lastPeer.interactions, 'none');
    assert.deepEqual(policy.bindings(lastPeer.principal)[0].role.actions, ['session/observeState']);
    assert.equal((await api.action('DeleteSession', { SessionId })).status, 200);
    await assert.rejects(stream.next(), { code: 'STUDIO_NATIVE_DSH_CARRIER_CLOSED' });
    assert.deepEqual(policy.bindings(lastPeer.principal), []);
  } finally { await stream.return(); }
});

for (const runtimeName of ['dsh-native', 'codex', 'ksxc']) test(runtimeName + ' scheduled invocation is read-only and recoverable only by its owner', async t => {
  const modes = [];
  const api = await setup(t, { runtimeName, onRun: req => modes.push([req.permissionMode, req.approvalPolicy]),
    ksxcRuntime: runtimeName === 'ksxc' ? { listModels: async () => [{ id: 'model' }] } : undefined });
  const capabilities = (await (await api.action('GetAgentUiBootstrap', {})).json()).Data;
  assert.ok(capabilities.allowedPermissionModes.includes('read-only'));
  const request = { SessionId: 'scheduled', InvocationId: 'invocation', ResponsesInput: 'private-prompt',
    ApiFormat: 'responses', Model: 'model', Stream: true,
    Metadata: { agentengine: { permission_mode: 'read-only', tool_approval_mode: 'risk' } } };
  assert.equal((await api.action('RunAgent', request)).status, 403);
  assert.equal(api.counts().creates, 0);
  const run = await api.action('RunAgent', request, 'alice', { 'x-agentkit-permission-mode': 'read-only' });
  assert.equal(run.status, 200);
  await run.text();
  await api.restart();
  const status = async user => (await (await api.action('ListSessionEvents',
    { TurnStatusSessionIds: ['scheduled'] }, user)).json()).Data.Sessions;
  assert.deepEqual(await status('bob'), []);
  const [{ LatestTurn }] = await status('alice');
  assert.equal(LatestTurn.InvocationId, 'invocation');
  assert.equal(LatestTurn.Status, 'completed');
  assert.deepEqual(modes, [['read-only', 'ask']]);
});

test('the Runtime reports only owner-scoped persisted Turn status after restart', async t => {
  const api = await setup(t);
  assert.equal((await api.run('PRIVATE_PROMPT', 'failed-invocation', 'failed-session')).status, 200);
  assert.equal((await api.run('foreign prompt', 'foreign-invocation', 'foreign-session', 'bob')).status, 200);
  const [failedId, foreignId] = api.stored.keys();
  const terminal = api.stored.get(failedId).events.at(-1);
  terminal.data.reason = { kind: 'error', error: { code: 'AUTH', message: 'PRIVATE_ERROR' } };
  await api.restart();

  const probes = [];
  const stat = api.services.sessionPersistence.stat;
  api.services.sessionPersistence.stat = async (...args) => {
    probes.push(args[0]);
    return stat(...args);
  };
  const before = api.counts();
  const response = await api.action('ListSessionEvents', {
    TurnStatusSessionIds: ['unknown-session', 'failed-session', 'foreign-session'], UserId: 'bob',
  });
  assert.equal(response.status, 200);
  const body = await response.text();
  assert.deepEqual(JSON.parse(body).Data, {
    Contract: 'agentengine.dsh-session-turn-status/v1', AgentId: 'ar-managed',
    Sessions: [{ SessionId: 'failed-session', LatestTurn: {
      InvocationId: 'failed-invocation', Status: 'failed', UpdatedAt: new Date(terminal.time).toISOString(),
    } }],
  });
  assert.equal(body.includes(failedId) || body.includes(foreignId), false);
  assert.doesNotMatch(body, /PRIVATE_|foreign-invocation/);
  assert.deepEqual(probes, [failedId]);
  assert.deepEqual(api.counts(), { ...before, reads: before.reads + 1 });
});

test('the Turn status hint never falls back to an earlier failure or parses oversized journals', async t => {
  const api = await setup(t);
  assert.equal((await api.run('first', 'older-invocation', 'public-session')).status, 200);
  const [[nativeId, journal]] = api.stored;
  journal.events.at(-1).data.reason = { kind: 'error' };
  assert.equal((await api.run('second', 'newer-invocation', 'public-session')).status, 200);
  const request = { TurnStatusSessionIds: ['public-session'] };
  const list = async () => (await (await api.action('ListSessionEvents', request)).json()).Data.Sessions;
  assert.deepEqual(await list(), [{ SessionId: 'public-session', LatestTurn: {
    InvocationId: 'newer-invocation', Status: 'completed', UpdatedAt: new Date(journal.events.at(-1).time).toISOString(),
  } }]);
  api.live.get(nativeId).seq = journal.events.length + 1;
  assert.deepEqual(await list(), [{ SessionId: 'public-session', LatestTurn: null }]);
  delete api.live.get(nativeId).seq;
  journal.events.at(-1).data.turn = 1;
  assert.deepEqual(await list(), [{ SessionId: 'public-session', LatestTurn: null }]);
  journal.events.pop();
  assert.deepEqual(await list(), [{ SessionId: 'public-session', LatestTurn: null }]);
  journal.sizeBytes = 256 * 1024 + 1;
  const before = api.counts();
  assert.deepEqual(await list(), [{ SessionId: 'public-session', LatestTurn: null }]);
  assert.deepEqual(api.counts(), before);

  for (const body of [
    { ...request, SessionId: 'public-session' }, { ...request, Limit: 10 }, { TurnStatusSessionIds: [] },
    { TurnStatusSessionIds: ['public-session', 'public-session'] }, { TurnStatusSessionIds: ['../foreign-session'] },
    { TurnStatusSessionIds: Array.from({ length: 51 }, (_, index) => `session-${index}`) },
  ]) assert.equal((await api.action('ListSessionEvents', body)).status, 400);
  assert.equal((await api.post('/agentengine/api/v1/ListSessionEvents', request)).status, 404);
  assert.equal((await api.action('ListSessionEvents', { ...request, AgentId: 'different-agent' })).status, 404);
  assert.deepEqual(api.counts(), before);
});

test('Hosted UI gets the same safe Harness presentation during a turn and on history reload', async t => {
  const sha256 = 'b'.repeat(64);
  const api = await setup(t, {
    harnessView: async id => id === sha256 ? '<!doctype html><title>Harness view</title>' : null,
    harnessFrames: [{ type: 'agentkit/native-engine-event', data: { runId: 'internal-engine-run', view: sha256,
      event: { schema: 'agentkit.engine-event/v1', seq: 4, kind: 'tool.completed', category: 'tool',
        title: 'write_workspace_file', status: 'ok', result: 'PRIVATE_TOOL_RESULT', calls: [{ arguments: 'PRIVATE_ARGS' }] } } }],
  });
  const response = await api.action('RunAgent', { SessionId: 'public-session', InvocationId: 'public-invocation',
    ResponsesInput: 'write', Stream: true, ApiFormat: 'responses' });
  assert.equal(response.status, 200);
  const stream = await response.text();
  const frame = stream.split('\n').filter(line => line.startsWith('data: {'))
    .map(line => JSON.parse(line.slice(6))).find(event => event.type === 'response.harness_view');
  assert.equal(frame.run_id, 'public-invocation');
  assert.doesNotMatch(stream, /PRIVATE_|internal-engine-run/);
  const { Data: history } = await (await api.action('ListSessionEvents', { SessionId: 'public-session' })).json();
  const row = history.Events.find(event => event.EventType === 'harness_view');
  assert.equal(row.InvocationId, frame.run_id);
  assert.deepEqual(row.Content.harness_view, frame.harness_view);
  const viewPath = api.origin + '/_ksadk/harness/v1/views/';
  const headers = { authorization: 'Bearer ' + token,
    'x-agentengine-target-version-id': runtime.identity.versionId,
    'x-agentengine-manifest-sha256': runtime.identity.manifestSha256 };
  assert.equal((await fetch(viewPath + sha256)).status, 401);
  assert.equal((await fetch(viewPath + sha256, { headers: { authorization: headers.authorization } })).status, 409);
  const view = await fetch(viewPath + sha256, { headers });
  assert.equal(view.status, 200);
  assert.match(view.headers.get('content-security-policy'), /sandbox allow-scripts/);
  assert.match(await view.text(), /Harness view/);
  const head = await fetch(viewPath + sha256, { method: 'HEAD', headers });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  assert.equal((await fetch(viewPath + 'c'.repeat(64), { headers })).status, 404);
});

test('KSXC Agent Key actions and public OpenAI routes preserve native history and isolate caller identities', async t => {
  const deployed = { ...runtime, identity: { ...runtime.identity, runtimeName: 'ksxc' }, declaration: { resources: { memory: { id: 'personal' } } } };
  const context = createManagedResourceContext(deployed);
  const agent = { ...ownerHeaders(runtime.identity.agentId), 'x-agentengine-identity-namespace': 'agentengine-ksxc-agent-key', 'x-agentengine-subject-type': 'account' };
  const direct = { ...ownerHeaders('tenant'), 'x-agentengine-identity-namespace': 'kscloud-iam', 'x-agentengine-subject-type': 'account' };
  const issue = headers => {
    const owner = managedRuntimePrincipal(headers);
    const claims = { format: 'agentengine.ksxc-agent-caller/v1', agent_id: runtime.identity.agentId, version_id: runtime.identity.versionId,
      manifest_sha256: runtime.identity.manifestSha256, memory_id: null, subject_digest: owner.digest,
      expires_at: Math.floor(Date.now() / 1000) + 60, credential_generation: 'b'.repeat(32) };
    return { ...headers, 'x-agentengine-resource-permit': `drp1.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${'a'.repeat(64)}` };
  };
  const agentHeaders = issue(agent), directHeaders = issue(direct);
  const deniedToken = 'fixture-private-token-for-chat-error';
  const runLogs = [];
  let pending;
  const started = new Promise(resolve => { pending = resolve; });
  let authorizationCalls = 0;
  const verifyPermit = userId => assert.ok(context.ksxcPermit(userId));
  const traceInputs = [];
  const api = await setup(t, { useProjection: true, managedResourceContext: context, withResourceContext: context.run,
    observability: { setRunIdentity: (_identity, content) => traceInputs.push(content.user) },
    runLog: entry => runLogs.push(entry),
    ksxcRuntime: { listModels: async ({ userId }) => { verifyPermit(userId); return [{ id: 'model' }]; },
      authorizeConnection: async ({ userId }) => { verifyPermit(userId); authorizationCalls++; } },
    onRun: request => {
      assert.equal(request.businessInvocation.userId, undefined);
      assert.ok(context.ksxcPermit(managedRuntimePrincipal(direct).userId));
      assert.throws(() => context.permit(), { code: 'MANAGED_RESOURCE_PERMIT_REQUIRED' });
      if (request.input === 'pending') pending();
      if (request.input === 'denied') throw Object.assign(new Error(deniedToken), { code: 'KSXC_MODEL_FORBIDDEN' });
      request.onFrame?.({ kind: 'assistant', value: { type: 'chunk', attemptId: 'discard', chunk: { type: 'text-delta', index: 0, text: 'speculation' } } });
      request.onFrame?.({ kind: 'assistant', value: { type: 'end', attemptId: 'discard', outcome: { kind: 'discarded' } } });
    } });
  const action = (name, body, headers = agentHeaders) => api.action(name, body, 'alice', headers);
  const get = (path, headers = directHeaders) => fetch(`${api.origin}${path}`, { headers: { authorization: `Bearer ${token}`,
    'x-agentengine-target-version-id': runtime.identity.versionId, 'x-agentengine-manifest-sha256': runtime.identity.manifestSha256, ...headers } });
  const body = { SessionId: 'canonical', UserId: 'forged' };
  assert.equal((await action('CreateSession', body, agent)).status, 403);
  assert.equal((await action('ListAgentModels', {})).status, 200);
  assert.equal((await action('CreateSession', body)).status, 200);
  const run = await action('RunAgent', { ...body, BusinessSessionId: 'forged', InvocationId: 'one', ResponsesInput: 'canonical turn' });
  assert.equal(run.status, 200);
  const { Data: sent } = await run.json();
  assert.equal(sent.output_text, 'answer:canonical turn');
  assert.equal((await action('GetSession', body)).status, 200);
  assert.equal((await action('ListSessions', {})).status, 200);
  assert.ok((await (await action('ListSessionMessages', body)).json()).Data.Messages.length);
  assert.ok((await (await action('ListSessionEvents', body)).json()).Data.Events.length);
  assert.equal((await action('CancelRun', { ...body, InvocationId: 'one' })).status, 404);
  assert.equal((await action('GetSession', body, ownerHeaders('alice'))).status, 404);
  assert.equal((await action('GetSession', body, { ...agentHeaders, 'x-agentengine-subject-id': 'other-agent' })).status, 401);
  const active = await action('RunAgent', { ...body, InvocationId: 'pending', ResponsesInput: 'pending', Stream: true });
  await started;
  assert.equal((await action('CancelRun', { ...body, InvocationId: 'pending' }, ownerHeaders('alice'))).status, 404);
  assert.equal((await action('CancelRun', { ...body, InvocationId: 'pending' })).status, 200);
  assert.match(await active.text(), /RUNTIME_CANCELLED/);
  assert.deepEqual(await (await get(`/v1/responses/${sent.id}`)).json(), sent);
  assert.deepEqual(await (await get('/v1/models')).json(), { object: 'list', data: [{ id: 'model', object: 'model', created: 0, owned_by: 'ksxc' }] });
  assert.equal((await get('/v1/models', direct)).status, 403);
  assert.equal((await get('/v1/models', { ...directHeaders, authorization: 'Bearer public-key' })).status, 401);

  const post = (path, request, headers = directHeaders) => api.post(path, request, 'alice', headers);
  const native = await (await post('/v1/responses', { input: 'durable response', session_id: 'public-openai' })).json();
  assert.equal(native.session_id, 'public-openai');
  assert.equal((await action('GetSession', { SessionId: native.session_id })).status, 200);
  const alias = await action('GetSession', { SessionId: native.conversation.id });
  assert.equal(alias.status, 200);
  assert.equal((await alias.json()).Data.Session.SessionId, native.session_id);
  assert.equal((await action('GetSession', { SessionId: native.conversation.id }, ownerHeaders('alice'))).status, 404);
  assert.ok((await (await action('ListSessions', {})).json()).Data.Sessions.some(row => row.SessionId === native.session_id));
  const modelCalls = api.counts().modelCalls;
  api.live.clear(); await api.restart();
  assert.deepEqual(await (await get(`/v1/responses/${native.id}`)).json(), native);
  assert.equal(api.counts().modelCalls, modelCalls);
  assert.equal((await get(`/v1/responses/${native.id}`, agentHeaders)).status, 401);
  const other = issue({ ...direct, 'x-agentengine-business-tenant-id': 'other-tenant', 'x-agentengine-subject-id': 'other-tenant' });
  assert.equal((await get(`/v1/responses/${native.id}`, other)).status, 404);
  assert.equal((await get(`/v1/responses/${native.id}`, direct)).status, 403);
  assert.equal((await get(`/v1/responses/${native.id}`, { ...directHeaders, 'x-agentengine-target-version-id': 'stale' })).status, 409);

  const chat = await (await post('/v1/chat/completions', { model: 'model', messages: [{ role: 'user', content: 'hello' }] })).json();
  assert.equal(chat.object, 'chat.completion'); assert.match(chat.id, /^chatcmpl-/);
  assert.equal(chat.choices[0].message.content, 'answer:hello');
  assert.deepEqual(chat.usage, { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 });
  const streamed = await post('/v1/chat/completions', { model: 'model', stream: true, stream_options: { include_usage: true },
    messages: [{ role: 'assistant', content: 'previous reply' }, { role: 'user', content: [{ type: 'text', text: 'follow-up' }] }] });
  assert.equal(streamed.status, 200); assert.match(streamed.headers.get('content-type'), /text\/event-stream/);
  const wire = await streamed.text();
  assert.doesNotMatch(wire, /speculation|response\.output|^event:/m);
  const chunks = wire.trim().split('\n\n');
  assert.equal(chunks.pop(), 'data: [DONE]');
  const decoded = chunks.map(line => JSON.parse(line.slice(6)));
  assert.equal(decoded[0].choices[0].delta.role, 'assistant');
  assert.match(decoded[1].choices[0].delta.content, /previous reply.*follow-up/);
  assert.equal(traceInputs.at(-1), 'follow-up');
  assert.equal(decoded[2].choices[0].finish_reason, 'stop');
  assert.deepEqual(decoded[3].usage, chat.usage);
  const diagnostics = t.mock.method(console, 'error', () => {});
  const denied = { model: 'model', messages: [{ role: 'user', content: 'denied' }] };
  const refused = await post('/v1/chat/completions', denied);
  assert.equal(refused.status, 403);
  const failure = await refused.json();
  assert.equal(failure.error.type, 'invalid_request_error');
  const failedStream = await (await post('/v1/chat/completions', { ...denied, stream: true })).text();
  assert.ok(failedStream.endsWith(`data: ${JSON.stringify(failure)}\n\ndata: [DONE]\n\n`));
  assert.ok(diagnostics.mock.callCount() >= 2);
  assert.ok(!JSON.stringify([diagnostics.mock.calls.map(call => call.arguments), runLogs, failedStream]).includes(deniedToken));
  diagnostics.mock.restore();
  for (const [change, code] of [
    [{ n: 2 }, 'RESPONSES_CHAT_COMPLETION_UNSUPPORTED_FIELD'],
    [{ extra: true }, 'RESPONSES_CHAT_COMPLETION_UNSUPPORTED_FIELD'],
    [{ messages: [{ role: 'assistant', content: 'hello' }] }, 'RESPONSES_CHAT_COMPLETION_USER_MESSAGE_REQUIRED'],
    [{ messages: [{ role: 'user', content: '' }] }, 'RESPONSES_TEXT_INPUT_REQUIRED'],
    [{ stream_options: { include_usage: true } }, 'RESPONSES_CHAT_COMPLETION_STREAM_OPTIONS_INVALID'],
  ]) {
    const invalid = await post('/v1/chat/completions', { ...denied, ...change });
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).error.code, code);
  }
  assert.equal((await post('/v1/chat/completions', { model: 'model', messages: [{ role: 'user', content: 'hello' }] }, direct)).status, 403);
  assert.equal((await action('DeleteSession', body)).status, 200);
  assert.equal((await action('GetSession', body)).status, 404);
  assert.ok(authorizationCalls >= 9);
});

test('managed run logs use public session and invocation IDs with the deployed version', async t => {
  const logs = [];
  const api = await setup(t, { runLog: entry => logs.push(entry) });
  const response = await api.action('RunAgent', { SessionId: 'logs-public-session', InvocationId: 'logs-invocation',
    ResponsesInput: 'private-content', Stream: true });
  assert.equal(response.status, 200);
  const body = await response.text();
  assert(body.includes('response.completed'));
  assert.deepEqual(logs.map(entry => entry.event), ['runtime.run.started', 'runtime.run.completed']);
  for (const entry of logs) {
    assert.equal(entry.agentId, runtime.identity.agentId);
    assert.equal(entry.versionId, runtime.identity.versionId);
    assert.equal(entry.runtimeName, runtime.identity.runtimeName);
    assert.equal(entry.sessionId, 'logs-public-session');
    assert.equal(entry.invocationId, 'logs-invocation');
  }
  assert(!JSON.stringify(logs).includes('private-content'));
});

test('managed history flush failure is logged as failure rather than completion', async t => {
  const logs = [];
  const api = await setup(t, { runLog: entry => logs.push(entry),
    onRun: () => { api.services.sessions.flush = async () => false; } });
  const response = await api.run('private-content', 'flush-failure');
  assert.equal(response.status, 503);
  assert.deepEqual(logs.map(entry => entry.event), ['runtime.run.started', 'runtime.run.failed']);
  assert.equal(logs[1].code, 'RUNTIME_SESSION_PERSISTENCE_REQUIRED');
});

test('cold interrupted history uses one canonical DSH observation without rewriting its physical log', async t => {
  const api = await setup(t, { repairColdOpenTurn: true });
  assert.equal((await api.run('answer committed before process exit', 'interrupted-run')).status, 200);
  const id = api.stored.keys().next().value;
  const raw = api.stored.get(id).events;
  assert.equal(raw.pop().type, 'turn/end');
  const physical = structuredClone(raw);
  api.live.clear();
  await api.restart();
  const response = await api.action('ListSessionEvents', { SessionId: 'public-session', Limit: 100 });
  const result = await response.json();
  assert.equal(response.status, 200, JSON.stringify(result));
  assert.deepEqual(result.Data.Events.filter(event => event.EventType === 'run_status').map(event => event.Metadata.status),
    ['in_progress', 'failed']);
  assert.ok(result.Data.Events.every(event => event.InvocationId === 'interrupted-run'));
  const messages = await api.action('ListSessionMessages', { SessionId: 'public-session' });
  assert.equal(messages.status, 200);
  assert.deepEqual((await messages.json()).Data.Messages.map(message => message.Role), ['user', 'assistant']);
  assert.deepEqual(api.stored.get(id).events, physical, 'a cold read must not write reconstructed closers to the native log');
  assert.equal(api.counts().modelCalls, 1, 'history reconstruction must not replay the interrupted business request');
  assert.equal(api.counts().observationsDisposed, 2, 'each canonical observation lease must be released');
});

test('real HTTP carries memory permits only inside each active runner, outside native input and history', async t => {
  const context = createManagedResourceContext({ ...runtime, declaration: { resources: { memory: { id: 'mem-test' } } } });
  const observed = [];
  const api = await setup(t, { withResourceContext: context.run, onRun: async request => {
    const grant = context.permit();
    assert.equal(JSON.stringify(request).includes('drp1.'), false);
    observed.push(JSON.parse(Buffer.from(grant.split('.')[1], 'base64url')).subject_digest);
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(context.permit(), grant);
  } });
  const grants = Object.fromEntries(['alice', 'bob'].map(user => [user,
    `drp1.${Buffer.from(JSON.stringify({ format: 'agentengine.dsh-memory-permit/v1',
      agent_id: runtime.identity.agentId, version_id: runtime.identity.versionId,
      manifest_sha256: runtime.identity.manifestSha256, memory_id: 'mem-test',
      subject_digest: managedRuntimePrincipal(ownerHeaders(user)).digest,
      expires_at: Math.floor(Date.now() / 1000) + 60 })).toString('base64url')}.${'f'.repeat(64)}`]));
  const results = await Promise.all(['alice', 'bob'].map(user => api.action('RunAgent', {
    SessionId: `permit-${user}`, InvocationId: `permit-${user}-1`, ResponsesInput: 'hello', Stream: false,
    UserId: 'forged', Metadata: { permit: 'forged' },
  }, user, { 'x-agentengine-resource-permit': grants[user] })));
  assert.ok(results.every(response => response.status === 200));
  assert.deepEqual(observed.sort(), ['alice', 'bob'].map(user => managedRuntimePrincipal(ownerHeaders(user)).digest).sort());
  assert.throws(() => context.permit(), { code: 'MANAGED_RESOURCE_PERMIT_REQUIRED' });
  assert.equal(JSON.stringify([...api.stored.values()]).includes('drp1.'), false);
  const rejected = await api.action('RunAgent', { SessionId: 'permit-missing', InvocationId: 'missing', ResponsesInput: 'hello' });
  assert.equal(rejected.status, 403);
  assert.equal(observed.length, 2);
});

test('managed data APIs require a complete trusted carrier; body user cannot impersonate it', async t => {
  const api = await setup(t);
  const headers = ownerHeaders('alice'); delete headers['x-agentengine-subject-id'];
  assert.throws(() => managedRuntimePrincipal(headers), { code: 'RUNTIME_TRUSTED_IDENTITY_REQUIRED' });
  assert.equal(managedRuntimePrincipal(ownerHeaders('alice')).userId, 'aeu_b69b45fb0384e1515da62eac2fc27a8f2137f9b9bc9dbc25f704a092a75a6e33', 'matches the Server/KsADK Python identity fixture');
  assert.throws(() => managedRuntimePrincipal({ ...ownerHeaders('alice'), 'x-agentengine-subject-id': 'x\nInjected' }), { code: 'RUNTIME_TRUSTED_IDENTITY_INVALID' });
  const missing = await api.post('/v1/responses', { input: 'hi', user: 'alice' }, 'alice', { 'x-agentengine-subject-id': '' });
  assert.equal(missing.status, 401); assert.equal(api.counts().creates, 0);
  const created = await (await api.action('CreateSession', { SessionId: 'public-session', UserId: 'forged' })).json();
  assert.equal(created.Code, 0); assert.equal(created.Data.Session.UserId, managedRuntimePrincipal(ownerHeaders('alice')).userId);
  assert.equal((await api.action('GetSession', { SessionId: 'public-session', UserId: 'alice' }, 'bob')).status, 404);
  assert.equal((await api.action('CreateSession', { SessionId: 'public-session', UserId: 'alice' }, 'bob')).status, 404);
  assert.equal((await api.action('GetSession', { SessionId: 'public-session', AgentId: 'other' })).status, 404);
  assert.equal((await api.action('CreateSession', { SessionId: '../unsafe' })).status, 400);
});

test('public KSXC Responses use an Agent credential permit and keep continuation private to the authenticated principal', async t => {
  const deployed = { ...runtime, identity: { ...runtime.identity, runtimeName: 'ksxc' } };
  const context = createManagedResourceContext(deployed);
  const account = { ...ownerHeaders('tenant'), 'x-agentengine-identity-namespace': 'kscloud-iam', 'x-agentengine-subject-type': 'account' };
  const owner = managedRuntimePrincipal(account);
  const grant = (identity, format, extra = {}) => {
    const claims = { format, agent_id: runtime.identity.agentId, version_id: runtime.identity.versionId,
      manifest_sha256: runtime.identity.manifestSha256, memory_id: null, subject_digest: identity.digest,
      expires_at: Math.floor(Date.now() / 1000) + 60, ...extra };
    return `drp1.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${'a'.repeat(64)}`;
  };
  const accountPermit = grant(owner, 'agentengine.ksxc-agent-caller/v1', { credential_generation: 'b'.repeat(32) });
  const user = managedRuntimePrincipal(ownerHeaders('alice'));
  const userPermit = grant(user, 'agentengine.ksxc-caller/v1');
  const accountHeaders = { ...account, 'x-agentengine-resource-permit': accountPermit };
  const seen = [];
  const api = await setup(t, { managedResourceContext: context, withResourceContext: context.run,
    ksxcRuntime: { listModels: async ({ userId }) => {
      assert.equal(context.ksxcPermit(userId), userId === owner.userId ? accountPermit : userPermit);
      return [{ id: 'model' }];
    } }, onRun: request => {
      assert.equal(context.ksxcPermit(owner.userId), accountPermit);
      assert.throws(() => context.permit(), { code: 'MANAGED_RESOURCE_PERMIT_REQUIRED' });
      seen.push(request.sessionId);
    } });
  const post = (body, headers = accountHeaders) => api.post('/v1/responses', body, 'alice', headers);
  const missing = await post({ input: 'hello' }, account);
  assert.equal(missing.status, 403);
  assert.equal((await missing.json()).error.code, 'KSXC_EXPLICIT_AUTH_REQUIRED');
  assert.equal((await post({ input: 'hello' }, { ...accountHeaders, authorization: 'Bearer public-agent-key' })).status, 401);
  assert.equal((await post({ input: 'hello' }, { ...accountHeaders, 'x-agentengine-target-version-id': 'replaced' })).status, 409);
  assert.equal((await post({ input: 'hello' }, { ...account, 'x-agentengine-resource-permit': userPermit })).status, 403);
  assert.equal((await api.action('ListAgentModels', {}, 'alice', accountHeaders)).status, 401);
  assert.equal((await api.action('RunAgent', { ResponsesInput: 'hello' }, 'alice', accountHeaders)).status, 401);
  assert.equal((await api.post('/runs', { input: 'hello', requestId: 'other-route' }, 'alice', accountHeaders)).status, 401);

  const first = await post({ input: 'turn one', session_id: 'account-session' });
  assert.equal(first.status, 200);
  const response = await first.json();
  assert.equal(response.model, 'model');
  assert.equal(response.output_text, 'answer:turn one');
  assert.equal(JSON.stringify(response).includes(accountPermit), false);
  await api.restart();
  const second = await post({ input: 'turn two', previous_response_id: response.id, user: 'ignored-public-field' });
  assert.equal(second.status, 200);
  assert.equal((await second.json()).conversation.id, response.conversation.id);
  assert.equal(api.counts().creates, 1);
  assert.equal(seen[0], seen[1]);
  assert.equal((await post({ input: 'cannot cross principals', previous_response_id: response.id },
    { 'x-agentengine-resource-permit': userPermit })).status, 404);
  assert.equal((await api.action('ListAgentModels', {}, 'alice', { 'x-agentengine-resource-permit': userPermit })).status, 200);
});

// Native trusted-principal binding is exercised through its whole-turn port
// in native-managed-studio-binding and studio-native-harness, not this model bridge.
for (const profile of ['dsh-native', 'codex']) {
  test(`managed HTTP -> durable owner -> ${profile} resource adapter ignores forged UserId across restart`, async t => {
    let resolveResourceUser;
    const identities = [];
    const api = await setup(t, { onRun: async request => {
      const bridge = createRuntimeBridge();
      bindDshAgentRoute(request.sessionId, { agentId: 'ar-managed', runtime: profile, local: true,
        nativeTools: true, agentRevision: 1, agent: { session: { header: { cwd: '/tmp/resource-http-fixture' } } } }, bridge);
      const adapter = createDshRuntimeAdapter({ bridge, resolveResourceUser,
        localHandler: async () => async (req, res) => {
          let raw = ''; for await (const chunk of req) raw += chunk;
          identities.push(JSON.parse(raw).userId);
          res.writeHead(200); res.end('data: {"runtimeEvent":{"event_type":"run.completed"}}\n\ndata: [DONE]\n\n');
        },
        codexResourceContext: async options => { identities.push(options.userId); return {}; },
        codexRuntime: { async *stream() { yield { type: 'text', text: 'fixture' }; } },
      });
      try {
        for await (const _chunk of adapter.stream({ sessionId: request.sessionId, userId: 'forged',
          metadata: { userId: 'forged' }, messages: [{ role: 'user', content: request.input }] })) {}
      } finally { bridge.close(); }
    } });
    const openResolver = () => createManagedResourceIdentityResolver({ runtime, directory: api.root });
    resolveResourceUser = await openResolver();
    const run = (session, user, id) => api.action('RunAgent', { SessionId: session, InvocationId: id,
      UserId: 'forged', ResponsesInput: 'memory lookup', Stream: false }, user);
    assert.equal((await run('alice-one', 'alice', 'a1')).status, 200);
    await api.restart(); resolveResourceUser = await openResolver();
    assert.equal((await run('alice-one', 'alice', 'a2')).status, 200);
    assert.equal((await run('alice-two', 'alice', 'a3')).status, 200);
    assert.equal((await run('bob-one', 'bob', 'b1')).status, 200);
    const before = identities.length;
    assert.equal((await run('alice-one', 'bob', 'stolen')).status, 404);
    assert.equal(identities.length, before);
    assert.deepEqual(identities, [
      ...Array(3).fill(managedRuntimePrincipal(ownerHeaders('alice')).userId),
      managedRuntimePrincipal(ownerHeaders('bob')).userId,
    ]);
  });
}

test('parallel creation is idempotent and a completed session is reused after HTTP/metadata reopen', async t => {
  const api = await setup(t);
  const results = await Promise.all(Array.from({ length: 5 }, () => api.action('CreateSession', { SessionId: 'public-session' }).then(response => response.json())));
  assert.ok(results.every(result => result.Code === 0)); assert.equal(api.counts().creates, 1);
  const first = await (await api.run('one', 'first')).json();
  await api.restart();
  assert.equal((await api.action('CreateSession', { SessionId: 'public-session' })).status, 200);
  const replay = await (await api.run('one', 'first')).json();
  assert.equal(first.id, replay.id); assert.equal(api.counts().creates, 1); assert.equal(api.counts().modelCalls, 1);
  assert.equal((await api.run('changed', 'first')).status, 409);
});

test('Action streaming and Responses use the same native session; invocation mapping and body isolation survive reopen', async t => {
  const api = await setup(t);
  const response = await api.action('RunAgent', { Messages: [{ role: 'user', content: 'first' }], SessionId: 'public-session',
    InvocationId: 'public-invocation', Stream: true, ApiFormat: 'responses', UserId: 'spoofed' });
  assert.equal(response.status, 200);
  const frames = []; for await (const frame of readSse(response.body)) frames.push(frame);
  const completed = frames.find(frame => frame.type === 'response.completed');
  assert.equal(completed.response.output_text, 'answer:first');
  assert.equal(completed.response.session_id, 'public-session');
  assert.ok(completed.response.conversation.id.startsWith('conv_'));
  assert.ok(frames.some(frame => frame.type === 'response.output_text.delta'));
  await api.restart();
  const history = await (await api.action('ListSessionMessages', { SessionId: 'public-session', IncludeReasoning: true, IncludeToolEvents: true })).json();
  assert.deepEqual(history.Data.Messages.map(message => message.Role), ['user', 'assistant']);
  assert.deepEqual(history.Data.Messages.map(message => message.InvocationId), ['public-invocation', 'public-invocation']);
  assert.equal(history.Data.Messages[1].Reasoning[0].text, 'checked');
  assert.deepEqual(history.Data.Messages[1].ToolEvents, [{ Type: 'tool_call', SeqId: 4, ToolCallId: 'call', Name: 'lookup',
    Args: '{}', Status: 'completed', Result: 'found', ResultSeqId: 5 }]);
  assert.equal(JSON.stringify(history).includes('discarded'), false);
  assert.ok(api.counts().flushed >= 3);
  const continued = await api.post('/v1/responses', { input: 'next', previous_response_id: completed.response.id, request_id: 'next', user: 'another' });
  assert.equal(continued.status, 200); assert.equal(api.counts().creates, 1);
});

test('history pages preserve whole invocation groups and a fixed epoch/snapshot across new messages', async t => {
  const api = await setup(t);
  for (let index = 1; index <= 4; index++) assert.equal((await api.run(`question-${index}`, `invocation-${index}`)).status, 200);
  const first = (await (await api.action('ListSessionMessages', { SessionId: 'public-session', Limit: 2 })).json()).Data;
  assert.deepEqual(first.Messages.map(message => message.Content.text), ['question-4', 'answer:question-4']);
  assert.ok(first.HasMore); assert.equal(first.NextCursor, first.Messages[0].StartSeqId);
  assert.equal((await api.action('ListSessionMessages', { SessionId: 'public-session', BeforeSeqId: first.NextCursor })).status, 409);
  await api.run('question-5', 'invocation-5');
  const seen = [...first.Messages]; let page = first;
  while (page.HasMore) {
    page = (await (await api.action('ListSessionMessages', { SessionId: 'public-session', Limit: 2, BeforeSeqId: page.NextCursor,
      HistoryEpoch: first.HistoryEpoch, SnapshotSeqId: first.SnapshotSeqId })).json()).Data;
    seen.unshift(...page.Messages);
  }
  assert.equal(seen.length, 8); assert.equal(new Set(seen.map(message => message.MessageId)).size, 8);
  assert.equal(seen.some(message => message.Content.text.includes('question-5')), false);
  const forward = (await (await api.action('ListSessionMessages', { SessionId: 'public-session', Limit: 3, AfterSeqId: 0 })).json()).Data;
  assert.deepEqual(forward.Messages.map(message => message.Content.text), ['question-1', 'answer:question-1']);
  const next = (await (await api.action('ListSessionMessages', { SessionId: 'public-session', Limit: 2, AfterSeqId: forward.LatestSeqId,
    HistoryEpoch: forward.HistoryEpoch, SnapshotSeqId: forward.SnapshotSeqId })).json()).Data;
  assert.equal(next.Messages[0].Content.text, 'question-2');
  assert.equal((await api.action('ListSessionMessages', { SessionId: 'public-session', HistoryEpoch: 'stale' })).status, 409);
});

test('logical session deletion is durable, hidden from lists and rejects every old response handle', async t => {
  const api = await setup(t);
  const response = await (await api.run('first', 'first')).json();
  assert.equal((await api.action('DeleteSession', { SessionId: 'public-session' }, 'bob')).status, 404);
  const deleted = await (await api.action('DeleteSession', { SessionId: 'public-session' })).json();
  assert.equal(deleted.Data.Deleted, true); assert.equal(deleted.Data.RetainedNativeHistory, true);
  await api.restart();
  assert.equal((await api.action('GetSession', { SessionId: 'public-session' })).status, 404);
  assert.equal((await api.action('ListSessionMessages', { SessionId: 'public-session' })).status, 404);
  assert.equal((await api.run('again', 'second')).status, 409);
  assert.equal((await api.post('/v1/responses', { input: 'again', previous_response_id: response.id })).status, 404);
  assert.equal((await (await api.action('ListSessions', {})).json()).Data.Total, 0);
  assert.equal((await (await api.action('DeleteSession', { SessionId: 'public-session' })).json()).Data.Deleted, true);
  assert.equal(api.counts().modelCalls, 1);
});

test('lost native state cannot silently become a fresh empty conversation', async t => {
  const api = await setup(t);
  await api.run('first', 'first');
  const nativeId = api.stored.keys().next().value;
  api.stored.delete(nativeId); api.live.delete(nativeId);
  assert.equal((await api.run('next', 'next')).status, 503);
  assert.equal((await api.action('ListSessionMessages', { SessionId: 'public-session' })).status, 503);
  assert.equal(api.counts().creates, 1);
});

test('Hosted UI offset event pages expose the full frozen total without losing older events', async t => {
  const api = await setup(t);
  await api.run('first', 'first');
  await api.run('second', 'second');
  const read = async fields => {
    const response = await api.action('ListSessionEvents', { SessionId: 'public-session', ...fields });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    return result.Data;
  };
  const full = await read({ Limit: 100 });
  const first = await read({ Offset: 0, Limit: 3 });
  assert.equal(first.Total, full.Events.length);
  assert.equal(first.Offset, 0); assert.equal(first.Limit, 3);
  const cursor = { HistoryEpoch: first.HistoryEpoch, SnapshotSeqId: first.SnapshotSeqId, CursorSource: first.CursorSource };
  await api.run('after snapshot', 'third');
  const pages = [];
  for (let offset = 0; offset < first.Total; offset += 3) {
    const page = await read({ ...cursor, Offset: offset, Limit: 3 });
    assert.equal(page.Total, first.Total);
    assert.equal(page.HasMore, offset + page.Events.length < first.Total);
    pages.push(...page.Events);
  }
  assert.deepEqual(pages, full.Events.toReversed());
  const empty = await read({ ...cursor, Offset: first.Total, Limit: 3 });
  assert.deepEqual(empty.Events, []); assert.equal(empty.HasMore, false);
  const filtered = await read({ ...cursor, Offset: 0, Limit: 1, EventTypes: ['assistant_message'] });
  assert.equal(filtered.Total, 2);
  assert.deepEqual(filtered.Events.map(event => event.InvocationId), ['second']);
  assert.equal((await api.action('ListSessionEvents', { SessionId: 'public-session', Offset: 1 })).status, 409);
});

test('explicit session sequence pages acknowledge the Server contract through an empty terminal page', async t => {
  const api = await setup(t);
  await api.run('first', 'first');
  const seen = []; let page, after = 0;
  do {
    const response = await api.action('ListSessionEvents', { SessionId: 'public-session', EventOrder: 'session_seq', Limit: 2,
      AfterSeqId: after, ...(page ? { HistoryEpoch: page.HistoryEpoch, SnapshotSeqId: page.SnapshotSeqId } : {}) });
    assert.equal(response.status, 200);
    page = (await response.json()).Data;
    assert.equal(page.EventOrder, 'session_seq');
    assert.equal(typeof page.HasMore, 'boolean');
    assert.ok(Number.isSafeInteger(page.NextCursor) && page.NextCursor > after);
    seen.push(...page.Events); after = page.NextCursor;
  } while (page.HasMore);
  assert.equal(seen.length, 6);
  const empty = (await (await api.action('ListSessionEvents', { SessionId: 'public-session', EventOrder: 'session_seq',
    AfterSeqId: after, HistoryEpoch: page.HistoryEpoch, SnapshotSeqId: page.SnapshotSeqId })).json()).Data;
  assert.deepEqual(empty.Events, []); assert.equal(empty.HasMore, false); assert.equal(empty.NextCursor, after);
});

test('explicit session sequence pages respect a BeforeSeqId upper bound', async t => {
  const api = await setup(t);
  await api.run('first', 'first');
  const full = (await (await api.action('ListSessionEvents', { SessionId: 'public-session' })).json()).Data;
  const read = async fields => {
    const response = await api.action('ListSessionEvents', { SessionId: 'public-session', EventOrder: 'session_seq',
      HistoryEpoch: full.HistoryEpoch, SnapshotSeqId: full.SnapshotSeqId, ...fields });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    return result.Data;
  };
  assert.deepEqual((await read({ BeforeSeqId: 3 })).Events.map(event => event.SeqId), [1, 2]);
  const first = await read({ AfterSeqId: 1, BeforeSeqId: 6, Limit: 2 });
  assert.deepEqual(first.Events.map(event => event.SeqId), [2, 4]);
  assert.equal(first.NextCursor, 4); assert.equal(first.HasMore, true);
  const last = await read({ AfterSeqId: first.NextCursor, BeforeSeqId: 6, Limit: 2 });
  assert.deepEqual(last.Events.map(event => event.SeqId), [5]);
  assert.equal(last.NextCursor, 5); assert.equal(last.HasMore, false);
  const empty = await read({ AfterSeqId: last.NextCursor, BeforeSeqId: 6 });
  assert.deepEqual(empty.Events, []); assert.equal(empty.NextCursor, 5); assert.equal(empty.HasMore, false);
});

test('event reads retain public invocation/status identity and omit private native configuration', async t => {
  const api = await setup(t);
  await api.run('question', 'public-run');
  const id = api.stored.keys().next().value;
  api.append(id, [{ type: 'request/header', data: { credential: 'private-upstream' } }]);
  const result = await (await api.action('ListSessionEvents', { SessionId: 'public-session', Limit: 100, EventOrder: 'session_seq' })).json();
  assert.equal(result.Code, 0);
  assert.deepEqual(result.Data.Events.filter(event => event.EventType === 'run_status').map(event => event.Metadata.status), ['in_progress', 'completed']);
  assert.ok(result.Data.Events.every(event => event.InvocationId === 'public-run'));
  assert.equal(JSON.stringify(result).includes('private-upstream'), false);
  const filtered = await (await api.action('ListSessionEvents', { SessionId: 'public-session', EventTypes: ['assistant_message'] })).json();
  assert.deepEqual(filtered.Data.Events.map(event => event.EventType), ['assistant_message']);
  assert.equal((await api.action('ListSessionEvents', { SessionId: 'public-session', Offset: -1 })).status, 400);
  const bootstrap = (await (await api.action('GetAgentUiBootstrap', {})).json()).Data;
  assert.equal(bootstrap.Model.id, 'model'); assert.equal(bootstrap.HostedChat.Transports[0].Runtime, 'dsh');
  const catalog = (await (await api.action('ListAgentModels', {})).json()).Data;
  assert.equal(catalog.Current, 'model'); assert.equal(catalog.Models[0].id, 'model');
  // Unlike Messages, Events obey a hard event limit and may split a turn.
  const seen = []; let page;
  do {
    page = (await (await api.action('ListSessionEvents', { SessionId: 'public-session', Limit: 2, AfterSeqId: page?.LatestSeqId ?? 0,
      ...(page ? { HistoryEpoch: page.HistoryEpoch, SnapshotSeqId: page.SnapshotSeqId } : {}) })).json()).Data;
    assert.ok(page.Events.length <= 2); seen.push(...page.Events);
  } while (page.HasMore);
  assert.deepEqual(seen.map(event => event.EventId), result.Data.Events.map(event => event.EventId));
  const backward = []; let older;
  do {
    older = (await (await api.action('ListSessionEvents', { SessionId: 'public-session', Limit: 2,
      ...(older ? { BeforeSeqId: older.NextCursor, HistoryEpoch: older.HistoryEpoch, SnapshotSeqId: older.SnapshotSeqId } : {}) })).json()).Data;
    assert.ok(older.Events.length <= 2); backward.unshift(...older.Events);
  } while (older.HasMore);
  assert.deepEqual(backward.map(event => event.EventId), result.Data.Events.map(event => event.EventId));
});

test('history rejects a replaced native source and bounds an oversized invocation instead of fabricating empty success', async t => {
  const api = await setup(t);
  await api.run('question', 'first');
  const id = api.stored.keys().next().value;
  const record = api.stored.get(id);
  record.header.createdAt += 1000;
  assert.equal((await api.action('ListSessionMessages', { SessionId: 'public-session' })).status, 409);
  record.header.createdAt -= 1000;
  // Keep this one invocation open across many bounded native slices.
  record.events.pop();
  api.append(id, Array.from({ length: 8300 }, () => ({ type: 'step/start', data: {} })));
  api.append(id, [{ type: 'turn/end', data: { reason: { kind: 'completed' } } }]);
  const limited = await api.action('ListSessionMessages', { SessionId: 'public-session' });
  assert.equal(limited.status, 429); assert.equal((await limited.json()).ReasonCode, 'HISTORY_PROJECTION_BUDGET_EXCEEDED');
});

test('owned live status distinguishes unknown and idle and carries only the executing platform invocation', async t => {
  const api = await setup(t);
  const session = { SessionId: 'public-session' };
  assert.equal((await api.action('CreateSession', session)).status, 200);
  const project = async () => (await (await api.action('ListSessionEvents', session)).json()).Data;

  let page = await project();
  assert.equal(page.ActiveRunStatus, 'unknown', 'a runtime without observable native state cannot assert idle');
  assert.equal(Object.hasOwn(page, 'ActiveInvocationId'), false);
  api.services.sessionController.state = async () => ({ running: false, active: false, pendingInput: [], queue: null });
  page = await project();
  assert.equal(page.ActiveRunStatus, 'idle');
  assert.equal(Object.hasOwn(page, 'ActiveInvocationId'), false);
  api.services.sessionController.state = async () => ({ running: false, active: true, pendingInput: [],
    queue: [{ content: 'unattributed queued input' }] });
  page = await project();
  assert.equal(page.ActiveRunStatus, 'unknown');
  assert.doesNotMatch(JSON.stringify(page), /unattributed queued input/);
  api.services.sessionController.state = async () => ({ running: true, active: true, pendingInput: [], queue: [] });
  assert.equal((await project()).ActiveRunStatus, 'unknown', 'unattributed native execution has no public InvocationId');

  const response = await api.action('RunAgent', {
    ...session, InvocationId: 'platform-invocation', ResponsesInput: 'pending', Stream: true,
  });
  t.after(() => response.body.cancel().catch(() => {}));
  assert.equal(response.status, 200);
  const iterator = readSse(response.body)[Symbol.asyncIterator]();
  assert.equal((await iterator.next()).value.type, 'response.created');
  page = await project();
  assert.equal(page.ActiveRunStatus, 'running');
  assert.equal(page.ActiveInvocationId, 'platform-invocation');
  assert.deepEqual(page.PendingInteractions, []);
  const details = (await (await api.action('GetSession', session)).json()).Data.Session;
  assert.equal(details.ActiveInvocationId, 'platform-invocation');
  assert.equal(details.ActiveRunStatus, 'running');
  assert.equal((await api.action('ListSessionEvents', session, 'bob')).status, 404);
  assert.equal((await api.action('GetSession', session, 'bob')).status, 404);

  assert.equal((await api.action('CancelRun', { ...session, InvocationId: 'platform-invocation' })).status, 200);
  for await (const _ of { [Symbol.asyncIterator]: () => iterator }) { /* let native cancellation settle */ }
  api.services.sessionController.state = async () => ({ running: false, active: true, pendingInput: [], queue: [] });
  page = await project();
  assert.equal(page.ActiveRunStatus, 'idle');
  assert.equal(Object.hasOwn(page, 'ActiveInvocationId'), false);
});

test('CancelRun validates the subject and invocation, and waits for native durability before its stream terminal', async t => {
  const api = await setup(t);
  await api.action('CreateSession', { SessionId: 'public-session' });
  let release, reached;
  const barrier = new Promise(accept => { release = accept; });
  const flushing = new Promise(accept => { reached = accept; });
  api.services.sessions.flush = async session => {
    if (api.stored.get(session.id).events.at(-1)?.data?.reason?.kind === 'aborted') { reached(); await barrier; }
    return true;
  };
  const response = await api.post('/v1/responses', { input: 'pending', session_id: 'public-session', request_id: 'pending', stream: true });
  const iterator = readSse(response.body)[Symbol.asyncIterator]();
  const initial = (await iterator.next()).value;
  assert.equal(initial.type, 'response.created');
  const concurrent = await api.run('another', 'another');
  assert.equal(concurrent.status, 409); assert.equal((await concurrent.json()).error.code, 'RUNTIME_SESSION_BUSY');
  assert.equal((await api.action('CancelRun', { SessionId: 'public-session', InvocationId: 'pending' }, 'bob')).status, 404);
  assert.equal((await api.action('CancelRun', { SessionId: 'public-session', InvocationId: 'wrong' })).status, 404);
  let ended = false;
  const remaining = (async () => { const frames = []; for await (const event of { [Symbol.asyncIterator]: () => iterator }) frames.push(event); ended = true; return frames; })();
  assert.equal((await api.action('CancelRun', { SessionId: 'public-session', InvocationId: 'pending' })).status, 200);
  await flushing;
  assert.equal(ended, false, 'native flush must settle before the terminal frame');
  release();
  const frames = await remaining;
  assert.ok(frames.some(event => event.type === 'response.canceled'));
  assert.equal(frames.some(event => event.type === 'response.completed'), false);
  const events = (await (await api.action('ListSessionEvents', { SessionId: 'public-session' })).json()).Data.Events;
  assert.equal(events.at(-1).Metadata.status, 'cancelled');
});

 test('the model-step bridge refuses local Harness before resolving resources or calling a model', async () => {
  const bridge = createRuntimeBridge();
  bindDshAgentRoute('retired-harness', { agentId: 'ar-managed', runtime: 'harness', local: true }, bridge);
  let calls = 0;
  const adapter = createDshRuntimeAdapter({ bridge, resolveResourceUser: () => { calls++; }, localHandler: async () => { calls++; } });
  try {
    await assert.rejects(async () => { for await (const chunk of adapter.stream({ sessionId: 'retired-harness' })) assert.fail('no output'); }, { code: 'STUDIO_NATIVE_TURN_REQUIRED' });
    assert.equal(calls, 0);
  } finally { bridge.close(); }
});

test('managed sessions stay readable and accept new turns after an accepted version update', async t => {
  const api = await setup(t);
  const first = await (await api.run('hello', 'update-run')).json();
  const before = await (await api.action('ListSessions', {})).json();
  assert.equal(before.Data.Total, 1);
  const previousVersion = runtime.identity.versionId;
  const previousDigest = runtime.identity.manifestSha256;
  runtime.identity.versionId = 'version-2';
  runtime.identity.manifestSha256 = 'b'.repeat(64);
  t.after(() => { runtime.identity.versionId = previousVersion; runtime.identity.manifestSha256 = previousDigest; });
  await api.restart();
  const listed = await (await api.action('ListSessions', {})).json();
  assert.equal(listed.Data.Total, 1);
  assert.equal(listed.Data.Sessions[0].VersionId, 'version-2');
  const opened = await api.action('GetSession', { SessionId: 'public-session' });
  assert.equal(opened.status, 200);
  const session = (await opened.json()).Data.Session;
  assert.equal(session.SessionId, 'public-session');
  assert.equal(session.VersionId, 'version-2');
  const messages = await api.action('ListSessionMessages', { SessionId: 'public-session' });
  assert.equal(messages.status, 200);
  const history = (await messages.json()).Data;
  assert(history.Messages.some(message => message.Content.text === 'hello'));
  assert.equal((await api.post('/v1/responses', { input: 'stale', previous_response_id: first.id })).status, 404);
  assert.equal((await api.run('continue', 'bob-cannot-resume', 'public-session', 'bob')).status, 404);
  assert.equal((await api.action('CreateSession', { SessionId: 'public-session' })).status, 200);
  const replay = await (await api.run('hello', 'update-run')).json();
  assert.equal(replay.output_text, first.output_text);
  assert.equal(api.counts().modelCalls, 1);
  const response = await api.run('continue', 'after-update');
  assert.equal(response.status, 200);
  const continued = await response.json();
  assert.equal(continued.output_text, 'answer:continue');
  assert.equal(continued.conversation.id.split('_')[1], first.conversation.id.split('_')[1]);
  assert.notEqual(continued.conversation.id, first.conversation.id);
  const linked = await api.post('/v1/responses', { input: 'same native history', session_id: 'public-session',
    previous_response_id: continued.id, request_id: 'linked-after-update' });
  assert.equal(linked.status, 200);
  assert.equal(api.counts().creates, 1);
  assert.equal(api.counts().modelCalls, 3);
});


test('managed KSXC bootstrap, model list and both run endpoints use only the authenticated account', async t => {
  const alice = managedRuntimePrincipal(ownerHeaders('alice')).userId;
  const bob = managedRuntimePrincipal(ownerHeaders('bob')).userId;
  const calls = [];
  const api = await setup(t, {
    ksxcRuntime: { listModels: async ({ userId }) => {
      if (userId === alice) return [{ id: 'model', name: 'Alice model' }];
      if (userId === bob) return [{ id: 'bob-model', name: 'Bob model' }];
      throw Object.assign(Error('connection missing'), { code: 'KSXC_CONNECTION_REQUIRED', status: 403 });
    } },
    onRun: request => calls.push(request.model),
  });
  const [aliceList, bobList] = await Promise.all(['alice', 'bob'].map(async who =>
    (await (await api.action('ListAgentModels', { UserId: 'spoof' }, who)).json()).Data));
  assert.deepEqual(aliceList.Models.map(item => item.id), ['model']);
  assert.deepEqual(bobList.Models.map(item => item.id), ['bob-model']);
  assert.equal(bobList.Current, null);
  const bootstrap = (await (await api.action('GetAgentUiBootstrap', {}, 'bob')).json()).Data;
  assert.equal(bootstrap.Model, null);
  assert.deepEqual(bootstrap.Models.map(item => item.id), ['bob-model']);
  assert.deepEqual(bootstrap.Models[0].inputModalities, ['text', 'image']);
  assert.deepEqual(aliceList.Models[0].inputModalities, ['text', 'image']);
  assert.equal((await api.action('ListAgentModels', {}, 'unconnected')).status, 403);
  assert.equal((await api.action('ListAgentModels', {}, 'alice', { 'x-agentengine-subject-type': 'account' })).status, 401);
  assert.equal((await api.post('/v1/responses', { session_id: 'denied', input: 'hidden', model: 'model', user: 'alice' }, 'bob')).status, 403);
  assert.equal((await api.action('RunAgent', { SessionId: 'denied', UserId: 'alice', Messages: 'hidden', Model: 'model' }, 'bob')).status, 403);
  assert.deepEqual(calls, []);
  const permitted = await api.action('RunAgent', { SessionId: 'bob-session', Messages: 'hello', Model: 'bob-model' }, 'bob');
  assert.equal(permitted.status, 200);
  assert.equal((await api.post('/v1/responses', { session_id: 'alice-session', input: 'hello' }, 'alice')).status, 200);
  assert.equal((await api.post('/v1/responses', { input: 'default' }, 'bob')).status, 200);
  assert.deepEqual(calls, ['bob-model', 'model', 'bob-model']);
  assert.equal((await api.action('GetSession', { SessionId: 'bob-session' }, 'alice')).status, 404);
});

test('managed KSXC accepts bounded inline images on Responses and RunAgent with the caller model checks intact', async t => {
  const turns = [];
  const api = await setup(t, { ksxcRuntime: { listModels: async () => [{ id: 'kscc' }] },
    onRun: ({ input, images, model }) => turns.push({ input, images, model }) });
  const content = url => [{ role: 'user', content: [{ type: 'input_text', text: 'Read this' }, { type: 'input_image', image_url: url }] }];
  const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const image = content('data:image/png;base64,' + data);
  const run = (ResponsesInput, Model = 'kscc') => api.action('RunAgent', { SessionId: 'vision', ResponsesInput, Model });
  assert.equal((await run(image)).status, 200);
  assert.equal((await api.post('/v1/responses', { input: image, model: 'kscc', session_id: 'second' })).status, 200);
  const expected = { input: 'Read this', images: [{ type: 'image', mediaType: 'image/png', data }], model: 'kscc' };
  assert.deepEqual(turns, [expected, expected]);
  assert.equal((await run(image, 'foreign')).status, 403);
  assert.equal((await run(content('https://example.invalid/never-fetch.png'))).status, 400);
  assert.equal((await run(content('data:image/png;base64,!!!'))).status, 400);
  assert.equal((await run([{ role: 'user', content: Array(9).fill(image[0].content[1]) }])).status, 413);
  const chat = url => api.post('/v1/chat/completions', { model: 'kscc', messages: [{ role: 'user', content: [
    { type: 'text', text: 'Read this' }, { type: 'image_url', image_url: { url } },
  ] }] });
  assert.equal((await chat('https://example.invalid/image.png')).status, 400);
  assert.equal((await chat(image[0].content[1].image_url)).status, 200);
  assert.deepEqual(turns.at(-1), expected);
  assert.equal((await run('x'.repeat(257 * 1024))).status, 413);
  assert.equal(turns.length, 3);
});
