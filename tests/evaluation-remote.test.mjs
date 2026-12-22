import test from 'node:test';
import assert from 'node:assert/strict';
import { createHostRemote } from '../src/client/remote/host-client.mjs';
import { createStudioHostRemote } from '../src/host-remote.mjs';
import { createEvaluationRoutes } from '../src/host/routes/evaluations.mjs';
import { dshTurnTraceId } from '../src/host/services/dsh-turn-observation.mjs';
import { readEvaluationCaseTrace } from '../src/host/services/evaluation-case-trace.mjs';
test('a real FormData file reaches the Host as its content and filename', async () => {
  let sent;
  const remote = createHostRemote({ rpc: { call: async (_channel, endpoint, payload) => { sent = { endpoint, payload }; return { ok: true, value: { id: 'evalset-test' } }; } } }, { window: { location: { origin: 'http://localhost', hash: '' } } });
  const form = new FormData(); form.append('file', new Blob(['cases:\n - input: test']), 'acceptance.yaml');
  const result = await remote.importEvaluationFile(form);
  assert.deepEqual(sent, { endpoint: 'evaluations/import', payload: { content: 'cases:\n - input: test', fileName: 'acceptance.yaml' } });
  assert.equal(result.id, 'evalset-test');
});

test('the workbench requests evaluation summaries from the Host for its own Agent', async () => {
  const calls = [];
  const remote = createHostRemote({ rpc: { call: async (_channel, endpoint, payload) => {
    calls.push({ endpoint, payload }); return { ok: true, value: { items: [] } };
  } } }, { window: { location: { origin: 'http://localhost', hash: '' } } });
  await remote.evaluationRuns(new URLSearchParams({ agentId: 'a&b', view: 'summary' }).toString());
  assert.deepEqual(calls, [{ endpoint: 'evaluations/list', payload: { agentId: 'a&b', view: 'summary' } }]);
});

test('run pagination preserves query values and cancellation through desktop IPC and both REST clients', async () => {
  const params = { agentId: 'a&b', page: '2', pageSize: '20', q: '已完成 + x', order: 'asc', status: 'succeeded' };
  const query = new URLSearchParams(params).toString(), signal = new AbortController().signal;
  const expected = { items: [{ id: 'run' }], total: 22, page: 2, pageSize: 20,
    stats: { total: 24, thisWeek: 3, active: 2, failed: 0 }, statuses: ['running', 'succeeded'] };
  const route = createEvaluationRoutes({ studioEvaluationPromise: { async listRuns(actual, requestSignal) {
    assert.deepEqual(actual, params); assert.equal(requestSignal, signal); return expected;
  } } });
  const ipc = createHostRemote({ rpc: { call(_channel, endpoint, payload, requestSignal) {
    assert.equal(endpoint, 'evaluations/list'); return route(endpoint, payload, requestSignal);
  } } }, { window: { location: { hash: '' } } });
  assert.deepEqual(await ipc.evaluationRuns(query, signal), expected);
  const fetchImpl = async (url, { signal: requestSignal }) => {
    const target = new URL(url, 'http://localhost');
    assert.equal(target.pathname, '/api/v1/evaluation-runs');
    assert.deepEqual(Object.fromEntries(target.searchParams), params);
    assert.equal(requestSignal, signal);
    return Response.json(expected);
  };
  const web = createHostRemote(null, { window: { location: { hash: '' }, fetch: fetchImpl } });
  const rest = createStudioHostRemote({ fetchImpl });
  for (const remote of [web, rest]) assert.deepEqual(await remote.evaluationRuns(query, signal), expected);
});

test('full case output is read only on request through the local Host, scoped by run, position and Agent', async () => {
  const selected = { runId: 'eval_one', agentId: 'ar-local-0123456789abcdef', caseIndex: 1 };
  const reads = [], signal = new AbortController().signal;
  const route = createEvaluationRoutes({ studioEvaluationPromise: {
    getCaseOutput(runId, caseIndex, agentId) {
      reads.push({ runId, caseIndex, agentId });
      return runId === selected.runId && caseIndex === selected.caseIndex && agentId === selected.agentId ? { output: '' } : null;
    },
  } });
  const remote = createHostRemote({ rpc: { call(channel, endpoint, payload, actualSignal) {
    assert.equal(endpoint, 'evaluations/case-output'); assert.equal(actualSignal, signal);
    return route(endpoint, payload, actualSignal);
  } } }, { window: { location: { hash: '' } } });
  assert.deepEqual(reads, []);
  assert.deepEqual(await remote.evaluationCaseOutput(selected, signal), { output: '' });
  for (const field of [{ caseIndex: 0 }, { runId: 'other' }, { agentId: 'other' }]) {
    assert.equal(await remote.evaluationCaseOutput({ ...selected, ...field }, signal), null);
  }
  assert.deepEqual(reads[0], selected);
  const result = await route('evaluations/case-output', selected, AbortSignal.abort());
  assert.equal(result.ok, false);
  assert.equal(reads.length, 4);
});

