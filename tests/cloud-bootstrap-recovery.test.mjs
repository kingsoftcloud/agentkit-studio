import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentEngineClient } from '../src/server-client.mjs';
import { createCloudChatReadiness } from '../src/host/services/cloud-chat.mjs';
import { dshPresetId } from '../src/agent-preset-admission.mjs';

const agentId = 'ar-managed-test';
const presetId = dshPresetId(agentId, 1);
const stream = () => new Response('data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
const bootstrap = (id = agentId) => Response.json({ Code: 0, Data: {
  Agent: { AgentId: id }, AuthorizationScopeKey: 'test-scope', Stream: true, ApiFormats: ['responses'], Modules: ['Chat'],
} });
const failed = (status, headers) => Response.json({ Code: status, Message: 'private upstream detail',
  RequestId: 'failure-id' }, { status, headers });
const disconnected = code => { throw new TypeError('fetch failed', { cause: Object.assign(Error(), { code }) }); };

function fixture(reply, timeoutMs = 5000) {
  const requests = [], failures = [];
  const agent = { session: { id: 'test-session', header: { agentPreset: presetId } }, ctx: {} };
  const server = createAgentEngineClient({
    configuration: { resolve: async () => ({ values: { cloudServerUrl: 'https://aicp.api.ksyun.com',
      cloudAccessKey: 'test', cloudSecretKey: 'test', cloudRegion: 'pre-online' } }) },
    innerKopUrl: 'http://kop.test', innerIamUrl: 'http://iam.test', timeoutMs,
    fetchImpl: async (url, init) => {
      assert.ok(init.headers.Authorization);
      requests.push({ origin: url.origin, action: url.searchParams.get('Action'), signal: init.signal });
      return reply(requests.length);
    },
  });
  const chat = createCloudChatReadiness({
    registry: () => ({ resolve: async id => ({ id }), composedPreset: () => presetId, pluginsFor: async () => [
      { id: 'studio-runtime', name: '@kingsoftcloud/agentkit-studio/dsh-runtime-plugin', config: { local: false, agentId } },
    ] }),
    compatible() {}, deploymentAgents: async () => ({ get: async () => null }), serverClient: async () => server,
    onFailure: (_, error) => failures.push(error),
  });
  const run = signal => chat.beforeStep({ agent, messages: [], signal: signal || new AbortController().signal },
    () => server.streamAction('RunAgent', { AgentId: agentId, SessionId: agent.session.id, Stream: true }));
  return { requests, failures, run };
}

test('one transient cloud admission retry stays on the selected endpoint with one deadline and one dispatch', async () => {
  const f = fixture(n => n === 1 ? Response.json({ Message: 'inner account' }, { status: 403 })
    : n === 2 ? failed(503) : n === 3 ? bootstrap() : stream());
  await f.run();
  assert.deepEqual(f.requests.map(r => r.action), ['GetAgentUiBootstrap', 'GetAgentUiBootstrap', 'GetAgentUiBootstrap', 'RunAgent']);
  assert.deepEqual(f.requests.slice(0, 3).map(r => r.origin), ['https://aicp.api.ksyun.com', 'http://kop.test', 'http://kop.test']);
  assert.equal(new Set(f.requests.slice(0, 3).map(r => r.signal)).size, 1);
  assert.equal(f.failures.length, 0);
});

test('transient failure does not weaken identity verification or retry execution', async () => {
  const bad = fixture(n => n === 1 ? disconnected('ECONNRESET') : bootstrap('different'));
  await assert.rejects(bad.run(), { code: 'CLOUD_CHAT_IDENTITY_UNVERIFIED' });
  assert.deepEqual(bad.requests.map(r => r.action), ['GetAgentUiBootstrap', 'GetAgentUiBootstrap']);
  const sent = fixture(n => n === 1 ? bootstrap() : failed(503));
  await assert.rejects(sent.run(), { status: 503 });
  assert.deepEqual(sent.requests.map(r => r.action), ['GetAgentUiBootstrap', 'RunAgent']);
});

test('bootstrap stops on persistent failures and preserves the failed stage and bounded request metadata', async () => {
  const f = fixture(() => failed(502));
  await assert.rejects(f.run(), { code: 'CLOUD_CHAT_CHECK_FAILED_502', requestId: 'failure-id', failureStage: 'routing' });
  assert.equal(f.requests.length, 2);
  assert.equal(f.failures.length, 1);
  assert.doesNotMatch(f.failures[0].message, /private upstream/);
});

test('only short explicit throttling windows may be retried within the original budget', async () => {
  const f = fixture(n => n === 1 ? failed(429, { 'Retry-After': '0' }) : n === 2 ? bootstrap() : stream());
  await f.run();
  assert.deepEqual(f.requests.map(r => r.action), ['GetAgentUiBootstrap', 'GetAgentUiBootstrap', 'RunAgent']);
  const slow = fixture(() => failed(429, { 'Retry-After': '2' }), 600);
  await assert.rejects(slow.run(), { code: 'CLOUD_CHAT_CHECK_RATE_LIMITED' });
  assert.equal(slow.requests.length, 1);
});

test('do not retry rejection, invalid responses, unknown transport or TLS failures', async () => {
  for (const [reply, code] of [
    [() => failed(401), 'CLOUD_CHAT_ACCESS_DENIED'], [() => failed(403), 'CLOUD_CHAT_ACCESS_DENIED'],
    [() => failed(404), 'CLOUD_CHAT_CHECK_FAILED_404'], [() => failed(409), 'CLOUD_CHAT_CHECK_FAILED_409'],
    [() => failed(429), 'CLOUD_CHAT_CHECK_RATE_LIMITED'], [() => failed(503, { 'Retry-After': '60' }), 'CLOUD_CHAT_CHECK_FAILED_503'],
    [() => Response.json({}), 'CLOUD_CHAT_CHECK_INVALID_RESPONSE'],
    [() => Response.json({ Code: [503] }), 'CLOUD_CHAT_CHECK_INVALID_RESPONSE'],
    [() => Response.json({ Code: 'invalid' }), 'CLOUD_CHAT_CHECK_INVALID_RESPONSE'],
    [() => new Response('private upstream error'), 'CLOUD_CHAT_CHECK_INVALID_RESPONSE'],
    [() => disconnected('UNABLE_TO_VERIFY_LEAF_SIGNATURE'), 'DEPLOYMENT_TLS_UNTRUSTED'],
    [() => disconnected('UNKNOWN'), 'CLOUD_CHAT_CHECK_NETWORK'],
  ]) {
    const f = fixture(reply);
    await assert.rejects(f.run(), { code });
    assert.equal(f.requests.length, 1);
    assert.doesNotMatch(f.failures[0].message, /private upstream/);
  }
});

test('user cancellation while waiting for admission never dispatches a request again', async () => {
  const abort = new AbortController();
  const f = fixture(() => { setImmediate(() => abort.abort()); return failed(503); });
  await assert.rejects(f.run(abort.signal), { name: 'AbortError' });
  assert.equal(f.requests.length, 1);
});

test('rejected admission retains the status and request ID even if the body disconnects', async () => {
  for (const status of [401, 403, 429]) {
    const f = fixture(() => ({
      ok: false, status, headers: new Headers({ 'x-request-id': 'headers-only' }), text: () => disconnected('ECONNRESET'),
    }));
    await assert.rejects(f.run(), {
      code: status === 429 ? 'CLOUD_CHAT_CHECK_RATE_LIMITED' : 'CLOUD_CHAT_ACCESS_DENIED', requestId: 'headers-only',
    });
    assert.equal(f.requests.length, 1);
  }
});
