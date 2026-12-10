import { createHash } from 'node:crypto';
import { storedModelProfiles } from '../../global-config.mjs';
import { harnessModelEndpoint, normalizeModelEndpoint } from '../../model-endpoint.mjs';
import { modelProtocol, providerWireApi } from '../../model-profile-contract.mjs';
import { dshModelRoute, HARNESS_SERVICE_MODEL_PROVIDER, ROUTEMIND_PROVIDER } from '../../model-route.mjs';
import { syncPortableModelProfiles } from '../../portable-model-bridge.mjs';

const directoryOf = namespaces => namespaces.find(entry => entry.ns === 'llm-pi-ai');

/** Only configured, portable endpoints can back a Studio Agent binding.
 * Read saved settings because a live adapter may point at a temporary local proxy. */
export function nativeModelProfiles(namespaces, legacy = []) {
  const directory = directoryOf(namespaces);
  if (!directory?.user?.providers) return;
  const preferred = namespaces.find(entry => entry.ns === 'agent-default-model')?.value;
  const profiles = [];
  for (const [route, saved] of Object.entries(directory.user.providers)) {
    if (!saved || [ROUTEMIND_PROVIDER, HARNESS_SERVICE_MODEL_PROVIDER].includes(route)) continue;
    const provider = { ...directory.base?.providers?.[route], ...saved };
    const protocol = modelProtocol(provider.api);
    if (!protocol || !URL.canParse(provider.baseURL) || !Array.isArray(provider.models)) continue;
    let baseUrl;
    try { baseUrl = normalizeModelEndpoint(provider.baseURL); } catch { continue; }
    const credentialName = provider.apiKeyEnv || `${route.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`;
    for (const model of provider.models) {
      if (!model?.id) continue;
      const previous = legacy.find(item => dshModelRoute(item) === route && item.modelName === model.id);
      const sameConnection = previous && previous.credentialName === credentialName
        && providerWireApi(previous) === provider.api
        && harnessModelEndpoint(previous.baseUrl, provider.api) === baseUrl;
      const identity = createHash('sha256').update(JSON.stringify([route, model.id])).digest('hex').slice(0, 24);
      profiles.push({
        id: previous?.id || `dsh-${identity}`, dshProvider: route,
        provider: previous?.provider || 'openai-compatible', connectionId: previous?.connectionId || route,
        connectionName: provider.displayName || route, modelName: model.id, displayName: model.name || model.id,
        baseUrl, protocol, credentialName, enabled: true, default: preferred?.provider === route && preferred.model === model.id,
        ...(sameConnection && previous.headers ? { headers: previous.headers } : {}),
        ...(sameConnection && previous.parameters ? { parameters: previous.parameters } : {}),
        ...(sameConnection && previous.requestTimeoutMs ? { requestTimeoutMs: previous.requestTimeoutMs } : {}),
        ...(sameConnection && previous.codexApi ? { codexApi: previous.codexApi } : {}),
        ...(model.input ? { input: model.input } : {}),
        ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
        ...(model.maxTokens ? { maxOutputTokens: model.maxTokens } : {}),
        ...(model.reasoningEfforts !== undefined ? { reasoningEfforts: model.reasoningEfforts } : {}),
        ...(model.defaultReasoningEffort ? { defaultReasoningEffort: model.defaultReasoningEffort } : {}),
      });
    }
  }
  return profiles;
}

export function useNativeModelConfiguration(configuration, { settings, credentials }) {
  const namespaces = () => settings()?.describe?.({ redactSecrets: true }) || [];
  // A built-in provider can use its adapter's catalog without declaring individual models.
  const providerReferences = documents => {
    const refs = Object.fromEntries(Object.entries(directoryOf(documents)?.user?.providers || {})
      .filter(([, provider]) => provider?.apiKeyEnv).map(([route, provider]) => [route, provider.apiKeyEnv]));
    const official = documents.find(entry => entry.ns === 'llm-deepseek-api-key')?.user?.apiKeyEnv;
    if (official) refs['deepseek-official'] = official;
    return refs;
  };
  return {
    ...configuration,
    async resolve() {
      const resolved = await configuration.resolve();
      const documents = namespaces();
      const profiles = nativeModelProfiles(documents, storedModelProfiles(resolved.values));
      const nativeModelCredentialNames = [...new Set(Object.values(providerReferences(documents)))];
      if (!profiles) return nativeModelCredentialNames.length
        ? { ...resolved, values: { ...resolved.values, nativeModelCredentialNames } } : resolved;
      // A deleted or rotated native key must not be restored from a legacy settings file.
      const { modelApiKey, modelProfileKeys, ...values } = resolved.values;
      return { ...resolved, values: { ...values, modelProfiles: profiles, nativeModelCredentialNames } };
    },
    async describe() {
      const stored = await configuration.describe();
      const documents = namespaces();
      const profiles = nativeModelProfiles(documents, stored.modelProfiles);
      const providers = providerReferences(documents);
      if (!profiles && !Object.keys(providers).length) return stored;
      const refs = [...new Set([...Object.values(providers), ...(profiles || []).map(profile => profile.credentialName)])];
      const configured = new Set((await Promise.all(refs.map(async name =>
        (await credentials.describe?.(name))?.configured ? name : null))).filter(Boolean));
      const nativeModelProviders = Object.keys(providers).filter(route => configured.has(providers[route]));
      if (!profiles) return { ...stored, nativeModelProviders, modelConfigured: stored.modelConfigured || !!nativeModelProviders.length };
      const active = profiles.find(item => item.default) || profiles[0];
      return { ...stored, nativeModelProviders, modelProfiles: profiles.map(({ headers, ...profile }) => ({
        ...profile, credentialConfigured: configured.has(profile.credentialName),
      })), modelConfigured: configured.size > 0, modelName: active?.modelName || '',
        modelBaseUrl: active?.baseUrl || '', modelProvider: active?.provider || '' };
    },
    async publishResource(profile, storedProfiles) {
      const directory = directoryOf(namespaces());
      if (!directory) return;
      const profiles = directory.user?.providers ? [profile] : storedProfiles.filter(item => item.enabled !== false);
      await syncPortableModelProfiles({ settings: settings(), profiles, append: true });
    },
  };
}
