import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLocalTraceEvents, eventsForSpan, eventTokenUsage } from '../src/client/components/local-trace-event-data.mjs';

test('unsequenced point spans match only a unique projection in the same session and run', () => {
  const event = { event_type: 'tool.started', run_id: 'r', session_id: 's', at: 123, payload: { name: 'lookup', callId: 'b' } };
  const span = { kind: 'INTERNAL', name: 'tool.started', startedAt: 123, endedAt: 123, attributes: { seq: 0, ...event.payload } };
  const trace = { runId: 'r', sessionId: 's', events: [
    { ...event, payload: { ...event.payload, callId: 'a' } }, event, { ...event, run_id: 'other' }, { ...event, session_id: 'other' },
  ] };
  assert.deepEqual(eventsForSpan(trace, span), [event]);
  assert.deepEqual(eventsForSpan(trace, { ...span, endedAt: 124 }), []);
  trace.events.push({ ...event });
  assert.deepEqual(eventsForSpan(trace, span), []);
  assert.deepEqual(eventsForSpan(trace, { ...span, eventIndex: 1 }), [event]);
  assert.deepEqual(eventsForSpan(trace, { ...span, eventIndex: 2 }), []);
});

test('legacy events attach verified session text by original index even with identical lengths and timestamps', () => {
  const events = [2, 2, 4].map(chars => ({ event_type: 'turn.text', at: 1, payload: { chars } }));
  const trace = { traceId: 'trace', agentId: 'agent', events, spans: [{ events }] };
  const conversation = { traceId: 'trace', agentId: 'agent', turn: 1, eventBodies: ['ab', 'cd', 'abcd'].map((text, index) => ({
    eventIndex: index, operation: index === 2 ? 'snapshot' : 'append', text,
  })) };
  const [group, spanEvents] = buildLocalTraceEvents(trace, conversation);
  assert.deepEqual(group.events.map(e => e.sessionBody.text), ['ab', 'cd', 'abcd']);
  assert.equal(group.summary, '2 个输出片段 · 1 条完整回复');
  assert.ok(spanEvents.events.every(e => !e.sessionBody));
  assert.ok(buildLocalTraceEvents(trace, { ...conversation, traceId: 'other' })[0].events.every(e => !e.sessionBody));
  assert.ok(events.every(e => !Object.hasOwn(e.payload, 'text')));
});

test('captured deltas form a group and the settled snapshot remains individually selectable', () => {
  const events = [
    { operation: 'append', text: 'a' }, { operation: 'append', text: 'b' }, { operation: 'snapshot', text: 'ab' },
  ].map(payload => ({ event_type: 'turn.text', payload }));
  const groups = buildLocalTraceEvents({ events });
  assert.deepEqual(groups.map(g => [g.label, g.events.length]), [['输出片段', 2], ['输出快照', 1]]);
});

test('consecutive output records retain their lengths and never add streaming deltas to final snapshots', () => {
  const types = ['run.started', 'turn.input', 'turn.text', 'turn.text', 'turn.text', 'model.usage', 'run.completed'];
  const trace = { events: types.map((event_type, i) => ({ event_type, at: [0, 55, 1236, 1236, 1236, 1237, 1237][i],
    payload: { chars: [undefined, 62, 11, 11, 22][i] } })) };
  const groups = buildLocalTraceEvents(trace);
  assert.deepEqual(groups.map(group => group.events.length), [1, 1, 3, 1, 1]);
  assert.equal(groups[1].summary, '62 字符');
  assert.match(groups[2].summary, /11、11、22/);
  assert.doesNotMatch(groups[2].summary, /44/);
  assert.deepEqual(groups.flatMap(g => g.events.map(e => e.raw)), trace.events);
});

test('sorts older trace and span events by recorded time, stably orders ties, and shows untimed events last', () => {
  const trace = { events: [], event: ['legacy', { type: 'run.started', timestamp: '1970-01-01T00:00:00.002Z' }],
    spans: [{ name: 'shell', spanId: 's', events: [
      { name: 'tool.completed', timeUnixNano: '1000000', attributes: [{ key: 'status', value: { stringValue: 'failed' } },
        { key: 'name', value: { stringValue: 'lookup' } }] }, { name: 'other', time: 2 },
    ] }] };
  const groups = buildLocalTraceEvents(trace);
  assert.deepEqual(groups.map(g => g.type), ['tool.completed', 'run.started', 'other', 'legacy']);
  assert.deepEqual(groups.map(g => g.events[0].time), [1, 2, 2, null]);
  assert.equal(groups[0].failed, true);
  assert.equal(groups[0].label, '工具调用失败');
  assert.equal(groups[0].summary, 'lookup');
  assert.equal(groups[0].events[0].source, 'shell');
});

