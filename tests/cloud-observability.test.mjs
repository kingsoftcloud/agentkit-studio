import test from 'node:test';
import assert from 'node:assert/strict';
import { createTraceRoutes } from '../src/host/routes/traces.mjs';
import { createProductClient } from '../src/remote/control-client.mjs';
import { STUDIO_OPERATION_IDS } from '../src/contracts/operations.mjs';
import { createStudioObservability } from '../src/studio-observability.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const agentId = 'ar-cloud-one';
const sessionId = 'sess-cloud-one';
const startedAt = '2026-12-01T01:00:00.000Z';
const finishedAt = '2026-12-01T01:01:00.000Z';
const turnId = 'inv-cloud-one';
const secret = 'never-project-this-sensitive-value';

function setup(responses, model = {}) {
  const actions = [];
  const rpc = [];
  const remote = createProductClient({ rpc: { call: async (channel, endpoint, payload, signal) => {
    assert.ok(STUDIO_OPERATION_IDS.includes(endpoint));
    rpc.push([channel, endpoint, payload, signal]);
    return route(endpoint, payload, signal);
  } } }, { window: { location: { hash: '' } } });
  const route = createTraceRoutes({ studioObservabilityPromise: Promise.resolve(null), ...model, serverClientPromise: Promise.resolve({
    action: async (action, params, { signal }) => {
      actions.push([action, params, signal]);
      assert.ok(Object.hasOwn(responses, action), `Unexpected cloud Action ${action}`);
      return { data: await responses[action](params) };
    },
  }) });
  return { remote, actions, rpc };
}

test('cloud observation lists the selected Agent session metadata through the authenticated Host', async () => {
  const { remote, actions, rpc } = setup({ ListSessions: () => ({
    Sessions: [{ AgentId: agentId, SessionId: sessionId, Title: secret, State: { prompt: secret }, FirstPrompt: secret, Tags: { sensitive: secret },
      UpdatedAt: finishedAt, ActiveInvocationId: turnId, ActiveRunStatus: 'FAILED', ActiveRunUpdatedAt: finishedAt, ActiveRunTrigger: 'new_run' }],
    Total: 31,
  }) });
  const { signal } = new AbortController();
  const projection = await remote.cloudSessions(agentId, 2, 10, signal);
  assert.deepEqual(projection, {
    agentId, page: 2, pageSize: 10, total: 31, hasMore: true, source: 'agentengine-session-directory',
    items: [{ sessionId, updatedAt: finishedAt, latest: { runId: turnId, status: 'failed', updatedAt: finishedAt, trigger: 'new_run' } }],
  });
  assert.deepEqual(actions, [['ListSessions', { AgentId: agentId, Page: 2, PageSize: 10, IncludeLatestTurn: true }, signal]]);
  assert.deepEqual(rpc[0].slice(1), ['traces/cloud-sessions', { agentId, page: 2, pageSize: 10 }, signal]);
  await assert.rejects(remote.cloudSessions('ar-local-0123456789abcdef', 1, 20), { code: 'INVALID_AGENT_ID', status: 400 });
  await assert.rejects(remote.cloudSessions(agentId, 1, 999), { code: 'INVALID_OBSERVATION_PAGE', status: 400 });
  assert.equal(actions.length, 1);
});

