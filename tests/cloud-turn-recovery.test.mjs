import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import { createCloudChatReadiness } from '../src/host/services/cloud-chat.mjs';
import { createDshTurnObservation } from '../src/host/services/dsh-turn-observation.mjs';
import { createDshRuntimeAdapter, routeDshRuntime } from '../src/providers/dsh-runtime.mjs';
import { createRuntimeBridge } from '../src/host/runtime-bridge.mjs';
import { createRuntimeResponsesStream } from '../src/runtime-responses-stream.mjs';
import { createManagedApprovalRegistry } from '../src/managed-runtime-approval.mjs';
import { createAgentRoutes } from '../src/host/routes/agents.mjs';
import { dshPresetId } from '../src/agent-preset-admission.mjs';
import { createDeploymentConversation } from '../src/deployment-conversation.mjs';
import { CLOUD_PROVIDER } from '../src/deployment-agents.mjs';
import { sha256 } from '../src/portable-resources.mjs';
import { createStudioObservability } from '../src/studio-observability.mjs';
import { createAgentEngineClient } from '../src/server-client.mjs';

const agentId = 'ar-recovery', presetId = dshPresetId(agentId, 1), sessionId = 'session-a';
const runId = 'run_' + '2'.repeat(32);
const responseId = 'resp_' + ['1', '2', '3'].map(n => n.repeat(32)).join('_');
const input = { sessionId, model: 'configured', provider: 'desktop',
  messages: [{ role: 'user', source: { kind: 'user', rpcId: 'input-1' }, content: '请检查文档' }] };

