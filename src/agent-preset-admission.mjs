import { harnessServiceHostBindings } from './providers/dsh-node-builtin-catalog.mjs';
import { HARNESS_SERVICE_PRESET_SUFFIX } from './harness-service-preset.mjs';
/**
 * The narrow bridge between a Studio AgentRevision and the public DSH
 * agent-preset registry.
 *
 * This module admits a dsh-native revision only when its model is the active
 * DSH route. Studio tool/MCP/Skill/platform bindings are not DSH Cordis
 * declarations, so silently putting them in an empty preset would produce a
 * successful looking chat that runs the wrong composition. Those resource
 * bindings are routed through the Studio DSH provider bridge, which keeps the
 * native Session UI while delegating runtime work to Studio. The independent engine owns local Harness turns; DSH-native and Codex
 * retain their own execution owners.
 */
import { NATIVE_DSH_TURN_CONTRACT } from './contracts/native-dsh.mjs';
import { selectedNativeBuildContract } from './build-engine.mjs';
import { dshComponentBindings } from './providers/dsh-component-bindings.mjs';
import { knowledgeBindings } from './knowledge-tools.mjs';
import { legacyMemoryBindings } from './legacy-memory-tools.mjs';
import { isRoutableRuntimeType, isNativeTurnRuntimeType } from './runtime-contract.mjs';
import { cloudAgentModels, CLOUD_PROVIDER } from './cloud-chat-contract.mjs';
import { CODEX_PROVIDER } from './providers/codex-models.mjs';
import { ksxcUsesCloudAuth } from './ksxc-auth-env.mjs';
import { dshModelRoute, isNativeModelProfileId, legacyKingsoftDefault } from './model-route.mjs';

export { dshModelRoute } from './model-route.mjs';

// A degraded preset is usable immediately, but the Host keeps the exact same
// prompt: one transport blip must not remove an MCP/Skill binding for the rest
// of the process. Probe again at 30s, 2min and 10min after degradation; a
// strict probe is the only way to retire the placeholder without guessing that
// recovery happened.
const DEFAULT_RESOURCE_REPROBE_DELAYS_MS = Object.freeze([30000, 120000, 600000]);

function resourceReprobeDelays(value) {
  if (value === undefined) return DEFAULT_RESOURCE_REPROBE_DELAYS_MS;
  if (!Array.isArray(value) || value.some((delay, index) => !Number.isFinite(Number(delay))
    || Number(delay) < 0 || (index > 0 && Number(delay) < Number(value[index - 1])))) {
    throw new TypeError('reprobeDelaysMs 必须是从降级时刻起递增的非负毫秒数组');
  }
  return Object.freeze(value.map(Number));
}

function encodedId(value) {
  return encodeURIComponent(String(value))
    .replace(/%/g, '_')
    .replace(/[^A-Za-z0-9_.-]/g, '_')
    .slice(0, 180) || 'unknown';
}

function bindingValueCount(value) {
  if (Array.isArray(value)) return value.length;
  if (value && typeof value === 'object') return Object.keys(value).length;
  return value ? 1 : 0;
}

function modelProfileIds(agent = {}) {
  const bindings = agent?.spec?.bindings && typeof agent.spec.bindings === 'object'
    ? agent.spec.bindings : {};
  const values = Array.isArray(bindings.modelProfileIds) ? bindings.modelProfileIds : [];
  return [...new Set([bindings.modelProfileId, ...values].map(value =>
    typeof value === 'string' ? value : value?.resourceId || value?.id).filter(Boolean).map(String))];
}

/**
 * Resolve the Agent's primary bound model to the exact DSH route published by
 * the Studio model bridge. An Agent may advertise fallback models, but a DSH
 * Session still needs one deterministic initial route; the first binding is
 * the persisted primary (`modelProfileId`) and users can switch afterward.
 */
export function dshModelSelection(agent = {}, settings = {}, options) {
  return boundModel(modelProfileIds(agent)[0], settings, options);
}

function boundModel(id, settings, { resolvedProfile, childModels = [] } = {}) {
  if (!id) return undefined;
  const profiles = Array.isArray(settings?.values?.modelProfiles) ? settings.values.modelProfiles : [];
  const bound = String(id).trim();
  const nativeId = isNativeModelProfileId(bound);
  let index = profiles.findIndex(profile => String(profile?.id || '').trim() === bound);
  if (index < 0 && !nativeId) {
    index = profiles.findIndex(profile => profile?.enabled !== false && (
      String(profile?.modelName || '').trim() === bound || (resolvedProfile?.id && profile.id === resolvedProfile.id)));
  }
  if (index < 0 && bound === 'default') {
    const legacy = legacyKingsoftDefault(profiles);
    if (legacy) index = profiles.indexOf(legacy);
  }
  const profile = index >= 0 ? profiles[index] : undefined;
  if (!profile?.modelName || profile.enabled === false || childModels.some(value => value !== profile.id)) return undefined;
  return { provider: dshModelRoute(profile, index), model: String(resolvedProfile?.modelName || profile.modelName).trim() };
}

