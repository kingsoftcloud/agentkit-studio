import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dshPresetId } from '../src/agent-preset-admission.mjs';
import { MANAGED_CLOUD_MODEL, MANAGED_KSXC_MODEL, TURN_EXECUTION_EVENT } from '../src/cloud-chat-contract.mjs';
import { CLOUD_PROVIDER, createDeploymentModelAdapter } from '../src/deployment-agents.mjs';
import { createDshRuntimeAdapter, routeDshRuntime } from '../src/providers/dsh-runtime.mjs';
import { createRuntimeBridge } from '../src/host/runtime-bridge.mjs';
import { createCloudChatReadiness } from '../src/host/services/cloud-chat.mjs';
import { createDshTurnObservation } from '../src/host/services/dsh-turn-observation.mjs';
import { createAgentModelSelection } from '../src/host/services/model-selection.mjs';
import { createStudioObservability } from '../src/studio-observability.mjs';

test('explicit cloud turns reject a missing or mismatched Host route without invoking the configured local model', async t => {
  const bridge = createRuntimeBridge();
  t.after(() => bridge.close());
  const cloudId = 'ar-managed-a';
  const request = { sessionId: 'same-session', provider: 'desktop-model', model: 'configured-default' };
  const options = { cloudAgentIdForSession: id => id === request.sessionId ? cloudId : null };
  const next = () => assert.fail('must never consult the local adapter for a marked cloud turn');
  const stream = value => routeDshRuntime(value, next, bridge, value => value === request, options);

  assert.throws(() => stream(request), { code: 'CLOUD_CHAT_ROUTE_UNAVAILABLE' });
  const unbind = bridge.bindRoute(request.sessionId, { local: true, agentId: 'ar-local-other' });
  assert.throws(() => stream(request), { code: 'CLOUD_CHAT_ROUTE_UNAVAILABLE' });
  unbind();
  bridge.bindRoute(request.sessionId, { local: false, agentId: 'ar-managed-other' });
  assert.throws(() => stream(request), { code: 'CLOUD_CHAT_ROUTE_UNAVAILABLE' });
  assert.equal(await routeDshRuntime({ ...request }, () => 'title', bridge, value => value === request, options), 'title');
  assert.equal(await routeDshRuntime({ sessionId: 'regular' }, () => 'normal', bridge, () => true, options), 'normal');
});

test('restored cloud sessions verify the authenticated chat capability and current preset before execution', async () => {
  const agentId = 'ar-managed-a', presetId = dshPresetId(agentId, 1);
  const session = { id: 'session-a', header: { agentPreset: 'standard' } };
  const agent = { session, ctx: {} };
  const signal = new AbortController().signal;
  const requests = [], failures = [];
  const route = { id: 'studio-runtime', name: '@kingsoftcloud/agentkit-studio/dsh-runtime-plugin', config: { local: false, agentId } };
  let composed = presetId, plugins = [route], denial, info = {
    Agent: { AgentId: agentId }, AuthorizationScopeKey: 'scope-test', Stream: true, ApiFormats: ['responses'], Modules: ['Chat'],
  };
  const readiness = createCloudChatReadiness({
    registry: () => ({ presetForSession: () => presetId, resolve: async id => ({ id }), composedPreset: () => composed, pluginsFor: async () => plugins }),
    sessions: () => new Map([[session.id, session]]), agents: () => new Map([[session.id, agent]]), compatible() {},
    deploymentAgents: async () => ({ get: async () => null }),
    serverClient: async () => ({ async action(action, args, options) {
      requests.push([action, args, options.signal]);
      if (denial) throw denial;
      return { data: info, requestId: 'request-bootstrap' };
    } }),
    onFailure: (...entry) => failures.push(entry),
  });
  assert.deepEqual(await readiness.forSession(session.id, signal), { agentId, presetId });
  assert.deepEqual(requests, [['GetAgentUiBootstrap', { AgentId: agentId }, signal]]);
  denial = Object.assign(Error('private upstream detail'), { status: 403, requestId: 'request-denied' });
  await assert.rejects(readiness.beforeStep({ agent, signal }, () => assert.fail('cannot enter the model step')), {
    code: 'CLOUD_CHAT_ACCESS_DENIED', requestId: 'request-denied', failureStage: 'authorization',
  });
  assert.equal(failures[0][0], session.id);
  composed = 'standard';
  await assert.rejects(readiness.forSession(session.id, signal), { code: 'CLOUD_CHAT_ROUTE_UNAVAILABLE' });
  assert.equal(requests.length, 2);
  composed = presetId;
  plugins = [];
  await assert.rejects(readiness.forSession(session.id, signal), { code: 'CLOUD_CHAT_ROUTE_UNAVAILABLE' });
  assert.equal(requests.length, 2);
  plugins = [route];
  denial = null;
  route.config.runtime = 'ksxc';
  const image = { role: 'user', source: { kind: 'user', rpcId: 'latest' }, content: [{ type: 'image' }] };
  const turn = messages => readiness.beforeStep({ agent, signal: new AbortController().signal, messages }, () => 'ran');
  info.Models = [{ id: 'kscc' }];
  await assert.rejects(turn([image]), { code: 'CLOUD_IMAGE_INPUT_UNAVAILABLE' });
  assert.equal(failures.at(-1)[2], 'latest');
  assert.equal(await turn([image, { role: 'user', content: 'continue' }]), 'ran');
  info.Models[0].inputModalities = ['text', 'image'];
  assert.equal(await turn([image]), 'ran');
  info = { ...info, SharePermissions: { Interactive: false } };
  await assert.rejects(readiness.forSession(session.id, signal), { code: 'CLOUD_CHAT_UNAVAILABLE', requestId: 'request-bootstrap' });
  info = { ...info, Agent: { AgentId: 'ar-other' } };
  await assert.rejects(readiness.forSession(session.id, signal), { code: 'CLOUD_CHAT_IDENTITY_UNVERIFIED' });
});

