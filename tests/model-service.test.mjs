import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createModelService } from '../src/model-service.mjs';
import { isRouteMindPluginActive } from '../src/host/services/routemind-activation.mjs';

function configuration(values) {
  return {
    async resolve() { return { values }; },
    async describe() { return { modelProfiles: values.modelProfiles }; },
    async update() {},
  };
}

test('resource creation adds an independently credentialed model profile without replacing existing profiles', async () => {
  const values = { modelProfiles: [{ id: 'existing', provider: 'ksyun', modelName: 'old', baseUrl: 'https://old.test/v1', credentialName: 'OLD_KEY', default: true }] };
  const config = configuration(values);
  config.update = async patch => Object.assign(values, patch);
  const service = createModelService({ configuration: config, credentials: { resolve: async () => ({value:'key',source:'env'}), set: async () => {} } });
  await service.create({name:'new-model',displayName:'New model',spec:{model:'chat',endpointUrl:'https://new.test/v1/chat/completions',credentialRef:'env://NEW_KEY'}});
  assert.equal(values.modelProfiles.length,2);
  assert.equal(values.modelProfiles[0].default,true);
  assert.deepEqual(values.modelProfiles[1],{id:'new-model',displayName:'New model',provider:'openai-compatible',modelName:'chat',baseUrl:'https://new.test/v1',credentialName:'NEW_KEY',enabled:true,default:false});
  assert.equal((await service.profile('new-model')).credentialName,'NEW_KEY');
  await assert.rejects(()=>service.create({name:'new-model',spec:{model:'chat',endpointUrl:'https://new.test/v1'}}),{code:'MODEL_PROFILE_EXISTS'});
});

test('model service resolves independent provider credentials and catalog capabilities', async () => {
  const calls = [];
  const service = createModelService({
    configuration: configuration({ modelProfiles: [
      { id: 'ksyun-vision', provider: 'ksyun', modelName: 'vision', baseUrl: '', credentialName: 'KEY_KSYUN', enabled: true },
      { id: 'openai-text', provider: 'openai', modelName: 'gpt', baseUrl: 'https://example.test/v1', credentialName: 'KEY_OPENAI', enabled: true },
    ] }),
    credentials: { resolve: async name => ({ value: name === 'KEY_KSYUN' ? 'secret-1' : 'secret-2' }) },
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return { ok: true, async json() { return { data: [
        { id: 'vision', architecture: { input_modalities: ['文字', '图片', '视频', '文件'] } },
        { id: 'text', input_modalities: ['text'] },
      ] }; } };
    },
  });
  const catalog = await service.catalog('ksyun-vision');
  assert.deepEqual(catalog.items.map(({ card, ...item }) => item), [
    { id: 'vision', name: 'vision', input: ['text', 'image'], inputKnown: true },
    { id: 'text', name: 'text', input: ['text'], inputKnown: true },
  ]);
  assert.equal(calls[0].url, 'https://kspmas.ksyun.com/v1/models');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer secret-1');
  const second = await service.profile('openai-text');
  assert.equal(second.baseUrl, 'https://example.test/v1');
  assert.equal(second.apiKey, 'secret-2');
  const byModelName = await service.profile('gpt');
  assert.equal(byModelName.id, 'openai-text');
  assert.equal(byModelName.modelName, 'gpt');
});

test('DeepSeek lists models at the official origin without changing Messages or custom endpoints (#23545)', async () => {
  for (const [baseUrl, expected] of [
    ['https://api.deepseek.com/anthropic', 'https://api.deepseek.com/models'],
    ['https://api.deepseek.com/anthropic/v1', 'https://api.deepseek.com/models'],
    ['https://api.deepseek.com.test/anthropic', 'https://api.deepseek.com.test/anthropic/models'],
    ['https://gateway.test/team/anthropic/v1', 'https://gateway.test/team/anthropic/v1/models'],
  ]) {
    const calls = [];
    const service = createModelService({
      configuration: configuration({ modelProfiles: [{ id: 'chat', provider: 'custom', modelName: 'flash', baseUrl,
        protocol: 'anthropic-messages', credentialName: 'TEST_MODEL_KEY' }] }),
      credentials: { resolve: async () => ({ value: 'fixture-key' }) },
      fetchImpl: async (url, init) => {
        calls.push([url, init.headers['x-api-key'], init.redirect]);
        return Response.json({ data: [{ id: 'flash' }] });
      },
    });
    assert.equal((await service.catalog('chat')).items[0].id, 'flash');
    assert.deepEqual(calls, [[expected, 'fixture-key', 'error']]);
    assert.equal((await service.profile('chat')).baseUrl, baseUrl);
  }
});

