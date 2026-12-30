import { deploymentRejections, deploymentPermissionMessages } from './deployment-permission.mjs';
/** Node orchestration for Studio-owned ManagedRuntime deployments. */
import { ksxcAgentPreference } from './host/services/ksxc.mjs';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { BlockList } from 'node:net';
import { stringify } from 'yaml';
import { createDeploymentStore, credentialScope, credentialScopes } from './deployment-store.mjs';
import { createDeploymentImages } from './deployment-images.mjs';
import { createKs3BundleStore, ks3BundleEndpoint, planKs3BundleUpload } from './ks3-bundle-store.mjs';
import { createContainerDeploymentEnvironment } from './container-deployment-env.mjs';
import { resolveDeploymentCredentials, PLATFORM_CREDENTIAL_NAMES } from './deployment-credentials.mjs';
import { verifyPortableBundle } from './portable-bundle.mjs';
import { mcpDeploymentCredentialName, portableError, sha256 } from './portable-resources.mjs';
import { resolveMcpConnection } from './local-resource-adapters.mjs';
import { managedRuntimeModelConfig } from './managed-runtime-model.mjs';
import { boundModelIds } from './model-route.mjs';
import { isKingsoftModelEndpoint, normalizeModelEndpoint } from './model-endpoint.mjs';
import { isMaskedSecret } from './secret-mask.mjs';
import { createDeploymentAgents } from './deployment-agents.mjs';
import { currentDeployment, pendingRollout, publicDeployment as publicRecord, verifyDeploymentRemote, verifyDeploymentIdentity,
  probeDeploymentVersion, deploymentVersionId, managedDeclaration, awaitingInitialVersion, readyManagedDeployment, observedReceiptVersion, deletionState, cloudAgentGone, CLOUD_AGENT_GONE_FAILURE } from './deployment-versions.mjs';
import { createDeploymentRollouts } from './deployment-rollouts.mjs';
import { createDeploymentVerification } from './deployment-verification.mjs';
import { createCloudVersionRollback } from './cloud-version-rollback.mjs';
import { createDeploymentPublications } from './deployment-publications.mjs';
import { readDeploymentLogs } from './deployment-logs.mjs';
import { isManagedRuntimeType } from './runtime-types.mjs';
import { boundSkillResources } from './skill-bindings.mjs';
import { storageSize, deploymentStorage, admitDeploymentStorage, verifyDeploymentStorage } from './deployment-storage.mjs';
import { validManagedMcpCredential, validateManagedResources } from './managed-resource-contract.mjs';
import { KSXC_CLOUD_WPS_AUTH, KSXC_ENV_AUTH, ksxcAuthEnvironment } from './ksxc-auth-env.mjs';
import { validateKsxcCloudWpsModel, validateKsxcEnvironmentModel } from './host/services/ksxc-auth-env.mjs';
import { cloudDeclarationDraftId, readCloudDeclarationDraft, readRecoverableDraft, restoreSourceUnavailable } from './agent-draft-recovery.mjs';
import { managedConversationPolicy, readExecutionMode, readExecutionPolicy } from './execution-policy.mjs';

const cloudId = value => /^ar-(?!local-)[A-Za-z0-9-]+$/.test(value || '');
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
  ...(Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599 ? { status: error.status } : {}),
  ...(['CreateAgentProduct', 'UpdateAgent', 'RollbackVersion', 'DeleteAgent', 'GetAgent'].includes(error?.action) ? { action: error.action } : {}),
  message: deploymentPermissionMessages[error?.code] ?? deploymentRejections[error?.code] ?? (untrustedTls(error) ? '云端入口的 TLS 证书校验失败；请检查证书链，或为 Host 配置经核验的可信 CA 后刷新' : error?.code === 'DEPLOYMENT_STORAGE_MISMATCH' ? '云端存储与所选配置不符，暂不可对话；请核对实例配置' : '操作未完成，请查看部署状态并核对云端结果；不会自动重试云端写操作'),
  ...(typeof error?.requestId === 'string' && /^[a-f0-9-]{36}$/.test(error.requestId) ? { requestId: error.requestId } : {}) });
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
  // KSMem returns Default-CN in its own namespace. Omit only this alias
  // so the managed resource proxy uses the verified deployment region.
  const memory = resource.kind === 'memory-instance';
  const inherit = memory && resource.memory_type !== 'mem0' && /^default-cn$/i.test(resource.region);
  return { id: String(resource.id), ...(!inherit && resource.region ? { region: String(resource.region) } : {}) };
}

// A cloud Skill Center binding is resolved by the ManagedRuntime resource
// server. A local Skill has to travel in the Studio bundle so the Host can
// read its files without reaching back into the desktop. Unknown plugin
// kinds remain bundle-backed until their cloud delivery contract is explicit.
function managedBundleRequired(definition) {
  const bindings = definition?.spec?.bindings || definition?.bindings || {};
  if (boundSkillResources({ skills: bindings.skills }).length) return true;
  for (const plugin of bindings.plugins || []) {
    const kind = plugin?.config?.binding?.resource?.kind;
    if (kind && !['knowledge-base', 'memory-instance', 'skill-space'].includes(kind)) return true;
    if (!kind && plugin?.enabled !== false) return true;
  }
  return false;
}

/** Name the bindings that force a bundle so a rejected KSXC publish is actionable. */
function ksxcBundleBlockers(definition) {
  const bindings = definition?.spec?.bindings || definition?.bindings || {};
  const blockers = [];
  if (Array.isArray(bindings.skills) && bindings.skills.length) blockers.push(`本地技能（${bindings.skills.length} 个）`);
  for (const plugin of bindings.plugins || []) {
    const kind = plugin?.config?.binding?.resource?.kind;
    if (kind && !['knowledge-base', 'memory-instance', 'skill-space'].includes(kind)) blockers.push(`扩展插件 ${kind}`);
    if (!kind && plugin?.enabled !== false) blockers.push('未识别的平台资源绑定');
  }
  return blockers.length ? blockers : ['本地文件绑定'];
}

async function managedManifestSnapshot(definition, models) {
  const bindings = definition?.spec?.bindings || definition?.bindings || {};
  // The managed declaration carries one model. Local picker alternatives
  // are not deployed and a retired alternative must not block publication.
  const [id] = boundModelIds(bindings);
  const runtime = definition.spec?.runtime?.type;
  const profiles = [];
  if (runtime !== 'ksxc' && id) {
    try {
      const profile = await models.profile(id);
      profiles.push({ id, modelName: profile.modelName, default: true });
    } catch (error) {
      if (error?.code !== 'MODEL_NOT_FOUND') throw error;
      throw portableError(error.code, runtime === 'codex'
        ? '默认模型缺少可发布的网关配置。Codex 账户模型仅支持本机对话，请在编辑页选择已配置的网关模型。'
        : '找不到默认模型或该模型已停用。请在智能体编辑页检查模型来源和连接，重新选择默认模型后发布。');
    }
  }
  const remote = (bindings.plugins || [])
    .map(plugin => plugin?.config?.binding?.resource)
    .filter(resource => ['knowledge-base', 'memory-instance'].includes(resource?.kind));
  return { resources: { profiles, mcps: [], skills: [], remote } };
}