// Wire the Studio turn boundary, stream adapter and control routes to the same
// Responses producer and interaction registry used by the managed Host.
async function fixture(t, { signed = false, startStream = true, dispatchStatus, rejection, transportFailure = false, acceptedRun = false, policy = { Modes: ['ask', 'risk'], DefaultMode: 'risk', RuntimeOverride: true } } = {}) {
  const bridge = createRuntimeBridge(), registry = createManagedApprovalRegistry();
  const session = { id: sessionId, header: { agentPreset: presetId }, append() {} };
  const agent = { session, ctx: {} }, controller = new AbortController();
  const route = { agentId, source: signed ? 'studio-deployment' : 'agentengine-managed-runtime', local: false, runtime: 'dsh-native' };
  const wireSessionId = signed ? 'studio-' + sha256(sessionId).slice(0, 40) : sessionId;
  const identity = signed ? { agentId, versionId: 'v1', manifestSha256: 'f'.repeat(64) } : { agentId };
  const traceRows = [], writes = [], actions = [];
  const observability = { syncTrace: async trace => { traceRows.unshift(trace); }, list: async () => ({ items: traceRows }) };
  const cloudAgentIdForSession = id => id === sessionId ? agentId : null;
  const turnObservation = createDshTurnObservation({ observability, cloudAgentIdForSession });
  const info = { Agent: { AgentId: agentId }, AuthorizationScopeKey: 'caller-a', Stream: true,
    ApiFormats: ['responses'], Modules: ['Chat'], Capabilities: { InteractionV1: true, Approval: true, ApprovalPolicy: policy } };
  let stream, invocationId;
  const server = {
    async action(name, args) {
      actions.push(name);
      if (name === 'GetAgentUiBootstrap') return { data: info };
      if (name === 'SubmitInteraction') {
        writes.push(args);
        if (server.submit) return server.submit(args);
        return { data: registry.resolve({ sessionId: args.SessionId, nativeSessionId: 'native-a', runId: args.RunId,
          interactionId: args.InteractionId, expectedRevision: args.ExpectedRevision, action: args.Action,
          response: args.Response, idempotencyKey: args.IdempotencyKey }) };
      }
      if (name === 'GetSession') return { data: { Session: { AgentId: agentId, SessionId: wireSessionId } } };
      if (name === 'ListSessionEvents') return { data: { SessionId: wireSessionId, DataSource: 'runtime',
        ...(acceptedRun && server.request ? { HistoryEpoch: 'epoch-1', SnapshotSeqId: 9 } : {}),
        Events: acceptedRun && server.request?.InvocationId ? [{ EventType: 'run_status', SessionId: wireSessionId,
          InvocationId: server.request.InvocationId, SeqId: 5, Metadata: { status: 'completed' } }] : (server.events || []),
        ...server.eventPage } };
      if (name === 'ListSessionMessages') {
        server.messageQuery = args;
        return { data: { SessionId: wireSessionId, DataSource: 'runtime',
          ...(acceptedRun ? { HistoryEpoch: 'epoch-1', SnapshotSeqId: 9 } : {}),
          Messages: acceptedRun && server.request?.InvocationId ? [{ SessionId: wireSessionId,
            InvocationId: server.request.InvocationId, Role: 'assistant', SeqId: 6, Content: { text: '云端已完成的回复' } }] : (server.messages || []),
          ...server.messagePage } };
      }
      throw Error(name);
    },
    async streamAction(name, args) {
      actions.push(name);
      assert.equal(args.SessionId, wireSessionId);
      server.request = args;
      invocationId = args.InvocationId;
      if (rejection) return createAgentEngineClient({
        configuration: { resolve: async () => ({ values: { cloudServerUrl: 'http://127.0.0.1:8789' } }) },
        fetchImpl: async () => rejection,
      }).streamAction(name, args);
      if (transportFailure) return createAgentEngineClient({
        configuration: { resolve: async () => ({ values: { cloudServerUrl: 'http://127.0.0.1:8789' } }) },
        fetchImpl: async () => { throw new Error('socket hang up'); },
      }).streamAction(name, args);
      if (dispatchStatus) throw Object.assign(Error('dispatch failed'), { code: 'SERVER_ACTION_FAILED', status: dispatchStatus });
      return new Response(new ReadableStream({ start(value) { stream = value; } }), { headers: { 'content-type': 'text/event-stream' } });
    },
  };
  const linked = { metadata: { id: agentId, revision: 1 }, spec: { runtime: { type: 'dsh-native' } },
    deployment: { model: 'configured', versionId: 'initial', available: true } };
  const deploymentAgents = async () => ({
    get: async () => signed ? linked : null,
    connect: async (id, { onVerified }) => {
      assert.equal(id, agentId);
      onVerified?.(info);
      return { agent: linked, signedClient: server, managedIdentity: identity };
    },
  });
  const cloudChat = createCloudChatReadiness({
    registry: () => ({ resolve: async id => ({ id }), composedPreset: () => presetId,
      pluginsFor: async () => [{ id: 'studio-runtime', name: '@kingsoftcloud/agentkit-studio/dsh-runtime-plugin', config: route }] }),
    sessions: () => new Map([[sessionId, session]]), agents: () => new Map([[sessionId, agent]]), compatible() {},
    serverClient: async () => { server.onClient?.(); return server; }, deploymentAgents, turnObservation,
  });
  const handle = createAgentRoutes({ cloudChat, serverClientPromise: Promise.resolve(server) });
  const request = (op, payload = {}) => handle('agents/cloud-chat-' + op, { sessionId, ...payload }, new AbortController().signal);
  const read = () => request('readiness', { recover: true });
  const submit = (interaction, action = 'approve', extra = {}) => request('interaction', {
    agentId, presetId, invocationId, interactionId: interaction.id, runId: interaction.runId, revision: interaction.revision, action, ...extra,
  });
  bridge.bindRoute(sessionId, route);
  bridge.setAdapter(createDshRuntimeAdapter({ bridge, cloudClient: server,
    cloudRuntime: createDeploymentConversation({ agents: deploymentAgents }) }));
  const event = (type, data, seq) => turnObservation.onSessionEvent(session, { type, data, seq, time: Date.now() });
  event('turn/start', { turn: 1 }, 1);
  event('user/message', input.messages[0], 2);
  await cloudChat.beforeStep({ agent, messages: input.messages, signal: controller.signal }, () => {});
  const send = () => Array.fromAsync(routeDshRuntime({ ...input, signal: controller.signal,
    ...(signed ? { provider: CLOUD_PROVIDER, messages: [{ ...input.messages[0], id: 'msg-1' }] } : {}) },
    () => assert.fail('local fallback'), bridge, () => true, { cloudAgentIdForSession, turnObservation }));
  const result = send().catch(error => error);
  await tick();
  assert.equal(actions.filter(name => name === 'RunAgent').length, 1);
  if (dispatchStatus || transportFailure) {
    const error = await result;
    if (dispatchStatus) assert.equal(error.status, dispatchStatus);
    event('turn/end', { turn: 1, reason: { kind: 'error' } }, 4);
    await turnObservation.flush();
    t.after(async () => { registry.dispose(); await bridge.close(); });
    return { read, actions, error };
  }
  const emit = frame => stream.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(frame) + '\n\n'));
  const writer = createRuntimeResponsesStream({ publicSessionId: wireSessionId, runId, responseId, metadata: { agentkit: identity } },
    (_, frame) => emit(frame));
  if (startStream) writer.start();
  const run = registry.begin({ sessionId: wireSessionId, nativeSessionId: 'native-a', runId,
    mode: server.request.Metadata?.agentengine?.tool_approval_mode ?? 'question-only',
    publish: item => item.type === 'mcp_user_question' ? writer.question(item) : writer.approval(item),
    publishDone: (id, decision, revision, detail) => detail.kind === 'question'
      ? writer.questionSettled(id, detail.answers, revision) : writer.approvalSettled(id, decision, revision) });
  t.after(async () => { controller.abort(); run.close(); registry.dispose(); await bridge.close(); await result; });
  const finish = async (complete = true) => {
    if (complete) writer.complete({ output: '已处理' });
    stream.close();
    const frames = await result;
    event('turn/end', { turn: 1, reason: { kind: complete ? 'completed' : 'error' } }, 4);
    await turnObservation.flush();
    return frames;
  };
  const ask = request => registry.request({ sessionId: wireSessionId, toolName: 'read_file', reason: '读取所选文档', ...request });
  return { read, submit, info, server, ask, actions, writes, finish, traceRows, send, emit, invocationId, wireSessionId, session, event, result, stream, flush: () => turnObservation.flush() };
}

