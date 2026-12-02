import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { portableError, sha256 } from '../../portable-resources.mjs';
import { loadCloudReleaseHistory } from './studio-release-history.mjs';

const CLOUD_ID = /^ar-(?!local-)[A-Za-z0-9-]{1,61}$/;
const DEPLOYMENT_ID = /^dep_[a-f0-9]{32}$/;
const BUILD_ID = /^build_[a-f0-9]{20}$/;
const VERIFICATION_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const TARGET_ID = /^[A-Za-z0-9_-]{1,64}$/;
const RELEASE_ID = /^[A-Za-z0-9-]{1,36}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const ROUTE_CONTRACT = 'agentengine.studio-release-route/v1';
const FULL_WEIGHT = 100;

const unavailable = () => portableError('STUDIO_RELEASE_SUBMISSION_UNAVAILABLE', '当前云端环境暂不支持 Studio 提交正式发布');
const targetUnavailable = () => portableError('STUDIO_RELEASE_TARGET_UNAVAILABLE', '请刷新并选择已就绪、已通过云端验证的冻结版本');
const previewChanged = () => portableError('STUDIO_RELEASE_PREVIEW_CHANGED', '发布范围、版本或流量状态已变化，请重新核对发布');
const routePending = () => portableError('STUDIO_RELEASE_ROUTE_PENDING', '已有发布等待切流确认，请先查看发布记录');
const unconfirmed = () => portableError('STUDIO_RELEASE_UNCONFIRMED', '暂无法确认是否已受理发布，请刷新发布记录核对');
const isId = (pattern, id) => typeof id === 'string' && pattern.test(id);
const targetEquals = (a, b) => a?.agentId === b.agentId && a.runtimeId === b.runtimeId
  && a.versionId === b.versionId && a.manifestSha256 === b.manifestSha256;

function acceptedRelease(history, target, verificationId, buildId, actorId, expectedGeneration) {
  const row = history.releases.find(entry => (entry.id === history.pendingReleaseId || entry.id === history.effectiveReleaseId)
    && entry.verificationId === verificationId && entry.origin === 'studio' && entry.buildId === buildId && entry.createdBy === actorId
    && (expectedGeneration === undefined || entry.generation === expectedGeneration + 1) && entry.targets.length === 1
    && entry.targets[0].weight === FULL_WEIGHT && targetEquals(entry.candidate, target) && targetEquals(entry.targets[0], target));
  return row ? { state: row.status, releaseId: row.id, expectedGeneration: row.generation - 1 } : null;
}

function assertNewRoute(history, target) {
  if (history.pendingReleaseId) throw routePending();
  if (history.generation === 0 && target.agentId !== history.agentId) {
    throw portableError('STUDIO_RELEASE_BASELINE_REQUIRED', '请先登记当前线上版本，再发布独立候选版本');
  }
  const effective = history.releases.find(row => row.id === history.effectiveReleaseId);
  if (!effective) return;
  if (effective.targets.length === 1 && targetEquals(effective.targets[0], target)) {
    throw portableError('STUDIO_RELEASE_ALREADY_APPLIED', '所选版本已经全量生效');
  }
  if (effective.targets.some(row => !targetEquals(row, target)
    && (row.agentId === target.agentId || row.runtimeId === target.runtimeId))) {
    throw portableError('STUDIO_RELEASE_TARGET_NOT_DISTINCT', '请选择独立候选部署，避免覆盖正在服务的实例');
  }
  if (effective.targets.length > 1 && !targetEquals(effective.candidate, target)) {
    throw portableError('STUDIO_RELEASE_CANARY_ACTIVE', '已有灰度版本，请先完成全量或回滚');
  }
}

