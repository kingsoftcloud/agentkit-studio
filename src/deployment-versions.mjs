/** A deployment's creation intent stays immutable; successful versions are append-only. */
import { isDeepStrictEqual } from 'node:util';
import { DSH_MANIFEST_FORMAT, parseManagedRuntimeManifest } from './managed-runtime-manifest.mjs';
import { portableError, sha256 } from './portable-resources.mjs';

import { pendingRollout } from './agent-workbench-status.mjs';

export { pendingRollout };

// Basic.Status can be RUNNING before the initial version is observable.
export function awaitingInitialVersion(record) {
  return record?.state === 'READY' && record.cloudAgentId && record.plan.deploymentType === 'ManagedRuntime'
    && !record.platformVersionId && !record.activeVersion && !pendingRollout(record);
}

// Managed DSH revokes access at acceptance and cleans up asynchronously.
// A negative or unrelated receipt is never proof that this Agent was deleted.
export function deletionState(receipt, agentId) {
  if (!receipt || receipt.Accepted === false || (receipt.AgentId != null && receipt.AgentId !== agentId)) return;
  if (receipt.AgentId === agentId && receipt.Accepted === true && receipt.Status === 'DELETING'
    && receipt.Deleted === false && receipt.deleted !== true) return 'DELETING';
  if (receipt.Deleted !== false && receipt.deleted !== false && (receipt.Deleted === true || receipt.deleted === true)) return 'DELETED';
}

/**
 * Whether a cloud call failed because the Agent no longer exists.
 *
 * A DeleteAgent performed outside Studio (cloud console, another machine) makes
 * GetAgent/DeleteAgent answer 404 forever, while the local receipt keeps a
 * pristine state. Every read and write path must agree on that meaning, so the
 * predicate lives with the deployment record contract instead of each caller.
 */
export const cloudAgentGone = error => {
  const status = Number(error?.status ?? error?.cause?.status ?? 0);
  if (status === 404) return true;
  // Transport layers that only format the status into the message (older Host
  // builds) must not leak a raw `GetAgent 请求失败（404）` to the product surface.
  const message = String(error?.message || '');
  return /（404）\s*$/.test(message) && /GetAgent|DeleteAgent/.test(message);
};

/** Failure stamped on a receipt whose cloud Agent was deleted elsewhere. */
export const CLOUD_AGENT_GONE_FAILURE = Object.freeze({
  code: 'CLOUD_AGENT_DELETED', message: '云端实例已不存在，本地记录已标记为已删除，可勾选「显示已删除」查看',
});

export function currentDeployment(record) {
  return record.activeVersion ? { ...record, plan: record.activeVersion.plan, source: record.activeVersion.source } : record;
}
export function deploymentVersions(record) {
  return record.versions?.length ? record.versions : [{ id: 'initial', plan: record.plan, source: record.source, completedAt: record.createdAt,
    platformVersionId: record.platformVersionId, manifestSha256: record.manifestSha256 }];
}
export function deploymentVersionId(record) { return record.activeVersion?.id || 'initial'; }
export function publicDeployment(record) {
  const { plan: original, source, fingerprint, format, activeVersion, versions, rollout, rolloutHistory, ...state } = record;
  const { plan } = currentDeployment(record);
  const version = item => ({ id: item.id, buildId: item.plan.buildId, revision: item.plan.revision,
    imageVersion: item.plan.image.version, completedAt: item.completedAt,
    ...(item.platformVersionId && item.manifestSha256 ? { platformVersionId: item.platformVersionId } : {}) });
  return { ...state, agentId: plan.agentId, agentName: plan.agentName, buildId: plan.buildId, bundleId: plan.bundleId,
    revision: plan.revision, runtime: plan.runtime, deploymentType: plan.deploymentType || 'Container', region: plan.region, environment: plan.environment,
    imageVersion: plan.image.version, imageDigest: plan.image.digest, resources: plan.resources,
    notices: plan.image.notices, identity: plan.identity, name: plan.name, status: record.state,
    ...(plan.adopted ? { adopted: true } : {}),
    versionId: deploymentVersionId(record), versions: deploymentVersions(record).map(version),
    ...(rollout ? { rollout: { id: rollout.id, kind: rollout.kind, status: rollout.status,
      buildId: rollout.plan.buildId, revision: rollout.plan.revision, startedAt: rollout.startedAt } } : {}) };
}
export function managedDeclaration(detail) {
  const deployment = detail?.Deployment || {};
  const runtime = deployment.RuntimeConfig || detail?.RuntimeConfig || {};
  return { deployment, runtime, artifact: runtime.StudioBundleArtifact ?? runtime.studioBundleArtifact ?? null,
    manifest: (deployment.ManagedRuntimeConfig || detail?.ManagedRuntimeConfig)?.Manifest };
}

