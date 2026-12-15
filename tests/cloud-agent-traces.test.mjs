import test from 'node:test';
import assert from 'node:assert/strict';
import { createCloudObservationClient, createAgentEngineClient } from '../src/server-client.mjs';
import { createProductClient } from '../src/remote/control-client.mjs';
import { createTraceRoutes } from '../src/host/routes/traces.mjs';

const AgentId = 'agent-demo-01';
const StartTime = '2026-12-10T02:00:00.123456789Z';
const EndTime = '2026-12-11T02:00:00.123456789Z';
const TraceId = 'run_prod_7fa2';
const config = { cloudAccessKey: 'fixture-ak', cloudSecretKey: 'fixture-sk', cloudRegion: 'pre-online' };
const trace = { TraceId, SessionId: 'session-1', Name: null, StartedAt: StartTime, DurationMs: 0 };
const row = { ...trace, RunStatus: 'FAILED', AnomalyStatus: 'SYSTEM_FAILURE', Version: null, VersionId: 'v1', IsOnlineVersion: false };
const list = { AgentId, StartTime, EndTime, Page: 1, PageSize: 20, Total: 1, NextPage: null, Traces: [row] };
const root = { ...trace, InvocationId: null, Input: { prompt: 'input' }, Output: false };
const node = { ObservationId: 'child', ParentObservationId: 'parent-on-previous-page', Type: 'GENERATION',
  Name: 'reply', StartedAt: StartTime, EndedAt: null, Level: 'ERROR', StatusMessage: 'diagnostic text', Model: 'test-model',
  Input: [], Output: { answer: 'output' } };
const detail = { AgentId, Trace: root, ContentIncluded: false, Page: 1, PageSize: 20, Total: 1, NextPage: null, Observations: [node] };
const success = (action, data) => Response.json({ Action: action, Code: 200, Message: 'OK', RequestId: 'test-request', Data: data });

function setup(respond, values = config) {
  const calls = [];
  const client = createCloudObservationClient({
    configuration: { resolve: async () => ({ values }) },
    fetchImpl: async (url, init) => {
      calls.push({ url, ...init, params: JSON.parse(init.body) });
      return respond(calls.at(-1));
    },
  });
  const route = createTraceRoutes({ cloudObservationClientPromise: Promise.resolve(client) });
  const rpc = { call: (_channel, endpoint, payload, signal) => route(endpoint, payload, signal) };
  return { remote: createProductClient({ rpc }, { window: { location: { hash: '' } } }), calls };
}