const bindingIds = list => [...new Set((Array.isArray(list) ? list : [])
  .map(item => typeof item === 'string' ? item : item?.resourceId || item?.id)
  .filter(id => typeof id === 'string' && id))].sort();

function publicationBindings(spec) {
  if (!spec) return null;
  const bindings = spec.bindings || {};
  const platform = (Array.isArray(bindings.plugins) ? bindings.plugins : []).flatMap(item => {
    const resource = item.config?.binding?.resource;
    const id = resource?.id || resource?.resourceId;
    return typeof resource?.kind === 'string' && typeof id === 'string' ? [`${resource.kind} / ${id}`] : [];
  });
  return { mcpServers: bindingIds(bindings.mcpServers), skills: bindingIds(bindings.skills), tools: bindingIds(bindings.tools),
    platform: [...new Set(platform)].sort() };
}

function declaredAuth(spec) {
  if (spec?.runtime?.type !== 'ksxc') return null;
  return [KSXC_ENV_AUTH, KSXC_CLOUD_WPS_AUTH].includes(spec.runtime.authMode) ? spec.runtime.authMode : null;
}

// URL normalizes abbreviated IPv4 addresses. BlockList also recognizes
// IPv4-mapped IPv6 addresses without confusing domain prefixes with IPs.
const desktopAddresses = new BlockList();
desktopAddresses.addSubnet('127.0.0.0', 8);
desktopAddresses.addAddress('0.0.0.0');
desktopAddresses.addAddress('::1', 'ipv6');
desktopAddresses.addAddress('::', 'ipv6');

function desktopOnlyEndpoint(endpoint) {
  if (!URL.canParse(endpoint)) return false;
  const { hostname } = new URL(endpoint);
  if (hostname.startsWith('[')) return desktopAddresses.check(hostname.slice(1, -1), 'ipv6');
  return /(?:^|\.)localhost\.?$/i.test(hostname) || desktopAddresses.check(hostname);
}

/**
 * Project Agent MCP bindings into ManagedRuntime declarations. Shared by the
 * publication preview and delivery assembly so unsupported bindings fail the
 * preview before the operator confirms a doomed publish, and OAuth
 * authorization travels with any managed runtime instead of being dropped.
 */
