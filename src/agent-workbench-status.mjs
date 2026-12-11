const ready = new Set(['READY', 'RUNNING', 'AVAILABLE', 'AVAILABLE_UPDATING']);
const publishing = new Set(['PREPARED', 'UPLOADING', 'UPLOADED', 'CREATING', 'PROVISIONING', 'CONFIGURING', 'TOKEN_PENDING', 'STARTING', 'UPDATING']);
const uncertain = new Set(['CREATE_UNKNOWN', 'UPLOAD_UNKNOWN', 'UPDATE_UNKNOWN', 'DELETE_UNKNOWN', 'ACTION_REQUIRED']);

export function agentPublicationStatus({ cloudAgent, deployments = [], cloudStatus }) {
  const active = deployments.filter(record => record.state !== 'DELETED');
  const states = [...active.map(record => record.state),
    cloudAgent?.deployment?.state, cloudAgent?.metadata?.status].map(state => String(state || '').toUpperCase());
  if (states.includes('DELETING')) return 'deleting';
  const selected = active.length === 1 ? active[0] : null;
  if (cloudStatus !== 'unknown' && (selected?.deploymentType === 'ManagedRuntime' || cloudAgent?.managedRuntime)) {
    const status = String(cloudAgent?.metadata?.status || selected?.cloudStatus || '').toUpperCase();
    if (status === 'RUNNING') return 'published';
    if (status === 'FAILED') return 'failed';
    if (publishing.has(status)) return 'publishing';
  }
  if (cloudStatus === 'unknown' || states.some(state => uncertain.has(state))) return 'unknown';
  if (states.some(state => publishing.has(state))) return 'publishing';
  if (states.some(state => ready.has(state)) || cloudAgent?.deployment?.observedVersionId) return 'published';
  if (states.includes('FAILED')) return 'failed';
  if (active.length || cloudAgent) return 'unknown';
  return 'unpublished';
}

export function localPublicationStatus(localAgent, deployments = [], cloudStatus) {
  const revision = localAgent?.metadata?.revision;
  if (!Number.isSafeInteger(revision)) return 'none';
  const active = deployments.filter(record => record.state !== 'DELETED');
  // A newer local draft cannot be part of an older frozen publication, even
  // when that publication is still starting or switching versions.
  if (active.some(record => Number.isSafeInteger(record.revision) && revision > record.revision
    && revision > (record.rollout?.revision ?? 0))) return 'changed';
  if (!active.length && localAgent.metadata.restoreSource?.kind === 'cloud-declaration') {
    if (revision > (localAgent.metadata.restoreSource.localRevision ?? 1)) return 'changed';
    if (cloudStatus === 'available' || cloudStatus === 'linked') return 'imported';
  }
  if (cloudStatus === 'unknown') return 'unknown';
  if (active.some(record => (publishing.has(record.state) || record.state === 'UPDATE_UNKNOWN')
    && (record.rollout?.revision ?? record.revision) === revision)) return 'pending';
  const deployed = active.filter(record => ready.has(record.state) && Number.isSafeInteger(record.revision));
  if (deployed.some(record => record.revision !== revision)) return 'changed';
  if (active.length !== deployed.length) return 'unknown';
  return deployed.length ? 'current' : 'changed';
}

export function workbenchUpdatedAt(row) {
  return Math.max(0, ...[row.localAgent, row.cloudAgent, row.agent].map(agent =>
    Date.parse(agent?.metadata?.updatedAt || agent?.updatedAt) || 0));
}
