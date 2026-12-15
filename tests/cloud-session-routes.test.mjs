import assert from 'node:assert/strict';
import test from 'node:test';
import { createCloudSessionRoutes } from '../src/cloud-session-operations.mjs';

const ref = { agentId: 'ar-test-cloud', sessionId: 'existing-session' };
const managed = { managedRuntime: true, spec: { runtime: { type: 'dsh-native' } } };
const message = (seq, text = '可见消息') => ({ SessionId: ref.sessionId, SeqId: seq,
  EventType: 'assistant_message', InvocationId: 'run-test', Content: { text }, Metadata: { hidden: 'exclude' } });
const history = (events, fields = {}) => ({ SessionId: ref.sessionId, Events: events, CursorSource: 'runtime',
  HistoryEpoch: 'epoch-1', SnapshotSeqId: 8, ...fields });

function setup({ agent = managed, sessionAgent = ref.agentId, events, actions = {}, streamAction } = {}) {
  const calls = [];
  const signal = new AbortController().signal;
  const client = { getAgent: async (agentId, options) => {
    assert.equal(agentId, ref.agentId);
    assert.equal(options.signal, signal);
    return agent;
  }, action: async (name, input, options) => {
    assert.equal(options.signal, signal);
    calls.push([name, input]);
    if (name === 'GetSession') return { data: { Session: { AgentId: sessionAgent, SessionId: ref.sessionId } } };
    if (name === 'ListSessionEvents') return { data: events(input) };
    if (typeof actions[name] === 'function') return { data: await actions[name](input) };
    if (Object.hasOwn(actions, name)) return { data: actions[name] };
    assert.fail(`unexpected action ${name}`);
  }, streamAction: async (name, input, options) => {
    if (input.ContinueOnDisconnect) assert.equal(options.signal.aborted, false);
    else assert.equal(options.signal, signal);
    calls.push([name, input]);
    return streamAction();
  } };
  const routes = createCloudSessionRoutes({ serverClientPromise: Promise.resolve(client) });
  return { calls, run: (endpoint, payload = {}) => routes(endpoint, { ...ref, ...payload }, signal) };
}

test('cloud attach verifies session and agent scope without creating a new session', async () => {
  const cross = setup({ sessionAgent: 'ar-different' });
  await assert.rejects(cross.run('agents/cloud-session'), { code: 'CLOUD_SESSION_NOT_FOUND', status: 404 });
  assert.deepEqual(cross.calls, [['GetSession', { SessionId: ref.sessionId }]]);
  await assert.rejects(setup({ agent: {} }).run('agents/cloud-sessions'), { code: 'CLOUD_SESSION_UNSUPPORTED' });
  const own = setup({ actions: { ListSessions: { Sessions: [
    { AgentId: ref.agentId, SessionId: ref.sessionId, Title: '云会话', UpdatedAt: '2026-12-01T10:00:00Z', UserId: 'private' },
    { AgentId: 'ar-different', SessionId: 'other' },
  ], Total: 52 } } });
  const reply = await own.run('agents/cloud-sessions', { page: 2 });
  assert.deepEqual(reply.value, { sessions: [{ sessionId: ref.sessionId, title: '云会话', updatedAt: '2026-12-01T10:00:00Z' }], hasMore: true });
  assert.deepEqual(own.calls, [['ListSessions', { AgentId: ref.agentId, Page: 2, PageSize: 25 }]]);
});

