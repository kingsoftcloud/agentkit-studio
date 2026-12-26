const ready = new Set(['READY', 'RUNNING', 'AVAILABLE', 'AVAILABLE_UPDATING']);
const publishing = new Set(['PREPARED', 'UPLOADING', 'UPLOADED', 'CREATING', 'PROVISIONING', 'CONFIGURING', 'TOKEN_PENDING', 'STARTING', 'UPDATING']);
const uncertain = new Set(['CREATE_UNKNOWN', 'UPLOAD_UNKNOWN', 'UPDATE_UNKNOWN', 'DELETE_UNKNOWN', 'ACTION_REQUIRED']);

// A definite create failure with no remote instance is history, not a target.
// Uncertain creates and failures with a remote ID must still block a new create.
export function isDeploymentTarget(record) {
  return record.state !== 'DELETED' && (record.state !== 'FAILED' || Boolean(record.cloudAgentId));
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
