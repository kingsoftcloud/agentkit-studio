import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parse } from 'yaml';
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
  const bridge = createModelBridge({ hostRemote: {} }).createDshModelBridge({ remote: {
    settings: { describe: async () => ({ ok: true, value: { namespaces: docs } }),
      mutate: async (ns, ops) => { writes.push([ns, ops]); return { ok: true, value: { revision: 2 } }; } },
    credentials: { set: async (name, value) => { stored.set(name, value); return { ok: true }; },
      describe: async names => ({ ok: true, value: Object.fromEntries(names.map(name => [name, { configured: stored.has(name) }])) }) },
    llm: { discoverModels: async (ns, probe) => {
      assert.equal(ns, 'llm-pi-ai'); assert.equal(probe.apiKey, 'test-catalog-key');
      assert.equal(probe.baseURL, 'https://kspmas.ksyun.com/v1'); return { ok: true, value: models };
    } },
  } });
  await assert.rejects(bridge.connectKingsoftPreset('test-catalog-key'), /暂无可用的对话模型/);
  assert.equal(writes.length, 0); assert.equal(stored.size, 0);
  models = [{ id: 'another-chat', name: 'Another chat', inputModalities: ['text', 'image'], contextWindow: 65536, maxTokens: 8192 }];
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
