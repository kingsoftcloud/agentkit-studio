/** Only local deployment receipts establish Studio cloud Agent lineage. */
import { STUDIO_SOURCE_HEADERS } from './cloud-headers.mjs';
import { CLOUD_EXECUTION_POLICY_CAPABILITY, EXECUTION_MODES, readExecutionMode, readExecutionPolicy } from './execution-policy.mjs';
import { ksxcAgentPreference } from './host/services/ksxc.mjs';
import { currentDeployment, deploymentVersions, deploymentVersionId, inspectDeploymentVersion, publicDeployment,
  managedRuntimeReceipt, cloudAgentGone, CLOUD_AGENT_GONE_FAILURE } from './deployment-versions.mjs';
import { verifyPortableBundle } from './portable-bundle.mjs';
import { portableError, sha256 } from './portable-resources.mjs';
import { verifyDeploymentStorage } from './deployment-storage.mjs';
import { modelPresentationProvider } from './model-reasoning.mjs';
import { credentialScopes } from './deployment-store.mjs';
import { frozenModels } from './frozen-models.mjs';
import { isStudioRuntimeType } from './runtime-contract.mjs';
import { DSH_MANIFEST_FORMAT } from './managed-runtime-manifest.mjs';
import { MANAGED_CLOUD_MODEL, MANAGED_KSXC_MODEL, PLATFORM_VERSION_PREFIX, verifyCloudChatBootstrap } from './cloud-chat-contract.mjs';
import { canChatWithExternalVersion, receiptPlatformVersionId } from './agent-workbench-status.mjs';

const available = new Set(['READY', 'AVAILABLE_UPDATING']);
export { CLOUD_PROVIDER } from './cloud-chat-contract.mjs';
export const deploymentSessionId = id => `studio-${sha256(String(id)).slice(0, 40)}`;

async function inspectManagedDeployment({ remote, record, endpoint, token, fetchImpl, signedClient, signal, onVerified }) {
  const { plan, cloudAgentId } = record;
  const state = remote.DeploymentState;
  const expected = (record.activeVersion || record).platformVersionId;
  const runtime = remote.Deployment?.RuntimeConfig || remote.RuntimeConfig;
  const receipt = managedRuntimeReceipt(remote, plan);
  if (state?.Ready !== true || typeof state.ObservedVersionId !== 'string' || !state.ObservedVersionId
    || state.ObservedVersionId !== state.DesiredVersionId || (expected && expected !== state.ObservedVersionId)
    || runtime?.ManifestFormat !== DSH_MANIFEST_FORMAT
    || !/^[a-f0-9]{64}$/.test(plan.managedManifestSha256 || '') || !receipt) return null;

  let data;
  if (signedClient) {
    const result = await signedClient.action('GetAgentUiBootstrap', { AgentId: cloudAgentId }, { signal });
    data = verifyCloudChatBootstrap(result, cloudAgentId);
    onVerified?.(data);
  } else {
    // The public bootstrap asks Server to verify the managed Host with its own runtime credential.
    const response = await fetchImpl(`${endpoint}/agentengine/api/v1/GetAgentUiBootstrap`, {
      method: 'POST', headers: { ...STUDIO_SOURCE_HEADERS, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ AgentId: cloudAgentId }), redirect: 'error', signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) { await response.body?.cancel(); return null; }
    const bootstrap = await response.json().catch(() => null);
    data = bootstrap?.Data;
    if (bootstrap?.Code !== 0 || data?.Agent?.AgentId !== cloudAgentId
      || !Array.isArray(data.ApiFormats) || !data.ApiFormats.includes('responses')) return null;
  }
  const policy = data.Capabilities?.ExecutionPolicy;
  const allowedPermissionModes = policy?.Format === 'agentkit.execution-policy/v1' && Array.isArray(policy.Modes)
    ? EXECUTION_MODES.filter(mode => policy.Modes.includes(mode)) : [];
  return {
    managedIdentity: { agentId: cloudAgentId, versionId: state.ObservedVersionId, manifestSha256: runtime.ManifestSha256 },
    allowedPermissionModes,
    defaultPermissionMode: allowedPermissionModes.includes(policy?.DefaultMode) ? policy.DefaultMode : null,
    executionModeSwitching: allowedPermissionModes.length > 1,
  };
}