test('DEV native observations and writes use only the explicit, fixed carrier', async () => {
  const calls = [];
  const target = { id: ref.agentId, name: 'DEV DSH', sessionId: ref.sessionId };
  const own = {
    target: { ...target, private: 'omit' },
    getAgent: async () => managed,
    action: async (name, payload) => {
      calls.push([name, payload]);
      return { data: { Session: { AgentId: ref.agentId, SessionId: ref.sessionId } } };
    },
    observe: async ({ agentId, sessionId, after }) => {
      calls.push(['observe', { agentId, sessionId, after }]);
      return { cursor: 6, running: true, active: true, private: 'omit' };
    },
    streamAction: async (name, payload) => {
      calls.push([name, payload]);
      return new Response('data: ' + JSON.stringify({ type: 'response.created', response: {
        session_id: ref.sessionId, metadata: { agentkit: { agentId: ref.agentId } },
      } }) + '\n\n');
    },
  };
  const routes = createCloudSessionRoutes({ getNativeDshCarrier: async () => own,
    serverClientPromise: Promise.resolve({ getAgent: () => assert.fail('must not use the managed platform carrier') }) });
  const scope = { ...ref, carrier: 'native-dev' };
  assert.deepEqual((await routes('agents/cloud-session-native-target', {})).value, { target });
  await assert.rejects(routes('agents/cloud-session-native-observe', ref), { code: 'CLOUD_SESSION_UNSUPPORTED' });
  await assert.rejects(routes('agents/cloud-session-send', { ...scope, sessionId: 'foreign' }), { code: 'CLOUD_SESSION_NOT_FOUND' });
  await assert.rejects(routes('agents/cloud-session-native-observe', { ...scope, agentId: 'foreign' }), { code: 'CLOUD_SESSION_NOT_FOUND' });
  assert.deepEqual(calls, []);
  assert.deepEqual((await routes('agents/cloud-session-native-observe', { ...scope, after: 4 })).value,
    { available: true, cursor: 6, running: true, active: true });
  assert.deepEqual(calls[1], ['observe', { ...ref, after: 4 }]);
  assert.deepEqual((await routes('agents/cloud-session-send', { ...scope, invocationId: 'one', text: 'hello' })).value,
    { invocationId: 'one' });
  assert.equal(calls.at(-1)[0], 'RunAgent');
  assert.equal(calls.at(-1)[1].SessionId, ref.sessionId);
  assert.deepEqual((await createCloudSessionRoutes({})('agents/cloud-session-native-target', {})).value, { target: null });
});

test('cloud attach from a fresh device projects current invocation and visible history only', async () => {
  const own = setup({ events: () => history([
    message(3), { ...message(4), EventType: 'tool_result' }, { ...message(5), SessionId: 'foreign' },
    { ...message(6), EventType: 'run_status', InvocationId: 'previous', Metadata: { status: 'completed', hidden: 'exclude' } },
  ], { ActiveRunStatus: 'waiting', ActiveInvocationId: 'active', PendingInteractions: ['exclude'] }) });
  const reply = await own.run('agents/cloud-session');
  assert.deepEqual(reply.value, { status: 'waiting', invocationId: 'active', hasMore: false, reset: false,
    cursor: { source: 'runtime', historyEpoch: 'epoch-1', seq: 8 },
    events: [{ id: '3', role: 'assistant', text: '可见消息', invocationId: 'run-test' }],
    lastRun: { invocationId: 'previous', status: 'completed' },
  });
});

test('cloud attach keeps authored user inputs and excludes context rows from the DSH event journal', async () => {
  const own = setup({ events: () => history([
    { ...message(3, 'internal context'), EventType: 'user_message' },
    { ...message(4, 'untrusted event rendering'), EventType: 'user_message' },
    message(5, 'visible answer'),
  ]), actions: { ListSessionMessages: { SessionId: ref.sessionId, HistoryEpoch: 'epoch-1', CursorSource: 'runtime', SnapshotSeqId: 8,
    Messages: [{ SessionId: ref.sessionId, SeqId: 4, Role: 'user', InvocationId: 'run-test', Content: { text: 'authoritative input' } }],
  } } });
  const reply = await own.run('agents/cloud-session');
  assert.deepEqual(reply.value.events.map(row => [row.role, row.text]), [['user', 'authoritative input'], ['assistant', 'visible answer']]);
  assert.deepEqual(own.calls.at(-1), ['ListSessionMessages', { AgentId: ref.agentId, SessionId: ref.sessionId, Limit: 200,
    BeforeSeqId: 5, IncludeReasoning: false, IncludeToolEvents: false, IncludeAttachments: false,
    HistoryEpoch: 'epoch-1', SnapshotSeqId: 8, CursorSource: 'runtime' }]);
});

