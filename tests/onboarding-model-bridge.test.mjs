import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parse } from 'yaml';
import { createModelBridge } from '../src/client/dsh/model-bridge.mjs';
import { DEFAULT_KSYUN_MODEL, KSYUN_DEFAULT_ROUTE } from '../src/model-route.mjs';

const entries = parse(await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8'));
const base = entries.find(entry => entry.id === 'llm-pi-ai').config;
const namespace = (user = {}) => [{ ns: 'llm-pi-ai', base, user, value: base, revision: 1,
  schema: { refs: { model: { dict: { defaultReasoningEffort: {} } } } } },
  { ns: 'agent-default-model', user: { provider: 'existing' }, revision: 2 }];

function bridgeWith(probeModelEndpoint, state) {
  const writes = [];
  const stored = state?.stored || new Map();
  const docs = state?.docs || namespace();
  const bridge = createModelBridge({ hostRemote: { probeModelEndpoint } }).createDshModelBridge({ remote: {
    settings: {
      describe: async () => ({ ok: true, value: { namespaces: docs } }),
      mutate: async (ns, ops) => { writes.push([ns, ops]); return { ok: true, value: { revision: 2 } }; },
    },
    credentials: {
      set: async (name, value) => { stored.set(name, value); return { ok: true }; },
      describe: async names => ({ ok: true, value: Object.fromEntries(names.map(name => [name, { configured: stored.has(name) }])) }),
    },
  } });
  return { bridge, writes, stored };
}

test('the onboarding bridge lists Kingsoft models and saves the explicitly selected one', async () => {
  const probes = [];
  const models = [{ id: 'flash-small', name: 'Small' }, { id: DEFAULT_KSYUN_MODEL, name: 'Flash 1214' }];
  const { bridge, writes } = bridgeWith(async payload => { probes.push(payload); return { items: models }; });
  const listed = await bridge.listKingsoftModels('sk-ksyun');
  assert.deepEqual(listed.models.map(item => item.id), ['flash-small', DEFAULT_KSYUN_MODEL]);
  assert.equal(listed.preferredId, DEFAULT_KSYUN_MODEL, 'the existing preferred preset is still preferred');
  await assert.rejects(bridge.connectKingsoftPreset('sk-ksyun', 'not-listed'), /所选模型已不可用/);
  await bridge.connectKingsoftPreset('sk-ksyun', 'flash-small');
  const provider = writes.find(([ns]) => ns === 'llm-pi-ai')[1][0].value;
  assert.equal(provider.baseURL, 'https://kspmas.ksyun.com/v1');
  assert.equal(provider.models.length, 1);
  assert.equal(provider.models[0].id, 'flash-small', 'the chosen catalog model is persisted');
  assert.ok(probes.every(probe => probe.provider === 'ksyun' && probe.chatOnly === true));
});

test('a custom onboarding provider keeps the supplier name and groups multiple model IDs under one connection', async () => {
  let probe = null;
  const docs = namespace();
  docs[1].user = {};
  const { bridge, writes, stored } = bridgeWith(async payload => { probe = payload; return { items: [
    { id: 'chat-a', name: 'Chat A', input: ['text'] },
    { id: 'chat-b', name: 'Chat B', input: ['text', 'image'] },
  ] }; }, { docs });
  await bridge.connectOnboardingCustomProvider({
    connectionName: 'My Gateway', protocol: 'openai-chat', baseUrl: 'https://api.example.com/v1',
    apiKey: 'sk-custom', modelIds: ['chat-a', 'chat-b'],
  });
  assert.equal(probe.provider, 'custom');
  assert.equal(probe.baseUrl, 'https://api.example.com/v1');
  assert.equal(probe.apiKey, 'sk-custom');
  const provider = writes.find(([ns]) => ns === 'llm-pi-ai')[1].find(op => op.path[0] === 'providers' && op.value?.models).value;
  assert.equal(provider.displayName, 'My Gateway');
  assert.equal(provider.api, 'openai-completions');
  assert.deepEqual(provider.models.map(item => item.id), ['chat-a', 'chat-b']);
  assert.deepEqual([...stored.values()], ['sk-custom']);
  assert.equal(stored.size, 1, 'all model IDs share the single connection credential');
  assert.ok(writes.some(([ns, ops]) => ns === 'agent-default-model' && ops.some(op => op.path[0] === 'model' && op.value === 'chat-a')));
});

test('Gemini API onboarding choice uses the OpenAI-compatible chat wire', async () => {
  const docs = namespace();
  docs[1].user = {};
  const { bridge, writes } = bridgeWith(async () => ({ items: [{ id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', input: ['text', 'image'] }] }), { docs });
  await bridge.connectOnboardingCustomProvider({
    connectionName: 'Gemini', protocol: 'gemini-api', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    apiKey: 'sk-gemini', modelIds: ['gemini-2.5-flash'],
  });
  const provider = writes.find(([ns]) => ns === 'llm-pi-ai')[1].find(op => op.path[0] === 'providers' && op.value?.models).value;
  assert.equal(provider.api, 'openai-completions');
  assert.equal(provider.baseURL, 'https://generativelanguage.googleapis.com/v1beta/openai');
  assert.equal(provider.models[0].id, 'gemini-2.5-flash');
});