export function createDeploymentAgents({ store, build, portableBundles, configuration, owned, detail, endpointFor, fetchImpl, serverClientPromise }) {
  async function records(includeDeleted = false) {
    const { values } = await configuration.resolve();
    const scopes = credentialScopes(values);
    return (await store.list()).filter(row => row.cloudAgentId && (includeDeleted || row.state !== 'DELETED')
      && !currentDeployment(row).plan.adopted && scopes.includes(row.plan.credentialScope) && isStudioRuntimeType(row.plan.runtime));
  }
  async function project(record) {
    record = currentDeployment(record);
    const frozen = await build.resolve(record.plan.agentId, record.plan.buildId);
    let models, profile, modelOrigins;
    if (record.plan.runtime === 'ksxc') {
      profile = { id: ksxcAgentPreference(frozen.spec) };
      // DSH requires its session model to be advertised before the first
      // turn. Publish the frozen selection; Server still admits it against
      // the current caller's own KSXC model catalog on every RunAgent.
      models = [profile];
    } else if (record.plan.bundleId) {
      const zip = Buffer.from((await portableBundles.download(record.plan.agentId, record.plan.buildId, record.plan.bundleId)).base64, 'base64');
      if (sha256(zip) !== record.plan.bundleSha256) throw portableError('DEPLOYMENT_PROVENANCE_MISMATCH', '冻结运行包与部署记录不一致');
      const { manifest } = verifyPortableBundle(zip);
      if (manifest.agentId !== record.plan.agentId || manifest.buildId !== record.plan.buildId) throw portableError('DEPLOYMENT_PROVENANCE_MISMATCH', '冻结运行包身份不一致');
      models = frozenModels(manifest.resources.profiles);
      modelOrigins = Object.fromEntries(models.flatMap(model => {
        const origin = manifest.resources.profiles.find(item => item.id === model.profileId);
        return origin?.connectionId || origin?.baseUrl
          ? [[model.id, modelPresentationProvider(origin)]] : [];
      }));
      profile = models.find(item => item.default) || models[0];
    } else {
      const model = String(record.plan.managedModelConfig?.Model || '').trim();
      if (model) models = [{ id: model, name: model }];
      profile = models?.[0];
    }
    if (!profile) throw portableError('DEPLOYMENT_MODEL_MISSING', '冻结版本缺少模型配置');
    return { source: 'studio-deployment', metadata: { ...frozen.metadata, id: record.cloudAgentId, local: false,
      name: record.plan.agentName, createdAt: record.createdAt }, spec: frozen.spec,
      deployment: { id: record.id, versionId: deploymentVersionId(record), agentId: record.plan.agentId, buildId: record.plan.buildId, bundleId: record.plan.bundleId,
        state: record.state, available: available.has(record.state), model: profile.id, models: models.map(item => item.id),
        ...(modelOrigins ? { modelOrigins } : {}), environment: record.plan.environment, region: record.plan.region } };
  }
  async function getRecord(agentId) {
    const found = (await records(true)).find(row => row.cloudAgentId === agentId);
    if (!found) throw portableError('DEPLOYMENT_AGENT_NOT_FOUND', '当前账号下没有该 Agent 的 Studio 部署记录');
    const record = await owned(found.id);
    if (record.state === 'DELETED') throw portableError('DEPLOYMENT_DELETED', '云端实例已删除；历史对话仍可查看，请选择就绪的部署开启新会话');
    return record;
  }
  async function get(agentId, { conversation = false, signal } = {}) {
    const record = await getRecord(agentId);
    if (!conversation || record.plan.deploymentType !== 'ManagedRuntime' || !serverClientPromise) return project(record);
    const receipt = publicDeployment(record);
    const config = await configuration.resolve();
    if (!credentialScopes(config.values).includes(record.plan.credentialScope)) {
      throw portableError('DEPLOYMENT_ACCOUNT_CHANGED', '当前云端凭证或环境与部署记录不同，请切回原配置后重试');
    }
    const cloud = await (await serverClientPromise).getAgent(agentId, { workbenchDetail: true, signal }, config);
    const serving = cloud.deployment?.observedVersionId;
    const expected = receiptPlatformVersionId(receipt);
    // Keep the original session route stable while the initial receipt catches
    // up. A different declaration must be admitted as an independent version.
    if (cloud.metadata?.id === agentId && cloud.metadata.name === receipt.name
      && (!serving || serving === expected || (!expected && managedRuntimeReceipt({ Deployment: cloud.deployment }, currentDeployment(record).plan)))) {
      return project(record);
    }
    const runtime = cloud.deployment?.RuntimeConfig;
    const manifest = cloud.deployment?.ManagedRuntimeConfig?.Manifest;
    if (!canChatWithExternalVersion(receipt, cloud) || runtime?.Name !== receipt.runtime
      || runtime.ManifestFormat !== DSH_MANIFEST_FORMAT || typeof manifest !== 'string' || !manifest
      || sha256(manifest) !== runtime.ManifestSha256) {
      throw portableError('DEPLOYMENT_PROVENANCE_MISMATCH', '无法核验当前云端版本，请刷新智能体详情后重试');
    }
    // Use the same signed RunAgent path as a cloud-only managed Agent. Give
    // this version its own preset, without local tools, models or build IDs.
    return { source: cloud.source, managedRuntime: true, metadata: cloud.metadata,
      spec: { runtime: cloud.spec.runtime }, deployment: { DeploymentType: 'ManagedRuntime', available: true,
        versionId: PLATFORM_VERSION_PREFIX + cloud.deployment.observedVersionId } };
  }
  // Never exposed as a browser RPC: the platform token stays on the Node Host.
  async function connect(agentId, { conversation = false, signal, onVerified } = {}) {
    const record = await getRecord(agentId);
    const agent = await project(record);
    if (!available.has(record.state)) throw portableError('DEPLOYMENT_NOT_READY', '云端部署尚未就绪，请在智能体详情的「部署记录」中刷新状态');
    // A console-side delete leaves this binding stale; take the operator to the
    // recoverable meaning instead of a raw GetAgent 404.
    const current = currentDeployment(record);
    // Signed admission owns the cloud session for the current subaccount, but
    // the signed RunAgent Action buffers its SSE response. Keep the signed
    // caller for ownership and also use the public runtime stream when possible.
    const signedChat = conversation && Boolean(serverClientPromise) && current.plan.deploymentType === 'ManagedRuntime';
    const publicRuntime = !signedChat || current.plan.environment !== 'pre-online';
    let remote;
    try { remote = await detail(record, { includeApiKey: publicRuntime }); }
    catch (error) {
      if (!cloudAgentGone(error)) throw error;
      await store.update(record.id, { state: 'DELETED', failure: null, lastCheckedAt: new Date().toISOString() });
      throw portableError('DEPLOYMENT_CLOUD_DELETED', CLOUD_AGENT_GONE_FAILURE.message);
    }
    const token = remote.QuickAccess?.ApiKey;
    verifyDeploymentStorage(remote, current);
    if (!['RUNNING', 'UPDATING'].includes(remote.Basic?.Status) || !(remote.Basic?.ReadyReplicas > 0)) throw portableError('DEPLOYMENT_NOT_READY', '云端实例当前不可用，请在智能体详情的「云端 Agent」下查看状态');
    let endpoint = null;
    if (publicRuntime) {
      try { endpoint = endpointFor(remote, record); } catch (error) { if (!signedChat) throw error; }
    }
    const runtimeReady = Boolean(endpoint && typeof token === 'string' && token.length >= 24 && !token.includes('*'));
    if (!signedChat && !runtimeReady) throw portableError('DEPLOYMENT_NOT_READY', '云端访问配置尚未就绪');
    const unverified = () => portableError('DEPLOYMENT_NOT_READY', '运行入口尚未确认当前冻结版本，请刷新部署状态后重试');
    if (current.plan.deploymentType === 'ManagedRuntime') {
      const signedClient = signedChat ? await serverClientPromise : null;
      if (signedChat && !signedClient) throw unverified();
      const identity = await inspectManagedDeployment({ remote, record: current, endpoint, token, fetchImpl, signedClient, signal, onVerified });
      if (!identity) throw unverified();
      return { agent, ...(publicRuntime && runtimeReady ? { endpoint, token } : {}), ...(signedChat ? { signedClient } : {}), ...identity };
    }
    const identityRequired = record.activeVersion || current.plan.image.runtimeIdentity === true;
    const identity = identityRequired ? await inspectDeploymentVersion({ fetchImpl, endpoint, token,
      plan: { ...current.plan, cloudAgentId: record.cloudAgentId }, versionId: deploymentVersionId(record) }) : null;
    if (identityRequired && !identity) throw unverified();
    const capabilities = Array.isArray(identity?.capabilities) ? identity.capabilities : [];
    const allowedPermissionModes = Array.isArray(identity?.allowedPermissionModes)
      ? identity.allowedPermissionModes.map(readExecutionMode).filter(Boolean) : [];
    return { agent, endpoint, token, executionPolicy: readExecutionPolicy(identity?.executionPolicy), capabilities,
      allowedPermissionModes,
      executionModeSwitching: capabilities.includes(CLOUD_EXECUTION_POLICY_CAPABILITY) && allowedPermissionModes.length > 1 };
  }
  async function projectRows(rows) {
    const items = [], warnings = [];
    for (const record of rows) {
      try { items.push(await project(record)); }
      catch { warnings.push(`部署 ${record.id} 的冻结版本不可读取，请在智能体详情的「部署记录」中核对`); }
    }
    return { items, warnings };
  }
  return { list: async () => projectRows(await records()), get, connect,
    // Restore display-only presets even after deletion or a credential switch.
    // Every new turn still passes connect() with the current credential scope.
    recover: async ({ agentId, includeDeleted = true } = {}) => projectRows((await store.list()).filter(row =>
      row.cloudAgentId && (!agentId || row.cloudAgentId === agentId) && (includeDeleted || row.state !== 'DELETED')
      && isStudioRuntimeType(row.plan.runtime))
      .flatMap(row => deploymentVersions(row).map(version => ({ ...row, activeVersion: version })))) };
}