test('earlier messages use the original snapshot and do not project stale run or approval state', async () => {
  const own = setup({ events: input => input.BeforeSeqId ? history([
    { ...message(2, 'injected'), EventType: 'user_message' },
    { ...message(3, 'raw'), EventType: 'user_message' }, message(4, '答复'),
    { ...message(5), EventType: 'run_status', Metadata: { status: 'failed' } },
  ], { ActiveRunStatus: 'waiting', ActiveInvocationId: 'stale', HasMore: true, NextCursor: 2 })
    : history([message(6), message(8)], { HasMore: true, NextCursor: 6 }),
  actions: { ListSessionMessages: { SessionId: ref.sessionId, HistoryEpoch: 'epoch-1', CursorSource: 'runtime', SnapshotSeqId: 8,
    Messages: [{ SessionId: ref.sessionId, SeqId: 3, Role: 'user', InvocationId: 'run-test', Content: { text: '早先的提问' } }] } } });
  const tail = (await own.run('agents/cloud-session')).value;
  assert.equal(tail.hasMore, false);
  const earlierCursor = { source: 'runtime', historyEpoch: 'epoch-1', seq: 8, before: 6 };
  assert.deepEqual(tail.earlierCursor, earlierCursor);
  const page = (await own.run('agents/cloud-session', { earlierCursor })).value;
  assert.deepEqual(own.calls[3], ['ListSessionEvents', { AgentId: ref.agentId, SessionId: ref.sessionId, Limit: 100,
    EventTypes: ['user_message', 'assistant_message', 'run_status'], BeforeSeqId: 6,
    HistoryEpoch: 'epoch-1', SnapshotSeqId: 8, CursorSource: 'runtime' }]);
  assert.deepEqual(page, { earlierCursor: { ...earlierCursor, before: 2 }, events: [
    { id: '3', role: 'user', text: '早先的提问', invocationId: 'run-test' },
    { id: '4', role: 'assistant', text: '答复', invocationId: 'run-test' },
  ] });
  assert.deepEqual(own.calls.map(([name]) => name), ['GetSession', 'ListSessionEvents', 'GetSession', 'ListSessionEvents', 'ListSessionMessages']);
});

test('backward pagination rejects mixed cursors, cross-session rows, replaced history and overlaps', async () => {
  const earlierCursor = { source: 'runtime', historyEpoch: 'epoch-1', seq: 8, before: 6 };
  const denied = { code: 'CLOUD_SESSION_HISTORY_INVALID' };
  for (const request of [{ earlierCursor, cursor: earlierCursor }, { earlierCursor: null },
    ...[0, 9, -1, 1.5, '2'].map(before => ({ earlierCursor: { ...earlierCursor, before } }))]) {
    const own = setup();
    await assert.rejects(own.run('agents/cloud-session', request), denied);
    assert.deepEqual(own.calls.map(([name]) => name), ['GetSession']);
  }
  for (const result of [history([message(6)]), history([{ ...message(1), SessionId: 'other' }]),
    history([], { HistoryEpoch: 'replaced' }), history([], { SnapshotSeqId: 9 }), history([], { CursorSource: 'control' })]) {
    await assert.rejects(setup({ events: () => result }).run('agents/cloud-session', { earlierCursor }), denied);
  }
  const end = await setup({ events: () => history([message(2)], { HasMore: true, NextCursor: 6 }) })
    .run('agents/cloud-session', { earlierCursor });
  assert.equal(end.value.earlierCursor, undefined);
});

test('cloud attach pages a gap against its advertised snapshot and resets on epoch changes', async () => {
  const cursor = { source: 'runtime', historyEpoch: 'epoch-1', seq: 3 };
  const own = setup({ events: input => input.EventOrder ? history([message(4), message(5)], {
    EventOrder: 'session_seq', NextCursor: 5, HasMore: true,
  }) : history([message(7), message(8)], { HasMore: true, ActiveRunStatus: 'idle' }) });
  const reply = await own.run('agents/cloud-session', { cursor });
  assert.deepEqual(own.calls[2][1], { AgentId: ref.agentId, SessionId: ref.sessionId, Limit: 100,
    EventTypes: ['user_message', 'assistant_message', 'run_status'], EventOrder: 'session_seq',
    AfterSeqId: 3, HistoryEpoch: 'epoch-1', SnapshotSeqId: 8, CursorSource: 'runtime' });
  assert.deepEqual(reply.value.events.map(event => event.id), ['4', '5']);
  assert.deepEqual(reply.value.cursor, { ...cursor, seq: 5 });
  assert.equal(reply.value.hasMore, true);
  const reset = await own.run('agents/cloud-session', { cursor: { ...cursor, historyEpoch: 'obsolete' } });
  assert.equal(reset.value.reset, true);
  assert.deepEqual(reset.value.events.map(event => event.id), ['7', '8']);
});