// Child roles share the parent turn's profile in Studio-managed Harness.
function childModelIds(agent) {
  const roles = agent.spec?.subAgents ?? agent.spec?.sub_agents ?? [];
  return roles.map(role => role.modelProfileId ?? role.model_profile_id).filter(Boolean);
}

function harnessModel(route, agent, settings) {
  const [primary] = modelProfileIds(agent);
  if (!route.acceptsModelProfiles || !primary) return route.modelSelection;
  // Gateway discovery can advertise models without a local profile. The
  // managed service can only start a turn with an installed model route.
  const selection = boundModel(primary, settings);
  if (!selection) throw Object.assign(new Error('请先在「设置 → 模型」中添加或启用 Agent 绑定的默认模型。'),
    { code: 'NATIVE_ENGINE_MODEL_UNAVAILABLE' });
  const childModels = childModelIds(agent);
  if (childModels.length && !boundModel(primary, settings, { childModels })) {
    throw Object.assign(new Error('子任务角色与默认模型不一致，请将角色的使用模型改为「沿用父任务模型」。'),
      { code: 'NATIVE_ENGINE_CHILD_MODEL_UNAVAILABLE' });
  }
  return selection;
}

function toolBindingRefs(agent = {}) {
  const bindings = agent?.spec?.bindings && typeof agent.spec.bindings === 'object'
    ? agent.spec.bindings : {};
  const values = Array.isArray(bindings.tools) ? bindings.tools : [];
  return values.map(value => {
    if (typeof value === 'string') return value;
    return value?.resourceId || value?.id || value?.name || '';
  }).filter(Boolean).map(String);
}

/**
 * Keep the scope-only persona plugin singular in a derived preset.
 *
 * The standard preset owns one persona row, but older live profile layers and
 * hot-reloaded compositions can contribute a second row under a different id.
 * Both rows register the same prompt section names and the second activation
 * then rejects the whole Agent before a Session can be created. Persona is a
 * scope-only override, so retaining the first declared row is the safe
 * normalization; other plugins are allowed to appear more than once with
 * different configuration and must not be deduplicated here.
 */
function normalizePersonaRows(rows) {
  let seen = false;
  return rows.filter(row => {
    if (row?.name !== '@deepseek-ai/dsh-persona') return true;
    if (seen) return false;
    seen = true;
    return true;
  });
}

function modelProfileMatchesActiveRoute(profileId, activeModel) {
  const configured = String(activeModel?.values?.modelName || activeModel?.values?.model || '').trim().toLowerCase();
  if (!configured) return false;
  const candidate = String(profileId || '').trim().toLowerCase();
  if (!candidate) return false;
  // AgentEngine model resources are namespaced (for example
  // model:provider:deepseek-v4-flash:live). DSH's native loop has one active
  // provider route, so only an exact model-id match is safe to admit.
  return candidate === configured || candidate.split(':').some(part => part === configured);
}

/**
 * Return the references that the current empty-preset provider cannot apply.
 * @param {object} agent - normalized AgentEngine Agent detail
 */
export function unsupportedDshBindings(agent = {}, { activeModel } = {}) {
  const spec = agent.spec && typeof agent.spec === 'object' ? agent.spec : {};
  const bindings = spec.bindings && typeof spec.bindings === 'object' ? spec.bindings : {};
  const refs = [];
  const profiles = modelProfileIds(agent);
  if (profiles.length > 1 || (profiles.length === 1 && !modelProfileMatchesActiveRoute(profiles[0], activeModel))) {
    refs.push('model');
  }
  for (const [key, label] of [
    ['tools', 'tool'],
    ['mcpServers', 'mcp'],
    ['skills', 'skill'],
    ['plugins', 'plugin'],
    ['a2a', 'a2a'],
  ]) {
    if (bindingValueCount(bindings[key]) > 0) refs.push(label);
  }
  return [...new Set(refs)];
}

export { HARNESS_SERVICE_PRESET_SUFFIX };

export function dshPresetId(agentId, revision = 1, buildId = '') {
  const rev = Number.isFinite(Number(revision)) && Number(revision) > 0 ? Number(revision) : 1;
  return `agentkit-studio-agent-${encodedId(agentId)}-r${rev}${buildId ? `-${encodedId(buildId)}` : ''}`;
}