test('model endpoint probe reads an unsaved catalog with the candidate key and does not persist it', async () => {
  const values = { modelProfiles: [{ id: 'existing', provider: 'ksyun', modelName: 'old', baseUrl: 'https://old.test/v1', credentialName: 'OLD_KEY', default: true }] };
  const calls = [];
  const service = createModelService({
    routeMindActive: () => true,
    configuration: configuration(values),
    credentials: { resolve: async () => ({ value: 'stored-key' }), set: async () => {} },
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return { ok: true, async json() { return { data: [{ id: 'candidate-model', architecture: { input_modalities: ['text', 'image'] } }] }; } };
    },
  });
  const result = await service.probe({ provider: 'openai', baseUrl: 'https://candidate.test/v1', apiKey: 'unsaved-key', modelName: 'candidate-model' });
  assert.equal(result.selectedAvailable, true);
  const { card, ...item } = result.items[0];
  assert.deepEqual(item, { id: 'candidate-model', name: 'candidate-model', input: ['text', 'image'], inputKnown: true });
  assert.equal(card.displayName, 'Candidate Model');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer unsaved-key');
  assert.deepEqual(values.modelProfiles, [{ id: 'existing', provider: 'ksyun', modelName: 'old', baseUrl: 'https://old.test/v1', credentialName: 'OLD_KEY', default: true }]);
});

test('the saved provider catalog keeps endpoint and headers bound to the stored credential', async () => {
  const connection = { id: 'research', provider: 'custom', baseUrl: 'https://gateway.test/v1', credentialName: 'RESEARCH_KEY',
    apiKey: 'fixture-key', headers: { 'X-Project': 'research' } };
  const calls = [];
  const service = createModelService({
    configuration: configuration({ modelConnections: [connection] }),
    credentials: { resolve: async () => ({ value: 'old-fixture-key', source: 'file' }), set: async () => {} },
    fetchImpl: async (url, init) => {
      calls.push({ url, headers: init.headers });
      return { ok: true, json: async () => ({ data: [{ id: 'available-model' }] }) };
    },
  });
  const result = await service.probe({ connectionId: connection.id, baseUrl: 'https://different.test/v1', headers: { 'X-Project': 'other' } });
  assert.deepEqual(calls, [{ url: 'https://gateway.test/v1/models', headers: { Authorization: 'Bearer fixture-key', 'X-Project': 'research' } }]);
  assert.equal(result.items[0].id, 'available-model');
  assert.equal(JSON.stringify(result).includes('fixture-key'), false);
  await assert.rejects(service.probe({ connectionId: 'missing' }), { code: 'MODEL_CONNECTION_NOT_FOUND' });
  assert.equal(calls.length, 1);
});

test('a connection probe projects advertised thinking levels and keeps unknown models unspecified', async () => {
  const service = createModelService({
    configuration: configuration({}),
    credentials: { resolve: async () => ({}), set: async () => {} },
    fetchImpl: async () => ({ ok: true, json: async () => ({ data: [
      { id: 'limited', reasoning_efforts: ['low', 'medium', 'unrecognized'], default_reasoning_effort: 'medium' },
      { id: 'nested', effort: { supported_levels: ['low', 'high', 'max'], default_level: 'high' } },
      { id: 'flag', supports_reasoning_effort: true, default_reasoning_effort: 'high' },
      { id: 'plain', supports_reasoning_effort: false },
      { id: 'unknown' },
    ] }) }),
  });
  const { items } = await service.probe({ provider: 'openai', baseUrl: 'https://gateway.test/v1', apiKey: 'fixture-key' });
  assert.deepEqual(items.map(item => [item.id, item.reasoningLevels, item.defaultReasoningEffort]), [
    ['limited', ['low', 'medium'], 'medium'], ['nested', ['low', 'high', 'max'], 'high'],
    ['flag', undefined, 'high'], ['plain', [], undefined], ['unknown', undefined, undefined],
  ]);
});