test('RunAgent input rejections release the send guard without replay or exposing upstream messages', async t => {
  for (const [http, Code] of [[200, 400], [400, 400], [200, 422]]) {
    const rejection = Response.json({ Action: 'RunAgent', Code, RequestId: 'input-req', Message: 'private content', Data: null }, { status: http });
    const f = await fixture(t, { rejection, dispatchStatus: Code });
    assert.equal(f.error.requestId, 'input-req');
    assert.match(f.error.message, /未通过.*校验/);
    assert.doesNotMatch(f.error.message, /private content/);
    const recovery = (await f.read()).value.recovery;
    assert.equal(recovery.status, 'failed');
    assert.notEqual(recovery.failureStage, 'authorization');
    assert.deepEqual(f.actions.filter(name => name !== 'GetAgentUiBootstrap'), ['RunAgent']);
  }
});

test('an explicit permission denial did not dispatch, while ambiguous failures stay unconfirmed', async t => {
  for (const signed of [false, true]) for (const status of [400, 401, 403, 409, 502]) {
    const f = await fixture(t, { signed, dispatchStatus: status });
    const recovery = (await f.read()).value.recovery;
    if ([401, 403].includes(status)) {
      assert.equal(recovery.status, 'failed');
      assert.equal(recovery.failureStage, 'authorization');
      assert.equal(f.actions.includes('GetSession'), false);
    } else {
      assert.equal(recovery.status, 'unconfirmed');
      assert.equal(f.actions.includes('GetSession'), true);
    }
    assert.equal(f.actions.includes('CancelRun'), false);
    assert.equal(f.actions.filter(action => action === 'RunAgent').length, 1);
  }
});

for (const signed of [false, true]) {
  const route = signed ? 'signed' : 'managed';
  test(`a ${route} dispatch transport failure reconciles the accepted run without replaying it (#23956)`, async t => {
    const f = await fixture(t, { signed, transportFailure: true, acceptedRun: true });
    assert.equal(f.error.code, 'CLOUD_TURN_DISCONNECTED');
    assert.match(f.error.message, /云端已受理.*勿重复发送/);
    assert.equal(f.actions.filter(name => name === 'RunAgent').length, 1, 'the submission is never replayed');
    assert.equal(f.actions.includes('CancelRun'), false, 'a detached run must not be cancelled');
    assert.equal(f.actions.includes('ListSessionEvents'), true, 'the dispatch is reconciled read-only');
    const recovery = (await f.read()).value.recovery;
    assert.equal(recovery.status, 'completed');
    assert.equal(recovery.answer, '云端已完成的回复');
    assert.equal(recovery.reconciled, true);
  });

  test(`a ${route} dispatch transport failure without an admitted run stays pending and cannot resend (#23956)`, async t => {
    const f = await fixture(t, { signed, transportFailure: true });
    assert.equal(f.error.code, 'CLOUD_TURN_UNCONFIRMED');
    assert.match(f.error.message, /未能确认.*勿重复发送/);
    assert.equal(f.actions.filter(name => name === 'RunAgent').length, 1);
    assert.equal(f.actions.includes('CancelRun'), false);
    const recovery = (await f.read()).value.recovery;
    assert.equal(recovery.status, 'unconfirmed');
  });

  test(`a ${route} reset before the first event reconciles the exact invocation (#23956)`, async t => {
    for (const [acceptedRun, eventPage, confirmed] of [[false, {}, false], [true, {}, true],
      [true, { DataSource: 'control' }, false], [true, { HistoryEpoch: undefined }, false],
      [true, { PersistenceDegraded: true }, false], [true, { CursorCompatibleWithRuntime: false }, false]]) {
      const f = await fixture(t, { signed, acceptedRun, startStream: false });
      f.server.eventPage = eventPage;
      f.stream.error(new TypeError('private transport error'));
      const error = await f.result;
      assert.equal(error.code, confirmed ? 'CLOUD_TURN_DISCONNECTED' : 'CLOUD_TURN_UNCONFIRMED');
      f.event('turn/end', { turn: 1, reason: { kind: 'error' } }, 4);
      await f.flush();
      if (!confirmed) assert.equal((await f.read()).value.recovery.status, 'unconfirmed');
      assert.match(error.message, /勿重复发送/);
      assert.equal(f.actions.filter(name => name === 'RunAgent').length, 1);
      assert.equal(f.actions.includes('CancelRun'), false);
      assert.equal(f.actions.includes('ListSessionEvents'), true);
    }
  });

  test(`a ${route} mid-stream socket error keeps the admitted run without another submission (#23956)`, async t => {
    const f = await fixture(t, { signed });
    await tick();
    f.stream.error(Object.assign(new Error('private transport error'), { code: 'ECONNRESET' }));
    const error = await f.result;
    assert.equal(error.code, 'CLOUD_TURN_DISCONNECTED');
    assert.match(error.message, /云端已受理.*勿重复发送/);
    assert.doesNotMatch(error.message, /private/);
    assert.equal(f.actions.includes('CancelRun'), false);
    assert.equal(f.actions.filter(name => name === 'RunAgent').length, 1);
  });
}