export function dshPresetEligibility(agent = {}, options = {}) {
  const runtime = String(agent?.spec?.runtime?.type || agent?.runtime?.type || agent?.framework || '').trim().toLowerCase();
  const local = agent?.metadata?.local === true || agent?.source === 'local-studio'
    || (agent?.source === undefined && agent?.metadata?.local !== false);
  if (!isRoutableRuntimeType(runtime)) {
    return { ok: false, code: 'STUDIO_PRESET_RUNTIME_UNSUPPORTED', message: '当前 Agent runtime 没有 DSH 原生会话适配器', runtime };
  }
  const studioDeployment = agent.source === 'studio-deployment' && /^dep_[a-f0-9]{32}$/.test(agent.deployment?.id || '');
  const managedRuntime = agent.source === 'agentengine-managed-runtime' && agent.managedRuntime === true
    && String(agent.deployment?.DeploymentType || agent.deployment?.deploymentType || '').toLowerCase() === 'managedruntime';
  if (!local && !studioDeployment && !managedRuntime) {
    return { ok: false, code: 'STUDIO_DEPLOYMENT_REQUIRED', message: '仅支持从 Studio 部署或 AgentEngine ManagedRuntime 进入云端会话', runtime };
  }
  const unsupported = unsupportedDshBindings(agent, options);
  const agentId = String(agent?.metadata?.id || agent?.id || '').trim();
  if (!agentId) return { ok: false, code: 'STUDIO_PRESET_AGENT_ID_MISSING', message: 'AgentId 不能为空' };
  const revision = Number(agent?.metadata?.revision || agent?.revision || 1) || 1;
  const bridge = !local || runtime !== 'dsh-native' || unsupported.length > 0;
  return {
    ok: true,
    agentId,
    revision,
    presetId: dshPresetId(agentId, revision, !local && agent.deployment?.versionId !== 'initial' ? agent.deployment?.versionId : ''),
    runtime,
    local,
    mode: bridge ? 'studio-bridge' : 'dsh-native',
    ...(managedRuntime ? { source: 'agentengine-managed-runtime' } : {}),
    ...(unsupported.length ? { unsupported } : {}),
  };
}

// The authoritative delete has already committed. An unavailable registry or
// a failed unmount must never turn it into a failed (and retried) delete.
export async function releaseAgentPresets(getAdmission, agentId, scope) {
  if (!agentId) return;
  try { await getAdmission?.()?.releaseAgent?.(agentId, scope); }
  catch { console.warn('[agentkit-studio] could not release all presets for a deleted Agent'); }
}

/**
 * Owns registration lifetimes for dynamically admitted Studio presets.
 * The registry remains the DSH source of truth; this class only caches
 * successful registrations so selecting the same revision is idempotent.
 */
export class DshPresetAdmission {
  /** @param {{getAgent: (id: string) => Promise<object>, getActiveModel?: () => Promise<object>, getModelSelection?: (agent: object) => Promise<object>, getToolContracts?: (agent: object) => Promise<object[]>, registry?: {register: Function}}} options */
  constructor({ getAgent, getActiveModel, getModelSelection, getToolContracts, getSkillDefinitions, getBasePlugins, registry, getSettings, assertHostCompatible, strictResources = false, reprobeDelaysMs, resolveHarnessWorkspace, requiresHarnessWorkspace = () => Boolean(resolveHarnessWorkspace), nativeEngineContract = NATIVE_DSH_TURN_CONTRACT } = {}) {
    if (nativeEngineContract !== undefined && nativeEngineContract !== NATIVE_DSH_TURN_CONTRACT) throw new TypeError('Unsupported Native Harness engine contract');
    this.nativeEngineContract = nativeEngineContract;
    this.resolveHarnessWorkspace = resolveHarnessWorkspace;
    this.requiresHarnessWorkspace = requiresHarnessWorkspace;
    this.assertHostCompatible = assertHostCompatible;
    // Strict deployments refuse to run a preset whose bound resources could not
    // be recovered; the default keeps the Agent conversational and only removes
    // the unavailable bindings, because one flaky MCP must not disable chat.
    this.strictResources = strictResources === true;
    this.reprobeDelaysMs = resourceReprobeDelays(reprobeDelaysMs);
    this.reprobeTimers = new Map();
    this.getAgent = getAgent;
    this.getActiveModel = getActiveModel;
    this.getModelSelection = getModelSelection;
    this.getToolContracts = getToolContracts;
    this.getSkillDefinitions = getSkillDefinitions;
    this.getBasePlugins = getBasePlugins;
    this.getSettings = getSettings;
    this.registry = registry;
    this.registrations = new Map();
    this.deletedRevisions = new Map();
    this.pending = new Map();
    this.disposed = false;
  }

  setRegistry(registry) {
    // A Host scope teardown runs dispose(), which latches this instance and
    // unregisters every preset from the old registry. When the scope is
    // re-created (live patch reload, plugin reactivation) the same admission
    // receives the fresh registry: the stale latch must reset or every later
    // ensure() would refuse to admit presets into the new registry. The
    // registration cache is already empty after dispose(), so no stale
    // unregister handle can leak into the new registry.
    this.registry = registry;
    if (registry) this.disposed = false;
  }