/**
 * Whether the cloud Agent still carries the declaration this receipt froze.
 *
 * Server canonicalizes the declaration with its own YAML emitter (PyYAML
 * `safe_dump`) before hashing it, so `ManifestSha256` is never byte-compatible
 * with the Studio serialization: a multi-line system prompt alone is dumped as a
 * block literal by Studio and as a quoted folded scalar by the platform. Provenance
 * therefore compares the parsed declarations, and only uses the platform digest to
 * prove that the echoed bytes are the ones it hashed. Comparing the two digests
 * directly reports `DEPLOYMENT_PROVENANCE_MISMATCH` for every Agent whose prompt
 * spans more than one line.
 */
export function managedRuntimeReceipt(detail, plan) {
  const { deployment, runtime, manifest, artifact } = managedDeclaration(detail);
  if (!isDeepStrictEqual(artifact, plan.bundleArtifact ?? null) || runtime.Name !== plan.runtime || runtime.Version !== plan.runtimeVersion
    || (runtime.ImageDigest || deployment.ArtifactPath) !== plan.image.image) return null;
  const receipt = { manifestSha256: runtime.ManifestSha256, runtimeVersion: runtime.Version };
  // An adopted declaration has no local manifest. Require the exact bytes the
  // platform returned at adoption and verify their digest again on every read.
  if (plan.adopted === true) {
    return typeof manifest === 'string' && !!manifest && runtime.ManifestSha256 === plan.managedManifestSha256
      && sha256(manifest) === runtime.ManifestSha256 ? receipt : null;
  }
  if (typeof manifest !== 'string') {
    // Platform builds that do not echo the declaration can only be matched by the
    // digest they froze; without one there is nothing left to compare.
    return !runtime.ManifestSha256 || runtime.ManifestSha256 === plan.managedManifestSha256 ? receipt : null;
  }
  if (runtime.ManifestSha256 !== sha256(manifest)) return null;
  const options = { runtimeName: plan.runtime, runtimeVersion: plan.runtimeVersion };
  try {
    if (isDeepStrictEqual(parseManagedRuntimeManifest(manifest, options), parseManagedRuntimeManifest(plan.managedManifest, options))) return receipt;
  } catch { /* The platform receipt must contain the same declaration. */ }
  return null;
}

/** KSXC additionally seals the declaration format; other managed runtimes do not. */
export function ksxcDeploymentReceipt(detail, plan) {
  const { runtime, manifest } = managedDeclaration(detail);
  if (runtime.ManifestFormat !== DSH_MANIFEST_FORMAT || typeof manifest !== 'string') return null;
  return managedRuntimeReceipt(detail, plan);
}

export function observedManagedDeployment(detail) {
  const state = detail.DeploymentState, { runtime, manifest } = managedDeclaration(detail);
  if (state?.Ready !== true || typeof state.ObservedVersionId !== 'string' || !state.ObservedVersionId
    || state.ObservedVersionId !== state.DesiredVersionId || runtime.ManifestFormat !== DSH_MANIFEST_FORMAT
    || typeof manifest !== 'string' || sha256(manifest) !== runtime.ManifestSha256) return null;
  return { platformVersionId: state.ObservedVersionId, manifestSha256: runtime.ManifestSha256 };
}

// A rollback through the cloud console can select an earlier verified version
// without changing this workspace's append-only publication receipts.
export function observedReceiptVersion(record, detail) {
  if (record.plan.deploymentType !== 'ManagedRuntime') return null;
  const live = observedManagedDeployment(detail);
  return live && deploymentVersions(record).find(item => item.platformVersionId === live.platformVersionId
    && item.manifestSha256 === live.manifestSha256 && isDeepStrictEqual(item.plan.bundleArtifact ?? null, managedDeclaration(detail).artifact));
}

