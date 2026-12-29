import { KSYUN_DEFAULT_ROUTE, providerCredentialRef, HARNESS_SERVICE_MODEL_PROVIDER, ROUTEMIND_PROVIDER } from '../../model-route.mjs';
import { dshGatewayCompatibility, normalizeModelEndpoint, piAiEndpoint, studioApiEndpoint } from '../../model-endpoint.mjs';
import { importedModelReasoning } from '../../model-catalog-reasoning.mjs';
import { studioReasoning } from '../../model-reasoning.mjs';
import { DEFAULT_CONTEXT_WINDOW, DEFAULT_MAX_OUTPUT_TOKENS } from '../../model-capabilities.mjs';
import { hasConfiguredAuthentication } from '../../model-profile-contract.mjs';

const NS = 'llm-pi-ai';
const DEFAULT = 'agent-default-model';
const REGISTRY = 'agentkit-model-registry';
// DSH advertises each built-in endpoint but does not declare its protocol.
// Offer templates only for the protocols the Studio probe understands.
const templates = {
  anthropic: 'anthropic-messages', openai: 'openai-responses',
  deepseek: 'openai-completions', openrouter: 'openai-completions',
  moonshotai: 'openai-completions', groq: 'openai-completions',
};
const stale = '配置已经变更，请返回列表后重新打开';
const set = (path, value) => value === undefined ? { op: 'unset', path } : { op: 'set', path, value };
const newId = () => crypto.randomUUID().replaceAll('-', '');
const valueOf = result => {
  if (!result?.ok) throw new Error(result?.error?.code === 'settings/conflict' ? stale : result?.error?.message || '无法访问模型设置');
  return result.value;
};

export function modelFromListing(item, profile) {
  const seed = (profile.seeds || profile.models)?.find(model => model.id === item.id);
  const provider = profile.route === KSYUN_DEFAULT_ROUTE ? 'ksyun' : 'custom';
  const declared = importedModelReasoning(item, { provider, baseUrl: profile.baseURL });
  const reasoning = studioReasoning(item.reasoningLevels === undefined && seed?.reasoningEfforts
    ? { provider, ...seed, defaultReasoningEffort: item.defaultReasoningEffort || seed.defaultReasoningEffort }
    : { provider, ...declared });
  const contextWindow = item.contextWindow || seed?.contextWindow || DEFAULT_CONTEXT_WINDOW;
  return { id: item.id, name: item.name && item.name !== item.id ? item.name : seed?.name || item.id,
    contextWindow, maxTokens: item.maxOutputTokens || Math.min(contextWindow, seed?.maxTokens || DEFAULT_MAX_OUTPUT_TOKENS),
    input: !item.inputKnown && seed?.input ? seed.input : item.input || ['text'],
    ...(reasoning ? { reasoningEfforts: reasoning.efforts, defaultReasoningEffort: reasoning.defaultEffort }
      : item.reasoningLevels?.length === 0 ? { reasoningEfforts: false } : {}) };
}

export function newProvider() {
  const route = 'agentkit-studio-' + newId();
  return { route, displayName: '', api: 'openai-completions', baseURL: '', models: [], apiKeyEnv: providerCredentialRef(route) };
}

