import { managedDeclaration, managedRuntimeReceipt } from './deployment-versions.mjs';
import { DSH_MANIFEST_FORMAT } from './managed-runtime-manifest.mjs';
import { portableError, rejectInlineSecrets, sha256 } from './portable-resources.mjs';

const definitionFields = new Set(['description', 'runtime', 'instructions', 'security', 'bindings', 'memory', 'context', 'subAgents', 'sub_agents']);
const privateField = /^(?:private.?key|client.?secret|passphrase|(?:access|refresh|runtime|session).?token|secret|credentials?|env|environment(?:.?variables)?|acl|audit.?log)$/i;
const referenceField = /^(?:credential|secret|api.?key)(?:.?name|.?ref)$/i;
const referenceName = /^[A-Za-z0-9_./:-]{1,160}$/;
const platformPlugin = '@kingsoftcloud/agentkit-studio/platform-resources';
const platformKinds = new Set(['knowledge-base', 'memory-instance', 'skill-space']);
const localAgentPattern = /^ar-local-[a-f0-9]{16}$/;
const cloudAgentPattern = /^ar-(?!local-)[A-Za-z0-9-]{1,61}$/;
const buildPattern = /^build_[a-f0-9]{20}$/;
const digestPattern = /^[a-f0-9]{64}$/;
const releaseHeadContract = 'agentengine.studio-release-head/v1';
const definitionFormat = 'agentkit.studio-release-definition/v1';
const maxDefinitionBytes = 256 * 1024;
const isObject = value => value && typeof value === 'object' && !Array.isArray(value);
const boundedId = (value, maxLength = 128) => typeof value === 'string' && value.length <= maxLength && /^[A-Za-z0-9_.:-]+$/.test(value);

export const restoreSourceUnavailable = () => portableError('AGENT_RESTORE_SOURCE_UNAVAILABLE', '当前无法核对该云端 Agent 的冻结定义，未创建本地草稿');
const unsafeDefinition = () => portableError('AGENT_RESTORE_DEFINITION_UNSUPPORTED', '冻结定义含有当前无法安全恢复的配置，未创建本地草稿');

export function restoredRelease(agent) {
  const { local, id, restoreSource } = agent?.metadata || {};
  return local === true && localAgentPattern.test(id || '') && restoreSource?.type === 'release'
    && typeof restoreSource.cloudAgentId === 'string' && cloudAgentPattern.test(restoreSource.cloudAgentId)
    && digestPattern.test(restoreSource.authorityScope || '') ? restoreSource : null;
}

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

function checkPlugins(bindings) {
  for (const plugin of bindings.plugins || []) {
    if (plugin?.enabled === false) continue;
    if (plugin?.pluginRef !== platformPlugin || !platformKinds.has(plugin.config?.binding?.resource?.kind)) {
      throw portableError('AGENT_RESTORE_DEPENDENCY_UNAVAILABLE', '无法确认冻结定义所需的插件，请在具备该插件的 Studio 中恢复');
    }
  }
}

async function checkDependencies(bindings, adapters, signal) {
  checkPlugins(bindings);
  try {
    for (const mcp of bindings.mcpServers || []) await adapters.describeMcp(mcp);
    for (const skill of bindings.skills || []) await adapters.loadSkill(skill);
  } catch {
    signal?.throwIfAborted();
    throw portableError('AGENT_RESTORE_DEPENDENCY_UNAVAILABLE', '冻结定义要求的 MCP 或 Skill 当前不可读取');
  }
}

function checkFrozenDefinition(definition, { agentId, revision, runtime }) {
  if (definition?.metadata?.id !== agentId || definition.metadata.local !== true
    || !Number.isSafeInteger(revision) || revision < 1 || definition.metadata.revision !== revision
    || typeof definition.metadata.name !== 'string' || definition.spec?.runtime?.type !== runtime
    || !isObject(definition.spec.bindings)) throw restoreSourceUnavailable();
  if (Object.keys(definition.spec).some(key => !definitionFields.has(key))) throw unsafeDefinition();
  try { rejectInlineSecrets(definition.spec); checkReferences(definition.spec); } catch { throw unsafeDefinition(); }
}

async function highestRevision(build, agentId, revision) {
  return (await build.list(agentId)).reduce((highest, item) =>
    Number.isSafeInteger(item.revision) ? Math.max(highest, item.revision) : highest, revision);
}

function checkSnapshotDefinition(definition) {
  const metadata = definition?.metadata;
  if (definition?.format !== definitionFormat || !isObject(metadata) || !isObject(definition.spec)
    || Object.keys(definition).some(key => !['format', 'metadata', 'spec'].includes(key))
    || Object.keys(metadata).some(key => !['id', 'name', 'description', 'local', 'revision'].includes(key))
    || typeof metadata.id !== 'string' || !localAgentPattern.test(metadata.id) || typeof metadata.name !== 'string'
    || !metadata.name.trim() || metadata.name.length > 200 || /[\u0000-\u001f\u007f]/.test(metadata.name)
    || (metadata.description !== undefined && (typeof metadata.description !== 'string' || metadata.description.length > 10_000))) {
    throw restoreSourceUnavailable();
  }
  checkFrozenDefinition(definition, { agentId: metadata.id, revision: metadata.revision, runtime: 'dsh-native' });
}

