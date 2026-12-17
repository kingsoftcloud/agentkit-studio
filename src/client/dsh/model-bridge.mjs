import { isCredentialRefName } from '../../credential-ref.mjs';
import { dshGatewayCompatibility, harnessModelEndpoint, isKingsoftModelEndpoint, normalizeModelEndpoint } from '../../model-endpoint.mjs';
import { admitModelCapabilities } from '../../model-capabilities.mjs';
import { catalogReasoningMetadata, importedModelReasoning } from '../../model-catalog-reasoning.mjs';
import { hostSupportsModelDefaults, modelPresentationProvider, providerDisplayName, routeReasoningDefault, studioReasoning } from '../../model-reasoning.mjs';
import { dshConnectionHeaders, dshConnectionProtocol } from '../../model-profile-contract.mjs';
import { dshModelRoute, KSYUN_DEFAULT_ROUTE, providerCredentialRef } from '../../model-route.mjs';
export const MODEL_CREDENTIAL_NAMES = ['AGENTKIT_MODEL_API_KEY', 'OPENAI_API_KEY'];

export { DEFAULT_KSYUN_BASE_URL } from '../../model-endpoint.mjs';

export { DEFAULT_KSYUN_MODEL } from '../../model-route.mjs';

export const DSH_MODEL_SETTINGS_NS = 'llm-pi-ai';

export const DSH_DEFAULT_MODEL_SETTINGS_NS = 'agent-default-model';

export const DSH_MODEL_ROUTE = 'agentkit-studio';

export const DSH_MODEL_CREDENTIAL = 'AGENTKIT_MODEL_API_KEY';

export function modelProfileId(profile, index = 0) {
  const provider = String(profile?.provider || 'ksyun').trim() || 'ksyun';
  const model = String(profile?.modelName || '').trim() || `model-${index + 1}`;
  return String(profile?.id || `${provider}:${model}`).trim().replace(/[^a-zA-Z0-9._:-]+/g, '-');
}

export function modelCredentialName(profile, index = 0) {
  // Returned verbatim: this name is already referenced by the stored model
  // profile, so renaming it here would orphan that reference. A name outside
  // the DSH grammar is caught at the write path instead of rewritten silently.
  return String(profile?.credentialName || `AGENTKIT_MODEL_API_KEY_${modelProfileId(profile, index).toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`).trim();
}


// Earlier native saves could replace the bundled route with just the edited fields.
// Repair only this preset at its bundled endpoint, never a user-supplied gateway.
async function repairKingsoftPreset(namespace, credentials) {
  const route = KSYUN_DEFAULT_ROUTE;
  const preset = namespace?.base?.providers?.[route];
  const saved = namespace?.user?.providers?.[route];
  if (!saved || !preset?.apiKeyEnv || !preset.baseURL || (saved.baseURL && saved.baseURL !== preset.baseURL)) return [];
  const ops = [];
  const set = (field, value) => ops.push({ op: 'set', path: ['providers', route, field], value });
  for (const field of ['displayName', 'baseURL', 'api']) {
    if (!saved[field] && preset[field]) set(field, preset[field]);
  }
  if (!saved.apiKeyEnv) {
    // A key entered after the reference was lost was stored under the route-derived name.
    const derived = providerCredentialRef(route);
    const status = await credentials.describe([derived]);
    if (!status.ok) throw new Error(status.error?.message || '无法核对金山云模型凭证');
    const key = status.value[derived];
    set('apiKeyEnv', key?.configured && key.source === 'file' ? derived : preset.apiKeyEnv);
  }
  const models = saved.models?.map(model => {
    const seed = preset.models?.find(item => item.id === model.id);
    const levels = model.reasoningEfforts;
    // The generic switch used this exact trio when re-enabled. Keep custom mappings and explicit opt-outs.
    const generic = levels && Object.keys(levels).length === 3 && ['low', 'medium', 'high'].every(level => levels[level] === level);
    // With an intact credential an absent field can mean the user turned reasoning off.
    const incomplete = levels === undefined && !saved.apiKeyEnv;
    if (!seed?.reasoningEfforts?.max || model.defaultReasoningEffort !== undefined || (!incomplete && !generic)) return model;
    return { ...model, reasoningEfforts: { ...seed.reasoningEfforts, ...levels }, defaultReasoningEffort: seed.defaultReasoningEffort };
  });
  if (models?.some((model, index) => model !== saved.models[index])) set('models', models);
  return ops;
}