test('a mid-stream signed disconnect reports the accepted run and keeps it recoverable (#23956)', async t => {
  const f = await fixture(t, { signed: true, acceptedRun: true });
  f.emit({ type: 'response.created', response: { id: responseId, session_id: f.wireSessionId, model: 'configured',
    metadata: { agentkit: { agentId, versionId: 'v1', manifestSha256: 'f'.repeat(64) } } } });
  f.stream.error(new Error('connection reset'));
  const error = await f.result;
  assert.equal(error.code, 'CLOUD_TURN_DISCONNECTED');
  assert.match(error.message, /云端已受理.*勿重复发送/);
  assert.equal(f.actions.includes('CancelRun'), false, 'a detached run must not be cancelled');
  f.event('turn/end', { turn: 1, reason: { kind: 'error' } }, 4);
  await f.flush();
  const recovery = (await f.read()).value.recovery;
  assert.equal(recovery.status, 'completed');
  assert.equal(recovery.answer, '云端已完成的回复');
});

test('managed chat requests only the verified service default approval policy, including signed deployments', async t => {
  for (const signed of [false, true]) {
    const f = await fixture(t, { signed });
    assert.equal(f.server.request.Metadata?.agentengine?.tool_approval_mode, 'risk');
    await f.finish();
  }
  for (const policy of [null, { Modes: ['ask'], DefaultMode: 'risk', RuntimeOverride: true },
    { Modes: ['ask'], DefaultMode: 'ask', RuntimeOverride: false }, { Modes: ['other'], DefaultMode: 'other', RuntimeOverride: true }]) {
    const f = await fixture(t, { policy });
    assert.equal(f.server.request.Metadata, undefined);
    const response = f.ask({ kind: 'question', questions: [{ id: 'input', question: '项目名称' }] });
    await tick();
    const card = (await f.read()).value.recovery.pending[0];
    assert.equal((await f.submit(card, 'submit', { answers: { input: 'A' } })).ok, true);
    assert.deepEqual(await response, { answers: { input: 'A' } });
    await f.finish();
  }
});

test('a failed checkpoint prevents a real dispatch and discloses no storage details', async () => {
  const session = { id: sessionId, append() {} };
  const turnObservation = createDshTurnObservation({ cloudAgentIdForSession: () => agentId,
    observability: { checkpointCloudTurn: async () => { throw Error('private path'); } } });
  turnObservation.onSessionEvent(session, { type: 'turn/start', seq: 1, data: { turn: 1 } });
  const route = { agentId, local: false, runtime: 'dsh-native', source: 'agentengine-managed-runtime' };
  let attempts = 0;
  const adapter = createDshRuntimeAdapter({ cloudClient: { streamAction: async () => { attempts++; } } });
  await assert.rejects(() => Array.fromAsync(adapter.stream({ ...input, model: 'cloud:' + agentId,
    studioTurn: turnObservation.forRequest(sessionId, route) })), error => {
    assert.doesNotMatch(error.message, /private path/);
    return error.code === 'CLOUD_TURN_CHECKPOINT_FAILED';
  });
  assert.equal(attempts, 0);
});

