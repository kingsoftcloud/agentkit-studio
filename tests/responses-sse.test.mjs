import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeResponsesSse } from '../src/responses-sse.mjs';
import { createDshResponsesProxy, mountDshModelRoutes } from '../src/host/services/dsh-responses-proxy.mjs';
import { createCodexModelProxy } from '../src/providers/codex-model-proxy.mjs';
import { KSYUN_DEFAULT_ROUTE } from '../src/model-route.mjs';

async function collect(source) {
  return Buffer.concat(await Array.fromAsync(normalizeResponsesSse(source))).toString();
}

test('native Responses repairs only matching adjacent blocks, including fragmented CRLF and UTF-8', async () => {
  for (const eol of ['\n', '\r\n', '\r']) {
    const block = (...fields) => fields.join(eol) + eol + eol;
    const name = 'event: response.function_call_arguments.delta';
    const data = ['data: {"type":"response.function_call_arguments.delta",', 'data: "delta":"中文"}'];
    const correct = block('event: response.created', 'data: {"type":"response.created"}');
    const mismatch = block('data: {"type":"other"}');
    const error = block('event: error', 'data: {"type":"error","message":"provider error"}');
    const remain = [block('data: {'), block('data:'), block('id: 1', ': heartbeat'), error, block('data: [DONE]'), 'data: truncated'].join('');
    const input = correct + block(name) + block(...data) + block(name) + mismatch + remain;
    const output = correct + block(name, ...data) + mismatch + remain;
    for (const size of [1, 2, 7, 64, 4096]) {
      const bytes = Buffer.from(input);
      const chunks = [];
      for (let i = 0; i < bytes.length; i += size) chunks.push(bytes.subarray(i, i + size));
      assert.equal(await collect(chunks), output);
    }
    assert.equal(await collect([Buffer.from(correct + block(name))]), correct);
  }
});

test('passthrough delivers heartbeats and partial ordinary data before the next upstream chunk', async () => {
  let resume;
  const gate = new Promise(resolve => { resume = resolve; });
  const source = async function* () {
    yield Buffer.from(': ping\n');
    yield Buffer.from('\ndata: {"partial":');
    await gate;
    yield Buffer.from('true}\n\n');
  };
  const stream = normalizeResponsesSse(source());
  try {
    assert.equal((await stream.next()).value.toString(), ': ping\n');
    assert.equal((await stream.next()).value.toString(), '\ndata: {"partial":');
  } finally { resume(); }
  assert.equal((await stream.next()).value.toString(), 'true}\n\n');
  assert.equal((await stream.next()).done, true);
});

const split = 'event: response.completed\n\ndata: {"type":"response.completed","response":{"id":"resp_kept"}}\n\n';
const repaired = split.replace('completed\n\n', 'completed\n');

test('existing Responses passthrough sends Responses upstream and preserves the native response ID', async () => {
  const proxy = await createCodexModelProxy({ profile: { api: 'responses', baseUrl: 'https://gateway.test/v1' },
    fetchImpl: async (url, init) => {
      assert.equal(url, 'https://gateway.test/v1/responses');
      assert.equal(JSON.parse(init.body).previous_response_id, 'prev');
      return new Response(split, { headers: { 'content-type': 'text/event-stream' } });
    } });
  try {
    const r = await fetch(proxy.baseUrl + '/responses', { method: 'POST', headers: { authorization: 'Bearer ' + proxy.apiKey },
      body: JSON.stringify({ stream: true, previous_response_id: 'prev', model: 'any-model' }) });
    assert.equal(await r.text(), repaired);
  } finally { await proxy.close(); }
});