test('effort probing uses the saved profile endpoint, authentication headers and Messages wire', async () => {
  const requests = [];
  const profile = { id: 'model', modelName: 'saved-model', provider: 'custom', baseUrl: 'https://gateway.test/v1',
    credentialName: 'MODEL_KEY', protocol: 'anthropic-messages', headers: { 'X-Project': 'research' } };
  const service = createModelService({
    configuration: configuration({ modelProfiles: [profile] }),
    credentials: { resolve: async () => ({ value: 'fixture-key' }) },
    fetchImpl: async (url, options) => {
      const body = JSON.parse(options.body);
      requests.push({ url: url.href, headers: options.headers, body });
      const supported = ['medium', 'max'].includes(body.output_config.effort);
      return new Response(JSON.stringify(supported ? { type: 'message', content: [] }
        : { error: { message: 'Invalid output_config.effort' } }), { status: supported ? 200 : 400 });
    },
  });
  const result = await service.probeEfforts({ profileId: 'model', modelName: 'saved-model', baseUrl: 'https://different.test/v1' });
  assert.equal(result.modelName, 'saved-model');
  assert.equal(result.wire, 'anthropic-messages');
  assert.deepEqual(result.outcomes, [
    { level: 'low', outcome: 'rejected' }, { level: 'medium', outcome: 'accepted' }, { level: 'high', outcome: 'rejected' },
    { level: 'xhigh', outcome: 'rejected' }, { level: 'max', outcome: 'accepted' },
  ]);
  assert.ok(requests.every(({ url, body, headers }) => url === 'https://gateway.test/v1/messages' && body.model === 'saved-model'
    && headers.get('x-api-key') === 'fixture-key' && headers.get('x-project') === 'research'));
});

test('wire checks bind saved credentials to their connection and leave uncertain Responses unchecked', async () => {
  const connection = { id: 'gateway', provider: 'ksyun', baseUrl: 'https://gateway.test/v1', credentialName: 'MODEL_KEY', headers: { 'X-Project': 'research' } };
  const requests = [];
  const service = createModelService({
    configuration: configuration({ modelConnections: [connection] }),
    credentials: { resolve: async () => ({ value: 'fixture-key' }) },
    fetchImpl: async (url, options) => {
      const { model } = JSON.parse(options.body);
      requests.push({ url: url.href, auth: options.headers.get('authorization'), apiKey: options.headers.get('x-api-key'), project: options.headers.get('x-project') });
      if (model === 'responses') return Response.json({ output: [] });
      if (model === 'chat' && url.pathname.endsWith('/chat/completions'))
        return Response.json({ choices: [{ message: { role: 'assistant', content: 'OK' } }] });
      return Response.json({ error: {} }, { status: model === 'chat' ? 404 : 429 });
    },
  });
  const identity = { connectionId: 'gateway', baseUrl: 'https://different.test/v1' };
  const { items } = await service.probeWire({ ...identity, models: ['responses', 'chat', 'limited'] });
  assert.deepEqual(items.map(item => item.wire), ['openai-responses', 'openai-completions', 'unknown']);
  const report = await service.probeEfforts({ ...identity, modelName: 'limited', detectWire: true });
  assert.equal(report.wire, 'unknown');
  assert.ok(report.outcomes.every(item => item.outcome === 'untested'));
  // Confirm Chat only after both other routes report that they are absent.
  const responses = requests.filter(({ url }) => url === 'https://gateway.test/v1/responses');
  const messages = requests.filter(({ url }) => url === 'https://gateway.test/v1/messages');
  const chat = requests.filter(({ url }) => url === 'https://gateway.test/v1/chat/completions');
  assert.equal(requests.length, 6);
  assert.equal(responses.length, 4);
  assert.equal(messages.length, 1);
  assert.equal(chat.length, 1);
  assert.ok([...responses, ...chat].every(({ auth, project }) => auth === 'Bearer fixture-key' && project === 'research'));
  assert.ok(messages.every(({ apiKey, project }) => apiKey === 'fixture-key' && project === 'research'));
});