test('only the selected case of the selected Agent loads its exact local Trace, even when case IDs repeat', async () => {
  const agentId = 'ar-local-0123456789abcdef', targetId = 'build_' + 'a'.repeat(20), runId = 'eval_first';
  const sessionId = 'eval-session-one', traceId = dshTurnTraceId(sessionId, 3), reads = [], calls = [];
  const run = { id: runId, agentId, targetId, caseResults: [
    { caseId: 'same', sessionId: 'another', runId: 'dsh:another:6' },
    { caseId: 'same', sessionId, runId: 'dsh:' + sessionId + ':8' },
  ] };
  const events = [[0, 'turn/start', 1], [2, 'turn/end', 1], [3, 'turn/start', 2], [8, 'turn/end', 2],
    [10, 'turn/start', 3], [20, 'turn/end', 3]].map(([seq, type, turn]) => ({ seq, type, data: { turn } }));
  const snapshot = { session: { id: sessionId, agentPreset: 'agentkit-studio-agent-' + agentId + '-r1-' + targetId }, events };
  const trace = { agentId, traceId, sessionId, executionLocation: 'local', spans: [{ name: 'run' }] };
  const route = createEvaluationRoutes({ studioEvaluationPromise: { getRun: async id => id === runId ? run : null },
    listLocalBuildTargets: async () => [{ id: targetId, agentId }],
    studioObservabilityPromise: { get(id) { reads.push(id); return trace; } },
    ctx: { get: () => ({ async readSession(id) { calls.push(id); return snapshot; } }) } });
  const remote = createHostRemote({ rpc: { call: (_channel, endpoint, payload, signal) => route(endpoint, payload, signal) } }, { window: { location: { hash: '' } } });
  const payload = { runId, agentId, caseIndex: 1 };
  assert.deepEqual(await remote.evaluationCaseTrace(payload), trace);
  assert.deepEqual(calls, [sessionId]); assert.deepEqual(reads, [traceId]);
  // Pre-Agent run files can resolve ownership using their exact Build.
  delete run.agentId;
  assert.deepEqual(await remote.evaluationCaseTrace(payload), trace);
  const before = reads.length;
  for (const invalid of [{ ...payload, agentId: 'ar-local-ffffffffffffffff' }, { ...payload, runId: 'other' }, { ...payload, caseIndex: 7 },
    { ...payload, caseIndex: '1' }]) assert.equal(await remote.evaluationCaseTrace(invalid), null);
  snapshot.inheritedEventCount = 4;
  assert.equal(await remote.evaluationCaseTrace(payload), null);
  delete snapshot.inheritedEventCount;
  const presetSwitch = { seq: 4, type: 'agent-preset/selected', data: { agentPreset: 'unrelated' } };
  snapshot.events.splice(3, 0, presetSwitch);
  assert.equal(await remote.evaluationCaseTrace(payload), null);
  snapshot.events.splice(3, 1);
  run.caseResults[1].runId = 'dsh:' + sessionId + ':9';
  assert.equal(await remote.evaluationCaseTrace(payload), null);
  run.caseResults[1].runId = 'dsh:' + sessionId + ':8';
  assert.equal(reads.length, before);
  const sessionReads = calls.length;
  Object.assign(run.caseResults[1], { traceId, turnStartSeq: 3 });
  assert.deepEqual(await remote.evaluationCaseTrace(payload), trace);
  assert.equal(calls.length, sessionReads);
  run.caseResults[1].traceId = dshTurnTraceId(sessionId, 10);
  assert.equal(await remote.evaluationCaseTrace(payload), null);
  run.caseResults[1].traceId = traceId;
  trace.executionLocation = 'cloud';
  assert.equal(await remote.evaluationCaseTrace(payload), null);
  trace.executionLocation = 'local'; trace.agentId = 'foreign';
  assert.equal(await remote.evaluationCaseTrace(payload), null);
  assert.equal(calls.length, sessionReads);
});

test('local replay run IDs must match the Trace ID derived from the exact Session and turn', async () => {
  const agentId = 'ar-local-0123456789abcdef', sessionId = 'session-replay', runId = 'eval_replay';
  const traceId = dshTurnTraceId(sessionId, 4);
  const item = { sessionId, runId: traceId, traceId, turnStartSeq: 4 };
  const trace = { traceId, sessionId, agentId, executionLocation: 'local' };
  const reads = [];
  const read = (changes = {}, stored = trace) => readEvaluationCaseTrace({
    evaluation: { getRun: () => ({ id: runId, agentId, targetId: 'build_one', caseResults: [{ ...item, ...changes }] }) },
    observability: { get(id) { reads.push(id); return stored; } },
    sessionQuery: () => assert.fail('a replay must not infer a missing start from another turn'),
  }, { runId, agentId, caseIndex: 0 });

  assert.deepEqual(await read(), trace);
  for (const changes of [{ turnStartSeq: undefined }, { turnStartSeq: -1 }, { turnStartSeq: 5 },
    { sessionId: 'other' }, { traceId: undefined }, { runId: 'other' }, { runId: 'other', traceId: 'other' }]) {
    assert.equal(await read(changes), null);
  }
  assert.deepEqual(reads, [traceId]);
  for (const changes of [{ agentId: 'another' }, { sessionId: 'other' }, { executionLocation: 'cloud' },
    { provenance: { buildId: 'build_two' } }, { provenance: { localConversationUnavailable: true } }]) {
    assert.equal(await read({}, { ...trace, ...changes }), null);
  }
});
