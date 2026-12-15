import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { importEsmFrom } from './host-esm-import.mjs';
import { studioRuntimeCapabilities } from '../../model-runtime-info.mjs';

export async function loadPi(hostAnchor) {
  const entry = createRequire(hostAnchor ?? import.meta.url).resolve('@deepseek-ai/dsh-llm-pi-ai');
  // pi-ai's exports carry only the `import` condition: never resolve them
  // through the CJS resolver — load them from the adapter's own module graph.
  const [{ PiAiAdapter }, { InMemoryCredentialStore, defaultProviderAuthContext }, { openAIResponsesApi }] = await Promise.all([
    import(pathToFileURL(entry).href),
    importEsmFrom(entry, '@earendil-works/pi-ai'),
    importEsmFrom(entry, '@earendil-works/pi-ai/api/openai-responses.lazy'),
  ]);
  return { PiAiAdapter, openAIResponsesApi, auth: { credentials: new InMemoryCredentialStore(), authContext: defaultProviderAuthContext } };
}

export function createKsxcDesktopModelAdapter({ LlmAdapter, modelAccess, hostAnchor, resolveAttachments, resolveImageAccess }) {
  let pi;
  // Selector levels and compaction capacity come from this description; the
  // gateway's advertised window wins over the catalog fallback.
  const describe = ({ contextWindow: advertised, input = ['text'], ...model }) => {
    const { contextWindow, reasoning } = studioRuntimeCapabilities('ksyun', model.id, advertised);
    return { ...model, inputModalities: input, context: { contextWindow }, reasoning };
  };
  return new class extends LlmAdapter {
    providerInfo() { return { id: 'ksxc', name: 'KSXC' }; }
    async listModels() { return (await modelAccess.list()).map(describe); }
    async resolveModel(_provider, model, signal) { return describe(await modelAccess.model(model, signal)); }
    async *stream(options) {
      const [{ PiAiAdapter, openAIResponsesApi, auth }, profile] = await Promise.all([
        pi ??= loadPi(hostAnchor).catch(error => { pi = undefined; throw error; }),
        modelAccess.profile(options.model, options.signal),
      ]);
      const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
      const { contextWindow, reasoning } = studioRuntimeCapabilities('ksyun', options.model, profile.contextWindow);
      // The descriptor is what pi-ai actually dispatches on: declare the same
      // levels the selector offers, with undeclared levels explicitly null so
      // `off`/`minimal` never appear, and the model default on the profile.
      const descriptor = { id: options.model, provider: 'ksxc', name: profile.label, api: profile.protocol, baseUrl: profile.baseUrl, input: profile.input ?? ['text'],
        reasoning: true, thinkingLevelMap: { off: null, minimal: null, ...Object.fromEntries(reasoning.efforts.map(effort => [effort.id, effort.id])) },
        contextWindow, maxTokens: 8192, cost };
      const piProvider = { ...openAIResponsesApi(), id: 'ksxc', name: 'KSXC', baseUrl: profile.baseUrl,
        getModels: () => [descriptor],
        auth: { apiKey: { name: 'KSXC',
          resolve: async ({ credential }) => ({ auth: { apiKey: credential?.key }, source: 'KSXC' }) } } };
      const profiles = new Map([['ksxc', {
        provider: 'ksxc', displayName: 'KSXC', piProvider, streamIdleTimeoutMs: 900_000,
        // This programmatic profile bypasses the DSH schema defaults. Reserve
        // space for text and tool history in the 16 MiB loopback request.
        requestImagePixelBudget: 2048 * 2048, requestImageMaxBytes: 1024 * 1024,
        maxRequestImageBytes: 12 * 1024 * 1024, maxRequestImages: 50, imageOffloadCountQuantum: 10,
        modelErrors: new Map(), defaultReasoningEfforts: new Map([[options.model, reasoning.defaultEffort]]), configuredMaxTokens: new Map(),
      }]]);
      const adapter = new PiAiAdapter({ profiles: () => profiles, resolveApiKey: async () => profile.apiKey, auth,
        resolveAttachments, resolveImageAccess });
      yield* adapter.stream(options);
    }
  }();
}