test('a draft authenticated by headers never borrows the default credential for its endpoint', async () => {
  let calls = 0, savedReads = 0;
  const service = createModelService({
    configuration: configuration({}),
    credentials: { resolve: async () => { savedReads++; return { value: 'default-fixture' }; } },
    fetchImpl: async (url, options) => {
      calls++;
      assert.equal(url.origin, 'https://draft.test');
      assert.equal(options.headers.get('authorization'), null);
      assert.equal(options.headers.get('x-api-key'), 'draft-fixture');
      return Response.json({ output: [] });
    },
  });
  const result = await service.probeWire({ baseUrl: 'https://draft.test/v1', modelName: 'm', headers: { 'X-API-Key': 'draft-fixture' } });
  assert.equal(calls, 1);
  assert.equal(savedReads, 0);
  assert.equal(result.wire, 'openai-responses');
});

test('model service returns typed errors for missing credentials and unknown profiles', async () => {
  const service = createModelService({
    configuration: configuration({ modelProfiles: [{ id: 'missing', provider: 'custom', modelName: 'm', baseUrl: 'https://example.test/v1', credentialName: 'KEY_MISSING', enabled: true }] }),
    credentials: { resolve: async () => ({ value: '' }) },
  });
  await assert.rejects(() => service.profile('missing'), error => error.code === 'MODEL_CREDENTIAL_MISSING' && error.status === 409);
  await assert.rejects(() => service.profile('unknown'), error => error.code === 'MODEL_NOT_FOUND' && error.status === 404);
});

test('a DSH binding from another Studio profile cannot be reinterpreted as a model on this gateway', async () => {
  const id = 'dsh-' + 'a'.repeat(24);
  let calls = 0;
  const gateway = { id: 'gateway', modelName: 'model-a', default: true, baseUrl: 'https://example.test/v1' };
  const values = { modelProfiles: [gateway] };
  const service = createModelService({
    configuration: configuration(values),
    credentials: { resolve: async () => ({ value: 'test' }) },
    fetchImpl: async () => { calls++; return Response.json({ data: [{ id }] }); },
  });
  for (const name of ['model-a', id]) {
    gateway.modelName = name;
    await assert.rejects(service.profile(id), { code: 'MODEL_NOT_FOUND', status: 404, message: /重新绑定.*新建会话/ });
  }
  assert.equal(calls, 0);
  values.modelProfiles.push({ ...gateway, id, modelName: 'original', default: false });
  assert.equal((await service.profile(id)).modelName, 'original');
});

test('a model advertised by the configured gateway uses that profile credential without changing its default', async () => {
  const values = { modelProfiles: [{ id: 'gateway', modelName: 'model-a', baseUrl: 'https://example.test/v1', credentialName: 'GATEWAY', default: true }, { id: 'disabled', modelName: 'off', enabled: false }] };
  const service = createModelService({ configuration: configuration(values), credentials: { resolve: async name => ({ value: name === 'GATEWAY' ? 'test-key' : '' }) }, fetchImpl: async () => ({ ok: true, json: async () => ({ data: [{ id: 'model-a' }, { id: 'model-b' }] }) }) });
  const selected = await service.profile('model-b');
  assert.equal(selected.modelName, 'model-b'); assert.equal(selected.id, 'gateway'); assert.equal(selected.credentialName, 'GATEWAY');
  assert.equal((await service.profile('')).modelName, 'model-a');
  await assert.rejects(service.profile('unlisted'), { code: 'MODEL_NOT_FOUND' });
  await assert.rejects(service.profile('disabled'), { code: 'MODEL_NOT_FOUND' });
});

