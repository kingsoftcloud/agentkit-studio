import { readFrozenReleaseDefinition } from '../../agent-draft-recovery.mjs';
import { comparableDefinition } from './agent-definition-comparison.mjs';

const HISTORY_CONTRACT = 'agentengine.studio-release-history/v1';
const COMPARISON_CONTRACT = 'agentengine.studio-release-comparison/v1';
const CLOUD_ID = /^ar-[A-Za-z0-9-]{1,61}$/;
const RELEASE_ID = /^[a-zA-Z0-9-]{1,36}$/;
const VERIFICATION_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const TARGET_ID = /^[A-Za-z0-9_-]{1,64}$/;
const BUILD_ID = /^build_[a-f0-9]{20}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const FENCED_RELEASE = 'RELEASE_ROUTE_FENCED';
const definitionFields = [
  ['name', '名称'], ['description', '描述'], ['runtime', '运行时'],
  ['models', '模型配置'], ['systemPrompt', '系统提示词'], ['taskPrompt', '任务提示词'],
  ['skillSpace', 'Skill 空间'], ['skills', '本地技能'], ['knowledgeBase', '知识库'],
  ['memoryInstance', '记忆库'], ['memoryEnabled', '跨会话记忆'], ['mcpServers', 'MCP 服务'], ['tools', '工具'],
];
const deploymentFields = [['Cpu', 'CPU（核）'], ['MemoryMiB', '内存（MiB）'], ['NetworkMode', '网络']];
const networkModes = new Map([['none', '无'], ['public', '公网'], ['vpc', 'VPC'], ['public-and-vpc', '公网及 VPC']]);

function isId(pattern, id) {
  return typeof id === 'string' && pattern.test(id);
}

function isTimestamp(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value));
}

function readTarget(row) {
  if (!isId(CLOUD_ID, row?.AgentId) || !isId(TARGET_ID, row?.RuntimeId)
    || !isId(TARGET_ID, row?.VersionId) || !isId(SHA256, row?.ManifestSha256)) {
    throw new Error('Invalid release target');
  }
  return { agentId: row.AgentId, runtimeId: row.RuntimeId, versionId: row.VersionId, manifestSha256: row.ManifestSha256 };
}

function readRelease(row) {
  const expectedGeneration = row?.ExpectedGeneration ?? row?.Generation - 1;
  const promotionRevision = row?.PromotionRevision;
  const expectedPromotionRevision = row?.ExpectedPromotionRevision ?? undefined;
  const pausedAt = row?.PausedAt ?? null;
  const failed = row?.Status === 'failed';
  const validTimes = row?.Status === 'applied' ? isTimestamp(row.AppliedAt)
    : (row?.Status === 'pending' || failed) && row.AppliedAt == null;
  if (!isId(RELEASE_ID, row?.ReleaseId) || !Number.isSafeInteger(row?.Generation) || row.Generation < 1
    || !Number.isSafeInteger(expectedGeneration) || expectedGeneration < 0 || expectedGeneration >= row.Generation
    || (promotionRevision !== undefined && (!Number.isSafeInteger(promotionRevision) || promotionRevision < 0))
    || (expectedPromotionRevision !== undefined && (!Number.isSafeInteger(expectedPromotionRevision) || expectedPromotionRevision < 0))
    || !isTimestamp(row.CreatedAt)
    || !(row.CreatedBy == null || isId(TARGET_ID, row.CreatedBy))
    || !(row.BuildId == null || isId(BUILD_ID, row.BuildId))
    || !(row.VerificationId == null || isId(VERIFICATION_ID, row.VerificationId))
    || !(row.Origin == null || row.Origin === 'studio' || row.Origin === 'web')
    || !(row.RollbackToReleaseId == null || isId(RELEASE_ID, row.RollbackToReleaseId))
    || !validTimes || (failed ? row.ExpectedGeneration == null || !isTimestamp(row.FailedAt) || row.FailureCode !== FENCED_RELEASE
      : row.FailedAt != null || row.FailureCode != null)
    || !Array.isArray(row.Targets) || row.Targets.length < 1 || row.Targets.length > 2) {
    throw new Error('Invalid release record');
  }
  const candidate = readTarget(row.Candidate);
  const targets = row.Targets.map(target => ({ ...readTarget(target), weight: target.Weight }));
  if (!targets.every(target => Number.isInteger(target.weight) && target.weight > 0 && target.weight <= 100)
    || targets.reduce((total, target) => total + target.weight, 0) !== 100
    || new Set(targets.map(target => target.agentId)).size !== targets.length
    || !targets.some(target => target.agentId === candidate.agentId && target.runtimeId === candidate.runtimeId
      && target.versionId === candidate.versionId && target.manifestSha256 === candidate.manifestSha256)) {
    throw new Error('Invalid release weights');
  }
  if ((promotionRevision > 0 && (row.Status !== 'applied' || targets.length !== 2))
    || (pausedAt !== null && (!isTimestamp(pausedAt) || !(promotionRevision > 0)))) {
    throw new Error('Invalid canary promotion state');
  }
  return { id: row.ReleaseId, generation: row.Generation, expectedGeneration, status: row.Status, createdAt: row.CreatedAt,
    appliedAt: row.AppliedAt ?? null, createdBy: row.CreatedBy ?? null, buildId: row.BuildId ?? null,
    ...(promotionRevision === undefined ? {} : { promotionRevision, pausedAt }),
    ...(expectedPromotionRevision === undefined ? {} : { expectedPromotionRevision }),
    ...(failed ? { failedAt: row.FailedAt, failureCode: FENCED_RELEASE } : {}),
    verificationId: row.VerificationId ?? null, origin: row.Origin ?? null,
    rollbackToReleaseId: row.RollbackToReleaseId ?? null, candidate, targets };
}

