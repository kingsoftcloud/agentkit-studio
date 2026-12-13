// Real Node builtin factory, preset hook, private ledger, HTTP/SSE peer and
// product route/UI state. SessionController/events/approval are declared narrow
// doubles here; the mounted Host verifier covers their production composition.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { createRuntimeBridge } from '../src/host/runtime-bridge.mjs';
import { apply as applyPreset } from '../src/providers/dsh-runtime-plugin.mjs';
import { createDshNodeBuiltins } from '../src/providers/dsh-node-builtins.mjs';
import { createStudioDshBuiltins, onlyStudioDshTools } from '../src/providers/studio-dsh-builtins.mjs';
import { DSH_NODE_A2A_NAMES } from '../src/providers/dsh-node-builtin-catalog.mjs';
import { createStudioDshA2aControls } from '../src/host/services/dsh-a2a-control.mjs';
import { createSessionRoutes } from './fixtures/retired-session-routes.mjs';
import { createNativeA2aTaskState } from '../src/client/state/native-a2a.mjs';
import { createDshA2aHistoryState } from '../src/client/state/dsh-a2a-history.mjs';
import { createCodexResourceContext } from '../src/providers/codex-resource-context.mjs';
import { createNativeEngineRuntime } from '../src/providers/native-engine-runtime.mjs';
const delay = () => new Promise(resolve => setImmediate(resolve));
async function setup(t, { runtime = 'dsh-native', busy = false, lost = false, recoverSend = false } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'studio-dsh-a2a-'))), workspaceRoot = join(root, 'workspace'); mkdirSync(workspaceRoot);
  const counts = { discovery: 0, send: 0, get: 0, continue: 0, cancel: 0, approval: 0 }, errors = [], approvals = [], tasks = new Map(), bodies = [];
  let finishStream, approve = async () => 'allowed-once', lookup, preset = 'original-preset', held;
  const server = createServer((req, res) => void (async () => {
    let raw = ''; for await (const chunk of req) raw += chunk; bodies.push(raw); const body = JSON.parse(raw);
    res.setHeader('content-type', 'application/json');
    if (req.url === '/agentengine/api/v1/ListAToASpaceAgents') {
      counts.discovery++; res.end(JSON.stringify({ Code: 0, Data: { Agents: [{ A2AAgentId: 'remote', VersionId: 'version', AgentCard: {
        capabilities: { streaming: true }, supportedInterfaces: [{ url: origin + '/rpc', protocolBinding: 'JSONRPC', protocolVersion: '1.0' }],
      } }] } })); return;
    }
    const wrap = result => ({ jsonrpc: '2.0', id: body.id, result });
    if (body.method === 'SendStreamingMessage') {
      counts.send++; const task = { id: `remote-${counts.send}`, contextId: 'context',
        status: { state: busy || recoverSend ? 'TASK_STATE_WORKING' : 'TASK_STATE_INPUT_REQUIRED' } };
      tasks.set(task.id, task); res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('id: 1\ndata: ' + JSON.stringify(wrap({ task })) + '\n\n');
      if (busy) finishStream = () => { res.end('id: 2\ndata: ' + JSON.stringify(wrap({ statusUpdate: { taskId: task.id,
        contextId: task.contextId, status: { state: 'TASK_STATE_WORKING' } } })) + '\n\n'); };
      else res.end(); return;
    }
    const task = tasks.get(body.params.id ?? body.params.message?.taskId); assert.ok(task);
    if (body.method === 'SubscribeToTask') {
      assert.equal(req.headers.accept, 'text/event-stream');
      res.setHeader('content-type', 'text/event-stream');
      res.end('id: 1\ndata: ' + JSON.stringify(wrap({ task })) + '\n\n'); return;
    }
    if (body.method === 'GetTask') {
      counts.get++;
      if (recoverSend && task.status.state !== 'TASK_STATE_COMPLETED') { res.writeHead(503); res.end('{}'); return; }
      res.end(JSON.stringify(wrap(task))); return;
    }
    if (body.method === 'CancelTask') { counts.cancel++; task.status = { state: 'TASK_STATE_CANCELED' }; }
    else { assert.equal(body.method, 'SendMessage'); counts.continue++;
      assert.equal(body.params.message.contextId, task.contextId); task.status = { state: 'TASK_STATE_COMPLETED' }; }
    if (lost) { res.destroy(); return; }
    res.end(JSON.stringify(wrap(body.method === 'SendMessage' ? { task } : task)));
  })().catch(error => { errors.push(error.message); res.statusCode = 500; res.end('{}'); }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); const origin = `http://127.0.0.1:${server.address().port}`;
  const binding = { local_name: 'remote', binding_id: 'binding', space_id: 'space', target_agent_id: 'remote', expected_version_id: 'version' };
  const bridge = createRuntimeBridge(), effects = [], listeners = new Map(), registered = new Map(), ports = [];
  const agent = { id: 'session', session: { id: 'session' } };
  const services = { studioRuntimeBridge: bridge, sessions: { flush: async () => true },
    agents: { turnBoundaryOf: () => ({ lastTurn: 1, openTurnStartSeq: 0 }) },
    agentPresets: { presetForSession: () => preset },
    sessionController: { resolveAgent: id => lookup ? lookup(id) : Promise.resolve({ agent }) },
    sandboxPolicy: { resolve: () => ({ mode: 'workspace-write' }) },
    approval: { request: async input => { counts.approval++; approvals.push(input); return approve(input); } } };
  const ctx = { get: name => services[name], on: (name, handler) => { listeners.set(name, handler); },
    effect: install => { const result = install(); if (result) effects.push(result); },
    tools: {
      register: tool => { registered.set(tool.name, tool); return () => {}; },
      async execute({ calls: [call], agent: owner, signal }) {
        const args = JSON.parse(call.arguments);
        const value = await registered.get(call.name).execute(args, { agent: owner, name: call.name, arguments: args, callId: call.id, signal });
        return { results: [{ callId: call.id, result: { isError: false, value, content: [] } }], additionalContexts: [], concluded: false };
      },
    } };
  bridge.setBuiltinToolsFactory(({ config, isClosed, signal }) => {
    const options = { ctx, workspaceRoot, stateDir: join(root, 'state'), agentId: config.agentId,
      agentRevision: config.agentRevision, buildId: config.buildId, toolBindings: [], a2aBindings: config.a2aBindings,
      isClosed, signal, env: { KSADK_A2A_SERVICE_URL: origin, KSADK_A2A_ALLOW_PRIVATE: 'true' } };
    const names = new Set(DSH_NODE_A2A_NAMES);
    assert.equal(onlyStudioDshTools(names), true);
    const port = runtime === 'native-engine' ? createStudioDshBuiltins(options, names, 'local_process') : createDshNodeBuiltins(options);
    ports.push(port);
    return port;
  });
  const config = { agentId: 'agent', agentRevision: 3, buildId: 'build', runtime, local: true, a2aBindings: [binding], toolBindings: [] };
  applyPreset(ctx, config);
  const events = (_ctx, actual) => { assert.equal(actual, agent); return { serial: (name, payload) => listeners.get(name)?.(payload) }; };
  const service = createStudioDshA2aControls({ ctx, agentEvents: events, signal: bridge.signal });
  const routes = createSessionRoutes({ getDshA2aControls: async () => service });
  const remote = { dshA2aTaskHistory: async (input, signal) => (await routes('sessions/dsh-a2a-history', input, signal)).value,
    controlDshA2aTask: async (input, signal) => (await routes('sessions/dsh-a2a-control', input, signal)).value };
  const request = { agentId: 'agent', sessionId: 'session', agentRevision: 3, buildId: 'build', callId: 'original-call', operationKey: 'dsh-a2a:original-call' };
  const invoke = (kind, commandId, extra = {}, signal) => remote.controlDshA2aTask({ ...request, kind, commandId, ...extra }, signal);
  const launch = (callId = 'original-call') => {
    const args = { agent: 'remote', message: 'original' };
    return registered.get('call_a2a_agent').execute(args, { agent, name: 'call_a2a_agent', arguments: args, callId, signal: new AbortController().signal });
  };
  const receipts = () => { const rows = [];
    const walk = directory => { for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name); if (entry.isDirectory()) walk(path);
      else if (entry.name === 'record.json') rows.push(readFileSync(path, 'utf8'));
    } }; walk(join(root, 'state')); return rows.sort(); };
  t.after(async () => { bridge.close(); await service.close(); for (const dispose of effects) await dispose(); await Promise.all(ports.map(port => port.close()));
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); rmSync(root, { recursive: true, force: true }); assert.deepEqual(errors, []); });
  return { request, invoke, remote, launch, counts, receipts, approvals, bodies, service, services, listeners, agent, bridge,
    workspaceRoot, root, binding,
    completeRemote() {
      const task = tasks.get('remote-1');
      task.status = { state: 'TASK_STATE_COMPLETED' };
      task.artifacts = [{ artifactId: 'result', parts: [{ text: 'verified original remote result' }] }];
    },
    approve: value => { approve = value; }, preset: value => { preset = value; }, lookup: value => { lookup = value; },
    finish: () => finishStream?.(), ready: async () => { const end = Date.now() + 5000; while (!finishStream) { assert.ok(Date.now() < end); await delay(); } },
    reopen: async () => { for (const port of ports) await port.close(); applyPreset(ctx, config); } };
}
for (const runtime of ['dsh-native', 'codex']) test(`${runtime} product routes observe the original task without approval or replacing sealed receipts`, async t => {
  const f = await setup(t, { runtime }); await f.launch(); const receipts = f.receipts();
  const page = await f.remote.dshA2aTaskHistory({ agentId: 'agent', sessionId: 'session' });
  const state = createNativeA2aTaskState({ task: { ...page.items[0], ownerKind: 'dsh' }, hostRemote: f.remote });
  t.after(() => state.dispose()); await state.watch();
  assert.equal(state.getSnapshot().error, ''); assert.equal(state.getSnapshot().task.state, 'input_required');
  assert.equal(state.getSnapshot().task.subscription.contract, 'agentkit.studio-a2a-task-subscription/v1');
  assert.equal(f.counts.approval, 0); assert.equal(f.counts.send, 1); assert.equal(f.counts.get, 1);
  assert.equal(f.bodies.map(JSON.parse).filter(body => body.method === 'SubscribeToTask').length, 1);
  assert.deepEqual(f.receipts(), receipts); assert.equal('scope' in state.getSnapshot().task.operation_locator, false);
});
for (const runtime of ['dsh-native', 'codex']) for (const kind of ['continue', 'cancel']) test(`${runtime} product controls ${kind} the original call with exact consent and cold duplicate confirmation`, async t => {
  const f = await setup(t, { runtime }); await f.launch(); const receipts = f.receipts(), network = structuredClone(f.counts);
  const page = await f.remote.dshA2aTaskHistory({ agentId: 'agent', sessionId: 'session' }); assert.deepEqual(page.items, [f.request]);
  assert.deepEqual(f.counts, network, 'local inventory never discovers or queries the peer');
  const state = createNativeA2aTaskState({ task: { ...page.items[0], ownerKind: 'dsh' }, hostRemote: f.remote }); t.after(() => state.dispose());
  await state.refresh(); assert.equal(state.getSnapshot().task.state, 'input_required');
  const before = state.getSnapshot().task;
  const extra = kind === 'continue' ? { pauseDigest: before.pauseDigest, json: '{"answer":9007199254740993}' } : {};
  const result = await f.invoke(kind, 'original-command', extra); assert.equal(result.outcome, kind === 'cancel' ? 'remote_cancelled' : 'submitted');
  assert.equal(f.counts.approval, 1); assert.equal(f.approvals[0].agent, f.agent);
  if (kind === 'continue') { assert.match(f.approvals[0].reason, /9007199254740993/); assert.ok(f.bodies.some(body => body.includes('9007199254740993'))); }
  const counts = structuredClone(f.counts); await f.reopen();
  assert.deepEqual(await f.invoke(kind, 'original-command', extra), result); assert.deepEqual(f.counts, counts);
  assert.deepEqual(f.receipts(), receipts, 'remote control cannot rewrite sealed DSH tool receipts');
  assert.equal('scope' in result.operation_locator, false); assert.equal('runId' in result.operation_locator, false);
  assert.equal(f.counts.send, 1);
});
test('DSH product can cancel while the actual original registry call still owns its locks', async t => {
  const f = await setup(t, { busy: true }), running = f.launch(); await f.ready();
  assert.equal((await f.remote.dshA2aTaskHistory({ agentId: 'agent', sessionId: 'session' })).items.length, 1);
  const result = await f.invoke('cancel', 'busy-cancel'); assert.equal(result.outcome, 'remote_cancelled');
  f.finish(); await running; assert.equal(f.counts.send, 1); assert.equal(f.counts.cancel, 1);
});
test('lost DSH control response never resends; an explicit GetTask can observe its result', async t => {
  const f = await setup(t, { lost: true }); await f.launch(); const before = await f.invoke('get', 'inspect');
  const input = { pauseDigest: before.pauseDigest, parts: [{ text: 'answer' }] };
  assert.equal((await f.invoke('continue', 'lost', input)).outcome, 'unknown'); await f.reopen();
  assert.equal((await f.invoke('continue', 'lost', input)).outcome, 'unknown'); assert.equal(f.counts.continue, 1);
  assert.equal((await f.invoke('get', 'observe')).state, 'completed'); assert.equal(f.counts.send, 1);
});
test('DSH controls reject invented Native identity, foreign calls, revision/build drift and unapproved effects', async t => {
  const f = await setup(t); await f.launch(); const before = structuredClone(f.counts);
  for (const extra of [{ runId: 'invented' }, { authority: {} }, { url: 'https://other.invalid' }])
    await assert.rejects(f.invoke('get', 'bad', extra), { code: 'STUDIO_DSH_A2A_REQUEST_INVALID' });
  for (const extra of [{ agentRevision: 4 }, { buildId: 'different' }])
    await assert.rejects(f.invoke('get', 'bad', extra), { code: 'STUDIO_DSH_A2A_BINDING_CHANGED' });
  await assert.rejects(f.invoke('get', 'foreign', { callId: 'other', operationKey: 'dsh-a2a:other' }), { code: 'DSH_A2A_CALL_NOT_OWNED' });
  assert.deepEqual(f.counts, before);
  f.approve(async () => 'denied'); await assert.rejects(f.invoke('cancel', 'denied'), { code: 'A2A_CONTROL_PERMISSION_DENIED' });
  assert.equal(f.counts.cancel, 0); assert.equal(f.counts.approval, 1);
  f.approve(async () => { f.preset('changed'); return 'allowed-once'; });
  await assert.rejects(f.invoke('cancel', 'drift'), { code: 'STUDIO_DSH_A2A_IDENTITY_CONFLICT' }); assert.equal(f.counts.cancel, 0);
});
test('DSH caller cancellation releases an uncooperative lookup and late settlement cannot query', async t => {
  const f = await setup(t); await f.launch(); const entered = Promise.withResolvers(), deferred = Promise.withResolvers();
  f.lookup(() => { entered.resolve(); return deferred.promise; }); const signal = new AbortController();
  const pending = f.invoke('get', 'stop', {}, signal.signal); await entered.promise; signal.abort(); await assert.rejects(pending, { name: 'AbortError' });
  deferred.resolve({ agent: f.agent }); await delay(); assert.equal(f.counts.get, 0);
});
test('DSH inventory pagination retains all original calls and rejects append after inventory drift', async t => {
  const f = await setup(t); for (let n = 0; n < 65; n++) await f.launch(`call-${String(n).padStart(3, '0')}`);
  const state = createDshA2aHistoryState({ hostRemote: f.remote, agentId: 'agent', sessionId: 'session' }); t.after(() => state.dispose());
  const counts = structuredClone(f.counts); await state.refresh(); assert.equal(state.getSnapshot().page.items.length, 64);
  await state.next(); assert.equal(state.getSnapshot().page.items.length, 65); assert.equal(state.getSnapshot().page.complete, true);
  assert.deepEqual(f.counts, counts); await state.refresh(); await f.launch('new-call'); await state.next();
  assert.match(state.getSnapshot().error, /读取失败/); assert.equal(state.getSnapshot().page.items.length, 64);
});