test('legacy credential-only configuration resolves the same default model advertised by settings', async () => {
  const service = createModelService({ configuration: configuration({ modelApiKey: 'legacy-key' }),
    credentials: { resolve: async () => null } });
  const selected = await service.profile('');
  assert.equal(selected.id, 'default');
  assert.equal(selected.modelName, 'deepseek-v4.1-flash');
  assert.equal(selected.apiKey, 'legacy-key');
});

test('an admitted gateway model survives catalog expiry but still refreshes credentials and honors revocation', async () => {
  let reads = 0, key = 'first', down = false;
  const gateway = { id: 'gateway', default: true, provider: 'ksyun', modelName: 'base', baseUrl: 'https://gateway.invalid/v1' };
  const values = { modelProfiles: [gateway] };
  const service = createModelService({ configuration: { resolve: async () => ({ values }) },
    credentials: { resolve: async () => ({ value: key }) }, fetchImpl: async () => {
      reads++; if (down) throw Error('catalog unavailable');
      return Response.json({ data: [{ id: 'directory-model' }] });
    } });
  const selected = await service.profile('directory-model'); assert.equal(reads, 1);
  const admittedModel = { profileId: selected.id, modelName: selected.modelName };
  down = true; key = 'rotated';
  const originalNow = Date.now;
  try {
    Date.now = () => originalNow() + 61000;
    const current = await service.profile('directory-model', { admittedModel });
    assert.equal(current.apiKey, 'rotated'); assert.equal(reads, 1);
    await assert.rejects(service.profile('unknown'), /catalog unavailable/);
    await assert.rejects(service.profile('directory-model', { admittedModel: { ...admittedModel, profileId: 'other' } }), /catalog unavailable/);
    values.modelProfiles.push({ ...gateway, id: 'disabled-model', modelName: 'directory-model', enabled: false });
    await assert.rejects(service.profile('directory-model', { admittedModel }), { code: 'MODEL_NOT_FOUND' });
  } finally { Date.now = originalNow; }
});

test('the wire probe resolves a named credential only for its saved endpoint and never writes configuration', async () => {
  const server = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      requests.push({ url: request.url, authorization: request.headers.authorization });
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ id: 'resp', status: 'completed', output: [] }));
    });
  });
  const requests = [];
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let updated = 0;
  try {
    const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
    const reads = [];
    const service = createModelService({
      configuration: { ...configuration({ modelProfiles: [{ baseUrl, credentialName: 'GATEWAY_KEY' }] }), update: async () => { updated += 1; } },
      credentials: { resolve: async name => { reads.push(name); return { value: 'sk-stored', source: 'env' }; } },
    });
    await assert.rejects(() => service.probeWire({ baseUrl: baseUrl + '/different', modelName: 'm', credentialName: 'GATEWAY_KEY' }),
      { code: 'MODEL_CONNECTION_CHANGED' });
    await assert.rejects(() => service.probeWire({ baseUrl, modelName: 'm', credentialName: 'UNRELATED_KEY' }),
      { code: 'MODEL_CONNECTION_CHANGED' });
    assert.deepEqual(reads, []);
    assert.equal(requests.length, 0);
    const result = await service.probeWire({
      baseUrl: `http://127.0.0.1:${server.address().port}/v1/`,
      modelName: 'kimi-k3.1-pro',
      credentialName: 'GATEWAY_KEY',
    });
    assert.deepEqual(result, {
      baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
      modelName: 'kimi-k3.1-pro',
      wire: 'openai-responses',
    });
    // The stored credential is used, and the probe is read-only.
    assert.equal(requests.length, 1);
    assert.equal(requests[0].authorization, 'Bearer sk-stored');
    assert.equal(requests[0].url, '/v1/responses');
    await service.probeWire({ baseUrl, modelName: 'anonymous' });
    assert.equal(requests[1].authorization, undefined);
    assert.deepEqual(reads, ['GATEWAY_KEY']);
    assert.equal(updated, 0, 'a probe must never write configuration');
  } finally {
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  }
});