async function resolveManagedMcpServers(bindings, { adapters, credentials, env }) {
  const environment = new Map();
  const mcpServers = [];
  for (const binding of bindings.mcpServers || []) {
    const detail = await adapters.describeMcp(binding);
    if (detail.transport === 'stdio' || detail.command) {
      throw portableError('MANAGED_RUNTIME_MCP_LOCAL_UNSUPPORTED', '云端实例无法启动本机安装的 MCP 进程，请改用可达的 MCP HTTP/SSE Endpoint，或移除该绑定后重新发布');
    }
    if (desktopOnlyEndpoint(detail.endpoint)) {
      throw portableError('MANAGED_RUNTIME_MCP_LOCAL_UNSUPPORTED', '云端实例无法访问本机回环地址上的 MCP，请使用云端可访问的 HTTP/SSE 服务地址，或移除该绑定后重新发布');
    }
    if (detail.authMode === 'oauth' || binding?.authMode === 'oauth') {
      // Cloud OAuth is resolved by the caller at tool use, never by the publisher.
      if (detail.transport === 'sse' || detail.apiKey || detail.credentialRef
        || Object.keys(detail.headers || {}).length || Object.keys(detail.envRefs || {}).length) {
        throw portableError('MANAGED_RUNTIME_MCP_AUTH_INVALID', 'OAuth MCP 只支持 HTTP，不能同时绑定静态凭证');
      }
      const { scopes, client_id } = detail.oauth || binding.oauth || {};
      mcpServers.push({ id: String(detail.resourceId), endpoint: detail.endpoint, transport: 'http',
        auth_mode: 'oauth', description: detail.description || binding.description || detail.resourceId,
        oauth: { scopes, ...(client_id ? { client_id } : {}) } });
      continue;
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
    const endpoint = String(detail.endpoint || '');
    if (!/^https?:\/\/[^/]+/.test(endpoint) || /[\\?#]/.test(endpoint)) throw portableError('MCP_ENDPOINT_UNAVAILABLE', 'ManagedRuntime MCP 没有可用的 HTTP Endpoint');
    mcpServers.push({ id: String(detail.resourceId), endpoint,
      transport: detail.transport === 'sse' ? 'sse' : 'http',
      ...(Object.keys(envRefs).length ? { env_refs: envRefs } : {}) });
  }
  return { mcpServers, environment };
}

function validateDeploymentResources(resources) {
  try { validateManagedResources(resources); }
  catch { throw portableError('MANAGED_RESOURCE_INVALID', '云部署资源配置无效，请检查 MCP 地址、Header 名称及资源数量（每个 MCP 最多 16 个 Header）'); }
}

/**
 * Project a frozen Studio build into the ManagedRuntime declaration. Local
 * Skills remain in the optional KS3 bundle; Skill Center, platform resources
 * and direct MCP endpoints live in the manifest so the runtime has one
 * authoritative mapping.
 */
async function buildManagedRuntimeDelivery({ frozen, agentDescription, definition, manifest, runtime, image, adapters, credentials, env }) {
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
    try { validateManagedResources({ [key]: ref }); }
    catch { throw portableError('MANAGED_RESOURCE_INVALID', key === 'memory'
      ? '记忆库的标识、区域或场景配置无效，请重新选择记忆库' : '知识库的标识或区域无效，请重新选择知识库'); }
    resources[key] = ref;
    componentConfig[key === 'knowledge_base' ? 'KnowledgeBase' : 'Memory'] = { Id: ref.id };
  }
  if (skillSpaces.length) resources.skill_spaces = skillSpaces;

  const { mcpServers, environment } = await resolveManagedMcpServers(bindings, { adapters, credentials, env });
  if (mcpServers.length) resources.mcp_servers = mcpServers;
  validateDeploymentResources(resources);

  const primaryProfile = manifest.resources.profiles.find(profile => profile.default) || manifest.resources.profiles[0];
  const modelName = runtime === 'ksxc' ? ksxcAgentPreference(frozen.spec) : primaryProfile?.modelName;
  if (!modelName) throw portableError('MANAGED_RUNTIME_MODEL_INVALID', 'ManagedRuntime 运行包缺少默认模型');
  // The public Agent description supports LF; the runtime declaration forbids
  // control characters outside prompt. Only flatten this derived field.
  const description = agentDescription.replaceAll('\n', ' ');
  const declaration = {
    artifact_type: 'ManagedRuntime', framework: runtime,
    name: frozen.metadata.name || frozen.metadata.id,
    ...(description ? { description } : {}),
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

export function createStudioDeployments({ storeDir, localStore, build, portableBundles, models, adapters, credentials, configuration,
  client, operations, fetchImpl = fetch, env = process.env, storageFactory = createKs3BundleStore, ksxcAuthDrafts, serverClientPromise, onDeleted }) {
  const previewKey = randomBytes(32);
  const store = createDeploymentStore({ storeDir, onDeleted }), images = createDeploymentImages({ client, configuration });
  const active = new Map(), locks = new Map();
  function exclusive(id, work) {
    const next = (locks.get(id) || Promise.resolve()).then(work, work), settled = next.catch(() => {});
    locks.set(id, settled);
    void settled.then(() => { if (locks.get(id) === settled) locks.delete(id); });
    return next;
  }
  // Resolve only the explicitly selected profile. The model service also accepts
  // model-name lookups on a default gateway, which must never pick a different key.
  async function resolveCreateModel(definition, modelName) {
    const { spec } = definition;
    if (spec.runtime.type === 'ksxc' || spec.studioDeployment?.useLocalModel !== true) return null;
    const [id] = boundModelIds(spec.bindings);
    const profile = id && await models.profile(id);
    if (!profile || profile.id !== id || profile.enabled === false || profile.modelName !== modelName) {
      throw portableError('MANAGED_RUNTIME_MODEL_INVALID', '默认模型连接已变化，请重新选择本机模型后发布');
    }
    const key = profile.apiKey?.trim();
    if (!key || isMaskedSecret(key) || /[•●\r\n\0]/u.test(key)) {
      throw portableError('MODEL_CREDENTIAL_MISSING', '本机模型连接缺少有效 API Key，请在模型设置中更新');
    }
    if (Object.keys(profile.headers || {}).length || profile.protocol === 'anthropic-messages') {
      throw portableError('MANAGED_RUNTIME_MODEL_INVALID', '云端复用仅支持无需额外请求头的 OpenAI 兼容模型连接');
    }
    const endpoint = normalizeModelEndpoint(profile.baseUrl, profile.provider);
    const starflow = isKingsoftModelEndpoint(endpoint);
    // The desktop Starflow preset uses Responses locally. The cloud runtime
    // selects its own protocol on Starflow's internal gateway.
    if (spec.runtime.type === 'codex' ? profile.codexApi === 'chat-completions' : !starflow && profile.protocol === 'openai-responses') {
      throw portableError('MANAGED_RUNTIME_MODEL_INVALID', '所选模型连接的接口协议与云端运行时不匹配，请切换模型连接');
    }
    if (!starflow && (!endpoint.startsWith('https://') || desktopOnlyEndpoint(endpoint))) {
      throw portableError('MANAGED_RUNTIME_MODEL_INVALID', '请使用云端可访问的 HTTPS 模型服务地址');
    }
    // Omit the public Starflow URL so AgentEngine selects the internal
    // inference endpoint for its own environment. Never persist the wire body.
    const config = { ...managedRuntimeModelConfig(modelName), ApiKey: key,
      ...(!starflow ? { Mode: 'custom', Endpoint: endpoint } : {}) };
    const destination = starflow ? '星流内网' : new URL(endpoint).origin;
    const label = [profile.connectionName, modelName, destination].filter(Boolean).join(' · ');
    return { config, label, proof: sign([id, config, label]) };
  }
  async function assemble(input, prepareBundle = false, { creating = false } = {}) {
    const agentId = String(input?.agentId || ''), buildId = String(input?.buildId || '');
    const deploymentType = String(input?.deploymentType || env.AGENTKIT_STUDIO_DEPLOYMENT_TYPE || 'Container');
    if (!['ManagedRuntime', 'Container'].includes(deploymentType)) throw portableError('DEPLOYMENT_TYPE_INVALID', 'Studio 云端部署类型无效');
    const managed = deploymentType === 'ManagedRuntime';
    const frozen = await build.resolve(agentId, buildId);
    if (!/^ar-local-[a-f0-9]{16}$/.test(agentId) || frozen.metadata.local === false) throw portableError('DEPLOYMENT_AGENT_UNSUPPORTED', '仅支持本地创建的 Agent Build 部署');
    const runtime = frozen.spec.runtime.type;
    // Older edits only wrote spec.description. Normalize platform line endings
    // before applying the cloud metadata limit, without rewriting the draft.
    const rawDescription = frozen.spec.description ?? frozen.metadata.description ?? '';
    const agentDescription = typeof rawDescription === 'string' ? rawDescription.replace(/\r\n?/g, '\n') : rawDescription;
    if (typeof agentDescription !== 'string' || agentDescription.length > 200 ||
      /[^a-zA-Z0-9\u4e00-\u9fff\u3000-\u303f\uff00-\uffef _,.;:!?()\n"'“”‘’-]/u.test(agentDescription)) {
      throw portableError('DEPLOYMENT_DESCRIPTION_INVALID', '云端 Agent 描述限 200 字，请使用中英文、数字及常用标点');
    }
    const bundleRequired = !managed || managedBundleRequired(frozen);
    if (runtime === 'ksxc' && (!managed || bundleRequired)) {
      throw portableError('KSXC_DEPLOYMENT_UNSUPPORTED', 'KSXC 仅支持声明式托管部署，请移除需打包本地文件的绑定。');
    }
    let bundleId = null, zip = null, manifest, definition;
    if (bundleRequired) {
      bundleId = prepareBundle ? (await portableBundles.prepare(agentId, buildId, { managed })).bundleId : input.bundleId;
      zip = Buffer.from((await portableBundles.download(agentId, buildId, bundleId)).base64, 'base64');
      ({ manifest, definition } = verifyPortableBundle(zip));
    } else {
      definition = frozen;
      manifest = await managedManifestSnapshot(frozen, models);
    }
    const { catalog, image } = await images.resolve(runtime, input.releaseId, { managed });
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
    const bundleUploadId = managed && bundleRequired ? String(prepareBundle ? randomUUID() : input?.bundleUploadId || randomUUID()) : null;
    const source = bundleRequired
      ? planKs3BundleUpload(zip, { endpoint: ks3BundleEndpoint(catalog.region), bucket, uploadId: bundleUploadId || randomUUID() })
      : null;
    const managedDelivery = managed
      ? await buildManagedRuntimeDelivery({ frozen, agentDescription, definition, manifest, runtime, image, adapters, credentials, env })
      : null;
    const localModel = managed && creating ? await resolveCreateModel(frozen, managedDelivery.modelConfig.Model) : null;
    if (input.expectedModelProof !== undefined && input.expectedModelProof !== (localModel?.proof ?? null)) {
      throw portableError('PUBLICATION_PREVIEW_CHANGED', '模型连接已变化，请重新确认发布');
    }
    const resolved = managed ? null : await resolveDeploymentCredentials({ zip, models, adapters, credentials, configuration, env });
    if (!managed) createContainerDeploymentEnvironment({ zip, expectedSha256: source.sha256, runtimeToken: randomBytes(32).toString('hex'), credentials: resolved, bundleSource: source });
    const plan = { agentId, agentName: frozen.metadata.name || agentId,
      agentDescription, buildId, bundleId, bundleSha256: zip ? sha256(zip) : null,
      revision: frozen.metadata.revision, runtime, image, catalogRevision: catalog.revision, region: catalog.region, environment: catalog.environment,
      deploymentType, ...(managed ? { bundleUploadId } : {}), runtimeVersion: image.version, managedManifest: managedDelivery?.manifest || null,
      managedManifestSha256: managedDelivery?.manifest ? sha256(managedDelivery.manifest) : null,
      managedModelConfig: localModel ? { Model: localModel.config.Model, Mode: localModel.config.Mode } : managedDelivery?.modelConfig || null,
      managedComponentConfig: managedDelivery?.componentConfig || null,
      bundleArtifact: managed && bundleRequired ? {
        Format: 'agentkit.ks3-bundle/v1', Bucket: source.bucket, ObjectKey: source.objectKey, Region: catalog.region,
        SHA256: source.sha256, Bytes: source.bytes, AgentId: source.agentId, BuildId: source.buildId, BundleId: source.bundleId,
      } : null,
      resources, bucket: source?.bucket || null, storageEndpoint: source?.endpoint || null, credentialScope: credentialScope(values),
      identity: { kind: identity.kind, accountId: identity.accountId, userUuid: identity.userUuid, userName: identity.userName },
      resourceCounts: managedDelivery?.resourceCounts || { models: manifest.resources.profiles.length, mcps: manifest.resources.mcps.length, skills: manifest.resources.skills.length, remote: manifest.resources.remote.length },
      bundleRequired };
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
          if (connection.data.Status !== 'connected') throw portableError('KSXC_WPS_CONNECTION_REQUIRED', '请先在「设置 → 模型 → 提供商 → KSXC → 托管 Agent」登录 WPS 企业账号。');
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
    const fingerprint = managed ? createHmac('sha256', previewKey).update(JSON.stringify([plan, managedEnvironment, localModel?.proof])).digest('hex')
      : sha256(JSON.stringify(plan));
    return { plan, zip, source, resolved, managedEnvironment, values, fingerprint, ksxcDraft, localModel };
  }
  async function prepare(input) {
    await client.checkDeploymentPermission('create');
    await store.preflight();
    const { plan, fingerprint, localModel } = await assemble(input, true, { creating: true });
    const { credentialScope: _, bucket, storageEndpoint, ...preview } = plan;
    return { ...preview, previewId: fingerprint, releaseId: plan.image.id,
      warnings: [...plan.image.notices,
        ...(localModel ? [`将本机连接的 API Key 提交给云端（${localModel.label}）`] : []),
        '单副本按所选规格创建；费用以平台实际计费为准', plan.resources.storageGiB
          ? `持久化存储 ${plan.resources.storageGiB} GiB；按天计费，删除实例前请备份需要保留的历史`
          : '使用临时存储，实例重建会丢失对话历史'] };
  }
  async function owned(id, { refreshInitial = false } = {}) {
    const record = await store.get(id);
    if (!record) throw portableError('DEPLOYMENT_NOT_FOUND', '部署记录不存在');
    const { values } = await configuration.resolve();
    if (!credentialScopes(values).includes(record.plan.credentialScope)) throw portableError('DEPLOYMENT_ACCOUNT_CHANGED', '当前云端凭证或环境与部署记录不同，请切回原配置后管理');
    // Only previews can trigger the serialized refresh. The apply path already
    // holds this deployment's lock and must validate the confirmed version.
    if (refreshInitial && awaitingInitialVersion(record)) {
      await refresh(id);
      return owned(id);
    }
    return record;
  }
  async function detail(record, { repair = false, includeApiKey = true, allowHistory = false } = {}) {
    if (!cloudId(record.cloudAgentId)) throw portableError('DEPLOYMENT_CREATE_UNCONFIRMED', '创建结果尚未确认，请先核对云端记录');
    const result = (await client.forAgent(record.cloudAgentId).get(includeApiKey ? { IncludeApiKey: true } : {})).data;
    const serving = allowHistory && observedReceiptVersion(record, result);
    try { verifyDeploymentRemote(result, serving ? { ...record, plan: serving.plan } : currentDeployment(record)); }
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
  async function uploadBundle(zip, source, values) {
    const storage = storageFactory({ accessKey: values.cloudAccessKey, secretKey: values.cloudSecretKey, sessionToken: values.cloudSessionToken, fetchImpl });
    await storage.upload(zip, source);
  }
  async function advance(record, prepared) {
    try {
      const identity = await client.inspectIdentity({ forceRefresh: true });
      if (identity.kind !== 'subaccount' || identity.userUuid !== record.plan.identity.userUuid || identity.accountId !== record.plan.identity.accountId) {
        throw portableError('CLOUD_SUBACCOUNT_REQUIRED', '部署身份已变化，请重新核验子账号后提交');
      }
      const admission = await configuration.resolve();
      if (!credentialScopes(admission.values).includes(record.plan.credentialScope)) throw portableError('DEPLOYMENT_ACCOUNT_CHANGED', '云端配置已变化，请重新检查部署');
      await client.checkDeploymentPermission('create', null, { configuration: admission });
      let source = null;
      if (record.plan.bundleRequired) {
        if (!await store.claim(record.id, 'upload')) return;
        source = prepared.source;
        await store.update(record.id, { state: 'UPLOADING', source });
        await uploadBundle(prepared.zip, source, admission.values);
        await store.update(record.id, { state: 'UPLOADED' });
      }
      const { values } = await configuration.resolve();
      if (!credentialScopes(values).includes(record.plan.credentialScope)) throw portableError('DEPLOYMENT_ACCOUNT_CHANGED', '云端配置已变化，已停止创建');
      const { image, resources, runtime, name, deploymentType } = record.plan;
      const environment = deploymentType === 'ManagedRuntime'
        ? prepared.managedEnvironment
        : createContainerDeploymentEnvironment({ zip: prepared.zip, expectedSha256: source.sha256,
          runtimeToken: randomBytes(32).toString('hex'), credentials: prepared.resolved, bundleSource: source })
          .filter(item => !PLATFORM_CREDENTIAL_NAMES.has(item.Key));
      if (!await store.claim(record.id, 'create')) return;
      await store.update(record.id, { state: 'CREATING' });
      const result = await client.createAgent(deploymentType === 'ManagedRuntime' ? {
        Name: name, Description: record.plan.agentDescription, Framework: runtime,
        Region: record.plan.region, DeploymentType: 'ManagedRuntime',
        ManagedRuntimeConfig: { Manifest: record.plan.managedManifest, RuntimeName: runtime, RuntimeVersion: record.plan.runtimeVersion,
          ...(record.plan.bundleArtifact ? { StudioBundleArtifact: record.plan.bundleArtifact } : {}) },
        ...(record.plan.managedModelConfig ? { ModelConfig: prepared.localModel?.config ?? record.plan.managedModelConfig } : {}),
        ...(record.plan.managedComponentConfig ? { ComponentConfig: record.plan.managedComponentConfig } : {}),
        ...(record.plan.ksxcWpsLink ? { KsxcWpsLink: { Action: 'link' } } : {}),
        Resource: { Cpu: resources.cpu, Memory: resources.memoryGiB }, Scaling: { MinReplicas: 1, MaxReplicas: 1, QpsPerInstance: 10 },
        ...(deploymentStorage(resources) ? { Storage: deploymentStorage(resources) } : {}),
        Network: { EnablePublicAccess: true, EnableVpcAccess: false }, Access: { AuthType: 'ApiKey', IsPrivate: true },
        Advanced: { IsPrivate: true, EnableObservability: true, Tags: ['agentkit-studio', 'managed-runtime'], EnvironmentVariables: environment }, AutoPay: true,
      } : {
        Name: name, Description: record.plan.agentDescription, Framework: runtime === 'codex' ? 'codex' : 'harness',
        Region: record.plan.region, DeploymentType: 'Container',
        ContainerConfig: { ImageType: 'Personal', NameSpace: image.namespace, ImageRepo: image.repository, ImageVersion: image.version,
          ImageAddr: image.image, Visibility: 'public', RequireCredential: false, Port: image.port },
        Resource: { Cpu: resources.cpu, Memory: resources.memoryGiB }, Scaling: { MinReplicas: 1, MaxReplicas: 1, QpsPerInstance: 10 },
        ...(deploymentStorage(resources) ? { Storage: deploymentStorage(resources) } : {}),
        Network: { EnablePublicAccess: true, EnableVpcAccess: false }, Access: { AuthType: 'ApiKey', IsPrivate: true },
        Advanced: { IsPrivate: true, EnableObservability: true, Tags: ['agentkit-studio'], EnvironmentVariables: environment }, AutoPay: true,
      }, { requestId: record.requestId }, admission);
      if (!cloudId(result.data?.AgentId)) throw portableError('DEPLOYMENT_CREATE_UNCONFIRMED', '平台未返回有效 AgentId，请核对创建结果');
      // Remove the draft superseded by this deployment, preserving a concurrent edit.
      if (prepared.ksxcDraft && ksxcAuthDrafts.get(record.plan.agentId) === prepared.ksxcDraft) ksxcAuthDrafts.delete(record.plan.agentId);
      await store.update(record.id, { cloudAgentId: result.data.AgentId, state: 'PROVISIONING' });
      await refresh(record.id);
    } catch (error) {
      const latest = await store.get(record.id);
      const state = latest.state === 'CREATING' && !deploymentPermissionMessages[error?.code] && !deploymentRejections[error?.code] ? 'CREATE_UNKNOWN' : latest.cloudAgentId ? 'ACTION_REQUIRED' : latest.state === 'UPLOADING' ? 'UPLOAD_UNKNOWN' : 'FAILED';
      await store.update(record.id, { state, failure: failure(error) });
      throw portableError(failure(error).code, failure(error).message);
    }
    return { deploymentId: record.id, summary: record.id };
  }
  async function create(input) {
    await client.checkDeploymentPermission('create');
    const prepared = await assemble(input, false, { creating: true });
    if (input.previewId !== prepared.fingerprint) throw portableError('DEPLOYMENT_PREVIEW_STALE', '部署版本、身份或环境已变化，请重新检查后确认');
    const plan = { ...prepared.plan, name: prepared.plan.agentName };
    const { record, created } = await store.create(plan, input.idempotencyKey);
    if (created || record.state === 'PREPARED') {
      await operations.submit({ kind: 'deployment', resourceId: plan.agentId, idempotencyKey: `deploy-${record.id}`, requestFingerprint: record.fingerprint,
        metadata: { deploymentId: record.id, agentName: plan.agentName, revision: plan.revision }, runner: () => advance(record, prepared) });
    }
    return publicRecord(record);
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
    if (!record.cloudAgentId && ['PREPARED', 'UPLOADING', 'UPLOADED', 'CREATING'].includes(record.state)) {
      await operations.ready;
      const jobs = await operations.list({ kind: 'deployment', resourceId: record.plan.agentId });
      if (!jobs.some(job => job.metadata?.deploymentId === id && ['queued', 'running'].includes(job.status))) {
        // Re-read after the operation check: its runner may just have finished.
        record = await owned(id);
        if (!record.cloudAgentId && ['PREPARED', 'UPLOADING', 'UPLOADED', 'CREATING'].includes(record.state)) {
          const state = record.state === 'CREATING' ? 'CREATE_UNKNOWN' : record.state === 'UPLOADING' ? 'UPLOAD_UNKNOWN' : 'FAILED';
          return publicRecord(await store.update(id, { state, failure: { code: 'DEPLOYMENT_CREATE_INTERRUPTED',
            message: '本机创建流程已中断，请在智能体详情的「发布」页核对云端结果' } }));
        }
      }
    }
    if (!record.cloudAgentId || record.state === 'DELETED') return publicRecord(record);
    try {
      const managed = record.plan.deploymentType === 'ManagedRuntime';
      const remote = await detail(record, { includeApiKey: !managed, allowHistory: managed }), basic = remote.Basic;
      const phase = remote.DeploymentState?.Phase;
      const checking = /^\d+\/\d+ pods running, waiting for readiness$/i.test(basic.Message);
      const cloudPhase = checking ? 'HEALTH_CHECKING' : String(phase || basic.Phase || '');
      const stepLabel = checking ? '正在检查服务健康状态' : phase === 'PENDING' ? '等待云端分配资源'
        : basic.Message === 'Waiting for replicas to be ready' ? '等待实例就绪'
          : phase === 'DEPLOYING' ? '等待目标版本生效' : null;
      const common = { cloudStatus: String(basic.Status || ''), cloudPhase, stepLabel,
        readyReplicas: Number(basic.ReadyReplicas || 0), lastCheckedAt: new Date().toISOString(), failure: null };
      // Basic can still report CREATING (or RUNNING on v1) after the platform
      // fails the desired revision. Never attribute an old error to a new apply.
      const desired = remote.DeploymentState?.DesiredVersionId;
      const updating = pendingRollout(record);
      const applies = updating ? desired === record.rollout.targetVersion
        : !record.platformVersionId && !record.activeVersion && !remote.DeploymentState?.ObservedVersionId;
      if (managed && phase === 'FAILED' && remote.DeploymentState.Ready === false && desired && applies
        && !['DELETING', 'DELETE_UNKNOWN', 'DELETED'].includes(record.state) && !['DELETING', 'DELETED'].includes(basic.Status)) {
        const failed = { code: remote.DeploymentState.Error?.Code === 'RUNTIME_DEPLOYMENT_FAILED'
          ? 'RUNTIME_DEPLOYMENT_FAILED' : 'DEPLOYMENT_TARGET_FAILED',
          message: '云端报告目标版本部署失败，请查看实例状态和启动日志。' };
        return publicRecord(await store.update(id, { ...common, stepLabel: null, failure: failed,
          state: updating ? 'ACTION_REQUIRED' : 'FAILED',
          ...(updating ? { rollout: { ...record.rollout, status: 'FAILED', failure: failed } } : {}) }));
      }
      if (['FAILED', 'DELETED'].includes(basic.Status)) return publicRecord(await store.update(id, { ...common, state: basic.Status }));
      if (['DELETING', 'DELETE_UNKNOWN'].includes(record.state)) return publicRecord(await store.update(id, { ...common, failure: record.failure }));
      // A platform rollback can restore an earlier bundle without a local rollout.
      // Only move the pointer to a verified receipt. Keep publication history intact.
      const restored = managed && !updating && basic.Status === 'RUNNING'
        && remote.DeploymentState?.ObservedVersionId !== (record.activeVersion || record).platformVersionId
        && observedReceiptVersion(record, remote);
      if (['RUNNING', 'UPDATING'].includes(basic.Status) && common.readyReplicas > 0) {
        try { verifyDeploymentStorage(remote, restored || currentDeployment(record)); }
        catch (error) { return publicRecord(await store.update(id, { ...common, state: 'ACTION_REQUIRED', failure: failure(error) })); }
      }
      const rolloutState = await rollouts.refresh(record, remote, common);
      if (rolloutState) return publicRecord(rolloutState);
      if (managed) {
        // The platform owns Pod readiness. The desktop may have no route to the runtime.
        const state = basic.Status === 'RUNNING' ? 'READY' : basic.Status === 'UPDATING'
          ? (common.readyReplicas > 0 ? 'AVAILABLE_UPDATING' : 'UPDATING') : basic.Status === 'DELETING' ? 'DELETING' : 'STARTING';
        const version = state === 'READY' && !record.activeVersion && !record.platformVersionId
          && readyManagedDeployment(remote, currentDeployment(record).plan);
        return publicRecord(await store.update(id, { ...common, state, endpoint: endpointFor(remote, record), tokenBound: false,
          ...(restored && { activeVersion: restored }),
          ...(version ? { ...version, platformVersionConfirmedAt: common.lastCheckedAt } : {}) }));
      }
      const key = remote.QuickAccess?.ApiKey;
      if (typeof key !== 'string' || key.length < 24 || key.includes('*')) return publicRecord(await store.update(id, { ...common, state: 'PROVISIONING' }));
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
      if (record.state === 'PROVISIONING' && record.cloudAgentId && cloudAgentGone(error)) {
        return publicRecord(await store.update(id, { lastCheckedAt: new Date().toISOString(),
          cloudPhase: 'WAITING_FOR_RECORD', stepLabel: '已收到实例 ID，等待云端同步',
          failure: null }));
      }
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
      await store.update(id, { state: 'DELETING', failure: null });
      try {
        const result = await client.forAgent(record.cloudAgentId).remove();
        if (!deletionState(result?.data ?? result, record.cloudAgentId))
          throw portableError('DEPLOYMENT_DELETE_UNCONFIRMED', '云端尚未确认删除，请刷新核对。');
      }
      catch (error) {
        // 404 here means the cloud agent is already gone; the local record is safe to drop.
        if (cloudAgentGone(error)) return publicRecord(await store.update(id, { state: 'DELETED', failure: null, lastCheckedAt: new Date().toISOString() }));
        // Only a matching, explicit rejection permits another user-confirmed
        // request. Keep the durable claim for timeouts and ambiguous replies.
        if (error?.action === 'DeleteAgent' && ['DEPLOYMENT_DELETE_REJECTED', 'DEPLOYMENT_DELETE_BUSY'].includes(error.code)) {
          await store.update(id, { state: record.state, failure: record.failure || null });
          await store.releaseRejectedDelete(id);
          throw portableError(error.code, deploymentRejections[error.code]);
        }
        await store.update(id, { state: 'DELETE_UNKNOWN', failure: failure(error) });
      }
      return refreshState(id);
    });
  }
  async function reconcile(id, automatic = false) {
    return exclusive(id, async () => {
      const record = await owned(id);
      if (record.cloudAgentId) return refreshState(id);
      if (!['CREATE_UNKNOWN', 'CREATING'].includes(record.state)) return publicRecord(record);
      await bindLostCreation(record, automatic);
      return refreshState(id);
    });
  }
  async function bindLostCreation(record, automatic) {
    const response = await client.findByName(record.plan.name);
    const agents = response.data?.Agents;
    if (!Array.isArray(agents) || Number(response.data?.Total || 0) > agents.length) throw portableError('DEPLOYMENT_CREATE_UNCONFIRMED', '创建记录查询不完整，请保留记录并核对云端结果');
    const matches = agents.filter(item => (item.Basic?.Name || item.Name) === record.plan.name);
    if (matches.length !== 1) throw portableError('DEPLOYMENT_CREATE_UNCONFIRMED', matches.length ? '发现多条同名记录，请人工核对创建请求' : '暂未找到唯一创建结果；保持待确认，不重新创建');
    const cloudAgentId = matches[0].Basic?.AgentId || matches[0].AgentId;
    if (!cloudId(cloudAgentId)) throw portableError('DEPLOYMENT_CREATE_UNCONFIRMED', '候选创建记录缺少有效身份');
    const candidate = { ...record, cloudAgentId };
    const remote = await detail(candidate, { includeApiKey: false });
    // Never adopt a retired instance or another workspace's binding on a name match.
    const taken = (await store.list()).some(item => item.id !== record.id && item.cloudAgentId === cloudAgentId);
    const created = Date.parse(remote.Basic.CreatedAt), started = Date.parse(record.createdAt);
    const stale = created < started - 1000 || ['DELETED', 'DELETING'].includes(remote.Basic.Status);
    if (taken || stale || (automatic && !(created >= started - 1000 && created <= started + 180_000
      && remote.Basic.Creator && remote.Basic.Creator === record.plan.identity.userName
      && remote.Basic.Description === record.plan.agentDescription
      && remote.Basic.Status === 'RUNNING' && readyManagedDeployment(remote, record.plan)))) {
      throw portableError('DEPLOYMENT_CREATE_UNCONFIRMED', '无法确认该实例属于本次创建，请核对发布时间、版本和创建人。');
    }
    await owned(record.id);
    await store.update(record.id, { cloudAgentId, state: 'PROVISIONING', failure: null });
  }
  async function logs(id, signal) {
    const record = await owned(id), remote = await remoteOrRetire(record);
    return { deploymentId: id, ...await readDeploymentLogs(client.forAgent(record.cloudAgentId), remote, null, signal) };
  }
  async function runtimeLogs({ agentId, instance = '', listOnly = false, release, range } = {}, signal) {
    if (!cloudId(agentId) || typeof instance !== 'string' || instance.length > 253 || (release != null && (listOnly || instance || range != null))
      || (range != null && (listOnly || !Number.isSafeInteger(range.startTime) || !Number.isSafeInteger(range.endTime)
        || range.startTime <= 0 || range.startTime >= range.endTime))) {
      throw portableError('INVALID_QUERY', '实例日志查询无效');
    }
    const resolved = await configuration.resolve(), scope = await workbenchScope(resolved);
    const agent = client.forAgent(agentId, resolved);
    const { data: remote } = await agent.get(listOnly ? {} : { IncludeApiKey: true }, { signal });
    if (remote?.Basic?.AgentId !== agentId || remote.Deployment?.DeploymentType !== 'ManagedRuntime'
      || !isManagedRuntimeType(managedDeclaration(remote).runtime.Name)) throw portableError('DEPLOYMENT_LOGS_UNAVAILABLE', '当前范围内找不到所选托管实例');
    const instances = [], records = [];
    // A failed rollout may never have produced a live Pod. Query its history directly.
    if (release == null) {
      for (let page = 1; ; page++) {
        const { data } = await agent.instances({ Page: page, PageSize: 100 }, { signal });
        if (!Array.isArray(data?.Instances) || !Number.isSafeInteger(data.Total) || data.Total < 0
          || (data.AgentId && data.AgentId !== agentId) || (data.Page != null && data.Page !== page)
          || data.Instances.some(item => !item || (item.AgentId && item.AgentId !== agentId))) {
          throw portableError('DEPLOYMENT_LOGS_UNAVAILABLE', '无法核对当前 Agent 的实例列表');
        }
        for (const item of data.Instances) {
          const name = item.InstanceName || item.InstanceId;
          if (typeof name !== 'string' || !name) continue;
          instances.push(name);
          if (listOnly) {
            const { Status, Version, Spec, Restarts, CreatedAt } = item;
            records.push({ name, Status, Version, Spec, Restarts, CreatedAt });
          }
        }
        if (data.Instances.length < 100 || page * 100 >= data.Total) break;
      }
    }
    const unavailable = Boolean(instance && !instances.includes(instance));
    const tail = listOnly || unavailable ? { lines: [], total: 0 } : await readDeploymentLogs(agent, remote, instance, signal, release, range);
    if (await workbenchScope() !== scope) throw portableError('DEPLOYMENT_ACCOUNT_CHANGED', '云端范围已切换，请重新读取实例日志');
    return listOnly ? { agentId, records } : { agentId, instance, instances, unavailable, ...tail };
  }
  const rollouts = createDeploymentRollouts({ store, owned, detail, images, assemble, portableBundles, models, adapters, credentials, configuration, env,
    client, operations, fetchImpl, uploadBundle, exclusive, failure, endpointFor });
  const agents = createDeploymentAgents({ store, build, portableBundles, configuration, owned, detail, endpointFor, fetchImpl, serverClientPromise });
  const verification = createDeploymentVerification({ store, owned, detail, agents, client, configuration, fetchImpl });
  async function workbenchScopes(resolved) {
    const { values } = resolved ?? await configuration.resolve();
    if (!values.cloudAccessKey || !values.cloudSecretKey) throw portableError('DEPLOYMENT_SCOPE_UNAVAILABLE', '尚未配置当前云端凭证');
    return credentialScopes(values);
  }
  async function workbenchScope(resolved) {
    return (await workbenchScopes(resolved))[0];
  }
  async function workbenchReceipts(resolved) {
    const [scopes, records] = await Promise.all([workbenchScopes(resolved), store.list()]);
    return records.filter(record => scopes.includes(record.plan.credentialScope)).map(publicRecord);
  }
  async function draftsWithoutActiveReceipts(localIds) {
    const unlinked = new Set(localIds);
    for (const { plan, state } of await store.list()) {
      if (state === 'DELETED') continue;
      if (!plan.agentId) return new Set();
      unlinked.delete(plan.agentId);
    }
    return unlinked;
  }
  function proveDraft(scope, candidate) {
    const proof = createHmac('sha256', previewKey).update(JSON.stringify([
      scope, candidate.source, candidate.manifestSha256, candidate.definition.metadata.id,
    ])).digest('hex');
    return { ...candidate, proof };
  }
  async function draftRestoreSource({ cloudAgentId, deploymentId }, signal) {
    if (!cloudId(cloudAgentId)) throw restoreSourceUnavailable();
    if (deploymentId == null) {
      let scopes, remote;
      try {
        scopes = await workbenchScopes();
        remote = (await client.forAgent(cloudAgentId).get({}, { signal })).data;
        if (await workbenchScope() !== scopes[0]) throw restoreSourceUnavailable();
      } catch {
        signal?.throwIfAborted();
        throw restoreSourceUnavailable();
      }
      signal?.throwIfAborted();
      const scope = scopes[0];
      if ((await store.list()).some(row => scopes.includes(row.plan.credentialScope) && row.cloudAgentId === cloudAgentId && row.state !== 'DELETED')) {
        throw restoreSourceUnavailable('此实例已有本机部署记录，请刷新后从对应部署恢复。');
      }
      for (const key of scopes.slice(1)) {
        const legacyId = cloudDeclarationDraftId(key, cloudAgentId);
        if (await localStore?.get(legacyId)) {
          throw portableError('AGENT_RESTORE_DRAFT_EXISTS', '当前工作区已存在同一个 Agent 的草稿');
        }
      }
      const candidate = readCloudDeclarationDraft({ cloudAgentId, remote, scope });
      // Older Studio releases removed local revisions on deletion. A retained
      // build still reserves its revision even on the first import after upgrade.
      const builds = await build?.list(candidate.definition.metadata.id) || [];
      candidate.highestBuildRevision = builds.reduce((highest, item) => Number.isSafeInteger(item.revision)
        ? Math.max(highest, item.revision) : highest, 0);
      return proveDraft(scope, candidate);
    }
    if (!/^dep_[a-f0-9]{32}$/.test(deploymentId)) throw restoreSourceUnavailable();
    let record, remote;
    try {
      record = await owned(deploymentId);
      if (record.cloudAgentId !== cloudAgentId || record.state !== 'READY' || pendingRollout(record)
        || record.plan.deploymentType !== 'ManagedRuntime') throw restoreSourceUnavailable();
      remote = (await client.forAgent(cloudAgentId).get({}, { signal })).data;
    } catch {
      signal?.throwIfAborted();
      throw restoreSourceUnavailable();
    }
    const serving = observedReceiptVersion(record, remote);
    const effective = serving ? { ...record, activeVersion: serving } : record;
    let candidate;
    if (currentDeployment(effective).plan.adopted) {
      if (!serving) throw restoreSourceUnavailable();
      verifyDeploymentRemote(remote, currentDeployment(effective));
      const scope = (await workbenchScopes()).find(key => cloudDeclarationDraftId(key, cloudAgentId) === record.plan.agentId);
      if (!scope) throw restoreSourceUnavailable();
      candidate = readCloudDeclarationDraft({ cloudAgentId, remote, scope });
      candidate.source.deploymentId = record.id;
      candidate.highestBuildRevision = (await build.list(record.plan.agentId)).reduce((highest, item) =>
        Number.isSafeInteger(item.revision) ? Math.max(highest, item.revision) : highest, 0);
    } else {
      candidate = await readRecoverableDraft({ record: effective, remote, build, adapters, signal });
    }
    const current = await owned(deploymentId).catch(() => null);
    if (current?.cloudAgentId !== cloudAgentId || current.state !== 'READY' || pendingRollout(current)
      || (current.activeVersion?.id || null) !== (record.activeVersion?.id || null)) throw restoreSourceUnavailable();
    return proveDraft(record.plan.credentialScope, candidate);
  }
  async function describeCandidate(definition, resources) {
    const { spec } = definition;
    // The publication preview must reject unsupported MCP bindings before the
    // operator confirms, never after the frozen build inside the runner.
    const { mcpServers } = await resolveManagedMcpServers(spec.bindings || {}, { adapters, credentials, env });
    if (mcpServers.length) validateDeploymentResources({ mcp_servers: mcpServers });
    // KSXC only accepts declarative deployments. Name the local-file bindings
    // that would force a bundle at preview time; assemble keeps the authority.
    if (spec.runtime.type === 'ksxc' && managedBundleRequired(definition)) {
      const blockers = ksxcBundleBlockers(definition);
      throw portableError('KSXC_DEPLOYMENT_UNSUPPORTED',
        `KSXC 仅支持声明式托管部署：${blockers.join('、')}需要运行包，暂不能随 KSXC 发布。请移除该绑定后重新发布。`);
    }
    const { profiles } = (await managedManifestSnapshot(definition, models)).resources;
    const primary = profiles.find(profile => profile.default) || profiles[0];
    const model = spec.runtime.type === 'ksxc' ? ksxcAgentPreference(spec) : primary?.modelName;
    const { policy, allowedModes } = managedConversationPolicy(spec.runtime.type);
    return { model: model || null, bindings: publicationBindings(spec), resources,
      permissions: { modelAuthorization: declaredAuth(spec), execution: policy.permissionMode, approval: policy.approvalPolicy, allowedModes } };
  }
  async function describeRunning(record, remote, signal) {
    const { plan, cloudAgentId } = record;
    const frozen = await build.resolve(plan.agentId, plan.buildId).catch(() => null);
    const deployment = remote.Deployment;
    const liveResource = deployment?.Resource, scaling = deployment?.Scaling;
    const positive = value => Number.isFinite(value) && value > 0;
    const resources = {
      cpu: positive(liveResource?.Cpu) ? liveResource.Cpu : plan.resources.cpu,
      memoryGiB: positive(liveResource?.Memory) ? liveResource.Memory : plan.resources.memoryGiB,
      replicas: positive(scaling?.MinReplicas) ? scaling.MinReplicas : plan.resources.replicas,
      ...(positive(scaling?.MaxReplicas) ? { maxReplicas: scaling.MaxReplicas } : {}),
      storageGiB: positive(deployment?.Storage?.SizeGi) ? deployment.Storage.SizeGi : deployment?.Storage === null ? 0 : plan.resources.storageGiB,
    };
    let connection;
    try { connection = await agents.connect(cloudAgentId, { conversation: true, signal }); }
    catch { signal?.throwIfAborted(); }
    const execution = readExecutionPolicy(connection?.executionPolicy);
    const allowedModes = connection?.allowedPermissionModes?.map(readExecutionMode).filter(Boolean) || [];
    return {
      model: remote.ModelConfig?.Model || remote.Deployment?.ModelConfig?.Model || plan.managedModelConfig?.Model || null,
      bindings: publicationBindings(frozen?.spec),
      resources,
      permissions: { modelAuthorization: plan.ksxcWpsLink ? KSXC_CLOUD_WPS_AUTH : declaredAuth(frozen?.spec),
        execution: execution?.permissionMode || readExecutionMode(connection?.defaultPermissionMode), approval: execution?.approvalPolicy || null,
        allowedModes },
    };
  }
  const sign = intent => createHmac('sha256', previewKey).update(JSON.stringify(intent)).digest('hex');
  const cloudRollback = createCloudVersionRollback({ configuration, client, scopeFor: workbenchScope, sign });
  const publication = createDeploymentPublications({ localStore, store, operations, build, images, client, scopeFor: workbenchScope,
    scopesFor: workbenchScopes, defaultResources: shapeOf, sign,
    owned, detail, prepare, create, rollouts, refresh, reconcile, exclusive, describeCandidate, describeRunning, publicationBindings, resolveCreateModel });
  return { prepare, create, prepareUpdate: rollouts.prepare, applyUpdate: rollouts.apply, refresh, repairAccess, reconcile, logs, runtimeLogs, remove, agents, get: async id => publicRecord(await owned(id)),
    ...publication, ...cloudRollback,
    workbenchReceipts, draftsWithoutActiveReceipts, workbenchScope, draftRestoreSource, verify: verification.verify, verifications: verification.list,
    list: async () => ({ items: (await store.list()).map(publicRecord) }) };
}