test('a Web version uses signed chat only for its own current preset and scope (#24406)', async () => {
  const agentId = 'ar-external', versionId = 'platform-web-v2';
  const presetId = dshPresetId(agentId, 1, versionId);
  const config = { local: false, agentId, source: 'agentengine-managed-runtime', cloudVersionId: versionId, runtime: 'dsh-native' };
  const route = { id: 'studio-runtime', name: '@kingsoftcloud/agentkit-studio/dsh-runtime-plugin', config };
  let linked = { metadata: { id: agentId, revision: 1 }, source: config.source, managedRuntime: true,
    spec: { runtime: { type: config.runtime } }, deployment: { versionId, available: true } };
  const calls = [];
  const readiness = createCloudChatReadiness({
    registry: () => ({ resolve: async id => ({ id }), pluginsFor: async () => [route] }), compatible() {},
    deploymentAgents: async () => ({ get: async () => linked, connect: () => assert.fail('no frozen connection') }),
    serverClient: async () => ({ action: async (name, payload) => {
      calls.push([name, payload.AgentId]);
      return { data: { Agent: { AgentId: agentId }, AuthorizationScopeKey: 'scope', Stream: true, ApiFormats: ['responses'], Modules: ['Chat'] } };
    } }),
  });
  const check = () => readiness.check({ agentId, presetId });
  assert.deepEqual(await check(), { agentId, presetId });
  linked.deployment.versionId = 'platform-web-v3';
  await assert.rejects(check(), { code: 'CLOUD_CHAT_ROUTE_UNAVAILABLE' });
  linked = null;
  await assert.rejects(check(), { code: 'CLOUD_CHAT_ROUTE_UNAVAILABLE' });
  assert.deepEqual(calls, [['GetAgentUiBootstrap', agentId]]);
});

test('opening a cold Studio cloud session restores its saved preset before checking readiness', async () => {
  const agentId = 'ar-20261204192044-12345678', versionId = 'upd_current';
  const presetId = dshPresetId(agentId, 3, versionId);
  const sessionId = 'cold-cloud-session';
  const routes = new Map();
  const current = {
    metadata: { id: agentId, revision: 3 }, deployment: { versionId, available: true },
    spec: { runtime: { type: 'dsh-native' } },
  };
  let restored = 0, released = 0;
  const readiness = createCloudChatReadiness({
    registry: () => ({
      resolve: async id => {
        if (!routes.has(id)) throw Object.assign(Error('missing preset'), { code: 'agent-preset/not-found' });
        return { id };
      },
      pluginsFor: async id => routes.get(id),
    }),
    sessions: () => new Map(), agents: () => new Map(), compatible() {},
    sessionQuery: () => ({ async observeSession(id) {
      assert.equal(id, sessionId);
      return {
        header: { id, agentPreset: 'standard' }, projections: { values: { agentPreset: presetId } },
        [Symbol.dispose]() { released++; },
      };
    } }),
    async restorePreset(id) {
      assert.equal(id, presetId);
      restored++;
      routes.set(id, [{ id: 'studio-runtime', name: '@kingsoftcloud/agentkit-studio/dsh-runtime-plugin', config: { agentId, local: false } }]);
    },
    deploymentAgents: async () => ({ get: async () => current, connect: async () => ({ agent: current }) }),
    serverClient: async () => assert.fail('Studio deployments must verify their own runtime'),
  });
  assert.deepEqual(await readiness.forSession(sessionId), { agentId, presetId });
  assert.deepEqual(await readiness.forSession(sessionId), { agentId, presetId });
  assert.equal(restored, 1);
  current.deployment.versionId = 'upd_new';
  await assert.rejects(readiness.forSession(sessionId), { code: 'CLOUD_CHAT_ROUTE_UNAVAILABLE' });
  assert.equal(released, 3);
});

