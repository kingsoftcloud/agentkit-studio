import { managedDeclaration, managedRuntimeReceipt, observedManagedDeployment } from './deployment-versions.mjs';
import { DSH_MANIFEST_FORMAT, readManagedDraftFields } from './managed-runtime-manifest.mjs';
import { portableError, rejectInlineSecrets, sha256 } from './portable-resources.mjs';
import { isManagedRuntimeType } from './runtime-types.mjs';

const definitionFields = new Set(['description', 'runtime', 'instructions', 'security', 'bindings', 'memory', 'context', 'subAgents', 'sub_agents', 'studioDeployment']);
const privateField = /^(?:private.?key|client.?secret|passphrase|(?:access|refresh|runtime|session).?token|secret|credentials?|env|environment(?:.?variables)?|acl|audit.?log)$/i;
const referenceField = /^(?:credential|secret|api.?key)(?:.?name|.?ref)$/i;
const referenceName = /^[A-Za-z0-9_./:-]{1,160}$/;
const platformPlugin = '@kingsoftcloud/agentkit-studio/platform-resources';
const platformKinds = new Set(['knowledge-base', 'memory-instance', 'skill-space']);

export const restoreSourceUnavailable = (message = '当前无法核对该云端 Agent 的运行版本，请刷新后重试') =>
  portableError('AGENT_RESTORE_SOURCE_UNAVAILABLE', message);
const unsafeDefinition = () => portableError('AGENT_RESTORE_DEFINITION_UNSUPPORTED', '冻结定义含有当前无法安全恢复的配置，未创建本地草稿');

function checkReferences(value) {
  if (!value || typeof value !== 'object') return;
  for (const [key, entry] of Object.entries(value)) {
    if (privateField.test(key) || ['__proto__', 'constructor', 'prototype'].includes(key)) throw unsafeDefinition();
    if (referenceField.test(key)) {
      if (typeof entry !== 'string' || !referenceName.test(entry)) throw unsafeDefinition();
    } else if (/^env_?refs$/i.test(key)) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry) || Object.values(entry).some(ref => typeof ref !== 'string' || !referenceName.test(ref))) throw unsafeDefinition();
    } else {
      if (typeof entry === 'string' && /^(?:url|endpoint(?:Url)?|baseUrl)$/i.test(key)) {
        const url = URL.canParse(entry) ? new URL(entry) : null;
        if (url && (url.username || url.password || [...url.searchParams.keys()].some(name => /credential|token|signature|secret|password|authorization|(?:api|access)[_-]?key/i.test(name)))) throw unsafeDefinition();
      }
      checkReferences(entry);
    }
  }
}

async function checkDependencies(bindings, adapters, signal) {
  for (const plugin of bindings.plugins || []) {
    if (plugin?.enabled === false) continue;
    if (plugin?.pluginRef !== platformPlugin || !platformKinds.has(plugin.config?.binding?.resource?.kind)) {
      throw portableError('AGENT_RESTORE_DEPENDENCY_UNAVAILABLE', '无法确认冻结定义所需的插件，请在具备该插件的 Studio 中恢复');
    }
  }
  try {
    for (const mcp of bindings.mcpServers || []) await adapters.describeMcp(mcp);
    for (const skill of bindings.skills || []) await adapters.loadSkill(skill);
  } catch {
    signal?.throwIfAborted();
    throw portableError('AGENT_RESTORE_DEPENDENCY_UNAVAILABLE', '冻结定义要求的 MCP 或 Skill 当前不可读取');
  }
}

