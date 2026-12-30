const ready = new Set(['READY', 'RUNNING', 'AVAILABLE', 'AVAILABLE_UPDATING']);
const publishing = new Set(['PREPARED', 'UPLOADING', 'UPLOADED', 'CREATING', 'PROVISIONING', 'CONFIGURING', 'TOKEN_PENDING', 'STARTING', 'UPDATING']);
const uncertain = new Set(['CREATE_UNKNOWN', 'UPLOAD_UNKNOWN', 'UPDATE_UNKNOWN', 'DELETE_UNKNOWN', 'ACTION_REQUIRED']);

export const pendingRollout = record => ['PREPARED', 'UPLOADING', 'APPLYING', 'UNKNOWN'].includes(record.rollout?.status);

// A definite create failure with no remote instance is history, not a target.
// Uncertain creates and failures with a remote ID must still block a new create.
export function isDeploymentTarget(record) {
  return record.state !== 'DELETED' && (record.state !== 'FAILED' || Boolean(record.cloudAgentId));
}

// Keep restore provenance. Only the original deployment's confirmed deletion
// in this draft's current credential scope releases its target requirement.
export function requiresRestoreTarget(source, scopedReceipts) {
  if (!source?.cloudAgentId) return false;
  return !source.deploymentId || !scopedReceipts.some(row => row.id === source.deploymentId
    && row.cloudAgentId === source.cloudAgentId && row.state === 'DELETED');
}

// A public receipt's root platformVersionId describes the initial deployment.
// Subsequent versions carry their own platform identity.
export function receiptPlatformVersionId(record) {
  return record?.versions?.find(item => item.id === record.versionId)?.platformVersionId
    || ((!record?.versionId || record.versionId === 'initial') ? record?.platformVersionId : null);
}

export function servingVersionChanged(record, cloudAgent) {
  const serving = cloudAgent?.deployment?.observedVersionId;
  const expected = receiptPlatformVersionId(record);
  return Boolean(serving && expected && serving !== expected);
}

// GetAgent exposes an observed version only when Ready and Desired == Observed.
// A Web deployment can serve chat without a matching Studio build. A rollback
// into our own history still waits for full deployment verification.
export function canChatWithExternalVersion(record, cloudAgent) {
  const serving = cloudAgent?.deployment?.observedVersionId;
  const expected = receiptPlatformVersionId(record);
  if (!serving || !expected || !record.name || !cloudAgent.metadata?.name) return false;
  // Renaming alone can leave the serving version unchanged. A different
  // version from local history must go through rollback verification.
  if (serving === expected) {
    if (record.name === cloudAgent.metadata.name) return false;
  } else if (serving === record.platformVersionId || record.versions?.some(item => item.platformVersionId === serving)) return false;
  // An explicit receipt refresh after a Web edit marks the local build as
  // mismatched. This still forbids management through that build.
  const staleBuild = record?.state === 'ACTION_REQUIRED' && record.failure?.code === 'DEPLOYMENT_PROVENANCE_MISMATCH';
  return Boolean((record.state === 'READY' || staleBuild) && !pendingRollout(record)
    && record.deploymentType === 'ManagedRuntime' && record.cloudAgentId === cloudAgent.metadata?.id
    && cloudAgent.managedRuntime && cloudAgent.source === 'agentengine-managed-runtime'
    && record.runtime === cloudAgent.spec?.runtime?.type
    && cloudAgent.metadata.status === 'RUNNING' && cloudAgent.deployment.available === true);
}

export function agentPublicationStatus({ cloudAgent, deployments = [], cloudStatus, publicationFailed }) {
  const active = deployments.filter(isDeploymentTarget);
  const states = [...active.map(record => record.state),
    cloudAgent?.deployment?.state, cloudAgent?.metadata?.status].map(state => String(state || '').toUpperCase());
  if (states.includes('DELETING')) return 'deleting';
  // A definitive publication failure is the most recent outcome, even when an
  // older version still serves. Report it before link uncertainty so the
  // 发布失败 filter, counts and refreshed rows agree (#23851); an uncertain
  // apply (UPDATE_UNKNOWN) stays 状态未知.
  if (publicationFailed || (!active.length && deployments[0]?.state === 'FAILED')
    || states.includes('FAILED') || active.some(record => record.rollout?.status === 'FAILED')) return 'failed';
  const selected = active.length === 1 ? active[0] : null;
  if (cloudStatus !== 'unknown' && (selected?.deploymentType === 'ManagedRuntime' || cloudAgent?.managedRuntime)) {
    const status = String(cloudAgent?.metadata?.status || selected?.cloudStatus || '').toUpperCase();
    if (status === 'RUNNING') return 'published';
    if (status === 'FAILED') return 'failed';
    if (publishing.has(status)) return 'publishing';
    if (status && !ready.has(status)) return 'unknown';
  }
  if (cloudStatus === 'unknown' || states.some(state => uncertain.has(state))) return 'unknown';
  if (states.some(state => publishing.has(state))) return 'publishing';
  if (states.some(state => ready.has(state)) || cloudAgent?.deployment?.observedVersionId) return 'published';
  if (active.length || cloudAgent) return 'unknown';
  return 'unpublished';
}

export function localPublicationStatus(localAgent, deployments = [], cloudStatus, cloudAgent) {
  const revision = localAgent?.metadata?.revision;
  if (!Number.isSafeInteger(revision)) return 'none';
  const active = deployments.filter(isDeploymentTarget);
  // A newer local draft cannot be part of an older frozen publication, even
  // when that publication is still starting or switching versions.
  if (active.some(record => Number.isSafeInteger(record.revision) && revision > record.revision
    && revision > (record.rollout?.revision ?? 0))) return 'changed';
  const original = active.length === 1 && active[0].adopted && ready.has(active[0].state);
  if ((!active.length || original) && localAgent.metadata.restoreSource?.kind === 'cloud-declaration') {
    if (revision > (localAgent.metadata.restoreSource.localRevision ?? 1)) return 'changed';
    if (cloudStatus === 'available' || cloudStatus === 'linked') return 'imported';
  }
  const deployed = active.filter(record => ready.has(record.state) && Number.isSafeInteger(record.revision));
  // A confirmed local READY receipt is enough to report local changes, even
  // when the cloud catalog is temporarily unavailable. Keep cloud status
  // unknown so callers cannot mistake this for a live cloud observation.
  if (cloudStatus === 'unknown') {
    const readyMatch = active.length === 1 && deployed.length === 1 && deployed[0].revision === revision;
    return readyMatch && !servingVersionChanged(deployed[0], cloudAgent) ? 'current' : 'unknown';
  }
  if (active.some(record => (publishing.has(record.state) || record.state === 'UPDATE_UNKNOWN')
    && (record.rollout?.revision ?? record.revision) === revision)) return 'pending';
  if (deployed.some(record => record.revision !== revision)) return 'changed';
  if (active.length !== deployed.length) return 'unknown';
  if (deployed.length === 1 && servingVersionChanged(deployed[0], cloudAgent)) return 'changed';
  if (deployed.length && (deployed.some(receiptPlatformVersionId) && !cloudAgent?.deployment?.observedVersionId
    || agentPublicationStatus({ deployments: deployed, cloudStatus, cloudAgent }) !== 'published')) return 'unknown';
  return deployed.length ? 'current' : 'changed';
}

export function workbenchUpdatedAt(row) {
  return Math.max(0, ...[row.localAgent, row.cloudAgent, row.agent].map(agent =>
    Date.parse(agent?.metadata?.updatedAt || agent?.updatedAt) || 0));
}
