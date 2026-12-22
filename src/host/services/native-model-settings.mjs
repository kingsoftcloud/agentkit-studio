import { createHash } from 'node:crypto';
import { storedModelProfiles } from '../../global-config.mjs';
import { DEFAULT_KSYUN_BASE_URL, studioApiEndpoint } from '../../model-endpoint.mjs';
import { hasConfiguredAuthentication, modelProtocol, providerWireApi } from '../../model-profile-contract.mjs';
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
  const disabled = namespaces.find(entry => entry.ns === 'agentkit-model-registry')?.user?.disabled;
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
    try { baseUrl = studioApiEndpoint(provider.baseURL, provider.api); } catch { continue; }
    const credentialName = provider.apiKeyEnv;
    for (const model of provider.models) {
      if (!model?.id) continue;
      // Keep the identity so a legacy Agent bound by model name cannot
      // rediscover a disabled model through the default gateway.
      const enabled = !disabled?.[route]?.includes(model.id);
      const previous = legacy.find(item => item.modelName === model.id && savedRoute(item) === route);
      const sameConnection = previous && previous.credentialName === credentialName
        && providerWireApi(previous) === provider.api
        && studioApiEndpoint(previous.baseUrl, provider.api) === baseUrl;
      const identity = createHash('sha256').update(JSON.stringify([route, model.id])).digest('hex').slice(0, 24);
      profiles.push({
        id: previous?.id || `dsh-${identity}`, dshProvider: route,
        provider: previous?.provider || (route === KSYUN_DEFAULT_ROUTE ? 'ksyun' : 'openai-compatible'), connectionId: previous?.connectionId || route,
        connectionName: provider.displayName || route, modelName: model.id, displayName: model.name || model.id,
        baseUrl, protocol, credentialName, enabled, default: enabled && preferred?.provider === route && preferred.model === model.id,
        ...(provider.headers ? { headers: provider.headers } : sameConnection && previous.headers ? { headers: previous.headers } : {}),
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

const officialRoute = 'deepseek-official';
const officialEndpoint = 'https://api.deepseek.com/anthropic';
function deepSeekSettings(documents) {
  const entry = documents.find(item => item.ns === 'llm-deepseek-api-key')
    ?? documents.find(item => item.ns === 'llm-deepseek');
  return entry && { ...entry.value, ...entry.user };
}

export function useNativeModelConfiguration(configuration, { settings, credentials, llm, env = process.env }) {
  const namespaces = (redactSecrets = true) => settings()?.describe?.({ redactSecrets }) || [];
  async function configuredNamespaces(legacy, redactSecrets = true) {
    const documents = namespaces(redactSecrets);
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
    const officialRef = deepSeekSettings(documents)?.apiKeyEnv;
    if (officialRef) refs[officialRoute] = officialRef;
    return refs;
  };
  // DSH's built-in API-key adapter owns a separate, version-aware catalog.
  // Project it read-only. Never persist a duplicate pi-ai provider or copy a key.
  async function configuredProfiles(documents, legacy, hasLegacy) {
    const profiles = nativeModelProfiles(documents, legacy);
    const official = deepSeekSettings(documents);
    const endpoint = official?.baseURL ?? env.DEEPSEEK_BASE_URL ?? officialEndpoint;
    if (!official?.apiKeyEnv || !llm || directoryOf(documents)?.user?.providers?.[officialRoute]
      || typeof endpoint !== 'string' || endpoint.replace(/\/+$/, '') !== officialEndpoint
      || !(await credentials.describe?.(official.apiKeyEnv))?.configured) return profiles;
    let models;
    try { models = await llm()?.listModels?.(officialRoute); }
    catch { return profiles; } // A disabled or unavailable adapter cannot block unrelated routes.
    if (!Array.isArray(models) || !models.length) return profiles;
    const provider = { api: 'anthropic-messages', baseURL: officialEndpoint,
      displayName: 'DeepSeek API', apiKeyEnv: official.apiKeyEnv,
      models: models.map(({ id, name, displayName, contextWindow, maxTokens }) =>
        ({ id, name: displayName || name, contextWindow, maxTokens })) };
    const builtIn = nativeModelProfiles([{ ns: 'llm-pi-ai', user: { providers: { [officialRoute]: provider } } }, ...documents], legacy);
    // Before first-use migration, keep real legacy profiles but never
    // turn the settings form's placeholder into an installed model.
    const existing = profiles ?? (hasLegacy ? legacy.filter(item => dshModelRoute(item) !== officialRoute) : []);
    return [...existing, ...builtIn];
  }
  return {
    ...configuration,
    // Bind both discovery and test completions to a durable route. Never
    // resolve a stored key using a draft address or the live Responses proxy.
    async probeNativeRoute({ nativeRoute, revision, baseUrl, apiKey }) {
      const directory = directoryOf(settings().describe({ redactSecrets: false }));
      const saved = directory?.user?.providers?.[nativeRoute] ?? directory?.base?.providers?.[nativeRoute];
      const provider = saved && effectiveProvider(directory, nativeRoute, saved);
      if (!provider?.baseURL || revision !== directory.revision || provider.baseURL !== baseUrl)
        throw Object.assign(new Error('连接已变更，请重新打开模型设置'), { code: 'MODEL_CONNECTION_CHANGED', status: 409 });
      if (apiKey?.trim() && hasConfiguredAuthentication(provider.headers))
        throw new Error('此连接使用自定义认证请求头，请先在配置文件中移除该请求头');
      const key = apiKey?.trim() || (provider.apiKeyEnv && (await credentials.resolve(provider.apiKeyEnv))?.value);
      return { baseUrl: studioApiEndpoint(provider.baseURL, provider.api), apiKey: key, headers: provider.headers, protocol: provider.api };
    },
    async resolve() {
      const resolved = await configuration.resolve();
      const legacy = storedModelProfiles(resolved.values);
      const documents = await configuredNamespaces(legacy, false);
      const profiles = await configuredProfiles(documents, legacy, Object.keys(resolved.values).some(key => key.startsWith('model')));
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
      const profiles = (await configuredProfiles(documents, legacy, hasStoredModels))?.filter(item => item.enabled);
      const providers = providerReferences(documents);
      if (!profiles && !Object.keys(providers).length) return stored;
      const refs = [...new Set(Object.values(providers))];
      const configured = new Set((await Promise.all(refs.map(async name =>
        (await credentials.describe?.(name))?.configured ? name : null))).filter(Boolean));
      const nativeModelProviders = Object.keys(providers).filter(route => configured.has(providers[route]));
      if (!profiles) return { ...stored, nativeModelProviders, modelConfigured: stored.modelConfigured || !!nativeModelProviders.length };
      const active = profiles.find(item => item.default) || profiles[0];
      return { ...stored, nativeModelProviders, modelProfiles: profiles.map(({ headers, apiKey, ...profile }) => ({
        ...profile, credentialConfigured: configured.has(profile.credentialName) || hasConfiguredAuthentication(headers),
      })), modelConfigured: configured.size > 0 || profiles.some(p => hasConfiguredAuthentication(p.headers)), modelName: active?.modelName || '',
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