export async function readRecoverableDraft({ record, remote, build, adapters, signal }) {
  const active = record.activeVersion;
  const plan = active?.plan || record.plan;
  const state = remote?.DeploymentState;
  const cloudVersionId = state?.ObservedVersionId;
  const expectedVersionId = active ? active.platformVersionId : record.platformVersionId;
  const expectedDigest = active ? active.manifestSha256 : record.manifestSha256;
  const { deployment, runtime, manifest } = managedDeclaration(remote);
  if (plan.deploymentType !== 'ManagedRuntime' || deployment.DeploymentType !== 'ManagedRuntime'
    || !/^ar-local-[a-f0-9]{16}$/.test(plan.agentId)
    || remote.Basic?.AgentId !== record.cloudAgentId || remote.Basic?.Name !== plan.name || remote.Basic?.Status !== 'RUNNING'
    || state?.Ready !== true || !/^[A-Za-z0-9_.:-]{1,128}$/.test(cloudVersionId || '') || state.DesiredVersionId !== cloudVersionId
    || (expectedVersionId && cloudVersionId !== expectedVersionId) || (expectedDigest && runtime.ManifestSha256 !== expectedDigest)
    || runtime.ManifestFormat !== DSH_MANIFEST_FORMAT || typeof manifest !== 'string'
    || (runtime.StudioBundleArtifact?.SHA256 || null) !== (plan.bundleSha256 || null)
    || !managedRuntimeReceipt(remote, plan)) throw restoreSourceUnavailable();

  let definition;
  try { definition = await build.resolve(plan.agentId, plan.buildId); } catch { throw restoreSourceUnavailable(); }
  if (definition?.metadata?.id !== plan.agentId || definition.metadata.local !== true
    || !Number.isSafeInteger(plan.revision) || plan.revision < 1 || definition.metadata.revision !== plan.revision
    || typeof definition.metadata.name !== 'string' || definition.spec?.runtime?.type !== plan.runtime
    || !definition.spec.bindings || typeof definition.spec.bindings !== 'object' || Array.isArray(definition.spec.bindings)) throw restoreSourceUnavailable();
  if (Object.keys(definition.spec).some(key => !definitionFields.has(key))) throw unsafeDefinition();
  try { rejectInlineSecrets(definition.spec); } catch { throw unsafeDefinition(); }
  checkReferences(definition.spec);
  await checkDependencies(definition.spec.bindings, adapters, signal);
  const highestBuildRevision = (await build.list(plan.agentId)).reduce((highest, item) =>
    Number.isSafeInteger(item.revision) ? Math.max(highest, item.revision) : highest, plan.revision);
  signal?.throwIfAborted();
  return {
    source: { cloudAgentId: record.cloudAgentId, deploymentId: record.id, cloudVersionId, buildId: plan.buildId, revision: plan.revision },
    definition, highestBuildRevision, manifestSha256: runtime.ManifestSha256,
  };
}

export const cloudDeclarationDraftId = (scope, cloudAgentId) =>
  `ar-local-${sha256(JSON.stringify([scope, cloudAgentId])).slice(0, 16)}`;

export function importedCloudAgentId(metadata, scope) {
  const source = metadata?.restoreSource;
  if (!scope || source?.kind !== 'cloud-declaration' || !/^ar-(?!local-)[A-Za-z0-9-]+$/.test(source.cloudAgentId || '')) return null;
  return [scope].flat().some(key => metadata.id === cloudDeclarationDraftId(key, source.cloudAgentId)) ? source.cloudAgentId : null;
}

export function readCloudDeclarationDraft({ cloudAgentId, remote, scope }) {
  const { deployment, runtime, manifest } = managedDeclaration(remote);
  const state = remote?.DeploymentState;
  const midUpdate = Boolean(state) && (state.Ready !== true || state.ObservedVersionId !== state.DesiredVersionId);
  const unavailable = () => restoreSourceUnavailable(midUpdate ? '云端正在发布或更新，请等待完成后重试' : undefined);
  if (remote?.Basic?.AgentId !== cloudAgentId || remote.Basic.Status !== 'RUNNING'
    || deployment.DeploymentType !== 'ManagedRuntime') throw unavailable();
  if (typeof manifest !== 'string' || !manifest.trim()) {
    throw restoreSourceUnavailable('云端未返回可用于生成草稿的运行定义，请检查当前部署版本后重新核对');
  }
  if (!isManagedRuntimeType(runtime.Name)) throw restoreSourceUnavailable();
  const observed = observedManagedDeployment(remote);
  if (!observed || !/^[A-Za-z0-9_.:-]{1,128}$/.test(observed.platformVersionId)) throw unavailable();
  let declaration;
  try { declaration = readManagedDraftFields(manifest, { runtimeName: runtime.Name, runtimeVersion: runtime.Version }); }
  catch { throw portableError('AGENT_RESTORE_DEFINITION_UNSUPPORTED', '云端运行定义暂无法解析，未生成本地草稿'); }
  // The manifest contains a merged runtime prompt. Only project editable
  // definition fields into the local draft; runtime dependencies need rebinding.
  const { name, description = '', prompt } = declaration;
  const id = cloudDeclarationDraftId(scope, cloudAgentId);
  return {
    definition: {
      metadata: { id, name, description },
      spec: { description, runtime: { type: runtime.Name }, instructions: { system: prompt }, bindings: {} },
    },
    source: { kind: 'cloud-declaration', cloudAgentId, deploymentId: null, cloudVersionId: observed.platformVersionId, manifestSha256: observed.manifestSha256 },
    highestBuildRevision: 0,
    manifestSha256: observed.manifestSha256,
  };
}