test('signed deployment binds local history, wire session and native approval to three distinct identities', async t => {
  const f = await fixture(t, { signed: true });
  const decision = f.ask();
  await tick();
  const card = (await f.read()).value?.recovery?.pending?.[0];
  assert.equal(card?.runId, runId);
  assert.equal((await f.submit(card, 'reject')).ok, true);
  assert.equal(await decision, 'rejected');
  assert.equal(f.writes[0].SessionId, f.wireSessionId);
  assert.equal(f.writes[0].RunId, runId);
  assert.ok(Array.isArray(await f.finish()));
  assert.equal(f.traceRows[0].sessionId, sessionId);
  assert.equal(f.traceRows[0].provenance.cloudSessionId, f.wireSessionId);
  assert.equal(f.actions.includes('CancelRun'), false);
});

test('signed disconnect reconciles only the derived wire session and never cancels a detached run', async t => {
  const f = await fixture(t, { signed: true });
  assert.equal((await f.finish(false)).code, 'CLOUD_STREAM_INCOMPLETE');
  assert.equal(f.actions.includes('CancelRun'), false);
  assert.equal((await f.read()).value.recovery.status, 'unconfirmed');
  f.server.events = [{ EventType: 'run_status', SessionId: f.wireSessionId, InvocationId: f.invocationId,
    SeqId: 2, Metadata: { status: 'completed' } }];
  f.server.messages = [{ SessionId: f.wireSessionId, InvocationId: f.invocationId,
    Role: 'assistant', SeqId: 1, Content: { text: '部署任务已完成' } }];
  assert.equal((await f.read()).value.recovery.answer, '部署任务已完成');
  f.traceRows[0].provenance.cloudSessionId = sessionId;
  assert.equal((await f.read()).value.recovery.status, 'unconfirmed');
});

test('reopening the same session recovers the live approval, submits once, and preserves distinct run identities', async t => {
  const f = await fixture(t);
  const decision = f.ask();
  await tick();
  const first = await f.read();
  assert.equal(first.value?.recovery?.status, 'waiting_for_approval');
  const interaction = first.value.recovery.pending[0];
  assert.equal(interaction.name, 'read_file');
  assert.equal(interaction.runId, runId);
  assert.notEqual(interaction.runId, f.invocationId);
  assert.deepEqual((await f.read()).value.recovery, first.value.recovery);
  assert.equal(JSON.stringify(first).includes('caller-a'), false);
  assert.equal((await f.submit(interaction, 'approve', { runId: 'other' })).ok, false);
  assert.equal((await f.submit(interaction, 'approve', { invocationId: 'older-turn' })).ok, false);
  assert.equal((await f.submit(interaction, 'approve', { revision: 2 })).ok, false);
  assert.equal(f.writes.length, 0);
  const results = await Promise.all([f.submit(interaction), f.submit(interaction)]);
  assert.equal(results.filter(result => result.ok).length, 1);
  assert.equal(await decision, 'allowed-once');
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0].RunId, runId);
  assert.equal(f.writes[0].SessionId, sessionId);
  assert.equal(f.writes[0].AgentId, agentId);
  assert.equal((await f.read()).value.recovery.status, 'running');
  assert.ok(Array.isArray(await f.finish()));
  assert.equal((await f.submit(interaction)).ok, false);
  assert.equal(f.writes.length, 1);
  assert.equal(f.actions.filter(x => x === 'RunAgent').length, 1);
  assert.doesNotMatch(JSON.stringify(f.traceRows), /读取所选文档|caller-a|请检查文档/);
});

test('a question is scoped to the verified caller and cannot turn into a tool approval', async t => {
  const f = await fixture(t);
  const outcome = f.ask({ kind: 'question', questions: [{ id: 'answer', question: '选择格式', options: ['表格', '文本'] }] });
  await tick();
  const card = (await f.read()).value.recovery.pending[0];
  assert.equal(card.questions[0].question, '选择格式');
  assert.equal((await f.submit(card)).ok, false);
  f.info.AuthorizationScopeKey = 'caller-b';
  assert.doesNotMatch(JSON.stringify(await f.read()), /选择格式/);
  assert.equal((await f.submit(card, 'submit', { answers: { answer: '表格' } })).ok, false);
  assert.equal(f.writes.length, 0);
  f.info.AuthorizationScopeKey = 'caller-a';
  assert.equal((await f.submit(card, 'submit', { answers: { answer: '表格' } })).ok, true);
  assert.deepEqual(await outcome, { answers: { answer: '表格' } });
  await f.finish();
  assert.doesNotMatch(JSON.stringify(f.traceRows), /选择格式|表格/);
});