test('DSH task state rejects a foreign revision, Build or invented Native owner before accepting a response', async t => {
  const f = await setup(t); await f.launch();
  for (const alter of [locator => ({ ...locator, agentRevision: 4 }), locator => ({ ...locator, buildId: 'foreign' }),
    locator => ({ ...locator, runId: 'invented' }), locator => ({ ...locator, sessionId: 'foreign' })]) {
    const state = createNativeA2aTaskState({ task: { ...f.request, ownerKind: 'dsh' }, hostRemote: {
      controlDshA2aTask: async input => { const value = await f.remote.controlDshA2aTask(input);
        return { ...value, operation_locator: alter(value.operation_locator) }; },
    } });
    await state.refresh(); assert.equal(state.getSnapshot().task, null); assert.match(state.getSnapshot().error, /核对失败/); state.dispose();
  }
  assert.equal(f.counts.send, 1); assert.equal(f.counts.continue, 0); assert.equal(f.counts.cancel, 0);
});
test('leaving DSH inventory aborts the actual request and ignores late results', async () => {
  let release, signal;
  const state = createDshA2aHistoryState({ agentId: 'agent', sessionId: 'session', hostRemote: {
    dshA2aTaskHistory: (_request, current) => { signal = current; return new Promise(resolve => { release = resolve; }); },
  } });
  const pending = state.refresh(); state.dispose(); assert.equal(signal.aborted, true);
  release({ contract: 'agentkit.studio-dsh-a2a-inventory/v1', agentId: 'agent', sessionId: 'session', applicable: false,
    offset: 0, total: 0, complete: true, items: [] });
  await pending; assert.equal(state.getSnapshot().page, null);
});