test('does not merge across contexts, failures, or intervening events', () => {
  const text = (attr = {}) => ({ type: 'turn.text', ...attr });
  const trace = { events: [text({ spanId: 's1' }), text({ spanId: 's2' }), text({ turn_id: 0 }), text({ turn_id: 1 }),
    text({ payload: { status: 'failed' } }), text({}), { type: 'model.usage' }, text({})],
    spans: [{ spanId: 's1', name: 'same name', events: [text(), text()] },
      { spanId: 's2', name: 'same name', events: [text()] }] };
  const groups = buildLocalTraceEvents(trace);
  assert.deepEqual(groups.map(g => g.events.length), [1, 1, 1, 1, 1, 1, 1, 1, 2, 1]);
  assert.deepEqual(groups.filter(g => g.failed).map(g => g.type), ['turn.text']);
  assert.equal(new Set(groups.flatMap(g => g.events.map(e => e.key))).size, 11);
  const scoped = [{ span_id: 'a' }, { span_id: 'b' }, { run_id: 'r1' }, { run_id: 'r2' }];
  assert.equal(buildLocalTraceEvents({ events: scoped.map(payload => text({ payload })) }).length, scoped.length);
});

test('shows only measured per-event usage, preserving reported zeros and unknown components', () => {
  assert.deepEqual(eventTokenUsage({ tokenUsage: { input_tokens: 20, output_tokens: 0 } }), { input: 20, output: 0, total: 20 });
  assert.deepEqual(eventTokenUsage({ usage: { prompt_tokens: '0', completion_tokens: '5' } }), { input: 0, output: 5, total: 5 });
  assert.deepEqual(eventTokenUsage({ usage: { inputTokens: null, outputTokens: 4, totalTokens: 10 } }), { input: null, output: 4, total: 10 });
  assert.deepEqual(eventTokenUsage({ usage: { inputTokens: -5, outputTokens: '' } }), { input: null, output: null, total: null });
  assert.deepEqual(eventTokenUsage({}), { input: null, output: null, total: null });
  const frame = { type: 'model.usage', payload: { usage: { inputTokens: 20, outputTokens: 4 } } };
  assert.deepEqual(buildLocalTraceEvents({ events: [frame, frame] }).map(g => g.events.length), [1, 1]);
});

test('uses measured request fields, keeps unknown event payloads, and distinguishes cancellations from errors', () => {
  const events = [{ type: 'model.request', payload: { model: 'local-model', requestChars: 1200, toolCount: 0 } },
    { type: 'resource.checked' }, { type: 'run.canceled' }, { type: 'exception' }, { type: 'raw', data: { x: false } }];
  const groups = buildLocalTraceEvents({ events });
  assert.match(groups[0].summary, /local-model.*1,200 字符.*0 个工具/);
  assert.deepEqual(groups.map(g => g.failed), [false, false, false, true, false]);
  assert.deepEqual(groups[4].events[0].payload, { x: false });
});

test('reasoning aggregates by model sequence, counts the snapshot once and rejects mismatched origins', () => {
  const summary = (sourceSeq, text) => ({ kind: 'LLM', sourceSeq, attributes: { step: 1 }, reasoning: { text, chars: text.length } });
  const calls = [summary(7, 'first'), summary(8, 'other')];
  const trace = { traceId: 'dsh_test', agentId: 'local', sessionId: 'session', executionLocation: 'local' };
  const conversation = { ...trace, turn: 1, calls };
  const groups = (payloads, session = conversation) => buildLocalTraceEvents({ ...trace, events: payloads.map((payload, at) =>
    ({ at, event_type: 'turn.reasoning', payload })) }, session);
  const stream = [{ operation: 'append', chars: 2 }, { operation: 'append', chars: 3 }, { operation: 'snapshot', chars: 5 }];
  const items = groups([...stream.map(p => ({ ...p, sourceSeq: 7 })), { chars: 5, sourceSeq: 8 }]);
  assert.deepEqual(items.map(g => g.reasoning.text), ['first', 'other']);
  assert.equal(items[0].summary, '5 字符 · 2 ms');
  assert.equal(groups(stream.slice(0, 2))[0].summary, '5 字符 · 1 ms');
  assert.equal(groups(stream)[0].reasoning, undefined);
  for (const mismatch of [{ sourceSeq: 9 }, { turn: 2 }, { step: 2 }, { sessionId: 'else' }, { runId: 'else' }, { model: 'unknown' }]) {
    assert.equal(groups([{ chars: 5, sourceSeq: 7, ...mismatch }])[0].reasoning, undefined);
  }
  const single = { ...conversation, calls: calls.slice(0, 1) };
  const legacy = [{ chars: 2 }, { chars: 3 }, { chars: 5 }];
  assert.equal(groups(legacy, single)[0].reasoning.text, 'first');
  assert.equal(groups([{ chars: 3 }], single)[0].reasoning, undefined);
  assert.equal(groups(legacy, { ...single, turn: null })[0].reasoning, undefined);
  assert.deepEqual(groups([]).map(g => g.reasoning.text), ['first', 'other']);
  assert.equal(groups([{ chars: 5, sourceSeq: 7 }], { ...single, traceId: 'other' })[0].reasoning, undefined);
});