test('late admission cannot reveal or resolve a card after the active preset becomes local', async t => {
  const f = await fixture(t);
  f.ask();
  await tick();
  const card = (await f.read()).value.recovery.pending[0];
  const change = () => { f.session.header.agentPreset = 'standard'; };
  f.server.onClient = change;
  const denied = await f.read();
  assert.equal(denied.ok, false);
  assert.doesNotMatch(JSON.stringify(denied), /读取所选文档/);
  f.session.header.agentPreset = presetId;
  let calls = 0;
  f.server.onClient = () => { if (++calls === 2) change(); };
  assert.equal((await f.submit(card)).ok, false);
  assert.equal(f.writes.length, 0);
});

test('a slow cloud history answer cannot overwrite a newer turn that already started and ended', async t => {
  const f = await fixture(t);
  await f.finish(false);
  f.server.events = [{ EventType: 'run_status', SessionId: sessionId, InvocationId: f.invocationId,
    SeqId: 2, Metadata: { status: 'completed' } }];
  f.server.messages = [{ Role: 'assistant', SessionId: sessionId, InvocationId: f.invocationId, SeqId: 1, Content: { text: '旧回复' } }];
  const original = f.server.action, started = Promise.withResolvers(), release = Promise.withResolvers();
  f.server.action = async (name, args) => {
    if (name === 'ListSessionMessages') { started.resolve(); await release.promise; }
    return original(name, args);
  };
  const old = f.read();
  await started.promise;
  f.event('turn/start', { turn: 2 }, 6);
  f.event('turn/end', { turn: 2, reason: { kind: 'error' } }, 7);
  release.resolve();
  const snapshot = (await old).value.recovery;
  assert.equal(snapshot.status, 'settling');
  assert.equal(snapshot.answer, undefined);
  assert.equal((await f.read()).value.recovery.status, 'failed');
});

test('a lost interaction receipt stays uncertain across clients and cannot be replayed', async t => {
  const f = await fixture(t);
  f.ask();
  await tick();
  const card = (await f.read()).value.recovery.pending[0];
  f.server.submit = () => { throw Error('private detail'); };
  const result = await f.submit(card, 'reject');
  assert.equal(result.ok, false);
  assert.doesNotMatch(JSON.stringify(result), /private detail/);
  assert.equal((await f.read()).value.recovery.pending[0].state, 'unconfirmed');
  assert.equal((await f.submit(card)).ok, false);
  assert.equal(f.writes.length, 1);
});

test('an already resolved interaction cannot be resurrected by a delayed added frame or unrelated output', async t => {
  const f = await fixture(t);
  const item = { id: 'approval-1', type: 'mcp_approval_request', name: 'read', session_id: sessionId,
    run_id: runId, status: 'in_progress' };
  f.emit({ type: 'response.approval_resolved', run_id: runId, approval_request_id: item.id, revision: 2 });
  f.emit({ type: 'response.output_item.added', run_id: runId, item });
  f.emit({ type: 'response.output_item.added', run_id: runId, item: { ...item, id: 'approval-2' } });
  f.emit({ type: 'response.output_item.done', run_id: runId, item: { id: 'approval-2', type: 'message' } });
  await tick();
  const status = (await f.read()).value.recovery;
  assert.deepEqual(status.pending.map(entry => entry.id), ['approval-2']);
  assert.equal(f.writes.length, 0);
});

test('a duplicate model call cannot replace the active turn and legacy capabilities forbid interaction writes', async t => {
  const f = await fixture(t);
  f.ask();
  await tick();
  delete f.info.Capabilities;
  const interaction = (await f.read()).value.recovery.pending[0];
  assert.equal(interaction.actionable, false);
  assert.equal((await f.submit(interaction)).ok, false);
  await assert.rejects(async () => f.send(), { code: 'CLOUD_CHAT_ROUTE_UNAVAILABLE' });
  assert.equal((await f.read()).value.recovery.invocationId, f.invocationId);
  assert.equal(f.writes.length, 0);
  assert.equal(f.actions.filter(x => x === 'RunAgent').length, 1);
});