test('DSH Responses relay keeps request bytes, credentials, status and errors and removes its local grant', async () => {
  const input = '{ "model": "new-model", "stream": true, "previous_response_id": "prev" }';
  const authHeader = 'x-agentkit-local-model-proxy';
  let count = 0;
  const proxy = await createDshResponsesProxy(async (url, init) => {
    assert.equal(url, 'https://kspmas.ksyun.com/v1/responses');
    assert.equal(init.headers.get(authHeader), null);
    assert.equal(init.headers.get('authorization'), 'Bearer upstream-test');
    assert.equal(init.headers.get('x-client-request-id'), 'native-session');
    assert.equal(await new Response(init.body).text(), input);
    if (++count === 2) return Response.json({ error: { code: 'upstream' } }, { status: 429, headers: { 'retry-after': '2' } });
    return new Response(split, { headers: { 'content-type': 'text/event-stream', 'content-length': String(Buffer.byteLength(split)) } });
  });
  try {
    const endpoint = proxy.modelUrl('https') + '/responses';
    const init = { method: 'POST', body: input, headers: { authorization: 'Bearer upstream-test', 'x-client-request-id': 'native-session' } };
    assert.equal((await fetch(endpoint, init)).status, 401);
    init.headers[authHeader] = 'Bearer ' + proxy.apiKey;
    assert.equal((await fetch(proxy.modelUrl('foreign') + '/responses', init)).status, 404);
    assert.equal((await fetch(endpoint, { ...init, headers: { ...init.headers, origin: 'https://other.test' } })).status, 401);
    const response = await fetch(endpoint, init);
    assert.equal(response.headers.get('content-length'), null);
    assert.equal(await response.text(), repaired);
    const error = await fetch(endpoint, init);
    assert.equal(error.status, 429);
    assert.equal(error.headers.get('retry-after'), '2');
    assert.deepEqual(await error.json(), { error: { code: 'upstream' } });
    assert.equal(count, 2);
  } finally { await proxy.close(); }
});

test('an older provider map keeps its custom routes and inherits the missing Studio preset only while mounted', async () => {
  const hooks = new Map();
  const preset = { displayName: '金山云模型服务', api: 'openai-completions', apiKeyEnv: 'STUDIO_KEY' };
  const custom = { api: 'openai-completions', apiKeyEnv: 'CUSTOM_KEY' };
  const raw = { providers: { custom } };
  const fiber = { runtime: { name: 'llm-pi-ai' }, uid: 1, config: raw,
    update(config, noSave) {
      assert.equal(noSave, true);
      this.effective = hooks.get('internal/config')(this, () => config);
    } };
  const settings = { describe: () => [{ ns: 'llm-pi-ai', base: { providers: { [KSYUN_DEFAULT_ROUTE]: preset } } }] };
  let dispose;
  const ctx = { on(event, fn) { hooks.set(event, fn); }, effect(setup) { dispose = setup(); },
    get(name) { return { settings, loader: { entries: () => [{ fiber }] } }[name]; } };
  await mountDshModelRoutes(ctx);
  try {
    assert.deepEqual(fiber.effective.providers, { [KSYUN_DEFAULT_ROUTE]: preset, custom });
    assert.deepEqual(raw.providers, { custom });
    const edited = { providers: { [KSYUN_DEFAULT_ROUTE]: { ...preset, apiKeyEnv: 'MY_KEY' }, custom } };
    assert.equal(hooks.get('internal/config')(fiber, () => edited), edited);
  } finally { await dispose(); }
  assert.equal(fiber.effective, raw);
});