  nativeAgentId(presetId) {
    const entry = this.registrations.get(presetId);
    return entry?.local && entry.mode === 'dsh-native' ? entry.agentId : undefined;
  }

  // Pin the binding IDs at registration, but resolve settings and workspace
  // routes when opening a Session. Never re-admit the latest Agent revision.
  async modelChoices(presetId, cwd) {
    const entry = this.registrations.get(presetId);
    if (!entry) return [];
    const { local, runtime, models } = entry;
    if (!local) return models.map(model => ({ provider: CLOUD_PROVIDER, model }));
    if (runtime === 'native-engine') {
      const route = this.resolveHarnessWorkspace?.(cwd);
      if (!route && this.requiresHarnessWorkspace()) return [];
      if (route && (!route.acceptsModelProfiles || !models.length)) {
        const selection = route.modelSelection;
        return selection ? [{ provider: selection.provider, model: selection.model }] : [];
      }
    }
    if (runtime === 'ksxc') return models.map(model => ({ provider: 'ksxc', model }));
    const settings = await this.getActiveModel?.();
    return models.map(model => boundModel(model, settings, { childModels: entry.childModels })
      ?? (runtime === 'codex' ? { provider: CODEX_PROVIDER, model } : undefined)).filter(Boolean);
  }

  async releaseAgent(agentId, { local, revision }) {
    // A restored local draft advances beyond its last deleted revision. Late
    // catalog replies, resource probes and frozen builds still carry the old one.
    const key = local ? 'local:' + agentId : 'cloud:' + agentId;
    const through = local ? Math.max(Number(revision) || 1, this.deletedRevisions.get(key) || 0) : Infinity;
    this.deletedRevisions.set(key, through);
    const releases = [];
    for (const [id, entry] of this.registrations) {
      if (entry.agentId !== agentId || entry.local !== local || entry.revision > through) continue;
      this.clearResourceReprobe(id);
      releases.push(this.releaseRegistration(id, entry));
    }
    const results = await Promise.allSettled(releases);
    if (results.some(result => result.status === 'rejected')) {
      console.warn('[agentkit-studio] preset unmount failed after Agent deletion');
    }
  }

  async releaseRegistration(id, entry) {
    // Older clients allowed making a generated preset the new-session default.
    // Revert only that override, using the settings revision to preserve later edits.
    if (id === this.registry?.defaultId) {
      const settings = this.getSettings?.();
      const current = settings?.describe({ redactSecrets: true }).find(row => row.ns === 'agent-preset-registry');
      if (current?.value?.selectedDefault === id) {
        await settings.mutate(current.ns, [{ op: 'unset', path: ['selectedDefault'] }], current.revision);
      }
      if (id === this.registry?.defaultId) return;
    }
    if (this.registrations.get(id) !== entry) return;
    this.registrations.delete(id);
    await entry.unregister?.();
  }

  isDeleted({ local, agentId, revision }) {
    return revision <= (this.deletedRevisions.get((local ? 'local:' : 'cloud:') + agentId) || 0);
  }

  clearResourceReprobe(presetId) {
    const armed = this.reprobeTimers.get(presetId);
    if (!armed) return;
    clearTimeout(armed.timer);
    this.reprobeTimers.delete(presetId);
  }

  armResourceReprobe(agent, eligibility, buildId, attempt = 0) {
    const presetId = eligibility.presetId;
    // Strict mode owns a fail-closed contract: it never degrades, so it must
    // not gain a background retry path either. A disposed Host owns no timers.
    if (this.disposed || this.strictResources || attempt >= this.reprobeDelaysMs.length) return;
    const placeholder = this.registrations.get(presetId);
    if (!placeholder?.resourcesUnavailable) return;
    this.clearResourceReprobe(presetId);
    // The configured values are offsets from degradation, so the next timer is
    // only the gap between the previous and the current checkpoint.
    const delay = this.reprobeDelaysMs[attempt] - (this.reprobeDelaysMs[attempt - 1] ?? 0);
    const timer = setTimeout(() => {
      const armed = this.reprobeTimers.get(presetId);
      if (armed?.timer === timer) this.reprobeTimers.delete(presetId);
      void this.reprobeResources(agent, eligibility, buildId, placeholder, attempt);
    }, delay);
    // The Host process must be able to exit while a long 10-minute probe is
    // armed; dispose() is the explicit unmount boundary.
    timer.unref?.();
    this.reprobeTimers.set(presetId, { timer, attempt, placeholder });
  }