// A session edits exactly one provider. The value projected by the Host may
// contain a temporary inference proxy, so editable addresses come from disk.
export function createModelEditor({ remote, hostRemote, directories }) {
  const documents = async () => {
    const result = valueOf(await remote.settings.describe());
    return Object.fromEntries(result.namespaces.map(entry => [entry.ns, entry]));
  };
  const mutate = async (entry, ops) => valueOf(await remote.settings.mutate(entry.ns, ops, entry.revision));
  // DSH builds its catalog by awaiting every runtime, including remote ones.
  // Local settings and credentials are sufficient to edit configured providers.
  async function readLocal() {
    const [docs, directory] = await Promise.all([documents(), remote.llm.listConfigurableProviders()]);
    const ns = docs[NS];
    if (!ns) throw new Error('当前 Host 尚未加载模型提供商');
    const entries = valueOf(directory);
    const choices = entries.filter(item => item.settingsNs === NS && !item.declared && item.defaultBaseURL);
    const base = ns.base?.providers || {};
    const saved = ns.user?.providers || {};
    const routes = new Set([...Object.keys(base), ...Object.keys(saved)]);
    const providers = [];
    for (const route of routes) {
      const movedPreset = route === KSYUN_DEFAULT_ROUTE && saved[route]?.baseURL && saved[route].baseURL !== base[route]?.baseURL;
      const item = movedPreset ? saved[route] : { ...base[route], ...saved[route] };
      const known = choices.find(choice => choice.provider === route);
      const baseURL = item.baseURL || known?.defaultBaseURL;
      const apiKeyEnv = item.apiKeyEnv;
      providers.push({ route, displayName: item.displayName || known?.displayName || route, apiKeyEnv,
        headerAuth: hasConfiguredAuthentication(item.headers),
        api: item.api, baseURL, models: item.models || [], runtimeModels: !item.models, needsKey: movedPreset && !item.apiKeyEnv,
        managed: !item.baseURL || !item.models?.length || !['openai-completions', 'openai-responses', 'anthropic-messages'].includes(item.api) });
    }
    // Independent DSH adapters own a separate settings row. Use the
    // registered namespace and never copy their models into the pi-ai map.
    for (const entry of entries) {
      const owner = docs[entry.settingsNs];
      if (!owner || entry.settingsPath?.length !== 0 || !owner.value?.apiKeyEnv) continue;
      const route = entry.provider;
      providers.push({ route, displayName: entry.displayName || route, managed: true, owner,
        baseURL: owner.value.baseURL || entry.defaultBaseURL, apiKeyEnv: owner.value.apiKeyEnv,
        models: [], runtimeModels: true });
    }
    const refs = [...new Set(providers.map(p => p.apiKeyEnv).filter(Boolean))];
    const keys = {};
    for (let i = 0; i < refs.length; i += 64)
      Object.assign(keys, valueOf(await remote.credentials.describe(refs.slice(i, i + 64))));
    for (const p of providers) {
      p.sharedKey = !!p.apiKeyEnv && providers.some(other => other !== p && other.apiKeyEnv === p.apiKeyEnv);
      p.credential = p.needsKey ? undefined : p.headerAuth ? { configured: true, source: 'headers' } : keys[p.apiKeyEnv];
      if (p.route === KSYUN_DEFAULT_ROUTE && !p.credential?.configured && !saved[p.route]) {
        p.seedOnly = true;
        p.seeds = p.models;
        p.models = [];
      }
    }
    const visible = providers.filter(p => ![ROUTEMIND_PROVIDER, HARNESS_SERVICE_MODEL_PROVIDER].includes(p.route));
    return { ns, defaults: docs[DEFAULT], registry: docs[REGISTRY], providers: visible, current: docs[DEFAULT]?.value,
      choices: choices.filter(c => Object.hasOwn(templates, c.provider)).map(c => ({ ...c, api: templates[c.provider] })) };
  }
  // Keep only the redacted view for this Host. A completed read from a
  // previous connection or before a write cannot repopulate the snapshot.
  let snapshot, pending;
  function invalidate() { snapshot = pending = undefined; }
  function read() {
    if (pending) return pending;
    const request = readLocal().then(next => {
      if (pending !== request) throw new Error(stale);
      snapshot = next;
      return next;
    }).finally(() => { if (pending === request) pending = undefined; });
    pending = request;
    return request;
  }
  async function readCatalog(local, includeKsxc, refresh = false) {
    if (!includeKsxc && !local.providers.some(p => p.runtimeModels && !p.seedOnly)) return local;
    const shared = directories?.();
    // readCatalog joins an in-flight request but also replays the last failure.
    if (shared && (refresh || shared.catalogState.getSnapshot().status === 'error')) await shared.refreshCatalog();
    const result = shared && await shared.readCatalog();
    const catalog = shared ? result.value : valueOf(await remote.models.catalog());
    if (result?.status === 'error' || !catalog) throw new Error('暂时无法获取运行时模型');
    const models = route => catalog.groups.find(group => group.id === route)?.models || [];
    return { ...local, current: local.current ?? catalog.default, ksxcModels: includeKsxc ? models('ksxc') : [],
      providers: local.providers.map(p => p.runtimeModels && !p.seedOnly ? { ...p, models: models(p.route) } : p) };
  }
  function target(state, profile, key) {
    const old = state.providers.find(item => item.route === profile.route);
    const baseUrl = profile.baseURL;
    if (old && !old.needsKey && old.baseURL === baseUrl && old.api === profile.api) {
      return { nativeRoute: profile.route, revision: state.ns.revision, baseUrl, ...(key && { apiKey: key }) };
    }
    if (!key) throw new Error('新连接需要单独填写 API Key');
    return { baseUrl: studioApiEndpoint(baseUrl, profile.api), apiKey: key, protocol: profile.api };
  }
  async function discover(state, profile, key) {
    const { items } = await hostRemote.probeModelEndpoint({ ...target(state, profile, key), chatOnly: true });
    if (!items.length) throw new Error('没有可用的对话模型，请检查模型权限');
    return items.map(item => modelFromListing(item, profile));
  }
  async function check(state, profile, key, modelName, signal) {
    const answer = await hostRemote.probeModelWire({ ...target(state, profile, key), modelName, onlyProtocol: profile.api }, signal);
    if (answer.wire !== profile.api) {
      const reason = { authentication: '请检查 API Key', rate_limit: '请求过于频繁', timeout: '请求超时' }[answer.reason];
      throw new Error(modelName + ' 检查失败，' + (reason || '请检查模型 ID、地址和 API 协议'));
    }
  }
  async function select(state, route, model) {
    return mutate(state.defaults, [set(['provider'], route), set(['model'], model.id), set(['reasoningEffort'], model.defaultReasoningEffort)]);
  }
  async function setDisabled(state, route, ids) {
    if (!state.registry) throw new Error('当前 Host 不支持停用模型');
    return mutate(state.registry, [set(['disabled', route], ids.length ? ids : undefined)]);
  }
  async function toggle(state, route, id, enabled) {
    const disabled = new Set(state.registry.user?.disabled?.[route] || []);
    if (enabled) disabled.delete(id);
    else disabled.add(id);
    return setDisabled(state, route, [...disabled]);
  }
  async function persist(entry, ops, ref, key, separate) {
    if (separate) valueOf(await remote.credentials.set(ref, key));
    try {
      if (ops.length) await mutate(entry, ops);
    } catch (error) {
      if (separate) valueOf(await remote.credentials.unset(ref));
      throw error;
    }
    if (!separate && key) valueOf(await remote.credentials.set(ref, key));
  }
  async function save(state, profile, key = '') {
    const { route, api, models } = profile;
    const previous = state.providers.find(item => item.route === route);
    const moved = previous && (previous.needsKey || previous.baseURL !== profile.baseURL || previous.api !== api);
    const entry = previous?.owner || state.ns;
    if ((await documents())[entry.ns]?.revision !== entry.revision) throw new Error(stale);
    const rotate = key && (!profile.apiKeyEnv || previous?.sharedKey || (previous?.credential?.configured && previous.credential.source !== 'file'));
    const ref = moved || rotate ? 'STUDIO_MODEL_' + newId().toUpperCase() : profile.apiKeyEnv;
    const path = previous?.owner ? [] : ['providers', route];
    if (previous?.managed) {
      if (!key) throw new Error('请填写 API Key');
      return persist(entry, rotate ? [set([...path, 'apiKeyEnv'], ref)] : [], ref, key, rotate);
    }
    const baseURL = previous && !moved ? profile.baseURL : piAiEndpoint(normalizeModelEndpoint(profile.baseURL), api);
    if ((!previous || moved) && !key) throw new Error('新连接需要单独填写 API Key');
    if (!models.length) throw new Error('请至少保留一个模型');
    const fields = { displayName: profile.displayName.trim(), baseURL, api, apiKeyEnv: ref, models };
    const saved = state.ns.user?.providers?.[route];
    if (!saved || moved) fields.compat = dshGatewayCompatibility(api, baseURL).compat;
    const ops = Object.entries(fields).filter(([name, value]) => JSON.stringify(saved?.[name]) !== JSON.stringify(value))
      .map(([name, value]) => set([...path, name], value));
    if (moved && saved?.headers) ops.push(set([...path, 'headers'], undefined));
    if (saved?.reasoning && models.some(model => !model.reasoningEfforts?.[saved.reasoning])) ops.push(set([...path, 'reasoning'], undefined));
    await persist(entry, ops, ref, key, !previous || moved || rotate);
    const disabled = state.registry?.user?.disabled?.[route] || [];
    const kept = disabled.filter(id => models.some(model => model.id === id));
    if (kept.length < disabled.length) await setDisabled(state, route, kept);
    const selection = state.defaults?.value;
    const active = selection?.provider === route && models.find(item => item.id === selection.model);
    const first = !state.defaults?.user?.provider && !state.defaults?.user?.model &&
      !state.providers.some(p => p.credential?.configured) && !Object.keys(state.ns.user?.providers || {}).length;
    if (active && active.defaultReasoningEffort !== previous?.models.find(item => item.id === active.id)?.defaultReasoningEffort)
      await select(state, route, active);
    else if (first && models.length && state.defaults) await select(state, route, models[0]);
  }
  async function remove(state, route) {
    await mutate(state.ns, [set(['providers', route], undefined)]);
    if (state.registry?.user?.disabled?.[route]?.length) await setDisabled(state, route, []);
  }
  async function clearKey(state, profile) {
    const entry = profile.owner || state.ns;
    if ((await documents())[entry.ns]?.revision !== entry.revision) throw new Error(stale);
    if (profile.sharedKey || profile.credential?.source !== 'file') throw new Error('只能清除本机独占的密钥');
    valueOf(await remote.credentials.unset(profile.apiKeyEnv));
  }
  return { read, snapshot: () => snapshot, invalidate, readCatalog, discover, check, save, remove, clearKey, select, toggle };
}
