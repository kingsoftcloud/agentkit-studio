import { credentialScopes } from './deployment-store.mjs';
import { deploymentRejections, deploymentPermissionMessages } from './deployment-permission.mjs';
/** Single-attempt in-place updates; acceptance requires the serving bundle's identity. */
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { mcpDeploymentCredentialName, sha256, portableError } from './portable-resources.mjs';
import { verifyPortableBundle } from './portable-bundle.mjs';
import { planKs3BundleUpload } from './ks3-bundle-store.mjs';
import { createContainerDeploymentEnvironment } from './container-deployment-env.mjs';
import { resolveDeploymentCredentials, PLATFORM_CREDENTIAL_NAMES } from './deployment-credentials.mjs';
import { currentDeployment, deploymentVersions, deploymentVersionId, managedDeclaration, pendingRollout, publicDeployment,
  verifyDeploymentRemote, observedManagedDeployment, observedReceiptVersion, readyManagedDeployment, probeDeploymentVersion, cloudAgentGone, CLOUD_AGENT_GONE_FAILURE } from './deployment-versions.mjs';
import { parseManagedRuntimeManifest } from './managed-runtime-manifest.mjs';

const managed = ['AGENTKIT_BUNDLE_SHA256', 'AGENTKIT_BUNDLE_SOURCE', 'AGENTKIT_RUNTIME_TOKEN', 'AGENTKIT_DEPLOYMENT_VERSION', 'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'OPENAI_MODEL_NAME'];
export const rolloutIdForRequest = key => `upd_${sha256(key).slice(0, 32)}`;

// Older clients recorded a rejected multiline manifest as an uncertain write.
// A plain 400 or a still-running old version alone cannot rule out a lost receipt.
function rejectedMultilineUpdate(record, remote) {
  const { rollout } = record, { plan, failure, base } = rollout;
  if (rollout.status !== 'UNKNOWN' || rollout.kind !== 'upgrade' || rollout.targetVersion
    || failure?.code !== 'SERVER_ACTION_FAILED' || failure.action !== 'UpdateAgent' || failure.status !== 400
    || !plan.agentDescription?.includes('\n') || typeof plan.managedManifest !== 'string'
    || sha256(plan.managedManifest) !== plan.managedManifestSha256
    || remote.Basic.Status !== 'RUNNING' || !base || rollout.previousVersion !== base.platformVersionId) return false;
  const serving = observedReceiptVersion(record, remote);
  if (!serving || serving.id !== deploymentVersionId(record) || serving.platformVersionId !== base.platformVersionId
    || serving.manifestSha256 !== base.manifestSha256) return false;
  try {
    parseManagedRuntimeManifest(plan.managedManifest, { runtimeName: plan.runtime, runtimeVersion: plan.runtimeVersion });
    return false;
  } catch (error) {
    return error.code === 'MANAGED_MANIFEST_INVALID' && error.message === 'invalid description';
  }
}

function managedBase(remote) {
  const observed = observedManagedDeployment(remote);
  const { artifact } = managedDeclaration(remote);
  return observed && artifact ? { ...observed, bundleObjectKey: artifact.ObjectKey } : observed;
}

function managedEnvironmentPatch(current, upsert) {
  const { runtime, manifest } = managedDeclaration(current);
  const declaration = parseManagedRuntimeManifest(manifest, { runtimeName: runtime.Name, runtimeVersion: runtime.Version });
  const names = new Set(upsert.map(item => item.Key));
  const removed = (declaration.resources?.mcp_servers || []).flatMap(mcp => Object.entries(mcp.env_refs || {})
    .filter(([header, name]) => name === mcpDeploymentCredentialName(mcp.id, header) && !names.has(name))
    .map(([, name]) => name));
  return { ...(upsert.length ? { Upsert: upsert } : {}), ...(removed.length ? { Delete: [...new Set(removed)] } : {}) };
}

export function createDeploymentRollouts({ store, owned, detail, images, assemble, portableBundles, models, adapters,
  credentials, configuration, env, client, operations, fetchImpl, uploadBundle, exclusive, failure, endpointFor }) {
  async function archive(plan) {
    const zip = Buffer.from((await portableBundles.download(plan.agentId, plan.buildId, plan.bundleId)).base64, 'base64');
    if (sha256(zip) !== plan.bundleSha256) throw portableError('DEPLOYMENT_BUNDLE_MISMATCH', '历史冻结包已变化，请核对后重试');
    const { manifest } = verifyPortableBundle(zip);
    if (manifest.agentId !== plan.agentId || manifest.buildId !== plan.buildId) throw portableError('DEPLOYMENT_BUNDLE_MISMATCH', '历史冻结包身份不匹配');
    return { zip, manifest };
  }
  async function identity(record) {
    const actor = await client.inspectIdentity({ forceRefresh: true });
    const { values } = await configuration.resolve();
    if (actor.kind !== 'subaccount' || actor.userUuid !== record.plan.identity.userUuid || actor.accountId !== record.plan.identity.accountId) {
      throw portableError('CLOUD_SUBACCOUNT_REQUIRED', '更新需要原部署的已核验子账号');
    }
    if (!credentialScopes(values).includes(record.plan.credentialScope)) throw portableError('DEPLOYMENT_ACCOUNT_CHANGED', '云端配置已变化，请重新检查部署');
    return values;
  }
  async function assertManagedLifecycle(plan) {
    if (plan.runtime === 'ksxc') return;
    // AgentEngine advertises KSXC in the storage contract only when the
    // shared DSH lifecycle (and its UpdateAgent CAS) is enabled.
    const response = await client.getBootstrapConfig({ region: plan.region, runtime: 'ksxc' }).catch(() => null);
    const data = response?.data, storage = data?.Capabilities?.ContainerStorage;
    if (data?.Product !== 'agentkit-studio' || data.ClientType !== 'studio' || data.Framework !== 'ksxc'
      || data.Region !== plan.region || data.Environment !== plan.environment
      || storage?.Contract !== 'agentengine.container-storage/v1' || !Array.isArray(storage.Frameworks) || !storage.Frameworks.includes('ksxc')) {
      throw portableError('DEPLOYMENT_UPDATE_LIFECYCLE_UNAVAILABLE', '当前环境尚未确认托管实例升级能力，已停止原地更新');
    }
  }
  async function prepareTarget(input, exporting, adoption) {
    const record = adoption?.record ?? await owned(String(input.deploymentId || ''), { refreshInitial: exporting });
    const current = currentDeployment(record);
    const declarative = current.plan.deploymentType === 'ManagedRuntime';
    // A failed application cannot become READY until its frozen package is repaired.
    // Still require the same owned, running cloud instance and no unresolved rollout.
    if (!['READY', 'STARTING', 'ACTION_REQUIRED'].includes(record.state) || pendingRollout(record)) throw portableError('DEPLOYMENT_UPDATE_UNAVAILABLE', '请等待云端实例运行且当前更新已确认后再升级或回滚');
    const version = input.rollbackVersionId && deploymentVersions(record).find(item => item.id === input.rollbackVersionId);
    if (input.rollbackVersionId && !version) throw portableError('DEPLOYMENT_VERSION_NOT_FOUND', '历史部署版本不存在');
    const platformRollback = declarative && version?.platformVersionId && version.manifestSha256;
    await client.checkDeploymentPermission(platformRollback ? 'rollback' : 'update', record.cloudAgentId);
    // The cloud Agent can be deleted from the console while this receipt stays
    // pristine. Retire the receipt and keep the product copy readable: an
    // upgrade is impossible, which is different from a transient platform fault.
    let remote;
    try { remote = await detail(record, { repair: true, allowHistory: true, ...(adoption && { includeApiKey: false }) }); }
    catch (error) {
      if (adoption) throw error;
      if (cloudAgentGone(error)) {
        await store.update(record.id, { state: 'DELETED', failure: null, lastCheckedAt: new Date().toISOString() });
        throw portableError('DEPLOYMENT_CLOUD_DELETED', CLOUD_AGENT_GONE_FAILURE.message);
      }
      // A READY or STARTING receipt whose cloud declaration drifted is a foreign
      // mutation: refuse this preview, but park the receipt so the panel offers
      // "用所选版本修复" instead of repeating the same refusal forever.
      if (error?.code === 'DEPLOYMENT_PROVENANCE_MISMATCH' && record.state !== 'ACTION_REQUIRED') {
        await store.update(record.id, { state: 'ACTION_REQUIRED', tokenBound: false, failure: failure(error), lastCheckedAt: new Date().toISOString() });
        throw portableError('DEPLOYMENT_PROVENANCE_MISMATCH', '云端 Agent 的声明已变化，已标记为需要处理；请用所选版本修复');
      }
      throw error;
    }
    if (remote.Basic.Status !== 'RUNNING' || (!declarative && !(remote.Basic.ReadyReplicas > 0))) throw portableError('DEPLOYMENT_UPDATE_UNAVAILABLE', '云端实例当前不允许更新');
    if (declarative && managedDeclaration(remote).artifact && !observedReceiptVersion(record, remote)) {
      throw portableError('DEPLOYMENT_PROVENANCE_MISMATCH', '当前运行包没有匹配的发布记录，请核对云端版本');
    }
    const base = declarative ? managedBase(remote) : null;
    if (adoption && (base?.platformVersionId !== record.platformVersionId || base?.manifestSha256 !== record.manifestSha256)) {
      throw portableError('DEPLOYMENT_PREVIEW_STALE', '导入后云端实例已变化，请重新检查。');
    }
    if (declarative && !base) throw portableError('DEPLOYMENT_UPDATE_UNAVAILABLE', '云端当前运行版本尚未核对，暂不能升级或回滚');
    const verifiedScopes = credentialScopes(await identity(record));
    if (declarative) await assertManagedLifecycle(current.plan);
    let prepared, rollbackPlatformVersionId;
    if (version) {
      if (platformRollback) {
        rollbackPlatformVersionId = version.platformVersionId;
        prepared = { plan: version.plan };
      } else {
        const { image, catalog } = await images.resolve(version.plan.runtime, version.plan.image.id);
        if (image.image !== version.plan.image.image || catalog.region !== version.plan.region || catalog.environment !== version.plan.environment) {
          throw portableError('DEPLOYMENT_PREVIEW_STALE', '历史镜像目录已变化，不能回滚到未核验的镜像');
        }
        if (declarative) {
          if (version.plan.bundleRequired) throw portableError('DEPLOYMENT_VERSION_NOT_FOUND', '此运行包缺少平台版本记录，无法安全回滚');
          prepared = await assemble({ deploymentType: 'ManagedRuntime', agentId: version.plan.agentId, buildId: version.plan.buildId,
            releaseId: image.id, resources: version.plan.resources });
        } else {
          const { zip } = await archive(version.plan), { values } = await configuration.resolve();
          prepared = { plan: { ...version.plan, image, catalogRevision: catalog.revision }, zip, values,
            resolved: await resolveDeploymentCredentials({ zip, models, adapters, credentials, configuration, env }) };
        }
      }
    } else {
      const sameBuild = input.buildId === current.plan.buildId;
      // An in-place update must keep the receipt's deployment type. Without it
      // `assemble()` falls back to `AGENTKIT_STUDIO_DEPLOYMENT_TYPE` or Container,
      // so updating a managed Agent (dsh-native, harness, codex) rebuilt a Container
      // plan whose bucket and storage endpoint are set where the receipt has null
      // and answered DEPLOYMENT_UPDATE_SCOPE_CHANGED for every managed deployment.
      prepared = await assemble({ ...input, deploymentType: current.plan.deploymentType, ...(sameBuild ? { bundleId: current.plan.bundleId } : {}),
        ...(exporting && { bundleUploadId: undefined }),
        releaseId: input.releaseId || (!input.useRecommendedImage && current.plan.image.runtimeIdentity ? current.plan.image.id : undefined),
        agentId: current.plan.agentId, resources: { ...current.plan.resources, storageGiB: current.plan.resources.storageGiB ?? 0 } },
      exporting && !sameBuild);
    }
    if (!rollbackPlatformVersionId && current.plan.runtime !== 'ksxc' && !prepared.plan.image.runtimeIdentity) throw portableError('DEPLOYMENT_IMAGE_UPGRADE_REQUIRED', '目标镜像尚未声明版本探测能力，请先发布支持升级回滚的 Studio 镜像');
    prepared.plan = { ...prepared.plan, name: current.plan.name };
    // Name the field that drifted: "升级须保留 Agent、运行时、账号和部署位置" alone
    // leaves the operator guessing which setting to restore, and every one of these
    // fields is silent until the frozen receipt is compared with a fresh resolution.
    const scope = [['agentId', 'Agent'], ['runtime', '运行时'], ['credentialScope', '账号'], ['region', '区域'],
      ['environment', '环境']];
    // Declarative versions have no storage coordinates. Managed uploads always
    // derive them from the verified account and physical region in assemble().
    if (!declarative || (current.plan.bundleRequired && prepared.plan.bundleRequired)) {
      scope.push(['bucket', '存储桶'], ['storageEndpoint', '存储地址']);
    }
    const drift = scope.filter(([field]) => field === 'credentialScope'
      ? !verifiedScopes.includes(prepared.plan[field]) || !verifiedScopes.includes(current.plan[field])
      : (prepared.plan[field] ?? null) !== (current.plan[field] ?? null));
    if (drift.length) {
      const show = (field, value) => value === null || value === undefined ? '未设置'
        : field === 'credentialScope' ? `${String(value).slice(0, 8)}…` : String(value);
      throw portableError('DEPLOYMENT_UPDATE_SCOPE_CHANGED',
        `升级须保留 Agent、运行时、账号和部署位置；当前变化：${drift.map(([field, label]) => `${label}（${show(field, current.plan[field])} → ${show(field, prepared.plan[field])}）`).join('、')}。其他场景请创建独立部署`);
    }
    // A managed declaration is the content that changes; only a receipt that also
    // carries a portable bundle has a digest of its own. Comparing `bundleSha256`
    // for every non-KSXC runtime made a changed prompt look like "already running"
    // because both sides were null.
    const sameContent = prepared.plan.deploymentType === 'ManagedRuntime'
      ? prepared.plan.managedManifestSha256 === current.plan.managedManifestSha256
        && (prepared.plan.agentDescription ?? '') === (current.plan.agentDescription ?? '')
        && (prepared.plan.bundleSha256 ?? null) === (current.plan.bundleSha256 ?? null)
      : prepared.plan.bundleSha256 === current.plan.bundleSha256;
    // A repair targets the verified serving declaration, which has drifted from the local receipt.
    const serving = observedReceiptVersion(record, remote);
    const sameVersion = rollbackPlatformVersionId ? rollbackPlatformVersionId === base.platformVersionId
      : declarative && (record.state === 'ACTION_REQUIRED' || (serving && serving.id !== deploymentVersionId(record)))
      ? Boolean(readyManagedDeployment(remote, prepared.plan))
      : sameContent && prepared.plan.image.image === current.plan.image.image;
    if (sameVersion) {
      throw portableError('DEPLOYMENT_VERSION_UNCHANGED', '所选冻结包和镜像已在运行');
    }
    const previewId = sha256(JSON.stringify([record.id, deploymentVersionId(record), input.rollbackVersionId || null, prepared.plan,
      ...(declarative ? [base, rollbackPlatformVersionId || prepared.fingerprint] : [])]));
    return { ...prepared, record, previewId, base, rollbackPlatformVersionId };
  }
  async function prepare(input, adoption) {
    await store.preflight();
    const { plan, record, previewId, base, rollbackPlatformVersionId } = await prepareTarget(input, true, adoption);
    const { credentialScope: scope, bucket, storageEndpoint, ...preview } = plan;
    return { ...preview, deploymentId: record.id, previewId, releaseId: plan.image.id,
      rollbackVersionId: input.rollbackVersionId || null, fromVersionId: deploymentVersionId(record),
      ...(base ? { expectedPlatformVersionId: base.platformVersionId } : {}),
      ...(rollbackPlatformVersionId ? { rollbackPlatformVersionId } : {}),
      warnings: ['保留当前云端 Agent 和规格；切换期间暂不可发起对话', '完成后请开启新会话，历史会话仍保留',
        plan.resources.storageGiB ? `保留 ${plan.resources.storageGiB} GiB 持久化存储，各冻结版本使用独立历史目录` : '当前实例使用临时存储，切换会丢失原实例的对话历史'] };
  }
  async function run(id, attemptId, prepared) {
    return exclusive(id, async () => {
      let record = await owned(id), rollout = record.rollout;
      if (rollout?.id !== attemptId || rollout.status !== 'PREPARED') return;
      try {
        const values = await identity(record);
        await client.checkDeploymentPermission(rollout.rollbackPlatformVersionId ? 'rollback' : 'update', record.cloudAgentId, { configuration: { values } });
        let remote;
        try { remote = await detail(record, { repair: rollout.repair === true, allowHistory: true }); }
        catch (error) {
          if (!cloudAgentGone(error)) throw error;
          await store.update(id, { state: 'DELETED', failure: null, lastCheckedAt: new Date().toISOString() });
          return;
        }
        if (remote.Basic.Status !== 'RUNNING' || (rollout.plan.deploymentType !== 'ManagedRuntime' && !(remote.Basic.ReadyReplicas > 0))) {
          throw portableError('DEPLOYMENT_UPDATE_UNAVAILABLE', '实例尚未就绪');
        }
        if (rollout.plan.deploymentType === 'ManagedRuntime') {
          const assertBase = () => {
            if (remote.Basic.Status !== 'RUNNING' || !rollout.base || !isDeepStrictEqual(managedBase(remote), rollout.base)) {
              throw portableError('DEPLOYMENT_PREVIEW_STALE', '云端运行版本已变化，请重新检查部署');
            }
          };
          assertBase();
          await assertManagedLifecycle(rollout.plan);
          const rollback = rollout.rollbackPlatformVersionId;
          if (!rollback && rollout.plan.bundleArtifact) {
            if (!await store.claim(id, attemptId + '-upload')) return;
            rollout = { ...rollout, status: 'UPLOADING', source: prepared.source };
            await store.update(id, { rollout });
            await uploadBundle(prepared.zip, prepared.source, values);
            // Upload may take long enough for a different version to start serving.
            await identity(record);
            await client.checkDeploymentPermission('update', record.cloudAgentId, { configuration: { values } });
            remote = await detail(record, { repair: rollout.repair === true, allowHistory: true });
            assertBase();
          }
          const receipt = rollout.base;
          const environment = rollback ? null : managedEnvironmentPatch(remote, prepared.managedEnvironment);
          if (!await store.claim(id, `${attemptId}-apply`)) return;
          rollout = { ...rollout, status: 'APPLYING', previousVersion: receipt.platformVersionId,
            ...(rollback ? { targetVersion: rollback } : {}) };
          await store.update(id, { rollout });
          const cloud = client.forAgent(record.cloudAgentId, { values });
          const request = { requestId: rollout.requestId };
          const change = { ExpectedVersionId: receipt.platformVersionId, ClientToken: rollout.requestId };
          if (rollback) {
            const { data } = await cloud.rollbackVersion({ ...change, TargetVersionId: rollback }, request);
            if (data?.AgentId !== record.cloudAgentId || data?.TargetVersionId !== rollback) {
              throw portableError('DEPLOYMENT_UPDATE_UNCONFIRMED', '平台未确认目标版本，等待核对回滚结果');
            }
            return { deploymentId: id, summary: '回滚已提交，等待云端版本生效' };
          }
          const { data } = await cloud.update({
            ...change,
            Description: rollout.plan.agentDescription,
            DeploymentType: 'ManagedRuntime',
            ManagedRuntimeConfig: { Manifest: rollout.plan.managedManifest, RuntimeName: rollout.plan.runtime, RuntimeVersion: rollout.plan.runtimeVersion,
              // An omitted artifact inherits the serving one. Explicit null removes it.
              ...(rollout.plan.bundleArtifact || managedDeclaration(remote).artifact ? { StudioBundleArtifact: rollout.plan.bundleArtifact ?? null } : {}) },
            ...(Object.keys(environment).length ? { EnvironmentVariablePatch: environment } : {}),
          }, request);
          if (typeof data?.TargetVersionId === 'string' && data.TargetVersionId && data.TargetVersionId !== rollout.previousVersion) {
            rollout = { ...rollout, targetVersion: data.TargetVersionId };
            await store.update(id, { rollout });
          } else if (rollout.plan.runtime !== 'ksxc') {
            throw portableError('DEPLOYMENT_UPDATE_UNCONFIRMED', '平台未返回目标版本，等待核对更新结果');
          }
          return { deploymentId: id, summary: '更新已提交，等待云端版本生效' };
        }
        const token = remote.QuickAccess?.ApiKey;
        if (typeof token !== 'string' || token.length < 24 || token.includes('*')) {
          throw portableError('DEPLOYMENT_UPDATE_UNAVAILABLE', '实例或访问令牌尚未就绪');
        }
        const source = planKs3BundleUpload(prepared.zip, { endpoint: rollout.plan.storageEndpoint, bucket: rollout.plan.bucket, uploadId: randomUUID() });
        rollout = { ...rollout, status: 'UPLOADING', source };
        if (!await store.claim(id, `${attemptId}-upload`)) return;
        await store.update(id, { rollout, state: 'UPDATING' });
        await uploadBundle(prepared.zip, source, values);
        const environment = createContainerDeploymentEnvironment({ zip: prepared.zip, expectedSha256: source.sha256,
          runtimeToken: token, credentials: prepared.resolved, bundleSource: source }).filter(item => !PLATFORM_CREDENTIAL_NAMES.has(item.Key));
        environment.push({ Key: 'AGENTKIT_DEPLOYMENT_VERSION', Value: rollout.id, IsSensitive: false });
        const old = await archive(currentDeployment(record).plan);
        const names = new Set(environment.map(item => item.Key));
        const deleted = [...new Set([...managed, ...old.manifest.requirements.map(item => item.name)])].filter(name => !names.has(name) && !PLATFORM_CREDENTIAL_NAMES.has(name));
        await identity(record);
        try { await detail(record); } // Refuse a foreign/manual change made while uploading.
        catch (error) {
          if (!cloudAgentGone(error)) throw error;
          await store.update(id, { state: 'DELETED', failure: null, lastCheckedAt: new Date().toISOString() });
          return;
        }
        if (!await store.claim(id, `${attemptId}-apply`)) return;
        rollout = { ...rollout, status: 'APPLYING' };
        await store.update(id, { rollout });
        const image = rollout.plan.image;
        await client.forAgent(record.cloudAgentId, { values }).update({
          Description: rollout.plan.agentDescription,
          ContainerConfig: { ImageType: 'Personal', NameSpace: image.namespace, ImageRepo: image.repository, ImageVersion: image.version,
            ImageAddr: image.image, Visibility: 'public', RequireCredential: false, Port: image.port },
          EnvironmentVariablePatch: { Upsert: environment, Delete: deleted },
        }, { requestId: rollout.requestId });
      } catch (error) {
        const versionRejected = rollout.plan.deploymentType === 'ManagedRuntime'
          && ['UpdateAgent', 'RollbackVersion'].includes(error?.action) && error.status === 409 && error.code === 'DEPLOYMENT_PREVIEW_STALE';
        const rollbackUnavailable = error?.action === 'RollbackVersion' && error.code === 'SERVER_ACTION_NOT_REGISTERED';
        const authorizationFailure = Boolean(deploymentPermissionMessages[error?.code]);
        const uncertain = rollout.status === 'APPLYING' && !versionRejected && !rollbackUnavailable && !authorizationFailure && !deploymentRejections[error?.code];
        rollout = { ...rollout, status: uncertain ? 'UNKNOWN' : 'FAILED' };
        const result = failure(error);
        if (versionRejected) result.message = '云端运行版本已变化，请重新检查部署';
        if (rollbackUnavailable) result.message = '当前云端入口无法调用平台回滚接口';
        const state = authorizationFailure ? (rollout.previousState || 'ACTION_REQUIRED') : uncertain ? 'UPDATE_UNKNOWN' : 'ACTION_REQUIRED';
        await store.update(id, { rollout: { ...rollout, failure: result }, state, failure: result });
        throw portableError(result.code, result.message);
      }
      return { deploymentId: id, summary: '更新已提交，等待入口版本验证' };
    });
  }
  async function apply(input, adoption) {
    const key = String(input.idempotencyKey || '');
    if (!/^[A-Za-z0-9._:-]{8,200}$/.test(key)) throw portableError('DEPLOYMENT_REQUEST_ID_REQUIRED', '更新需要独立的请求标识');
    const attemptId = rolloutIdForRequest(key);
    const requestFingerprint = sha256(JSON.stringify([input.previewId, input.buildId, input.bundleId, input.releaseId, input.rollbackVersionId || null]));
    return exclusive(input.deploymentId, async () => {
      let record = adoption?.record ?? await owned(input.deploymentId);
      const previous = [record.rollout, ...(record.rolloutHistory || [])].find(item => item?.id === attemptId);
      if (previous) {
        if (previous.requestFingerprint !== requestFingerprint) throw portableError('DEPLOYMENT_IDEMPOTENCY_CONFLICT', '同一请求已用于其他更新');
        return publicDeployment(record); // Never replay an uncertain write after restart.
      }
      const prepared = await prepareTarget(input, false, adoption);
      if (prepared.previewId !== input.previewId) throw portableError('DEPLOYMENT_PREVIEW_STALE', '部署版本、目录或配置已变化，请重新检查');
      const rollout = { id: attemptId, requestFingerprint, requestId: randomUUID(), kind: input.rollbackVersionId ? 'rollback' : 'upgrade',
        status: 'PREPARED', previousState: record.state, fromVersionId: deploymentVersionId(record), plan: prepared.plan, startedAt: new Date().toISOString(),
        ...(prepared.rollbackPlatformVersionId ? { rollbackPlatformVersionId: prepared.rollbackPlatformVersionId } : {}),
        ...(prepared.base ? { base: prepared.base, ...(record.state === 'ACTION_REQUIRED' ? { repair: true } : {}) } : {}) };
      record = adoption
        ? (await store.create(record.plan, adoption.key, { ...record, rollout })).record
        : await store.update(record.id, { rollout, state: 'UPDATING', failure: null,
          rolloutHistory: [...(record.rolloutHistory || []), ...(record.rollout ? [record.rollout] : [])] });
      await operations.submit({ kind: 'deployment', resourceId: record.plan.agentId, idempotencyKey: `${record.id}-${attemptId}`,
        requestFingerprint, metadata: { deploymentId: record.id, rolloutId: attemptId, revision: rollout.plan.revision }, runner: () => run(record.id, attemptId, prepared) });
      return publicDeployment(record);
    });
  }
  async function refresh(record, remote, common) {
    if (!pendingRollout(record)) return null;
    const rollout = record.rollout, endpoint = endpointFor(remote, record), token = remote.QuickAccess?.ApiKey;
    if (['PREPARED', 'UPLOADING'].includes(rollout.status)) {
      const operation = (await operations.list()).find(item => item.metadata?.deploymentId === record.id && item.metadata?.rolloutId === rollout.id);
      if (!operation || ['failed', 'cancelled'].includes(operation.status)) {
        return store.update(record.id, { ...common, state: 'ACTION_REQUIRED', rollout: { ...rollout, status: 'FAILED' },
          failure: { code: 'DEPLOYMENT_UPDATE_INTERRUPTED', message: '更新在提交云端前中断；刷新确认原实例状态后，可重新检查版本' } });
      }
    }
    if (rollout.plan.deploymentType === 'ManagedRuntime' && ['APPLYING', 'UNKNOWN'].includes(rollout.status)) {
      if (rejectedMultilineUpdate(record, remote)) {
        const code = 'DEPLOYMENT_DESCRIPTION_REJECTED';
        const rejection = { ...rollout.failure, code, message: deploymentRejections[code] };
        // Keep the failed attempt in history. A new submit still needs user confirmation.
        return store.update(record.id, { ...common, state: 'READY', rollout: { ...rollout, status: 'FAILED', failure: rejection } });
      }
      const receipt = readyManagedDeployment(remote, rollout.plan), ksxc = rollout.plan.runtime === 'ksxc';
      // A transport failure can lose TargetVersionId after a successful write.
      // Require a *new*, fully observed version of the exact frozen declaration,
      // not just RUNNING, a stale version or the previous manifest.
      const recovered = receipt && !rollout.targetVersion && rollout.kind === 'upgrade'
        && rollout.previousVersion === rollout.base?.platformVersionId && rollout.base?.manifestSha256
        && (receipt.manifestSha256 !== rollout.base.manifestSha256 || rollout.plan.bundleArtifact?.ObjectKey !== rollout.base.bundleObjectKey)
        && !deploymentVersions(record).some(item => item.platformVersionId === receipt.platformVersionId)
        && remote.Basic.Description === rollout.plan.agentDescription;
      if (receipt && receipt.platformVersionId !== rollout.previousVersion
        && (rollout.targetVersion ? receipt.platformVersionId === rollout.targetVersion : ksxc || recovered)
        && remote.Basic.Status === 'RUNNING') {
        const version = { id: rollout.id, plan: rollout.plan, source: null, completedAt: new Date().toISOString(), ...receipt };
        return store.update(record.id, { ...common, state: 'READY', activeVersion: version,
          versions: [...deploymentVersions(record), version],
          rollout: { ...rollout, targetVersion: receipt.platformVersionId, failure: null, status: 'SUCCEEDED' }, endpoint, tokenBound: false });
      }
      return store.update(record.id, { ...common, state: rollout.status === 'UNKNOWN' ? 'UPDATE_UNKNOWN' : 'UPDATING', tokenBound: false });
    }
    let matches = false;
    try { verifyDeploymentRemote(remote, { ...record, plan: rollout.plan }); matches = true; } catch {}
    if (['APPLYING', 'UNKNOWN'].includes(rollout.status) && matches && remote.Basic.Status === 'RUNNING' && common.readyReplicas > 0
      && endpoint && typeof token === 'string' && token.length >= 24 && !token.includes('*')
      && await probeDeploymentVersion({ fetchImpl, endpoint, token, plan: rollout.plan, versionId: rollout.id })) {
      const version = { id: rollout.id, plan: rollout.plan, source: rollout.source, completedAt: new Date().toISOString() };
      return store.update(record.id, { ...common, state: 'READY', activeVersion: version,
        versions: [...deploymentVersions(record), version], rollout: { ...rollout, status: 'SUCCEEDED' }, endpoint, tokenBound: true });
    }
    return store.update(record.id, { ...common, state: rollout.status === 'UNKNOWN' ? 'UPDATE_UNKNOWN' : 'UPDATING', tokenBound: false });
  }
  return { prepare, apply, refresh };
}