  async reprobeResources(agent, eligibility, buildId, placeholder, attempt) {
    const presetId = eligibility.presetId;
    if (this.disposed || this.strictResources || this.registrations.get(presetId) !== placeholder
      || !placeholder.resourcesUnavailable) return;
    const pending = this.pending.get(presetId);
    if (pending) {
      // An explicit admission is already rebuilding this preset. Let it finish
      // rather than racing two registry writes, then re-read the live entry.
      try { await pending; } catch { /* the explicit admission owns its error */ }
    }
    if (this.disposed || this.strictResources || this.registrations.get(presetId) !== placeholder
      || !placeholder.resourcesUnavailable) return;
    const registration = this.register(agent, eligibility, buildId, { allowUnavailableResources: false });
    this.pending.set(presetId, registration);
    try {
      await registration;
      console.info('[agentkit-studio] preset resource snapshot recovered:', presetId,
        `after ${attempt + 1} reprobe(s)`);
    } catch (error) {
      if (this.disposed || this.registrations.get(presetId) !== placeholder) return;
      console.warn('[agentkit-studio] preset resource snapshot reprobe failed:', presetId,
        `attempt ${attempt + 1}/${this.reprobeDelaysMs.length}`,
        String(error?.code || error?.message || 'RESOURCE_UNAVAILABLE'));
      this.armResourceReprobe(agent, eligibility, buildId, attempt + 1);
    } finally {
      if (this.pending.get(presetId) === registration) this.pending.delete(presetId);
    }
  }

  async ensure(agentId, {
    agent: suppliedAgent,
    allowUnavailableResources = false,
    // Restoring a persisted definition must never wait for an external model
    // catalog (81b1355a), so recovery leaves this false. Only a caller that
    // starts a runtime with degraded resources opts in, because that runtime
    // cannot start without its model route (RUNTIME_MODEL_UNAVAILABLE).
    requireModelSelection = false,
    cwd,
    requestedPresetId,
  } = {}) {
    this.assertHostCompatible?.();
    if (!this.registry || typeof this.registry.register !== 'function') {
      const error = new Error('DSH agent preset registry 不可用');
      error.code = 'DSH_PRESET_REGISTRY_UNAVAILABLE';
      throw error;
    }
    if (typeof this.getAgent !== 'function') {
      const error = new Error('AgentEngine Server 不可用');
      error.code = 'AGENTENGINE_SERVER_UNAVAILABLE';
      throw error;
    }
    const agent = suppliedAgent || await this.getAgent(String(agentId || '').trim());
    const activeModel = typeof this.getActiveModel === 'function' ? await this.getActiveModel() : undefined;
    // Persisted Sessions already own their model-selection projection. Restoring
    // a definition must not serialize the registry behind an external model
    // catalog or credential lookup. Explicit new-session admission still checks
    // the requested model, including when it reuses a restored definition.
    const eligibility = dshPresetEligibility(agent, { activeModel });
    if (!eligibility.ok) {
      const error = new Error(eligibility.message);
      error.code = eligibility.code;
      error.details = { agentId, ...(eligibility.unsupported ? { unsupported: eligibility.unsupported } : {}), ...(eligibility.runtime ? { runtime: eligibility.runtime } : {}) };
      throw error;
    }
    // Restored definitions still identify earlier transcripts. A new local
    // session, however, cannot execute with credentials owned by the cloud.
    if (eligibility.local && eligibility.runtime === 'ksxc' && ksxcUsesCloudAuth(agent.spec?.runtime?.authMode)
        && (!allowUnavailableResources || requireModelSelection)) {
      throw Object.assign(new Error('此 Agent 使用云端 KSXC 凭据，请部署后从云端实例对话。'), { code: 'KSXC_AUTH_DEPLOYMENT_REQUIRED' });
    }
    const buildId = agent.buildId || '';
    if (buildId) {
      if (!/^build_[0-9a-f]{20}$/.test(buildId) || agent.metadata?.local !== true) {
        throw Object.assign(new Error('只有本地 Agent Build 支持冻结版本会话'), { code: 'BUILD_RUNTIME_UNSUPPORTED' });
      }
      eligibility.buildId = buildId;
      eligibility.presetId = dshPresetId(eligibility.agentId, eligibility.revision, buildId);
      eligibility.mode = 'studio-bridge';
    }
    const native = eligibility.local && isNativeTurnRuntimeType(eligibility.runtime);
    if (native && eligibility.runtime === 'harness') selectedNativeBuildContract(agent, this.nativeEngineContract);
    const route = native ? this.resolveHarnessWorkspace?.(cwd) : undefined;
    if (native && this.requiresHarnessWorkspace() && !route && (!allowUnavailableResources || requireModelSelection)) {
      throw Object.assign(new Error('当前工作区没有绑定独立 Harness，请选择已配置的工作区。'), { code: 'NATIVE_ENGINE_WORKSPACE_UNAVAILABLE' });
    }
    if (native) {
      const servicePresetId = eligibility.presetId + HARNESS_SERVICE_PRESET_SUFFIX;
      // One preset owns the Agent definition. The committed Session directory owns routing.
      Object.assign(eligibility, { runtime: 'native-engine', presetId: requestedPresetId || servicePresetId,
        ...(route ? { workspaceRoot: route.workspaceRoot, serviceOwnedModel: true } : {}) });
      if (![servicePresetId, servicePresetId.slice(0, -HARNESS_SERVICE_PRESET_SUFFIX.length)].includes(eligibility.presetId))
        throw Object.assign(new Error('会话原有的 Agent 运行预设不可用'), { code: 'DSH_PRESET_ROUTE_UNAVAILABLE' });
    } else if (requestedPresetId && requestedPresetId !== eligibility.presetId) {
      throw Object.assign(new Error('会话原有的 Agent 运行预设不可用'), { code: 'DSH_PRESET_ROUTE_UNAVAILABLE' });
    }
    const modelSelection = requireModelSelection || !allowUnavailableResources
      ? route ? harnessModel(route, agent, activeModel) : await this.getModelSelection?.(agent)
      : undefined;
    const history = agent.source === 'studio-deployment' && agent.deployment?.state === 'DELETED'
      && requestedPresetId === eligibility.presetId && allowUnavailableResources && !requireModelSelection;
    const checkLive = () => {
      if (!history && this.isDeleted(eligibility))
        throw Object.assign(new Error('智能体已删除，无法再使用该预设'), { code: 'DSH_PRESET_ROUTE_UNAVAILABLE' });
    };
    checkLive();
    if (this.disposed) throw Object.assign(new Error('Agent preset admission is disposed'), { code: 'DSH_PRESET_REGISTRY_UNAVAILABLE' });
    const previous = this.registrations.get(eligibility.presetId);
    if (previous && (!previous.resourcesUnavailable || allowUnavailableResources)) return { ...eligibility, ...(modelSelection ? { modelSelection } : {}), reused: true };
    const pending = this.pending.get(eligibility.presetId);
    if (pending) {
      await pending;
      checkLive();
      if (!allowUnavailableResources && this.registrations.get(eligibility.presetId)?.resourcesUnavailable) return this.ensure(agentId, { agent, cwd, requestedPresetId });
      return { ...eligibility, ...(modelSelection ? { modelSelection } : {}), reused: true };
    }
    const registration = this.register(agent, eligibility, buildId, { allowUnavailableResources, history });
    this.pending.set(eligibility.presetId, registration);
    try {
      await registration;
      checkLive();
      return { ...eligibility, ...(modelSelection ? { modelSelection } : {}), reused: false };
    } finally { this.pending.delete(eligibility.presetId); }
  }