test('the wire probe rejects an incomplete candidate before touching the network', async () => {
  const service = createModelService({
    configuration: configuration({ modelProfiles: [] }),
    credentials: { resolve: async () => ({ value: 'sk', source: 'env' }), set: async () => {} },
  });
  await assert.rejects(() => service.probeWire({ baseUrl: 'https://gw.test/v1', modelName: '  ' }), { code: 'MODEL_PROBE_INPUT_INVALID' });
  await assert.rejects(() => service.probeWire({ baseUrl: '', modelName: 'm' }), { code: 'MODEL_PROBE_INPUT_INVALID' });
});

test('model cards merge every enabled profile catalog and skip unreadable ones', async () => {
  const service = createModelService({
    routeMindActive: () => true,
    configuration: configuration({ modelProfiles: [
      { id: 'xingliu', connectionId: 'xingliu', provider: 'ksyun', modelName: 'deepseek-v4.1-flash', baseUrl: 'https://xl.test/v1', credentialName: 'K1', enabled: true },
      { id: 'broken', provider: 'openai', modelName: 'x', baseUrl: 'https://down.test/v1', credentialName: 'K2', enabled: true },
      { id: 'off', provider: 'openai', modelName: 'y', baseUrl: 'https://off.test/v1', credentialName: 'K3', enabled: false },
    ] }),
    credentials: { resolve: async () => ({ value: 'secret' }) },
    fetchImpl: async url => {
      if (!String(url).startsWith('https://xl.test/')) return { ok: false, status: 503 };
      return { ok: true, async json() { return { data: [{ id: 'deepseek-v4.1-flash', pricing: { prompt: '2.0元', completion: '8.0元' } }] }; } };
    },
  });
  const { cards, cardsByProvider } = await service.cards();
  assert.deepEqual(Object.keys(cards), ['deepseek-v4.1-flash']);
  assert.equal(cards['deepseek-v4.1-flash'].displayName, 'DeepSeek V4.1 Flash');
  assert.equal(cards['deepseek-v4.1-flash'].pricing.input, 2);
  assert.deepEqual(Object.keys(cardsByProvider), ['agentkit-studio-xingliu']);
});

test('RouteMind scores are a display-only request and price remains scoped to the selected gateway', async () => {
  const calls = [], started = Promise.withResolvers(), available = Promise.withResolvers();
  const service = createModelService({
    routeMindActive: () => true,
    configuration: configuration({ modelProfiles: [
      { id: 'route', connectionId: 'route', provider: 'custom', modelName: 'shared', baseUrl: 'https://fixture.test/prefix/v1', credentialName: 'ROUTE_KEY' },
      { id: 'direct', connectionId: 'direct', provider: 'custom', modelName: 'shared', baseUrl: 'https://direct.test/v1', credentialName: 'DIRECT_KEY' },
    ] }),
    credentials: { resolve: async name => ({ value: name }) },
    fetchImpl: async (url, init) => {
      calls.push([url, init.headers.Authorization, init.redirect]);
      if (url.endsWith('/routemind/models')) {
        started.resolve();
        return available.promise;
      }
      const routed = url.includes('fixture.test');
      return { ok: true, async json() { return { data: [null, {
        id: 'shared', context_length: 64000, owned_by: routed ? 'routemind' : 'direct',
        pricing: { prompt: routed ? '2元' : '7元', completion: '16.8元' },
      }] }; } };
    },
  });
  const selected = await service.profile('route');
  assert.equal((await service.capabilities(selected)).contextWindow, 64000);
  assert.equal(calls.length, 1);
  assert.equal((await service.catalog('route')).items[0].card, undefined);
  const pending = service.cards();
  await started.promise;
  assert.equal((await service.capabilities(selected)).contextWindow, 64000);
  available.resolve({ ok: true, async json() { return { models: [{ name: 'shared', scores: { speed: 66 } }] }; } });
  const { cards, cardsByProvider } = await pending;
  assert.equal(Object.hasOwn(cards, 'shared'), false);
  const routed = cardsByProvider['agentkit-studio-route'].shared;
  assert.equal(routed.pricing.input, 2);
  assert.equal(routed.scores.values.speed, 66);
  assert.equal(cardsByProvider['agentkit-studio-direct'].shared.pricing.input, 7);
  assert.deepEqual(calls.filter(([url]) => url.endsWith('/routemind/models')), [
    ['https://fixture.test/prefix/routemind/models', 'Bearer ROUTE_KEY', 'error'],
  ]);
});

