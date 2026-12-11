import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { studioRuntimeCapabilities } from '../src/model-runtime-info.mjs';
import { createCodexModelAdapter } from '../src/providers/codex-models.mjs';
import { createKsxcDesktopModelAdapter, loadPi } from '../src/host/services/ksxc-dsh-adapter.mjs';
import { importEsmFrom } from '../src/host/services/host-esm-import.mjs';

test('runtime capabilities follow the provider table and fill the context window', () => {
  const codex = studioRuntimeCapabilities('codex', 'gpt-6.1-sol');
  assert.equal(codex.contextWindow, 1050000);
  assert.deepEqual(codex.reasoning.efforts.map(effort => effort.id), ['low', 'high', 'max']);
  assert.deepEqual(codex.reasoning.efforts.map(effort => effort.name), ['Low', 'High', 'Max']);
  assert.equal(codex.reasoning.defaultEffort, 'high');

  const ksxc = studioRuntimeCapabilities('ksyun', 'kimi-k3.1-pro');
  assert.deepEqual(ksxc.reasoning.efforts.map(effort => effort.id), ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.equal(ksxc.reasoning.defaultEffort, 'high');
  assert.equal(ksxc.contextWindow, 1048576);

  // An advertised window wins over the catalog; an unknown model falls back.
  assert.equal(studioRuntimeCapabilities('ksyun', 'kimi-k3.1-pro', 200000).contextWindow, 200000);
  assert.equal(studioRuntimeCapabilities('ksyun', 'enterprise-only-model').contextWindow, 128000);
});

test('the Codex adapter publishes context and reasoning for the selector and compaction', async () => {
  const catalog = { list: async () => ({ items: [
    { resourceId: 'gpt-6.1-sol', displayName: 'GPT-6.1 Sol' },
    { resourceId: 'gpt-5.2', displayName: 'GPT-5.2' },
  ] }) };
  const adapter = createCodexModelAdapter({ catalog, runtime: {} });
  const resolved = await adapter.resolveModel('agentkit-studio-codex', 'gpt-6.1-sol');
  assert.equal(resolved.provider, 'agentkit-studio-codex');
  assert.equal(resolved.id, 'gpt-6.1-sol');
  assert.equal(resolved.name, 'GPT-6.1 Sol');
  // compaction-basic refuses a switch when this is absent.
  assert.deepEqual(resolved.context, { contextWindow: 1050000 });
  assert.deepEqual(resolved.reasoning.efforts.map(effort => effort.id), ['low', 'high', 'max']);
  assert.equal(resolved.reasoning.defaultEffort, 'high');
  assert.deepEqual(resolved.inputModalities, ['text']);
  await assert.rejects(adapter.resolveModel('agentkit-studio-codex', 'missing'), { code: 'CODEX_MODEL_UNAVAILABLE' });
  const listed = await adapter.listModels('agentkit-studio-codex');
  assert.deepEqual(listed.map(model => [model.id, model.contextWindow]), [['gpt-6.1-sol', 1050000], ['gpt-5.2', 400000]]);
});

test('the KSXC adapter describes selector levels and the advertised context window', async () => {
  const models = [{ id: 'kimi-k3.1-pro', name: 'Kimi', provider: 'ksxc', contextWindow: 1048576 }];
  const adapter = createKsxcDesktopModelAdapter({ LlmAdapter: class {}, hostAnchor: null,
    modelAccess: { list: async () => models, model: async id => models.find(model => model.id === id) } });
  const resolved = await adapter.resolveModel('ksxc', 'kimi-k3.1-pro');
  assert.equal(resolved.provider, 'ksxc');
  assert.equal(resolved.name, 'Kimi');
  assert.deepEqual(resolved.inputModalities, ['text']);
  assert.deepEqual(resolved.context, { contextWindow: 1048576 });
  assert.deepEqual(resolved.reasoning.efforts.map(effort => effort.id), ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.equal(resolved.reasoning.defaultEffort, 'high');
  assert.deepEqual((await adapter.listModels())[0].reasoning, resolved.reasoning);
});

/** A minimal Host module graph: an ESM adapter package plus an import-conditions-only pi-ai. */
async function hostFixture() {
  const root = await mkdtemp(join(tmpdir(), 'studio-host-esm-'));
  const write = async (path, content) => { await mkdir(join(path, '..'), { recursive: true }); await writeFile(path, content); };
  await write(join(root, 'host-entry.mjs'), 'export {};\n');
  await write(join(root, 'node_modules/@deepseek-ai/dsh-llm-pi-ai/package.json'),
    JSON.stringify({ name: '@deepseek-ai/dsh-llm-pi-ai', type: 'module', main: 'lib/index.js' }));
  await write(join(root, 'node_modules/@deepseek-ai/dsh-llm-pi-ai/lib/index.js'),
    'export const captures = [];\nexport class PiAiAdapter { constructor(args) { captures.push(args); } async *stream() {} }\n');
  const pi = async base => {
    await write(join(base, 'package.json'), JSON.stringify({ name: '@earendil-works/pi-ai', type: 'module', main: './dist/index.js',
      exports: { '.': { types: './dist/index.d.ts', import: './dist/index.js' }, './api/*': { types: './dist/api/*.d.ts', import: './dist/api/*.js' } } }));
    await write(join(base, 'dist/index.js'), 'export class InMemoryCredentialStore {}\nexport const defaultProviderAuthContext = {};\n');
    await write(join(base, 'dist/api/openai-responses.lazy.js'), 'export const openAIResponsesApi = () => ({ api: "openai-responses" });\n');
  };
  await pi(join(root, 'node_modules/@earendil-works/pi-ai'));
  return { root, write, pi, anchor: join(root, 'host-entry.mjs') };
}

test('loadPi resolves import-only pi-ai exports without the CJS resolver', async () => {
  const { anchor } = await hostFixture();
  const { PiAiAdapter, openAIResponsesApi, auth } = await loadPi(anchor);
  assert.equal(typeof PiAiAdapter, 'function');
  assert.deepEqual(openAIResponsesApi(), { api: 'openai-responses' });
  assert.ok(auth.credentials);
  assert.ok(auth.authContext);
});

test('ESM resolution follows nested node_modules and wildcard exports, and rejects unknown subpaths', async () => {
  const { root, anchor } = await hostFixture();
  const nested = join(root, 'node_modules/@deepseek-ai/dsh-llm-pi-ai/node_modules/@earendil-works/pi-ai');
  const { pi } = await hostFixture();
  await pi(nested);
  const loaded = await importEsmFrom(join(root, 'node_modules/@deepseek-ai/dsh-llm-pi-ai/lib/index.js'), '@earendil-works/pi-ai/api/openai-responses.lazy');
  assert.deepEqual(loaded.openAIResponsesApi(), { api: 'openai-responses' });
  await assert.rejects(importEsmFrom(anchor, '@earendil-works/pi-ai/not-a-subpath'), { code: 'HOST_ESM_NOT_EXPORTED' });
});

test('the KSXC stream descriptor dispatches the levels the selector offers', async () => {
  const { root, anchor } = await hostFixture();
  const input = ['text', 'image'];
  const models = [{ id: 'kimi-k3.1-pro', name: 'Kimi', provider: 'ksxc', contextWindow: 1048576, input }];
  const resolveAttachments = () => ({}), resolveImageAccess = () => undefined;
  const adapter = createKsxcDesktopModelAdapter({ LlmAdapter: class {}, hostAnchor: anchor, resolveAttachments, resolveImageAccess, modelAccess: {
    list: async () => models, model: async id => models[0],
    profile: async () => ({ label: 'Kimi', protocol: 'openai-responses', baseUrl: 'https://ksxc.example/v1', apiKey: 'token', input }),
  } });
  assert.deepEqual((await adapter.listModels())[0].inputModalities, input);
  assert.deepEqual((await adapter.resolveModel('ksxc', models[0].id)).inputModalities, input);
  for await (const _ of adapter.stream({ provider: 'ksxc', model: 'kimi-k3.1-pro' })) { /* no chunks from the fixture */ }
  const { captures } = await import(pathToFileURL(join(root, 'node_modules/@deepseek-ai/dsh-llm-pi-ai/lib/index.js')).href);
  assert.equal(captures.length, 1);
  const profile = captures[0].profiles().get('ksxc');
  const [descriptor] = profile.piProvider.getModels();
  assert.deepEqual(descriptor.input, input);
  assert.equal(captures[0].resolveAttachments, resolveAttachments);
  assert.equal(captures[0].resolveImageAccess, resolveImageAccess);
  assert.ok(profile.requestImagePixelBudget > 0 && profile.requestImageMaxBytes > 0);
  assert.equal(descriptor.reasoning, true);
  assert.equal(descriptor.contextWindow, 1048576);
  assert.deepEqual(descriptor.thinkingLevelMap, { off: null, minimal: null,
    low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' });
  assert.deepEqual([...profile.defaultReasoningEfforts], [['kimi-k3.1-pro', 'high']]);
});
