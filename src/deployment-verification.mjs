import { createHmac } from 'node:crypto';
import { currentDeployment, deploymentVersionId, pendingRollout, readyManagedDeployment } from './deployment-versions.mjs';
import { portableError, sha256 } from './portable-resources.mjs';

const maxTextLength = 2000;
const maxResponseBytes = 1024 * 1024;
const responsePattern = /^resp_([a-f0-9]{32})_[a-f0-9]{32}_[a-f0-9]{32}$/;
const conversationPattern = /^conv_([a-f0-9]{32})_[a-f0-9]{32}$/;
const cloudContract = 'agentengine.studio-deployment-verification/v1';
const cloudStatuses = new Set(['pending', 'passed', 'failed', 'unconfirmed']);
const verificationUuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const safeText = value => typeof value === 'string' && value.length <= maxTextLength && Boolean(value.trim());
const safeId = (value, maxLength = 128) => typeof value === 'string' && value.length <= maxLength && /^[A-Za-z0-9_.:-]+$/.test(value);
const safeDate = value => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
const targetUnavailable = () => portableError('DEPLOYMENT_VERIFICATION_TARGET_UNAVAILABLE', '请刷新并选择已就绪的 DSH Native 托管部署和对应的冻结构建');
const cloudUnconfirmed = () => portableError('DEPLOYMENT_VERIFICATION_CLOUD_UNAVAILABLE', '暂无法确认云端验证能力，请刷新后重试');
const targetChanged = () => portableError('DEPLOYMENT_VERIFICATION_TARGET_CHANGED', '目标部署版本已变化，请刷新后重新验证');

function sameTarget(left, right) {
  return left && right && left.deploymentId === right.deploymentId && left.cloudAgentId === right.cloudAgentId
    && left.buildId === right.buildId && left.deploymentVersion === right.deploymentVersion && left.versionId === right.versionId
    && left.manifestSha256 === right.manifestSha256 && left.environment === right.environment;
}

function publicVerification({ intent, result }, target) {
  const { id, deploymentId, cloudAgentId, buildId, revision, environment, deploymentVersion, versionId,
    manifestSha256, by, createdAt, invocationId } = intent;
  const { status, runId, sessionId, completedAt } = result || {};
  const current = Boolean(sameTarget(intent, target));
  if (result?.cloudReceipt) return { ...result.cloudReceipt, current: current && result.cloudReceipt.current };
  return { id, deploymentId, cloudAgentId, buildId, revision, environment, deploymentVersion, versionId,
    manifestSha256, by, createdAt, invocationId, status: status || 'pending', current: intent.source !== 'cloud' && current,
    ...(intent.source === 'cloud' ? { source: 'cloud' } : {}),
    ...(completedAt ? { completedAt } : {}), ...(runId ? { runId, sessionId } : {}) };
}

function cloudReceipt(item, cloudAgentId, record, target) {
  const { VerificationId, InvocationId, AgentId, RuntimeId, VersionId, ManifestSha256, Environment, By,
    Status, Current, CreatedAt, CompletedAt, RunId, SessionId } = item || {};
  const validEvidence = typeof RunId === 'string' && responsePattern.test(RunId) && SessionId === `verify-${VerificationId}`;
  if (AgentId !== cloudAgentId || typeof VerificationId !== 'string' || !verificationUuid.test(VerificationId)
    || InvocationId !== `studio-verify-${VerificationId}` || !safeId(RuntimeId, 64) || !safeId(VersionId, 36)
    || typeof ManifestSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(ManifestSha256) || !safeId(Environment, 64) || !safeId(By)
    || (record && Environment !== currentDeployment(record).plan.environment)
    || !cloudStatuses.has(Status) || typeof Current !== 'boolean' || !safeDate(CreatedAt)
    || (CompletedAt != null && !safeDate(CompletedAt))
    || ((RunId != null || SessionId != null || Status === 'passed' || Status === 'failed') && !validEvidence)) return null;
  const knownBuild = target && target.versionId === VersionId && target.manifestSha256 === ManifestSha256;
  return { id: VerificationId, invocationId: InvocationId, cloudAgentId, runtimeId: RuntimeId, versionId: VersionId,
    manifestSha256: ManifestSha256, environment: Environment, by: By, status: Status, createdAt: CreatedAt,
    current: Current && (!record || Boolean(knownBuild)), source: 'cloud',
    ...(record ? { deploymentId: record.id } : {}),
    ...(knownBuild ? { buildId: target.buildId, revision: target.revision, deploymentVersion: target.deploymentVersion } : {}),
    ...(CompletedAt ? { completedAt: CompletedAt } : {}), ...(validEvidence ? { runId: RunId, sessionId: SessionId } : {}) };
}