/** Frozen cloud models need no desktop model credentials or local Codex login. */
export function createDeploymentModelAdapter({ agents, runtime, managedDefault = false }) {
  // KSXC describes the attachment before inference. The Server still checks
  // the caller's actual catalog on every request, including default selection.
  let catalog;
  const metadata = (provider, model, ksxc) => ({
    provider, id: model, name: model === MANAGED_CLOUD_MODEL ? '托管 Runtime 默认模型'
      : model === MANAGED_KSXC_MODEL ? 'KSXC 云端默认模型' : model,
    inputModalities: ksxc || model === MANAGED_KSXC_MODEL ? ['text', 'image'] : ['text'],
  });
  return Object.assign(Object.create(Object.getPrototypeOf(runtime)), runtime, {
    providerInfo(provider) { return { id: provider, name: '云端部署' }; },
    async listModels(provider) {
      const entries = new Map(), imageModels = new Set();
      for (const { deployment, spec } of (await (await agents()).list()).items) {
        for (const model of deployment.models || [deployment.model]) {
          if (!model) continue;
          if (spec?.runtime?.type === 'ksxc') imageModels.add(model);
          const origin = deployment.modelOrigins?.[model] ?? null;
          if (!entries.has(model)) entries.set(model, origin);
          else if (entries.get(model)?.id !== origin?.id) entries.set(model, null);
        }
      }
      if (managedDefault) {
        entries.set(MANAGED_CLOUD_MODEL, null);
        entries.set(MANAGED_KSXC_MODEL, null);
      }
      // Display metadata only. Refresh with each catalog read, never reopen
      // every frozen bundle during model resolution on a conversation turn.
      catalog = imageModels;
      return [...entries].map(([model, origin]) => ({
        ...metadata(provider, model, imageModels.has(model)), presentationProvider: origin ?? this.providerInfo(provider),
      }));
    },
    // A deleted deployment must still render historical messages. Admission and
    // each invocation separately verify its receipt and live remote identity.
    async resolveModel(provider, model) {
      if (model === MANAGED_CLOUD_MODEL || model === MANAGED_KSXC_MODEL) return metadata(provider, model);
      if (!catalog) await this.listModels(provider).catch(() => {});
      return metadata(provider, model, catalog?.has(model));
    },
  });
}