export async function loadCloudReleaseHistory(client, deployments, cloudAgentId, signal, verifiedScope) {
  if (!isId(CLOUD_ID, cloudAgentId)) throw new Error('Invalid cloud agent ID');
  const scope = verifiedScope ?? await deployments.workbenchReleaseScope(signal);
  const { data } = await client.forAgent(cloudAgentId).listReleases({ signal });
  if (data?.Contract !== HISTORY_CONTRACT || data.AgentId !== cloudAgentId || data.AccountId !== scope.accountId
    || data.Environment !== scope.environment || !Number.isSafeInteger(data.Generation) || data.Generation < 0
    || !Array.isArray(data.Releases) || data.Releases.length > 30
    || (data.HeadReleases !== undefined && (!Array.isArray(data.HeadReleases) || data.HeadReleases.length > 2
      || data.HeadReleases.some(row => !row || ![data.EffectiveReleaseId, data.PendingReleaseId].includes(row.ReleaseId))))
    || await deployments.workbenchScope() !== scope.credentialScope) throw new Error('Invalid release history scope');
  const releases = [...data.Releases, ...(data.HeadReleases ?? [])].map(readRelease).sort((a, b) => b.generation - a.generation);
  const effective = releases.find(row => row.id === data.EffectiveReleaseId);
  const pending = releases.find(row => row.id === data.PendingReleaseId);
  const latestAttempt = data.LatestAttemptGeneration;
  if (new Set(releases.map(row => row.id)).size !== releases.length || new Set(releases.map(row => row.generation)).size !== releases.length
    || (data.Generation === 0 ? data.EffectiveReleaseId != null : effective?.status !== 'applied' || effective.generation !== data.Generation)
    || (latestAttempt !== undefined && (!Number.isSafeInteger(latestAttempt) || latestAttempt < data.Generation
      || (releases[0]?.generation ?? 0) !== latestAttempt))
    || (data.PendingReleaseId != null && (pending?.status !== 'pending' || pending.expectedGeneration !== data.Generation
      || pending.generation !== (latestAttempt ?? data.Generation + 1)))
    || releases.some(row => row.status === 'pending' ? row !== pending
      : row.status === 'failed' ? latestAttempt === undefined || row.expectedGeneration > data.Generation : row.generation > data.Generation)) {
    throw new Error('Invalid release history head');
  }
  signal?.throwIfAborted();
  return { agentId: cloudAgentId, environment: data.Environment, generation: data.Generation, releases,
    ...(latestAttempt === undefined ? {} : { latestAttemptGeneration: latestAttempt }),
    ...(effective?.pausedAt ? { promotionPaused: true } : {}),
    ...(data.FrozenBuildArchiveSupported === true ? { frozenBuildArchiveSupported: true } : {}),
    ...(data.ComparisonSupported === true ? { comparisonSupported: true } : {}),
    ...(typeof data.RouteSubmissionEnabled === 'boolean' ? { routeSubmissionEnabled: data.RouteSubmissionEnabled } : {}),
    effectiveReleaseId: effective?.id ?? null, pendingReleaseId: pending?.id ?? null };
}

