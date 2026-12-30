import { isDeepStrictEqual } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { submitAgentBuild } from './build-operation.mjs';
import { isDeploymentTarget, requiresRestoreTarget } from './agent-workbench-status.mjs';
import { rolloutIdForRequest } from './deployment-rollouts.mjs';
import { importedDeclaration, inspectImportedTarget } from './deployment-adoption.mjs';
import { deploymentIdForRequest } from './deployment-store.mjs';
import { awaitingInitialVersion, currentDeployment, deploymentVersionId, observedManagedDeployment, observedReceiptVersion, pendingRollout, cloudAgentGone, CLOUD_AGENT_GONE_FAILURE } from './deployment-versions.mjs';
import { admitDeploymentStorage } from './deployment-storage.mjs';
import { portableError, sha256 } from './portable-resources.mjs';

const kind = 'publication';
const versionCheckWindowMs = 180_000;
const isActive = status => status === 'queued' || status === 'running';
const findRollout = (record, id) => record?.rollout?.id === id ? record.rollout : record?.rolloutHistory?.find(item => item.id === id);
const unknownReceiptStates = new Set(['CREATE_UNKNOWN', 'UPLOAD_UNKNOWN', 'UPDATE_UNKNOWN']);
const failedReceiptStates = new Set(['FAILED', 'DELETED', 'ACTION_REQUIRED']);
const changed = () => portableError('PUBLICATION_PREVIEW_CHANGED', '草稿、云端目标或发布配置已变化，请重新确认发布');

