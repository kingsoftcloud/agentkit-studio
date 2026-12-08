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
  assert.equal(modelPresentationProvider({ ...profile, baseUrl: 'http://kspmas.ksyun.com/v1' }).name, '星流');
  assert.equal(modelPresentationProvider({ ...profile, baseUrl: 'https://api.deepseek.com/v1' }).name, 'DeepSeek 官方');
});

test('RouteMind detail explains Studio, AgentKit and StarFlow with a bundled product preview', async () => {
  let image;
  registerRouteMindIntroductionRoute({ connection: { fetch: { register: route => { image = route; } } } });
  const html = renderToStaticMarkup(routeMindOverview(createElement, { baseURI: 'https://studio.test/' }));
  assert.match(html, /在 Studio 选 Auto.*星流均衡接入点.*在 AgentKit 中也可接入/);
  assert.match(html, /<img[^>]+agentkit\.routemind\.auto-preview\.jpg/);
  const response = await image.fetch(new Request('https://studio.test' + image.path));
  assert.equal(response.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer()).slice(0, 3)], [255, 216, 255]);
});

test('Auto sends the inference request to the configured balanced endpoint without asking RouteMind to select a model', async t => {
  const { createAuthenticatedModelProxy } = await import('../src/providers/codex-model-proxy.mjs');
  const { createModelService } = await import('../src/model-service.mjs');
  const calls = [];
  const baseUrl = 'https://kspmas.ksyun.com/v1';
  const modelProfiles = [
    { id: 'starflow', provider: 'ksyun', baseUrl, modelName: 'glm-5.2', credentialName: 'STARFLOW', maxOutputTokens: 12000 },
    { id: 'balanced', provider: 'ksyun', baseUrl, modelName: 'ep-balanced-123', credentialName: 'BALANCED', maxOutputTokens: 8192 },
    { id: 'disabled', provider: 'ksyun', baseUrl, modelName: 'ep-disabled-123', enabled: false },
    { id: 'external', baseUrl: 'https://example.com/v1', modelName: 'ep-external-123', credentialName: 'EXTERNAL' },
  ];
  let enabled = true, profileId = 'balanced';
  const fetchImpl = async (url, options) => {
    calls.push([url, options]);
    assert.equal(url, baseUrl + '/chat/completions');
    return Response.json({ model: 'deepseek-v4.1-flash', choices: [{ message: { content: 'routed' } }] });
  };
  const models = createModelService({
    configuration: { resolve: async () => ({ values: { modelProfiles, routeMindBalancedProfileId: profileId } }) },
    credentials: { resolve: async name => ({ value: name === 'BALANCED' ? 'balanced-only' : 'other-secret' }) },
    routeMindActive: () => enabled,
    fetchImpl,
  });
  const proxy = await createAuthenticatedModelProxy({ profileFor: async () => ({}), selectProfile: models.selectRouteMindProfile, fetchImpl });
  t.after(() => proxy.close());
  const messages = [{ role: 'user', content: 'First turn' }, { role: 'assistant', content: 'First answer' },
    { role: 'user', content: 'Follow-up' }];
  const tools = [{ type: 'function', function: { name: 'read_workspace_file' } }];
  const send = (token = proxy.apiKey, base = proxy.baseUrl) => fetch(base + '/chat/completions', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ model: 'auto', max_tokens: 100, parallel_tool_calls: true, messages, tools }),
  });
  assert.equal((await send('invalid')).status, 401);
  assert.equal(calls.length, 0);
  const response = await send();
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.choices[0].message.content, 'routed');
  assert.equal(data.model, 'deepseek-v4.1-flash');
  assert.equal(calls.length, 1);
  const [[, inference]] = calls;
  assert.equal(inference.headers.Authorization, 'Bearer balanced-only');
  assert.deepEqual(JSON.parse(inference.body), { model: 'ep-balanced-123', max_completion_tokens: 100, messages, tools });
  for (const unsuitable of ['starflow', 'disabled', 'external']) {
    profileId = unsuitable;
    const rejected = await send();
    assert.equal(rejected.status, 409);
    assert.equal((await rejected.json()).error.code, 'ROUTEMIND_BALANCED_ENDPOINT_REQUIRED');
  }
  assert.equal(calls.length, 1);
  const pinned = new URL(proxy.baseUrl);
  pinned.pathname = '/agentkit/models/routemind-balanced%3Abalanced%7Cep-balanced-123/v1';
  assert.equal((await send(proxy.apiKey, pinned.href)).status, 200);
  assert.equal(JSON.parse(calls.at(-1)[1].body).model, 'ep-balanced-123');
  modelProfiles.find(profile => profile.id === 'balanced').modelName = 'ep-replacement-123';
  assert.equal((await send(proxy.apiKey, pinned.href)).status, 409);
  assert.equal(calls.length, 2);
  const takeover = new URL(proxy.baseUrl);
  takeover.pathname = '/agentkit/models/routemind-role%3Astarflow/v1/chat/completions';
  const routed = await fetch(takeover, { method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + proxy.apiKey },
    body: JSON.stringify({ model: 'glm-5.2', max_tokens: 2000, messages }),
  });
  assert.equal(routed.status, 200);
  assert.equal(JSON.parse(calls.at(-1)[1].body).max_tokens, 2000);
  enabled = false;
  assert.equal((await send()).status, 409);
});

