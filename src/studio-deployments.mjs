/** Node orchestration for Studio-owned ManagedRuntime deployments. */
import { ksxcAgentPreference } from './host/services/ksxc.mjs';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { stringify } from 'yaml';
import { createDeploymentStore, deploymentIdForRequest } from './deployment-store.mjs';
import { createDeploymentImages } from './deployment-images.mjs';
import { createKs3BundleStore, ks3BundleEndpoint, planKs3BundleUpload } from './ks3-bundle-store.mjs';
import { createContainerDeploymentEnvironment } from './container-deployment-env.mjs';
import { resolveDeploymentCredentials, PLATFORM_CREDENTIAL_NAMES } from './deployment-credentials.mjs';
import { verifyPortableBundle } from './portable-bundle.mjs';
import { mcpDeploymentCredentialName, portableError, sha256 } from './portable-resources.mjs';
import { resolveMcpConnection } from './local-resource-adapters.mjs';
import { managedRuntimeModelConfig } from './managed-runtime-model.mjs';
import { createDeploymentAgents } from './deployment-agents.mjs';
import { currentDeployment, pendingRollout, publicDeployment as publicRecord, verifyDeploymentRemote, verifyDeploymentIdentity,
  probeDeploymentVersion, deploymentVersionId, managedDeclaration, readyManagedDeployment, cloudAgentGone, CLOUD_AGENT_GONE_FAILURE } from './deployment-versions.mjs';
import { createDeploymentRollouts } from './deployment-rollouts.mjs';
import { createDeploymentVerification } from './deployment-verification.mjs';
import { storageSize, deploymentStorage, admitDeploymentStorage, verifyDeploymentStorage } from './deployment-storage.mjs';
import { validManagedMcpCredential, validateManagedResources } from './managed-resource-contract.mjs';
import { KSXC_CLOUD_WPS_AUTH, KSXC_ENV_AUTH, ksxcAuthEnvironment } from './ksxc-auth-env.mjs';
import { validateKsxcCloudWpsModel, validateKsxcEnvironmentModel } from './host/services/ksxc-auth-env.mjs';
import { exportReleaseDefinition, readRecoverableDraft, readReleaseRecoverableDraft, restoredRelease, restoreSourceUnavailable } from './agent-draft-recovery.mjs';
import { loadCloudReleaseHistory } from './host/services/studio-release-history.mjs';

const cloudId = value => /^ar-(?!local-)[A-Za-z0-9-]+$/.test(value || '');
const rollbackReleaseId = value => typeof value === 'string' && /^[A-Za-z0-9-]{1,36}$/.test(value);
const candidateAttempt = record => record?.plan.formalCandidateAttempt ?? 0;
const candidateRetryUnavailable = () => portableError('DEPLOYMENT_CANDIDATE_RETRY_UNAVAILABLE',
  '无法确认该失败候选尚未发出创建请求，或已有新的部署尝试，请刷新并核对部署记录');
const rollbackUnavailable = () => portableError('DEPLOYMENT_ROLLBACK_SOURCE_UNAVAILABLE', '无法核对所选历史发布的冻结定义与云端范围');
const untrustedTls = error => [error, error?.cause, error?.cause?.cause].some(value => /^(?:CERT_|ERR_TLS_|UNABLE_TO_(?:GET|VERIFY)_|SELF_SIGNED_CERT|DEPTH_ZERO_SELF_SIGNED_CERT)/.test(value?.code || ''));
// Status polling is a read path. A dropped connection, DNS hiccup or 5xx from
// the platform must not be surfaced as a failed deployment write: the record
// keeps its state and the next poll reconciles. Transport signatures (and bare
// fetch rejections without a code) are retried silently; coded business errors
// still surface.
const transientRefreshError = error => {
  const markers = [error, error?.cause, error?.cause?.cause]
    .flatMap(value => [value?.code, value?.name].filter(marker => typeof marker === 'string' && marker));
  const status = Number(error?.status || error?.cause?.status || 0);
  if (status >= 500 || status === 429) return true;
  // A fetch rejection (TypeError: fetch failed) usually has no error code.
  return !markers.length || markers.some(marker => /^(?:TypeError|AbortError|FetchError|E(?:CONN|TIMEDOUT|AI_AGAIN|NETUNREACH|NOTFOUND|NAME|PIPE|CONNRESET|HOSTUNREACH|ADDRNOTAVAIL)|UND_ERR_|ABORT_ERR|ERR_(?:NETWORK|TLS))/i.test(marker));
};
const failure = error => ({ code: untrustedTls(error) ? 'DEPLOYMENT_TLS_UNTRUSTED' : /^[A-Z][A-Z0-9_]{2,80}$/.test(error?.code || '') ? error.code : 'DEPLOYMENT_FAILED',
  message: untrustedTls(error) ? '云端入口的 TLS 证书校验失败；请检查证书链，或为 Host 配置经核验的可信 CA 后刷新' : error?.code === 'DEPLOYMENT_STORAGE_MISMATCH' ? '云端存储与所选配置不符，暂不可对话；请核对实例配置' : '操作未完成，请查看部署状态并核对云端结果；不会自动重试云端写操作',
  ...(typeof error?.requestId === 'string' && /^[a-f0-9-]{36}$/.test(error.requestId) ? { requestId: error.requestId } : {}) });
const cloudRoute = values => [values.cloudServerUrl || 'https://aicp.api.ksyun.com', values.cloudRegion || 'cn-beijing-6', values.cloudCustomSource || ''];
const credentialScope = values => sha256(JSON.stringify([...cloudRoute(values), values.cloudAccessKey]));
function releaseDefinitionDigest(definition, buildId) {
  try {
    return exportReleaseDefinition(definition, buildId).DefinitionSha256;
  } catch (error) {
    // An existing deployable Build can contain authoring-only data outside the
    // portable definition contract. It can still deploy without a release binding.
    if (['AGENT_RESTORE_SOURCE_UNAVAILABLE', 'AGENT_RESTORE_DEFINITION_UNSUPPORTED'].includes(error?.code)) return null;
    throw error;
  }
}

const shapeOf = input => {
  const cpu = input?.cpu ?? 2, memoryGiB = input?.memoryGiB ?? cpu * 2;
  if (![1, 2, 4, 8, 16].includes(cpu) || ![cpu * 2, cpu * 4, cpu * 8].includes(memoryGiB)) throw portableError('DEPLOYMENT_RESOURCE_INVALID', 'CPU 和内存比例须为 1:2、1:4 或 1:8');
  return { cpu, memoryGiB, replicas: 1, storageGiB: storageSize(input?.storageGiB) };
};
function endpointFor(detail, record) {
  const value = detail.Network?.PublicEndpoint || detail.QuickAccess?.PublicEndpoint;
  if (!value) return null;
  let url;
  try { url = new URL(value); } catch { throw portableError('DEPLOYMENT_ENDPOINT_INVALID', '云端返回了无效的运行地址'); }
  const suffix = record.plan.environment === 'pre-online' ? 'agent-pre.kspmas.ksyun.com' : 'agent.kspmas.ksyun.com';
  if (url.protocol !== 'https:' || url.hostname !== `${record.cloudAgentId}.${suffix}` || url.port || url.username || url.password || url.search || url.hash || url.pathname !== '/') throw portableError('DEPLOYMENT_ENDPOINT_INVALID', '云端运行地址与当前部署不匹配');
  return url.origin;
}

const managedResourceKinds = new Map([
  ['knowledge-base', 'knowledge_base'],
  ['memory-instance', 'memory'],
]);
const managedMcpHeaderNames = new Set(['accept', 'content-type', 'mcp-protocol-version', 'mcp-session-id']);

function resourceRef(resource) {
  if (!resource?.id) return null;
  return { id: String(resource.id), ...(resource.region ? { region: String(resource.region) } : {}) };
}

// A cloud Skill Center binding is resolved by the ManagedRuntime resource
// server. A local Skill has to travel in the Studio bundle so the Host can
// read its files without reaching back into the desktop. Unknown plugin
// kinds remain bundle-backed until their cloud delivery contract is explicit.
function managedBundleRequired(definition) {
  const bindings = definition?.spec?.bindings || definition?.bindings || {};
  if (Array.isArray(bindings.skills) && bindings.skills.length) return true;
  for (const plugin of bindings.plugins || []) {
    const kind = plugin?.config?.binding?.resource?.kind;
    if (kind && !['knowledge-base', 'memory-instance', 'skill-space'].includes(kind)) return true;
    if (!kind && plugin?.enabled !== false) return true;
  }
  return false;
}

async function managedManifestSnapshot(definition, models) {
  const bindings = definition?.spec?.bindings || definition?.bindings || {};
  const ids = [...new Set([bindings.modelProfileId, ...(bindings.modelProfileIds || [])].filter(Boolean).map(String))];
  const profiles = [];
  for (const id of definition.spec?.runtime?.type === 'ksxc' ? [] : ids) {
    const profile = await models?.profile?.(id);
    if (!profile) continue;
    profiles.push({ id, modelName: profile.modelName, default: profiles.length === 0 });
  }
  const remote = (bindings.plugins || [])
    .map(plugin => plugin?.config?.binding?.resource)
    .filter(resource => ['knowledge-base', 'memory-instance'].includes(resource?.kind));
  return { resources: { profiles, mcps: [], skills: [], remote } };
}

