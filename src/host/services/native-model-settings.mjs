import { createHash } from 'node:crypto';
import { storedModelProfiles } from '../../global-config.mjs';
import { DEFAULT_KSYUN_BASE_URL, harnessModelEndpoint, normalizeModelEndpoint } from '../../model-endpoint.mjs';
import { modelProtocol, providerWireApi } from '../../model-profile-contract.mjs';
import { dshModelRoute, HARNESS_SERVICE_MODEL_PROVIDER, KSYUN_DEFAULT_ROUTE, ROUTEMIND_PROVIDER } from '../../model-route.mjs';
import { syncPortableModelProfiles } from '../../portable-model-bridge.mjs';

const directoryOf = namespaces => namespaces.find(entry => entry.ns === 'llm-pi-ai');

// A custom endpoint under the preset's route must use its own explicit credential.
function effectiveProvider(directory, route, saved) {
  const base = directory.base?.providers?.[route];
  if (route === KSYUN_DEFAULT_ROUTE && base && saved?.baseURL && saved.baseURL !== base.baseURL) {
    return saved.apiKeyEnv ? saved : undefined;
  }
  return { ...base, ...saved };
}

/** Only configured, portable endpoints can back a Studio Agent binding.
 * Read saved settings because a live adapter may point at a temporary local proxy. */
export function nativeModelProfiles(namespaces, legacy = []) {
  const directory = directoryOf(namespaces);
  if (!directory?.user?.providers) return;
  const preferred = namespaces.find(entry => entry.ns === 'agent-default-model')?.value;
  const oldHttpsRoute = 'agentkit-studio-ksyun-https-kspmas-ksyun-com-v1';
  const savedRoute = profile => {
    const route = dshModelRoute(profile);
    // Explicit HTTPS setups before the preset existed already own their saved route and resource ID.
    if (!profile.dshProvider && route === KSYUN_DEFAULT_ROUTE && profile.baseUrl === DEFAULT_KSYUN_BASE_URL &&
      directory.user.providers[oldHttpsRoute]) return oldHttpsRoute;
    return route;
  };
  const profiles = [];
  for (const [route, saved] of Object.entries(directory.user.providers)) {
    if (!saved || [ROUTEMIND_PROVIDER, HARNESS_SERVICE_MODEL_PROVIDER].includes(route)) continue;
    const provider = effectiveProvider(directory, route, saved);
    if (!provider) continue;
    const protocol = modelProtocol(provider.api);
    if (!protocol || !URL.canParse(provider.baseURL) || !Array.isArray(provider.models)) continue;
    let baseUrl;
    try { baseUrl = normalizeModelEndpoint(provider.baseURL); } catch { continue; }
    const credentialName = provider.apiKeyEnv || `${route.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`;
    for (const model of provider.models) {
      if (!model?.id) continue;
      const previous = legacy.find(item => item.modelName === model.id && savedRoute(item) === route);
      const sameConnection = previous && previous.credentialName === credentialName
        && providerWireApi(previous) === provider.api
        && harnessModelEndpoint(previous.baseUrl, provider.api) === baseUrl;
      const identity = createHash('sha256').update(JSON.stringify([route, model.id])).digest('hex').slice(0, 24);
      profiles.push({
        id: previous?.id || `dsh-${identity}`, dshProvider: route,
        provider: previous?.provider || (route === KSYUN_DEFAULT_ROUTE ? 'ksyun' : 'openai-compatible'), connectionId: previous?.connectionId || route,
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
  async function configuredNamespaces(legacy) {
    const documents = namespaces();
    const directory = directoryOf(documents);
    const preset = directory?.base?.providers?.[KSYUN_DEFAULT_ROUTE];
    const saved = directory?.user?.providers;
    if (!preset?.apiKeyEnv || saved?.[KSYUN_DEFAULT_ROUTE]) return documents;
    // Permit the first-run migration of a user's other saved providers before adding the preset.
    if (!saved && legacy.some(profile => profile.enabled !== false && dshModelRoute(profile) !== KSYUN_DEFAULT_ROUTE)) return documents;
    // With a preinstalled endpoint, the native key-only editor writes just the credential.
    if (!(await credentials.describe?.(preset.apiKeyEnv))?.configured) return documents;
    return documents.map(entry => entry !== directory ? entry : { ...entry, user: { ...entry.user,
      providers: { ...saved, [KSYUN_DEFAULT_ROUTE]: { apiKeyEnv: preset.apiKeyEnv } } } });
  }
  // A built-in provider can use its adapter's catalog without declaring individual models.
  const providerReferences = documents => {
    const directory = directoryOf(documents);
    const refs = Object.fromEntries(Object.entries(directory?.user?.providers || {}).flatMap(([route, provider]) => {
      const name = effectiveProvider(directory, route, provider)?.apiKeyEnv;
      return provider && name ? [[route, name]] : [];
    }));
    const official = documents.find(entry => entry.ns === 'llm-deepseek-api-key')?.user?.apiKeyEnv;
    if (official) refs['deepseek-official'] = official;
    return refs;
  };
  return {
    ...configuration,
    async resolve() {
      const resolved = await configuration.resolve();
      const legacy = storedModelProfiles(resolved.values);
      const documents = await configuredNamespaces(legacy);
      const profiles = nativeModelProfiles(documents, legacy);
      const nativeModelCredentialNames = [...new Set(Object.values(providerReferences(documents)))];
      if (!profiles) return nativeModelCredentialNames.length
        ? { ...resolved, values: { ...resolved.values, nativeModelCredentialNames } } : resolved;
      // A deleted or rotated native key must not be restored from a legacy settings file.
      const { modelApiKey, modelProfileKeys, ...values } = resolved.values;
      return { ...resolved, values: { ...values, modelProfiles: profiles, nativeModelCredentialNames } };
    },
    async describe() {
      const stored = await configuration.describe();
      // A blank settings form suggests today's model. Only persisted Studio model data can own a resource ID.
      const hasStoredModels = !stored.configurationSources || Object.keys(stored.configurationSources).some(key => key.startsWith('model'));
      const legacy = hasStoredModels ? stored.modelProfiles || [] : storedModelProfiles({});
      const documents = await configuredNamespaces(legacy);
      const profiles = nativeModelProfiles(documents, legacy);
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