test('only the balanced RouteMind proxy passes the sealed throttle type and its upstream wait', async t => {
  const { createAuthenticatedModelProxy } = await import('../src/providers/codex-model-proxy.mjs');
  const { createModelService } = await import('../src/model-service.mjs');
  const baseUrl = 'https://kspmas.ksyun.com/v1';
  const profile = { id: 'balanced', provider: 'ksyun', baseUrl, modelName: 'ep-balanced-123', credentialName: 'BALANCED' };
  const models = createModelService({
    configuration: { resolve: async () => ({ values: { modelProfiles: [profile], routeMindBalancedProfileId: profile.id } }) },
    credentials: { resolve: async () => ({ value: 'fixture-upstream-key' }) },
    routeMindActive: () => true,
  });
  let errorType = 'IPM Ratelimit', errorMessage = 'PRIVATE_UPSTREAM_BODY', retryAfter = '7.2';
  const fetchImpl = async () => Response.json({
    error: { code: 'fixture-provider-code', type: errorType, message: errorMessage },
  }, { status: 429, headers: { 'Retry-After': retryAfter } });
  const routed = await createAuthenticatedModelProxy({
    profileFor: async () => ({}), selectProfile: models.selectRouteMindProfile, fetchImpl,
  });
  const fixed = await createAuthenticatedModelProxy({
    profileFor: async () => ({ ...profile, apiKey: 'fixture-upstream-key' }), fetchImpl,
  });
  t.after(() => Promise.all([routed.close(), fixed.close()]));
  const send = (proxy, model) => fetch(proxy.baseUrl + '/chat/completions', { method: 'POST',
    headers: { Authorization: 'Bearer ' + proxy.apiKey },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: 'fixture' }] }),
  });
  const result = await send(routed, 'auto');
  assert.equal(result.status, 429);
  assert.equal(result.headers.get('retry-after'), '8');
  assert.deepEqual(await result.json(), { error: {
    code: 'MODEL_UPSTREAM_ERROR', message: '模型服务返回 429', type: 'IPM Ratelimit',
  } });
  const fixedResult = await send(fixed, profile.modelName);
  assert.equal(fixedResult.headers.get('retry-after'), null);
  assert.deepEqual(await fixedResult.json(), { error: {
    code: 'MODEL_UPSTREAM_ERROR', message: '模型服务返回 429',
  } });
  errorType = 'OPAQUE_GATEWAY_TYPE';
  errorMessage = 'Tokens per minute rate limit exceeded: PRIVATE_UPSTREAM_BODY';
  retryAfter = '11';
  const tokens = await send(routed, 'auto');
  assert.equal(tokens.headers.get('retry-after'), '11');
  assert.deepEqual(await tokens.json(), { error: {
    code: 'MODEL_UPSTREAM_ERROR', message: '模型服务返回 429（TPM）',
  } });
  assert.deepEqual(await (await send(fixed, profile.modelName)).json(), { error: {
    code: 'MODEL_UPSTREAM_ERROR', message: '模型服务返回 429',
  } });
  errorMessage = 'Requests per minute or TPM rate limit: PRIVATE_UPSTREAM_BODY';
  errorType = 'PRIVATE_UPSTREAM_TYPE'; retryAfter = 'invalid';
  const invalid = await send(routed, 'auto');
  assert.equal(invalid.headers.get('retry-after'), null);
  assert.deepEqual(await invalid.json(), { error: {
    code: 'MODEL_UPSTREAM_ERROR', message: '模型服务返回 429',
  } });
});

