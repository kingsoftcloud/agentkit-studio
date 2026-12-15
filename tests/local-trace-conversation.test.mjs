import test from 'node:test';
import assert from 'node:assert/strict';
import { createTraceRoutes } from '../src/host/routes/traces.mjs';
import { dshTurnTraceId } from '../src/host/services/dsh-turn-observation.mjs';
import { createProductClient } from '../src/remote/control-client.mjs';

const agentId = 'ar-local-0123456789abcdef';
const sessionId = 'test-session';
const traceId = dshTurnTraceId(sessionId, 3);
const trace = { sessionId, traceId, agentId, executionLocation: 'local' };
const session = { id: sessionId, agentPreset: 'agentkit-studio-agent-' + agentId + '-r1' };
const text = value => [{ type: 'text', text: value }];
const user = (value, kind = 'user') => ({ role: 'user', source: { kind }, content: text(value) });
const events = [
  ['turn/start', { turn: 1 }], ['user/message', user('earlier')], ['turn/end', { turn: 1 }],
  ['turn/start', { turn: 2 }], ['system/message', { message: { role: 'system', content: text('system') } }],
  ['user/message', user('question')], ['user/message', user('context', 'runtime-context')],
  ['tool/call', { name: 'read', callId: 'call-a', arguments: '{"file":"readme"}' }],
  ['tool/result', { message: { source: { callId: 'call-a' }, content: [{ type: 'tool-result', content: text('found') }] } }],
  ['assistant/message', { turn: 2, step: 1, message: { role: 'assistant', content: [
    { type: 'reasoning', text: 'private reasoning' }, ...text('answer'), { type: 'image', data: 'binary' },
  ] } }], ['turn/end', { turn: 2, reason: { kind: 'completed' } }], ['turn/start', { turn: 3 }], ['user/message', user('later')],
].map(([type, data], seq) => ({ seq, type, data }));
const store = { get: async () => trace };
const read = async (snapshot, { record = trace, requested = { agentId, traceId } } = {}) => {
  const route = createTraceRoutes({ studioObservabilityPromise: { get: async () => record },
    ctx: { get: name => { assert.equal(name, 'sessionQuery'); return { readSession: async id => {
      assert.equal(id, sessionId); return snapshot;
    } }; } } });
  const result = await route('traces/conversation', requested, new AbortController().signal);
  assert.equal(result.ok, true);
  return result.value;
};

test('returns just user input and the settled visible reply for the selected DSH turn', async () => {
  const result = await read({ session, events });
  assert.deepEqual(result.messages.map(row => [row.role, row.text]), [
    ['user', 'question'], ['assistant', 'answer'],
  ]);
  assert.equal(result.messages.at(-1).seq, 9);
  assert.equal(result.turn, 2);
  assert.equal(result.traceId, traceId);
  assert.equal(result.agentId, agentId);
});

test('cannot cross Session, fork, Agent preset, execution location, or a superseding turn', async () => {
  const alternate = { type: 'agent-preset/selected', seq: 1, data: { agentPreset: 'other' } };
  for (const snapshot of [{ session, events, inheritedEventCount: 7 }, { session: { ...session, id: 'other' }, events },
    { session, events: [events[0], alternate, ...events.slice(2)] }, { session, events: events.slice(11) }]) {
    assert.deepEqual((await read(snapshot)).messages, []);
  }
  const restored = [events[0], { ...alternate, data: { agentPreset: session.agentPreset } }, ...events.slice(2)];
  assert.equal((await read({ session: { ...session, agentPreset: 'previous' }, events: restored })).turn, 2);
  const interrupted = events.filter(item => item.seq !== 10);
  assert.ok(!(await read({ session, events: interrupted })).messages.some(message => message.text === 'later'));
  for (const record of [{ ...trace, executionLocation: 'cloud' }, { ...trace, provenance: { actualLocation: 'cloud' } },
    { ...trace, provenance: { actualLocation: 'local', localConversationUnavailable: true } },
    { ...trace, agentId: 'different' }, { ...trace, traceId: 'different' }]) {
    const route = createTraceRoutes({ studioObservabilityPromise: { get: () => record } });
    assert.deepEqual((await route('traces/conversation', { traceId, agentId })).value.messages, []);
  }
});

test('multiple real user messages keep their identity and previews report redaction and truncation', async () => {
  const input = { ...events[6], data: user('api_key=sk-xyz987ghi ' + '字'.repeat(5000)) };
  const result = await read({ session, events: [...events.slice(0, 6), input, ...events.slice(7)] });
  assert.deepEqual(result.messages.map(m => [m.seq, m.role]), [[5, 'user'], [6, 'user'], [9, 'assistant']]);
  const message = result.messages[1];
  assert.equal(message.truncated, true); assert.ok(Buffer.byteLength(message.text) <= 4096);
  assert.doesNotMatch(message.text, /sk-xyz987ghi/);
  assert.ok(input.data.content[0].text.includes('sk-xyz987ghi'));
});