test('model cards and pricing follow the live RouteMind plugin inventory', async () => {
  let entries = [];
  const pluginInventory = { list: async () => ({ entries }) };
  const calls = [];
  const candidate = { id: 'route', connectionId: 'route', provider: 'custom', modelName: 'glm-5.3', baseUrl: 'https://fixture.test/v1', credentialName: 'FIXTURE' };
  const service = createModelService({
    routeMindActive: () => isRouteMindPluginActive(pluginInventory),
    configuration: configuration({
      modelProfiles: [candidate],
      modelConnections: [{ id: 'route', provider: 'custom', baseUrl: 'https://fixture.test/v1', credentialName: 'FIXTURE' }],
    }),
    credentials: { resolve: async () => ({ value: 'fixture' }) },
    fetchImpl: async url => {
      calls.push(url);
      return { ok: true, json: async () => url.endsWith('/routemind/models')
        ? { models: [{ name: candidate.modelName, scores: { speed: 70 }, pricing_per_mtok: { input: 0.4, output: 1.25, cached_input: 0.08 } }] }
        : { data: [{ id: candidate.modelName, owned_by: 'routemind', context_length: 64000 }] } };
    },
  });
  const base = { moduleName: 'routemind-studio', enabled: true, fiberPhase: 'active' };
  const empty = { enabled: false, cards: {}, cardsByProvider: {} };
  for (const entry of [null, { ...base, enabled: false }, { ...base, fiberPhase: 'failed' }, { ...base, moduleName: 'another-plugin' }]) {
    entries = entry ? [entry] : [];
    assert.deepEqual(await service.cards(), empty);
  }
  assert.deepEqual(calls, []);
  assert.equal((await service.catalog('route', { includeCards: true })).items[0].card, undefined);
  assert.equal((await service.capabilities(await service.profile('route'))).contextWindow, 64000);
  entries = [base];
  const active = await service.cards();
  assert.equal(active.enabled, true);
  const card = active.cardsByProvider['agentkit-studio-route']['glm-5.3'];
  assert.equal(card.scores.values.speed, 70);
  assert.deepEqual(card.pricing, { currency: 'USD', unit: '1M tokens', input: 0.4, output: 1.25, cachedInput: 0.08, tiered: false });
  entries = [{ ...base, enabled: false }];
  assert.deepEqual(await service.cards(), empty);
  assert.equal((await service.probe({ ...candidate, apiKey: 'fixture' })).items[0].card, undefined);
  assert.deepEqual(calls.filter(url => url.endsWith('/routemind/models')), ['https://fixture.test/routemind/models']);
  assert.equal(await isRouteMindPluginActive({ list: async () => { throw Error('unavailable'); } }), false);
  assert.equal(await isRouteMindPluginActive(), false);
});