test('a fresh desktop advertises the Server-owned model used to open an API-managed cloud session', async () => {
  const choose = createAgentModelSelection({ CLOUD_PROVIDER });
  const selection = await choose({ metadata: { local: false }, source: 'agentengine-managed-runtime', managedRuntime: true,
    deployment: { Model: 'older-server-projection' } });
  assert.deepEqual(selection, { provider: CLOUD_PROVIDER, model: MANAGED_CLOUD_MODEL });
  const adapter = createDeploymentModelAdapter({ agents: async () => ({ list: async () => ({ items: [] }) }), runtime: {}, managedDefault: true });
  const ksxc = await choose({ metadata: { local: false }, managedRuntime: true, spec: { runtime: { type: 'ksxc' } } });
  assert.deepEqual(ksxc, { provider: CLOUD_PROVIDER, model: MANAGED_KSXC_MODEL });
  const rows = await adapter.listModels(selection.provider);
  assert.deepEqual(rows.map(model => model.id), [selection.model, ksxc.model]);
  assert.equal(rows[0].presentationProvider?.name, '云端部署');
  assert.deepEqual(rows.map(row => row.inputModalities), [['text'], ['text', 'image']]);
  assert.deepEqual((await adapter.resolveModel(ksxc.provider, ksxc.model)).inputModalities, ['text', 'image']);
});

test('cloud deployment image support follows KSXC receipts without loading bundles on each turn', async () => {
  let reads = 0;
  const items = ['ksxc', 'dsh-native'].map(type => ({
    spec: { runtime: { type } }, deployment: { model: type === 'ksxc' ? 'kscc' : 'other' },
  }));
  const adapter = createDeploymentModelAdapter({ runtime: {}, agents: async () => ({ list: async () => { reads++; return { items }; } }) });
  const inputs = async id => (await adapter.resolveModel(CLOUD_PROVIDER, id)).inputModalities;
  assert.deepEqual(await inputs('kscc'), ['text', 'image']);
  assert.deepEqual(await inputs('other'), ['text']);
  assert.equal(reads, 1);
  items.shift();
  await adapter.listModels(CLOUD_PROVIDER);
  assert.deepEqual(await inputs('kscc'), ['text']);
});