test('a failed or unfinished turn, tools, and an empty finishing step cannot turn an intermediate reply into final output', async () => {
  const finishing = events[10], candidate = events[9];
  for (const tail of [
    [], [{ ...finishing, data: { turn: 2, reason: { kind: 'failed' } } }],
    [{ type: 'step/start', data: { turn: 2, step: 2 } }, finishing], [events[7], finishing],
    [events[8], finishing], [{ ...candidate, data: { turn: 2, message: { role: 'assistant', content: [
      { type: 'tool-call' }, ...text('will call tool'),
    ] } } }, finishing],
    [{ ...candidate, data: { turn: 2, message: { role: 'assistant', content: [{ type: 'reasoning', text: 'internal' }] } } }, finishing],
  ]) {
    const result = await read({ session, events: [...events.slice(0, 10), ...tail] });
    assert.deepEqual(result.messages.map(m => m.role), ['user']);
  }
});

test('a missing historical Session has no messages and an unreadable store reports a retryable error', async () => {
  for (const missing of [true, false]) {
    const route = createTraceRoutes({ studioObservabilityPromise: store, ctx: { get: () => ({ readSession() {
      throw Object.assign(new Error('private detail'), { code: missing ? 'SESSION_QUERY_SESSION_NOT_FOUND' : 'IO_FAILED' });
    } }) } });
    const result = await route('traces/conversation', { traceId, agentId });
    if (missing) assert.deepEqual(result.value.messages, []);
    else { assert.equal(result.error.code, 'TRACE_CONVERSATION_UNAVAILABLE'); assert.doesNotMatch(result.error.message, /private/); }
  }
});

test('conversation reads go through the local Studio bridge and never fall back to a remote fetch', async () => {
  const window = { location: { hash: '' } }, signal = new AbortController().signal;
  const remote = createProductClient({ rpc: { call(_channel, endpoint, payload, suppliedSignal) {
    assert.equal(endpoint, 'traces/conversation'); assert.deepEqual(payload, { traceId, agentId });
    assert.equal(suppliedSignal, signal);
    return { ok: true, value: 'read' };
  } } }, { window });
  assert.equal(await remote.traceConversation(traceId, agentId, signal), 'read');
  await assert.rejects(createProductClient(null, { window }).traceConversation(traceId, agentId), { code: 'HOST_CONNECTION_MISSING' });
});

test('verified native ledger traces show the settled answer, never rejected drafts or foreign events', async () => {
  const identity = 'a'.repeat(64), id = 'native_' + identity, runId = 'native-run';
  const record = { ...trace, traceId: id, runId, provenance: { nativeProjection: {
    contract: 'agentkit.native-trace-projection/v1', identity, runId,
  } }, events: [
    { event_type: 'model.completed', payload: { text: 'draft' } },
    { seq: 9, event_type: 'run.terminal', run_id: runId, session_id: sessionId, payload: { phase: 'completed', finalText: 'settled' } },
    { event_type: 'run.terminal', run_id: 'other', session_id: sessionId, payload: { finalText: 'other' } },
  ] };
  const result = await read(null, { record, requested: { traceId: id, agentId } });
  assert.deepEqual(result.messages, [{ role: 'assistant', seq: 9, text: 'settled' }]);
});

// Two equal-sized deltas at the same timestamp exercise index-based correlation.
function legacyFixture(parts = ['left', 'rght']) {
  const at = new Date(0).toISOString(), reply = parts.join('');
  const raw = chunk => ({ type: 'chunk', time: 1, chunk });
  const stream = [raw({ type: 'block-start', index: 0, blockType: 'text' }),
    { type: 'text-chunks', index: 0, time0: 1, dt: Array(parts.length - 1).fill(0), texts: parts },
    raw({ type: 'block-end', index: 0, block: { type: 'text', text: reply } }),
    raw({ type: 'finish', reason: { kind: 'stop' } })];
  const assistant = { ...events[9], data: { turn: 2, step: 1, stream, message: {
    role: 'assistant', source: { kind: 'model' }, content: text(reply),
  } } };
  const snapshot = { session, events: [...events.slice(0, 7), assistant, events[10]] };
  const facts = ['run.started', ...parts.map(() => 'turn.text'), 'turn.text', 'run.completed'].map((event_type, i) =>
    ({ event_type, session_id: sessionId, run_id: traceId, at, ...(event_type === 'turn.text' && { payload: { chars: (parts[i - 1] ?? reply).length } }) }));
  const spans = [{ name: 'run', spanId: 'root', attributes: { 'session.id': sessionId, 'run.id': traceId } },
    ...facts.slice(1, -1).map((e, i) => ({ name: e.event_type, spanId: 's' + i, parentSpanId: 'root', startedAt: at, endedAt: at, attributes: { seq: 0, ...e.payload } }))];
  return { assistant, snapshot, record: { ...trace, runId: traceId, status: 'completed', events: facts, spans }, raw };
}

