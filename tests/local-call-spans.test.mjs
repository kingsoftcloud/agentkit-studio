import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { createStudioObservability } from '../src/studio-observability.mjs';
import { DshPresetAdmission } from '../src/agent-preset-admission.mjs';
import { createRuntimeBridge } from '../src/host/runtime-bridge.mjs';
import { routeDshRuntime } from '../src/providers/dsh-runtime.mjs';
import { createDshTurnObservation, dshTurnTraceId } from '../src/host/services/dsh-turn-observation.mjs';
import { projectTraceConversation } from '../src/host/services/local-trace-conversation.mjs';
import { localCallTree } from '../src/client/components/local-call-tree.mjs';
import { buildLocalTraceEvents, findToolCall } from '../src/client/components/local-trace-event-data.mjs';
import { createLocalCallSpans } from '../src/host/services/local-call-spans.mjs';
import { CODEX_TOOL_EVENT } from '../src/providers/codex-tool-events.mjs';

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
  ['assistant/message', reply([{ type: 'reasoning', text: 'hidden' }, { type: 'tool-call', name: 'search', id: 'a' },
    { type: 'tool-call', name: 'search', id: 'call_b|fc_item' }], 1)],
  ['tool/call', { step: 1, name: 'search', callId: 'a', arguments: '{"token":"secret"}' }],
  ['tool/call', { step: 1, name: 'search', callId: 'call_b|fc_item', arguments: 'query' }],
  ['tool/result', result('call_b|fc_item', 'second', true)], ['tool/result', result('a', 'first', false)],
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
  assert.equal(llm.outputs[0].toolCallId, 'a');
  assert.equal(llm.outputs[1].toolCallId, b.attributes.callId);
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

test('bound local turns are visible before the first chunk and settle under the same Trace ID', async t => {
  const storeDir = await mkdtemp(join(tmpdir(), 'studio-running-'));
  const bridge = createRuntimeBridge();
  t.after(async () => { await bridge.close(); await rm(storeDir, { recursive: true, force: true }); });
  const observability = createStudioObservability({ storeDir });
  const turnObservation = createDshTurnObservation({ observability });
  const scope = { agentId, executionLocation: 'local', retained: true };
  const list = async (extra = {}) => (await observability.list({ ...scope, ...extra })).items;
  bridge.bindRoute(session.id, { agentId, runtime: 'dsh-native', local: true });
  const started = Date.now() - 2000;
  turnObservation.onSessionEvent(session, { ...events[0], time: started });
  turnObservation.onSessionEvent(session, { ...events[2], time: started + 1 });
  assert.deepEqual(await list(), []);
  const frames = routeDshRuntime({ sessionId: session.id, provider: 'ksxc' }, async function* () {
    const [row] = await list({ query: traceId });
    assert.ok(row);
    assert.equal(row.traceId, traceId);
    assert.equal(row.sessionId, session.id);
    assert.equal(row.status, 'running');
    assert.equal(row.completedAt, null);
    assert.ok(row.durationMs >= 2000);
    assert.equal(row.totalTokens, null);
    const live = await observability.get(traceId);
    assert.equal(live.provenance.localConversationUnavailable, true);
    assert.doesNotMatch(JSON.stringify(live), /question/);
    assert.equal(await observability.getOtlp(traceId), null);
    assert.deepEqual(await list({ agentId: 'other' }), []);
    assert.deepEqual(await list({ executionLocation: 'cloud' }), []);
    assert.deepEqual(await list({ sessionId: 'other' }), []);
    assert.deepEqual((await createStudioObservability({ storeDir }).list(scope)).items, []);
    const overview = await observability.overview(scope);
    assert.equal(overview.totalRuns, 1);
    assert.equal(overview.successRate, null);
    assert.equal(overview.avgDurationMs, null);
    yield { type: 'finish', reason: { kind: 'tool-calls' } };
  }, bridge, () => true, { turnObservation });
  for await (const frame of frames) assert.equal(frame.type, 'finish');
  turnObservation.forRequest(session.id, bridge.getRoute(session.id));
  assert.equal((await list()).length, 1);
  turnObservation.onSessionEvent(session, { type: 'turn/end', seq: 3, time: started + 2200, data: { turn: 1, reason: { kind: 'aborted' } } });
  assert.deepEqual((await list()).map(row => row.traceId), [traceId]);
  await turnObservation.flush();
  assert.deepEqual((await list()).map(row => [row.traceId, row.status, row.durationMs]), [[traceId, 'canceled', 2200]]);
  assert.equal((await observability.get(traceId)).events.at(-1).event_type, 'run.canceled');
});

