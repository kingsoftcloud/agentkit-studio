const ready = new Set(['READY', 'RUNNING', 'AVAILABLE', 'AVAILABLE_UPDATING']);
const publishing = new Set(['PREPARED', 'CREATING', 'PROVISIONING', 'CONFIGURING', 'TOKEN_PENDING', 'STARTING', 'UPDATING']);
const uncertain = new Set(['CREATE_UNKNOWN', 'UPLOAD_UNKNOWN', 'UPDATE_UNKNOWN', 'DELETE_UNKNOWN', 'ACTION_REQUIRED']);

export function agentPublicationStatus({ cloudAgent, deployments = [], cloudStatus }) {
  const active = deployments.filter(record => record.state !== 'DELETED');
  const states = [...active.map(record => record.state),
    cloudAgent?.deployment?.state, cloudAgent?.metadata?.status].map(state => String(state || '').toUpperCase());
  if (states.includes('DELETING')) return 'deleting';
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
  if (cloudStatus === 'unknown') return 'unknown';
  const active = deployments.filter(record => record.state !== 'DELETED');
  const deployed = active.filter(record => ready.has(record.state) && Number.isSafeInteger(record.revision));
  if (deployed.some(record => record.revision !== revision)) return 'changed';
  if (active.length !== deployed.length) return 'unknown';
  return deployed.length ? 'current' : 'changed';
}

export function workbenchUpdatedAt(row) {
  return Math.max(0, ...[row.localAgent, row.cloudAgent, row.agent].map(agent =>
    Date.parse(agent?.metadata?.updatedAt || agent?.updatedAt) || 0));
}
