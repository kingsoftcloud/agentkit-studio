import test from 'node:test';
import assert from 'node:assert/strict';
import { mountRouteMindModels, routeMindGateway, ROUTEMIND_PROVIDER } from '../src/host/services/routemind-models.mjs';
import { webSearchEndpoint } from '../src/web-search-endpoint.mjs';
import { modelPresentationProvider } from '../src/model-reasoning.mjs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { routeMindOverview } from '../src/client/pages/routemind-detail.mjs';
import { registerRouteMindIntroductionRoute } from '../src/host/routes/star-harness-client.mjs';

test('RouteMind activation owns an independent Auto route and removes it when disabled', async () => {
  const events = new Map(), providers = {}, keys = new Map();
  let active = false;
  const ctx = {
    on: (event, fn) => events.set(event, fn),
    effect: () => {},
    get: () => ({
      describe: () => [{ ns: 'llm-pi-ai', revision: 1, value: { providers } }],
      mutate: async (_ns, [op]) => {
        if (op.op === 'unset') delete providers[op.path[1]];
        else providers[op.path[1]] = op.value;
      },
    }),
  };
  mountRouteMindModels(ctx, { active: () => active, gateway: () => routeMindGateway({}),
    credentials: { resolve: async key => ({ value: keys.get(key) }), set: async (key, value) => keys.set(key, value) } });
  await events.get('plugin-manager/changed')();
  assert.deepEqual(providers, {});
  active = true;
  await events.get('plugin-manager/changed')();
  assert.deepEqual(providers[ROUTEMIND_PROVIDER].models.map(model => model.id), ['auto', 'auto-cost', 'auto-balance', 'auto-quality']);
  assert.deepEqual(providers[ROUTEMIND_PROVIDER].models.map(model => model.name), ['Auto', 'Auto', 'Auto', 'Auto']);
  assert.equal(providers[ROUTEMIND_PROVIDER].baseURL, 'http://127.0.0.1:8787/v1');
  active = false;
  await events.get('plugin-manager/changed')();
  assert.deepEqual(providers, {});
});

test('custom anonymous search accepts public HTTPS and local HTTP and rejects inline credentials', () => {
  assert.equal(webSearchEndpoint('http://127.0.0.1:9090/search'), 'http://127.0.0.1:9090/search');
  assert.equal(webSearchEndpoint('https://search.example.com/query'), 'https://search.example.com/query');
  const withCredentials = new URL('https://search.example.com/query');
  withCredentials.username = 'fixture-user';
  withCredentials.password = 'fixture-password';
  assert.throws(() => webSearchEndpoint(withCredentials.href));
  withCredentials.username = '';
  withCredentials.password = '';
  withCredentials.searchParams.set('key', 'fixture-value');
  assert.throws(() => webSearchEndpoint(withCredentials.href));
});

test('matching model names retain their upstream supplier identity', () => {
  const profile = { modelName: 'deepseek-flash' };
  const kingsoft = { ...profile, baseUrl: 'https://kspmas.ksyun.com/v1', provider: 'ksyun', id: 'default' };
  assert.deepEqual(modelPresentationProvider(kingsoft), { id: 'agentkit-studio-ksyun-http-kspmas-ksyun-com-v1', name: '金山云模型服务' });
  assert.deepEqual(modelPresentationProvider({ ...kingsoft, connectionName: '团队', dshProvider: 'team' }), { id: 'team', name: '团队' });
  assert.equal(modelPresentationProvider({ ...profile, baseUrl: 'https://api.deepseek.com/v1' }).name, 'DeepSeek 官方');
});

test('RouteMind detail explains Studio, AgentKit and StarFlow with a bundled product preview', async () => {
  let image;
  registerRouteMindIntroductionRoute({ connection: { fetch: { register: route => { image = route; } } } });
  const html = renderToStaticMarkup(routeMindOverview(createElement, { baseURI: 'https://studio.test/' }));
  assert.match(html, /在 Studio 选 Auto.*星流模型.*在 AgentKit 中也可接入/);
  assert.match(html, /<img[^>]+agentkit\.routemind\.auto-preview\.jpg/);
  const response = await image.fetch(new Request('https://studio.test' + image.path));
  assert.equal(response.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer()).slice(0, 3)], [255, 216, 255]);
});