export function exportReleaseDefinition(definition, buildId) {
  if (!isObject(definition?.metadata) || typeof buildId !== 'string' || !buildPattern.test(buildId)) throw restoreSourceUnavailable();
  const { id, name, description, local, revision } = definition.metadata;
  const snapshot = { format: definitionFormat, metadata: { id, name, description, local, revision }, spec: definition.spec };
  checkSnapshotDefinition(snapshot);
  const DefinitionJson = JSON.stringify(snapshot);
  if (Buffer.byteLength(DefinitionJson) > maxDefinitionBytes) throw unsafeDefinition();
  return { DefinitionFormat: definitionFormat, DefinitionJson, DefinitionSha256: sha256(DefinitionJson), BuildId: buildId, Revision: revision };
}

export function readFrozenReleaseDefinition({ BuildId, Revision, DefinitionFormat, DefinitionSha256, DefinitionJson }) {
  if (typeof BuildId !== 'string' || !buildPattern.test(BuildId)
    || DefinitionFormat !== definitionFormat || typeof DefinitionSha256 !== 'string' || !digestPattern.test(DefinitionSha256)
    || typeof DefinitionJson !== 'string' || Buffer.byteLength(DefinitionJson) > maxDefinitionBytes || sha256(DefinitionJson) !== DefinitionSha256) {
    throw restoreSourceUnavailable();
  }
  let definition;
  try { definition = JSON.parse(DefinitionJson); } catch { throw restoreSourceUnavailable(); }
  checkSnapshotDefinition(definition);
  if (Revision !== definition.metadata.revision) throw restoreSourceUnavailable();
  return definition;
}

export async function readReleaseRecoverableDraft({ release, cloudAgentId, accountId, environment, build, signal, contract = releaseHeadContract }) {
  const { Contract, AgentId, CandidateAgentId, AccountId, Environment, ReleaseId, Generation, Status, RuntimeId,
    VersionId, ManifestSha256, BuildId, DefinitionSha256 } = release || {};
  if (Contract !== contract || Status !== 'applied' || AgentId !== cloudAgentId || AccountId !== accountId
    || Environment !== environment || !boundedId(accountId) || !boundedId(environment) || typeof cloudAgentId !== 'string'
    || !cloudAgentPattern.test(cloudAgentId)
    || typeof CandidateAgentId !== 'string' || !cloudAgentPattern.test(CandidateAgentId) || !boundedId(ReleaseId)
    || !Number.isSafeInteger(Generation) || Generation < 1 || !boundedId(RuntimeId, 64) || !boundedId(VersionId, 36)
    || typeof ManifestSha256 !== 'string' || !digestPattern.test(ManifestSha256)) throw restoreSourceUnavailable();
  const definition = readFrozenReleaseDefinition(release);
  const { id, revision } = definition.metadata;
  // Cloud snapshots restore references as draft settings. This device can
  // resolve or rebind them through its normal validation before use.
  checkPlugins(definition.spec.bindings);
  const highestBuildRevision = await highestRevision(build, id, revision);
  signal?.throwIfAborted();
  return {
    source: { type: 'release', cloudAgentId, candidateAgentId: CandidateAgentId, releaseId: ReleaseId, releaseGeneration: Generation,
      runtimeId: RuntimeId, cloudVersionId: VersionId, manifestSha256: ManifestSha256, buildId: BuildId, revision,
      environment: Environment, definitionSha256: DefinitionSha256 },
    definition, highestBuildRevision, manifestSha256: ManifestSha256,
  };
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
    || !localAgentPattern.test(plan.agentId)
    || remote.Basic?.AgentId !== record.cloudAgentId || remote.Basic?.Name !== plan.name || remote.Basic?.Status !== 'RUNNING'
    || state?.Ready !== true || !/^[A-Za-z0-9_.:-]{1,128}$/.test(cloudVersionId || '') || state.DesiredVersionId !== cloudVersionId
    || (expectedVersionId && cloudVersionId !== expectedVersionId) || (expectedDigest && runtime.ManifestSha256 !== expectedDigest)
    || runtime.ManifestFormat !== DSH_MANIFEST_FORMAT || typeof manifest !== 'string'
    || (runtime.StudioBundleArtifact?.SHA256 || null) !== (plan.bundleSha256 || null)
    || !managedRuntimeReceipt(remote, plan)) throw restoreSourceUnavailable();

  let definition;
  try { definition = await build.resolve(plan.agentId, plan.buildId); } catch { throw restoreSourceUnavailable(); }
  checkFrozenDefinition(definition, plan);
  await checkDependencies(definition.spec.bindings, adapters, signal);
  const highestBuildRevision = await highestRevision(build, plan.agentId, plan.revision);
  signal?.throwIfAborted();
  return {
    source: { cloudAgentId: record.cloudAgentId, deploymentId: record.id, cloudVersionId, buildId: plan.buildId, revision: plan.revision },
    definition, highestBuildRevision, manifestSha256: runtime.ManifestSha256,
  };
}
