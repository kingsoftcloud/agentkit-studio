import test from 'node:test';
import assert from 'node:assert/strict';
import { dshModelRoute } from '../src/model-route.mjs';
import { createModelService } from '../src/model-service.mjs';
import { nativeModelProfiles, useNativeModelConfiguration } from '../src/host/services/native-model-settings.mjs';

const legacy = { id: 'stable-id', provider: 'custom', connectionId: 'studio', modelName: 'chat', baseUrl: 'https://original.test/v1',
  credentialName: 'ORIGINAL_KEY', headers: { Authorization: 'local-fixture' }, apiKey: 'old', codexApi: 'chat-completions' };
const route = dshModelRoute(legacy);
const original = { baseURL: legacy.baseUrl, api: 'openai-completions', apiKeyEnv: legacy.credentialName, models: [{ id: 'chat' }] };
const namespaces = providers => [{ ns: 'llm-pi-ai', user: { providers }, value: { providers: { [route]: { baseURL: 'http://localhost:1' } } } },
  { ns: 'agent-default-model', value: { provider: route, model: 'chat' } }];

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