test('native DSH projects existing and edited Starliu Responses routes for the lifetime of this Host', async () => {
  const hooks = new Map();
  const gateway = { api: 'openai-responses', baseURL: 'http://kspmas.ksyun.com/v1', apiKeyEnv: 'UPSTREAM_KEY' };
  const raw = { providers: { 'agentkit-studio-shared': gateway, manual: gateway,
    'agentkit-studio-chat': { ...gateway, api: 'openai-completions' },
    'agentkit-studio-foreign': { ...gateway, baseURL: 'https://upstream.example/v1' },
    'agentkit-studio-ws': { ...gateway, transport: 'websocket' } } };
  const provider = { config: raw, runtime: { name: 'llm-pi-ai' }, uid: 1,
    update(config, noSave) { assert.equal(config, raw); assert.equal(noSave, true);
      this.effective = hooks.get('internal/config')(this, () => config); } };
  let dispose;
  const ctx = { on(event, listener) { hooks.set(event, listener); }, effect(setup) { dispose = setup(); },
    get(name) { if (name === 'loader') return { entries: () => [{ fiber: provider }] }; } };
  await mountDshModelRoutes(ctx);
  try {
    const projected = provider.effective.providers;
    assert.match(projected['agentkit-studio-shared'].baseURL, /^http:\/\/127\.0\.0\.1:\d+\/agentkit\/models\/http\/v1$/);
    assert.equal(projected['agentkit-studio-shared'].apiKeyEnv, 'UPSTREAM_KEY');
    for (const key of Object.keys(raw.providers).slice(1)) assert.equal(projected[key], raw.providers[key]);
    const headers = new Headers();
    hooks.get('llm-pi-ai/request-headers')({ baseURL: gateway.baseURL }, headers, () => headers);
    assert.equal(headers.has('x-agentkit-local-model-proxy'), false);
    hooks.get('llm-pi-ai/request-headers')({ baseURL: projected['agentkit-studio-shared'].baseURL }, headers, () => headers);
    assert.ok(headers.has('x-agentkit-local-model-proxy'));
    const changed = { providers: { 'agentkit-studio-new': { ...gateway, baseURL: 'https://kspmas.ksyun.com/v1/' } } };
    const httpsURL = hooks.get('internal/config')(provider, () => changed).providers['agentkit-studio-new'].baseURL;
    assert.match(httpsURL, /\/https\/v1$/);
    const discover = url => hooks.get('llm-pi-ai/discovery-endpoint')(url, () => url);
    assert.equal(discover(projected['agentkit-studio-shared'].baseURL), gateway.baseURL);
    assert.equal(discover(httpsURL), 'https://kspmas.ksyun.com/v1');
    const other = new URL(httpsURL);
    other.port = other.port === '43210' ? '43211' : '43210';
    assert.equal(discover(other.href), other.href);
  } finally { await dispose(); }
  assert.equal(provider.effective, raw);
});

test('legacy Studio routes scope their shared effort to capable models without rewriting saved settings', async () => {
  const hooks = new Map();
  const models = [
    { id: 'flash', reasoningEfforts: { low: 'low', high: 'high' } },
    { id: 'chat' },
    { id: 'disabled', reasoningEfforts: false },
    { id: 'low-only', reasoningEfforts: { low: 'low' } },
    { id: 'explicit', reasoningEfforts: { low: 'low', high: 'high' }, defaultReasoningEffort: 'low' },
  ];
  const legacy = { api: 'openai-completions', baseURL: 'https://kspmas.ksyun.com/v1', reasoning: 'high', models };
  const route = 'agentkit-studio-profile-upgraded';
  const raw = { providers: { [route]: legacy, manual: legacy,
    'agentkit-studio-other': { ...legacy, baseURL: 'https://example.com/v1' },
    'agentkit-studio-all': { ...legacy, models: [models[0], models[4]] },
    'agentkit-studio-invalid': { ...legacy, reasoning: 'max' } } };
  const saved = structuredClone(raw);
  let dispose;
  const fiber = { runtime: { name: 'llm-pi-ai' }, config: raw, uid: 1,
    update(config, noSave) {
      assert.equal(config, raw);
      assert.equal(noSave, true);
      this.effective = hooks.get('internal/config')(this, () => config);
    } };
  const ctx = { on(event, cb) { hooks.set(event, cb); }, effect(setup) { dispose = setup(); },
    get(key) { if (key === 'loader') return { entries: () => [{ fiber }] }; } };
  await mountDshModelRoutes(ctx);
  try {
    const projected = fiber.effective.providers;
    assert.equal(Object.hasOwn(projected[route], 'reasoning'), false);
    assert.deepEqual(projected[route].models.map(model => model.defaultReasoningEffort),
      ['high', undefined, undefined, undefined, 'low']);
    for (const name of Object.keys(raw.providers).filter(key => key !== route)) {
      assert.equal(projected[name], raw.providers[name]);
    }
    const edited = { providers: { [route]: { ...legacy, api: 'openai-responses' } } };
    const live = hooks.get('internal/config')(fiber, () => edited).providers[route];
    assert.match(live.baseURL, /^http:\/\/127\.0\.0\.1:\d+\//);
    assert.equal(live.reasoning, undefined);
    assert.deepEqual(live.models, projected[route].models);
  } finally { await dispose(); }
  assert.equal(fiber.effective, raw);
  assert.deepEqual(raw, saved);
});