function readComparisonSide(side, releaseId, generation) {
  if (side?.ReleaseId !== releaseId || side.Generation !== generation) throw new Error('Invalid comparison release');
  const { versionId } = readTarget(side);
  const noDefinition = [side.BuildId, side.Revision, side.DefinitionFormat, side.DefinitionSha256, side.DefinitionJson].every(value => value === null);
  const definition = noDefinition ? null : comparableDefinition(readFrozenReleaseDefinition(side));
  const resources = side.Resources || {};
  const deployment = {
    Cpu: typeof resources.Cpu === 'number' && Number.isFinite(resources.Cpu) && resources.Cpu > 0 ? String(resources.Cpu) : null,
    MemoryMiB: Number.isSafeInteger(resources.MemoryMiB) && resources.MemoryMiB > 0 ? String(resources.MemoryMiB) : null,
    NetworkMode: networkModes.get(resources.NetworkMode) ?? null,
  };
  return { identity: { releaseId, generation, versionId, buildId: side.BuildId, revision: side.Revision }, definition, deployment };
}

function comparableFields(definition) {
  const { resources = [], ...fields } = definition;
  const resourcesOf = kind => resources.filter(resource => resource.kind === kind).map(resource => resource.id);
  return { ...fields, skillSpace: resourcesOf('skill-space'), knowledgeBase: resourcesOf('knowledge-base'),
    memoryInstance: resourcesOf('memory-instance') };
}

function displayValue(value) {
  if (typeof value === 'boolean') return value ? '已开启' : '未开启';
  if (Array.isArray(value)) return value.length ? value.join(' / ') : null;
  return value || null;
}

function compareFields(fields, group, previous, next, { bothRecorded = false } = {}) {
  return fields.flatMap(([key, label]) => {
    const before = displayValue(previous[key]), after = displayValue(next[key]);
    if (before === after || (bothRecorded && (before === null || after === null))) return [];
    return [{ group, label, before, after }];
  });
}

export async function loadCloudReleaseComparison(client, deployments, { cloudAgentId, releaseId } = {}, signal) {
  if (!isId(CLOUD_ID, cloudAgentId) || !isId(RELEASE_ID, releaseId)) throw new Error('Invalid comparison request');
  const scope = await deployments.workbenchReleaseScope(signal);
  const { data } = await client.forAgent(cloudAgentId).getReleaseComparison(releaseId, { signal });
  if (data?.Contract !== COMPARISON_CONTRACT || data.AgentId !== cloudAgentId || data.AccountId !== scope.accountId
    || data.Environment !== scope.environment || data.ReleaseId !== releaseId || !Number.isSafeInteger(data.Generation) || data.Generation < 1
    || !Number.isSafeInteger(data.BaselineGeneration) || data.BaselineGeneration < 0 || data.BaselineGeneration >= data.Generation
    || (data.BaselineGeneration === 0 ? data.BaselineReleaseId !== null || data.Before !== null
      : !isId(RELEASE_ID, data.BaselineReleaseId) || data.BaselineReleaseId === releaseId)
    || await deployments.workbenchScope() !== scope.credentialScope) throw new Error('Invalid comparison scope');
  const after = readComparisonSide(data.After, releaseId, data.Generation);
  const result = { releaseId, generation: data.Generation, before: null, after: after.identity, changes: null };
  signal?.throwIfAborted();
  if (data.BaselineGeneration === 0) return result;
  const before = readComparisonSide(data.Before, data.BaselineReleaseId, data.BaselineGeneration);
  result.before = before.identity;
  if (!before.definition || !after.definition) return result;
  result.changes = [
    ...compareFields(definitionFields, '基本信息', comparableFields(before.definition), comparableFields(after.definition)),
    ...compareFields(deploymentFields, '实例规格', before.deployment, after.deployment, { bothRecorded: true }),
  ];
  if (deploymentFields.some(([key]) => before.deployment[key] === null || after.deployment[key] === null)) {
    result.deploymentDetailsIncomplete = true;
  }
  return result;
}