test('a passive disconnect reconciles the exact invocation without cancelling, dispatching again or displaying another reply', async t => {
  const f = await fixture(t);
  assert.equal((await f.finish(false)).code, 'CLOUD_STREAM_INCOMPLETE');
  assert.equal((await f.read()).value.recovery.status, 'unconfirmed');
  f.server.events = ['completed', 'running'].map((status, i) => ({ EventType: 'run_status', SessionId: sessionId,
    InvocationId: i ? 'another-turn' : f.invocationId, SeqId: i + 1, Metadata: { status } }));
  f.server.messages = ['同一轮的结果', '别轮的结果'].map((text, i) => ({ SessionId: sessionId,
    InvocationId: i ? 'another-turn' : f.invocationId, Role: 'assistant', Content: { text }, SeqId: i + 1 }));
  const recovered = (await f.read()).value.recovery;
  assert.equal(recovered.status, 'completed');
  assert.equal(recovered.answer, '同一轮的结果');
  assert.doesNotMatch(JSON.stringify(recovered), /别轮/);
  assert.equal(f.actions.includes('CancelRun'), false);
  assert.equal(f.actions.filter(x => x === 'RunAgent').length, 1);
});

test('a conflicting terminal body stays guarded until the same cloud invocation is reconciled', async t => {
  for (const signed of [false, true]) {
    const f = await fixture(t, { signed });
    const identity = signed ? { agentId, versionId: 'v1', manifestSha256: 'f'.repeat(64) } : { agentId };
    f.emit({ type: 'response.output_text.delta', item_id: 'm', output_index: 0, delta: '先收到的正文' });
    f.emit({ type: 'response.completed', response: { id: responseId, session_id: f.wireSessionId,
      metadata: { agentkit: identity }, output_text: '矛盾的另一份正文' } });
    assert.equal((await f.finish(false)).code, 'CLOUD_STREAM_ITEM_CHANGED');
    assert.equal((await f.read()).value.recovery.status, 'unconfirmed');
    assert.equal((await f.read()).value.recovery.status, 'unconfirmed');
    f.server.events = [{ EventType: 'run_status', SessionId: f.wireSessionId,
      InvocationId: f.invocationId, SeqId: 4, Metadata: { status: 'completed' } }];
    f.server.messages = [{ SessionId: f.wireSessionId, InvocationId: f.invocationId,
      SeqId: 3, Role: 'assistant', Content: { text: '最终可核对的答复' } }];
    assert.equal((await f.read()).value.recovery.answer, '最终可核对的答复');
    assert.deepEqual(f.actions.filter(name => ['RunAgent', 'SubmitInteraction', 'CancelRun'].includes(name)), ['RunAgent']);
  }
});

test('a fresh Host can find an in-flight cloud submission and cannot reuse its authority or its previous answer', async t => {
  const storeDir = await mkdtemp(join(tmpdir(), 'cloud-restore-'));
  t.after(() => rm(storeDir, { recursive: true }));
  const create = () => createDshTurnObservation({ observability: createStudioObservability({ storeDir }), cloudAgentIdForSession: () => agentId });
  const host = create(), session = { id: sessionId, append() {} };
  const info = { Agent: { AgentId: agentId }, AuthorizationScopeKey: 'original-private-scope' };
  const signal = new AbortController().signal;
  const start = async number => {
    host.onSessionEvent(session, { type: 'turn/start', seq: number, data: { turn: number }, time: Date.now() + number });
    host.authorize(session, info);
    const turn = host.forRequest(sessionId, { local: false, agentId });
    return turn.beginCloud({ agentId, invocationId: 'call-' + number });
  };
  const end = async number => {
    host.onSessionEvent(session, { type: 'turn/end', data: { turn: number, reason: { kind: 'completed' } } });
    await host.flush();
  };
  const first = await start(1);
  first.observe({ type: 'response.completed' });
  await end(1);
  const second = await start(2);
  const cloud = { action: async () => { throw Error('unsupported'); } };
  const cold = create();
  const read = info => cold.recover({ sessionId, agentId, info, server: cloud, signal });
  const status = await read(info);
  assert.equal(status.status, 'unconfirmed');
  assert.equal(status.invocationId, 'call-2');
  await assert.rejects(read({ ...info, AuthorizationScopeKey: 'other' }), { failureStage: 'authorization' });
  const store = createStudioObservability({ storeDir });
  assert.doesNotMatch(JSON.stringify(await store.get(status.traceId)), /original-private-scope/);
  second.observe({ type: 'response.completed' });
  await end(2);
  assert.equal((await read(info)).status, 'completed');
  assert.equal((await store.list({ sessionId })).items.length, 2, 'replace the provisional entry instead of creating another trace');
});