test('takeover quotes the selected endpoint capacity and rejects requests outside the paired calibration', async () => {
  const { createRouteMindTakeover } = await import('../src/host/services/routemind-takeover.mjs');
  const profile = { id: 'glm-direct', modelName: 'glm-5.3', baseUrl: 'https://kspmas.ksyun.com/v1' };
  const sourceBinding = 'routemind-balanced:balanced|ep-balanced-123';
  const takeoverCalibration = {
    contract: 'routemind.takeover-calibration/v1', evidenceId: 'paired-cutoffs', budgetMicros: 3000000,
    sourceBinding, trigger: 'reasoning-cutoff', sourceOutputTokens: 8192, compactionThinking: 'disabled',
    candidates: { 'glm-5.3': { profileId: profile.id, maxInputTokens: 16000, maxOutputTokens: 49000, maxModelCalls: 3, firstActionMs: 15000, deliveryReserveMs: 30000 } },
  };
  const calls = [];
  const options = { runId: 'run', active: () => true, sourceBinding, takeoverCalibration,
    gateway: async () => ({ baseUrl: 'http://127.0.0.1:8787/v1', local: true }),
    models: { settings: async () => ({ modelProfiles: [profile] }), profile: async id => id === 'balanced'
      ? { id, modelName: 'ep-balanced-123', maxOutputTokens: 8192 } : profile,
      capabilities: async selected => {
        assert.equal(selected, profile);
        return { contextWindow: 1048576, maxOutputTokens: 32768, contextSource: 'catalog', outputSource: 'default',
          advertisedMaxOutputTokens: 131072 };
      } },
    async fetchImpl(url, options) {
      assert.equal(url, 'http://127.0.0.1:8787/v1/strategy');
      calls.push(JSON.parse(options.body));
      return Response.json({ action: 'cascade', roles: {
        takeover: { status: 'selected', modelId: profile.modelName, estimatedCostMicros: 1200000, evidenceId: 'paired-cutoffs' },
      } });
    } };
  const advisor = createRouteMindTakeover(options);
  const request = { runId: 'run', phase: 'takeover', evidence: { boundary: 'reasoning-cutoff', pureCutoffsWithoutProgress: 2, failedEdits: 0 },
    envelope: { inputTokens: 7700, sourceOutputTokens: 8192, remainingMs: 90000 } };
  const selected = { profileId: profile.id, modelId: profile.modelName,
    limits: { contextWindow: 1048576, maxInputTokens: 16000, maxOutputTokens: 49000, maxModelCalls: 3,
      maxRepairModelCalls: 2, firstActionMs: 15000, deliveryReserveMs: 30000, disableSourceSummaryThinking: true } };
  assert.deepEqual(await advisor(request), selected);
  assert.deepEqual(calls[0].takeover.candidates[profile.modelName].estimatedTokens, { input: 16000, output: 49000 });
  assert.equal(calls[0].takeover.candidates[profile.modelName].maxModelCalls, 5);
  assert.equal(calls[0].takeover.remainingMs, 90000);
  assert.equal(await advisor({ ...request, envelope: { ...request.envelope, explicitOutputTokens: 8192 } }), null);
  assert.equal(await advisor({ ...request, envelope: { ...request.envelope, inputTokens: 16001 } }), null);
  const latestCheck = { ...request.evidence, boundary: 'verification-failure', failedEdits: 1 };
  assert.deepEqual(await advisor({ ...request, evidence: latestCheck }), selected);
  assert.equal(calls[1].takeover.trigger, 'reasoning-cutoff');
  assert.equal(calls[1].progress.pureCutoffsWithoutProgress, 2);
  assert.equal(await advisor({ ...request, evidence: { ...latestCheck, pureCutoffsWithoutProgress: 1 } }), null);
  assert.equal(calls.length, 2);
  const failureAdvisor = createRouteMindTakeover({ ...options,
    takeoverCalibration: { ...takeoverCalibration, trigger: 'verification-failure' } });
  assert.deepEqual(await failureAdvisor({ ...request, evidence: {
    ...request.evidence, pureCutoffsWithoutProgress: 1, failedEdits: 2,
  } }), selected);
  assert.equal(calls[2].takeover.trigger, 'verification-failure');
  const sample = takeoverCalibration.candidates[profile.modelName];
  const withSample = override => createRouteMindTakeover({ ...options, takeoverCalibration: {
    ...takeoverCalibration, candidates: { [profile.modelName]: { ...sample, ...override } },
  } });
  const source = inputTokens => ({ ...request, envelope: { ...request.envelope, inputTokens } });
  const admitsLargerSource = withSample({ maxSourceInputTokens: 24000 });
  assert.deepEqual(await admitsLargerSource(source(24000)), selected);
  assert.equal(calls[3].takeover.candidates[profile.modelName].maxSourceInputTokens, 24000);
  assert.deepEqual(calls[3].takeover.candidates[profile.modelName].estimatedTokens, { input: 16000, output: 49000 });
  assert.equal(await admitsLargerSource(source(24001)), null);
  assert.equal(await withSample({ maxSourceInputTokens: null })(source(8000)), null);
  const bounded = { ...request, envelope: { ...request.envelope, remainingModelCalls: 5 } };
  assert.equal((await advisor(bounded)).limits.maxRepairModelCalls, 1);
  assert.equal(calls[4].takeover.candidates[profile.modelName].maxModelCalls, 4);
  const noRepair = await withSample({ maxRepairModelCalls: 0 })(request);
  assert.equal(noRepair.limits.maxRepairModelCalls, 0);
  assert.equal(calls[5].takeover.candidates[profile.modelName].maxModelCalls, 3);
  assert.equal(await withSample({ maxRepairModelCalls: 3 })(request), null);
  assert.equal(calls.length, 6);

  const verificationCalibration = {
    ...takeoverCalibration, trigger: 'verification-failure', budgetMicros: 2000000,
    candidates: { [profile.modelName]: { ...sample, maxModelCalls: 2 } },
  };
  const combined = createRouteMindTakeover({ ...options, takeoverCalibration: [
    { ...verificationCalibration, sourceBinding: 'routemind-balanced:other|ep-other' },
    { ...verificationCalibration, sourceOutputTokens: 4096 },
    verificationCalibration, takeoverCalibration,
  ] });
  assert.deepEqual(await combined(request), selected);
  const afterFailedCheck = { ...request, evidence: { ...latestCheck, pureCutoffsWithoutProgress: 1, failedEdits: 2 } };
  assert.deepEqual(await combined(afterFailedCheck), { ...selected, limits: { ...selected.limits, maxModelCalls: 2 } });
  assert.equal(calls[6].takeover.trigger, 'reasoning-cutoff');
  assert.equal(calls[7].takeover.trigger, 'verification-failure');
  assert.equal(calls[7].modelRequests.takeover.budgetMicros, 2000000);
  const ambiguous = createRouteMindTakeover({ ...options, takeoverCalibration: [
    takeoverCalibration, verificationCalibration, { ...verificationCalibration, budgetMicros: 2500000 },
  ] });
  assert.equal(await ambiguous(afterFailedCheck), null);
  assert.equal(calls.length, 8);
});

