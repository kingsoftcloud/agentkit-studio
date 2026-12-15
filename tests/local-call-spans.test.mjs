import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { createStudioObservability } from '../src/studio-observability.mjs';
import { createRuntimeBridge } from '../src/host/runtime-bridge.mjs';
import { routeDshRuntime } from '../src/providers/dsh-runtime.mjs';
import { createDshTurnObservation, dshTurnTraceId } from '../src/host/services/dsh-turn-observation.mjs';
import { projectTraceConversation } from '../src/host/services/local-trace-conversation.mjs';
import { localCallTree } from '../src/client/components/local-call-tree.mjs';

const agentId = 'ar-local-1234567890123456';
const session = { id: 'local-session', agentPreset: 'agentkit-studio-agent-' + agentId + '-r1', append() {} };
const traceId = dshTurnTraceId(session.id, 0);
const trace = { traceId, agentId, sessionId: session.id, executionLocation: 'local',
  spans: [{ name: 'run', spanId: 'root' }, { name: 'turn.input', parentSpanId: 'root' }] };
const text = text => ({ type: 'text', text });
const reply = (content, step) => ({ step, message: { role: 'assistant', source: { model: 'test-model' }, content },
  usage: { inputTokens: 11, outputTokens: 4 } });
const result = (callId, value, isError) => ({ step: 1, message: { source: { callId }, content: [text(value)], isError } });
const events = [
  ['turn/start'], ['step/start', { step: 1 }],
  ['user/message', { role: 'user', content: [text('question')] }],
  ['assistant/attempt', { step: 1 }],
  ['assistant/message', reply([{ type: 'reasoning', text: 'hidden' }, { type: 'tool-call', name: 'search' }], 1)],
  ['tool/call', { step: 1, name: 'search', callId: 'a', arguments: '{"token":"secret"}' }],
  ['tool/call', { step: 1, name: 'search', callId: 'b', arguments: 'query' }],
  ['tool/result', result('b', 'second', true)], ['tool/result', result('a', 'first', false)],
  ['step/end', { step: 1 }], ['step/start', { step: 2 }],
  ['assistant/message', reply([text('answer')], 2)], ['step/end', { step: 2 }],
  ['turn/end', { reason: { kind: 'completed' } }],
].map(([type, data], seq) => ({ type, seq, data: { ...data, turn: 1 }, time: 1000 + seq * 10 }));

test('old DSH turns recover steps, retries, visible messages and parallel tools by id without changing the log', () => {
  const conversation = projectTraceConversation(trace, { session, events });
  const tree = localCallTree(trace, conversation);
  assert.deepEqual(tree.spans.map(s => s.kind), ['AGENT', 'STEP', 'LLM', 'LLM', 'TOOL', 'TOOL', 'STEP', 'LLM']);
  const [, step, retry, llm, a, b, , final] = tree.spans;
  assert.equal(retry.status, '未提交');
  assert.equal(llm.attributes.timing, 'step');
  assert.equal(llm.inputs[0].text, 'question');
  assert.equal(llm.outputs[0].text, 'search');
  assert.equal(a.parentSpanId, step.spanId);
  assert.equal(a.outputs[0].text, 'first');
  assert.equal(b.outputs[0].text, 'second');
  assert.equal(b.status, 'ERROR');
  assert.equal(Date.parse(a.endedAt) - Date.parse(a.startedAt), 30);
  assert.deepEqual(final.inputs.map(m => m.text), ['second', 'first']);
  assert.equal(final.outputs[0].text, 'answer');
  assert.doesNotMatch(JSON.stringify(tree), /hidden|secret/);
  assert.equal(trace.spans.length, 2);
  assert.equal(localCallTree(trace, { ...conversation, agentId: 'wrong' }), trace);
  assert.equal(localCallTree(trace, null), trace);
  const cloud = { ...trace, executionLocation: 'cloud' };
  assert.equal(localCallTree(cloud, conversation), cloud);
});

test('local provider lifetime persists independently of step timing and chat-only bodies', async t => {
  const storeDir = await mkdtemp(join(tmpdir(), 'studio-call-'));
  const bridge = createRuntimeBridge();
  t.after(async () => { await bridge.close(); await rm(storeDir, { recursive: true, force: true }); });
  const observability = createStudioObservability({ storeDir });
  const turnObservation = createDshTurnObservation({ observability });
  bridge.bindRoute(session.id, { agentId, runtime: 'dsh-native', local: true });
  let now = 0;
  t.mock.method(Date, 'now', () => now);
  for (const event of events) {
    now = event.time;
    if (event.type.startsWith('assistant/')) {
      now -= 8;
      const frames = routeDshRuntime({ sessionId: session.id, provider: 'ksxc' }, async function* () {
        now += 6;
        yield { type: 'finish', reason: { kind: event.type === 'assistant/attempt' ? 'error' : 'stop' } };
      }, bridge, () => true, { turnObservation });
      for await (const frame of frames) assert.equal(frame.type, 'finish');
    }
    turnObservation.onSessionEvent(session, event);
  }
  await turnObservation.flush();
  const saved = await observability.get(traceId);
  assert.equal(saved.spans.length, 8);
  assert.equal(saved.spans[2].status, 'ERROR');
  assert.equal(saved.spans[3].durationMs, 6);
  assert.equal(saved.spans[3].attributes.timing, 'request');
  assert.equal(saved.totalTokens, 30);
  assert.doesNotMatch(JSON.stringify(saved), /secret|hidden|second|query/);
  const restored = localCallTree(saved, projectTraceConversation(saved, { session, events }));
  assert.equal(restored.spans[3].inputs[0].text, 'question');
  assert.equal(restored.spans[3].durationMs, 6);
  assert.equal(restored.spans[3].events[0].event_type, 'model.usage');
  assert.equal(restored.spans[5].events.length, 2);
  assert.equal(restored.spans[5].outputs[0].text, 'second');
});

test('a snapshot-only local Trace keeps its exchange without inventing a model or mixing turns', () => {
  const archived = { ...trace, events: [
    { event_type: 'turn.input', payload: { operation: 'input', text: 'question' } },
    { event_type: 'turn.text', payload: { operation: 'snapshot', text: 'reply' } },
    { event_type: 'turn.input', session_id: 'other', payload: { operation: 'input', text: 'other question' } },
  ] };
  const { spans } = localCallTree(archived, null);
  assert.equal(spans.length, 1);
  assert.equal(spans[0].exchange.replies[0].text, 'reply');
  assert.deepEqual(spans[0].exchange.inputs.map(i => i.text), ['question']);
});

test('unanswered tools have no fabricated duration and other turns cannot supply a reply', () => {
  const subset = events.filter(e => e.seq !== 8);
  const other = { ...events[8], data: { ...events[8].data, turn: 2 } };
  const conversation = projectTraceConversation(trace, { session, events: [...subset.slice(0, 8), other, ...subset.slice(8)] });
  const tool = conversation.calls.find(s => s.attributes.callId === 'a');
  assert.equal(tool.endedAt, undefined);
  assert.equal(tool.outputs, undefined);
  assert.equal(tool.status, 'UNSET');
});