test('Native service callbacks dispatch through the bound A2A registry and expose the original remote task', async t => {
  const f = await setup(t, { runtime: 'native-engine' });
  await f.listeners.get('agent/request')({ agent: f.agent }, async () => ({}));
  const adapter = f.bridge.getRoute('session').toolAdapter;
  const definitions = adapter.listNativeA2aTools();
  assert.deepEqual(definitions.map(tool => tool.name), ['list_a2a_agents', 'get_a2a_agent_card', 'call_a2a_agent']);
  const signal = new AbortController().signal;
  assert.equal((await adapter.callNativeA2aTool('run_command', {}, { agent: f.agent, callId: 'unknown', signal })).status, 'error');
  const args = { agent: 'remote', message: 'original' };
  const options = { agent: f.agent, callId: 'engine-owned-call', signal };
  const outcome = await adapter.callNativeA2aTool('call_a2a_agent', args, options);
  assert.equal(outcome.status, 'uncertain');
  assert.deepEqual(await adapter.callNativeA2aTool('call_a2a_agent', args, options), outcome);
  assert.equal(f.counts.send, 1);
  const page = await f.remote.dshA2aTaskHistory({ agentId: 'agent', sessionId: 'session' });
  assert.equal(page.items[0].callId, options.callId);
  const result = await f.remote.controlDshA2aTask({ ...f.request, callId: options.callId,
    operationKey: 'dsh-a2a:' + options.callId, kind: 'get', commandId: 'original-observation' }, signal);
  assert.ok(JSON.stringify(result).includes('remote-1'));
});