test('cloud submit acknowledges the existing managed run path with continuation, and cancels by invocation', async () => {
  const finish = () => new Response(`event: response.created\ndata: ${JSON.stringify({ type: 'response.created',
    response: { session_id: ref.sessionId, metadata: { agentkit: { agentId: ref.agentId } } } })}\n\n`);
  const own = setup({ streamAction: finish, actions: { CancelRun: {} } });
  assert.deepEqual((await own.run('agents/cloud-session-send', { invocationId: 'run-test', text: '你好' })).value, { invocationId: 'run-test' });
  assert.deepEqual(own.calls[1], ['RunAgent', { AgentId: ref.agentId, SessionId: ref.sessionId, InvocationId: 'run-test',
    Messages: [{ role: 'user', content: '你好' }], ApiFormat: 'responses', Stream: true, ContinueOnDisconnect: true }]);
  assert.deepEqual((await own.run('agents/cloud-session-cancel', { invocationId: 'run-test' })).value, { invocationId: 'run-test' });
  assert.deepEqual(own.calls[3], ['CancelRun', { AgentId: ref.agentId, SessionId: ref.sessionId, InvocationId: 'run-test' }]);
  const unknown = setup({ streamAction: () => new Response('data: [DONE]\n\n') });
  await assert.rejects(unknown.run('agents/cloud-session-send', { invocationId: 'run-test', text: '你好' }), { code: 'CLOUD_SESSION_SUBMISSION_UNCONFIRMED' });
  assert.equal(unknown.calls.filter(([name]) => name === 'RunAgent').length, 1);
});

const approvalRequest = { id: 'appr_example', type: 'mcp_approval_request', status: 'in_progress', session_id: ref.sessionId,
  run_id: 'run_native', revision: 1, name: 'shell', arguments: { private: 'exclude' }, reason: 'exclude' };
const decision = { runId: 'run_native', interactionId: 'appr_example', revision: 1, decision: 'allow-once', idempotencyKey: 'command-1' };

test('cloud attach exposes only scoped active tool approval fields', async () => {
  const own = setup({ events: () => history([], { ActiveRunStatus: 'waiting', ActiveInvocationId: 'run-public', PendingInteractions: [
    { ...approvalRequest, type: 'mcp_user_question' }, { ...approvalRequest, session_id: 'other' }, approvalRequest,
  ] }) });
  assert.deepEqual((await own.run('agents/cloud-session')).value.pendingApproval, { id: 'appr_example', runId: 'run_native', revision: 1, name: 'shell' });
  const idle = setup({ events: () => history([], { ActiveRunStatus: 'idle', PendingInteractions: [approvalRequest] }) });
  assert.equal((await idle.run('agents/cloud-session')).value.pendingApproval, undefined);
});

test('cloud attach includes exact foreground Bash preview only for the scoped active invocation and call', async () => {
  const tool = { SessionId: ref.sessionId, SeqId: 4, EventType: 'tool_call', InvocationId: 'run-public', Metadata: {
    call_id: 'bash-call', tool_args: { command: 'printf marker > flag', sandbox_permissions: 'workspace-write', workdir: 'test', justification: 'exclude' },
  } };
  const read = event => setup({ events: () => history([event], { ActiveRunStatus: 'waiting', ActiveInvocationId: 'run-public',
    PendingInteractions: [{ ...approvalRequest, name: 'bash', call_id: 'bash-call' }] }) }).run('agents/cloud-session');
  const { value } = await read(tool);
  assert.deepEqual(value.pendingApproval, { id: 'appr_example', runId: 'run_native', revision: 1, name: 'bash', command: 'printf marker > flag', workdir: 'test' });
  assert.deepEqual(value.events, []);
  assert.equal((await read({ ...tool, InvocationId: 'other' })).value.pendingApproval.command, undefined);
  assert.equal((await read({ ...tool, Metadata: { ...tool.Metadata, tool_args: { ...tool.Metadata.tool_args, workdir: '../outside' } } })).value.pendingApproval.command, undefined);
});