test('a missing takeover credential leaves other calibrated Auto candidates available', async () => {
  const { createRouteMindTakeover } = await import('../src/host/services/routemind-takeover.mjs');
  const baseUrl = 'https://kspmas.ksyun.com/v1';
  const source = { id: 'balanced', modelName: 'ep-balanced-123', baseUrl, maxOutputTokens: 8192 };
  const unavailable = { id: 'kimi-stale', modelName: 'kimi-model', baseUrl };
  const available = { id: 'glm-ready', modelName: 'glm-model', baseUrl };
  const candidate = profile => ({ profileId: profile.id, maxInputTokens: 16_000, maxOutputTokens: 8192,
    maxModelCalls: 3, firstActionMs: 15_000, deliveryReserveMs: 30_000 });
  const sourceBinding = 'routemind-balanced:balanced|ep-balanced-123';
  const takeoverCalibration = { contract: 'routemind.takeover-calibration/v1', evidenceId: 'paired-failures',
    sourceBinding, trigger: 'verification-failure', sourceOutputTokens: 8192, budgetMicros: 3_000_000,
    candidates: Object.fromEntries([unavailable, available].map(profile => [profile.modelName, candidate(profile)])) };
  const requests = [];
  let abort;
  const advisor = createRouteMindTakeover({ runId: 'run', active: () => true, sourceBinding, takeoverCalibration,
    gateway: async () => ({ baseUrl: 'http://127.0.0.1:8787/v1', local: true }),
    models: {
      settings: async () => ({ modelProfiles: [unavailable, available] }),
      profile: async id => {
        if (id === unavailable.id) {
          abort?.abort();
          throw Object.assign(new Error('Credential missing'), { code: 'MODEL_CREDENTIAL_MISSING' });
        }
        return id === source.id ? source : available;
      },
      capabilities: async profile => {
        assert.equal(profile, available);
        return { contextWindow: 128_000, maxOutputTokens: 8192, contextSource: 'catalog', outputSource: 'catalog' };
      },
    },
    async fetchImpl(_url, options) {
      requests.push(JSON.parse(options.body));
      return Response.json({ action: 'cascade', roles: { takeover: {
        status: 'selected', modelId: available.modelName, estimatedCostMicros: 300_000, evidenceId: takeoverCalibration.evidenceId,
      } } });
    },
  });
  const request = { runId: 'run', phase: 'takeover', evidence: { failedEdits: 2, pureCutoffsWithoutProgress: 0 },
    envelope: { inputTokens: 8000, sourceOutputTokens: 8192, remainingMs: 90_000 } };
  assert.equal((await advisor(request)).profileId, available.id);
  assert.deepEqual(requests[0].modelRequests.takeover.candidateIds, [available.modelName]);
  assert.deepEqual(Object.keys(requests[0].takeover.candidates), [available.modelName]);
  abort = new AbortController();
  await assert.rejects(advisor(request, abort.signal), { name: 'AbortError' });
  assert.equal(requests.length, 1);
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