/**
 * Project a frozen Studio build into the ManagedRuntime declaration. Local
 * Skills remain in the optional KS3 bundle; Skill Center, platform resources
 * and direct MCP endpoints live in the manifest so the runtime has one
 * authoritative mapping.
 */
async function buildManagedRuntimeDelivery({ frozen, definition, manifest, runtime, image, adapters, credentials, env }) {
  const bindings = definition.spec?.bindings || definition.bindings || {};
  const resources = {};
  const componentConfig = {};
  const skillSpaces = [];
  for (const plugin of bindings.plugins || []) {
    const resource = plugin?.config?.binding?.resource;
    if (resource?.kind === 'skill-space') {
      const ref = resourceRef(resource);
      if (ref && !skillSpaces.some(item => item.id === ref.id)) skillSpaces.push(ref);
      continue;
    }
    const key = managedResourceKinds.get(resource?.kind);
    const ref = resourceRef(resource);
    if (!key || !ref) continue;
    resources[key] = ref;
    componentConfig[key === 'knowledge_base' ? 'KnowledgeBase' : 'Memory'] = { Id: ref.id };
  }
  if (skillSpaces.length) resources.skill_spaces = skillSpaces;

  const environment = new Map();
  const mcpServers = [];
  for (const binding of bindings.mcpServers || []) {
    const detail = await adapters.describeMcp(binding);
    if (detail.transport === 'stdio' || detail.command) {
      throw portableError('MANAGED_RUNTIME_MCP_LOCAL_UNSUPPORTED', 'ManagedRuntime 只接受可达的 MCP HTTP/SSE Endpoint，不能携带本地 MCP 进程');
    }
    const connection = await resolveMcpConnection(detail, credentials, env);
    const envRefs = {};
    for (const [header, value] of Object.entries(connection.headers || {})) {
      if (managedMcpHeaderNames.has(header.toLowerCase())) {
        if (Object.keys(detail.envRefs || {}).some(name => name.toLowerCase() === header.toLowerCase())) {
          throw portableError('MANAGED_RUNTIME_MCP_HEADER_INVALID', `MCP Header ${header} 由传输层管理，请更换凭证 Header`);
        }
        continue;
      }
      if (!validManagedMcpCredential(value)) throw portableError('MCP_CREDENTIAL_INVALID', `MCP Header ${header} 的凭证格式无效，请更新本地凭证后重新检查部署`);
      const envName = mcpDeploymentCredentialName(detail.resourceId, header);
      envRefs[header] = envName;
      const previous = environment.get(envName);
      if (previous && previous !== value) throw portableError('DEPLOYMENT_ENV_CONFLICT', '多个 MCP 绑定生成了冲突的凭证环境变量');
      environment.set(envName, value);
    }
    const endpoint = String(detail.endpoint || '').replace(/\/$/, '');
    if (!/^https?:\/\/[^/]+/.test(endpoint) || /[\\?#]/.test(endpoint)) throw portableError('MCP_ENDPOINT_UNAVAILABLE', 'ManagedRuntime MCP 没有可用的 HTTP Endpoint');
    mcpServers.push({ id: String(detail.resourceId), endpoint,
      transport: detail.transport === 'sse' ? 'sse' : 'http',
      ...(Object.keys(envRefs).length ? { env_refs: envRefs } : {}) });
  }
  if (mcpServers.length) resources.mcp_servers = mcpServers;
  try { validateManagedResources(resources); }
  catch { throw portableError('MANAGED_RESOURCE_INVALID', '云部署资源配置无效，请检查 MCP 地址、Header 名称及资源数量（每个 MCP 最多 16 个 Header）'); }

  const primaryProfile = manifest.resources.profiles.find(profile => profile.default) || manifest.resources.profiles[0];
  const modelName = runtime === 'ksxc' ? ksxcAgentPreference(frozen.spec) : primaryProfile?.modelName;
  if (!modelName) throw portableError('MANAGED_RUNTIME_MODEL_INVALID', 'ManagedRuntime 运行包缺少默认模型');
  const declaration = {
    artifact_type: 'ManagedRuntime', framework: runtime,
    name: frozen.metadata.name || frozen.metadata.id,
    ...(frozen.metadata.description ? { description: frozen.metadata.description } : {}),
    runtime: { name: runtime, version: image.version },
    model: modelName,
    prompt: frozen.spec?.instructions?.system || 'You are a helpful assistant.',
    ...(Object.keys(resources).length ? { resources } : {}),
  };
  return {
    manifest: stringify(declaration, { sortMapEntries: true, lineWidth: 10_000 }),
    modelConfig: runtime === 'ksxc' ? { Mode: 'ksxc', Model: modelName } : managedRuntimeModelConfig(modelName),
    componentConfig: Object.keys(componentConfig).length ? componentConfig : undefined,
    environment: [...environment.entries()].map(([Key, Value]) => ({ Key, Value, IsSensitive: true })),
    resourceCounts: { models: manifest.resources.profiles.length, mcps: mcpServers.length, skills: manifest.resources.skills.length, remote: manifest.resources.remote.length },
  };
}

export function createStudioDeployments({ storeDir, build, portableBundles, models, adapters, credentials, configuration,
  client, operations, fetchImpl = fetch, env = process.env, storageFactory = createKs3BundleStore, ksxcAuthDrafts, serverClientPromise, agentStorePromise }) {
  const previewKey = randomBytes(32);
  const store = createDeploymentStore({ storeDir }), images = createDeploymentImages({ client, configuration });
  const active = new Map(), locks = new Map(), admitting = new Map();
  function exclusive(id, work) {
    const next = (locks.get(id) || Promise.resolve()).then(work, work), settled = next.catch(() => {});
    locks.set(id, settled);
    void settled.then(() => { if (locks.get(id) === settled) locks.delete(id); });
    return next;
  }
  async function localReleaseSource(agentId) {
    const agent = await (await agentStorePromise)?.get(agentId);
    return agent?.metadata?.id === agentId ? restoredRelease(agent) : null;
  }
  async function confirmsRestoredRelease(source, agentId, logicalAgentId, scope, history, signal) {
    if (source?.cloudAgentId !== logicalAgentId || source.environment !== scope.environment
      || source.authorityScope !== scope.authorityScope || !Number.isSafeInteger(source.releaseGeneration)
      || source.releaseGeneration < 1 || source.releaseGeneration > history.generation) return false;
    const effective = history.releases.find(row => row.id === history.effectiveReleaseId);
    if (!effective) return false;
    const restored = history.releases.find(row => row.generation === source.releaseGeneration);
    if (restored && (restored.status !== 'applied' || restored.id !== source.releaseId || restored.buildId !== source.buildId
      || restored.candidate.agentId !== source.candidateAgentId || restored.candidate.runtimeId !== source.runtimeId
      || restored.candidate.versionId !== source.cloudVersionId || restored.candidate.manifestSha256 !== source.manifestSha256)) return false;
    const head = await readActiveReleaseDraft(logicalAgentId, scope, signal);
    return head.definition.metadata.id === agentId && head.source.releaseId === effective.id
      && head.source.releaseGeneration === history.generation && head.source.buildId === effective.buildId
      && head.source.candidateAgentId === effective.candidate.agentId && head.source.runtimeId === effective.candidate.runtimeId
      && head.source.cloudVersionId === effective.candidate.versionId && head.source.manifestSha256 === effective.candidate.manifestSha256
      && (source.releaseGeneration !== history.generation || (source.definitionSha256 === head.source.definitionSha256
        && source.revision === head.source.revision));
  }
  async function confirmsRestoredReleaseParent({ agentId, logicalAgentId, scope, history }, signal) {
    return confirmsRestoredRelease(await localReleaseSource(agentId), agentId, logicalAgentId, scope, history, signal);
  }
  async function canRetryBeforeCreate(record) {
    return Boolean(record?.plan.formalReleaseLogicalAgentId && record.state === 'FAILED' && !record.cloudAgentId
      && await store.canFenceCreate(record.id));
  }
  async function deploymentRecordView(record) {
    const retryable = await canRetryBeforeCreate(record).catch(() => false);
    return { ...publicRecord(record), ...(retryable ? { canRetryBeforeCreate: true } : {}) };
  }
  async function formalCandidateScope(logicalAgentId, plan, inspectedRollback) {
    if (!cloudId(logicalAgentId) || plan.deploymentType !== 'ManagedRuntime' || plan.runtime !== 'dsh-native' || !plan.authoringDefinitionSha256) {
      throw portableError('DEPLOYMENT_CANDIDATE_INVALID', '候选部署需要可发布的 Native DSH 冻结构建');
    }
    const records = await store.list();
    const sameOwner = record => record.plan.agentId === plan.agentId && record.plan.credentialScope === plan.credentialScope
      && record.plan.identity?.accountId === plan.identity.accountId && record.plan.identity?.userUuid === plan.identity.userUuid;
    const roots = records.filter(record => record.plan.credentialScope === plan.credentialScope
      && record.cloudAgentId === logicalAgentId && record.state !== 'DELETED' && !record.plan.formalReleaseLogicalAgentId);
    const receipt = roots.length === 1 && sameOwner(roots[0]) && roots[0].plan.environment === plan.environment
      && roots[0].plan.deploymentType === 'ManagedRuntime' && roots[0].plan.runtime === 'dsh-native';
    const source = roots.length ? null : await localReleaseSource(plan.agentId);
    const scopeChanged = () => portableError('DEPLOYMENT_CANDIDATE_SCOPE_CHANGED', '所选线上 Agent 与当前草稿或账号不一致');
    if (!plan.rollbackToReleaseId && !receipt && source?.cloudAgentId !== logicalAgentId) throw scopeChanged();
    let history, scope;
    try {
      scope = await workbenchReleaseScope(undefined, { forceRefresh: true });
      history = await loadCloudReleaseHistory(client, { workbenchScope }, logicalAgentId, undefined, scope);
    }
    catch { throw portableError('DEPLOYMENT_CANDIDATE_ROUTE_UNAVAILABLE', '暂无法核对所选 Agent 的正式发布状态'); }
    if (scope.credentialScope !== plan.credentialScope || scope.accountId !== plan.identity.accountId || scope.userUuid !== plan.identity.userUuid) {
      throw scopeChanged();
    }
    if (history.environment !== plan.environment || history.routeSubmissionEnabled !== true || !history.effectiveReleaseId || history.pendingReleaseId) {
      throw portableError('DEPLOYMENT_CANDIDATE_ROUTE_UNAVAILABLE', '请先确认线上发布已生效，且当前没有待切流的发布');
    }
    if (plan.rollbackToReleaseId) {
      const rollback = inspectedRollback ?? await rollbackSource({ cloudAgentId: logicalAgentId, releaseId: plan.rollbackToReleaseId }, scope);
      if (!rollbackMatchesBuild(rollback, plan) || rollback.runtimeImageDigest !== plan.image.digest
        || rollback.source.manifestSha256 !== plan.rollbackManifestSha256 || rollback.effectiveReleaseId !== history.effectiveReleaseId
        || rollback.effectiveGeneration !== history.generation) throw rollbackUnavailable();
      requireRollbackChange(rollback, history);
    } else if (!receipt && !await confirmsRestoredRelease(source, plan.agentId, logicalAgentId, scope, history).catch(() => false)) throw scopeChanged();
    const lineage = records.filter(record => sameOwner(record)
      && record.plan.formalReleaseLogicalAgentId === logicalAgentId && record.plan.buildId === plan.buildId
      && record.plan.rollbackToReleaseId === plan.rollbackToReleaseId
      && record.plan.formalReleaseBaseId === history.effectiveReleaseId);
    const latest = lineage.sort((a, b) => candidateAttempt(b) - candidateAttempt(a))[0];
    const scopeFields = { formalReleaseLogicalAgentId: logicalAgentId, formalReleaseBaseId: history.effectiveReleaseId };
    if (plan.retryDeploymentId) {
      const prior = lineage.find(record => record.id === plan.retryDeploymentId);
      if (!await canRetryBeforeCreate(prior)
        || (latest !== prior && (latest?.plan.retryDeploymentId !== prior.id || candidateAttempt(latest) !== candidateAttempt(prior) + 1))) {
        throw candidateRetryUnavailable();
      }
      return { ...scopeFields, formalCandidateAttempt: candidateAttempt(prior) + 1, retryDeploymentId: prior.id };
    }
    return { ...scopeFields, formalCandidateAttempt: candidateAttempt(latest) + Number(latest?.state === 'DELETED'),
      ...(latest?.state !== 'DELETED' && latest?.plan.retryDeploymentId ? { retryDeploymentId: latest.plan.retryDeploymentId } : {}) };
  }
  async function assemble(input, prepareBundle = false, { creating = false, declarativeOnly = false } = {}) {
    const agentId = String(input?.agentId || ''), buildId = String(input?.buildId || '');
    const deploymentType = String(input?.deploymentType || env.AGENTKIT_STUDIO_DEPLOYMENT_TYPE || 'Container');
    if (!['ManagedRuntime', 'Container'].includes(deploymentType)) throw portableError('DEPLOYMENT_TYPE_INVALID', 'Studio 云端部署类型无效');
    const managed = deploymentType === 'ManagedRuntime';
    const frozen = await build.resolve(agentId, buildId);
    if (!/^ar-local-[a-f0-9]{16}$/.test(agentId) || frozen.metadata.local === false) throw portableError('DEPLOYMENT_AGENT_UNSUPPORTED', '仅支持本地创建的 Agent Build 部署');
    const restored = creating ? await localReleaseSource(agentId) : null;
    if (restored && input.formalReleaseLogicalAgentId !== restored.cloudAgentId) {
      throw portableError('DEPLOYMENT_CANDIDATE_SCOPE_CHANGED', '已恢复的线上 Agent 需要在正式发布流程创建独立候选，请重新核对发布目标');
    }
    const runtime = frozen.spec.runtime.type;
    let rollback;
    if (input.rollbackToReleaseId !== undefined) {
      if (!creating || !managed || runtime !== 'dsh-native') throw rollbackUnavailable();
      const scope = await workbenchReleaseScope(undefined, { forceRefresh: true });
      rollback = await rollbackSource({ cloudAgentId: input.formalReleaseLogicalAgentId, releaseId: input.rollbackToReleaseId }, scope);
      if (!rollbackMatchesBuild(rollback, { agentId, buildId, authoringDefinitionSha256: releaseDefinitionDigest(frozen, buildId) })) throw rollbackUnavailable();
    }
    const bundleRequired = !managed || managedBundleRequired(frozen);
    if (declarativeOnly && bundleRequired) throw portableError('DEPLOYMENT_UPDATE_BUNDLED_UNSUPPORTED', '当前托管实例升级仅支持声明式定义，含运行包的冻结版本暂不能原地升级');
    if (runtime === 'ksxc' && (!managed || bundleRequired)) {
      throw portableError('KSXC_DEPLOYMENT_UNSUPPORTED', 'KSXC 仅支持声明式托管部署，请移除需打包本地文件的绑定。');
    }
    let bundleId = null, zip = null, manifest, definition;
    if (bundleRequired) {
      bundleId = prepareBundle ? (await portableBundles.prepare(agentId, buildId)).bundleId : input.bundleId;
      zip = Buffer.from((await portableBundles.download(agentId, buildId, bundleId)).base64, 'base64');
      ({ manifest, definition } = verifyPortableBundle(zip));
    } else {
      definition = frozen;
      manifest = await managedManifestSnapshot(frozen, models);
    }
    const { catalog, image } = rollback ? await rollbackImage(runtime, rollback.runtimeImageDigest) : await images.resolve(runtime, input.releaseId);
    const identity = await client.inspectIdentity(), { values } = await configuration.resolve();
    if (identity.kind !== 'subaccount') throw portableError('CLOUD_SUBACCOUNT_REQUIRED', '部署需要已核验的子账号 AK/SK，请在设置中更新云端凭证；不会使用主账号创建资源');
    // Match AgentEngine's account-scoped storage rule, using IAM-verified
    // ownership and the catalog's physical region (never the pre-online alias).
    const defaultBucket = /^[0-9]{1,20}$/.test(identity.accountId || '')
      ? `agentengine-${identity.accountId}-${catalog.region}` : '';
    // Server-side ManagedRuntime admission can prove ownership only for the
    // account default bucket; keep the portable artifact on that immutable path.
    const bucket = bundleRequired ? (managed ? defaultBucket : (values.cloudBucket || defaultBucket)) : null;
    if (bundleRequired && !bucket) throw portableError('KS3_BUCKET_REQUIRED', '无法确定账号默认存储桶，请核验云端身份或在高级设置中指定 KS3 Bucket');
    const resources = shapeOf(input.resources);
    admitDeploymentStorage(resources, catalog, runtime);
    // Validate storage and environment before the user commits to a billable create.
    const bundleUploadId = managed && bundleRequired ? String(input?.bundleUploadId || randomUUID()) : null;
    const source = bundleRequired
      ? planKs3BundleUpload(zip, { endpoint: ks3BundleEndpoint(catalog.region), bucket, uploadId: bundleUploadId || randomUUID() })
      : null;
    const managedDelivery = managed
      ? await buildManagedRuntimeDelivery({ frozen, definition, manifest, runtime, image, adapters, credentials, env })
      : null;
    const authoringDefinitionSha256 = managed && runtime === 'dsh-native' ? releaseDefinitionDigest(frozen, buildId) : null;
    const resolved = managed ? null : await resolveDeploymentCredentials({ zip, models, adapters, credentials, configuration, env });
    if (!managed) createContainerDeploymentEnvironment({ zip, expectedSha256: source.sha256, runtimeToken: randomBytes(32).toString('hex'), credentials: resolved, bundleSource: source });
    const plan = { agentId, agentName: frozen.metadata.name || agentId, buildId, bundleId, bundleSha256: zip ? sha256(zip) : null,
      revision: frozen.metadata.revision, runtime, image, catalogRevision: catalog.revision, region: catalog.region, environment: catalog.environment,
      deploymentType, ...(managed ? { bundleUploadId } : {}), runtimeVersion: image.version, managedManifest: managedDelivery?.manifest || null,
      managedManifestSha256: managedDelivery?.manifest ? sha256(managedDelivery.manifest) : null,
      ...(authoringDefinitionSha256 ? { authoringDefinitionSha256 } : {}),
      managedModelConfig: managedDelivery?.modelConfig || null, managedComponentConfig: managedDelivery?.componentConfig || null,
      bundleArtifact: managed && bundleRequired ? {
        Format: 'agentkit.ks3-bundle/v1', Bucket: source.bucket, ObjectKey: source.objectKey, Region: catalog.region,
        SHA256: source.sha256, Bytes: source.bytes, AgentId: source.agentId, BuildId: source.buildId, BundleId: source.bundleId,
      } : null,
      resources, bucket: source?.bucket || null, storageEndpoint: source?.endpoint || null, credentialScope: credentialScope(values),
      identity: { kind: identity.kind, accountId: identity.accountId, userUuid: identity.userUuid, userName: identity.userName },
      resourceCounts: managedDelivery?.resourceCounts || { models: manifest.resources.profiles.length, mcps: manifest.resources.mcps.length, skills: manifest.resources.skills.length, remote: manifest.resources.remote.length },
      bundleRequired, ...(rollback && { rollbackToReleaseId: rollback.source.releaseId, rollbackManifestSha256: rollback.source.manifestSha256 }) };
    if (input.retryDeploymentId !== undefined) {
      if (typeof input.retryDeploymentId !== 'string' || !/^dep_[a-f0-9]{32}$/.test(input.retryDeploymentId)
        || input.formalReleaseLogicalAgentId === undefined) throw candidateRetryUnavailable();
      plan.retryDeploymentId = input.retryDeploymentId;
    }
    if (input.formalReleaseLogicalAgentId !== undefined) {
      if (!creating) throw portableError('DEPLOYMENT_CANDIDATE_INVALID', '候选发布需要独立部署');
      Object.assign(plan, await formalCandidateScope(input.formalReleaseLogicalAgentId, plan, rollback));
    }
    let ksxcEnvironment = [], ksxcDraft;
    if (creating && runtime === 'ksxc') {
      if (input.ksxcCredentials !== undefined || frozen.spec.runtime.authMode === KSXC_ENV_AUTH) {
        ksxcDraft = ksxcAuthDrafts?.get(agentId);
        ksxcEnvironment = input.ksxcCredentials === undefined && ksxcDraft
          ? ksxcDraft : ksxcAuthEnvironment(input.ksxcCredentials);
        if (prepareBundle) await validateKsxcEnvironmentModel(await serverClientPromise, ksxcEnvironment, ksxcAgentPreference(frozen.spec));
      } else if (serverClientPromise) {
        const server = await serverClientPromise;
        const connection = await server.action('GetKsxcConnection').catch(error => {
          if (error?.code === 'SERVER_ACTION_NOT_REGISTERED') return null;
          throw error;
        });
        if (connection?.data?.AgentLinkSupported === true) {
          if (connection.data.Status !== 'connected') throw portableError('KSXC_WPS_CONNECTION_REQUIRED', '请先在「设置 → KSXC → 托管 Agent」登录 WPS 企业账号。');
          if (prepareBundle) await validateKsxcCloudWpsModel(server, ksxcAgentPreference(frozen.spec));
          plan.ksxcWpsLink = true;
        }
      }
      if (!plan.ksxcWpsLink && !ksxcEnvironment.length && frozen.spec.runtime.authMode === KSXC_CLOUD_WPS_AUTH) {
        throw portableError('KSXC_WPS_LINK_UNAVAILABLE', '当前云端环境尚未开放 Agent 的 WPS 授权。');
      }
    }
    const managedEnvironment = [...(managedDelivery?.environment || []), ...ksxcEnvironment];
    // Bind confirmation to the credentials inspected by this Host without
    // putting their values or an unkeyed digest on disk or in the Renderer.
    const fingerprint = managed ? createHmac('sha256', previewKey).update(JSON.stringify([plan, managedEnvironment])).digest('hex')
      : sha256(JSON.stringify(plan));
    return { plan, zip, resolved, managedEnvironment, values, fingerprint, ksxcDraft };
  }
  async function prepare(input) {
    await store.preflight();
    const { plan, fingerprint } = await assemble(input, true, { creating: true });
    const { credentialScope: _, bucket, storageEndpoint, authoringDefinitionSha256, formalCandidateAttempt, ...preview } = plan;
    return { ...preview, previewId: fingerprint, releaseId: plan.image.id,
      warnings: [...plan.image.notices,
        '单副本按所选规格创建；费用以平台实际计费为准', plan.resources.storageGiB
          ? `持久化存储 ${plan.resources.storageGiB} GiB；按天计费，删除实例前请备份需要保留的历史`
          : '使用临时存储，实例重建会丢失对话历史'] };
  }
  async function owned(id) {
    const record = await store.get(id);
    if (!record) throw portableError('DEPLOYMENT_NOT_FOUND', '部署记录不存在');
    const { values } = await configuration.resolve();
    if (credentialScope(values) !== record.plan.credentialScope) throw portableError('DEPLOYMENT_ACCOUNT_CHANGED', '当前云端凭证或环境与部署记录不同，请切回原配置后管理');
    return record;
  }
  async function detail(record, { repair = false } = {}) {
    if (!cloudId(record.cloudAgentId)) throw portableError('DEPLOYMENT_CREATE_UNCONFIRMED', '创建结果尚未确认，请先核对云端记录');
    const result = (await client.forAgent(record.cloudAgentId).get({ IncludeApiKey: true })).data;
    try { verifyDeploymentRemote(result, currentDeployment(record)); }
    catch (error) {
      if (pendingRollout(record)) {
        try { verifyDeploymentRemote(result, { ...record, plan: record.rollout.plan }); return result; }
        catch (rolloutError) { if (!repair || !record.rollout.repair) throw rolloutError; }
      }
      // The update preview and its rollout are the only paths that may write a
      // drifted declaration back onto the cloud Agent. Without this branch a
      // receipt parked in ACTION_REQUIRED answers "用所选版本修复" with the very
      // mismatch it exists to repair, so the deployment stays unmanageable until
      // the operator deletes it. Identity is still proven against the cloud Agent.
      if (repair && (record.state === 'ACTION_REQUIRED' || record.rollout?.repair === true) && error?.code === 'DEPLOYMENT_PROVENANCE_MISMATCH') {
        verifyDeploymentIdentity(result, record);
        return result;
      }
      throw error;
    }
    return result;
  }
  /**
   * Read the cloud record and retire the local receipt when the Agent is gone.
   * Read-only surfaces (logs, access repair, update preview) must not answer a
   * raw `GetAgent 请求失败（404）`: the operator needs the recoverable meaning.
   */
  async function remoteOrRetire(record) {
    try { return await detail(record); }
    catch (error) {
      if (!cloudAgentGone(error)) throw error;
      await store.update(record.id, { state: 'DELETED', failure: null, lastCheckedAt: new Date().toISOString() });
      throw portableError('DEPLOYMENT_CLOUD_DELETED', CLOUD_AGENT_GONE_FAILURE.message);
    }
  }
  async function advance(record, prepared) {
    if ((await store.get(record.id))?.state !== 'PREPARED') return;
    try {
      const identity = await client.inspectIdentity({ forceRefresh: true });
      if (identity.kind !== 'subaccount' || identity.userUuid !== record.plan.identity.userUuid || identity.accountId !== record.plan.identity.accountId) {
        throw portableError('CLOUD_SUBACCOUNT_REQUIRED', '部署身份已变化，请重新核验子账号后提交');
      }
      if (record.plan.formalReleaseLogicalAgentId) {
        const current = await formalCandidateScope(record.plan.formalReleaseLogicalAgentId, record.plan);
        if (current.formalReleaseBaseId !== record.plan.formalReleaseBaseId || current.formalCandidateAttempt !== record.plan.formalCandidateAttempt) {
          throw portableError('DEPLOYMENT_CANDIDATE_SCOPE_CHANGED', '当前生效发布已变化，请重新核对后创建候选版本');
        }
      }
      let source = null;
      if (record.plan.bundleRequired) {
        if (!await store.claim(record.id, 'upload')) return;
        source = planKs3BundleUpload(prepared.zip, { endpoint: record.plan.storageEndpoint, bucket: record.plan.bucket, uploadId: record.plan.deploymentType === 'ManagedRuntime' ? record.plan.bundleUploadId : randomUUID() });
        await store.update(record.id, { state: 'UPLOADING', source });
        const storage = storageFactory({ accessKey: prepared.values.cloudAccessKey, secretKey: prepared.values.cloudSecretKey, sessionToken: prepared.values.cloudSessionToken, fetchImpl });
        await storage.upload(prepared.zip, source);
        await store.update(record.id, { state: 'UPLOADED' });
      }
      const { values } = await configuration.resolve();
      if (credentialScope(values) !== record.plan.credentialScope) throw portableError('DEPLOYMENT_ACCOUNT_CHANGED', '云端配置已变化，已停止创建');
      const { image, resources, runtime, name, deploymentType } = record.plan;
      const environment = deploymentType === 'ManagedRuntime'
        ? prepared.managedEnvironment
        : createContainerDeploymentEnvironment({ zip: prepared.zip, expectedSha256: source.sha256,
          runtimeToken: randomBytes(32).toString('hex'), credentials: prepared.resolved, bundleSource: source })
          .filter(item => !PLATFORM_CREDENTIAL_NAMES.has(item.Key));
      if (!await store.claim(record.id, 'create')) return;
      await store.update(record.id, { state: 'CREATING' });
      const result = await client.createAgent(deploymentType === 'ManagedRuntime' ? {
        Name: name, Description: `AgentKit Studio ${record.id}`, Framework: runtime,
        Region: record.plan.region, DeploymentType: 'ManagedRuntime',
        ManagedRuntimeConfig: { Manifest: record.plan.managedManifest, RuntimeName: runtime, RuntimeVersion: record.plan.runtimeVersion,
          ...(record.plan.rollbackManifestSha256 ? { ManifestSHA256: record.plan.rollbackManifestSha256 } : {}),
          ...(record.plan.authoringDefinitionSha256
            ? { AuthoringBuildId: record.plan.buildId, AuthoringDefinitionSha256: record.plan.authoringDefinitionSha256 } : {}),
          ...(record.plan.bundleArtifact ? { StudioBundleArtifact: record.plan.bundleArtifact } : {}) },
        ...(record.plan.managedModelConfig ? { ModelConfig: record.plan.managedModelConfig } : {}),
        ...(record.plan.managedComponentConfig ? { ComponentConfig: record.plan.managedComponentConfig } : {}),
        ...(record.plan.ksxcWpsLink ? { KsxcWpsLink: { Action: 'link' } } : {}),
        Resource: { Cpu: resources.cpu, Memory: resources.memoryGiB }, Scaling: { MinReplicas: 1, MaxReplicas: 1, QpsPerInstance: 10 },
        ...(deploymentStorage(resources) ? { Storage: deploymentStorage(resources) } : {}),
        Network: { EnablePublicAccess: true, EnableVpcAccess: false }, Access: { AuthType: 'ApiKey', IsPrivate: true },
        Advanced: { IsPrivate: true, EnableObservability: true, Tags: ['agentkit-studio', 'managed-runtime'], EnvironmentVariables: environment }, AutoPay: true,
      } : {
        Name: name, Description: `AgentKit Studio ${record.id}`, Framework: runtime === 'codex' ? 'codex' : 'harness',
        Region: record.plan.region, DeploymentType: 'Container',
        ContainerConfig: { ImageType: 'Personal', NameSpace: image.namespace, ImageRepo: image.repository, ImageVersion: image.version,
          ImageAddr: image.image, Visibility: 'public', RequireCredential: false, Port: image.port },
        Resource: { Cpu: resources.cpu, Memory: resources.memoryGiB }, Scaling: { MinReplicas: 1, MaxReplicas: 1, QpsPerInstance: 10 },
        ...(deploymentStorage(resources) ? { Storage: deploymentStorage(resources) } : {}),
        Network: { EnablePublicAccess: true, EnableVpcAccess: false }, Access: { AuthType: 'ApiKey', IsPrivate: true },
        Advanced: { IsPrivate: true, EnableObservability: true, Tags: ['agentkit-studio'], EnvironmentVariables: environment }, AutoPay: true,
      }, { requestId: record.requestId });
      if (!cloudId(result.data?.AgentId)) throw portableError('DEPLOYMENT_CREATE_UNCONFIRMED', '平台未返回有效 AgentId，请核对创建结果');
      // Remove the draft superseded by this deployment, preserving a concurrent edit.
      if (prepared.ksxcDraft && ksxcAuthDrafts.get(record.plan.agentId) === prepared.ksxcDraft) ksxcAuthDrafts.delete(record.plan.agentId);
      await store.update(record.id, { cloudAgentId: result.data.AgentId, state: 'PROVISIONING' });
      await refresh(record.id);
    } catch (error) {
      const latest = await store.get(record.id);
      const state = latest.state === 'CREATING' ? 'CREATE_UNKNOWN' : latest.cloudAgentId ? 'ACTION_REQUIRED' : latest.state === 'UPLOADING' ? 'UPLOAD_UNKNOWN' : 'FAILED';
      await store.update(record.id, { state, failure: failure(error) });
      throw portableError(failure(error).code, failure(error).message);
    }
    return { deploymentId: record.id, summary: record.id };
  }
  async function create(input) {
    const prepared = await assemble(input, false, { creating: true });
    if (input.previewId !== prepared.fingerprint) throw portableError('DEPLOYMENT_PREVIEW_STALE', '部署版本、身份或环境已变化，请重新检查后确认');
    if (prepared.plan.retryDeploymentId && !await store.fenceCreateForRetry(prepared.plan.retryDeploymentId)) throw candidateRetryUnavailable();
    const { formalReleaseLogicalAgentId, formalReleaseBaseId, formalCandidateAttempt, credentialScope, agentId, buildId, rollbackToReleaseId } = prepared.plan;
    const requestKey = formalReleaseLogicalAgentId
      ? 'studio-candidate-' + sha256(JSON.stringify([credentialScope, agentId, buildId, formalReleaseLogicalAgentId,
        formalReleaseBaseId, formalCandidateAttempt, ...(rollbackToReleaseId ? [rollbackToReleaseId] : [])]))
      : input.idempotencyKey;
    const nameSuffix = sha256(String(requestKey || '')).slice(0, 12);
    const plan = { ...prepared.plan, name: `studio-${prepared.plan.runtime}-${nameSuffix}` };
    const id = deploymentIdForRequest(requestKey);
    admitting.set(id, (admitting.get(id) ?? 0) + 1);
    try {
      const { record, created } = await store.create(plan, requestKey);
      if (created || record.state === 'PREPARED') {
        await operations.submit({ kind: 'deployment', resourceId: plan.agentId, idempotencyKey: `deploy-${record.id}`, requestFingerprint: record.fingerprint,
          metadata: { deploymentId: record.id, agentName: plan.agentName, revision: plan.revision }, runner: () => advance(record, prepared) });
      }
      return deploymentRecordView(record);
    } finally {
      const remaining = admitting.get(id) - 1;
      if (remaining) admitting.set(id, remaining);
      else admitting.delete(id);
    }
  }
  async function refresh(id) {
    if (active.has(id)) return active.get(id);
    const work = exclusive(id, () => refreshState(id));
    active.set(id, work);
    try { return await work; } finally { active.delete(id); }
  }
  async function probeAccess(endpoint, key) {
    const response = await fetchImpl(`${endpoint}/v1/responses`, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ input: '' }), redirect: 'error', signal: AbortSignal.timeout(10000) });
    const code = (await response.json()).error?.code;
    return { ready: response.status === 400 && code === 'RESPONSES_SINGLE_USER_MESSAGE_REQUIRED',
      mismatch: response.status === 401 && code === 'RUNTIME_UNAUTHORIZED' };
  }
  async function refreshState(id) {
    let record = await owned(id);
    if (record.state === 'PREPARED' && admitting.has(id)) return deploymentRecordView(record);
    if (!record.cloudAgentId && ['PREPARED', 'UPLOADING', 'UPLOADED', 'CREATING'].includes(record.state)) {
      await operations.ready;
      const jobs = await operations.list({ kind: 'deployment', resourceId: record.plan.agentId });
      if (!jobs.some(job => job.metadata?.deploymentId === id && ['queued', 'running'].includes(job.status))) {
        // Re-read after the operation check: its runner may just have finished.
        record = await owned(id);
        if (!record.cloudAgentId && ['PREPARED', 'UPLOADING', 'UPLOADED', 'CREATING'].includes(record.state)) {
          const state = record.state === 'CREATING' ? 'CREATE_UNKNOWN' : record.state === 'UPLOADING' ? 'UPLOAD_UNKNOWN' : 'FAILED';
          return deploymentRecordView(await store.update(id, { state, failure: { code: 'DEPLOYMENT_CREATE_INTERRUPTED',
            message: '本机创建流程已中断，请在 Agent 发布页的「云端实例」核对部署状态' } }));
        }
      }
    }
    if (!record.cloudAgentId || record.state === 'DELETED') return deploymentRecordView(record);
    try {
      const remote = await detail(record), basic = remote.Basic;
      const common = { cloudStatus: String(basic.Status || ''), cloudPhase: String(basic.Phase || ''), readyReplicas: Number(basic.ReadyReplicas || 0), lastCheckedAt: new Date().toISOString(), failure: null };
      if (['FAILED', 'DELETED'].includes(basic.Status)) return publicRecord(await store.update(id, { ...common, state: basic.Status }));
      if (['DELETING', 'DELETE_UNKNOWN'].includes(record.state)) return publicRecord(await store.update(id, { ...common, failure: record.failure }));
      if (['RUNNING', 'UPDATING'].includes(basic.Status) && common.readyReplicas > 0) {
        try { verifyDeploymentStorage(remote, currentDeployment(record)); }
        catch (error) { return publicRecord(await store.update(id, { ...common, state: 'ACTION_REQUIRED', failure: failure(error) })); }
      }
      const rolloutState = await rollouts.refresh(record, remote, common);
      if (rolloutState) return publicRecord(rolloutState);
      if (record.plan.runtime === 'ksxc' && record.plan.deploymentType === 'ManagedRuntime') {
        const endpoint = endpointFor(remote, record);
        const receipt = ['RUNNING', 'UPDATING'].includes(basic.Status) && common.readyReplicas > 0
          && readyManagedDeployment(remote, currentDeployment(record).plan);
        const state = receipt ? (basic.Status === 'UPDATING' ? 'AVAILABLE_UPDATING' : 'READY') : 'STARTING';
        return publicRecord(await store.update(id, { ...common, ...(endpoint ? { endpoint } : {}), state, tokenBound: false, ...receipt }));
      }
      const key = remote.QuickAccess?.ApiKey;
      if (typeof key !== 'string' || key.length < 24 || key.includes('*')) return publicRecord(await store.update(id, { ...common, state: 'PROVISIONING' }));
      if (record.plan.deploymentType === 'ManagedRuntime') {
        const endpoint = endpointFor(remote, record);
        const next = { ...common, ...(endpoint ? { endpoint } : {}), state: 'STARTING', tokenBound: false };
        if (endpoint && ['RUNNING', 'UPDATING'].includes(basic.Status) && common.readyReplicas > 0) {
          const response = await fetchImpl(`${endpoint}/health`, { headers: { Authorization: `Bearer ${key}` }, redirect: 'error', signal: AbortSignal.timeout(10000) });
          const body = response.ok ? await response.json().catch(() => ({})) : {};
          const healthy = response.ok && ['ready', 'ok'].includes(body.status);
          if (healthy) {
            const probe = await probeAccess(endpoint, key);
            next.state = !probe.ready ? 'STARTING' : basic.Status === 'UPDATING' ? 'AVAILABLE_UPDATING' : 'READY';
            next.tokenBound = probe.ready;
          }
        }
        return publicRecord(await store.update(id, next));
      }
      const runtimeToken = remote.Advanced?.EnvironmentVariables?.find(item => item.Key === 'AGENTKIT_RUNTIME_TOKEN')?.Value;
      // Updating immediately after CreateAgentProduct can race with initial
      // provisioning. Wait until the first instance is actually running.
      if (runtimeToken !== key && basic.Status === 'RUNNING' && common.readyReplicas > 0 && await store.claim(id, 'token')) {
        await store.update(id, { ...common, state: 'CONFIGURING' });
        await client.forAgent(record.cloudAgentId).update({ EnvironmentVariablePatch: { Upsert: [{ Key: 'AGENTKIT_RUNTIME_TOKEN', Value: key, IsSensitive: true }] } });
        return publicRecord(await store.update(id, { state: 'TOKEN_PENDING' }));
      }
      const endpoint = endpointFor(remote, record);
      const next = { ...common, ...(endpoint ? { endpoint } : {}), state: 'STARTING', tokenBound: false };
      if (endpoint && ['RUNNING', 'UPDATING'].includes(basic.Status) && common.readyReplicas > 0) {
        const response = await fetchImpl(`${endpoint}/health`, { headers: { Authorization: `Bearer ${key}` }, redirect: 'error', signal: AbortSignal.timeout(10000) });
        // The gateway may answer /health itself with "ok". This is not runtime
        // readiness: the authenticated protocol probe below must also pass.
        const healthy = response.ok && ['ready', 'ok'].includes((await response.json()).status);
        if (healthy) {
          // GetAgent masks sensitive environment values. Prove token alignment
          // through runtime validation without starting a model run or session.
          const probe = await probeAccess(endpoint, key);
          // The Pod reports the platform-canonical digest it mounted, so the probe
          // must compare against the digest GetAgent froze, not Studio's serialization.
          const versionReady = !record.activeVersion || await probeDeploymentVersion({ fetchImpl, endpoint, token: key, plan: currentDeployment(record).plan,
            versionId: deploymentVersionId(record), manifestSha256: managedDeclaration(remote).runtime.ManifestSha256 });
          next.state = !probe.ready ? 'TOKEN_PENDING' : !versionReady ? 'STARTING' : basic.Status === 'UPDATING' ? 'AVAILABLE_UPDATING' : 'READY';
          next.tokenBound = probe.ready;
        }
      }
      return publicRecord(await store.update(id, next));
    } catch (error) {
      if (cloudAgentGone(error) && ['DELETING', 'DELETE_UNKNOWN'].includes(record.state)) return publicRecord(await store.update(id, { state: 'DELETED', failure: null }));
      // A DeleteAgent performed outside Studio (e.g. the cloud console) leaves this
      // binding stale: GetAgent keeps answering 404 forever. Surface that as DELETED
      // with an actionable failure so the UI can prompt a re-bind instead of showing
      // an unexplained 404. Records still being created are left alone: a 404 right
      // after creation is a provisioning race, not a deletion.
      const bindingStates = new Set(['READY', 'AVAILABLE', 'AVAILABLE_UPDATING', 'STARTING', 'TOKEN_PENDING',
        'CONFIGURING', 'ACTION_REQUIRED', 'UPDATING']);
      if (cloudAgentGone(error) && record.cloudAgentId && bindingStates.has(record.state) && !transientRefreshError(error)) {
        return publicRecord(await store.update(id, { state: 'DELETED', lastCheckedAt: new Date().toISOString(),
          failure: CLOUD_AGENT_GONE_FAILURE }));
      }
      const lastCheckedAt = new Date().toISOString();
      // Provenance is permanent until an operator reconciles the cloud Agent, so the
      // record must not stay in a transient state such as PROVISIONING: only READY,
      // STARTING and ACTION_REQUIRED may be updated, and the other two would strand
      // it behind a disabled "检查更新" for every runtime, not just KSXC.
      if (error?.code === 'DEPLOYMENT_PROVENANCE_MISMATCH') {
        return publicRecord(await store.update(id, { state: 'ACTION_REQUIRED', tokenBound: false, failure: failure(error), lastCheckedAt }));
      }
      // Polling failures are retried by the next health check; reporting them
      // as a deployment failure makes a successful create look broken.
      if (transientRefreshError(error)) return publicRecord(await store.update(id, { lastCheckedAt }));
      return publicRecord(await store.update(id, { failure: failure(error), lastCheckedAt }));
    }
  }
  async function repairAccess(id) {
    return exclusive(id, async () => {
      const record = await owned(id), remote = await remoteOrRetire(record), key = remote.QuickAccess?.ApiKey;
      if (record.plan.deploymentType === 'ManagedRuntime') throw portableError('DEPLOYMENT_ACCESS_REPAIR_UNAVAILABLE', 'ManagedRuntime 访问令牌由平台托管，无需在 Studio 内回写');
      if (record.state !== 'TOKEN_PENDING' || remote.Basic.Status !== 'RUNNING' || !(remote.Basic.ReadyReplicas > 0)
        || typeof key !== 'string' || key.length < 24 || key.includes('*')) {
        throw portableError('DEPLOYMENT_ACCESS_REPAIR_UNAVAILABLE', '请等待实例运行并确认访问配置状态后重试');
      }
      const endpoint = endpointFor(remote, record);
      if (!endpoint) throw portableError('DEPLOYMENT_ENDPOINT_INVALID', '运行地址尚未就绪');
      const probe = await probeAccess(endpoint, key);
      if (probe.ready) return refreshState(id);
      if (!probe.mismatch) throw portableError('DEPLOYMENT_ACCESS_REPAIR_UNAVAILABLE', '尚未确认是运行时令牌不匹配，请检查网络或平台状态');
      if (!await store.claim(id, 'token-repair')) throw portableError('DEPLOYMENT_ACCESS_REPAIR_PENDING', '访问配置修复已提交，请刷新状态核对结果，不重复提交');
      await store.update(id, { state: 'CONFIGURING' });
      try {
        await client.forAgent(record.cloudAgentId).update({ EnvironmentVariablePatch: { Upsert: [{ Key: 'AGENTKIT_RUNTIME_TOKEN', Value: key, IsSensitive: true }] } });
        return publicRecord(await store.update(id, { state: 'TOKEN_PENDING', failure: null }));
      } catch (error) {
        return publicRecord(await store.update(id, { state: 'TOKEN_PENDING', failure: failure(error) }));
      }
    });
  }
  async function remove(id) {
    // A background health check must finish before deletion; its result must
    // never overwrite DELETING and prevent a later 404 from confirming removal.
    return exclusive(id, async () => {
      const record = await owned(id);
      if (record.state === 'DELETED') return publicRecord(record);
      // A record deleted outside Studio (console, another machine) no longer has a
      // cloud agent: GetAgent answers 404. Treat that as already deleted instead of
      // blocking the local cleanup forever.
      let remote;
      try { remote = await detail(record); }
      catch (error) {
        if (!cloudAgentGone(error)) throw error;
        return publicRecord(await store.update(id, { state: 'DELETED', failure: null, lastCheckedAt: new Date().toISOString() }));
      }
      if (remote.Basic?.Status === 'UPDATING') throw portableError('DEPLOYMENT_DELETE_BUSY', '云端仍在更新，请待平台状态恢复后删除');
      if (!await store.claim(id, 'delete')) return refreshState(id);
      await store.update(id, { state: 'DELETING' });
      try { await client.forAgent(record.cloudAgentId).remove(); }
      catch (error) {
        // 404 here means the cloud agent is already gone; the local record is safe to drop.
        if (cloudAgentGone(error)) return publicRecord(await store.update(id, { state: 'DELETED', failure: null, lastCheckedAt: new Date().toISOString() }));
        await store.update(id, { state: 'DELETE_UNKNOWN', failure: failure(error) });
      }
      return refreshState(id);
    });
  }
  async function reconcile(id) {
    const record = await owned(id);
    if (record.cloudAgentId) return refresh(id);
    if (!['CREATE_UNKNOWN', 'CREATING'].includes(record.state)) return deploymentRecordView(record);
    const response = await client.findByName(record.plan.name);
    const agents = response.data?.Agents;
    if (!Array.isArray(agents) || Number(response.data?.Total || 0) > agents.length) throw portableError('DEPLOYMENT_CREATE_UNCONFIRMED', '创建记录查询不完整，请保留记录并核对云端结果');
    const matches = agents.filter(item => (item.Basic?.Name || item.Name) === record.plan.name);
    if (matches.length !== 1) throw portableError('DEPLOYMENT_CREATE_UNCONFIRMED', matches.length ? '发现多条同名记录，请人工核对创建请求' : '暂未找到唯一创建结果；保持待确认，不重新创建');
    const cloudAgentId = matches[0].Basic?.AgentId || matches[0].AgentId;
    if (!cloudId(cloudAgentId)) throw portableError('DEPLOYMENT_CREATE_UNCONFIRMED', '候选创建记录缺少有效身份');
    const candidate = { ...record, cloudAgentId };
    await detail(candidate);
    await store.update(id, { cloudAgentId, state: 'PROVISIONING', failure: null });
    return refresh(id);
  }
  async function logs(id) {
    const record = await owned(id), remote = await remoteOrRetire(record);
    const secrets = [remote.QuickAccess?.ApiKey, ...(remote.Advanced?.EnvironmentVariables || []).filter(row => row.IsSensitive).map(row => row.Value)]
      .filter(value => typeof value === 'string' && value.length >= 4).sort((a, b) => b.length - a.length);
    const response = await client.forAgent(record.cloudAgentId).logs({ LogType: 'Stdout', PageSize: 200 });
    const redact = value => {
      let text = String(value || '').slice(0, 16000);
      for (const secret of secrets) text = text.split(secret).join('[已隐藏凭证]');
      return text.replace(/Bearer\s+[^\s"']+/gi, 'Bearer [已隐藏凭证]')
        .replace(/([?&](?:token|access_token|api_key|apiKey|key)=)[^&\s"'<>]+/gi, '$1[已隐藏凭证]');
    };
    return { deploymentId: id, lines: (response.data?.Logs || []).slice(-200).map(row => redact(typeof row === 'string' ? row : row.Content || row.Message || row.Log || '')), total: Number(response.data?.Total || 0) };
  }
  async function assertInPlaceReleaseAvailable(record) {
    const { plan } = currentDeployment(record);
    if (plan.deploymentType !== 'ManagedRuntime' || plan.runtime !== 'dsh-native'
      || typeof client.forAgent(record.cloudAgentId).listReleases !== 'function') return;
    const unconfirmed = () => portableError('DEPLOYMENT_UPDATE_RELEASE_UNCONFIRMED', '暂无法核对云端发布状态，请重新检查部署');
    let history;
    try {
      history = await loadCloudReleaseHistory(client, { workbenchReleaseScope, workbenchScope }, record.cloudAgentId);
    } catch (error) {
      if (error?.code === 'SERVER_ACTION_NOT_REGISTERED') return;
      throw unconfirmed();
    }
    if (history.environment !== plan.environment || await workbenchScope() !== plan.credentialScope) throw unconfirmed();
    if (history.routeSubmissionEnabled === true || history.effectiveReleaseId || history.pendingReleaseId) {
      throw portableError('DEPLOYMENT_UPDATE_RELEASE_MANAGED', '该 Agent 由正式发布流程管理，请通过发布入口核对并部署独立候选实例');
    }
  }

  const rollouts = createDeploymentRollouts({ store, owned, detail, images, assemble, portableBundles, models, adapters, credentials, configuration, env,
    client, operations, fetchImpl, storageFactory, credentialScope, exclusive, failure, endpointFor, probeAccess, assertInPlaceReleaseAvailable });
  const agents = createDeploymentAgents({ store, build, portableBundles, configuration, credentialScope, owned, detail, endpointFor, fetchImpl });
  const verification = createDeploymentVerification({ store, owned, detail, agents, client, configuration, fetchImpl });
  async function workbenchScope() {
    const { values } = await configuration.resolve();
    if (!values.cloudAccessKey || !values.cloudSecretKey) throw portableError('DEPLOYMENT_SCOPE_UNAVAILABLE', '尚未配置当前云端凭证');
    return credentialScope(values);
  }
  async function workbenchReceipts() {
    const [scope, records] = await Promise.all([workbenchScope(), store.list()]);
    return Promise.all(records.filter(record => record.plan.credentialScope === scope).map(deploymentRecordView));
  }
  async function workbenchReleaseScope(signal, { forceRefresh = false } = {}) {
    const { values } = await configuration.resolve();
    const scope = credentialScope(values);
    let actor, environment;
    try {
      actor = await client.inspectIdentity({ forceRefresh, signal });
      if (actor.kind !== 'subaccount' || !actor.accountId || !actor.userUuid) throw restoreSourceUnavailable();
      const bootstrap = await client.getBootstrapConfig({ region: values.cloudRegion || 'cn-beijing-6', runtime: 'dsh-native' }, { signal });
      if (bootstrap.data?.Product !== 'agentkit-studio' || bootstrap.data.ClientType !== 'studio' || bootstrap.data.Framework !== 'dsh-native') {
        throw restoreSourceUnavailable();
      }
      environment = bootstrap.data.Environment;
      if (typeof environment !== 'string' || !environment) throw restoreSourceUnavailable();
    } catch {
      signal?.throwIfAborted();
      throw restoreSourceUnavailable();
    }
    if (credentialScope((await configuration.resolve()).values) !== scope) throw restoreSourceUnavailable();
    const authorityScope = sha256(JSON.stringify([cloudRoute(values), actor.accountId, actor.userUuid, environment]));
    return { authorityScope, credentialScope: scope, accountId: actor.accountId, userUuid: actor.userUuid, environment,
      matchesConfiguration: selected => credentialScope(selected) === scope };
  }
  const rollbackMatchesBuild = (rollback, plan) => rollback.definition.metadata.id === plan.agentId
    && rollback.source.buildId === plan.buildId && rollback.source.definitionSha256 === plan.authoringDefinitionSha256;
  function requireRollbackChange(rollback, history) {
    const effective = history.releases.find(row => row.id === history.effectiveReleaseId);
    if (effective?.targets.length === 1 && effective.buildId === rollback.source.buildId
      && effective.candidate.manifestSha256 === rollback.source.manifestSha256) {
      throw portableError('STUDIO_RELEASE_ALREADY_APPLIED', '所选历史版本已经全量生效');
    }
  }
  async function rollbackSource({ cloudAgentId, releaseId } = {}, scope, signal, includeFrozenBuild = false) {
    if (typeof cloudAgentId !== 'string' || !cloudId(cloudAgentId) || !rollbackReleaseId(releaseId)) throw rollbackUnavailable();
    let release;
    try {
      ({ data: release } = await client.forAgent(cloudAgentId).getRollbackSource(releaseId, { signal, includeFrozenBuild }));
      if (release?.ReleaseId !== releaseId || !rollbackReleaseId(release.EffectiveReleaseId) || release.EffectiveReleaseId === releaseId
        || !Number.isSafeInteger(release.EffectiveGeneration) || release.EffectiveGeneration <= release.Generation
        || credentialScope((await configuration.resolve()).values) !== scope.credentialScope) throw rollbackUnavailable();
      const { source, definition } = await readReleaseRecoverableDraft({
        release, cloudAgentId, accountId: scope.accountId, environment: scope.environment, build, signal,
        contract: 'agentengine.studio-rollback-source/v1',
      });
      return { source, definition, effectiveReleaseId: release.EffectiveReleaseId, effectiveGeneration: release.EffectiveGeneration,
        runtimeImageDigest: release.RuntimeImageDigest, ...(includeFrozenBuild ? { frozenBuild: release.FrozenBuild } : {}) };
    } catch {
      signal?.throwIfAborted();
      throw rollbackUnavailable();
    }
  }
  async function rollbackImage(runtime, digest, signal) {
    const catalog = await images.list(runtime, { signal });
    const image = catalog.releases.find(release => release.digest === digest);
    if (!image) throw portableError('DEPLOYMENT_ROLLBACK_IMAGE_UNAVAILABLE', '历史运行镜像暂不可用，请核对当前环境的镜像目录');
    return { catalog, image };
  }
  async function previewRollbackSource(payload, signal) {
    const scope = await workbenchReleaseScope(signal, { forceRefresh: true });
    const rollback = await rollbackSource(payload, scope, signal);
    const history = await loadCloudReleaseHistory(client, { workbenchScope }, rollback.source.cloudAgentId, signal, scope);
    if (history.routeSubmissionEnabled !== true || history.pendingReleaseId || history.effectiveReleaseId !== rollback.effectiveReleaseId
      || history.generation !== rollback.effectiveGeneration) throw rollbackUnavailable();
    requireRollbackChange(rollback, history);
    const { source, definition } = rollback;
    const agentId = definition.metadata.id;
    await rollbackImage(definition.spec.runtime.type, rollback.runtimeImageDigest, signal);
    let frozen;
    try {
      frozen = await build.resolve(agentId, source.buildId);
    } catch (error) {
      signal?.throwIfAborted();
      if (error?.code === 'BUILD_NOT_FOUND' && history.frozenBuildArchiveSupported && build.importFrozenBuild) {
        const archived = await rollbackSource(payload, scope, signal, true);
        if (JSON.stringify(archived.source) !== JSON.stringify(source) || archived.effectiveReleaseId !== rollback.effectiveReleaseId
          || archived.effectiveGeneration !== rollback.effectiveGeneration || archived.runtimeImageDigest !== rollback.runtimeImageDigest) {
          throw rollbackUnavailable();
        }
        if (archived.frozenBuild) {
          if (await workbenchScope() !== scope.credentialScope) throw rollbackUnavailable();
          signal?.throwIfAborted();
          await build.importFrozenBuild({ agentId, buildId: source.buildId, definitionSha256: source.definitionSha256,
            FrozenBuild: archived.frozenBuild }, { signal });
          frozen = await build.resolve(agentId, source.buildId);
        }
      } else if (error?.code !== 'BUILD_NOT_FOUND') {
        throw portableError('DEPLOYMENT_ROLLBACK_BUILD_UNAVAILABLE', '本机原冻结构建无法验证，请检查构建记录');
      }
    }
    if (!frozen || !rollbackMatchesBuild(rollback, { agentId, buildId: source.buildId, authoringDefinitionSha256: releaseDefinitionDigest(frozen, source.buildId) })) {
      throw portableError('DEPLOYMENT_ROLLBACK_BUILD_UNAVAILABLE', '找不到可核验的原冻结构建，请使用保留原构建的工作区');
    }
    return { cloudAgentId: source.cloudAgentId, releaseId: source.releaseId, agentId, buildId: source.buildId,
      revision: source.revision, cloudVersionId: source.cloudVersionId, manifestSha256: source.manifestSha256 };
  }
  async function readRestoreReleaseHead(cloudAgentId, scope, signal) {
    try { return (await client.forAgent(cloudAgentId).getReleaseHead({ signal })).data; }
    catch (error) {
      signal?.throwIfAborted();
      if (error?.code === 'STUDIO_RELEASE_PROMOTION_PAUSED') {
        throw portableError('AGENT_RESTORE_RELEASE_PAUSED', '云端灰度放量已暂停，恢复后可从当前发布版本恢复草稿');
      }
      const unregistered = error?.code === 'SERVER_ACTION_NOT_REGISTERED';
      if (unregistered || error?.status === 404) {
        let history;
        try {
          history = await loadCloudReleaseHistory(client, { workbenchScope }, cloudAgentId, signal, scope);
        } catch (historyError) {
          signal?.throwIfAborted();
          if (unregistered && historyError?.code === 'SERVER_ACTION_NOT_REGISTERED') {
            throw portableError('AGENT_RESTORE_RELEASE_UNSUPPORTED', '当前云端入口尚未提供正式发布恢复');
          }
        }
        if (history?.effectiveReleaseId === null) {
          throw portableError('AGENT_RESTORE_RELEASE_NOT_APPLIED', '当前 Agent 暂无可恢复的线上版本');
        }
      }
      throw restoreSourceUnavailable();
    }
  }
  async function readActiveReleaseDraft(cloudAgentId, scope, signal) {
    const release = await readRestoreReleaseHead(cloudAgentId, scope, signal);
    const promotionRevision = release?.PromotionRevision;
    if (promotionRevision !== undefined && (!Number.isSafeInteger(promotionRevision) || promotionRevision < 0)) {
      throw restoreSourceUnavailable();
    }
    const candidate = await readReleaseRecoverableDraft({ release, cloudAgentId, accountId: scope.accountId, environment: scope.environment, build, signal });
    if (credentialScope((await configuration.resolve()).values) !== scope.credentialScope) throw restoreSourceUnavailable();
    signal?.throwIfAborted();
    return { ...candidate, promotionRevision };
  }
  async function releaseDraftRestoreSource(cloudAgentId, signal) {
    const scope = await workbenchReleaseScope(signal, { forceRefresh: true });
    const candidate = await readActiveReleaseDraft(cloudAgentId, scope, signal);
    const source = { ...candidate.source, authorityScope: scope.authorityScope };
    const proof = createHmac('sha256', previewKey).update(JSON.stringify([
      scope.credentialScope, source, candidate.definition.metadata.id, candidate.promotionRevision,
    ])).digest('hex');
    return { ...candidate, source, proof };
  }
  async function requireLegacyDeploymentRestore(record, signal) {
    if (record.plan.runtime !== 'dsh-native') return;
    if (!record.plan.formalReleaseLogicalAgentId) {
      const scope = await workbenchReleaseScope(signal);
      if (scope.environment !== record.plan.environment || scope.credentialScope !== record.plan.credentialScope) throw restoreSourceUnavailable();
      try { await readRestoreReleaseHead(record.cloudAgentId, scope, signal); }
      catch (error) {
        if (error?.code === 'AGENT_RESTORE_RELEASE_UNSUPPORTED') return;
        throw error;
      }
    }
    throw portableError('AGENT_RESTORE_RELEASE_REQUIRED', '请从该 Agent 当前生效的发布版本恢复草稿');
  }
  async function draftRestoreSource({ cloudAgentId, deploymentId, source }, signal, requireAuthoringBinding = false) {
    if (source === 'release' && deploymentId === undefined && typeof cloudAgentId === 'string' && cloudId(cloudAgentId)) {
      return releaseDraftRestoreSource(cloudAgentId, signal);
    }
    if (source !== undefined) throw restoreSourceUnavailable();
    if (!cloudId(cloudAgentId) || !/^dep_[a-f0-9]{32}$/.test(deploymentId || '')) throw restoreSourceUnavailable();
    let record, remote;
    try {
      record = await owned(deploymentId);
      if (record.cloudAgentId !== cloudAgentId || record.state !== 'READY' || pendingRollout(record)
        || record.plan.deploymentType !== 'ManagedRuntime') throw restoreSourceUnavailable();
      remote = (await client.forAgent(cloudAgentId).get({}, { signal })).data;
      if (requireAuthoringBinding) {
        const { plan } = currentDeployment(record);
        const managed = remote?.Deployment?.ManagedRuntimeConfig;
        if (!plan.authoringDefinitionSha256 || managed?.AuthoringBuildId !== plan.buildId
          || managed.AuthoringDefinitionSha256 !== plan.authoringDefinitionSha256) throw restoreSourceUnavailable();
      }
    } catch {
      signal?.throwIfAborted();
      throw restoreSourceUnavailable();
    }
    if (!requireAuthoringBinding) await requireLegacyDeploymentRestore(record, signal);
    const candidate = await readRecoverableDraft({ record, remote, build, adapters, signal });
    const current = await owned(deploymentId).catch(() => null);
    if (current?.cloudAgentId !== cloudAgentId || current.state !== 'READY' || pendingRollout(current)
      || (current.activeVersion?.id || null) !== (record.activeVersion?.id || null)) throw restoreSourceUnavailable();
    const proof = createHmac('sha256', previewKey).update(JSON.stringify([
      record.plan.credentialScope, candidate.source, candidate.manifestSha256, candidate.definition.metadata.id,
    ])).digest('hex');
    return { ...candidate, proof };
  }
  async function releaseDefinition({ cloudAgentId, deploymentId, buildId, cloudVersionId, manifestSha256 }, signal) {
    const candidate = await draftRestoreSource({ cloudAgentId, deploymentId }, signal, true);
    if (candidate.source.buildId !== buildId || candidate.source.cloudVersionId !== cloudVersionId
      || candidate.manifestSha256 !== manifestSha256 || candidate.definition.spec.runtime.type !== 'dsh-native') throw restoreSourceUnavailable();
    const record = await owned(deploymentId);
    const { plan } = currentDeployment(record);
    const actor = await client.inspectIdentity({ forceRefresh: true, signal });
    if (actor.kind !== 'subaccount' || actor.accountId !== record.plan.identity?.accountId || actor.userUuid !== record.plan.identity?.userUuid) {
      throw restoreSourceUnavailable();
    }
    signal?.throwIfAborted();
    const { DefinitionJson, DefinitionSha256, BuildId } = exportReleaseDefinition(candidate.definition, buildId);
    if (plan.buildId !== BuildId || plan.authoringDefinitionSha256 !== DefinitionSha256) {
      throw restoreSourceUnavailable();
    }
    return { CandidateAgentId: cloudAgentId, VersionId: cloudVersionId, ManifestSha256: manifestSha256, DefinitionJson, DefinitionSha256, BuildId };
  }
  async function releaseBuildArchive({ agentId, buildId }, signal) {
    if (!build.exportFrozenBuild) return null;
    try {
      const archive = await build.exportFrozenBuild(agentId, buildId);
      signal?.throwIfAborted();
      return archive;
    } catch (error) {
      signal?.throwIfAborted();
      if (error?.code === 'BUILD_ARCHIVE_UNSUPPORTED') return null;
      throw error;
    }
  }
  return { prepare, create, prepareUpdate: rollouts.prepare, applyUpdate: rollouts.apply, refresh, repairAccess, reconcile, logs, remove, agents, get: async id => deploymentRecordView(await owned(id)),
    workbenchReceipts, workbenchScope, workbenchReleaseScope, confirmsRestoredReleaseParent, draftRestoreSource,
    rollbackSource, previewRollbackSource, releaseDefinition, releaseBuildArchive,
    verify: verification.verify, verifications: verification.list, cloudVerifications: verification.cloudList,
    list: async () => ({ items: await Promise.all((await store.list()).map(deploymentRecordView)) }) };
}