test('cloud trace list uses signed KOP and pins the returned absolute window when paging', async () => {
  const { remote, calls } = setup(({ params }) => success(params.Action, { ...list, Page: params.Page,
    PageSize: 1, Total: 2, NextPage: params.Page === 1 ? 2 : null,
    Traces: [{ ...row, TraceId: 'trace-' + params.Page, Input: 'not a list field' }] }));
  const first = await remote.cloudAgentTraces({ AgentId, PageSize: 1, TimeRange: 'LAST_HOUR', SessionId: trace.SessionId,
    OnlyAbnormal: true, Accesskey: 'forged', TenantId: 'forged' });
  assert.deepEqual(first.Traces, [{ ...row, TraceId: 'trace-1' }]);
  assert.equal(first.NextPage, 2);
  const second = await remote.cloudAgentTraces({ AgentId, Page: 2, PageSize: 1, StartTime: first.StartTime,
    EndTime: first.EndTime, SessionId: trace.SessionId, OnlyAbnormal: true });
  assert.equal(second.Traces[0].TraceId, 'trace-2');
  assert.equal(second.NextPage, null);
  for (const call of calls) {
    assert.equal(call.url.href, 'https://aicp.api.ksyun.com/?Action=ListAgentTraces&Version=2024-06-12');
    assert.equal(call.method, 'POST');
    assert.equal(call.headers['X-KSC-CUSTOM-SOURCE'], 'pre');
    assert.match(call.headers.Authorization, /^AWS4-HMAC-SHA256 Credential=fixture-ak\//);
    assert.equal(call.params.Accesskey, config.cloudAccessKey);
    assert.equal(call.params.Service, 'aicp');
    assert.equal(call.params.TenantId, undefined);
    assert.equal(call.params.SessionId, trace.SessionId);
    assert.equal(call.params.OnlyAbnormal, true);
  }
  assert.equal(calls[1].params.TimeRange, undefined);
  assert.equal(calls[1].params.StartTime, StartTime);
});

test('cloud trace detail forwards observation pages and requires an explicit request for content', async () => {
  const { remote, calls } = setup(({ params }) => success(params.Action, {
    ...detail, Page: params.Page, PageSize: 1, Total: 2, ContentIncluded: params.IncludeContent,
    Trace: { ...root, Metadata: 'private' },
  }));
  const page = await remote.cloudAgentTrace({ AgentId, TraceId, Page: 2, PageSize: 1 });
  assert.equal(calls[0].url.searchParams.get('Action'), 'GetAgentTrace');
  assert.equal(calls[0].params.Page, 2);
  assert.equal(calls[0].params.IncludeContent, false);
  assert.deepEqual(page.Trace, { ...root, Input: null, Output: null });
  assert.deepEqual(page.Observations, [{ ...node, Input: null, Output: null, StatusMessage: null }]);
  const withContent = await remote.cloudAgentTrace({ AgentId, TraceId, Page: 2, PageSize: 1, IncludeContent: true });
  assert.equal(calls[1].params.IncludeContent, true);
  assert.deepEqual(withContent.Trace, root);
  assert.deepEqual(withContent.Observations, [node]);
  assert.equal(withContent.Total, 2);
});

test('cloud trace bridge rejects mismatching identities, windows, pagination and unrequested content', async () => {
  for (const invalid of [
    { ...list, AgentId: 'different-agent' }, { ...list, Page: 2 }, { ...list, PageSize: 2 },
    { ...list, StartTime: '2026-12-10T02:00:00.123456788Z' },
    { ...list, NextPage: 1 }, { ...list, Traces: [trace], EndTime: null },
    { ...list, Traces: [{ ...trace, SessionId: 'different-session' }] },
  ]) {
    const { remote } = setup(({ params }) => success(params.Action, invalid));
    await assert.rejects(remote.cloudAgentTraces({ AgentId, StartTime, EndTime, SessionId: trace.SessionId }), { code: 'SERVER_INVALID_RESPONSE' });
  }
  for (const invalid of [
    { ...detail, Trace: { ...root, TraceId: 'different-trace' } }, { ...detail, ContentIncluded: true },
  ]) {
    const { remote } = setup(({ params }) => success(params.Action, invalid));
    await assert.rejects(remote.cloudAgentTrace({ AgentId, TraceId }), { code: 'SERVER_INVALID_RESPONSE' });
  }
  const { remote } = setup(() => success('GetAgentTrace', list));
  await assert.rejects(remote.cloudAgentTraces({ AgentId }), { code: 'SERVER_INVALID_RESPONSE' });
});

test('cloud observation distinguishes denied, unavailable and unregistered actions without leaking upstream messages', async () => {
  for (const [status, reason] of [[403, 'SESSION_SCOPE_REQUIRED'], [403, 'CONTENT_FORBIDDEN'], [404, 'RESOURCE_NOT_FOUND'],
    [409, 'OBSERVABILITY_BINDING_UNAVAILABLE'], [429, 'RATE_LIMITED'], [503, 'UPSTREAM_UNAVAILABLE']]) {
    const { remote, calls } = setup(({ params }) => Response.json({ Action: params.Action, Code: status, ReasonCode: reason,
      Message: 'sensitive upstream message', RequestId: 'test-request', Data: null }, { status }));
    await assert.rejects(remote.cloudAgentTrace({ AgentId, TraceId, IncludeContent: true }), error => {
      assert.equal(error.code, reason);
      assert.equal(error.reasonCode, reason);
      assert.equal(error.status, status);
      assert.equal(error.details.requestId, 'test-request');
      assert.doesNotMatch(error.message, /sensitive/);
      return true;
    });
    assert.equal(calls.length, 1);
  }
  const { remote } = setup(() => Response.json({ Error: { Code: 'InvalidActionOrVesion' } }, { status: 400 }));
  await assert.rejects(remote.cloudAgentTraces({ AgentId }), { code: 'SERVER_ACTION_NOT_REGISTERED' });
  const xml = setup(() => new Response('<Error><Code>InvalidActionOrVersion</Code></Error>', { status: 400 }));
  await assert.rejects(xml.remote.cloudAgentTraces({ AgentId }), { code: 'SERVER_ACTION_NOT_REGISTERED' });
});

test('cloud trace reader enforces its narrow KOP contract and aborts in-flight requests', async () => {
  const { remote, calls } = setup(() => { throw new Error('unexpected request'); });
  for (const payload of [{ AgentId: 'ar-local-1' }, { AgentId, Page: 0 }, { AgentId, PageSize: 101 },
    { AgentId, TimeRange: 'CUSTOM' }, { AgentId, TimeRange: 'YESTERDAY', StartTime, EndTime },
    { AgentId, StartTime, EndTime: StartTime }, { AgentId, StartTime: '2025-01-01T00:00:00Z', EndTime },
  ]) {
    await assert.rejects(remote.cloudAgentTraces(payload), { code: 'INVALID_ARGUMENT' });
  }
  assert.equal(calls.length, 0);
  const nonKop = setup(() => { throw new Error('unexpected fetch'); }, { ...config, cloudServerUrl: 'http://localhost:43210' });
  await assert.rejects(nonKop.remote.cloudAgentTraces({ AgentId }), { code: 'CLOUD_OBSERVATION_GATEWAY_UNAVAILABLE' });
  assert.equal(nonKop.calls.length, 0);
  const generic = createAgentEngineClient({ configuration: { resolve: async () => ({ values: config }) } });
  await assert.rejects(generic.action('GetAgentTrace', { AgentId, TraceId }), { code: 'ACTION_NOT_ALLOWED' });
  const started = Promise.withResolvers();
  const hanging = setup(({ signal }) => {
    started.resolve();
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  });
  const controller = new AbortController();
  const pending = hanging.remote.cloudAgentTraces({ AgentId }, controller.signal);
  await started.promise;
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(hanging.calls.length, 1);
});

test('observation sessions use the signed Engine gateway and expose only the requested directory page', async () => {
  const session = { SessionId: 'session-21', Title: null, CreatedAt: StartTime, UpdatedAt: EndTime };
  const page = { AgentId, Page: 2, PageSize: 20, Total: 21, NextPage: null, Sessions: [{ ...session, Input: 'private' }] };
  const { remote, calls } = setup(({ params }) => success(params.Action, page), { ...config, cloudSessionToken: 'temporary' });
  const request = { AgentId, Page: 2, TenantId: 'forged', Accesskey: 'forged', SessionId: 'ignored', IncludeContent: true };
  assert.deepEqual(await remote.cloudAgentSessions(request), { ...page, Sessions: [session] });
  const [call] = calls;
  assert.equal(call.url.href, 'https://aicp.api.ksyun.com/?Action=ListAgentSessions&Version=2024-06-12');
  assert.equal(call.method, 'POST');
  assert.match(call.headers.Authorization, /^AWS4-HMAC-SHA256 Credential=fixture-ak\//);
  assert.equal(new Headers(call.headers).get('x-amz-security-token'), 'temporary');
  assert.equal(call.headers['X-Action'], 'ListAgentSessions');
  assert.equal(call.headers['X-Version'], '2024-06-12');
  assert.equal(call.params.Accesskey, config.cloudAccessKey);
  assert.equal(call.params.Page, 2);
  assert.equal(call.params.PageSize, 20);
  for (const key of ['SessionId', 'TenantId', 'IncludeContent']) assert.equal(call.params[key], undefined);
  for (const override of [{ AgentId: 'other' }, { Page: 1 }, { Sessions: [{}] }]) {
    const bad = setup(() => success('ListAgentSessions', { ...page, ...override }));
    await assert.rejects(bad.remote.cloudAgentSessions(request), { code: 'SERVER_INVALID_RESPONSE' });
  }
  const unauthorized = setup(() => assert.fail('missing credentials must fail before fetch'), {});
  await assert.rejects(unauthorized.remote.cloudAgentSessions(request), { code: 'CLOUD_CREDENTIALS_MISSING' });
});

test('trace list signs usage, filter and sort, and strips non-usage fields', async () => {
  const usage = { Input: 6547, CacheRead: 4096, Output: 166, Total: 10809 };
  const { remote, calls } = setup(({ params }) => success(params.Action, { ...list,
    Traces: [{ ...row, TokenUsage: { ...usage, Prompt: 'private' } }] }));
  const options = { IncludeUsage: true, SortBy: 'DurationMs', SortOrder: 'ASC', RunStatus: 'FAILED' };
  const result = await remote.cloudAgentTraces({ AgentId, ...options });
  assert.deepEqual(result.Traces[0].TokenUsage, usage);
  for (const [key, value] of Object.entries(options)) assert.equal(calls[0].params[key], value);
  for (const invalid of [{ SortBy: 'Prompt' }, { SortOrder: 'BAD' }, { RunStatus: 'BAD' }, { IncludeUsage: 'true' }]) {
    await assert.rejects(remote.cloudAgentTraces({ AgentId, ...invalid }), { code: 'INVALID_ARGUMENT' });
  }
  assert.equal(calls.length, 1);
});

test('trace search signs TraceId independently of session and rejects unrelated rows', async () => {
  const { remote, calls } = setup(({ params }) => success(params.Action, list));
  await remote.cloudAgentTraces({ AgentId, TraceId });
  assert.equal(calls[0].params.TraceId, TraceId);
  assert.equal(calls[0].params.SessionId, undefined);
  await assert.rejects(remote.cloudAgentTraces({ AgentId, TraceId: 'other' }), { code: 'SERVER_INVALID_RESPONSE' });
});

test('span counters are scoped to each observation and never forward raw metadata', async () => {
  const TokenUsage = { Input: 6547, Output: 166, CacheRead: 4096, Total: 10809 };
  const { remote } = setup(({ params }) => success(params.Action, { ...detail, Observations: [{
    ...node, TurnNumber: 1, StepNumber: 0, Metadata: 'private', TokenUsage: { ...TokenUsage, prompt: 'private' },
  }] }));
  const page = await remote.cloudAgentTrace({ AgentId, TraceId });
  assert.deepEqual(page.Observations, [{ ...node, TurnNumber: 1, StepNumber: 0, TokenUsage, Input: null, Output: null, StatusMessage: null }]);
});