test('cloud observation prefers the authoritative Turn outcome while keeping unsupported session rows honest', async () => {
  const { remote, actions } = setup({ ListSessions: () => ({
    Sessions: [
      { AgentId: agentId, SessionId: sessionId, ActiveInvocationId: 'prior-run', ActiveRunStatus: 'completed', ActiveRunTrigger: 'approval_resume',
        LatestTurn: { InvocationId: turnId, Status: 'FAILED', UpdatedAt: finishedAt, ErrorMessage: secret } },
      { AgentId: agentId, SessionId: 'legacy-session', ActiveInvocationId: 'legacy-run', ActiveRunStatus: 'running' },
      { AgentId: agentId, SessionId: 'unknown-session', LatestTurn: { InvocationId: 'turn-readable', Status: secret, UpdatedAt: secret },
        ActiveInvocationId: 'old-failure', ActiveRunStatus: 'failed' },
      { AgentId: agentId, SessionId: 'invalid-session', LatestTurn: { InvocationId: 'invalid id', Status: 'failed' },
        ActiveInvocationId: 'old-failure', ActiveRunStatus: 'failed' },
      { AgentId: agentId, SessionId: 'untimed-session', LatestTurn: { InvocationId: 'untimed-run', Status: 'failed' } },
      { AgentId: agentId, SessionId: 'empty-session' },
    ],
    Total: 6,
  }) });
  const projection = await remote.cloudSessions(agentId);
  assert.deepEqual(projection.items, [
    { sessionId, latest: { runId: turnId, status: 'failed', updatedAt: finishedAt } },
    { sessionId: 'legacy-session', latest: { runId: 'legacy-run', status: 'running' } },
    { sessionId: 'unknown-session', latest: { runId: 'turn-readable', status: 'unknown' } },
    { sessionId: 'invalid-session', latest: null },
    { sessionId: 'untimed-session', latest: { runId: 'untimed-run', status: 'unknown' } },
    { sessionId: 'empty-session', latest: null },
  ]);
  assert.deepEqual(actions.map(([action]) => action), ['ListSessions']);
  assert.doesNotMatch(JSON.stringify(projection), new RegExp(secret));
});

test('cloud turns check exact session ownership before projecting a bounded metadata and tool timeline', async () => {
  const { remote, actions } = setup({
    GetSession: () => ({ Session: { SessionId: sessionId, AgentId: agentId, State: { prompt: secret } } }),
    ListSessionEvents: () => ({ SessionId: sessionId, DataSource: 'runtime', HasMore: true, Events: [
      { EventType: 'run_status', SessionId: sessionId, InvocationId: turnId, SeqId: 4, Timestamp: finishedAt,
        Metadata: { status: 'failed', error_code: 'CLOUD_RUN_FAILED' }, Content: { text: secret } },
      { EventType: 'run_status', SessionId: sessionId, InvocationId: turnId, SeqId: 1, Timestamp: startedAt,
        Content: { status: 'in_progress', text: secret } },
      { EventType: 'tool_result', SessionId: sessionId, SeqId: 3, Timestamp: finishedAt,
        Metadata: { run_id: turnId, is_error: true, error_code: secret, tool_name: secret, tool_output: secret } },
      { EventType: 'tool_call', SessionId: sessionId, InvocationId: turnId, SeqId: 2, Timestamp: startedAt, Metadata: { tool_args: secret } },
      { EventType: 'assistant_message', SessionId: sessionId, InvocationId: turnId, SeqId: 5, Content: { text: secret } },
      { EventType: 'run_status', SessionId: sessionId, InvocationId: turnId, SeqId: 6, Metadata: { run_id: 'other-turn', status: 'succeeded' } },
      { EventType: 'tool_call', SessionId: sessionId, InvocationId: 'unknown-turn', SeqId: 7 },
    ] }),
  });
  const { signal } = new AbortController();
  assert.deepEqual(await remote.cloudTurns(agentId, sessionId, signal), {
    agentId, sessionId, source: 'runtime', partial: true,
    items: [{
      runId: turnId, status: 'failed', startedAt, updatedAt: finishedAt, completedAt: finishedAt, durationMs: 60_000,
      timeline: [
        { kind: 'run_status', at: startedAt, status: 'in_progress' },
        { kind: 'tool_call', at: startedAt },
        { kind: 'tool_result', at: finishedAt, status: 'failed', failureStage: 'tool' },
        { kind: 'run_status', at: finishedAt, status: 'failed', errorCode: 'CLOUD_RUN_FAILED' },
      ],
    }],
  });
  assert.deepEqual(actions, [
    ['GetSession', { SessionId: sessionId }, signal],
    ['ListSessionEvents', { AgentId: agentId, SessionId: sessionId, EventTypes: ['run_status', 'tool_call', 'tool_result'], Limit: 100 }, signal],
  ]);
});