test('Desktop Studio resumes the original service Run and original A2A task after a service restart', { timeout: 25000 }, async t => {
  const f = await setup(t, { runtime: 'native-engine', recoverSend: true });
  await f.listeners.get('agent/request')({ agent: f.agent }, async () => ({}));
  const toolAdapter = f.bridge.getRoute('session').toolAdapter;
  const frozen = { metadata: { id: 'agent', revision: 3 }, spec: { bindings: { a2a: [f.binding] } } };
  const createResources = createCodexResourceContext({ agentStore: {}, builds: { build: { resolve: async () => frozen } }, resources: {} });
  const resources = await createResources({ agentId: 'agent', buildId: 'build', runtime: 'native-engine',
    nativeService: true, sessionId: 'session', agent: f.agent, toolAdapter });
  assert(resources.dynamicTools.some(tool => tool.name === 'call_a2a_agent' && tool.receiptObservation === true));
  const engineServer = process.env.AGENTKIT_STUDIO_TEST_ENGINE_SERVER;
  const { createEngineService } = await import(new URL('engine-service.mjs', engineServer ? pathToFileURL(engineServer)
    : import.meta.resolve('@kingsoftcloud/agentkit-harness-node/native/engine-server')));
  const token = 'fixture-studio-local-receipt-token', modelRequests = [];
  const startup = { workspace: f.workspaceRoot, stateDir: join(f.root, 'engine-state'),
    scope: { tenantId: 'fixture', workspaceId: 'workspace', userId: 'user', agentId: 'agent' },
    model: { name: 'fixture', baseUrl: 'https://example.test/v1', apiKeyEnv: 'FIXTURE_KEY' } };
  let service, port = 0;
  async function start() {
    service = createEngineService({ startup, token, env: { FIXTURE_KEY: 'fixture-model-key' },
      fetchImpl: async (_url, request) => {
        modelRequests.push(JSON.parse(request.body));
        const tool = modelRequests.length === 1;
        const delta = tool ? { tool_calls: [{ index: 0, id: 'engine-model-call', type: 'function', function: {
          name: 'call_a2a_agent', arguments: JSON.stringify({ agent: 'remote', message: 'original' }) } }] }
          : { content: 'Finished original task.' };
        const frame = { id: 'fixture', choices: [{ index: 0, delta, finish_reason: tool ? 'tool_calls' : 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 2 } };
        return new Response('data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n', {
          headers: { 'content-type': 'text/event-stream' },
        });
      } });
    await new Promise((resolve, reject) => {
      service.server.once('error', reject);
      service.server.listen(port, '127.0.0.1', resolve);
    });
    port = service.server.address().port;
  }
  t.after(() => service?.close());
  await start();
  const endpoint = 'http://127.0.0.1:' + port;
  const runtime = createNativeEngineRuntime({ stateRoot: join(f.root, 'host-state'), env: {
    AGENTKIT_ENGINE_SERVICE_URL: endpoint, AGENTKIT_ENGINE_SERVICE_TOKEN: token, AGENTKIT_ENGINE_SERVICE_WORKSPACE: f.workspaceRoot,
  } });
  const chunks = [], stream = (async () => {
    for await (const chunk of runtime.stream({ ...resources, input: 'Find original evidence.', turnId: 'original-turn',
      sessionId: 'session', cwd: f.workspaceRoot, sandbox: 'workspace-write', requestPolicyApproval: async () => 'allowed-once',
    })) chunks.push(chunk);
  })();
  void stream.catch(() => {});
  const deadline = Date.now() + 8000;
  let runId, status;
  while (Date.now() < deadline) {
    runId ??= chunks.find(chunk => chunk.type === 'engine-event')?.runId;
    if (runId) {
      const session = createHash('sha256').update('session').digest('hex');
      const response = await fetch(endpoint + '/v1/sessions/' + session + '/rpc', {
        method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 'check', method: 'run/status', params: { runId } }),
      });
      status = (await response.json()).result;
      if (status?.phase === 'awaiting_reconciliation') break;
    }
    await sleep(25);
  }
  assert.equal(status?.phase, 'awaiting_reconciliation');
  assert.equal(f.counts.send, 1);
  assert.equal(modelRequests.length, 1);
  await service.close();
  service = null;
  f.completeRemote();
  await start();
  await stream;
  assert(chunks.some(chunk => chunk.type === 'text' && chunk.text === 'Finished original task.'));
  assert(chunks.filter(chunk => chunk.type === 'engine-event').every(chunk => chunk.runId === runId));
  assert.equal(modelRequests.length, 2);
  assert(JSON.stringify(modelRequests[1].messages).includes('verified original remote result'));
  assert.equal(f.counts.send, 1);
  assert(f.counts.get >= 2);
});
