import { hostFetch } from '../http-fetch.mjs';
/** Trusted Host startup and scoped dependency composition. Domain services
 * own their stores; route modules own RPC and HTTP transport adapters.
 */
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { realpathSync } from 'node:fs';
import { AGENTKIT_STUDIO_BRAND } from '../brand.js';
import { nativeHarnessHostContract } from '../build-engine.mjs';
import { loadConfiguredNativeSkills } from '../providers/native-skill-source.mjs';
import { nativeLocalToolContract } from '../native-tool-catalog.mjs';
import { registerAuthoringTools } from '../authoring-tools.mjs';
import { DshPresetAdmission, dshModelRoute, dshModelSelection } from '../agent-preset-admission.mjs';
import { createStartupReconciler, restoreCloudSessionPreset } from '../preset-recovery.mjs';
import { bindPresetRegistry } from '../preset-registry-binding.mjs';
import { mountRuntimeBridge, ownAsyncResource } from './runtime-bridge.mjs';
import { createStudioServices } from './services/index.mjs';
import { alignProfileProductPlugin } from './profile-plugin-alignment.mjs';
import { applyDefaultBundles, DSH_DEFAULT_MODEL_NAMESPACE, hasSynchronizedDefaultModel } from './default-bundles.mjs';
import { createPluginMarketIndexSource } from '../plugin-market.mjs';
import { isRouteMindPluginActive } from './services/routemind-activation.mjs';
import dshPin from '../../dsh-pin.json' with { type: 'json' };
import { createStudioRoutes } from './routes/index.mjs';
import { createControlPlaneDispatcher } from './routes/dispatcher.mjs';
import { registerControlPlaneRoutes } from './routes/http.mjs';
import { registerPluginMarketIndexRoute } from './routes/plugin-market-index.mjs';
import { registerBuildDownload } from './routes/download.mjs';
import { createAgentModelSelection } from './services/model-selection.mjs';
import { createCloudExecutionModes } from '../cloud-execution-modes.mjs';
import { hostModuleAnchor, importHostModule, loadHostCompatibility } from './compatibility.mjs';
import { bindFrozenRuntime, FROZEN_RUNTIME_READY } from './frozen-runtime-lifecycle.mjs';
import { createStudioA2aSessionSink } from './services/a2a-session-events.mjs';
import { boundSkillResources, loadBoundSkillDefinitions } from '../skill-bindings.mjs';
import { createPromptPredictionHost } from '../prompt-prediction/host.mjs';
import { isProcessRuntimeType } from '../runtime-types.mjs';
import { createWorkspaceRoutedBuiltins } from '../providers/workspace-routed-builtins.mjs';
import { requestNativeHostApproval } from '../providers/native-host-approval.mjs';
import { mountDshStreamLoopGuard } from '../providers/dsh-stream-loop-guard.mjs';
import { nativeCommandBackend } from '../providers/native-command-backend.mjs';
import { sandboxRegistryName } from '../providers/sandbox-code-name.mjs';
import { DSH_NODE_A2A_NAMES } from '../providers/dsh-node-builtin-catalog.mjs';

/**
 * Report the composed Agent preset once the registry resolves it.
 *
 * Bash background execution is a *composition* property, not a configuration
 * one: `@deepseek-ai/dsh-tool-bash` exposes `run_in_background` and promotes a
 * foreground command that reaches its deadline into a background job, while the
 * PTY `@deepseek-ai/dsh-terminal-bash` only settles a hard `timeout` and kills
 * the command. The managed runtime therefore cannot tell from its own settings
 * which of the two it runs with, and a 300s command failure is indistinguishable
 * from a model or transport timeout. Log the resolved composition so a red run
 * names the bash tool, the job service, and whether promotion is reachable.
 * @param ctx - the Host context resolving the composed services.
 * @param plugins - the plugin list the preset registry returned.
 */
export function logPresetComposition(ctx, plugins) {
  try {
    const names = (Array.isArray(plugins) ? plugins : [])
      .map(entry => String(entry?.name || entry?.id || '')).filter(Boolean);
    let jobs;
    try { jobs = ctx.get('jobs'); } catch { jobs = undefined; }
    console.info('[agentkit-studio] preset composition', JSON.stringify({
      requested: 'standard',
      pluginCount: names.length,
      bashTools: names.filter(name => /(?:tool-bash|terminal-bash|bash-persistent)$/.test(name)),
      jobsService: jobs !== undefined && jobs !== null,
      backgroundPromotion: names.includes('@deepseek-ai/dsh-tool-bash'),
    }));
  } catch (error) {
    // A diagnostic must never turn a working preset into a failed turn.
    console.warn('[agentkit-studio] preset composition probe failed:', error?.message || error);
  }
}

/**
 * Name the archive path that cancels a running turn.
 *
 * DSH publishes `workspace/session-stop` while archiving a Session, and its
 * archive admission answers by cancelling the live Agent with
 * `{kind: 'user'}` — indistinguishable in `turn/end` from the user's own stop
 * button. Record the session so a cancelled turn names the archiving path
 * instead of leaving only the cancellation cause.
 * @param ctx - the Host context carrying the workspace service.
 */
function observeSessionStop(ctx) {
  try {
    ctx.on('workspace/session-stop', request => {
      try {
        console.info('[agentkit-studio] session stop', JSON.stringify({
          source: 'workspace/session-stop',
          sessionId: String(request?.sessionId || ''),
        }));
      } catch { /* diagnostics never fail a stop */ }
    });
  } catch (error) {
    // An older DSH without the workspace registry keeps every other path working.
    console.warn('[agentkit-studio] session stop probe unavailable:', error?.message || error);
  }
}

/**
 * Name the caller of a long `AbortSignal.timeout` deadline.
 *
 * A deadline that fires inside `build-runtime-http.mjs` surfaces as a
 * `DOMException` `TimeoutError` whose stack is only the timer callback, so the
 * duration is the sole clue and every layer looks equally guilty. Trace the
 * creation site of long deadlines once per process: the run boundary records the
 * failure, this records who armed it.
 * @param thresholdMs - deadlines at or above this value are traced.
 */
function traceLongAbortDeadlines(thresholdMs = 100_000) {
  const original = AbortSignal.timeout;
  if (typeof original !== 'function' || original.traced) return;
  const traced = function timeout(ms) {
    try {
      if (Number(ms) >= thresholdMs) {
        console.info('[agentkit-studio] abort deadline', JSON.stringify({
          ms: Number(ms),
          stack: String(new Error().stack || '').split('\n').slice(1, 8)
            .map(line => line.trim().replace(/^at /, '')).join(' <- '),
        }));
      }
    } catch { /* diagnostics never arm a deadline */ }
    return original.call(AbortSignal, ms);
  };
  traced.traced = true;
  AbortSignal.timeout = traced;
}

// A preset can replace the deployment persona, including its {{model}} template.
// Only brand the identity that DSH actually supplied for this turn.
export function applyStudioIdentity({ sections }, _context, next) {
  const identity = sections.find(section => section.name === 'harness:identity');
  if (identity?.text === 'You are an AI agent powered by DeepSeek Harness.') {
    identity.text = `You are an AI agent powered by ${AGENTKIT_STUDIO_BRAND.name}.`;
  }
  return next();
}