test('cloud observations stop on identity mismatches and report bounded upstream failures', async () => {
  const differentOwner = setup({
    GetSession: () => ({ Session: { SessionId: sessionId, AgentId: 'ar-cloud-other' } }),
    ListSessions: () => ({ Sessions: [{ SessionId: sessionId, AgentId: 'ar-cloud-other' }], Total: 1 }),
  });
  await assert.rejects(differentOwner.remote.cloudTurns(agentId, sessionId), { code: 'CLOUD_OBSERVATION_SCOPE_MISMATCH' });
  await assert.rejects(differentOwner.remote.cloudSessions(agentId, 1, 10), { code: 'CLOUD_OBSERVATION_SCOPE_MISMATCH' });
  assert.deepEqual(differentOwner.actions.map(([action]) => action), ['GetSession', 'ListSessions']);

  const mixedReply = setup({
    GetSession: () => ({ Session: { SessionId: sessionId, AgentId: agentId } }),
    ListSessionEvents: () => ({ SessionId: sessionId, Events: [{ SessionId: 'sess-other', EventType: 'run_status' }] }),
  });
  await assert.rejects(mixedReply.remote.cloudTurns(agentId, sessionId), { code: 'CLOUD_OBSERVATION_SCOPE_MISMATCH' });

  const offline = setup({ ListSessions: () => { throw Object.assign(new Error(secret), { code: 'SERVER_ACTION_FAILED', status: 403 }); } });
  await assert.rejects(offline.remote.cloudSessions(agentId), error => error.status === 403 && !error.message.includes(secret));
});

function turnEvidence(status = 'failed', owner = agentId, errorCode = 'CLOUD_RUN_FAILED') {
  return {
    GetSession: () => ({ Session: { SessionId: sessionId, AgentId: owner, State: { prompt: secret } } }),
    ListSessionEvents: () => ({ SessionId: sessionId, DataSource: 'runtime', Events: [
      { EventType: 'run_status', SessionId: sessionId, InvocationId: turnId, SeqId: 1, Timestamp: startedAt,
        Metadata: { status: 'in_progress', tool_name: secret }, Content: { text: secret } },
      { EventType: 'tool_result', SessionId: sessionId, InvocationId: turnId, SeqId: 2, Timestamp: finishedAt,
        Metadata: { is_error: true, error_code: secret, tool_outputs: secret }, Content: { text: secret } },
      { EventType: 'run_status', SessionId: sessionId, InvocationId: turnId, SeqId: 3, Timestamp: finishedAt,
        Metadata: { status, error_code: errorCode, raw_error: secret } },
      { EventType: 'assistant_message', SessionId: sessionId, InvocationId: turnId, SeqId: 4, Content: { text: secret } },
      { EventType: 'run_status', SessionId: sessionId, InvocationId: 'another-turn', SeqId: 5, Metadata: { status: 'succeeded' } },
    ] }),
  };
}

const request = { agentId, sessionId, runId: turnId };
const modelProfile = { baseUrl: 'https://model.fixture/v1', modelName: 'configured-default', apiKey: 'fixture-model-key' };
const diagnosis = { rootCause: '工具失败与运行失败时间相近，无法确定根因。', evidence: ['记录了工具失败和运行失败。'], nextSteps: ['核对实际运行日志。'] };

test('diagnosis sends only the scoped abnormal Turn metadata to the configured model', async () => {
  const model = [];
  const { remote, actions, rpc } = setup(turnEvidence('failed', agentId, 'AUTH'), {
    models: { profile: async id => { assert.equal(id, ''); return modelProfile; } },
    diagnosisFetch: async (url, options) => {
      model.push([url, options]);
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(diagnosis) } }] });
    },
  });
  const { signal } = new AbortController();
  const result = await remote.cloudTurnDiagnosis(request, signal);
  const { generatedAt, ...report } = result;
  assert.ok(Number.isFinite(Date.parse(generatedAt)));
  assert.deepEqual(report, diagnosis);
  assert.deepEqual(rpc[0].slice(1), ['traces/cloud-turn-diagnosis', request, signal]);
  assert.deepEqual(actions.map(([action]) => action), ['GetSession', 'ListSessionEvents']);
  assert.equal(model.length, 1);
  const [[url, options]] = model;
  assert.equal(url, 'https://model.fixture/v1/chat/completions');
  assert.equal(options.headers.Authorization, 'Bearer fixture-model-key');
  const payload = JSON.parse(options.body);
  assert.equal(payload.model, 'configured-default');
  assert.equal(payload.stream, false);
  assert.equal(payload.tools, undefined);
  for (const excluded of [secret, agentId, sessionId, turnId, 'another-turn', modelProfile.apiKey]) assert.equal(options.body.includes(excluded), false);
  assert.deepEqual(JSON.parse(payload.messages[1].content), {
    status: 'failed', startedAt, completedAt: finishedAt,
    timeline: [{ kind: 'run_status', at: startedAt, status: 'in_progress' },
      { kind: 'tool_result', at: finishedAt, status: 'failed' },
      { kind: 'run_status', at: finishedAt, status: 'failed', errorCode: 'AUTH' }],
  });
});