test('old output events and Spans recover verified original compact or raw stream fragments and the settled snapshot', async () => {
  for (const compact of [true, false]) {
    const { assistant, snapshot, record, raw } = legacyFixture();
    if (!compact) assistant.data.stream.splice(1, 1, ...['left', 'rght'].map(value => raw({ type: 'text-delta', index: 0, text: value })));
    const { eventBodies } = await read(snapshot, { record });
    assert.deepEqual(eventBodies, [
      { eventIndex: 1, spanId: 's0', operation: 'append', text: 'left' },
      { eventIndex: 2, spanId: 's1', operation: 'append', text: 'rght' },
      { eventIndex: 3, spanId: 's2', operation: 'snapshot', text: 'leftrght' },
    ]);
    record.spans[2].attributes.chars = 40;
    const unmapped = await read(snapshot, { record });
    assert.deepEqual(unmapped.eventBodies, eventBodies.map(({ spanId, ...body }) => body));
  }
});

test('ambiguous, incomplete and rewritten old streams keep turn messages without attaching any event bodies', async () => {
  for (const modify of [
    ({ assistant: { data } }) => { delete data.stream; },
    ({ assistant: { data } }) => { data.stream[1].dt = []; },
    ({ assistant: { data } }) => { data.stream[1].texts = ['equa', 'size']; },
    ({ assistant: { data } }) => { data.stream[2].chunk.block.text = 'rewrittn'; },
    ({ assistant: { data } }) => { data.stream[2].chunk.index = 1; },
    ({ assistant: { data } }) => { data.stream[3].chunk.reason.kind = 'max-tokens'; },
    ({ snapshot }) => { snapshot.events.splice(-2, 0, { type: 'assistant/attempt', data: { turn: 2 } }); },
    ({ snapshot }) => { snapshot.events.splice(-2, 0, { type: 'step/start', data: { turn: 2, step: 2 } }); },
    ({ record }) => { record.events[2].run_id = 'foreign'; },
    ({ record }) => { record.events.splice(1, 1); },
    ({ record }) => { record.events[1].payload.chars++; },
    ({ record }) => { record.status = 'failed'; },
  ]) {
    const fixture = legacyFixture();
    modify(fixture);
    const result = await read(fixture.snapshot, { record: fixture.record });
    assert.equal(result.eventBodies, undefined);
    assert.equal(result.messages.at(-1).text, 'leftrght');
  }
});

test('each visible stream block must match its own final content and have a block-end', async () => {
  const { assistant, snapshot, record, raw } = legacyFixture();
  const { message } = assistant.data;
  message.content = [...text('left'), { type: 'reasoning', text: 'private' }, ...text('rght')];
  const frames = message.content.flatMap((block, index) => [
    raw({ type: 'block-start', index, blockType: block.type }),
    raw({ type: block.type === 'text' ? 'text-delta' : 'reasoning-delta', index, text: block.text }),
    raw({ type: 'block-end', index, block }),
  ]);
  assistant.data.stream = [...frames, raw({ type: 'finish', reason: { kind: 'stop' } })];
  assert.deepEqual((await read(snapshot, { record })).eventBodies.map(body => body.text), ['left', 'rght', 'leftrght']);
  assistant.data.stream.splice(2, 1);
  assert.equal((await read(snapshot, { record })).eventBodies, undefined);
});

test('historical redaction spans chunk boundaries and limits the bytes returned', async () => {
  const { snapshot, record } = legacyFixture(['key is sk-', 'xyz987ghi']);
  const result = await read(snapshot, { record });
  assert.deepEqual(result.eventBodies, [{ eventIndex: 3, spanId: 's2', operation: 'snapshot', text: 'key is [redacted]' }]);
  const long = legacyFixture(['前'.repeat(1500), '后'.repeat(1300)]);
  const { eventBodies } = await read(long.snapshot, { record: long.record });
  assert.deepEqual(eventBodies.map(b => [b.eventIndex, b.operation, b.truncated]), [[1, 'append', true], [3, 'snapshot', true]]);
  assert.ok(eventBodies.every(body => Buffer.byteLength(body.text) <= 4096));
});