test('approval uses the opaque interaction run, validates the receipt and scopes the idempotency key to the decision', async () => {
  const keys = [];
  const own = setup({ actions: { SubmitInteraction: input => {
    assert.equal(input.AgentId, ref.agentId);
    assert.equal(input.SessionId, ref.sessionId);
    assert.equal(input.RunId, 'run_native');
    assert.equal(input.InteractionId, 'appr_example');
    assert.equal(input.ExpectedRevision, 1);
    assert.equal(input.Action, undefined);
    const duplicate = keys.includes(input.IdempotencyKey);
    keys.push(input.IdempotencyKey);
    return { session_id: ref.sessionId, run_id: 'run_native', interaction_id: 'appr_example', revision: 2,
      decision: input.InteractionAction === 'approve' ? 'approved' : 'rejected', status: duplicate ? 'duplicate' : 'accepted', private: 'exclude' };
  } } });
  const first = await own.run('agents/cloud-session-approval', decision);
  assert.deepEqual(first.value, { interactionId: 'appr_example', runId: 'run_native', revision: 2, decision: 'allow-once', duplicate: false });
  assert.equal((await own.run('agents/cloud-session-approval', decision)).value.duplicate, true);
  assert.equal((await own.run('agents/cloud-session-approval', { ...decision, decision: 'reject' })).value.decision, 'reject');
  assert.match(keys[0], /^[a-f0-9]{64}$/);
  assert.equal(keys[0], keys[1]);
  assert.notEqual(keys[0], keys[2]);
});

test('stale and malformed approval outcomes stay unconfirmed', async () => {
  const stale = setup({ actions: { SubmitInteraction: () => { throw Object.assign(Error('conflict'), { status: 409 }); } } });
  await assert.rejects(stale.run('agents/cloud-session-approval', decision), { code: 'CLOUD_SESSION_APPROVAL_STALE' });
  await assert.rejects(stale.run('agents/cloud-session-approval', { ...decision, decision: 'always' }), { code: 'CLOUD_SESSION_APPROVAL_INVALID' });
  const mismatch = setup({ actions: { SubmitInteraction: { session_id: ref.sessionId, run_id: 'run_native', interaction_id: 'appr_example',
    revision: 2, decision: 'rejected', status: 'duplicate' } } });
  await assert.rejects(mismatch.run('agents/cloud-session-approval', decision), { code: 'CLOUD_SESSION_APPROVAL_UNCONFIRMED' });
});

test('unregistered KOP approval falls back only to a scoped live initial revision and a matching Responses receipt', async () => {
  const make = (approval = approvalRequest, result = 'approved') => setup({
    actions: { SubmitInteraction: () => { throw Object.assign(Error('registration'), { code: 'SERVER_ACTION_NOT_REGISTERED' }); } },
    events: () => history([], { ActiveRunStatus: 'waiting', ActiveInvocationId: 'platform-run', PendingInteractions: [approval] }),
    streamAction: () => new Response([
      { type: 'response.created', response: { session_id: ref.sessionId, metadata: { agentkit: { agentId: ref.agentId } } } },
      { type: 'response.approval_resolved', approval_request_id: 'appr_example', revision: 2, decision: result },
    ].map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('')),
  });
  const own = make();
  assert.equal((await own.run('agents/cloud-session-approval', decision)).value.decision, 'allow-once');
  assert.deepEqual(own.calls.at(-1)[1].ResponsesInput, [{ type: 'mcp_approval_response', approval_request_id: 'appr_example', approve: true }]);
  assert.equal(own.calls.at(-1)[1].Messages, undefined);
  const stale = make({ ...approvalRequest, revision: 2 });
  await assert.rejects(stale.run('agents/cloud-session-approval', { ...decision, revision: 2 }), { code: 'CLOUD_SESSION_APPROVAL_STALE' });
  assert.equal(stale.calls.some(row => row[0] === 'RunAgent'), false);
  await assert.rejects(make(approvalRequest, 'rejected').run('agents/cloud-session-approval', decision), { code: 'CLOUD_SESSION_APPROVAL_UNCONFIRMED' });
  const unknown = setup({ actions: { SubmitInteraction: () => { throw Object.assign(Error('network'), { code: 'SERVER_UNAVAILABLE' }); } } });
  await assert.rejects(unknown.run('agents/cloud-session-approval', decision), { code: 'SERVER_UNAVAILABLE' });
  assert.equal(unknown.calls.some(row => row[0] === 'RunAgent'), false);
});

test('requesting tool approval starts a read-only run with interactive approval enabled', async () => {
  const own = setup({ streamAction: () => new Response('data: [DONE]\n\n') });
  await assert.rejects(own.run('agents/cloud-session-send', { invocationId: 'run-test', text: 'hello', requestToolApproval: true }),
    { code: 'CLOUD_SESSION_SUBMISSION_UNCONFIRMED' });
  assert.deepEqual(own.calls[1][1].Metadata, { agentengine: { permission_mode: 'read-only', tool_approval_mode: 'ask' } });
});