async function readResponse(response, signal) {
  if (!response.ok || !response.body || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') || '')
    || Number(response.headers.get('content-length')) > maxResponseBytes) {
    await response.body?.cancel();
    return null;
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    signal.throwIfAborted();
    size += chunk.byteLength;
    if (size > maxResponseBytes) return null;
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function readEvidence(body, intent, model) {
  const identity = body?.metadata?.agentkit;
  if (typeof body?.id !== 'string' || typeof body.conversation?.id !== 'string') return null;
  const runSession = responsePattern.exec(body?.id || '')?.[1];
  const conversationId = body?.conversation?.id;
  if (body?.object !== 'response' || body.status !== 'completed' || body.error || body.model !== model
    || typeof body.output_text !== 'string' || !Number.isSafeInteger(body.created_at)
    || !runSession || conversationPattern.exec(conversationId || '')?.[1] !== runSession || body.session_id !== conversationId
    || body.metadata?.studio_verification !== intent.id || identity?.agentId !== intent.cloudAgentId
    || identity.versionId !== intent.versionId || identity.manifestSha256 !== intent.manifestSha256) return null;
  return { runId: body.id, sessionId: conversationId };
}

export function createDeploymentVerification({ store, owned, detail, agents, client, configuration, fetchImpl }) {
  async function targetFor(record, buildId, expectedDeploymentVersion) {
    const { plan } = currentDeployment(record);
    const deploymentVersion = deploymentVersionId(record);
    if (record.state !== 'READY' || pendingRollout(record) || plan.deploymentType !== 'ManagedRuntime'
      || plan.runtime !== 'dsh-native' || (buildId && plan.buildId !== buildId)
      || (expectedDeploymentVersion && deploymentVersion !== expectedDeploymentVersion)) throw targetUnavailable();
    const remote = await detail(record);
    const observed = readyManagedDeployment(remote, plan);
    const stored = record.activeVersion || record;
    if (!observed || remote.Basic?.Status !== 'RUNNING' || !(remote.Basic.ReadyReplicas > 0)
      || (stored.platformVersionId && stored.platformVersionId !== observed.platformVersionId)
      || (stored.manifestSha256 && stored.manifestSha256 !== observed.manifestSha256)) throw targetUnavailable();
    return { deploymentId: record.id, cloudAgentId: record.cloudAgentId, buildId: plan.buildId, revision: plan.revision,
      environment: plan.environment, deploymentVersion, versionId: observed.platformVersionId,
      manifestSha256: observed.manifestSha256 };
  }

  async function readCloud(cloudAgentId, signal) {
    if (typeof cloudAgentId !== 'string' || cloudAgentId.length > 64 || !/^ar-[A-Za-z0-9-]+$/.test(cloudAgentId)) throw targetUnavailable();
    const actions = client.forAgent?.(cloudAgentId)?.verifications;
    if (!actions) return null;
    try {
      const { data } = await actions.list({ signal });
      signal?.throwIfAborted();
      if (data?.Contract !== cloudContract || !Array.isArray(data.Items) || data.Items.length > 100) throw cloudUnconfirmed();
      return { actions, items: data.Items };
    } catch (error) {
      signal?.throwIfAborted();
      if (error?.code === 'SERVER_ACTION_NOT_REGISTERED') return null;
      throw error;
    }
  }

  async function cloudList(cloudAgentId, signal) {
    const cloud = await readCloud(cloudAgentId, signal);
    if (!cloud) return { items: [], cloudAvailable: false };
    return { items: cloud.items.map(item => cloudReceipt(item, cloudAgentId)).filter(Boolean), cloudAvailable: true };
  }

  async function list(deploymentId, signal) {
    const record = await owned(deploymentId);
    const attempts = await store.listVerifications(deploymentId);
    const { plan } = currentDeployment(record);
    let cloud, cloudUnavailable = false;
    if (record.cloudAgentId && plan.deploymentType === 'ManagedRuntime' && plan.runtime === 'dsh-native') {
      try { cloud = await readCloud(record.cloudAgentId, signal); }
      catch {
        signal?.throwIfAborted();
        cloudUnavailable = true;
      }
    }
    const target = attempts.length || cloud?.items.length ? await targetFor(record).catch(() => null) : null;
    signal?.throwIfAborted();
    const localItems = attempts.filter(attempt => attempt.intent.source !== 'cloud').map(attempt => publicVerification(attempt, target));
    if (!cloud) return { items: localItems, ...(cloudUnavailable ? { cloudUnavailable: true } : {}) };
    const cloudItems = cloud.items.map(item => cloudReceipt(item, record.cloudAgentId, record, target)).filter(Boolean);
    return { items: [...cloudItems, ...localItems].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)), cloudAvailable: true };
  }

  async function verify(payload, signal) {
    const { deploymentId, buildId, deploymentVersion, idempotencyKey, input, expectedOutput } = payload ?? {};
    if (!/^build_[a-f0-9]{20}$/.test(buildId || '') || !/^(?:initial|upd_[a-f0-9]{32})$/.test(deploymentVersion || '') || typeof idempotencyKey !== 'string'
      || !/^[A-Za-z0-9._:-]{8,200}$/.test(idempotencyKey) || !safeText(input) || !safeText(expectedOutput)) {
      throw portableError('DEPLOYMENT_VERIFICATION_INPUT_INVALID', '请填写验证输入与预期答复，单项最多 2,000 字符');
    }
    signal?.throwIfAborted();
    const record = await owned(deploymentId);
    const { values } = await configuration.resolve();
    const actor = await client.inspectIdentity({ forceRefresh: true });
    const { identity } = record.plan;
    if (actor.kind !== 'subaccount' || !actor.userUuid || actor.userUuid !== identity?.userUuid || actor.accountId !== identity?.accountId
      || !values.cloudSecretKey) throw portableError('CLOUD_SUBACCOUNT_REQUIRED', '业务验证需要原部署的已核验子账号');
    const id = `verify_${sha256(JSON.stringify([deploymentId, idempotencyKey])).slice(0, 32)}`;
    const fingerprint = createHmac('sha256', values.cloudSecretKey)
      .update(JSON.stringify(['agentkit.deployment-verification/v1', id, buildId, deploymentVersion, input, expectedOutput.trim()])).digest('hex');
    async function replay(attempt) {
      if (!attempt || attempt.intent.fingerprint !== fingerprint) throw portableError('DEPLOYMENT_VERIFICATION_CONFLICT', '该请求标识已用于其他验证');
      if (attempt.result?.failure === 'DEPLOYMENT_VERIFICATION_TARGET_CHANGED') throw targetChanged();
      const target = await targetFor(await owned(deploymentId)).catch(() => null);
      signal?.throwIfAborted();
      return publicVerification(attempt, target);
    }
    const existing = await store.readVerification(deploymentId, id);
    if (existing) return replay(existing);

    const target = await targetFor(record, buildId, deploymentVersion);
    const invocationId = `studio-verification-${id.slice('verify_'.length)}`;
    const intent = { ...target, id, fingerprint, by: actor.userUuid, invocationId };
    const cloud = await readCloud(target.cloudAgentId, signal);
    if (cloud) {
      signal?.throwIfAborted();
      if (!await store.beginVerification(deploymentId, id, { ...intent, source: 'cloud' })) return replay(await store.readVerification(deploymentId, id));
      let receipt, rejected = false;
      try {
        signal?.throwIfAborted();
        const { data } = await cloud.actions.create({ VersionId: target.versionId, ManifestSha256: target.manifestSha256,
          ClientToken: id, Input: input.trim(), ExpectedOutput: expectedOutput.trim() }, { signal });
        const observed = cloudReceipt(data, target.cloudAgentId, record, target);
        if (observed?.buildId === buildId && observed.by === actor.userUuid) receipt = observed;
      } catch (error) {
        // The platform may have admitted this attempt. Keep the route fence
        // and let the authoritative list reconcile the result after reconnect.
        rejected = error?.code === 'DEPLOYMENT_VERIFICATION_TARGET_CHANGED'
          && error.status === 409 && error.action === 'CreateDeploymentVerification';
      }
      await store.finishVerification(deploymentId, id, receipt
        ? { status: receipt.status, cloudReceipt: receipt }
        : { status: 'unconfirmed', ...(rejected ? { failure: 'DEPLOYMENT_VERIFICATION_TARGET_CHANGED' } : {}) });
      signal?.throwIfAborted();
      if (rejected) throw targetChanged();
      const latest = receipt?.current ? await targetFor(await owned(deploymentId), buildId, deploymentVersion).catch(() => null) : null;
      signal?.throwIfAborted();
      return publicVerification(await store.readVerification(deploymentId, id), latest);
    }

    const { agent, endpoint, token, managedIdentity, allowedPermissionModes } = await agents.connect(target.cloudAgentId);
    const deployment = agent.deployment;
    if (deployment.id !== deploymentId || deployment.buildId !== buildId || deployment.versionId !== target.deploymentVersion
      || managedIdentity?.agentId !== target.cloudAgentId || managedIdentity.versionId !== target.versionId
      || managedIdentity.manifestSha256 !== target.manifestSha256 || !allowedPermissionModes?.includes('read-only') || !deployment.model) {
      throw targetUnavailable();
    }
    signal?.throwIfAborted();
    if (!await store.beginVerification(deploymentId, id, intent)) return replay(await store.readVerification(deploymentId, id));

    // Only the winner of the durable intent may dispatch. An interrupted
    // attempt stays pending after restart and the same token never runs again.
    let result = { status: 'unconfirmed' };
    let latest = null;
    try {
      const deadline = AbortSignal.timeout(120_000);
      const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
      requestSignal.throwIfAborted();
      const response = await fetchImpl(`${endpoint}/v1/responses`, { method: 'POST', redirect: 'error', signal: requestSignal,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json',
          'x-agentkit-permission-mode': 'read-only', 'x-agentengine-target-version-id': target.versionId,
          'x-agentengine-manifest-sha256': target.manifestSha256 },
        body: JSON.stringify({ input, model: deployment.model, stream: false, session_id: invocationId, request_id: invocationId,
          metadata: { studio_verification: id } }) });
      const body = await readResponse(response, requestSignal);
      const evidence = readEvidence(body, intent, deployment.model);
      if (evidence) {
        result = { ...result, ...evidence };
        latest = await targetFor(await owned(deploymentId), buildId, deploymentVersion);
        requestSignal.throwIfAborted();
        if (sameTarget(target, latest)) result.status = body.output_text.trim() === expectedOutput.trim() ? 'passed' : 'failed';
      }
    } catch {
      // The request may have reached the Runtime. Preserve its intent and any
      // validated identifiers and require a new explicit attempt to run again.
    }
    await store.finishVerification(deploymentId, id, result);
    signal?.throwIfAborted();
    return publicVerification(await store.readVerification(deploymentId, id), latest);
  }
  return { list, verify, cloudList };
}