test('ambiguous legacy routes cannot attach another gateway price or use the StarOrigin Harness route', async () => {
  // `a.b`/`a_b` normalize onto one route and `harness-service` is reserved, so
  // only `valid` yields a usable route.
  const profiles = ['a.b', 'a_b', 'harness-service', 'valid'].map(id => ({ id, connectionId: id, provider: 'custom',
    modelName: 'same-model', baseUrl: 'https://gateway.test/v1', credentialName: id }));
  const reads = [];
  const service = createModelService({
    routeMindActive: () => true,
    configuration: configuration({ modelProfiles: profiles }),
    credentials: { resolve: async value => { reads.push(value); return { value }; } },
    fetchImpl: async () => Response.json({ data: [{ id: 'same-model', pricing: { prompt: '5元', completion: '10元' } }] }),
  });
  const { cards, cardsByProvider } = await service.cards();
  assert.deepEqual(reads, ['valid']);
  assert.deepEqual(cards, {});
  assert.deepEqual(Object.keys(cardsByProvider), ['agentkit-studio-valid']);
  assert.equal(cardsByProvider['agentkit-studio-valid']['same-model'].pricing.input, 5);
});

test('disabling RouteMind during card loading returns the same plain catalog without another fetch', async () => {
  let enabled = true;
  const reads = [];
  const service = createModelService({
    routeMindActive: () => enabled,
    configuration: configuration({ modelProfiles: [{ id: 'gateway', provider: 'custom', modelName: 'same-model', baseUrl: 'https://gateway.test/v1' }] }),
    credentials: { resolve: async () => ({ value: 'fixture' }) },
    fetchImpl: async url => {
      reads.push(url);
      if (url.endsWith('/routemind/models')) { enabled = false; return Response.json({ models: [] }); }
      return Response.json({ data: [{ id: 'same-model', owned_by: 'routemind' }] });
    },
  });
  const result = await service.catalog('gateway', { includeCards: true });
  assert.equal(result.items[0].card, undefined);
  assert.deepEqual(reads, ['https://gateway.test/v1/models', 'https://gateway.test/routemind/models']);
});

test('Auto prefers its own scores, then scored directory models or the RouteMind benchmark catalog', async () => {
  let enabled = true;
  let models = [{ name: 'auto', scores: { speed: 92 } }, { name: 'glm-5.3', scores: { speed: 66 } }];
  const calls = [];
  const price = { inputMicrosPerMillion: 2000000, outputMicrosPerMillion: 8000000 };
  const dimensions = Object.fromEntries(['toolUse', 'toolAssistedReasoning', 'workflowAutomation', 'repositoryCoding']
    .map(key => [key, { benchmark: key }]));
  const service = createModelService({
    configuration: configuration({}), credentials: { resolve: async () => null },
    routeMindActive: () => enabled, routeMindGateway: () => ({ baseUrl: 'https://route.test/prefix/v1', apiKey: 'fixture' }),
    fetchImpl: async (url, options) => {
      calls.push(url);
      assert.equal(options.headers.Authorization, 'Bearer fixture');
      assert.equal(options.redirect, 'error');
      return Response.json(url.endsWith('/routemind/models') ? { models } : {
        version: 'starflow-test', dimensions, models: [
          { id: 'a', price, scores: { toolUse: 70, repositoryCoding: 80 } },
          { id: 'b', price, scores: { toolUse: 90, toolAssistedReasoning: 68 } },
          { id: 'reference-only', scores: { toolUse: 100, workflowAutomation: 99 } },
        ],
      });
    },
  });
  assert.equal((await service.cards()).routeMindAutoScores.values.speed, 92);
  models = [{ name: 'first', scores: { speed: 60 } }, { name: 'second', scores: { speed: 80 } },
    { name: 'auto-balance', scores: { speed: 100 } }];
  const directory = (await service.cards()).routeMindAutoScores;
  assert.equal(directory.values.speed, 70);
  assert.match(directory.source, /2 个模型/);
  assert.equal(calls.filter(url => url.endsWith('/catalog')).length, 1);
  models = [{ name: 'glm-5.3' }];
  const benchmark = (await service.cards()).routeMindAutoScores;
  assert.ok(calls.includes('https://route.test/prefix/v1/catalog'));
  assert.equal((await service.cards()).sharedScores.a.values.repositoryCoding, 80);
  assert.deepEqual(benchmark.values, { toolUse: 80, toolAssistedReasoning: 68, workflowAutomation: null, repositoryCoding: 80 });
  enabled = false;
  assert.equal((await service.cards()).routeMindAutoScores, undefined);
});