test('bound local turns without transport events capture only their own input and settled visible reply', async () => {
  const traces = [];
  const observer = createDshTurnObservation({ observability: { syncTrace: trace => traces.push(trace) } });
  const session = { id: 'thread', append() {} };
  let seq = 0;
  const emit = (type, data, surfaceOp) => observer.onSessionEvent(session, { type, data, seq: seq++, time: Date.now(), surfaceOp });
  const message = (role, text) => ({ role, content: [{ type: 'reasoning', text: 'hidden' }, { type: 'text', text }] });
  for (const [index, mode] of ['completed', 'error', 'unbound', 'cloud', 'tool', 'retried', 'rebound', 'supplement'].entries()) {
    const turn = index + 1;
    emit('turn/start', { turn });
    emit('user/message', { ...message('user', 'runtime context'), source: { kind: 'runtime-context' } });
    emit('user/message', { source: { kind: 'runtime-context' }, message: message('user', 'wrapped context') });
    emit('user/message', { turn: turn - 1, message: message('user', 'wrong turn') });
    emit('user/message', message('user', 'my question'));
    emit('user/message', message('user', 'replayed'), 'replace');
    const route = mode === 'unbound' ? undefined : { local: mode !== 'cloud', agentId: 'agent-a' };
    const handle = observer.forRequest(session.id, route);
    if (mode === 'cloud') handle.cloud({}); else handle.local();
    if (mode === 'rebound') observer.forRequest(session.id, { local: true, agentId: 'agent-b' });
    emit('assistant/message', { turn, message: message('assistant', 'intermediate') });
    emit('step/start', { turn });
    emit('assistant/message', { turn, message: message('assistant', 'my answer') });
    if (mode === 'tool') emit('tool/call', { turn, callId: 'id', name: 'tool' });
    if (mode === 'retried') emit('assistant/attempt', { turn });
    if (mode === 'supplement') {
      emit('user/message', { source: { kind: 'user' }, message: message('user', 'one more question') });
      const at = new Date().toISOString();
      const partial = { event_type: 'turn.text', at, payload: { operation: 'append', chars: 1 } };
      await handle.syncTrace({ events: [
        { event_type: 'turn.input', at, payload: { operation: 'input', text: 'transport input', chars: 15 } },
        ...Array.from({ length: 300 }, () => ({ ...partial })),
        { event_type: 'turn.text', at, payload: { operation: 'snapshot', text: 'transport answer', chars: 16 } },
        { event_type: 'model.usage', at, payload: { usage: { input_tokens: 1 } } },
      ] });
    }
    emit('turn/end', { turn, reason: { kind: mode === 'error' ? 'error' : 'completed' } });
  }
  await observer.flush();
  const textEvents = trace => trace.events.filter(event => ['turn.input', 'turn.text'].includes(event.event_type));
  const bodies = trace => textEvents(trace).filter(event => typeof event.payload.text === 'string').map(event => event.payload.text);
  assert.deepEqual(bodies(traces[0]), ['my question', 'my answer']);
  assert.deepEqual(textEvents(traces[0]).map(event => event.payload.operation), ['input', 'snapshot']);
  assert.deepEqual(traces.slice(1, 7).map(bodies), [['my question'], [], [], ['my question'], ['my question'], []]);
  assert.deepEqual(bodies(traces[7]), ['my question', 'one more question', 'transport answer']);
  assert.ok(traces[7].events.length <= 259);
  assert.ok(traces[7].events.some(event => event.event_type === 'model.usage'));
});

test('unconfirmed or mixed local routes discard captured transport bodies before writing a turn trace', async () => {
  const traces = [];
  const observer = createDshTurnObservation({ observability: { syncTrace: trace => traces.push(trace) } });
  const session = { id: 'thread', append() {} };
  for (const [index, mode] of ['same-agent', 'unbound', 'rebound', 'cloud', 'no-execution', 'mixed'].entries()) {
    const turn = index + 1;
    observer.onSessionEvent(session, { type: 'turn/start', seq: turn * 10, data: { turn } });
    const handle = observer.forRequest(session.id, mode === 'unbound' ? undefined : { local: mode !== 'cloud', agentId: 'agent-a' });
    if (mode === 'rebound') observer.forRequest(session.id, { local: true, agentId: 'agent-b' });
    if (mode === 'mixed') handle.cloud({});
    if (mode !== 'no-execution') handle.local();
    await handle.syncTrace({ events: [{ event_type: 'turn.input', payload: { operation: 'input', chars: 7, text: 'private' } }] });
    observer.onSessionEvent(session, { type: 'turn/end', seq: turn * 10 + 1, data: { turn, reason: { kind: 'completed' } } });
  }
  await observer.flush();
  for (const [index, trace] of traces.entries()) {
    const { payload } = trace.events.find(event => event.event_type === 'turn.input');
    assert.equal(payload.chars, 7);
    assert.equal(payload.text, index ? undefined : 'private');
    if (index === 2 || index === 5) assert.equal(trace.provenance.localConversationUnavailable, true);
  }
});

test('a stock DSH turn keeps its local trace without appending an unreadable Studio event', async () => {
  const traces = [], writes = [];
  const session = { id: 'native-session', append: type => writes.push(type) };
  const observer = createDshTurnObservation({
    canAppendReceipt: () => false, cloudAgentIdForSession: () => null,
    observability: { syncTrace: trace => traces.push(trace) },
  });
  observer.onSessionEvent(session, { type: 'turn/start', seq: 1, data: { turn: 1 } });
  observer.onSessionEvent(session, { type: 'turn/end', seq: 2, data: { turn: 1, reason: { kind: 'completed' } } });
  await observer.flush();
  assert.deepEqual(writes, []);
  assert.deepEqual(traces.map(trace => trace.sessionId), [session.id]);
});