test('running Trace summaries follow native binding, replacement and disposal', async t => {
  const storeDir = await mkdtemp(join(tmpdir(), 'studio-running-'));
  t.after(() => rm(storeDir, { recursive: true, force: true }));
  const observability = createStudioObservability({ storeDir });
  const observer = createDshTurnObservation({ observability, nativeAgentIdForSession: () => agentId });
  const list = async () => (await observability.list({ agentId, executionLocation: 'local' })).items.map(row => row.traceId);
  const begin = seq => {
    observer.onSessionEvent(session, { ...events[0], seq, time: Date.now() });
    observer.forRequest(session.id);
  };
  begin(0);
  assert.deepEqual(await list(), [traceId]);
  begin(4);
  assert.deepEqual(await list(), [dshTurnTraceId(session.id, 4)]);
  observer.forRequest(session.id, { local: true, agentId: 'other' });
  assert.deepEqual(await list(), []);
  begin(8);
  observer.release(session);
  assert.deepEqual(await list(), []);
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

test('a long DSH turn keeps paired tools and measures usage beyond the retained detail', async t => {
  const storeDir = await mkdtemp(join(tmpdir(), 'studio-long-turn-'));
  t.after(() => rm(storeDir, { recursive: true, force: true }));
  const observability = createStudioObservability({ storeDir });
  const observer = createDshTurnObservation({ observability });
  let seq = 0;
  const emit = (type, data = {}) => observer.onSessionEvent(session,
    { type, data: { turn: 1, ...data }, seq: seq++, time: Date.now() });
  emit('turn/start');
  const handle = observer.forRequest(session.id);
  handle.local();
  const usage = { inputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 1, outputTokens: 4 };
  for (let step = 1; step <= 300; step++) {
    const callId = 'call_shared|fc_' + step;
    emit('step/start', { step });
    emit('assistant/message', { step, usage });
    emit('tool/call', { step, callId, name: 'read', arguments: 'private-argument' });
    emit('tool/result', { ...result(callId, 'private-output', step === 299), step });
    emit('step/end', { step });
  }
  for (let step = 301; step <= 1500; step++) emit('assistant/message', { step, usage });
  await handle.syncTrace({ events: [{ event_type: 'model.usage', payload: { usage } }] });
  emit('turn/end', { reason: { kind: 'completed' } });
  await observer.flush();
  const saved = await observability.get(traceId);
  const starts = saved.events.filter(e => e.event_type === 'tool.started').map(e => e.payload.callId);
  const results = saved.events.filter(e => e.event_type === 'tool.completed');
  assert.equal(new Set(starts).size, 300);
  assert.deepEqual(results.map(e => e.payload.callId), starts);
  assert.equal(results[298].payload.status, 'failed');
  assert.ok(saved.provenance.omittedEvents > 0);
  assert.equal(saved.provenance.toolCalls, 300);
  assert.equal(saved.provenance.toolResults, 300);
  assert.deepEqual(saved.tokenUsage, { inputTokens: 9000, outputTokens: 6000, totalTokens: 15000 });
  assert.equal((await observability.overview()).totalTokens, 15000);
  assert.doesNotMatch(JSON.stringify(saved), /private-argument|private-output/);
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

test('direct native presets attribute only registered local turns without changing transport', async t => {
  const storeDir = await mkdtemp(join(tmpdir(), 'studio-native-turn-'));
  const bridge = createRuntimeBridge();
  const admission = new DshPresetAdmission({
    registry: { register() {} },
    getActiveModel: () => ({ values: { modelName: 'test-model' } }),
    getAgent: () => ({ metadata: { id: agentId, local: true, revision: 1 },
      spec: { runtime: { type: 'dsh-native' }, bindings: { modelProfileId: 'test-model' } } }),
  });
  t.after(async () => { await admission.dispose(); await bridge.close(); await rm(storeDir, { recursive: true, force: true }); });
  const preset = await admission.ensure(agentId);
  assert.equal(preset.mode, 'dsh-native');
  const observability = createStudioObservability({ storeDir });
  const turnObservation = createDshTurnObservation({ observability,
    nativeAgentIdForSession: current => admission.nativeAgentId(current.agentPreset) });
  async function run(id) {
    const current = { ...session, id, agentPreset: preset.presetId };
    for (const event of events) {
      if (event.type === 'assistant/message') {
        const frames = routeDshRuntime({ sessionId: id }, async function* () {
          yield { type: 'finish', reason: { kind: 'stop' } };
        }, bridge, () => true, { turnObservation });
        for await (const frame of frames) assert.equal(frame.type, 'finish');
      }
      turnObservation.onSessionEvent(current, { ...event, time: Date.now() });
    }
    await turnObservation.flush();
    return observability.get(dshTurnTraceId(id, 0));
  }
  const saved = await run('bound-session');
  assert.equal(saved.agentId, agentId);
  assert.deepEqual(saved.events.filter(e => e.event_type.startsWith('turn.')).map(e => e.payload.text), ['question', 'answer']);
  assert.ok(saved.spans.some(span => span.kind === 'LLM'));
  await admission.releaseAgent(agentId, { local: true, revision: 1 });
  const unbound = await run('retired-session');
  assert.equal(unbound.provenance.localConversationUnavailable, true);
  assert.doesNotMatch(JSON.stringify(unbound), /question|answer/);
});

test('only opted-in local history returns public summaries scoped to the committed model call', () => {
  const history = structuredClone(events);
  const reasoning = text => ({ type: 'reasoning', text });
  for (const event of history.filter(e => e.type === 'assistant/message')) {
    event.data.message.source.kind = 'model';
    event.data.message.content = event.data.message.content.filter(b => b.type !== 'reasoning');
    event.data.message.content.unshift(reasoning(event.data.step === 1
      ? '<signature>private-signature</signature>\nlookup' : 'finished Bearer secret-credential'),
      { ...reasoning('private-block'), hidden: true }, { ...reasoning('internal-block'), internal: true },
      { type: 'redacted_reasoning', text: 'redacted-block' });
  }
  history[3].data.message = { role: 'assistant', source: { kind: 'model' }, content: [reasoning('retry-body')] };
  history.push({ type: 'turn/start', seq: 20, data: { turn: 2 } },
    { ...history[11], seq: 21, data: { ...history[11].data, turn: 2 } });
  const snapshot = { session, events: history };
  const excluded = /lookup|finished|secret-credential|private-signature|private-block|internal-block|redacted-block|retry-body/;
  assert.doesNotMatch(JSON.stringify(projectTraceConversation(trace, snapshot)), excluded);
  const conversation = projectTraceConversation(trace, snapshot, undefined, true);
  const tree = localCallTree(trace, conversation);
  const [retry, first, final] = tree.spans.filter(s => s.kind === 'LLM');
  assert.equal(retry.reasoning, undefined);
  assert.equal(first.reasoning.text, 'lookup');
  assert.match(final.reasoning.text, /^finished /);
  assert.doesNotMatch(JSON.stringify(tree), /secret-credential|private-signature|private-block|internal-block|redacted-block|retry-body/);
  assert.ok(tree.spans.filter(s => s.kind !== 'LLM').every(s => !s.reasoning));
  assert.ok(!projectTraceConversation(trace, { ...snapshot, session: { ...session, id: 'other' } }, undefined, true).calls);
  history[11].data.interrupted = true;
  assert.equal(projectTraceConversation(trace, snapshot, undefined, true).calls.at(-1).reasoning, undefined);
});

test('native and streamed calls persist references, never reasoning text or duplicate snapshots', async () => {
  let trace;
  const observer = createDshTurnObservation({ observability: { syncTrace(value) { trace = value; } } });
  let seq = 0;
  const emit = (type, data = {}) => observer.onSessionEvent(session,
    { type, seq: seq++, time: 1000 + seq, data: { turn: 1, ...data } });
  emit('turn/start');
  for (const step of [1, 2]) {
    emit('step/start', { step });
    const handle = observer.forRequest(session.id, { local: true, agentId });
    handle.local();
    if (step === 1) await handle.syncTrace({ events: ['append', 'snapshot'].map(operation => ({
      event_type: 'turn.reasoning', at: new Date(1002).toISOString(), payload: { chars: 6, operation, text: 'unsafe' },
    })) });
    emit('assistant/message', { step, message: { role: 'assistant', source: { kind: 'model' },
      content: [{ type: 'reasoning', text: 'public' }, text('answer')] } });
    emit('step/end', { step });
  }
  emit('turn/end', { reason: { kind: 'completed' } });
  await observer.flush();
  const parts = trace.events.filter(event => event.event_type === 'turn.reasoning');
  assert.deepEqual(parts.map(({ payload }) => [payload.sourceSeq, payload.step, payload.operation]),
    [[2, 1, 'append'], [2, 1, 'snapshot'], [5, 2, 'snapshot']]);
  assert.doesNotMatch(JSON.stringify(trace), /unsafe|public/);
});

// Two dependent commands with identical names. Their UI cards are committed
// in reverse order, after the model has finished generating the final reply.
function commandHistory(legacy = false) {
  const history = events.slice(0, 3);
  function emit(type, time, data) { history.push({ type, time, data, seq: history.length }); }
  function tool(callId, modelIndex, time, itemTime, result) {
    emit(CODEX_TOOL_EVENT, time, {
      callId, name: 'codex/command', phase: result ? 'completed' : 'started',
      arguments: 'read-' + callId,
      ...(result && { content: [text(result), text('{"status":"completed","durationMs":5}')] }),
      ...(!legacy && { modelIndex, itemTime, turnStartedAt: 1030 }),
    });
  }
  tool('one', 1, 1100, 1099);
  tool('two', 2, 1200, 1199);
  tool('two', 2, 1301, 1204, 'parcel');
  tool('one', 1, 1302, 1104, 'order');
  const usage = (time, inputTokens, outputTokens) => ({ time, chunk: { type: 'usage', usage: { inputTokens, outputTokens } } });
  const block = (time, index, blockType) => ({ time, chunk: { type: 'block-start', index, blockType } });
  emit('assistant/message', 1310, { step: 1, turn: 1,
    message: { role: 'assistant', source: { kind: 'model', model: 'test-model' }, content: [
      { type: 'reasoning', text: 'public-one' }, { type: 'reasoning', text: 'hidden-two', hidden: true },
      { type: 'reasoning', text: 'public-three' }, text('done'),
    ] },
    stream: [block(1050, 0, 'reasoning'), usage(1110, 10, 2),
      block(1150, 1, 'reasoning'), usage(1210, 22, 5), block(1250, 2, 'reasoning'),
      block(1290, 3, 'text'), usage(1300, 35, 9)],
    usage: { inputTokens: 35, outputTokens: 9 },
  });
  emit('step/end', 1320, { step: 1, turn: 1 });
  emit('turn/end', 1330, { turn: 1, reason: { kind: 'completed' } });
  return history;
}

for (const legacy of [true, false]) test('Codex tool turns match model inputs, visible summaries and outputs ' +
  (legacy ? 'on archived aggregate traces' : 'using item clocks'), () => {
  const events = commandHistory(legacy);
  const calls = createLocalCallSpans(traceId);
  for (const e of events) if (!legacy || e.type !== CODEX_TOOL_EVENT) calls.observe(e);
  const stored = { ...trace, spans: [trace.spans[0], ...calls.result()],
    events: events.filter(e => e.type === CODEX_TOOL_EVENT).map(({ data, time }) => ({
      event_type: 'tool.' + data.phase, at: new Date(time).toISOString(),
      payload: { name: data.name, ...(!legacy && { callId: data.callId }) },
    })) };
  const before = JSON.stringify(stored);
  assert.doesNotMatch(before, /read-one|parcel|public-one|hidden-two|public-three/);
  assert.doesNotMatch(JSON.stringify(projectTraceConversation(stored, { session, events })), /public-one|hidden-two|public-three/);
  const conversation = projectTraceConversation(stored, { session, events }, undefined, true);
  const tree = localCallTree(stored, conversation);
  assert.deepEqual(tree.spans.map(s => s.kind), ['AGENT', 'STEP', 'LLM', 'TOOL', 'LLM', 'TOOL', 'LLM']);
  const models = tree.spans.filter(s => s.kind === 'LLM');
  const tools = tree.spans.filter(s => s.kind === 'TOOL');
  assert.deepEqual(models.map(s => s.inputs[0].text), ['question', ...tools.map(s => s.outputs[0].text)]);
  assert.deepEqual(models.map(s => s.outputs[0].toolCallId ?? s.outputs[0].text), ['one', 'two', 'done']);
  assert.deepEqual(models.map(s => s.reasoning?.text), ['public-one', undefined, 'public-three']);
  assert.deepEqual(models.map(s => [s.attributes.inputTokens, s.attributes.outputTokens]), [[10, 2], [12, 3], [13, 4]]);
  assert.deepEqual(models.map(s => Date.parse(s.endedAt) - Date.parse(s.startedAt)), legacy ? [90, 90, 90] : [69, 89, 90]);
  const groups = buildLocalTraceEvents(stored, conversation);
  assert.deepEqual(groups.filter(g => g.reasoning).map(g => g.reasoning.text), ['public-one', 'public-three']);
  const toolEvents = groups.filter(g => g.type.startsWith('tool.'));
  assert.equal(toolEvents.length, 4);
  for (const { events: [event] } of toolEvents) {
    const tool = findToolCall(conversation, { ...event.payload, event, trace: stored });
    assert.equal(tool.inputs[0].text, 'read-' + event.payload.callId);
    assert.ok(tool.outputs[0].text.startsWith(event.payload.callId === 'one' ? 'order' : 'parcel'));
    assert.equal(Date.parse(tool.endedAt) - Date.parse(tool.startedAt), 5);
  }
  assert.equal(JSON.stringify(stored), before);
});

test('invalid model ownership never splices multiple generations or associates another turn', () => {
  for (const invalidate of [
    h => h[4].data.modelIndex = 1,
    h => h[7].data.stream[2].chunk.index = 0,
    h => h[7].data.usage.inputTokens++,
    h => h[6].data.turn = 2,
    h => h[6].data.callId = 'unknown',
  ]) {
    const events = commandHistory();
    invalidate(events);
    const { calls } = projectTraceConversation(trace, { session, events }, undefined, true);
    assert.equal(calls.filter(c => c.kind === 'LLM').length, 1);
    assert.doesNotMatch(JSON.stringify(calls), /hidden-two/);
  }
});