test('recovered status and reply use the same runtime snapshot, even in a long session', async t => {
  const f = await fixture(t);
  await f.finish(false);
  const cursor = { CursorSource: 'runtime', HistoryEpoch: 'epoch-1', SnapshotSeqId: 320 };
  f.server.eventPage = { ...cursor, HasMore: true };
  f.server.messagePage = { ...cursor };
  f.server.events = [{ EventType: 'run_status', SeqId: 320, SessionId: sessionId,
    InvocationId: f.invocationId, Metadata: { status: 'completed' } }];
  const message = { Role: 'assistant', SessionId: sessionId, InvocationId: f.invocationId, SeqId: 318, Content: { text: '原回复' } };
  f.server.messages = [message];
  const read = async () => (await f.read()).value.recovery;
  assert.equal((await read()).answer, '原回复');
  assert.deepEqual(f.server.messageQuery, { AgentId: agentId, SessionId: sessionId, Limit: 20, ...cursor });
  for (const mismatch of [{ AgentId: 'ar-foreign' }, { HistoryEpoch: 'epoch-2' }, { SnapshotSeqId: 321 },
    { CursorSource: 'control' }, { PersistenceDegraded: true }, { Degraded: true }]) {
    f.server.messagePage = { ...cursor, ...mismatch };
    assert.equal((await read()).answer, undefined);
  }
  f.server.messagePage = { ...cursor };
  for (const mismatch of [{ AgentId: 'ar-foreign' }, { SessionId: 'another' }, { SeqId: 322 }, { InvocationId: 'other' }]) {
    f.server.messages = [{ ...message, ...mismatch }];
    assert.equal((await read()).answer, undefined);
  }
  f.server.messages = [message, { ...message, Content: { text: '冲突' } }];
  assert.equal((await read()).answer, undefined);
  for (const conflict of [{ SeqId: 321 }, { InvocationId: 'other' }]) {
    f.server.messages = [message, { ...message, ...conflict, Content: { text: '冲突' } }];
    assert.equal((await read()).answer, undefined, 'a partial or conflicted reply must not look final');
  }
  for (const mismatch of [{ Degraded: true }, { PersistenceDegraded: true }, { DataSource: 'control_fallback' },
    { AgentId: 'ar-foreign' }, { CursorCompatibleWithRuntime: false }]) {
    f.server.eventPage = { ...cursor, ...mismatch };
    assert.equal((await read()).status, 'unconfirmed');
  }
});

test('ambiguous run statuses never unlock a disconnected conversation or fetch a reply', async t => {
  const f = await fixture(t);
  await f.finish(false);
  const cursor = { HistoryEpoch: 'epoch', SnapshotSeqId: 11 };
  const completed = { EventType: 'run_status', SessionId: sessionId, InvocationId: f.invocationId,
    SeqId: 10, Metadata: { status: 'completed' } };
  const running = { ...completed, Metadata: { status: 'running' } };
  const read = async (page, events) => {
    f.server.eventPage = page;
    f.server.events = events;
    return (await f.read()).value.recovery;
  };
  for (const [page, events] of [
    [{ SnapshotSeqId: 11 }, [completed]],
    [{ HistoryEpoch: 'epoch' }, [completed]],
    [cursor, [{ ...completed, SeqId: 12 }]],
    [cursor, [running, completed]],
    [cursor, [completed, { ...running, SeqId: 11, Metadata: { status: 'unsupported' } }]],
    [cursor, [completed, { ...running, SeqId: 11, Metadata: { status: 'running', run_id: 'another' } }]],
    [cursor, [{ ...completed, Content: { status: 'running' } }]],
    [{}, [{ ...running, SeqId: undefined }, { ...completed, SeqId: undefined }]],
  ]) {
    assert.equal((await read(page, events)).status, 'unconfirmed', JSON.stringify([page, events]));
  }
  assert.equal(f.actions.includes('ListSessionMessages'), false);
  assert.equal(f.actions.filter(name => name === 'RunAgent').length, 1);
  // Earlier unrelated turns do not invalidate this one. Replays with the
  // same status and position and older, timestamp-only histories still work.
  const other = { ...completed, InvocationId: 'other', Metadata: { status: 'unsupported' } };
  assert.equal((await read(cursor, [completed, completed, { ...running, SeqId: 9 }, other])).status, 'completed');
  assert.equal((await read({}, [{ ...completed, SeqId: undefined }])).status, 'completed');
  const legacy = [
    { ...completed, SeqId: undefined, Timestamp: '2026-01-01T00:00:01Z' },
    { ...running, SeqId: undefined, Timestamp: '2026-01-01T00:00:00Z' },
  ];
  assert.equal((await read({}, legacy)).status, 'completed');
  legacy[1].Timestamp = legacy[0].Timestamp;
  assert.equal((await read({}, legacy)).status, 'unconfirmed');
});
