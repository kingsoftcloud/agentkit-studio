import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHostRemote } from '../src/client/remote/host-client.mjs';
import { createStudioHostRemote } from '../src/host-remote.mjs';
import { createStudioEvaluation } from '../src/studio-evaluation.mjs';
import { createEvaluationRoutes } from '../src/host/routes/evaluations.mjs';
import { dshTurnTraceId } from '../src/host/services/dsh-turn-observation.mjs';
import { readEvaluationCaseTrace } from '../src/host/services/evaluation-case-trace.mjs';

async function evalsetRemote(t) {
  const storeDir = await mkdtemp(join(tmpdir(), 'studio-remote-sets-'));
  t.after(() => rm(storeDir, { recursive: true, force: true }));
  const evaluation = createStudioEvaluation({ storeDir, resolveTarget: async () => ({ agentId: 'A' }) });
  const route = createEvaluationRoutes({
    studioEvaluationPromise: Promise.resolve(evaluation),
    agentStorePromise: Promise.resolve({ get: async id => ['A', 'B'].includes(id) ? { id } : null }),
  });
  return createHostRemote({ rpc: { call: (_channel, endpoint, payload, signal) => route(endpoint, payload, signal) } },
    { window: { location: { hash: '' } } });
}

function evalsetFile(input) {
  const body = new FormData();
  body.append('file', new Blob([`name: qa\ncases:\n  - input: ${input}\n    reference_output: answer`]), 'qa.yaml');
  return body;
}

test('a real FormData file reaches the Host as its content and filename', async () => {
  let sent;
  const remote = createHostRemote({ rpc: { call: async (_channel, endpoint, payload) => { sent = { endpoint, payload }; return { ok: true, value: { id: 'evalset-test' } }; } } }, { window: { location: { origin: 'http://localhost', hash: '' } } });
  const form = new FormData(); form.append('file', new Blob(['cases:\n - input: test']), 'acceptance.yaml');
  const result = await remote.importEvaluationFile(form);
  assert.deepEqual(sent, { endpoint: 'evaluations/import', payload: { content: 'cases:\n - input: test', fileName: 'acceptance.yaml' } });
  assert.equal(result.id, 'evalset-test');
});

test('desktop evalsets keep Agent ownership, conflict details and pinned run samples through deletion', async t => {
  const remote = await evalsetRemote(t);
  const scope = { agentId: 'A' }, selected = { ...scope, evalsetId: 'qa' };
  const first = await remote.importEvaluationFile(evalsetFile('original'), scope);
  assert.deepEqual((await remote.evaluationSets(scope)).items, [first]);
  assert.equal(first.cases, undefined);
  assert.deepEqual((await remote.evaluationSets({ agentId: 'B' })).items, []);
  await assert.rejects(remote.importEvaluationFile(evalsetFile('changed'), scope), {
    code: 'EVALSET_EXISTS', details: { id: 'qa', name: 'qa', version: 1, revision: first.revision },
  });
  const latest = await remote.importEvaluationFile(evalsetFile('changed'), { ...scope, expectedRevision: first.revision });
  const detail = await remote.evaluationSet({ ...selected, revision: first.revision });
  assert.deepEqual(detail.versions.map(v => v.revision), [latest.revision, first.revision]);
  assert.equal(detail.cases[0].input, 'original');
  const create = { ...scope, evalsetFile: 'qa', target: { kind: 'studio_build', locator: 'build-A' } };
  await assert.rejects(remote.createEvaluation(create), { code: 'EVALSET_REVISION_REQUIRED' });
  const run = await remote.createEvaluation({ ...create, evalsetRevision: first.revision });
  assert.equal(run.evalsetVersion, 1);
  const copy = await remote.copyEvaluationSet({ sourceAgentId: 'A', targetAgentId: 'B', evalsetId: 'qa', revision: first.revision });
  assert.equal(copy.agentId, 'B');
  assert.notEqual(copy.revision, first.revision);
  await assert.rejects(remote.createEvaluation({ ...create, evalsetRevision: copy.revision }), { code: 'EVALSET_REVISION_CONFLICT' });
  await assert.rejects(remote.copyEvaluationSet({ sourceAgentId: 'A', targetAgentId: 'B', evalsetId: 'qa', revision: latest.revision }),
    { code: 'EVALSET_EXISTS', details: { id: 'qa', name: 'qa', version: 1, revision: copy.revision } });
  await assert.rejects(remote.deleteEvaluationSet({ ...selected, expectedRevision: first.revision }), { code: 'EVALSET_REVISION_CONFLICT' });
  await remote.deleteEvaluationSet({ ...selected, expectedRevision: latest.revision });
  assert.deepEqual((await remote.evaluationSets(scope)).items, []);
  assert.equal((await remote.evaluationSet({ agentId: 'B', evalsetId: 'qa' })).cases[0].input, 'original');
  const history = await remote.evaluationRun(run.id);
  assert.equal(history.evalsetRevision, first.revision);
  assert.equal(history.cases[0].sample.input, 'original');
});

test('desktop evalset actions reject missing Agents and unsafe identifiers', async t => {
  const remote = await evalsetRemote(t);
  const missing = { agentId: 'missing', evalsetId: 'qa' };
  const invalidAgent = { code: 'EVALUATION_AGENT_NOT_FOUND' };
  await assert.rejects(remote.evaluationSets({}), invalidAgent);
  await assert.rejects(remote.importEvaluationFile(evalsetFile('invalid'), missing), invalidAgent);
  await assert.rejects(remote.evaluationSet(missing), invalidAgent);
  await assert.rejects(remote.deleteEvaluationSet(missing), invalidAgent);
  await assert.rejects(remote.copyEvaluationSet({ sourceAgentId: 'missing', targetAgentId: 'B' }), invalidAgent);
  await assert.rejects(remote.copyEvaluationSet({ sourceAgentId: 'A', targetAgentId: 'missing' }), invalidAgent);
  await assert.rejects(remote.evaluationSet({ agentId: 'A', evalsetId: '../qa' }), { code: 'EVALSET_ID_INVALID' });
  await assert.rejects(remote.evaluationSet({ evalsetId: 'qa' }), invalidAgent);
  await assert.rejects(remote.copyEvaluationSet({ targetAgentId: 'B', evalsetId: 'qa' }), invalidAgent);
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