test('plain text, successful tool turns, and failed authorization share one trace per DSH turn', async t => {
  const storeDir = await mkdtemp(join(tmpdir(), 'studio-turn-observation-'));
  const bridge = createRuntimeBridge();
  t.after(async () => { await bridge.close(); await rm(storeDir, { recursive: true, force: true }); });
  const cloudAgentIdForSession = id => id === 'cloud-session' ? 'ar-managed-a' : null;
  const observability = createStudioObservability({ storeDir });
  const turnObservation = createDshTurnObservation({ observability, cloudAgentIdForSession, warn: (...message) => assert.fail(message.join(' ')) });
  const receipts = [], requests = [];
  const session = { id: 'cloud-session', append(type, data, options) { receipts.push({ type, data, options }); } };
  const local = { ...session, id: 'local-session' };
  let seq = 0;
  const event = (session, type, data) => turnObservation.onSessionEvent(session, { type, data, seq: seq++, time: Date.now() });
  const consume = async stream => { const frames = []; for await (const frame of stream) frames.push(frame); return frames; };
  bridge.setAdapter(createDshRuntimeAdapter({ bridge, cloudClient: { async streamAction(action, payload, options) {
    requests.push({ action, payload, requestId: options.requestId });
    const response = { id: 'resp-probe', session_id: payload.SessionId, usage: { input_tokens: 7, output_tokens: 3, input_tokens_details: { cached_tokens: 2 } } };
    return new Response([
      { type: 'response.created', response },
      { type: 'response.output_text.delta', delta: 'cloud text' },
      { type: 'response.completed', response },
    ].map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join(''), { headers: { 'x-request-id': 'cloud-request' } });
  } } }));
  bridge.bindRoute(session.id, { agentId: 'ar-managed-a', source: 'agentengine-managed-runtime', local: false, runtime: 'dsh-native' });
  const input = { sessionId: session.id, model: 'configured-desktop-model', provider: 'desktop', messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } }] };
  const route = (input, next) => routeDshRuntime(input, next, bridge, () => true, { cloudAgentIdForSession, turnObservation });
  const reason = { kind: 'completed' };

  event(session, 'turn/start', { turn: 1 });
  const frames = await consume(route(input, () => assert.fail('cloud turn used desktop provider')));
  assert.ok(frames.some(frame => frame.type === 'text-delta' && frame.text === 'cloud text'));
  event(session, 'assistant/message', { usage: frames.find(frame => frame.type === 'usage').usage });
  event(session, 'turn/end', { turn: 1, reason });

  event(local, 'turn/start', { turn: 1 });
  for (const [index, status] of ['failed', 'completed'].entries()) {
    const name = index ? 'Read' : 'Find', callId = `call-${index}`;
    await consume(route({ sessionId: local.id }, async function* () { yield { type: 'finish', reason: { kind: 'tool-calls' } }; }));
    event(local, 'tool/call', { name, callId });
    event(local, 'tool/result', { message: { isError: status === 'failed', source: { callId } } });
  }
  event(local, 'turn/end', { turn: 1, reason });

  event(session, 'turn/start', { turn: 2 });
  turnObservation.failure(session.id, { status: 403, code: 'DENIED', requestId: 'auth-request' });
  event(session, 'turn/end', { turn: 2, reason: { kind: 'error', error: { code: 'DENIED' } } });
  await turnObservation.flush();

  assert.equal(receipts.length, 3);
  assert.ok(receipts.every(receipt => receipt.type === TURN_EXECUTION_EVENT && receipt.options.ignorable));
  assert.equal(receipts[0].data.runId, requests[0].payload.InvocationId);
  assert.equal(receipts[0].data.executionLocation, 'cloud');
  assert.equal(receipts[0].data.requestId, 'cloud-request');
  assert.equal(receipts[1].data.executionLocation, 'local');
  assert.deepEqual(receipts[2].data, { traceId: receipts[2].data.traceId, runId: receipts[2].data.traceId,
    sessionId: session.id, status: 'failed', executionLocation: 'none', requestId: 'auth-request', failureStage: 'authorization', errorCode: 'DENIED' });
  const totals = await observability.overview();
  assert.equal(totals.totalRuns, 3);
  assert.equal(totals.successRate, 2 / 3);
  assert.equal(totals.totalTokens, 10);
  const localTrace = await observability.get(receipts[1].data.traceId);
  assert.deepEqual(localTrace.events.filter(event => event.event_type === 'tool.completed').map(event => [event.payload.name, event.payload.status]), [['Find', 'failed'], ['Read', undefined]]);
  assert.equal((await observability.list({ agentId: 'ar-managed-a', sessionId: session.id })).items.length, 2);
});