export async function mountStudioHost(ctx, { env: runtimeEnv = process.env, configurationHome, resourceAdapterFactory,
  githubSkillSourceFetch = hostFetch,
  nativeA2aInbound, nativeManagedKernel } = {}) {
  traceLongAbortDeadlines();
  // The Desktop shell resolves this plugin through the profile, so an upgraded
  // application can still load an older profile copy. Align it before any Studio
  // surface loads; module resolution already happened, so it applies NEXT launch.
  try { alignProfileProductPlugin({ env: runtimeEnv }); }
  catch (error) {
    console.warn('[studio] profile alignment skipped', { message: error instanceof Error ? error.message : String(error) });
  }
  const nativeEngineContract = nativeHarnessHostContract(runtimeEnv);
  // Partial resource loss is the default: one unreachable MCP or skill must not
  // disable the whole Agent. Operators who need the old fail-closed contract set
  // AGENTKIT_STRICT_RESOURCES=1 (Agent Advanced env or the runtime image).
  const strictResources = /^(?:1|true|yes|on)$/i.test(String(runtimeEnv.AGENTKIT_STRICT_RESOURCES || '').trim());
  const configuredLocalSkillDirectory = runtimeEnv.KSADK_LOCAL_SKILLS_DIR?.trim();
  const localSkillDirectory = configuredLocalSkillDirectory ? resolve(configuredLocalSkillDirectory) : undefined;
  // Resolve every public Host module from the entry that is actually running.
  // A source checkout has no `@deepseek-ai/dsh-app-boot` and hoists a second
  // `@deepseek-ai/dsh-llm`, so Studio's own resolution would report the Host as
  // an unknown baseline and hand back a different `LlmAdapter` base class.
  const hostAnchor = hostModuleAnchor();
  const hostCompatibility = await loadHostCompatibility(ctx, { anchor: hostAnchor });
  ctx.provide('studioHostCompatibility', hostCompatibility);
  const cloudEndpointOptions = {
    innerKopUrl: runtimeEnv.AGENTENGINE_INNER_KOP_URL || '',
    innerIamUrl: runtimeEnv.AGENTENGINE_INNER_IAM_URL || '',
    innerMilvusUrl: runtimeEnv.AGENTENGINE_INNER_MILVUS_URL || '',
  };
  const bridge = mountRuntimeBridge(ctx);
  const a2aSessionSink = createStudioA2aSessionSink({ ctx });
  ctx.effect(() => () => a2aSessionSink.close(), 'agentkit-studio: A2A observation delivery');
  // Defer optional portable-bundle dependencies until Host activation.
  // The browser uses the separately declared ./client bundle; it must never
  // load this Host bootstrap or its Node-only configuration dependencies.
  const { loadPortableRuntime, loadPortableRuntimeDirectory, createPortableBundles } = await import('../portable-bundle.mjs');
  const portableRuntime = await loadPortableRuntime(runtimeEnv.AGENTKIT_HOME, runtimeEnv);
  const managedBundleRuntime = runtimeEnv.AGENTENGINE_MANIFEST_PATH && runtimeEnv.AGENTKIT_STUDIO_BUNDLE_DIR
    ? await loadPortableRuntimeDirectory(runtimeEnv.AGENTKIT_STUDIO_BUNDLE_DIR, runtimeEnv) : null;
  const managedRuntime = runtimeEnv.AGENTENGINE_MANIFEST_PATH
    ? await import('../managed-runtime-definition.mjs').then(({ loadManagedRuntimeDefinition }) => loadManagedRuntimeDefinition({
      manifest: runtimeEnv.AGENTENGINE_MANIFEST_PATH, env: runtimeEnv, localSkillIds: managedBundleRuntime?.localSkillIds,
    })) : null;
  if (portableRuntime && managedRuntime) throw Object.assign(new Error('运行输入不能同时包含声明和 portable bundle'), { code: 'MANAGED_HOST_INPUT_CONFLICT' });
  const resourceBundleRuntime = portableRuntime || managedBundleRuntime;
  const managedResourceContext = managedRuntime
    ? await import('../managed-resource-context.mjs').then(({ createManagedResourceContext }) => createManagedResourceContext(managedRuntime)) : undefined;
  const resolveResourceUser = managedRuntime
    ? await import('../managed-resource-identity.mjs').then(({ createManagedResourceIdentityResolver }) => createManagedResourceIdentityResolver({
      runtime: managedRuntime,
      // Session ownership is Agent state, not deployment-version state. AGENTKIT_HOME
      // is version-scoped (versions/<sha256(VersionId)>/agentkit), so reading the
      // registry from it opened a fresh, empty directory after every accepted
      // UpdateAgent: the Hosted UI found the Session, but resource identity
      // resolution answered MANAGED_RESOURCE_IDENTITY_UNAVAILABLE and the turn
      // failed with 托管资源缺少可核对的会话归属. Consume the same Agent-scoped
      // registry the Session actions write, keeping the version directory only as
      // the fallback for a Host launched without the explicit path.
      directory: runtimeEnv.AGENTKIT_MANAGED_SESSIONS || join(runtimeEnv.AGENTKIT_HOME, 'managed-sessions'),
    })) : undefined;
  const studioStoreDir = join(runtimeEnv.AGENTKIT_HOME || join(homedir(), '.agentkit'), 'studio');
  const ksxcAuthDrafts = new Map();
  const { createKsxcHost, KSXC_DESKTOP_USER, validateDesktopKsxcAgent } = await import('./services/ksxc.mjs');
  const ksxc = await createKsxcHost({ storeDir: studioStoreDir,
    // Managed Hosts use the Agent-scoped store for their isolated runtime homes.
    ksxcStoreDir: managedRuntime ? join(runtimeEnv.AGENTKIT_USER_HOME || runtimeEnv.AGENTKIT_HOME || homedir(), '.agentkit', 'studio') : studioStoreDir,
    env: runtimeEnv,
    credentials: ctx.get('credentials'), managedRuntime, managedResourceContext, portableRuntime,
    authModeForAgent: async agentId => (await (await agentStorePromise).get(agentId))?.spec?.runtime?.authMode });
  if (ksxc?.accounts) ctx.effect(() => async () => {
    ksxc.accounts.close();
    await ksxc.modelAccess.close();
  }, 'agentkit-studio: KSXC account authorization');
  const cloudExecutionModes = createCloudExecutionModes({ directory: studioStoreDir });
  let templateServices, teamTemplates;
  const services = createStudioServices(ctx, {
    env: runtimeEnv, storeDir: studioStoreDir, portableRuntime: resourceBundleRuntime, managedRuntime, managedResourceContext, cloudEndpointOptions, configurationHome, resourceAdapterFactory, hostCompatibility,
    validateAgent: (record, options) => validateDesktopKsxcAgent(ksxc, record, options), ksxcAuthDrafts,
    getTemplateAuthoring: () => templateServices?.templateAuthoring, getAdmission: () => presetAdmission, getModels: () => models, getPortableBundles: () => portableBundles,
  });
  const {
    studioBuildPromise, agentStorePromise, agentCatalogPromise, listLocalBuildTargets,
    skillDiscoveryPromise, localMcpStorePromise, mcpProbePromise, resourceAdaptersPromise,
    configurationPromise, credentialsService, serverClientPromise, deploymentClientPromise,
    studioSchedulerPromise, studioObservabilityPromise, studioEvaluationPromise,
    cloudSchedulesPromise, authoringRemoteFactory, deployments,
  } = services;

  const storedModelConfiguration = await configurationPromise;
  const frozenRuntime = runtimeEnv.AGENTKIT_RUNTIME_AGENT_ID || runtimeEnv.AGENTKIT_RUNTIME_BUILD_ID;
  if (!managedRuntime && !portableRuntime && !frozenRuntime) {
    ctx.on('system-prompt/assemble', applyStudioIdentity);
  }
  const modelConfiguration = managedRuntime || portableRuntime || frozenRuntime ? storedModelConfiguration
    : (await import('./services/native-model-settings.mjs')).useNativeModelConfiguration(storedModelConfiguration, {
      settings: () => ctx.get('settings'), credentials: credentialsService, llm: () => ctx.get('llm'), env: runtimeEnv,
    });

  // Desktop records product defaults during profile creation. Reapplying
  // them here would undo a manual deactivation after a runtime upgrade.
  const desktopProfile = ctx.get('profileContext')?.startedBundles?.includes('@deepseek-ai/dsh-desktop-host');
  if (!desktopProfile && !managedRuntime && !portableRuntime) {
    const indexSource = createPluginMarketIndexSource({ getService: name => ctx.get(name) });
    ctx.inject(['pluginManager', 'settings'], pluginCtx => {
      // Model settings and bundle installation share the profile writer lock.
      // Give the first model sync the lock before any background npm install.
      let disposed = false;
      let timer, started = false;
      const schedule = () => {
        if (disposed || started || timer) return;
        timer = setTimeout(async () => {
          try {
            const result = await applyDefaultBundles({
              manager: pluginCtx.get('pluginManager'), storeDir: studioStoreDir, version: dshPin.version,
              env: runtimeEnv, log: message => console.log(message),
              profileConfigured: async () => {
                const configuration = await modelConfiguration.describe();
                return !disposed && hasSynchronizedDefaultModel(configuration, pluginCtx.settings.describe({ redactSecrets: true }));
              },
            });
            started = result.reason !== 'profile-not-configured';
            if (disposed || !result.applied) return;
            const seeded = await indexSource.ensureIndexSource();
            if (seeded.seeded) console.log(`[studio] added bundled plugin index source ${seeded.url}`);
            else if (seeded.reason !== 'already-configured') console.log(`[studio] plugin index source not seeded: ${seeded.reason}`);
          } catch (error) {
            console.warn('[studio] default bundle alignment skipped', { message: error instanceof Error ? error.message : String(error) });
          } finally {
            timer = undefined;
          }
        }, 3000);
        timer.unref?.();
      };
      pluginCtx.on('settings/document-updated', namespace => {
        if ([DSH_DEFAULT_MODEL_NAMESPACE, 'llm-pi-ai', 'llm-deepseek', 'llm-deepseek-api-key'].includes(namespace)) schedule();
      });
      schedule();
      pluginCtx.effect(() => () => {
        disposed = true;
        clearTimeout(timer);
      }, 'agentkit-studio: default bundle alignment');
    });
  }

  // Generic cloud-control capability for independent DSH plugins. The Host
  // owns configuration, credentials, and AgentEngine clients; consumers only
  // receive this narrow provider and do not become Studio product modules.
  ctx.provide('agentkitHostCloud', Object.freeze({
    storeDir: studioStoreDir,
    env: runtimeEnv,
    fetchImpl: services.runtimeFetch,
    configuration: configurationPromise,
    getClient: async () => serverClientPromise,
    getDeploymentClient: async () => deploymentClientPromise,
  }));

  // Studio-owned revisions still enter through DSH's native Session/Loop.
  // The provider is selected by the preset-scoped listener and delegates the
  // assembled turn to the local Harness or AgentEngine cloud stream.
  const { createDshRuntimeAdapter, routeDshRuntime: routeRuntime } = await import('../providers/dsh-runtime.mjs');
  const { LlmAdapter, resolveImageAttachmentAccess } = await importHostModule('@deepseek-ai/dsh-llm', hostAnchor);
  // Codex is a native App Server runtime, not another gateway model. Keep its
  // optional child-process boundary lazy so Studio can still load on hosts
  // without a Codex binary and report CODEX_PROVIDER_UNAVAILABLE only when a
  // Codex Agent is selected.
  const { createKsxcDesktopModelAdapter } = await import('./services/ksxc-dsh-adapter.mjs');
  const { createKsxcModelAdapter } = await import('../providers/ksxc-runtime.mjs');
  const { createCodexRuntime } = await import('../providers/codex-runtime.mjs');
  const { createCodexModelCatalog, createCodexModelAdapter, CODEX_PROVIDER } = await import('../providers/codex-models.mjs');
  const { resolveConfiguredCodexModel, selectCodexAgentModel, listCodexAgentModels } = await import('../providers/codex-configured-models.mjs');
  const codexOptions = portableRuntime
    ? await import('../portable-codex.mjs').then(({ portableCodexOptions }) => portableCodexOptions({ home: runtimeEnv.AGENTKIT_HOME, manifest: portableRuntime.manifest, env: runtimeEnv }))
    : managedRuntime ? await import('../portable-codex.mjs').then(({ isolatedRuntimeCodexOptions }) => isolatedRuntimeCodexOptions({ home: runtimeEnv.AGENTKIT_HOME, scopeId: `manifest_${managedRuntime.sha256}`, env: runtimeEnv })) : {};
  const codexModels = createCodexModelCatalog(codexOptions);
  const codexRuntime = createCodexRuntime(codexOptions);
  // The Native engine as its own process. Lazy like Codex: hosts without an
  // engine executable still load and report NATIVE_ENGINE_UNAVAILABLE on use.
  const { createNativeEngineRuntime, createHarnessServiceModelAdapter, routeHarnessCompaction, HARNESS_SERVICE_MODEL_PROVIDER } = await import('../providers/native-engine-runtime.mjs');
  const { createStudioPublicFetch, createStudioPublicSearch } = await import('../providers/studio-public-web.mjs');
  const { engineServiceWorkspaces, canonicalEngineWorkspace } = await import('../providers/engine-service-workspaces.mjs');
  const externalRoutes = engineServiceWorkspaces(runtimeEnv);
  const credentials = credentialsService;
  const routeMindActive = () => isRouteMindPluginActive(ctx.get('pluginInventory'));
  const { mountRouteMindModels, isRouteMindModel, ROUTEMIND_PROVIDER, routeMindGateway } = await import('./services/routemind-models.mjs');
  const routeMindConfig = async () => {
    if (!runtimeEnv.ROUTEMIND_GATEWAY_URL) {
      const settings = await models.settings();
      const saved = settings.modelProfiles?.find(profile => profile.enabled !== false
        && /routemind/i.test(profile.connectionName || profile.provider)
        && isRouteMindModel(profile.modelName));
      if (saved) {
        const profile = await models.profile(saved.id).catch(() => null);
        if (profile) return routeMindGateway({ ROUTEMIND_GATEWAY_URL: profile.baseUrl, ROUTEMIND_TOKEN: profile.apiKey });
      }
    }
    return routeMindGateway(runtimeEnv);
  };
  const models = await import('../model-service.mjs').then(({ createModelService }) => createModelService({
    configuration: modelConfiguration, storedConfiguration: storedModelConfiguration, credentials, routeMindActive,
    routeMindGateway: routeMindConfig,
  }));
  let routeMindProxy;
  if (!managedRuntime && !portableRuntime) {
    const { mountDshModelRoutes } = await import('./services/dsh-responses-proxy.mjs');
    await mountDshModelRoutes(ctx, { includePreset: !frozenRuntime });
    const { createAuthenticatedModelProxy } = await import('../providers/codex-model-proxy.mjs');
    routeMindProxy = await createAuthenticatedModelProxy({
      profileFor: async () => ({}),
      selectProfile: models.selectRouteMindProfile,
    });
    ctx.effect(() => routeMindProxy.close, 'agentkit-studio: RouteMind inference transport');
    const syncRouteMind = mountRouteMindModels(ctx, { active: routeMindActive,
      gateway: async () => ({ ...routeMindProxy, local: true }), credentials });
    const configuration = await configurationPromise;
    ctx.effect(() => configuration.onChange(syncRouteMind), 'agentkit-studio: RouteMind gateway settings');
  }
  const routeMindProfile = (provider, modelName) => routeMindProxy && provider === ROUTEMIND_PROVIDER && isRouteMindModel(modelName)
    ? { id: provider + ':' + modelName, provider, modelName, baseUrl: routeMindProxy.baseUrl,
        apiKey: routeMindProxy.apiKey, protocol: 'openai-completions' }
    : null;
  const starHarness = !managedRuntime && !portableRuntime
    ? await import('./services/star-harness.mjs').then(async ({ createStarHarnessManager }) => createStarHarnessManager({
      root: join(studioStoreDir, 'star-harness'), env: runtimeEnv, externalRoutes,
      packageManager: ctx.get('profileContext')?.packageManager,
      profile: id => models.profile(id), settings: () => models.settings(),
      modelProfiles: (await models.settings()).modelProfiles,
      workspaceRegistry: () => ctx.get('workspaceRegistry'),
    })) : undefined;
  const publicWebSearch = createStudioPublicSearch({ endpoint: async () => (await models.settings()).webSearchBaseUrl });
  const publicWebFetch = createStudioPublicFetch();
  ctx.effect(() => publicWebFetch.close, 'agentkit-studio: public web transport');
  ctx.inject(['web'], webCtx => {
    webCtx.effect(() => webCtx.web.registerSearchOverride(({ query, maxResults }, signal) =>
      publicWebSearch(query, maxResults, signal)), 'agentkit-studio: anonymous web search');
  });
  const { registerRouteMindIntroductionRoute, registerStarHarnessClientRoute, registerStarHarnessIntroductionRoute } = await import('./routes/star-harness-client.mjs');
  registerStarHarnessIntroductionRoute(ctx);
  registerRouteMindIntroductionRoute(ctx);
  if (starHarness) {
    ctx.effect(() => () => starHarness.close(), 'agentkit-studio: StarOrigin Harness workers');
    let refreshId = 0;
    const refreshProfiles = async () => {
      const id = ++refreshId;
      const { modelProfiles } = await models.settings();
      if (id === refreshId) starHarness.refreshModelProfiles(modelProfiles || []);
    };
    ctx.effect(() => storedModelConfiguration.onChange(refreshProfiles), 'agentkit-studio: StarOrigin Harness model settings');
    ctx.on('settings/document-updated', namespace => {
      if (['llm-pi-ai', 'llm-deepseek', 'llm-deepseek-api-key', 'agentkit-model-registry', DSH_DEFAULT_MODEL_NAMESPACE].includes(namespace)) return refreshProfiles();
    });
    await starHarness.restoreClientAsset().catch(error => {
      console.warn('[agentkit-studio] StarOrigin Harness UI restore failed:', error?.code || 'STAR_HARNESS_UI_RESTORE_FAILED');
    });
    registerStarHarnessClientRoute(ctx, starHarness);
  }
  const nativeEngineRuntime = createNativeEngineRuntime({ env: runtimeEnv, viewService: nativeManagedKernel?.remote,
    stateRoot: join(studioStoreDir, 'native-engine'), externalRoutes, starHarness });
  const resolveHarnessWorkspace = cwd => {
    const route = nativeEngineRuntime.serviceWorkspace(cwd);
    return route && { ...route, modelSelection: managedRuntime?.harnessModelSelection ?? route.modelSelection };
  };
  let localRuntimeHandlerPromise;
  const localRuntimeHandler = async () => {
    if (!localRuntimeHandlerPromise) {
      localRuntimeHandlerPromise = Promise.all([
        agentStorePromise,
        resourceAdaptersPromise,
        studioObservabilityPromise,
      ]).then(async ([store, resourceAdapters, observability]) => {
        const { createLocalConversationHandler } = await import('../local-runtime.mjs');
        return createLocalConversationHandler({
          agentStore: async () => store,
          buildStore: (await studioBuildPromise).build,
          modelService: models,
          resourceAdapter: resourceAdapters,
          fetchImpl: hostFetch,
          observability,
        });
      });
    }
    return localRuntimeHandlerPromise;
  };
  const { skillDefinitionsForBindings, withBuiltinSkillContextForBindings } = await import('../builtin-skills.mjs');
  const { createCodexResourceContext } = await import('../providers/codex-resource-context.mjs');
  const codexResourceContext = createCodexResourceContext({
    agentStore: agentStorePromise, builds: studioBuildPromise, resources: resourceAdaptersPromise,
    augmentContext: withBuiltinSkillContextForBindings,
  });
  // Materialize resources consumed by DSH adapters before registering those
  // adapters. The Host can service model discovery while this async plugin
  // scope is still activating, so a deployment callback must never observe a
  // temporal-dead-zone binding for the portable bundle service.
  const portableBundles = createPortableBundles({ storeDir: studioStoreDir, build: (await studioBuildPromise).build, models,
    adapters: await resourceAdaptersPromise, configuration: await configurationPromise, credentials });
  await registerBuildDownload(ctx, { studioBuildPromise, getPortableBundles: () => portableBundles });
  const { createDeploymentConversation, createDeploymentHarnessView } = await import('../deployment-conversation.mjs');
  const deploymentAgents = () => deployments().then(service => service.agents);
  const { registerNativeEngineView } = await import('./routes/native-engine-view.mjs');
  registerNativeEngineView(ctx, nativeEngineRuntime, createDeploymentHarnessView({ agents: deploymentAgents, fetchImpl: services.runtimeFetch }));
  if (!managedRuntime && !portableRuntime) {
    const { registerNativeWebDelivery } = await import('./routes/native-web-delivery.mjs');
    ctx.inject(['sessionQuery', 'workspaceFiles'], scope => registerNativeWebDelivery(scope, nativeEngineRuntime));
  }
  const { CLOUD_PROVIDER, createDeploymentModelAdapter } = await import('../deployment-agents.mjs');
  const dshRuntimeAdapter = createDshRuntimeAdapter({
    bridge,
    AdapterBase: LlmAdapter,
    cloudClient: await serverClientPromise,
    attachments: () => ctx.get('attachments'),
    cloudRuntime: createDeploymentConversation({ agents: deploymentAgents, observability: await studioObservabilityPromise, fetchImpl: services.runtimeFetch,
      permissionModeFor: agentId => cloudExecutionModes.get(agentId) }),
    localHandler: localRuntimeHandler,
    codexRuntime,
    ksxcRuntime: ksxc?.runtime,
    ksxcDesktopUser: KSXC_DESKTOP_USER,
    ksxcModelAccess: ksxc?.modelAccess,
    nativeEngineRuntime,
    publicWebSearch,
    publicWebFetch: publicWebFetch.fetch,
    // The permission picker (local, Studio cloud and Hosted UI) converges on the
    // Session preset; read it here so Codex's own sandbox follows the picker.
    permissionModeForSession: session => {
      try {
        // A frozen Container sets headless approval independently of the
        // sandbox. That combination may have no matching preset name.
        if (portableRuntime && runtimeEnv.AGENTKIT_BUNDLE_STAR_HARNESS === '1') {
          return ctx.get?.('sandboxPolicy')?.resolve({ session })?.mode;
        }
        const sandbox = ctx.get?.('sandboxPolicy');
        const override = sandbox?.overrideOf?.(session);
        if (override) return override;
        const presets = ctx.get?.('permissionPresets');
        const current = presets?.current?.(session);
        if (current && current !== 'custom') return presets.resolve?.(current)?.sandbox ?? sandbox?.defaultMode ?? current;
        return sandbox?.defaultMode;
      } catch { return undefined; }
    },
    requestNativeApproval: (agent, request) => {
      const approval = agent.ctx?.get?.('approval') ?? ctx.get?.('approval');
      return requestNativeHostApproval(approval, agent, request);
    },
    resolveHarnessModel: async ({ provider, model }, effort, cwd) => {
      const routeMind = routeMindProfile(provider, model);
      if (routeMind) return routeMind;
      const settings = await models.settings();
      const profile = provider === HARNESS_SERVICE_MODEL_PROVIDER
        ? effort && starHarness?.summaryProfile(cwd, model)
        : (settings.modelProfiles || []).find(item => item.enabled !== false && item.modelName === model && dshModelRoute(item) === provider);
      if (!profile) return undefined;
      const resolved = await models.profile(profile.id);
      const wireEffort = resolved.reasoningEfforts?.[effort ?? resolved.defaultReasoningEffort];
      return { ...resolved,
        selectedReasoningEffort: ['low', 'medium', 'high', 'xhigh', 'max'].includes(wireEffort) ? wireEffort : undefined };
    },
    resolveCodexModel: async selection => {
      const routeMind = routeMindProfile(selection.provider, selection.model);
      if (!routeMind) return resolveConfiguredCodexModel(selection, models);
      return { model: routeMind.modelName, modelProvider: { baseUrl: routeMind.baseUrl, apiKey: routeMind.apiKey,
        protocol: 'openai-completions', api: 'chat-completions' } };
    },
    resolveModelMetadata: async (provider, model) => {
      const settings = await models.settings();
      // A route serves several models; pick the one the caller named.
      const routed = (settings.modelProfiles || []).filter(item => item.enabled !== false && dshModelRoute(item) === provider);
      const profile = routed.find(item => item.modelName === model) || routed[0];
      if (!profile) return null;
      if (profile.modelName === model) return profile;
      try { return (await models.catalog(profile.id)).items.find(item => item.id === model) || null; } catch { return null; }
    },
    codexResourceContext,
    resolveResourceUser,
    resourceAdapter: await resourceAdaptersPromise,
    observability: await studioObservabilityPromise,
  });
  ctx.effect(() => bridge.setAdapter(dshRuntimeAdapter), 'agentkit-studio: runtime transport registration');
  const { createCloudChatReadiness } = await import('./services/cloud-chat.mjs');
  const { createDshTurnObservation } = await import('./services/dsh-turn-observation.mjs');
  const desktopConversation = !managedRuntime && !portableRuntime;
  const turnObservation = desktopConversation ? createDshTurnObservation({
    // Only the Studio host supports optional session events (DSH patch 016).
    // Stock RC.2 silently drops the flag, making the next open fail.
    canAppendReceipt: () => hostCompatibility.inspect().features['agent-presets'].available,
    nativeAgentIdForSession: session => presetAdmission?.nativeAgentId(ctx.get('agentPresets')?.presetForSession?.(session)),
    observability: await studioObservabilityPromise, cloudAgentIdForSession: sessionId => cloudChat?.cloudAgentIdForSession(sessionId),
  }) : undefined;
  let presetAdmission;
  const restorePreset = presetId => restoreCloudSessionPreset(presetId, presetAdmission, deployments);
  const cloudChat = desktopConversation ? createCloudChatReadiness({
    registry: () => ctx.get('agentPresets'), sessions: () => ctx.get('sessions'),
    sessionQuery: () => ctx.get('sessionQuery'), agents: () => ctx.get('agents'),
    deploymentAgents, serverClient: () => serverClientPromise, compatible: () => hostCompatibility.require('agent-presets'),
    restorePreset, turnObservation, onFailure: turnObservation.failure,
  }) : undefined;
  if (cloudChat) ctx.on('agent/pre-step', cloudChat.beforeStep, { global: true, prepend: true });
  if (turnObservation) {
    ctx.on('session/event', turnObservation.onSessionEvent, { global: true });
    ctx.on('session/disposed', turnObservation.release, { global: true });
    ctx.effect(() => turnObservation.flush, 'agentkit-studio: finish conversation traces');
  }
  const routeDshRuntime = (options, next) => routeRuntime(options, next, bridge, request =>
    hostCompatibility.inspect().features['agent-presets'].available && hostCompatibility.isAgentLoopRequest(request),
    { cloudAgentIdForSession: cloudChat?.cloudAgentIdForSession, turnObservation });
  ctx.on('llm/stream', routeDshRuntime);
  ctx.on('llm/stream', (options, next) => routeHarnessCompaction(options, next, {
    resolveSession: id => ctx.get('sessions')?.get(id),
    resolveProfile: (workspace, model) => starHarness?.summaryProfile(workspace, model),
    stream: request => ctx.get('llm').stream(request),
  }), { prepend: true });
  mountDshStreamLoopGuard(ctx, { env: runtimeEnv, isEligible(request) {
    if (!hostCompatibility.inspect().features['agent-presets'].available || !hostCompatibility.isAgentLoopRequest(request)) return false;
    const route = bridge.getRoute(request.sessionId);
    if (route) return route.local && route.runtime === 'dsh-native' && route.nativeTools;
    const session = ctx.get('sessions')?.get(request.sessionId);
    if (!session) return false;
    // A resumed session may have recorded a preset selection after its initial header.
    const preset = ctx.get('agentPresets')?.presetForSession?.(session) ?? session.header.agentPreset;
    return (preset ?? 'standard') === 'standard';
  } });
  const { createBoundResourceToolExecutor } = await import('./services/resource-tools.mjs');
  ctx.effect(() => bridge.setResourceToolExecutor(createBoundResourceToolExecutor({
    agents: agentStorePromise, builds: studioBuildPromise, resources: resourceAdaptersPromise,
  })), 'agentkit-studio: resource tool registration');
  ctx.inject(['llm'], llmCtx => {
    // registerAdapter already returns a disposer. Put the registration call
    // inside the owner effect so Cordis runs it on mount and calls its
    // disposer only when the llm service scope is torn down. Returning the
    // already-created disposer from a second effect would unregister the
    // route immediately and surface NO_ADAPTER on the first native turn.
    llmCtx.effect(
      () => llmCtx.llm.registerAdapter(['agentkit-studio'], dshRuntimeAdapter),
      'agentkit-studio: DSH runtime provider',
    );
    llmCtx.effect(() => llmCtx.llm.registerAdapter([CODEX_PROVIDER], createCodexModelAdapter({ catalog: codexModels, runtime: dshRuntimeAdapter })), 'agentkit-studio: Codex model directory');
    if (ksxc) llmCtx.effect(() => llmCtx.llm.registerAdapter(['ksxc'], ksxc.modelAccess
      ? createKsxcDesktopModelAdapter({ LlmAdapter, modelAccess: ksxc.modelAccess, hostAnchor,
        resolveAttachments: () => ctx.get('attachments'),
        resolveImageAccess: (attachments, ref) => resolveImageAttachmentAccess(attachments,
          hostPath => ctx.get('fs')?.processPathFromHostPath(hostPath), ref) })
      : createKsxcModelAdapter({ adapter: dshRuntimeAdapter, runtime: ksxc.runtime })), 'agentkit-studio: KSXC model route');
    llmCtx.effect(() => llmCtx.llm.registerAdapter([CLOUD_PROVIDER], createDeploymentModelAdapter({
      agents: async () => (await deployments()).agents, runtime: dshRuntimeAdapter, managedDefault: desktopConversation,
    })), 'agentkit-studio: cloud models');
    const serviceModels = () => [
      ...nativeEngineRuntime.serviceModels,
      ...(managedRuntime?.harnessModelSelection ? [managedRuntime.harnessModelSelection.model] : []),
    ];
    llmCtx.effect(() => llmCtx.llm.registerAdapter([HARNESS_SERVICE_MODEL_PROVIDER], createHarnessServiceModelAdapter(LlmAdapter, serviceModels,
      model => nativeEngineRuntime.serviceModelInfo(model),
      () => Boolean(starHarness?.routes.length))), 'agentkit-studio: Harness model route');
  });
  // Cordis exposes injected services through `get`; property access is only
  // available on typed service contexts and is absent in the plain plugin
  // apply context used by the DSH loader.
  const workspaceRoot = resolve(runtimeEnv.AGENTKIT_STUDIO_WORKSPACE || process.cwd());
  const { createNativeSkillConnection } = await import('../providers/native-skill-connection.mjs');
  const skillConnection = await createNativeSkillConnection({ configuration: await configurationPromise, env: runtimeEnv, ...cloudEndpointOptions });
  const [{ createStudioSkillManagement }, { createGithubArchiveSkillSource }, skillDiscovery, skillAgents] = await Promise.all([
    import('../skill-management.mjs'), import('../skill-github-archive-source.mjs'), skillDiscoveryPromise, agentStorePromise,
  ]);
  const githubSkills = createGithubArchiveSkillSource({ fetchImpl: githubSkillSourceFetch });
  const getSkillManagement = (agentId, root = workspaceRoot) => createStudioSkillManagement({ workspaceRoot: root,
    stateDir: join(studioStoreDir, 'builtin-workspace'), agentId, skillDiscovery, agents: skillAgents, source: githubSkills });
  const { createKnowledgeConnection, createStudioKnowledgeTools } = await import('../knowledge-tools.mjs');
  const knowledgeConnection = await createKnowledgeConnection({ configuration: await configurationPromise, env: runtimeEnv,
    serverUrl: runtimeEnv.AGENTKIT_STUDIO_HOST_URL || '', sessionToken: runtimeEnv.AGENTKIT_STUDIO_HOST_SESSION_TOKEN || '', ...cloudEndpointOptions });
  const getKnowledgeTools = config => createStudioKnowledgeTools({ agentId: config.agentId,
    bindings: config.knowledgeBindings, connection: knowledgeConnection, env: runtimeEnv });
  const { createLegacyMemoryConnection, createLegacyMemoryTools } = await import('../legacy-memory-tools.mjs');
  const memoryConnection = await createLegacyMemoryConnection({ configuration: await configurationPromise, env: runtimeEnv,
    serverUrl: runtimeEnv.AGENTKIT_STUDIO_HOST_URL || '', sessionToken: runtimeEnv.AGENTKIT_STUDIO_HOST_SESSION_TOKEN || '', ...cloudEndpointOptions });
  const getLegacyMemoryTools = (config, root = workspaceRoot) => createLegacyMemoryTools({ agentId: config.agentId,
    root: join(realpathSync(studioStoreDir), 'legacy-memory'), workspaceRoot: realpathSync(root),
    bindings: config.legacyMemoryBindings, connection: memoryConnection, env: runtimeEnv });
  {
    let builtinsModule;
    const { createStudioDshBuiltins, onlyStudioDshTools } = await import('../providers/studio-dsh-builtins.mjs');
    ctx.effect(() => bridge.setBuiltinToolsFactory(async ({ ctx: toolsCtx, config, isClosed, signal }) => {
      const options = root => ({
        ctx: toolsCtx, workspaceRoot: root, stateDir: join(studioStoreDir, 'builtin-workspace'), agentId: config.agentId,
        isClosed, signal, env: runtimeEnv, fetchImpl: hostFetch, publicWebSearch,
        a2aSessionEvents: a2aSessionSink.forPreset(config),
        browserExecutablePath: runtimeEnv.AGENTKIT_STUDIO_NATIVE_CHROMIUM_EXECUTABLE || undefined,
        applicationPreviewOrigin: config.runtime === 'native-engine' ? nativeEngineRuntime.applicationPreview(root)?.origin : undefined,
        getSkillManagement: id => getSkillManagement(id, root), getKnowledgeTools, knowledgeBindings: config.knowledgeBindings,
        getLegacyMemoryTools: settings => getLegacyMemoryTools(settings, root), legacyMemoryBindings: config.legacyMemoryBindings,
        toolBindings: config.toolBindings ?? [], toolContracts: config.toolContracts ?? [], componentBindings: config.componentBindings,
        skillConnection, agentRevision: config.agentRevision, buildId: config.buildId, skillDefinitions: config.skillDefinitions ?? [], a2aBindings: config.a2aBindings ?? [],
      });
      const names = new Set([...(config.a2aBindings?.length ? DSH_NODE_A2A_NAMES : []), ...(config.toolBindings ?? []), ...(config.toolContracts ?? [])
        .filter(tool => tool.executor === 'builtin' && tool.enabled !== false).map(tool => tool.name)].map(sandboxRegistryName));
      let create;
      const backend = nativeCommandBackend(runtimeEnv);
      if (names.size && onlyStudioDshTools(names, backend, runtimeEnv)) {
        signal.throwIfAborted();
        create = root => createStudioDshBuiltins(options(root), names, backend);
      } else {
        const { createDshNodeBuiltins } = await (builtinsModule ??= import('../providers/dsh-node-builtins.mjs'));
        signal.throwIfAborted();
        create = root => createDshNodeBuiltins(options(root));
      }
      if (config.runtime !== 'native-engine') return create(workspaceRoot);
      return createWorkspaceRoutedBuiltins({ create, defaultRoot: nativeEngineRuntime.serviceCatalogWorkspace ?? workspaceRoot,
        resolveHarnessWorkspace: cwd => resolveHarnessWorkspace(cwd)
          ?? (nativeEngineRuntime.requiresServiceWorkspace ? undefined : { workspaceRoot: canonicalEngineWorkspace(cwd) }),
        applicationPreviewAvailable: nativeEngineRuntime.applicationPreviewAvailable });
    }), 'agentkit-studio: Node builtin environment');
  }
  let dshA2aPromise;
  let managedHostResources;
  const dshA2aControls = () => dshA2aPromise ||= ownAsyncResource(ctx,
    Promise.all([import('./services/dsh-a2a-control.mjs'), import('@deepseek-ai/dsh-agent')])
      .then(([{ createStudioDshA2aControls }, { agentEvents }]) => createStudioDshA2aControls({ ctx, agentEvents, signal: bridge.signal,
        resolveManagedBinding: managedHostResources?.resolveA2aBinding })),
    'agentkit-studio: DSH A2A controls');
  if (nativeManagedKernel?.remote) {
    const { registerStudioManagedNativeRemote } = await import('./services/native-managed-remote.mjs');
    const { resources: callback, ...remote } = nativeManagedKernel.remote;
    registerStudioManagedNativeRemote(ctx, remote);
    if (callback) {
      if (callback.token === remote.token) throw Error('Managed Harness credentials must be distinct');
      const { registerStudioManagedHostResources } = await import('./services/native-managed-host-resources.mjs');
      const { createStudioManagedSessionDelivery } = await import('./services/native-managed-session-delivery.mjs');
      const { createDshNodeA2aTools } = await import('../providers/dsh-node-a2a-tools.mjs');
      const { agentEvents } = await import('@deepseek-ai/dsh-agent');
      managedHostResources = registerStudioManagedHostResources(ctx, { ...callback, resourceAdapters: resourceAdaptersPromise,
        sessionDelivery: createStudioManagedSessionDelivery({ ctx, remote }),
        createA2aPort: config => createDshNodeA2aTools({ ...config, ctx, workspaceRoot,
          stateDir: join(studioStoreDir, 'builtin-workspace'), env: runtimeEnv, fetchImpl: hostFetch,
          sessionEvents: a2aSessionSink.forPreset(config) }),
        async resolveBinding(sessionId) {
          const found = await ctx.get('sessionController')?.resolveAgent(sessionId);
          if (found?.error) throw found.error;
          const agent = found?.agent;
          if (agent?.session.id !== sessionId) return null;
          const binding = await agentEvents(ctx, agent).serial('agentkit/harness-resource-binding', {});
          if (!binding?.agentId || binding.agentId !== callback.scope.agentId) return null;
          const record = binding.buildId ? await (await studioBuildPromise).build.resolve(binding.agentId, binding.buildId)
            : await (await agentStorePromise).getRevision(binding.agentId, binding.agentRevision);
          return { ...binding, record, agent, permissionMode: () => ctx.get('sandboxPolicy')?.resolve({ session: agent.session })?.mode };
        } });
    }
  } else if (nativeManagedKernel !== undefined) {
    throw Object.assign(new Error('托管 Native Harness 需要独立服务绑定。'), { code: 'NATIVE_ENGINE_UNAVAILABLE' });
  }
  if (nativeA2aInbound !== undefined) {
    const { registerStudioNativeA2aInbound } = await import('./services/native-a2a-inbound.mjs');
    registerStudioNativeA2aInbound(ctx, { storeDir: studioStoreDir, configuration: nativeA2aInbound });
  }
  const { describeGlobalModelCredential } = await import('../model-credential-sync.mjs');
  templateServices = await (await import('./services/templates.mjs')).createTemplateServices(ctx, {
    ...services, storeDir: studioStoreDir, env: runtimeEnv, models, listCodexAgentModels, codexModels, ksxc, getTeamTemplates: () => teamTemplates,
  });
  const syncModelCredential = models.sync;
  // The DSH loader awaits an async plugin apply. Do this before returning from
  // activation so the first prompt cannot race the global ~/.agentkit key
  // being copied into the official credential service. The previous fire and
  // forget call made a fresh browser session intermittently fail with
  // llm-pi-ai/no-credential even though the Models page was already configured.
  try {
    await syncModelCredential();
  } catch (error) {
    console.warn('[agentkit-studio] model credential sync skipped:', error?.message || error);
  }
  // DSH restores a Session's selected preset before the browser can issue a
  // fresh agents/ensure-preset RPC, and honors session.create calls carrying
  // an inherited agentPreset. Deleted deployments are restored only when a
  // stored Session requests that exact preset, never by a catalog refresh.
  const reconciler = createStartupReconciler({
    store: agentStorePromise, build: studioBuildPromise, deployments,
    managedAgents: async signal => (await serverClientPromise).listAgents({ page: 1, pageSize: 100, remoteOnly: true }, { signal }),
    getAdmission: () => presetAdmission,
  });
  const configuredModelSelection = createAgentModelSelection({ models, agentStorePromise, codexModels, selectCodexAgentModel, CLOUD_PROVIDER, dshModelSelection });
  const createPresetAdmission = registry => new DshPresetAdmission({
    registry,
    getSettings: () => ctx.get('settings'),
    resolveHarnessWorkspace,
    requiresHarnessWorkspace: () => nativeEngineRuntime.requiresServiceWorkspace,
    strictResources,
    nativeEngineContract,
    assertHostCompatible: () => hostCompatibility.require('agent-presets'),
    getBasePlugins: async agent => {
      if (typeof registry?.pluginsFor !== 'function') throw Object.assign(new Error('DSH preset composition snapshot is unavailable; apply the pinned Studio patch series'), { code: 'DSH_PRESET_COMPOSITION_UNAVAILABLE' });
      const plugins = await registry.pluginsFor('standard');
      logPresetComposition(ctx, plugins);
      if (!agent.metadata?.teamRole) return plugins;
      const [{ teamBasePlugins }, { usesOfficialTeamTools }] = await Promise.all([
        import('../studio-team-composition.mjs'), import('../studio-team-runtime.mjs'),
      ]);
      const lead = agent.metadata.teamRole.name === 'lead';
      return teamBasePlugins(plugins, {
        lead,
        officialLead: lead && await usesOfficialTeamTools(ctx, { composingPreset: true }),
      });
    },
    getAgent: async agentId => {
      if (managedRuntime && agentId === managedRuntime.agent.metadata.id) return structuredClone(managedRuntime.agent);
      try {
        return await (await deployments()).agents.get(agentId, { conversation: true });
      } catch (error) {
        // Studio deployment receipts are the preferred provenance. A
        // read-only Server lookup is the explicit fallback for Agents created
        // through the public API as ManagedRuntime (there is no local receipt
        // for those rows).
        if (error?.code !== 'DEPLOYMENT_AGENT_NOT_FOUND') throw error;
        return (await serverClientPromise).getAgent(agentId);
      }
    },
    getActiveModel: () => modelConfiguration.resolve(),
    getModelSelection: agent => managedRuntime?.harnessModelSelection && agent.metadata?.id === managedRuntime.identity.agentId
      ? managedRuntime.harnessModelSelection : configuredModelSelection(agent),
    getSkillDefinitions: async agent => {
      const bindings = agent?.spec?.bindings || {};
      const bound = boundSkillResources(bindings).length
        ? await loadBoundSkillDefinitions(bindings, await resourceAdaptersPromise) : [];
      const definitions = skillDefinitionsForBindings(bindings, bound);
      const native = agent?.metadata?.local === true && agent?.spec?.runtime?.type === 'native-engine';
      return native ? loadConfiguredNativeSkills({ directory: localSkillDirectory, definitions }) : definitions;
    },
    getToolContracts: async agent => {
      const bindings = agent?.spec?.bindings && typeof agent.spec.bindings === 'object'
        ? agent.spec.bindings : {};
      const bindingRefs = (Array.isArray(bindings.tools) ? bindings.tools : []).map(value => {
        if (typeof value === 'string') return value;
        return value?.resourceId || value?.id || value?.name || '';
      }).filter(Boolean).map(String);
      const mcpBindings = Array.isArray(bindings.mcpServers) ? bindings.mcpServers : [];
      if (!bindingRefs.length && !mcpBindings.length) return [];
      const native = agent?.metadata?.local === true && agent?.spec?.runtime?.type === 'native-engine';
      const catalog = native ? starHarness?.toolCatalog ?? undefined : undefined;
      const builtinContracts = native ? bindingRefs.map(name => nativeLocalToolContract(name, { catalog })).filter(Boolean) : [];
      const localNames = new Set(builtinContracts.map(tool => tool.resourceId));
      const refs = bindingRefs.filter(ref => !localNames.has(ref));
      if (refs.length) {
        let page;
        try {
          page = await (await serverClientPromise).listCatalogResources({ kind: 'tool', limit: 200 });
        } catch (error) {
          // A local Agent can still be admitted when the optional catalog
          // process is temporarily unavailable. The bound runtime executor
          // remains the final authority and will fail closed for unknown names;
          // this avoids turning a valid binding into “暂不可读取”.
          if (error?.code !== 'CATALOG_UNAVAILABLE' && error?.code !== 'SERVER_UNAVAILABLE') throw error;
          builtinContracts.push(...refs.map(name => ({
            resourceId: name,
            name,
            description: `AgentEngine 内置 Tool：${name}`,
            parameters: { type: 'object', properties: {} },
            executor: 'builtin',
            timeoutSeconds: 20,
            sideEffect: 'none',
            permissions: [],
            enabled: true,
          })));
        }
        if (page) {
          const byRef = new Map();
          for (const item of page.items || []) {
            const contract = item?.contract && typeof item.contract === 'object' ? item.contract : {};
            const resourceId = String(item?.resourceId || item?.id || '').trim();
            const name = String(contract.name || item?.name || resourceId).trim();
            const normalized = {
              resourceId: resourceId || name,
              name,
              description: String(contract.description || item?.description || ''),
              parameters: contract.inputSchema || contract.input_schema || { type: 'object', properties: {} },
              executor: String(contract.executor || 'builtin'),
              timeoutSeconds: Number(contract.timeoutSeconds || contract.timeout_seconds || 20),
              sideEffect: String(contract.sideEffect || contract.side_effect || 'none'),
              permissions: Array.isArray(contract.permissions) ? contract.permissions : [],
              enabled: contract.enabled !== false,
            };
            if (resourceId) byRef.set(resourceId, normalized);
            if (name) byRef.set(name, normalized);
          }
          const missing = refs.filter(ref => !byRef.has(ref));
          if (missing.length) {
            const error = new Error(`绑定的 Tool 不在本地资源目录中：${missing.join(', ')}`);
            error.code = 'BOUND_TOOL_NOT_FOUND';
            error.details = { missing };
            throw error;
          }
          builtinContracts.push(...refs.map(ref => byRef.get(ref)));
        }
      }
      const { disambiguateMcpToolName } = await import('../mcp-tool-names.mjs');
      const mcpContracts = [];
      const seenNames = new Set(builtinContracts.map(contract => String(contract?.name || '')));
      const adapters = mcpBindings.length ? await resourceAdaptersPromise : null;
      for (const binding of mcpBindings) {
        const resourceId = String(typeof binding === 'string' ? binding : binding?.resourceId || binding?.id || '').trim();
        if (!resourceId) {
          const error = new Error('MCP 绑定缺少资源 ID');
          error.code = 'MCP_ID_MISSING';
          throw error;
        }
        let listed;
        try { listed = await adapters.listMcpTools(binding); }
        catch (error) {
          // A deleted catalog record must not block a desktop session or
          // hide tools from the other bindings of this revision.
          if (!strictResources && !portableRuntime && !managedRuntime && error?.code === 'MCP_NOT_FOUND') continue;
          throw error;
        }
        const authMode = typeof binding === 'object' && binding?.authMode === 'oauth' ? 'oauth' : 'api_key';
        const displayLabel = typeof binding === 'object'
          ? String(binding?.description || binding?.name || resourceId).trim()
          : resourceId;
        for (const tool of listed || []) {
          const rawName = String(tool?.name || '').trim();
          if (!rawName) continue;
          const name = disambiguateMcpToolName(rawName, resourceId, seenNames);
          seenNames.add(name);
          const baseDescription = String(tool.description || '');
          const hasMcpTag = baseDescription.includes('[MCP:');
          const tag = resourceId
            ? `[MCP: ${displayLabel && displayLabel !== resourceId ? `${displayLabel} / ${resourceId}` : resourceId}]`
            : '';
          const description = tag && !hasMcpTag
            ? (baseDescription ? `${baseDescription} ${tag}` : `MCP Tool ${rawName} ${tag}`)
            : baseDescription;
          mcpContracts.push({
            resourceId,
            mcpResourceId: resourceId,
            mcpAuthMode: authMode,
            mcpDisplayName: displayLabel || resourceId,
            name,
            mcpToolName: rawName,
            description,
            parameters: tool.inputSchema || tool.parameters || { type: 'object', properties: {} },
            executor: 'mcp',
            timeoutSeconds: 120,
            sideEffect: 'unknown',
            permissions: [],
            enabled: true,
          });
        }
      }
      return [...builtinContracts, ...mcpContracts];
    },
  });
  const teamRuntime = (await import('../studio-team-runtime.mjs')).ensureStudioTeamRuntime(ctx);
  const studioTeams = (await import('../studio-teams.mjs')).createStudioTeams({ ctx, runtimeReady: teamRuntime, directory: join(studioStoreDir,'teams'), agents: await agentStorePromise, getAdmission: () => presetAdmission });
  teamTemplates = (await import('../team-template-summon.mjs')).createTeamTemplateSummon({ catalog: templateServices.templateCatalog, summon: templateServices.templateSummon, teams: studioTeams });
  observeSessionStop(ctx);
  presetAdmission = createPresetAdmission();
  // Cordis unloads and reruns this scope when the registry changes. An old
  // scope must dispose its own admission, never whichever admission is current
  // after an asynchronous reload. Catalog-only profiles retain typed failures.
  const presetRegistryStartup = bindPresetRegistry(ctx, { createAdmission: createPresetAdmission,
    publishAdmission: admission => { presetAdmission = admission; },
    reconcile: async (admission, signal) => {
      await reconciler.run(admission, signal);
      if (!signal.aborted) await studioTeams.restore(admission);
    },
  });
  ctx.on('api-session/restore-agent-preset', restorePreset);
  const { startFrozenBuildRuntime } = await import('../frozen-build-runtime.mjs');
  const bindRuntime = () => bindFrozenRuntime(ctx, {
    // The portable profile delays native schedule restoration until frozen
    // preset/model/permission initialization has completed. No timer retry or
    // Session prewarming substitutes for the native dependency lifecycle.
    readyService: resourceBundleRuntime || managedRuntime ? FROZEN_RUNTIME_READY : undefined,
    start: async runtimeCtx => startFrozenBuildRuntime({ ctx: runtimeCtx, env: runtimeEnv, hostCompatibility, managedRuntime, managedResourceContext, nativeEngineRuntime, ksxcRuntime: ksxc?.runtime, modelService: models, resources: () => resourceAdaptersPromise, build: (await studioBuildPromise).build,
      admit: (agentId, frozen) => presetAdmission.ensure(agentId, { agent: { ...frozen, metadata: { ...frozen.metadata, local: true } }, allowUnavailableResources: !strictResources, requireModelSelection: true, cwd: workspaceRoot }) }),
    onUnavailable: error => console.warn('[agentkit-studio] frozen runtime unavailable:', error.message),
  });
  if (resourceBundleRuntime || managedRuntime) {
    // Settings writes reconcile the Loader. Awaiting them inside plugin apply
    // deadlocks that reconciliation; use the same public startup boundary as DSH Settings.
    let stopped = false;
    ctx.effect(() => () => { stopped = true; }, 'agentkit-studio: portable runtime startup');
    void ctx.loader.await().then(async () => {
      if (stopped) return;
      if (!managedRuntime?.harnessModelSelection) {
        const { syncPortableModelProfiles } = await import('../portable-model-bridge.mjs');
        await syncPortableModelProfiles({ settings: ctx.get('settings'), profiles: managedRuntime?.modelProfiles || resourceBundleRuntime.manifest.resources.profiles,
          capabilities: profile => models.capabilitiesOf(profile) });
      }
      if (stopped) return;
      await bindRuntime();
    }).catch(error => console.error('[agentkit-studio] portable runtime startup failed:', error?.code || 'PORTABLE_STARTUP_FAILED'));
  } else {
    await bindRuntime();
  }
  const capabilityCatalog = (await import('./services/model-capability-refresh.mjs')).createModelCapabilityRefresh({ storeDir: studioStoreDir });
  // `ctx.effect` runs the callback now and treats its return value as the
  // disposer, so returning `stop()` would clear the interval immediately.
  ctx.effect(() => { capabilityCatalog.start(); return () => capabilityCatalog.stop(); }, 'agentkit-studio: model capability refresh');
  const mobileRemote = !managedRuntime && !portableRuntime
    ? await import('./services/mobile-remote.mjs').then(({ createStudioMobileRemote }) => createStudioMobileRemote({
      provisionFile: runtimeEnv.AGENTKIT_STUDIO_MOBILE_REMOTE_CONFIG_FILE || join(studioStoreDir, 'mobile-remote.json'),
      desktop: desktopProfile && !frozenRuntime ? ctx.get('studioMobileOrigin')?.desktop : null,
      storeDir: studioStoreDir, webServer: ctx.webServer,
    })) : null;
  const routes = createStudioRoutes(ctx, {
    capabilityCatalog,
    ...services, ...templateServices, studioTeams, teamTemplates, models, syncModelCredential, hostCompatibility, cloudExecutionModes,
    describeGlobalModelCredential: options => describeGlobalModelCredential({ ...options, configuration: modelConfiguration, env: runtimeEnv }),
    listCodexAgentModels, codexModels, portableBundles, getAdmission: () => presetAdmission,
    getDshA2aControls: dshA2aControls, starHarness, ksxc, ksxcAuthDrafts, cloudChat, mobileRemote,
  });
  const dispatch = createControlPlaneDispatcher({ bridge, serverClientPromise, routes });
  await registerControlPlaneRoutes(ctx, { ...services, models, dispatch, mobileRemote });
  // The official plugin market reads `format: 1` indexes over http(s); serve
  // the bundled community index from this Host so the market is usable with
  // no configuration and no third-party origin.
  registerPluginMarketIndexRoute(ctx);
  // Prompt prediction is a Studio-owned auxiliary text request. It observes
  // native Session events but never enters the Session loop or mutates history.
  ctx.inject(['connection'], predictionCtx => {
    const dispose = createPromptPredictionHost(predictionCtx, { models, env: runtimeEnv, sessionAllowed(session) {
      const route = bridge.getRoute(session.id);
      return !managedRuntime && route?.local !== false && !isProcessRuntimeType(route?.runtime)
        && !cloudChat?.cloudAgentIdForSession?.(session.id);
    } });
    predictionCtx.effect(() => dispose, 'agentkit-studio: prompt prediction');
  });
  // Authoring tools need the in-process remote factory (cloud/resource data);
  // they live here because that factory is scoped to this function.
  registerAuthoringTools(ctx, { remoteFactory: authoringRemoteFactory });
  ctx.effect(async () => { const scheduler = await studioSchedulerPromise; await scheduler?.ensureReady(); return () => scheduler?.dispose(); }, 'agentkit-studio: scheduler lifetime');
  ctx.effect(() => () => bridge.close(), 'agentkit-studio: stop owned runtime requests');
  // A registry service may already exist while its asynchronously injected
  // Studio definitions are still being recovered. Do not expose a completed
  // Host mount before its persisted Session presets are registered. Keep the
  // optional-registry catalog profile independent from this native startup.
  if (ctx.get('agentPresets')) await presetRegistryStartup.ready;
  return { mobileRemoteHostOrigin: mobileRemote?.hostOrigin || null };
}