function outcomeFromResponse(response, scope, summary, target) {
  const lane = response?.Targets?.[0];
  if (response?.Contract !== ROUTE_CONTRACT || response.AccountId !== scope.accountId || response.Environment !== scope.environment
    || response.AgentId !== summary.logicalAgentId || response.VerificationId !== summary.verificationId || response.Origin !== 'studio'
    || response.ExpectedGeneration !== summary.expectedGeneration || response.Generation !== summary.expectedGeneration + 1
    || !isId(RELEASE_ID, response.ReleaseId) || !isId(SHA256, response.RouteDigest)
    || (response.Status !== 'pending' && response.Status !== 'applied') || response.RollbackToReleaseId != null
    || !Array.isArray(response.Targets) || response.Targets.length !== 1 || lane?.AgentId !== target.agentId
    || lane.RuntimeId !== target.runtimeId || lane.VersionId !== target.versionId || lane.ManifestSha256 !== target.manifestSha256
    || lane.Weight !== FULL_WEIGHT) return null;
  return { state: response.Status, releaseId: response.ReleaseId };
}

export function createStudioReleaseSubmission({ deploymentClientPromise, deployments, previewKey = randomBytes(32) }) {
  async function inspect(payload, signal) {
    const { deploymentId, logicalAgentId, verificationId } = payload ?? {};
    if (!isId(DEPLOYMENT_ID, deploymentId) || !isId(VERIFICATION_ID, verificationId)
      || (logicalAgentId !== undefined && !isId(CLOUD_ID, logicalAgentId))) throw targetUnavailable();

    const [client, service] = await Promise.all([deploymentClientPromise, deployments()]);
    if (!client || !service?.workbenchReleaseScope || !service.releaseDefinition) throw unavailable();
    let scope;
    try { scope = await service.workbenchReleaseScope(signal, { forceRefresh: true }); }
    catch { signal?.throwIfAborted(); throw unavailable(); }
    if (!scope?.userUuid || typeof scope.matchesConfiguration !== 'function') throw unavailable();
    const receipts = await service.workbenchReceipts();
    const candidate = receipts.find(row => row.id === deploymentId);
    const belongs = row => row?.identity?.accountId === scope.accountId && row.identity.userUuid === scope.userUuid
      && row.environment === scope.environment && row.deploymentType === 'ManagedRuntime' && row.runtime === 'dsh-native';
    if (!belongs(candidate) || candidate.state !== 'READY' || !isId(CLOUD_ID, candidate.cloudAgentId)
      || !isId(BUILD_ID, candidate.buildId)) throw targetUnavailable();
    const associatedId = candidate.formalReleaseLogicalAgentId;
    const logicalId = logicalAgentId ?? associatedId ?? candidate.cloudAgentId;
    if (!isId(CLOUD_ID, logicalId) || (associatedId && associatedId !== logicalId)) throw targetUnavailable();
    const roots = receipts.filter(row => row.cloudAgentId === logicalId && row.state !== 'DELETED' && !row.formalReleaseLogicalAgentId);
    const distinct = logicalId !== candidate.cloudAgentId;
    const needsRestoredParent = distinct && !roots.length;
    if (distinct && (needsRestoredParent ? !associatedId || !service.confirmsRestoredReleaseParent
      : roots.length !== 1 || roots[0].agentId !== candidate.agentId || !belongs(roots[0]))) throw targetUnavailable();

    const readHistory = () => loadCloudReleaseHistory(client, service, logicalId, signal, scope);
    let history;
    try { history = await readHistory(); }
    catch { signal?.throwIfAborted(); throw unavailable(); }
    const remote = client.forAgent(logicalId);
    if (history.routeSubmissionEnabled !== true || typeof remote.createRelease !== 'function') throw unavailable();
    if (needsRestoredParent) {
      const authorized = await service.confirmsRestoredReleaseParent({ agentId: candidate.agentId, logicalAgentId: logicalId, scope, history }, signal)
        .catch(() => { signal?.throwIfAborted(); return false; });
      if (!authorized) throw targetUnavailable();
    }

    const result = await service.verifications(deploymentId, signal);
    const receipt = result?.cloudAvailable === true && Array.isArray(result.items) && result.items.find(row => row.id === verificationId && row.status === 'passed'
      && row.source === 'cloud' && row.current === true && row.deploymentId === deploymentId && row.cloudAgentId === candidate.cloudAgentId
      && row.buildId === candidate.buildId && row.deploymentVersion === candidate.versionId && row.by === scope.userUuid
      && row.environment === scope.environment && row.runId && row.sessionId === 'verify-' + verificationId
      && isId(TARGET_ID, row.runtimeId) && isId(TARGET_ID, row.versionId) && isId(SHA256, row.manifestSha256));
    if (!receipt) throw targetUnavailable();
    const target = { agentId: candidate.cloudAgentId, runtimeId: receipt.runtimeId, versionId: receipt.versionId, manifestSha256: receipt.manifestSha256 };
    let definition;
    try {
      definition = await service.releaseDefinition({ cloudAgentId: candidate.cloudAgentId,
        deploymentId, buildId: candidate.buildId, cloudVersionId: target.versionId, manifestSha256: target.manifestSha256 }, signal);
    } catch { signal?.throwIfAborted(); throw targetUnavailable(); }
    if (definition?.CandidateAgentId !== target.agentId || definition.VersionId !== target.versionId
      || definition.ManifestSha256 !== target.manifestSha256 || definition.BuildId !== candidate.buildId
      || typeof definition.DefinitionJson !== 'string' || !isId(SHA256, definition.DefinitionSha256)
      || sha256(definition.DefinitionJson) !== definition.DefinitionSha256
      || await service.workbenchScope() !== scope.credentialScope) throw previewChanged();
    signal?.throwIfAborted();

    const existing = acceptedRelease(history, target, verificationId, candidate.buildId, scope.userUuid);
    const summary = { logicalAgentId: logicalId, candidateAgentId: target.agentId, deploymentId, buildId: candidate.buildId,
      versionId: target.versionId, manifestSha256: target.manifestSha256, environment: scope.environment, verificationId,
      expectedGeneration: existing?.expectedGeneration ?? history.generation, weight: FULL_WEIGHT };
    const intent = JSON.stringify([scope.authorityScope, summary, target.runtimeId, definition.DefinitionSha256]);
    return { summary, scope, history, target, existing, definition, intent, readHistory, remote };
  }

  function proofFor(intent) {
    return createHmac('sha256', previewKey).update(intent).digest();
  }

  async function preview(payload, signal) {
    const release = await inspect(payload, signal);
    if (release.existing) return { ...release.summary, ...release.existing };
    assertNewRoute(release.history, release.target);
    return { ...release.summary, state: 'ready', proof: proofFor(release.intent).toString('hex') };
  }

  async function submit(payload, signal) {
    if (!isId(SHA256, payload?.proof)) throw previewChanged();
    const release = await inspect(payload, signal);
    const { summary, scope, target, existing, history, definition, intent, readHistory, remote } = release;
    if (!timingSafeEqual(proofFor(intent), Buffer.from(payload.proof, 'hex'))) throw previewChanged();
    if (existing) return { ...summary, ...existing };
    assertNewRoute(history, target);
    let data, failure;
    try {
      ({ data } = await remote.createRelease({ CandidateAgentId: target.agentId, RuntimeId: target.runtimeId, VersionId: target.versionId,
        ManifestSha256: target.manifestSha256, VerificationId: summary.verificationId, BuildId: definition.BuildId,
        DefinitionSha256: definition.DefinitionSha256, DefinitionJson: definition.DefinitionJson, ExpectedGeneration: summary.expectedGeneration,
        Weight: FULL_WEIGHT, Origin: 'studio', ClientToken: 'studio-release-' + sha256(intent) }, { signal, releaseAuthority: scope }));
    } catch (error) { failure = error; }
    signal?.throwIfAborted();
    const outcome = outcomeFromResponse(data, scope, summary, target);
    if (outcome?.state === 'pending') return { ...summary, ...outcome };
    const observed = await readHistory().catch(() => null);
    signal?.throwIfAborted();
    const reconciled = observed && acceptedRelease(observed, target, summary.verificationId, summary.buildId, scope.userUuid, summary.expectedGeneration);
    if (reconciled && (!outcome || outcome.releaseId === reconciled.releaseId)) return { ...summary, ...reconciled };
    if (failure?.code === 'STUDIO_RELEASE_PREVIEW_CHANGED' || failure?.status === 409) throw previewChanged();
    if (failure?.code === 'SERVER_ACTION_NOT_REGISTERED' || failure?.code === 'STUDIO_RELEASE_ROUTE_UNAVAILABLE') throw unavailable();
    throw unconfirmed();
  }

  return { preview, submit };
}