  async register(agent, eligibility, buildId, { allowUnavailableResources = false, history = false } = {}) {
    const resourceAgent = eligibility.runtime === 'native-engine' && eligibility.local
      ? { ...agent, spec: { ...agent.spec, runtime: { ...agent.spec?.runtime, type: eligibility.runtime },
        bindings: harnessServiceHostBindings(agent.spec?.bindings) } } : agent;
    // Only Team-owned local presets need an inline record. Ordinary Agent
    // sessions still resolve their stored revision through AgentStore.
    const teamRole = eligibility.local && agent.metadata?.teamRole && /^team-role-[a-f0-9]{24}$/.test(eligibility.agentId);
    const instructions = String(agent?.spec?.instructions?.system || agent?.spec?.description || '').trim();
    const task = String(agent?.spec?.instructions?.task || '').trim();
    const prefix = [instructions, task ? `当前任务约束：${task}` : ''].filter(Boolean).join('\n\n');
    const basePlugins = eligibility.local && this.getBasePlugins ? await this.getBasePlugins(agent) : [];
    // A Studio-owned Web binding replaces the standard preset's Web plugin;
    // duplicate names in the same scope fail admission. An DSH-native or Codex
    // preset without that binding retains its existing DSH Web environment.
    const ownsWeb = eligibility.local && (eligibility.runtime === 'native-engine'
      || toolBindingRefs(resourceAgent).some(name => ['web_fetch', 'web_search'].includes(name)));
    const plugins = normalizePersonaRows(basePlugins.filter(row => !ownsWeb || row.name !== '@deepseek-ai/dsh-tool-web'));
    let resourcesUnavailable = false;
    const unavailableResources = [];
    if (prefix) {
      const persona = plugins.find(row => row.name === '@deepseek-ai/dsh-persona');
      const row = {
      id: 'persona',
      name: '@deepseek-ai/dsh-persona',
      // Agent selection is independent from DSH's optional filesystem
      // workspace. The Studio runtime owns bound MCP/Skill/knowledge
      // resources, so inheriting the host's runtime context would silently
      // attach the current workspace and make a blank Agent session appear
      // workspace-bound in the native conversation UI.
      config: { ...persona?.config, prefix, includeRuntimeContext: false },
      };
      if (persona) Object.assign(persona, row);
      else plugins.push(row);
    }
    if (eligibility.mode === 'studio-bridge') {
      // Cloud tools/resources are executed by the frozen runtime;
      // asking the local DSH registry to materialize them would incorrectly
      // turn a valid cloud Agent into a local binding failure.
      const recoverResources = async (load, kind) => {
        try { return await load(); }
        catch (error) {
          // A packaged Electron build can expose an inline Skill whose
          // manifest lives inside app.asar. Older builds (and stale profile
          // snapshots) may still hand the source a virtual/missing directory;
          // that is an optional Skill-source failure, not a reason to reject
          // the whole Session. Keep other resource failures fail-closed unless
          // the caller explicitly requested recovery mode.
          const code = String(error?.code || '');
          const skillSourceFailure = error?.name === 'SkillSourceError' || code.startsWith('skill_source_');
          if (!allowUnavailableResources && !(kind === 'skill' && skillSourceFailure)) throw error;
          resourcesUnavailable = true;
          const details = error && typeof error.details === 'object' && error.details ? error.details : {};
          const id = String(details.resourceId || details.id || '').trim();
          const entry = { kind, code: String(error?.code || 'RESOURCE_UNAVAILABLE'),
            message: String(error?.message || '').slice(0, 240), ...(id ? { id } : {}) };
          unavailableResources.push(entry);
          console.warn('[agentkit-studio] preset resource snapshot unavailable during recovery:', eligibility.presetId,
            entry.code, entry.id ? `(${kind}:${entry.id})` : `(${kind})`, this.strictResources ? '| strict' : '| degraded',
            entry.message || '');
          return [];
        }
      };
      const toolContracts = eligibility.local && typeof this.getToolContracts === 'function'
        ? await recoverResources(() => this.getToolContracts(resourceAgent), 'tool')
        : [];
      // Catalog resource IDs can differ from their formal builtin names.
      if (toolContracts.some(tool => tool.executor === 'builtin' && tool.enabled !== false
        && ['web_fetch', 'web_search'].includes(tool.name))) {
        for (let index = plugins.length - 1; index >= 0; index--)
          if (plugins[index].name === '@deepseek-ai/dsh-tool-web') plugins.splice(index, 1);
      }
      const skillDefinitions = eligibility.local && typeof this.getSkillDefinitions === 'function'
        ? await recoverResources(() => this.getSkillDefinitions(resourceAgent), 'skill')
        : [];
      const mcpBindings = Array.isArray(resourceAgent?.spec?.bindings?.mcpServers)
        ? resourceAgent.spec.bindings.mcpServers
        : [];
      if (eligibility.local && eligibility.runtime === 'dsh-native' && mcpBindings.length) {
        const byResource = new Map();
        for (const contract of toolContracts) {
          if (contract?.executor !== 'mcp' || contract.enabled === false) continue;
          const rid = String(contract.mcpResourceId || contract.resourceId || '').trim();
          if (!rid) continue;
          if (!byResource.has(rid)) byResource.set(rid, []);
          const toolName = String(contract.name || '').trim();
          if (toolName) byResource.get(rid).push(toolName);
        }
        const summaryLines = mcpBindings.map(binding => {
          const rid = String(typeof binding === 'string' ? binding : binding?.resourceId || binding?.id || '').trim();
          if (!rid) return '';
          const authLabel = typeof binding === 'object' && binding?.authMode === 'oauth' ? 'OAuth' : 'API Key';
          const label = typeof binding === 'object'
            ? String(binding?.description || binding?.name || rid).trim()
            : rid;
          const display = label && label !== rid ? `${label} (${rid})` : rid;
          const names = byResource.get(rid) || [];
          const toolsText = names.length ? `tools: ${names.join(', ')}` : 'no tools exposed';
          return `- ${display} [${authLabel}]: ${toolsText}`;
        }).filter(Boolean);
        if (summaryLines.length) {
          const mcpNotice = [
            `Bound MCP servers (${summaryLines.length} total):`,
            ...summaryLines,
            'All tools listed above belong to their respective MCP servers (API Key MCP tools are exposed directly as top-level tools with a [MCP: ...] tag; OAuth MCP servers are exposed via mcp_<id> proxy tools).',
          ].join('\n');
          const persona = plugins.find(row => row.name === '@deepseek-ai/dsh-persona' || row.id === 'persona');
          if (persona) persona.config = { ...persona.config, prefix: [persona.config?.prefix, mcpNotice].filter(Boolean).join('\n\n') };
          else plugins.push({ id: 'persona', name: '@deepseek-ai/dsh-persona', config: { prefix: mcpNotice, includeRuntimeContext: false } });
        }
      }
      if (unavailableResources.length) {
        // The unavailable bindings are absent from the tool set; without this
        // note the model still believes it can call them and hallucinates.
        const describe = item => `- ${item.kind === 'tool' ? 'MCP / Tool' : item.kind === 'skill' ? 'Skill' : '资源'}${item.id ? ` ${item.id}` : ''}（${item.code}）`;
        const notice = ['以下绑定资源当前不可用，请勿声称已调用或已读取它们：', ...unavailableResources.map(describe)].join('\n');
        const persona = plugins.find(row => row.id === 'persona');
        if (persona) persona.config = { ...persona.config, prefix: [persona.config?.prefix, notice].filter(Boolean).join('\n\n') };
        else plugins.push({ id: 'persona', name: '@deepseek-ai/dsh-persona', config: { prefix: notice, includeRuntimeContext: false } });
      }
      if (skillDefinitions.length) {
        const shell = process.platform === 'win32' ? '@deepseek-ai/dsh-tool-pwsh' : '@deepseek-ai/dsh-tool-bash';
        if (!plugins.some(row => row.name === '@deepseek-ai/dsh-tool-skill')) plugins.push({ id: 'bound-skill-loader', name: '@deepseek-ai/dsh-tool-skill' });
        if (!plugins.some(row => row.name === shell)) plugins.push({ id: 'bound-skill-shell', name: shell });
      }
      plugins.push({
        id: 'studio-runtime',
        name: '@kingsoftcloud/agentkit-studio/dsh-runtime-plugin',
        config: {
          agentId: eligibility.agentId,
          ...(teamRole ? {
            runtimeRecord: {
              metadata: structuredClone(agent.metadata),
              spec: structuredClone(agent.spec || {}),
            },
          } : {}),
          runtime: eligibility.runtime,
          ...(eligibility.runtime === 'native-engine' ? { scopedPresetId: eligibility.presetId,
            ...(teamRole ? { teamRole: true } : {}) } : {}),
          local: eligibility.local,
          ...(agent.source ? { source: agent.source } : {}),
          ...(eligibility.local ? { componentBindings: dshComponentBindings(agent.spec), knowledgeBindings: knowledgeBindings(agent.spec),
            legacyMemoryBindings: legacyMemoryBindings(agent.spec) } : {}),
          ...(resourcesUnavailable ? { resourcesUnavailable: true } : {}),
          ...(unavailableResources.length ? { unavailableResources: unavailableResources.map(item => ({ ...item })) } : {}),
          ...(this.strictResources ? { strictResources: true } : {}),
          ...(eligibility.local ? {agentRevision:eligibility.revision} : {}),
          ...(!eligibility.local ? { cloudVersionId: agent.deployment?.versionId || 'initial' } : {}),
          ...(buildId ? { buildId } : {}),
          ...(toolBindingRefs(resourceAgent).length ? { toolBindings: toolBindingRefs(resourceAgent) } : {}),
          ...(toolContracts.length ? { toolContracts } : {}),
          ...(skillDefinitions.length ? { skillDefinitions } : {}),
          ...(eligibility.local && agent.spec.bindings?.a2a?.length
            ? { a2aBindings: structuredClone(agent.spec.bindings.a2a) } : {}),
        },
      });
    }
    // Revalidate a recovered placeholder before explicit admission; only retire
    // it after all resource probes succeed, so a failed retry preserves history.
    const previous = this.registrations.get(eligibility.presetId);
    if (previous?.resourcesUnavailable && !resourcesUnavailable) {
      await previous.unregister?.();
      this.registrations.delete(eligibility.presetId);
    }
    if (!history && this.isDeleted(eligibility)) return;
    const unregister = await this.registry.register({
      id: eligibility.presetId,
      name: `${String(agent?.metadata?.name || agent?.name || eligibility.agentId)}${buildId ? ` · Revision ${eligibility.revision} · ${buildId.slice(-8)}` : ''}`,
      description: buildId ? `AgentKit Studio 冻结版本 ${buildId}` : 'AgentKit Studio Agent',
      // The persona row is optional. Runtime listeners own their selected
      // contract; local Harness replaces the turn, while DSH-native and Codex
      // change only the provider route. DSH retains Session and rendering.
      plugins,
    });
    // A delete can land while DSH is mounting. Retire only this registration,
    // never another Agent with a similar name or a later restored revision.
    if (!history && this.isDeleted(eligibility)) {
      await unregister?.();
      return;
    }
    const { presetId, agentId, revision, local } = eligibility;
    this.registrations.set(presetId, { presetId, agentId, revision, local, mode: eligibility.mode, unregister, resourcesUnavailable,
      runtime: eligibility.runtime, models: local ? modelProfileIds(agent) : cloudAgentModels(agent),
      ...(eligibility.runtime === 'native-engine' ? { childModels: childModelIds(agent) } : {}) });
    if (resourcesUnavailable) this.armResourceReprobe(agent, eligibility, buildId);
    else this.clearResourceReprobe(eligibility.presetId);
  }

  async dispose() {
    this.disposed = true;
    for (const armed of this.reprobeTimers.values()) clearTimeout(armed.timer);
    this.reprobeTimers.clear();
    await Promise.allSettled(this.pending.values());
    const entries = [...this.registrations.values()];
    this.registrations.clear();
    for (const entry of entries) {
      if (typeof entry.unregister === 'function') await entry.unregister();
    }
  }
}