export function readyManagedDeployment(detail, plan) {
  const observed = observedManagedDeployment(detail);
  return observed && managedRuntimeReceipt(detail, plan) ? observed : null;
}

/**
 * Prove the cloud Agent is still the one this receipt created, ignoring which
 * declaration it currently serves.
 *
 * A receipt parked in ACTION_REQUIRED by a provenance mismatch is exactly the
 * record the repair path must be able to update; re-proving the frozen
 * declaration there would answer "用所选版本修复" with the same mismatch forever.
 * Identity is the part that must never drift: a different AgentId or name means
 * the receipt belongs to another Agent, not to a repairable deployment.
 */
export function verifyDeploymentIdentity(detail, record) {
  const managed = record.plan?.deploymentType === 'ManagedRuntime';
  const sameAgent = detail.Basic?.AgentId === record.cloudAgentId && detail.Basic.Name === record.plan.name
    && (!managed || detail.Deployment?.DeploymentType === 'ManagedRuntime');
  if (!sameAgent) {
    throw portableError('DEPLOYMENT_PROVENANCE_MISMATCH', managed
      ? '云端 ManagedRuntime Agent 与冻结部署记录不一致，已停止管理操作'
      : '云端 Agent 与冻结部署记录不一致，已停止管理操作');
  }
}

export function verifyDeploymentRemote(detail, record) {
  if (record.plan?.deploymentType === 'ManagedRuntime') {
    const runtime = detail.Deployment?.RuntimeConfig || detail.RuntimeConfig || {};
    if (detail.Basic?.AgentId !== record.cloudAgentId || detail.Basic.Name !== record.plan.name
      || detail.Deployment?.DeploymentType !== 'ManagedRuntime'
      || (detail.Deployment?.ArtifactPath && detail.Deployment.ArtifactPath !== record.plan.image.image)
      || runtime.Name && runtime.Name !== record.plan.runtime
      || runtime.Version && runtime.Version !== record.plan.runtimeVersion
      || (record.plan.runtime === 'ksxc' ? !ksxcDeploymentReceipt(detail, record.plan)
        : !managedRuntimeReceipt(detail, record.plan))) {
      throw portableError('DEPLOYMENT_PROVENANCE_MISMATCH', '云端 ManagedRuntime Agent 与冻结部署记录不一致，已停止管理操作');
    }
    return;
  }
  const digest = detail.Advanced?.EnvironmentVariables?.find(item => item.Key === 'AGENTKIT_BUNDLE_SHA256')?.Value;
  if (detail.Basic?.AgentId !== record.cloudAgentId || detail.Basic.Name !== record.plan.name
    || detail.Deployment?.ArtifactPath !== record.plan.image.image || digest !== record.plan.bundleSha256) {
    throw portableError('DEPLOYMENT_PROVENANCE_MISMATCH', '云端 Agent 与冻结部署记录不一致，已停止管理操作');
  }
}
export async function inspectDeploymentVersion({ fetchImpl = fetch, endpoint, token, plan, versionId, manifestSha256 }) {
  const response = await fetchImpl(`${endpoint}/v1/agentkit/runtime`, { headers: { Authorization: `Bearer ${token}` },
    redirect: 'error', signal: AbortSignal.timeout(10000) });
  if (!response.ok) { await response.body?.cancel(); return null; }
  const body = await response.json();
  if (body.format === 'agentengine.managed-runtime/v1') {
    const agentMatches = body.agentId === plan.agentId || body.agentId === plan.cloudAgentId;
    // The Pod hashes the platform-canonical declaration it mounted, so only the
    // platform digest from GetAgent identifies the frozen declaration here; the
    // Studio serialization digest is a different value for the same declaration.
    const expected = manifestSha256 || plan.managedManifestSha256;
    return body.status === 'ready' && agentMatches
      && body.versionId === plan.runtimeVersion
      && (!expected || body.manifestSha256 === expected) ? body : null;
  }
  return body.format === 'agentkit.runtime-identity/v1' && body.status === 'ready' && body.agentId === plan.agentId
    && body.buildId === plan.buildId && body.bundleSha256 === plan.bundleSha256 && body.deploymentVersion === versionId ? body : null;
}
export async function probeDeploymentVersion(options) { return Boolean(await inspectDeploymentVersion(options)); }