test('Auto routes a real proxy request to only an admitted StarFlow model', async t => {
  const { createAuthenticatedModelProxy } = await import('../src/providers/codex-model-proxy.mjs');
  const { createModelService } = await import('../src/model-service.mjs');
  const calls = [];
  const baseUrl = 'https://kspmas.ksyun.com/v1';
  const modelProfiles = [
    { id: 'starflow', provider: 'ksyun', baseUrl, modelName: 'glm-5.2', credentialName: 'STARFLOW' },
    { id: 'disabled', provider: 'ksyun', baseUrl, modelName: 'glm-disabled', enabled: false },
    { id: 'official', baseUrl: 'https://api.deepseek.com/v1', modelName: 'deepseek-flash', credentialName: 'OFFICIAL' },
  ];
  let enabled = true, selection = 'glm-5.3-flash';
  const fetchImpl = async (url, options) => {
    calls.push([url, options]);
    if (url === baseUrl + '/models') return Response.json({ data: [{ id: 'glm-5.3-flash' }, { id: 'glm-disabled' }] });
    if (url === 'http://localhost:8787/v1/route') return Response.json({ status: 'selected', modelId: selection });
    if (url === baseUrl + '/chat/completions') return Response.json({ choices: [{ message: { content: 'routed' } }] });
    throw new Error('unexpected request');
  };
  const models = createModelService({
    configuration: { resolve: async () => ({ values: { modelProfiles } }) },
    credentials: { resolve: async name => ({ value: name === 'STARFLOW' ? 'starflow-only' : 'other-secret' }) },
    routeMindActive: () => enabled,
    routeMindGateway: () => ({ baseUrl: 'http://localhost:8787/v1', apiKey: 'route-only', local: true }),
    fetchImpl,
  });
  const proxy = await createAuthenticatedModelProxy({ profileFor: async () => ({}), selectProfile: models.selectRouteMindProfile, fetchImpl });
  t.after(() => proxy.close());
  const send = (token = proxy.apiKey, withTools = true) => fetch(proxy.baseUrl + '/chat/completions', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ model: 'auto', max_tokens: 100, messages: [{ role: 'user', content: 'PRIVATE_PROMPT' }],
      ...(withTools ? { tools: [{ type: 'function', function: { name: 'PRIVATE_TOOL' } }] } : {}) }),
  });
  assert.equal((await send('invalid')).status, 401);
  assert.equal(calls.length, 0);
  const response = await send();
  assert.equal(response.status, 200);
  assert.equal((await response.json()).choices[0].message.content, 'routed');
  const [directory, decision, inference] = calls;
  assert.equal(directory[1].headers.Authorization, 'Bearer starflow-only');
  assert.equal(decision[1].headers.Authorization, 'Bearer route-only');
  const request = JSON.parse(decision[1].body);
  assert.deepEqual(request.candidateIds, ['glm-5.2', 'glm-5.3-flash']);
  assert.deepEqual(Object.keys(request).sort(), ['candidateIds', 'estimatedTokens', 'hasTools']);
  assert.equal(request.hasTools, true);
  assert.equal(request.estimatedTokens.output, 100);
  assert.doesNotMatch(decision[1].body, /PRIVATE_PROMPT|PRIVATE_TOOL|starflow-only/);
  assert.equal(inference[1].headers.Authorization, 'Bearer starflow-only');
  assert.equal(JSON.parse(inference[1].body).model, 'glm-5.3-flash');
  selection = 'deepseek-flash';
  const rejected = await send(proxy.apiKey, false);
  assert.equal(JSON.parse(calls.at(-1)[1].body).hasTools, false);
  assert.equal(rejected.status, 502);
  assert.equal((await rejected.json()).error.code, 'ROUTEMIND_DECISION_INVALID');
  assert.equal(calls.filter(([url]) => url.endsWith('/chat/completions')).length, 1);
  enabled = false;
  assert.equal((await send()).status, 409);
});