test('only uniquely matched local receipts enrich the same cloud Turn, including signed session aliases', async t => {
  const storeDir = await mkdtemp(join(tmpdir(), 'studio-trace-test-'));
  t.after(() => rm(storeDir, { recursive: true, force: true }));
  const store = createStudioObservability({ storeDir });
  const receipt = { agentId, sessionId, executionLocation: 'cloud',
    events: [{ run_id: turnId, at: new Date().toISOString(), event_type: 'run.completed', payload: { text: secret } }] };
  const { remote } = setup(turnEvidence('completed'), { studioObservabilityPromise: Promise.resolve(store) });
  const lookup = async () => {
    const data = await remote.cloudTurns(agentId, sessionId);
    assert.doesNotMatch(JSON.stringify(data), new RegExp(secret));
    return data.items.find(item => item.runId === turnId).localTrace;
  };
  await store.syncTrace({ ...receipt, traceId: 'local', executionLocation: 'local' });
  await store.syncTrace({ ...receipt, traceId: 'not-executed', provenance: { actualLocation: 'none' } });
  await store.syncTrace({ ...receipt, traceId: 'wrong-agent', agentId: 'ar-another' });
  await store.syncTrace({ ...receipt, traceId: 'wrong-session', sessionId: 'elsewhere' });
  await store.syncTrace({ ...receipt, traceId: 'half-pair', provenance: { cloudSessionId: sessionId } });
  await store.syncTrace({ ...receipt, traceId: 'wrong-pair', provenance: { cloudSessionId: sessionId, cloudInvocationId: 'wrong-turn' } });
  assert.equal(await lookup(), undefined);
  await store.syncTrace({ ...receipt, traceId: 'signed', sessionId: 'native-local', events: [{ ...receipt.events[0], run_id: 'resp_123' }],
    provenance: { cloudSessionId: sessionId, cloudInvocationId: turnId, cloudAgentId: agentId, secret } });
  assert.deepEqual(await lookup(), { traceId: 'signed', spanCount: 1 });
  await store.syncTrace({ ...receipt, traceId: 'direct' });
  assert.equal(await lookup(), undefined, 'ambiguous matches cannot attribute the turn');
});

test('diagnosis discloses truncated evidence, only re-reads the selected session and excludes local identifiers', async () => {
  const { GetSession, ListSessionEvents } = turnEvidence();
  const events = ListSessionEvents().Events;
  const page = { SessionId: sessionId, DataSource: 'runtime', HasMore: true, Events: [
    { ...events[0], Metadata: { status: 'running' } },
    ...Array.from({ length: 25 }, (_, i) => ({ ...events[1], SeqId: i + 2, RequestId: 'sensitive-request' })),
    { ...events[2], SeqId: 27 },
  ] };
  let payload;
  const { remote, actions } = setup({ GetSession, ListSessionEvents: () => page }, {
    studioObservabilityPromise: Promise.resolve({ list: () => assert.fail('No local trace access for diagnosis') }),
    models: { profile: async () => modelProfile },
    diagnosisFetch: async (_url, { body }) => {
      payload = JSON.parse(JSON.parse(body).messages[1].content);
      return Response.json({ choices: [{ message: { content: JSON.stringify(diagnosis) } }] });
    },
  });
  const result = await remote.cloudTurnDiagnosis(request);
  assert.equal(result.partial, true);
  assert.equal(result.omittedEvents, 3);
  assert.deepEqual(actions.map(([name]) => name), ['GetSession', 'ListSessionEvents']);
  assert.equal(payload.partial, true);
  assert.equal(payload.omittedEvents, 3);
  assert.equal(payload.startedAt, startedAt);
  assert.equal(payload.timeline.length, 24);
  assert.equal(payload.timeline.at(-1).status, 'failed');
  assert.doesNotMatch(JSON.stringify(payload), new RegExp(secret + '|sensitive-request|' + turnId));
});