export function createDeploymentPublications({ localStore, store, operations, build, images, client, scopeFor, scopesFor = async () => [await scopeFor()], defaultResources, sign,
  owned, detail, prepare, create, rollouts, refresh, reconcile, exclusive, describeCandidate, describeRunning, publicationBindings, resolveCreateModel }) {
  const jobs = resourceId => operations.list({ kind, resourceId });
  const successfulBuild = async (agentId, revision) => (await build.list(agentId))
    .find(item => item.revision === revision && item.status === 'SUCCEEDED');

  async function inspect({ agentId, revision, deploymentId = null, sourceCloudAgentId = null }, signal) {
    if (!/^ar-local-[a-f0-9]{16}$/.test(agentId || '') || !Number.isSafeInteger(revision) || revision < 1) throw changed();
    const local = await localStore?.get(agentId);
    if (local?.metadata?.id !== agentId || local.metadata.local !== true || local.metadata.revision !== revision) throw changed();
    const scopes = await scopesFor(), [scope] = scopes;
    const identity = await client.inspectIdentity({ signal, ...(sourceCloudAgentId ? { forceRefresh: true } : {}) });
    if (identity.kind !== 'subaccount') throw portableError('CLOUD_SUBACCOUNT_REQUIRED', '发布需要已核验的云端子账号');
    const runtime = local.spec.runtime.type;
    let resource, pinnedReleaseId, cloudAgentId = null, currentVersionId = null, platformVersionId = null, createKey;
    let running = null, adoption;
    if (sourceCloudAgentId !== null) {
      if (deploymentId !== null || !sourceCloudAgentId || sourceCloudAgentId !== local.metadata.restoreSource?.cloudAgentId) throw changed();
      adoption = await inspectImportedTarget({ local, scopes, identity, store, client, images, defaultResources, signal });
      const { record } = adoption;
      cloudAgentId = record.cloudAgentId;
      currentVersionId = deploymentVersionId(record);
      platformVersionId = record.platformVersionId;
      resource = record.plan.resources;
      running = { versionId: platformVersionId, resources: resource, model: adoption.model, bindings: publicationBindings(adoption) };
    } else if (deploymentId !== null) {
      const record = await owned(deploymentId, { refreshInitial: true }), current = currentDeployment(record);
      if (current.plan.agentId !== agentId || current.plan.runtime !== runtime || record.state !== 'READY' || pendingRollout(record)) {
        throw portableError('PUBLICATION_TARGET_NOT_READY', '所选云端实例尚不可更新，请先核对当前部署');
      }
      try {
        await client.checkDeploymentPermission('update', record.cloudAgentId, { signal });
      } catch (error) {
        // The dry run evaluates the target resource, so a definitive 404 here is
        // the same proof of deletion as the GetAgent below and must open the same
        // recreate fallback instead of a dead end.
        if (cloudAgentGone(error)) {
          await store.update(record.id, { state: 'DELETED', failure: null, lastCheckedAt: new Date().toISOString() });
          throw portableError('DEPLOYMENT_CLOUD_DELETED', CLOUD_AGENT_GONE_FAILURE.message);
        }
        throw error;
      }
      let remote;
      try {
        remote = await detail(record, { allowHistory: true, includeApiKey: false });
      } catch (error) {
        if (cloudAgentGone(error)) {
          await store.update(record.id, { state: 'DELETED', failure: null, lastCheckedAt: new Date().toISOString() });
          throw portableError('DEPLOYMENT_CLOUD_DELETED', CLOUD_AGENT_GONE_FAILURE.message);
        }
        throw error;
      }
      if (remote.Basic.Status !== 'RUNNING' || (current.plan.deploymentType !== 'ManagedRuntime' && !(remote.Basic.ReadyReplicas > 0))) {
        throw portableError('PUBLICATION_TARGET_NOT_READY', '所选云端实例尚未就绪');
      }
      cloudAgentId = record.cloudAgentId;
      currentVersionId = deploymentVersionId(record);
      platformVersionId = current.plan.deploymentType === 'ManagedRuntime' ? observedManagedDeployment(remote)?.platformVersionId : null;
      if (current.plan.deploymentType === 'ManagedRuntime' && !platformVersionId) {
        throw portableError('PUBLICATION_TARGET_NOT_READY', '平台尚未返回可核对的运行版本');
      }
      const serving = observedReceiptVersion(record, remote);
      const live = serving ? { ...record, plan: serving.plan } : current;
      if (live.plan.revision === revision) throw portableError('PUBLICATION_VERSION_UNCHANGED', '当前草稿版本已在所选实例运行');
      pinnedReleaseId = current.plan.image.id;
      resource = current.plan.resources;
      if (live.plan.adopted) {
        const declaration = importedDeclaration(remote);
        running = { versionId: platformVersionId, resources: live.plan.resources, model: declaration.model, bindings: publicationBindings(declaration) };
      } else {
        running = { revision: live.plan.revision, buildId: live.plan.buildId, versionId: platformVersionId || currentVersionId,
          ...(await describeRunning(live, remote, signal)) };
      }
    } else {
      const previous = (await store.list()).filter(row => row.plan.agentId === agentId);
      const related = previous.filter(row => scopes.includes(row.plan.credentialScope));
      if (previous.some(isDeploymentTarget) || requiresRestoreTarget(local.metadata.restoreSource, related)) {
        throw portableError('PUBLICATION_TARGET_REQUIRED', '此草稿已有部署或云端来源，请在原账号和区域核对更新目标。');
      }
      await client.checkDeploymentPermission('create', null, { signal });
      // Two windows confirming the first deployment share the same durable
      // creation claim. A definitively retired receipt opens a new claim.
      createKey = `publication-create-${sha256(JSON.stringify([scope, agentId, related.map(row => row.id).sort()]))}`;
      const preference = local.spec.studioDeployment;
      resource = defaultResources(preference && { cpu: preference.cpu, memoryGiB: preference.memoryGiB });
    }
    const { catalog, image } = adoption ?? await images.resolve(runtime, pinnedReleaseId, { managed: true, signal });
    if (!deploymentId) admitDeploymentStorage(resource, catalog, runtime);
    const existingBuild = await successfulBuild(agentId, revision);
    const definition = existingBuild ? await build.resolve(agentId, existingBuild.id) : local;
    const candidate = await describeCandidate(definition, resource);
    const localModel = cloudAgentId ? null : await resolveCreateModel(definition, candidate.model);
    if (adoption && !candidate.model) {
      throw portableError('MANAGED_RUNTIME_MODEL_INVALID', '请先编辑草稿并绑定可用模型，再更新原实例。');
    }
    if (await scopeFor() !== scope) throw changed();
    signal?.throwIfAborted();
    const summary = { agentId, revision, agentName: local.metadata.name, runtime, deploymentId, cloudAgentId,
      currentVersionId, platformVersionId, environment: catalog.environment, region: catalog.region,
      resources: resource, releaseId: image.id, image: image.image, operator: identity.userName || '',
      ...(localModel ? { localModel: localModel.label } : {}),
      comparison: { running, candidate: { revision, ...candidate } } };
    const modelProof = localModel?.proof ?? null;
    const previewId = sign([scope, identity.accountId, identity.userUuid, summary, createKey, adoption?.record, modelProof]);
    return { scope, createKey, adoption, modelProof, summary: { ...summary, previewId } };
  }

  async function preparePublication(input, signal) {
    return (await inspect(input, signal)).summary;
  }

  async function frozenBuild(agentId, revision, key) {
    const cached = await successfulBuild(agentId, revision);
    if (cached) return { buildId: cached.id, buildReused: true };
    const input = { agentId, revision, idempotencyKey: `${key}-build` };
    const { operationId } = await submitAgentBuild({ payload: input, localStore, build, operations });
    const deadline = Date.now() + 120_000;
    while (Date.now() < deadline) {
      const operation = await operations.get(operationId);
      if (operation?.status === 'succeeded' && operation.result?.buildId) return { buildId: operation.result.buildId, buildReused: false };
      if (!operation || !isActive(operation.status)) {
        throw portableError(operation?.result?.code || 'PUBLICATION_BUILD_FAILED', operation?.result?.message || '冻结构建失败');
      }
      await delay(150);
    }
    throw portableError('PUBLICATION_BUILD_PENDING', '构建仍在进行，请核对构建结果后再发布');
  }

  async function publish(input, signal) {
    const { agentId, revision, deploymentId = null, sourceCloudAgentId = null, previewId, requestId } = input || {};
    if (!/^ar-local-[a-f0-9]{16}$/.test(agentId || '') || !/^[a-f0-9]{64}$/.test(previewId || '')
      || !/^[a-f0-9-]{36}$/.test(requestId || '')) throw changed();
    return exclusive(`publication:${agentId}`, async () => {
      const scopes = await scopesFor(), [scope] = scopes;
      const existing = (await jobs(agentId)).filter(item => scopes.includes(item.metadata.scope));
      const previous = existing.find(item => item.metadata.requestId === requestId);
      if (previous) {
        if (previous.metadata.previewId !== previewId) throw changed();
        return { id: previous.id };
      }
      if (existing.some(item => isActive(item.status))) throw portableError('PUBLICATION_IN_PROGRESS', '该 Agent 已有发布流程在运行');
      const selected = { agentId, revision, deploymentId, sourceCloudAgentId };
      const confirmed = await inspect(selected, signal);
      if (confirmed.scope !== scope || confirmed.summary.previewId !== previewId) throw changed();
      const { summary, createKey } = confirmed;
      const key = `publication-${requestId}`;
      const updateId = deploymentId || confirmed.adoption?.record.id;
      const targetId = updateId || deploymentIdForRequest(createKey);
      const rolloutId = updateId ? rolloutIdForRequest(key) : null;
      const operation = await operations.submit({ kind, resourceId: agentId, idempotencyKey: key, requestFingerprint: previewId,
        metadata: { scope, previewId, requestId, targetId, rolloutId, revision, agentName: summary.agentName, cloudAgentId: summary.cloudAgentId,
          environment: summary.environment, region: summary.region, image: summary.image, previousPlatformVersionId: summary.platformVersionId,
          operator: summary.operator },
        runner: async (_id, report) => {
          await report({ stage: 'build' });
          const { buildId, buildReused } = await frozenBuild(agentId, revision, key);
          const checked = await inspect(selected);
          if (checked.summary.previewId !== previewId) throw changed();
          const { adoption } = checked;
          const frozen = await build.resolve(agentId, buildId);
          const compared = await describeCandidate(frozen, summary.resources);
          if (!isDeepStrictEqual({ revision: frozen.metadata.revision, ...compared }, summary.comparison.candidate)) throw changed();
          await report({ stage: 'deploy', buildId, buildReused });
          const buildInput = { agentId, buildId, deploymentType: 'ManagedRuntime', releaseId: summary.releaseId, resources: summary.resources,
            expectedModelProof: checked.modelProof };
          const preview = updateId ? await rollouts.prepare({ deploymentId: updateId, buildId, releaseId: summary.releaseId }, adoption)
            : await prepare(buildInput);
          if (preview.agentId !== agentId || preview.revision !== revision || preview.buildId !== buildId
            || preview.environment !== summary.environment || preview.region !== summary.region
            || !isDeepStrictEqual(preview.resources, summary.resources) || preview.image.image !== summary.image
            || (updateId && (preview.fromVersionId !== summary.currentVersionId
              || (preview.expectedPlatformVersionId ?? null) !== summary.platformVersionId))) throw changed();
          // Validate the same account once more before handing off to the
          // existing preview and deployment claim checks.
          if (await scopeFor() !== scope) throw changed();
          const record = updateId ? await rollouts.apply({ ...preview, idempotencyKey: key }, adoption)
            : await create({ ...buildInput, bundleId: preview.bundleId, bundleUploadId: preview.bundleUploadId,
              previewId: preview.previewId, idempotencyKey: createKey });
          return { deploymentId: record.id, buildId };
        },
      });
      return { id: operation.id };
    });
  }

  function matchesPublication(record, { agentId, scopes, rolloutId, buildId }) {
    if (!scopes.includes(record?.plan.credentialScope) || record.plan.agentId !== agentId) return false;
    if (!rolloutId) return record.plan.buildId === buildId;
    return (findRollout(record, rolloutId)?.plan?.buildId === buildId)
      || record.versions?.some(version => version.id === rolloutId && version.plan.buildId === buildId);
  }

  async function publicationReceipt(row, scopes, events) {
    const { targetId, rolloutId } = row.metadata;
    const buildId = row.progress?.buildId;
    if (!buildId || !targetId) return null;
    const record = await store.get(targetId);
    if (!matchesPublication(record, { agentId: row.resourceId, scopes, rolloutId, buildId })) return null;
    // Retries may share a creation key. A receipt without a recorded handoff
    // belongs to this job only if it was created within its execution window.
    if (!rolloutId && row.result?.deploymentId !== targetId) {
      const receiptAt = Date.parse(record.createdAt);
      if (!(receiptAt >= Date.parse(row.createdAt))) return null;
      if (!isActive(row.status)) {
        const interruptedAt = (events ?? await operations.events(row.id)).find(event => event.type === 'operation.interrupted')?.at;
        if (!(receiptAt <= Date.parse(interruptedAt))) return null;
      }
    }
    return record;
  }

  function publicationOutcome(row, record) {
    const { rolloutId } = row.metadata;
    const actualVersion = rolloutId ? record?.versions?.find(item => item.id === rolloutId) : record;
    const platformId = actualVersion?.platformVersionId;
    const versionConfirmed = Boolean(platformId || (rolloutId && actualVersion?.plan.deploymentType === 'Container'));
    const activeRollout = rolloutId ? findRollout(record, rolloutId) : null;
    const verifying = record?.cloudAgentId && (!rolloutId || activeRollout?.targetVersion || versionConfirmed);
    const missingPlatformVersion = record?.state === 'READY' && !rolloutId && !versionConfirmed;
    // RUNNING can precede the version receipt. Keep checking the same submission,
    // but never let a stale or missing target keep the progress indicator active forever.
    const waitingForRecord = !rolloutId && record?.state === 'PROVISIONING' && record.cloudPhase === 'WAITING_FOR_RECORD';
    const checkingVersion = waitingForRecord || missingPlatformVersion || (activeRollout?.status === 'APPLYING' && activeRollout.plan.deploymentType === 'ManagedRuntime');
    const checkStartedAt = activeRollout?.startedAt || row.updatedAt;
    const checkExpired = checkingVersion && Date.now() - Date.parse(checkStartedAt) >= versionCheckWindowMs;
    const unknown = unknownReceiptStates.has(record?.state) || checkExpired;
    const failed = record ? activeRollout?.status === 'FAILED' || failedReceiptStates.has(record.state) : row.status === 'failed' || row.status === 'cancelled';
    const state = versionConfirmed ? 'succeeded' : failed ? 'failed' : unknown ? 'unknown' : 'running';
    return { actualVersion, platformId, versionConfirmed, activeRollout, verifying, checkExpired, state };
  }

  // Use the same evidence as the publication history without polling cloud
  // state for every list row. Only failures or unresolved receipts need a read.
  async function workbenchPublicationFailures(resolved, receipts) {
    const [scopes, history] = await Promise.all([scopesFor(resolved), operations.list({ kind })]);
    const latest = new Map();
    for (const row of history) {
      if (scopes.includes(row.metadata?.scope) && !latest.has(row.resourceId)) latest.set(row.resourceId, row);
    }
    const targets = receipts && new Map(receipts.map(item => [item.id, item]));
    const failures = new Set();
    await Promise.all([...latest.values()].map(async row => {
      const target = targets?.get(row.metadata.targetId);
      if (targets && !['failed', 'cancelled'].includes(row.status)
          && !failedReceiptStates.has(target?.state) && target?.rollout?.status !== 'FAILED') return;
      const record = await publicationReceipt(row, scopes);
      if (record?.state !== 'DELETED' && publicationOutcome(row, record).state === 'failed') failures.add(row.resourceId);
    }));
    return failures;
  }

  async function publications(agentId, signal, limit = 15) {
    if (!/^ar-local-[a-f0-9]{16}$/.test(agentId || '')) return { items: [] };
    const scopes = await scopesFor();
    const history = (await jobs(agentId)).filter(row => scopes.includes(row.metadata.scope));
    const rows = history.slice(0, Number.isSafeInteger(limit) ? Math.min(100, Math.max(1, limit)) : 15);
    const items = await Promise.all(rows.map(async (row, index) => {
      const { targetId, rolloutId, revision, agentName, previousPlatformVersionId, operator } = row.metadata;
      const { buildId, buildReused, stage = 'check' } = row.progress || {};
      const operationEvents = await operations.events(row.id);
      let record = await publicationReceipt(row, scopes, operationEvents);
      const retryReadUntil = Date.parse(row.updatedAt) + versionCheckWindowMs;
      const lostCreate = !rolloutId && record?.state === 'CREATE_UNKNOWN' && !record.cloudAgentId
        && record.plan.deploymentType === 'ManagedRuntime';
      let refreshError;
      // A later failed attempt can leave the initial create behind it in history.
      if ((index === 0 || (!rolloutId && awaitingInitialVersion(record))) && record && !failedReceiptStates.has(record.state)
        && (record.cloudAgentId || !isActive(row.status))
        && (record.state !== 'READY' || (!rolloutId && !record.platformVersionId))
        && !(Date.now() - Date.parse(record.lastCheckedAt || '') < 2500)) {
        try {
          if (lostCreate && Date.now() < retryReadUntil) await reconcile(targetId, true);
          else await refresh(targetId);
          record = await publicationReceipt(row, scopes, operationEvents);
        }
        catch (error) { refreshError = { code: error.code, message: '暂未读到云端结果，稍后会自动核对' }; }
      }
      signal?.throwIfAborted();
      const { actualVersion, platformId, versionConfirmed, activeRollout, verifying, checkExpired, state } = publicationOutcome(row, record);
      const events = operationEvents.filter(event => event.type === 'operation.progress')
        .map(event => ({ at: event.at, stage: event.data.stage }));
      const plan = actualVersion?.plan || activeRollout?.plan;
      return { id: row.id, agentId, agentName, revision, buildId, buildReused, state, stage: verifying ? 'verify' : stage, events,
        mode: rolloutId ? 'update' : 'create', createdAt: row.createdAt,
        ...(index === 0 && state === 'unknown' && (lostCreate || record?.state === 'UPDATE_UNKNOWN')
          && Date.now() < retryReadUntil ? { retryReadUntil } : {}),
        ...(index === 0 && record && !versionConfirmed ? { cloudPhase: record.cloudPhase, stepLabel: record.stepLabel } : {}),
        environment: row.metadata.environment || plan?.environment, region: row.metadata.region || plan?.region,
        image: row.metadata.image || plan?.image?.image, previousPlatformVersionId, operator,
        submittedAt: row.status === 'succeeded' ? row.updatedAt : undefined,
        confirmedAt: versionConfirmed ? (rolloutId ? actualVersion.completedAt : record.platformVersionConfirmedAt) : undefined,
        checkedAt: !versionConfirmed ? record?.lastCheckedAt : undefined,
        failedAt: state === 'failed' && (row.status === 'failed' || row.status === 'cancelled') ? row.updatedAt : undefined,
        targetPlatformVersionId: platformId || activeRollout?.targetVersion,
        ...(record ? { deploymentId: targetId, cloudAgentId: record.cloudAgentId, deploymentState: record.state } : {}),
        ...(versionConfirmed ? { platformVersionId: platformId || null } : {}),
        failure: state === 'succeeded' ? null : activeRollout?.failure
          || (state === 'unknown' && checkExpired ? { message: '云端尚未确认目标版本。请核对部署结果，避免重复发布。' } : null)
          || record?.failure
          || (row.status === 'failed' ? row.result : refreshError) || null };
    }));
    return { items, total: history.length };
  }

  return { preparePublication, publish, publications, workbenchPublicationFailures };
}