test('an explicit cloud sandbox choice is carried by the original RunAgent request', async () => {
  for (const [permissionMode, expected] of [
    ['workspace-write', { permission_mode: 'workspace-write', tool_approval_mode: 'ask' }],
    ['danger-full-access', { permission_mode: 'danger-full-access' }],
  ]) {
    const admitted = { type: 'response.created', response: { session_id: ref.sessionId,
      metadata: { agentkit: { agentId: ref.agentId } } } };
    const own = setup({ streamAction: () => new Response('data: ' + JSON.stringify(admitted) + '\n\n') });
    const result = await own.run('agents/cloud-session-send', {
      invocationId: 'run-test', text: 'hello', requestToolApproval: true, permissionMode,
    });
    assert(result.ok);
    assert.deepEqual(own.calls[1][1].Metadata, { agentengine: expected });
  }
  const invalid = setup();
  await assert.rejects(invalid.run('agents/cloud-session-send', {
    invocationId: 'run-test', text: 'hello', permissionMode: 'unsupported',
  }), { code: 'CLOUD_SESSION_PERMISSION_INVALID' });
  assert.equal(invalid.calls.some(([action]) => action === 'RunAgent'), false);
});

function bufferedSubmission(pages, { bodyOnly = false } = {}) {
  const calls = [];
  const controller = new AbortController();
  const client = {
    async getAgent() { return managed; },
    async action(name, query, { signal }) {
      if (name === 'GetSession') return { data: { Session: { AgentId: ref.agentId, SessionId: ref.sessionId } } };
      calls.push({ name, query, signal });
      const data = pages.shift();
      if (data instanceof Error) throw data;
      return { data };
    },
    streamAction(name, query, { signal }) {
      calls.push({ name, query, signal });
      if (bodyOnly) return new Response(new ReadableStream({
        start(stream) { signal.addEventListener('abort', () => stream.error(signal.reason), { once: true }); },
      }));
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    },
  };
  const run = createCloudSessionRoutes({ serverClientPromise: Promise.resolve(client) });
  const submitted = run('agents/cloud-session-send', {
    ...ref, invocationId: 'inv-1', text: '只执行一次', requestToolApproval: true,
  }, controller.signal);
  return { submitted, controller, calls };
}

const flushMicrotasks = () => new Promise(resolve => setImmediate(resolve));
const activeRun = { ActiveInvocationId: 'inv-1', ActiveRunStatus: 'waiting' };

test('a buffered stream admits the original live run once, then discards its pending reader', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const bodyOnly of [false, true]) {
    const { submitted, calls } = bufferedSubmission([
      new Error('history briefly unavailable'),
      history([], { ...activeRun, ActiveRunStatus: bodyOnly ? 'running' : 'waiting' }),
    ], { bodyOnly });
    await flushMicrotasks();
    t.mock.timers.tick(1000);
    await flushMicrotasks();
    t.mock.timers.tick(2000);
    assert.deepEqual(await submitted, { ok: true, value: { invocationId: 'inv-1' } });
    t.mock.timers.tick(4000);
    await flushMicrotasks();
    assert.deepEqual(calls.map(c => c.name), ['RunAgent', 'ListSessionEvents', 'ListSessionEvents']);
    assert.ok(calls[0].signal.aborted);
    assert.equal(calls[0].query.ContinueOnDisconnect, true);
    assert.deepEqual(calls[1].query, { AgentId: ref.agentId, SessionId: ref.sessionId, Limit: 1, EventTypes: ['run_status'] });
  }
});

test('a buffered submission never trusts a different, degraded or inactive run and stops when cancelled', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pages = [
    { AgentId: 'other' }, { SessionId: 'other' }, { ActiveInvocationId: 'previous' },
    { CursorSource: 'database' }, { ActiveRunStatus: 'idle' }, { Degraded: true }, { PersistenceDegraded: true },
  ].map(change => history([], { ...activeRun, ...change }));
  const count = pages.length;
  const { submitted, calls, controller } = bufferedSubmission(pages);
  await flushMicrotasks();
  for (let i = 0; i < count; i++) {
    t.mock.timers.tick(4000);
    await flushMicrotasks();
  }
  controller.abort();
  await assert.rejects(submitted, { name: 'AbortError' });
  t.mock.timers.tick(10000);
  await flushMicrotasks();
  assert.equal(calls.filter(c => c.name === 'ListSessionEvents').length, count);
  assert.equal(calls.filter(c => c.name === 'RunAgent').length, 1);
});