export function createModelBridge({ hostRemote }) {
  function createDshModelBridge(ctx, { isActive = () => true } = {}) {
    const checkActive = () => {
      if (!isActive()) throw Object.assign(new Error('Studio 已卸载，模型同步已取消'), { code: 'STUDIO_SCOPE_DISPOSED' });
    };
    const describe = async () => {
      checkActive();
      const response = await ctx.remote.settings.describe();
      checkActive();
      if (!response?.ok) throw new Error(response?.error?.message || 'DSH 模型配置不可用');
      return response.value;
    };
    const applyProfiles = async ({ profiles, keys = {}, initialize = false, discoveredModels }) => {
      const document = await describe();
      const namespace = (document.namespaces || []).find(item => item.ns === DSH_MODEL_SETTINGS_NS);
      if (initialize && Object.hasOwn(namespace?.user || {}, 'providers')) return;
      // Studio's bundled Host takes each model's own default; a stock Host
      // has only the route-level one.
      const supportsModelDefaults = hostSupportsModelDefaults(namespace);
      const valid = profiles.filter(profile => profile?.enabled !== false && String(profile?.modelName || '').trim())
        .sort((left, right) => Number(right.default === true) - Number(left.default === true));
      if (!valid.length) throw new Error('至少保留一个模型配置');
      const catalogs = discoveredModels ? valid.map(() => ({ items: discoveredModels }))
        : await Promise.all(valid.map(profile => hostRemote.modelCatalog(modelProfileId(profile)).catch(() => null)));
      checkActive();
      const routes = valid.map((profile, index) => dshModelRoute(profile, index));
      // DSH groups the selector by route, so one connection is one route and
      // every model of that connection shares it. Group the profiles by route
      // and emit a single operation per route.
      const byRoute = new Map();
      valid.forEach((profile, index) => {
        const route = routes[index];
        if (!byRoute.has(route)) byRoute.set(route, []);
        byRoute.get(route).push({ profile, index });
      });
      const operations = [...byRoute].map(([route, members]) => {
        const { profile, index } = members[0];
        const modelName = String(profile.modelName).trim();
        const provider = String(profile.provider || 'ksyun').trim() || 'ksyun';
        const wire = dshConnectionProtocol(members.map(member => member.profile));
        const baseUrl = normalizeModelEndpoint(profile.baseUrl, provider);
        if (!baseUrl) throw new Error(`模型 ${modelName} 需要填写 API 地址`);
        // DSH appends `/messages` to an Anthropic route's base URL, so the
        // route has to carry the same version segment the engine process is
        // given. Without it a summary request to the official DeepSeek
        // endpoint 404s while the engine's own turns keep working.
        const routedBaseUrl = harnessModelEndpoint(baseUrl, wire);
        const credentialName = modelCredentialName(profile, index);
        // A route serves exactly the models configured on its connection —
        // never the whole vendor catalog, which dragged embeddings, video and
        // speech models into the chat selector.
        const models = members.map(({ profile: member, index: memberIndex }) => {
          const memberName = String(member.modelName).trim();
          const reasoning = studioReasoning(member);
          const reasoningEfforts = reasoning?.efforts ?? (member.reasoningLevels?.length === 0 ? false : undefined);
          const items = catalogs[memberIndex]?.items || [];
          const fallback = { id: memberName, name: memberName, input: member.input || ['text'] };
          const configuredModel = items.find(item => item.id === memberName);
          const capability = admitModelCapabilities({ ...member, input: member.input }, configuredModel || fallback);
          return { id: memberName, name: member.displayName || memberName, contextWindow: capability.contextWindow,
            maxTokens: capability.maxOutputTokens, input: capability.input,
            ...(reasoningEfforts !== undefined ? { reasoningEfforts } : {}),
            // Each model keeps its own default where the Host takes one; a
            // route-level default would also reach siblings that never
            // declared it.
            ...(reasoning && supportsModelDefaults ? { defaultReasoningEffort: reasoning.defaultEffort } : {}) };
        });
        const reasoning = routeReasoningDefault(members.map(({ profile: member }) => member));
        return { route, modelName, provider, baseUrl, credentialName, operation: { op: 'set', path: ['providers', route], value: {
          displayName: (route === KSYUN_DEFAULT_ROUTE ? profile.connectionName || namespace?.base?.providers?.[route]?.displayName : modelPresentationProvider(profile)?.name)
            || providerDisplayName(profile), api: wire, apiKeyEnv: credentialName,
          baseURL: routedBaseUrl,
          ...dshConnectionHeaders(members.map(member => member.profile)),
          ...dshGatewayCompatibility(wire, baseUrl),
          ...(reasoning ? { reasoning } : {}),
          models,
        } } };
      });
      const providerOperations = [
        ...Object.keys(namespace?.value?.providers || {}).filter(route => route.startsWith('agentkit-studio-') && !operations.some(item => item.route === route)).map(route => ({ op: 'unset', path: ['providers', route] })),
        ...operations.map(item => item.operation),
      ];
      const previousProviders = namespace?.value?.providers || {};
      const restoreProviders = Object.keys(previousProviders).filter(route => route.startsWith('agentkit-studio-'))
        .map(route => {
          // The live Host may project a gateway onto a process-local proxy port.
          // A settings rollback must restore the endpoint from the saved profile.
          const baseURL = namespace.user?.providers?.[route]?.baseURL ?? namespace.base?.providers?.[route]?.baseURL;
          const value = baseURL === undefined ? previousProviders[route] : { ...previousProviders[route], baseURL };
          return { op: 'set', path: ['providers', route], value };
        })
        .concat(operations.map(item => item.route).filter(route => !Object.hasOwn(previousProviders, route))
          .map(route => ({ op: 'unset', path: ['providers', route] })));
      let providerRevision = namespace?.revision;
      const rollback = async (defaultNamespace) => {
        try {
          if (restoreProviders.length) await ctx.remote.settings.mutate(DSH_MODEL_SETTINGS_NS, restoreProviders, providerRevision);
          if (defaultNamespace?.value) {
            const old = defaultNamespace.value;
            await ctx.remote.settings.mutate(DSH_DEFAULT_MODEL_SETTINGS_NS, [
              Object.hasOwn(old, 'provider') ? { op: 'set', path: ['provider'], value: old.provider } : { op: 'unset', path: ['provider'] },
              Object.hasOwn(old, 'model') ? { op: 'set', path: ['model'], value: old.model } : { op: 'unset', path: ['model'] },
              Object.hasOwn(old, 'reasoningEffort') ? { op: 'set', path: ['reasoningEffort'], value: old.reasoningEffort } : { op: 'unset', path: ['reasoningEffort'] },
            ], defaultNamespace.revision);
          }
        } catch { /* best-effort compensation, original failure remains authoritative */ }
      };
      // Write credentials before activating any route. The credential remote
      // intentionally does not expose secret reads, so a failed write cannot
      // be rolled back safely. An unused reference is harmless, while an
      // active route with only some credentials is not.
      for (const item of operations) {
        const key = String(keys[item.credentialName] || '').trim();
        if (!key) continue;
        if (!isCredentialRefName(item.credentialName)) throw new Error(`模型 ${item.modelName} 的凭证引用不合法（只允许字母、数字和下划线，且不能以数字开头）：${item.credentialName}`);
        checkActive();
        const stored = await ctx.remote.credentials.set(item.credentialName, key);
        checkActive();
        if (!stored?.ok) throw new Error(stored?.error?.message || `模型 ${item.modelName} 凭证保存失败`);
      }
      const response = await ctx.remote.settings.mutate(DSH_MODEL_SETTINGS_NS, providerOperations, namespace?.revision);
      checkActive();
      if (!response?.ok) throw new Error(response?.error?.message || 'DSH 模型配置保存失败');
      providerRevision = response.value?.revision ?? providerRevision;
      const defaultNamespace = (await describe()).namespaces?.find(item => item.ns === DSH_DEFAULT_MODEL_SETTINGS_NS);
      if (initialize && (defaultNamespace?.user?.model || defaultNamespace?.user?.provider)) return;
      if (!defaultNamespace) { await rollback(); throw new Error('DSH 默认模型设置不可用，无法让新会话使用该模型'); }
      const first = operations[0];
      // The default effort belongs to the default model: a level left behind by
      // an earlier profile makes every fresh session fail with
      // `UNSUPPORTED_REASONING_EFFORT` for a level this model never declared,
      // so a profile without a reasoning declaration must clear the field.
      const defaultEffort = studioReasoning(valid[0])?.defaultEffort;
      let defaultResponse;
      try {
        defaultResponse = await ctx.remote.settings.mutate(DSH_DEFAULT_MODEL_SETTINGS_NS, [
          { op: 'set', path: ['provider'], value: first.route }, { op: 'set', path: ['model'], value: first.modelName },
          defaultEffort ? { op: 'set', path: ['reasoningEffort'], value: defaultEffort } : { op: 'unset', path: ['reasoningEffort'] },
        ], defaultNamespace.revision);
      } catch (error) { await rollback(defaultNamespace); throw error; }
      checkActive();
      if (!defaultResponse?.ok) { await rollback(defaultNamespace); throw new Error(defaultResponse?.error?.message || 'DSH 默认模型保存失败'); }
      return { provider: first.provider, route: first.route, model: first.modelName, profiles: operations.map(({ operation, ...item }) => item) };
    };
    return {
      describe,
      applyProfiles,
      async migrateKingsoftCompat(namespace) {
        // Refetch and recompute on conflict so a concurrent native edit always wins.
        for (let attempt = 0; attempt < 2; attempt++) {
          const operations = Object.entries(namespace?.user?.providers || {})
            .filter(([route, profile]) => route.startsWith('agentkit-studio-') && profile?.compat?.supportsStore === false
              && isKingsoftModelEndpoint(profile.baseURL ?? namespace.base?.providers?.[route]?.baseURL))
            .map(([route]) => ({ op: 'unset', path: ['providers', route, 'compat', 'supportsStore'] }));
          operations.push(...await repairKingsoftPreset(namespace, ctx.remote.credentials));
          if (!operations.length) return;
          checkActive();
          const response = await ctx.remote.settings.mutate(DSH_MODEL_SETTINGS_NS, operations, namespace.revision);
          if (response?.ok) return;
          if (attempt || response?.error?.code !== 'settings/conflict') throw new Error(response?.error?.message || '金山云模型协议兼容设置更新失败');
          namespace = (await describe()).namespaces.find(item => item.ns === DSH_MODEL_SETTINGS_NS);
        }
      },
      async connectKingsoftPreset(apiKey) {
        const { namespaces } = await describe();
        const directory = namespaces.find(item => item.ns === DSH_MODEL_SETTINGS_NS);
        const preset = directory?.base?.providers?.[KSYUN_DEFAULT_ROUTE];
        if (!preset?.baseURL || !preset.apiKeyEnv || Object.hasOwn(directory.user || {}, 'providers'))
          throw new Error('请在完整模型设置中选择要配置的提供商');
        const answer = await ctx.remote.llm.discoverModels(DSH_MODEL_SETTINGS_NS, {
          provider: KSYUN_DEFAULT_ROUTE, api: preset.api, baseURL: preset.baseURL, apiKey,
        });
        checkActive();
        if (!answer.ok) throw new Error(answer.error?.message || '读取金山云模型目录失败');
        const models = answer.value;
        const preferred = preset.models?.find(seed => models.some(model => model.id === seed.id));
        const model = models.find(item => item.id === preferred?.id) || models[0];
        if (!model) throw new Error('这个 Key 暂无可用的对话模型，请检查模型服务权限');
        const connection = { provider: 'ksyun', baseUrl: preset.baseURL };
        const declared = catalogReasoningMetadata(model);
        const reasoning = preferred?.reasoningEfforts !== undefined && declared.reasoningLevels === undefined
          ? { reasoningEfforts: preferred.reasoningEfforts, defaultReasoningEffort: declared.defaultReasoningEffort ?? preferred.defaultReasoningEffort }
          : importedModelReasoning(model, connection);
        // A first install can bind its first conversation without storing another copy of the key in Studio.
        const profile = { id: 'default', dshProvider: KSYUN_DEFAULT_ROUTE, ...connection,
          connectionName: preset.displayName, modelName: model.id,
          displayName: model.name !== model.id ? model.name : preferred?.name || model.name,
          credentialName: preset.apiKeyEnv, input: model.inputModalities, contextWindow: model.contextWindow,
          maxOutputTokens: model.maxTokens, default: true,
          ...reasoning,
        };
        await applyProfiles({ profiles: [profile], keys: { [preset.apiKeyEnv]: apiKey }, initialize: true,
          discoveredModels: [{ ...profile, id: model.id }] });
        const status = await ctx.remote.credentials.describe([preset.apiKeyEnv]);
        if (!status.ok || !status.value?.[preset.apiKeyEnv]?.configured) throw new Error('模型设置已变化，请重新打开完整模型设置');
      },
      apply: async ({ provider, baseUrl, modelName, apiKey }) => applyProfiles({
        profiles: [{ provider, baseUrl, modelName, credentialName: DSH_MODEL_CREDENTIAL }],
        keys: { [DSH_MODEL_CREDENTIAL]: apiKey },
      }),
      credentialStatus: async name => {
        checkActive();
        const response = await ctx.remote.credentials.describe([name || DSH_MODEL_CREDENTIAL]);
        checkActive();
        if (!response?.ok) throw new Error(response?.error?.message || 'DSH 模型凭证不可用');
        return response.value?.[name || DSH_MODEL_CREDENTIAL] || { configured: false };
      },
    };
  }
  return { createDshModelBridge };
}