test('failed DSH requests preserve INVALID_REQUEST in the Turn and diagnosis evidence', async () => {
  let diagnosisInput;
  const { remote } = setup(turnEvidence('failed', agentId, 'INVALID_REQUEST'), {
    models: { profile: async () => modelProfile },
    diagnosisFetch: async (_url, { body }) => {
      diagnosisInput = JSON.parse(JSON.parse(body).messages[1].content);
      return Response.json({ choices: [{ message: { content: JSON.stringify(diagnosis) } }] });
    },
  });
  const { items } = await remote.cloudTurns(agentId, sessionId);
  const failure = items.find(item => item.runId === turnId).timeline.at(-1);
  assert.equal(failure.errorCode, 'INVALID_REQUEST');
  await remote.cloudTurnDiagnosis(request);
  const { failureStage, ...modelEvidence } = failure;
  assert.equal(failureStage, 'model');
  assert.deepEqual(diagnosisInput.timeline.at(-1), modelEvidence);
});

test('diagnosis does not resolve or call a model for wrong-scope, absent or non-abnormal turns', async () => {
  const model = { models: { profile: async () => assert.fail('unexpected model profile resolution') },
    diagnosisFetch: async () => assert.fail('unexpected model request') };
  const differentOwner = setup(turnEvidence('failed', 'ar-other'), model);
  await assert.rejects(differentOwner.remote.cloudTurnDiagnosis(request), { code: 'CLOUD_OBSERVATION_SCOPE_MISMATCH' });
  assert.deepEqual(differentOwner.actions.map(([action]) => action), ['GetSession']);
  const healthy = setup(turnEvidence('completed'), model);
  await assert.rejects(healthy.remote.cloudTurnDiagnosis(request), { code: 'CLOUD_TURN_DIAGNOSIS_NOT_ABNORMAL', status: 422 });
  await assert.rejects(healthy.remote.cloudTurnDiagnosis({ ...request, runId: 'not-readable' }), { code: 'CLOUD_TURN_DIAGNOSIS_NOT_FOUND', status: 404 });
  const { remote } = setup(turnEvidence());
  await assert.rejects(remote.cloudTurnDiagnosis(request), { code: 'CLOUD_TURN_DIAGNOSIS_UNAVAILABLE', status: 503 });
});

test('diagnosis retains configured Responses and Anthropic wires and rejects unusable model output', async () => {
  const content = JSON.stringify({ ...diagnosis, providerDebug: secret });
  for (const [protocol, path, response] of [
    ['openai-responses', '/responses', { status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: content }] }] }],
    ['anthropic-messages', '/messages', { type: 'message', stop_reason: 'end_turn', content: [{ type: 'text', text: content }] }],
  ]) {
    const { remote } = setup(turnEvidence(), {
      models: { profile: async () => ({ ...modelProfile, protocol }) },
      diagnosisFetch: async (url, { body }) => {
        assert.ok(url.endsWith(path));
        assert.equal(JSON.parse(body).tools, undefined);
        return Response.json(response);
      },
    });
    const { generatedAt, ...report } = await remote.cloudTurnDiagnosis(request);
    assert.deepEqual(report, diagnosis);
  }
  const { remote } = setup(turnEvidence(), {
    models: { profile: async () => modelProfile },
    diagnosisFetch: async () => Response.json({ choices: [{ message: { content: secret } }] }),
  });
  await assert.rejects(remote.cloudTurnDiagnosis(request), error => error.code === 'CLOUD_TURN_DIAGNOSIS_INVALID' && !error.message.includes(secret));
});
