import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parse } from 'yaml';
import { Context } from '@deepseek-ai/cordis';
import StudioModelRegistration from '../src/host/services/model-registration.mjs';
import { createModelEditor, modelFromListing } from '../src/client/dsh/model-editor.mjs';
import { DEFAULT_KSYUN_MODEL, dshModelRoute, KSYUN_DEFAULT_ROUTE } from '../src/model-route.mjs';
import { storedModelProfiles } from '../src/global-config.mjs';
import { createModelService } from '../src/model-service.mjs';
import { nativeModelProfiles, useNativeModelConfiguration } from '../src/host/services/native-model-settings.mjs';
import { createModelBridge } from '../src/client/dsh/model-bridge.mjs';
import { lookupModelCapabilities } from '../src/model-capability-catalog.mjs';

const legacy = { id: 'stable-id', provider: 'custom', connectionId: 'studio', modelName: 'chat', baseUrl: 'https://original.test/v1',
  credentialName: 'ORIGINAL_KEY', headers: { Authorization: 'local-fixture' }, apiKey: 'old', codexApi: 'chat-completions' };
const route = dshModelRoute(legacy);

test('first-use Kingsoft setup discovers with the typed key, respects an existing default and rejects an unusable catalog', async () => {
  const entries = parse(await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8'));
  const base = entries.find(entry => entry.id === 'llm-pi-ai').config;
  const docs = [{ ns: 'llm-pi-ai', base, user: {}, value: base, revision: 1,
    schema: { refs: { model: { dict: { defaultReasoningEffort: {} } } } } },
    { ns: 'agent-default-model', user: { provider: 'existing' }, revision: 2 }];
  const writes = [];
  const stored = new Map();
  let models = [];
  const bridge = createModelBridge({ hostRemote: {
    probeModelEndpoint: async probe => {
      assert.equal(probe.chatOnly, true); assert.equal(probe.apiKey, 'test-catalog-key');
      assert.equal(probe.baseUrl, 'https://kspmas.ksyun.com/v1'); return { items: models };
    },
  } }).createDshModelBridge({ remote: {
    settings: { describe: async () => ({ ok: true, value: { namespaces: docs } }),
      mutate: async (ns, ops) => { writes.push([ns, ops]); return { ok: true, value: { revision: 2 } }; } },
    credentials: { set: async (name, value) => { stored.set(name, value); return { ok: true }; },
      describe: async names => ({ ok: true, value: Object.fromEntries(names.map(name => [name, { configured: stored.has(name) }])) }) },
  } });
  await assert.rejects(bridge.connectKingsoftPreset('test-catalog-key'), /暂无可用的对话模型/);
  assert.equal(writes.length, 0); assert.equal(stored.size, 0);
  models = [{ id: 'another-chat', name: 'Another chat', input: ['text', 'image'], contextWindow: 65536, maxOutputTokens: 8192 }];
  await bridge.connectKingsoftPreset('test-catalog-key');
  assert.deepEqual(writes.map(([ns]) => ns), ['llm-pi-ai']);
  const value = writes[0][1][0].value;
  assert.equal(value.displayName, '金山云模型服务');
  assert.deepEqual(value.models.map(({ id, name, input }) => ({ id, name, input })), [
    { id: 'another-chat', name: 'Another chat', input: ['text', 'image'] }]);
  assert.equal(value.models[0].reasoningEfforts, false);
  assert.equal(value.models[0].defaultReasoningEffort, undefined);
  assert.deepEqual([...stored.keys()], [base.providers[KSYUN_DEFAULT_ROUTE].apiKeyEnv]);
  models = [{ id: 'deepseek-v4.1-flash-1017', name: 'Flash 1017' }, { id: 'deepseek-v4.1-flash-1214', name: 'Flash 1214' }];
  docs[1].user = {};
  await bridge.connectKingsoftPreset('test-catalog-key');
  const [selected] = writes.at(-2)[1][0].value.models;
  assert.equal(selected.id, 'deepseek-v4.1-flash-1214');
  const catalog = lookupModelCapabilities({ baseUrl: base.providers[KSYUN_DEFAULT_ROUTE].baseURL, modelName: selected.id });
  assert.deepEqual(Object.keys(selected.reasoningEfforts), catalog.efforts);
  assert.equal(selected.defaultReasoningEffort, 'high');
  const defaultEffort = () => writes.at(-1)[1].find(op => op.path[0] === 'reasoningEffort');
  assert.equal(defaultEffort().value, 'high');
  base.providers[KSYUN_DEFAULT_ROUTE].models[0].defaultReasoningEffort = 'low';
  await bridge.connectKingsoftPreset('test-catalog-key');
  assert.equal(defaultEffort().value, 'low');
  models[1].reasoningEfforts = false;
  await bridge.connectKingsoftPreset('test-catalog-key');
  assert.equal(writes.at(-2)[1][0].value.models[0].reasoningEfforts, false);
  assert.equal(defaultEffort().op, 'unset');
});
const original = { baseURL: legacy.baseUrl, api: 'openai-completions', apiKeyEnv: legacy.credentialName, models: [{ id: 'chat' }] };
const namespaces = providers => [{ ns: 'llm-pi-ai', user: { providers }, value: { providers: { [route]: { baseURL: 'http://localhost:1' } } } },
  { ns: 'agent-default-model', value: { provider: route, model: 'chat' } }];

test('model settings are editable before runtime discovery and never import a runtime proxy over local settings', async () => {
  const ok = value => ({ ok: true, value });
  const docs = namespaces({ [route]: original });
  const catalog = Promise.withResolvers();
  let reads = 0;
  const editor = createModelEditor({ remote: {
    settings: { describe: async () => ok({ namespaces: docs }) },
    llm: { listConfigurableProviders: async () => ok([]) },
    credentials: { describe: async () => ok({ [original.apiKeyEnv]: { configured: true } }) },
    models: { catalog: () => { reads++; return catalog.promise; } },
  } });
  const local = await editor.read();
  assert.equal((await editor.readCatalog(local, false)).providers[0].credential.configured, true);
  assert.equal(reads, 0);
  docs[0].user.providers.native = { apiKeyEnv: 'NATIVE_KEY' };
  const next = await editor.read();
  const pending = editor.readCatalog(next, true);
  assert.equal(reads, 1);
  assert.equal(next.providers[0].baseURL, original.baseURL);
  assert.equal(next.current.model, 'chat');
  catalog.resolve(ok({ default: { provider: route, model: 'old' }, groups: [
    { id: route, models: [{ id: 'old' }] }, { id: 'native', models: [{ id: 'n' }] }, { id: 'ksxc', models: [{ id: 'k' }] },
  ] }));
  const result = await pending;
  assert.equal(result.current.model, 'chat');
  assert.deepEqual(result.providers.map(p => p.models[0].id), ['chat', 'n']);
  assert.deepEqual(result.ksxcModels, [{ id: 'k' }]);
  assert.deepEqual(next.providers[1].models, []);
  assert.deepEqual((await editor.readCatalog(next, false)).ksxcModels, []);
});

test('settings share an in-flight read and discard late results after changing Host', async () => {
  const ok = value => ({ ok: true, value });
  const first = Promise.withResolvers();
  let calls = 0;
  const editor = createModelEditor({ remote: {
    settings: { describe: () => ++calls === 1 ? first.promise : ok({ namespaces: namespaces({}) }) },
    llm: { listConfigurableProviders: async () => ok([]) },
    credentials: { describe: async () => ok({}) },
  } });
  const warming = editor.read();
  const opening = editor.read();
  assert.equal(calls, 1);
  editor.invalidate();
  const next = await editor.read();
  assert.deepEqual(next.providers, []);
  first.resolve(ok({ namespaces: namespaces({ [route]: original }) }));
  await Promise.all([warming, opening].map(read => assert.rejects(read, /配置已经变更/)));
  assert.equal(editor.snapshot(), next);
  editor.invalidate();
  assert.equal(editor.snapshot(), undefined);
});

test('a failed runtime directory retries without exposing the previous account’s cached models', async () => {
  const local = { providers: [] };
  let attempts = 0;
  const snapshot = { status: 'error', value: { groups: [{ id: 'ksxc', models: [{ id: 'old' }] }] } };
  const editor = createModelEditor({ directories: () => ({
    catalogState: { getSnapshot: () => snapshot },
    readCatalog: async () => snapshot,
    refreshCatalog: async () => {
      if (++attempts === 2) Object.assign(snapshot, { status: 'ready', value: { groups: [] } });
    },
  }) });
  await assert.rejects(editor.readCatalog(local, true), /运行时模型/);
  assert.deepEqual((await editor.readCatalog(local, true)).ksxcModels, []);
  assert.equal(attempts, 2);
});

test('Studio allows only the offline pi-ai catalog on the native discovery surface', async t => {
  let invoke;
  const ctx = new Context();
  ctx.provide('studioModelRegistry', { native: { registerModelDiscovery(ns, callback) { invoke = callback; } } });
  const fiber = ctx.plugin(StudioModelRegistration);
  await fiber.await();
  t.after(() => fiber.dispose());
  const calls = [];
  ctx.get('llm').registerModelDiscovery('llm-pi-ai', request => calls.push(request));
  for (const baseURL of [original.baseURL, 'https://other.test/v1'])
    assert.throws(() => invoke({ provider: route, baseURL }), /Studio/);
  invoke({ provider: 'openai', apiKey: 'draft', headers: { Authorization: 'draft' } });
  assert.deepEqual(calls, [{ provider: 'openai' }]);
});

test('Studio probes only the persisted gateway, never the inference relay or an address supplied with a saved key', async () => {
  const docs = namespaces({ [route]: { ...original, headers: { 'X-Team': 'local' } } });
  docs[0].revision = 4;
  const calls = [];
  let resolutions = 0;
  const configuration = useNativeModelConfiguration({}, {
    settings: () => ({ describe: () => docs }),
    credentials: { resolve: async () => { resolutions++; return { value: 'stored' }; } },
  });
  const models = createModelService({ configuration, fetchImpl: async (url, options) => {
    calls.push([url, new Headers(options.headers).get('authorization'), options.headers['X-Team'], options.redirect]);
    return Response.json({ data: [
      { id: 'chat', context_length: '1024k', max_completion_tokens: '384k', architecture: { input_modalities: ['文字', '图片'], output_modalities: ['文字'] } },
      { id: 'chat' }, { id: 'bge-m3' }, { id: 'qwen3-embedding-8b' }, { id: 'reranker' }, { id: 'pictures', output_modalities: ['image'] },
    ] });
  } });
  const request = { nativeRoute: route, baseUrl: original.baseURL, revision: 4, chatOnly: true };
  for (const change of [{ revision: 3 }, { baseUrl: 'https://other.test/v1' }, { nativeRoute: 'missing' }]) {
    await assert.rejects(models.probe({ ...request, ...change }), { code: 'MODEL_CONNECTION_CHANGED' });
    await assert.rejects(models.probeWire({ ...request, ...change, modelName: 'chat' }), { code: 'MODEL_CONNECTION_CHANGED' });
  }
  assert.equal(resolutions, 0);
  const { items } = await models.probe(request);
  assert.deepEqual(items.map(m => [m.id, m.input, m.contextWindow, m.maxOutputTokens]), [['chat', ['text', 'image'], 1048576, 393216]]);
  await models.probe({ ...request, apiKey: 'typed' });
  assert.equal(resolutions, 1);
  assert.deepEqual(calls, ['stored', 'typed'].map(key => [original.baseURL + '/models', 'Bearer ' + key, 'local', 'error']));
});

test('saved Anthropic routes use the same versioned model and message paths as pi-ai', async () => {
  const api = 'anthropic-messages';
  const root = 'https://gateway.test/team';
  for (const baseURL of [root, root + '/v1']) {
    const docs = namespaces({ [route]: { ...original, baseURL, api } });
    docs[0].revision = 1;
    const configuration = useNativeModelConfiguration({}, {
      settings: () => ({ describe: () => docs }), credentials: { resolve: async () => ({ value: 'fixture' }) },
    });
    const requests = [];
    const service = createModelService({ configuration, fetchImpl: async (url, options) => {
      requests.push([String(url), new Headers(options.headers).get('x-api-key')]);
      return Response.json(options.method === 'POST' ? { type: 'message', content: [] } : { data: [{ id: 'chat' }] });
    } });
    const saved = { nativeRoute: route, baseUrl: baseURL, revision: 1, chatOnly: true };
    await service.probe(saved);
    assert.equal((await service.probeWire({ ...saved, modelName: 'chat', onlyProtocol: api })).wire, api);
    assert.deepEqual(requests, ['models', 'messages'].map(path => [root + '/v1/' + path, 'fixture']));
    assert.equal(nativeModelProfiles(docs)[0].baseUrl, root + '/v1');
  }
});

test('a header-only route does not adopt a derived key when renamed, discovered or used for inference', async () => {
  const headers = { 'X-API-Key': 'header-fixture' };
  const team = { ...original, displayName: 'Team', headers };
  delete team.apiKeyEnv;
  const docs = namespaces({ team });
  const ok = value => ({ ok: true, value });
  const editor = createModelEditor({ remote: {
    settings: { describe: async () => ok({ namespaces: docs }), mutate: async (ns, ops) => {
      for (const op of ops) team[op.path.at(-1)] = op.value;
      return ok();
    } },
    llm: { listConfigurableProviders: async () => ok([]) }, models: { catalog: async () => ok({ groups: [] }) },
  } });
  const state = await editor.read();
  await editor.save(state, { ...state.providers[0], displayName: 'Renamed' });
  assert.equal(team.displayName, 'Renamed');
  assert.equal(team.apiKeyEnv, undefined);
  const reads = [];
  const credentials = { resolve: async name => { reads.push(name); return { value: 'unrelated' }; } };
  const configuration = useNativeModelConfiguration({ resolve: async () => ({ values: {} }), describe: async () => ({}) },
    { settings: () => ({ describe: () => docs }), credentials });
  const service = createModelService({ configuration, credentials, fetchImpl: async (_, options) => {
    assert.deepEqual(options.headers, headers);
    return Response.json({ models: { alias: { limit: { context: '32K', output: '4K' } }, small: { context_length: 4096 }, revision: 17, unavailable: null } });
  } });
  const { items } = await service.probe({ nativeRoute: 'team', baseUrl: original.baseURL, revision: docs[0].revision, chatOnly: true });
  const models = items.map(item => modelFromListing(item, state.providers[0]));
  assert.deepEqual(models.map(m => [m.id, m.contextWindow, m.maxTokens]), [['alias', 32768, 4096], ['small', 4096, 4096]]);
  assert.deepEqual((await service.profile('chat')).headers, headers);
  assert.ok(!JSON.stringify(await service.settings()).includes('header-fixture'));
  assert.deepEqual(reads, []);
});

test('disabled native models cannot re-enter a legacy binding via the default catalog', async () => {
  const docs = namespaces({ [route]: { ...original, models: [{ id: 'chat' }, { id: 'paused' }] } });
  docs.push({ ns: 'agentkit-model-registry', user: { disabled: { [route]: ['paused'] } } });
  const credentials = { resolve: async () => ({ value: 'local' }) };
  const configuration = useNativeModelConfiguration({ resolve: async () => ({ values: {} }) },
    { settings: () => ({ describe: () => docs }), credentials });
  const service = createModelService({ configuration, credentials, fetchImpl: async () => Response.json({ data: [{ id: 'chat' }, { id: 'paused' }] }) });
  const active = await service.profile('');
  await assert.rejects(service.profile('paused'), { code: 'MODEL_NOT_FOUND' });
  await assert.rejects(service.profile('paused', { admittedModel: { profileId: active.id, modelName: 'paused' } }), { code: 'MODEL_NOT_FOUND' });
  assert.deepEqual((await service.catalog('')).items.map(m => m.id), ['chat']);
  docs.at(-1).user.disabled = {};
  assert.equal((await service.profile('paused')).modelName, 'paused');
});

test('changing provider endpoint stages an independent key and removes only that key on a write conflict', async () => {
  const provider = { route, displayName: 'Gateway', ...original, headers: { 'X-Team': 'old' } };
  const docs = namespaces({ [route]: provider });
  const keys = new Map([[original.apiKeyEnv, 'stored']]);
  const editor = createModelEditor({ hostRemote: { probeModelEndpoint: () => assert.fail() }, remote: {
    settings: {
      describe: async () => ({ ok: true, value: { namespaces: docs } }),
      mutate: async (ns, ops) => {
        const ref = ops.find(op => op.path.at(-1) === 'apiKeyEnv').value;
        assert.notEqual(ref, original.apiKeyEnv);
        assert.equal(keys.get(ref), 'typed');
        assert.equal(ops.find(op => op.path.at(-1) === 'headers').op, 'unset');
        return { ok: false, error: { code: 'settings/conflict' } };
      },
    },
    credentials: {
      set: async (ref, value) => ({ ok: true, value: keys.set(ref, value) }),
      unset: async ref => ({ ok: true, value: keys.delete(ref) }),
    },
  } });
  const state = { ns: docs[0], providers: [provider] };
  const moved = { ...provider, baseURL: 'https://other.test/v1' };
  await assert.rejects(editor.discover(state, moved, ''), /单独填写/);
  await assert.rejects(editor.save(state, moved, 'typed'), /已经变更/);
  assert.deepEqual([...keys], [[original.apiKeyEnv, 'stored']]);
});

test('a replacement endpoint cannot inherit either the built-in key or a derived key from the old route', () => {
  const replacement = { baseURL: 'https://gateway.example/v1', api: 'openai-completions', models: [{ id: 'custom' }] };
  const docs = namespaces({ [KSYUN_DEFAULT_ROUTE]: replacement });
  docs[0].base = { providers: { [KSYUN_DEFAULT_ROUTE]: { baseURL: 'https://kspmas.ksyun.com/v1', apiKeyEnv: 'KSYUN_KEY' } } };
  assert.deepEqual(nativeModelProfiles(docs), []);
  replacement.apiKeyEnv = 'NEW_GATEWAY_KEY';
  const [custom] = nativeModelProfiles(docs);
  assert.equal(custom.credentialName, 'NEW_GATEWAY_KEY');
  assert.equal(custom.baseUrl, replacement.baseURL);
});

test('native provider edits retain Agent resource IDs while endpoints and keys follow current settings', async () => {
  let provider = original;
  const stored = { resolve: async () => ({ values: { modelProfiles: [legacy], modelProfileKeys: { ORIGINAL_KEY: 'old' }, modelApiKey: 'old' } }),
    describe: async () => ({ modelProfiles: [legacy], cloudAccountConfigured: true }) };
  const keys = new Map([[legacy.credentialName, 'rotated']]);
  const credentials = { describe: async name => ({ configured: keys.has(name) }), resolve: async name => ({ value: keys.get(name) }),
    set: () => assert.fail('a legacy API key was reapplied') };
  const configuration = useNativeModelConfiguration(stored, { settings: () => ({ describe: () => namespaces(provider ? { [route]: provider } : {}) }), credentials });
  const models = createModelService({ configuration, credentials });
  assert.equal((await models.profile(legacy.id)).apiKey, 'rotated');
  assert.deepEqual((await models.profile(legacy.id)).headers, legacy.headers);
  assert.ok(!JSON.stringify(await models.settings()).includes('local-fixture'));
  provider = { ...provider, baseURL: 'https://changed.test/v1', apiKeyEnv: 'CHANGED_KEY', api: 'openai-responses',
    models: [{ id: 'chat', name: 'Renamed', input: ['text', 'image'], contextWindow: 4096, maxTokens: 1024 }] };
  keys.set('CHANGED_KEY', 'current');
  const profile = await models.profile(legacy.id);
  assert.equal(profile.apiKey, 'current');
  assert.equal(profile.protocol, 'openai-responses');
  assert.equal(profile.dshProvider, route);
  assert.equal(profile.headers, undefined);
  assert.equal(profile.codexApi, undefined);
  assert.deepEqual(profile.input, ['text', 'image']);
  assert.equal(profile.contextWindow, 4096);
  assert.equal(profile.maxOutputTokens, 1024);
  keys.delete('CHANGED_KEY');
  await models.sync();
  await assert.rejects(models.profile(legacy.id), { code: 'MODEL_CREDENTIAL_MISSING' });
  provider = undefined;
  assert.deepEqual((await models.settings()).modelProfiles, []);
  assert.deepEqual((await configuration.resolve()).values.modelProfiles, []);
  await assert.rejects(models.profile(''), { code: 'MODEL_NOT_FOUND' });
});

test('new native provider identities are stable and reserved or nonportable adapters are omitted', () => {
  const provider = { ...original, models: [{ id: 'a' }, { id: 'b' }] };
  const invalidEndpoint = new URL('https://not-an-endpoint.test');
  invalidEndpoint.username = 'disallowed';
  const routes = { work: provider, 'routemind-auto': provider, 'agentkit-studio-harness-service': provider,
    malformed: { ...provider, baseURL: invalidEndpoint.href } };
  const profiles = nativeModelProfiles(namespaces(routes));
  assert.equal(profiles.length, 2);
  assert.equal(dshModelRoute(profiles[0]), 'work');
  assert.notEqual(profiles[0].id, profiles[1].id);
  assert.equal(profiles[0].id, nativeModelProfiles(namespaces({ work: { ...provider, displayName: 'after rename' } }))[0].id);
  assert.equal(nativeModelProfiles([]), undefined);
});

test('legacy scalar settings resolve the same default resource ID as the directory', async () => {
  const single = { id: 'default', provider: 'ksyun', baseUrl: 'http://kspmas.ksyun.com/v1',
    modelName: 'deepseek-v4.1-flash', credentialName: 'AGENTKIT_MODEL_API_KEY' };
  const document = namespaces({ [dshModelRoute(single)]: { api: 'openai-completions', baseURL: single.baseUrl,
    apiKeyEnv: single.credentialName, models: [{ id: single.modelName }] } });
  const configuration = useNativeModelConfiguration({
    resolve: async () => ({ values: {} }), describe: async () => ({ modelProfiles: [single] }),
  }, { settings: () => ({ describe: () => document }), credentials: { describe: async () => ({ configured: false }) } });
  assert.equal((await configuration.describe()).modelProfiles[0].id, 'default');
  assert.equal((await configuration.resolve()).values.modelProfiles[0].id, 'default');
});

test('the Kingsoft preset can be connected with just its own key and preserves existing selections', async () => {
  const entries = parse(await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8'));
  const base = entries.find(entry => entry.id === 'llm-pi-ai').config;
  const [single] = storedModelProfiles({});
  assert.equal(dshModelRoute(single), KSYUN_DEFAULT_ROUTE);
  const preset = base.providers[KSYUN_DEFAULT_ROUTE];
  assert.equal(DEFAULT_KSYUN_MODEL, 'deepseek-v4.1-flash-1214');
  assert.equal(preset.models[0].id, DEFAULT_KSYUN_MODEL);
  assert.equal(preset.models[0].name, 'DeepSeek V4.1 Flash 1214');
  assert.equal(preset.displayName, '金山云模型服务');
  assert.equal(preset.baseURL, 'https://kspmas.ksyun.com/v1');
  assert.equal(preset.apiKeyEnv, 'AGENTKIT_KSYUN_MODEL_API_KEY');
  // A native edit merges this base with the saved protocol, including on upgraded profiles.
  assert.equal(Object.hasOwn(preset.compat, 'supportsStore'), false);
  const docs = namespaces({ [KSYUN_DEFAULT_ROUTE]: { apiKeyEnv: 'PRESET_KEY' } });
  docs[0].base = base;
  const [profile] = nativeModelProfiles(docs, [single]);
  assert.match(profile.id, /^dsh-/);
  assert.equal(profile.provider, 'ksyun');
  assert.equal(profile.baseUrl, preset.baseURL);
  assert.equal(profile.credentialName, 'PRESET_KEY');
  assert.equal(profile.modelName, DEFAULT_KSYUN_MODEL);
  assert.equal(profile.default, false);
  assert.equal(profile.defaultReasoningEffort, 'high');
  docs[0].user.providers[KSYUN_DEFAULT_ROUTE].models = [{ id: DEFAULT_KSYUN_MODEL }];
  assert.equal(nativeModelProfiles(docs, [single])[0].reasoningEfforts, undefined);
  delete docs[0].user.providers[KSYUN_DEFAULT_ROUTE];
  assert.deepEqual(nativeModelProfiles(docs, [single]), []);
  const savedRoute = 'agentkit-studio-ksyun-https-kspmas-ksyun-com-v1';
  docs[0].user.providers[savedRoute] = { ...preset, models: [{ id: single.modelName }], apiKeyEnv: 'EXISTING_KEY' };
  const [upgraded] = nativeModelProfiles(docs, [single]);
  assert.equal(upgraded.dshProvider, savedRoute);
  assert.equal(upgraded.id, single.id);
  assert.equal(upgraded.credentialName, 'EXISTING_KEY');
  const vault = new Set();
  const baseOnly = [{ ns: 'llm-pi-ai', base, user: {} }];
  const configuration = useNativeModelConfiguration({
    describe: async () => ({ modelConfigured: false, modelProfiles: [single] }), resolve: async () => ({ values: {} }),
  }, { settings: () => ({ describe: () => baseOnly }), credentials: { describe: async name => ({ configured: vault.has(name) }) } });
  assert.equal((await configuration.describe()).modelConfigured, false);
  vault.add(preset.apiKeyEnv);
  assert.deepEqual((await configuration.describe()).nativeModelProviders, [KSYUN_DEFAULT_ROUTE]);
  assert.equal((await configuration.resolve()).values.modelProfiles[0].credentialName, preset.apiKeyEnv);
  const settings = await configuration.describe();
  assert.equal(settings.modelProfiles[0].id, profile.id);
  const service = createModelService({ configuration, credentials: { resolve: async () => ({ value: 'test-preset-key' }) } });
  assert.equal((await service.profile('default')).modelName, DEFAULT_KSYUN_MODEL);
  assert.equal((await service.profile(profile.id)).modelName, DEFAULT_KSYUN_MODEL);
  vault.clear();
  assert.equal((await configuration.describe()).modelConfigured, false);
});

test('an upgraded Agent bound to default keeps the saved Kingsoft model on its original route', async () => {
  const saved = 'deepseek-v4.1-flash-1017';
  const docs = namespaces({ [KSYUN_DEFAULT_ROUTE]: { ...original, baseURL: 'https://kspmas.ksyun.com/v1',
    models: [{ id: saved }] } });
  docs[1].value = { provider: KSYUN_DEFAULT_ROUTE, model: saved };
  const configuration = useNativeModelConfiguration({ resolve: async () => ({ values: {} }) },
    { settings: () => ({ describe: () => docs }), credentials: { describe: async () => ({ configured: true }) } });
  const service = createModelService({ configuration, credentials: { resolve: async () => ({ value: 'local-test-key' }) },
    fetchImpl: async () => { throw new Error('a saved default should resolve offline'); } });
  assert.equal((await service.profile('default')).modelName, saved);
  docs[0].user.providers[KSYUN_DEFAULT_ROUTE].models.unshift({ id: DEFAULT_KSYUN_MODEL });
  assert.equal((await service.profile('default')).modelName, saved);
  docs[1].value.model = DEFAULT_KSYUN_MODEL;
  assert.equal((await service.profile('default')).modelName, DEFAULT_KSYUN_MODEL);
  assert.equal((await service.profile(saved)).modelName, saved);
});

test('an explicitly configured built-in provider can use its native catalog', async () => {
  const docs = namespaces({ anthropic: { apiKeyEnv: 'ANTHROPIC_API_KEY' } });
  const configuration = useNativeModelConfiguration({
    resolve: async () => ({ values: {} }), describe: async () => ({ modelProfiles: [] }),
  }, { settings: () => ({ describe: () => docs }), credentials: { describe: async () => ({ configured: true }) } });
  const settings = await configuration.describe();
  assert.deepEqual(settings.modelProfiles, []);
  assert.deepEqual(settings.nativeModelProviders, ['anthropic']);
  assert.equal(settings.modelConfigured, true);
  assert.deepEqual((await configuration.resolve()).values.nativeModelCredentialNames, ['ANTHROPIC_API_KEY']);
});

test('a resource-library create retries native registration without restoring removed providers or models', async () => {
  const native = { user: { providers: {} }, ns: 'llm-pi-ai', revision: 'r1' };
  const values = { modelProfiles: [legacy] };
  const store = { describe: async () => ({ modelProfiles: values.modelProfiles }), resolve: async () => ({ values }),
    update: async patch => Object.assign(values, patch) };
  let fail = true;
  const host = { describe: () => [native], mutate: async (_name, [operation], revision) => {
    assert.equal(revision, 'r1');
    if (fail) throw new Error('concurrent native change');
    native.user.providers[operation.path[1]] = operation.value;
  } };
  const credentials = { resolve: async () => ({}), set: async () => {}, describe: async () => ({ configured: false }) };
  const configuration = useNativeModelConfiguration(store, { settings: () => host, credentials });
  const service = createModelService({ configuration, storedConfiguration: store, credentials });
  const resource = { name: 'new-model', spec: { model: 'new', endpointUrl: 'https://new.test/v1', credentialRef: 'env://NEW_KEY' } };
  await assert.rejects(service.create(resource), /concurrent native change/);
  fail = false;
  assert.equal((await service.create(resource)).resourceId, 'new-model');
  assert.deepEqual((await service.settings()).modelProfiles.map(item => item.id), ['new-model']);
  await assert.rejects(service.create(resource), { code: 'MODEL_PROFILE_EXISTS' });
  assert.equal(values.modelProfiles.length, 2);
});

test('Agent authoring resolves enabled DeepSeek API models from the separate native adapter on both runtimes', async () => {
  const docs = [...namespaces({}), { ns: 'llm-deepseek', value: {} },
    { ns: 'llm-deepseek-api-key', value: { apiKeyEnv: 'OFFICIAL_TEST_KEY' } },
    { ns: 'agentkit-model-registry', user: { disabled: { 'deepseek-official': ['hidden'] } } }];
  let ready = false;
  const credentials = { describe: async key => ({ configured: ready && key === 'OFFICIAL_TEST_KEY' }),
    resolve: async key => ({ value: key === 'OFFICIAL_TEST_KEY' && ready ? 'private-fixture' : '' }) };
  const configuration = useNativeModelConfiguration({ resolve: async () => ({ values: {} }), describe: async () => ({}) },
    { settings: () => ({ describe: () => docs }), credentials, env: {}, llm: () => ({ listModels: async provider => {
      assert.equal(provider, 'deepseek-official');
      return [{ id: 'new-chat', displayName: 'New chat' }, { id: 'hidden' }];
    } }) });
  const models = createModelService({ configuration, credentials, fetchImpl: async () => Response.json({ data: [] }) });
  assert.equal((await models.settings()).modelProfiles.length, 0);
  ready = true;
  const { listStudioResources } = await import('../src/resource-catalog.mjs');
  for (const runtimeType of ['harness', 'dsh-native']) {
    const { items } = await listStudioResources({ query: { kind: 'model', runtimeType }, models });
    assert.equal(items.length, 1);
    assert.equal(items[0].contract.connectionName, 'DeepSeek API');
    assert.ok(!JSON.stringify(items).includes('private-fixture'));
    const profile = await models.profile(items[0].resourceId);
    assert.equal(profile.modelName, 'new-chat');
    assert.equal(profile.protocol, 'anthropic-messages');
    assert.equal(profile.baseUrl, 'https://api.deepseek.com/anthropic/v1');
    assert.equal(profile.apiKey, 'private-fixture');
    assert.equal(dshModelRoute(profile), 'deepseek-official');
  }
  docs.find(item => item.ns === 'llm-deepseek-api-key').value.baseURL = 'https://other.example';
  assert.equal((await models.settings()).modelProfiles.length, 0);
});
