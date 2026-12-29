import { importedCloudAgentId } from '../../agent-draft-recovery.mjs';
import { catalogAgentId, catalogAgentMatches, catalogPagination, compareCatalogAgents } from '../../agent-catalog.mjs';
import { agentPublicationStatus, isDeploymentTarget, receiptPlatformVersionId, workbenchUpdatedAt } from '../../agent-workbench-status.mjs';
import { isStudioRuntimeType } from '../../runtime-contract.mjs';

const liveReceiptStates = new Set(['PROVISIONING', 'CONFIGURING', 'TOKEN_PENDING', 'STARTING', 'READY', 'AVAILABLE_UPDATING', 'UPDATING']);

export function summarizeDeployment(receipt) {
  const { id, state, cloudAgentId, region, environment, revision, deploymentType, cloudStatus, rollout } = receipt;
  const platformVersionId = receiptPlatformVersionId(receipt);
  return {
    id, state, cloudAgentId, region, environment, revision, ...(deploymentType ? { deploymentType } : {}), ...(cloudStatus ? { cloudStatus } : {}),
    ...(platformVersionId ? { platformVersionId } : {}), ...(receipt.adopted ? { adopted: true } : {}),
    ...(rollout ? { rollout: { revision: rollout.revision, status: rollout.status } } : {}),
  };
}

export function cloudSummary(agent) {
  const { id, name, revision, status, phase, createdAt, updatedAt, owner, ownerName } = agent.metadata;
  const { region, managedRuntime, source } = agent;
  const spec = agent.spec || {};
  // Only display identifiers. Never expose the platform's raw ModelConfig or memory credentials.
  const model = agent.deployment?.ModelConfig?.Model ?? spec.model;
  const profile = spec.bindings?.modelProfileId || spec.bindings?.modelProfileIds?.[0];
  const displayId = value => typeof value === 'string' && value.trim() && value.length <= 256;
  const plugins = (spec.bindings?.plugins || []).flatMap(plugin => {
    const resource = plugin.config?.binding?.resource;
    if (!resource?.id) return [];
    const { kind, id, name, region } = resource;
    return [{ config: { binding: { resource: { kind, id, name, region } } } }];
  });
  return {
    id, name, metadata: { id, name, revision, status, phase, createdAt, updatedAt, local: false,
      ...(agent.metadata.creationSource ? { creationSource: agent.metadata.creationSource } : {}),
      ...(typeof owner === 'string' ? { owner } : {}), ...(typeof ownerName === 'string' ? { ownerName } : {}) },
    spec: {
      runtime: { type: spec.runtime?.type },
      description: spec.description,
      ...(typeof spec.instructions?.system === 'string' ? { instructions: { system: spec.instructions.system } } : {}),
      ...(displayId(model) ? { model: model.trim() } : {}),
      ...(typeof spec.memory?.enabled === 'boolean' ? { memory: { enabled: spec.memory.enabled } } : {}),
      bindings: { plugins, ...(displayId(profile) ? { modelProfileId: profile.trim() } : {}) },
    },
    deployment: { state: agent.deployment?.state || status, available: agent.deployment?.available,
      observedVersionId: agent.deployment?.observedVersionId,
      ...(displayId(agent.deployment?.failedVersionId) ? { failedVersionId: agent.deployment.failedVersionId } : {}) },
    ...(agent.deployment?.Storage ? { storage: { sizeGiB: agent.deployment.Storage.SizeGi, mountPath: agent.deployment.Storage.MountPath } } : {}),
    ...(agent.network ? { network: agent.network } : {}),
    region: region || agent.deployment?.Region, managedRuntime, source,
  };
}

function receiptAgent(receipt, observed) {
  const { cloudAgentId: id, agentName, runtime, createdAt, revision, environment, region, state, buildId, versionId } = receipt;
  return {
    ...observed,
    source: 'studio-deployment',
    metadata: { id, name: agentName || id, createdAt, revision, ...observed?.metadata, local: false },
    spec: observed?.spec || { runtime: { type: runtime } },
    deployment: {
      id: receipt.id, agentId: receipt.agentId, buildId, versionId, environment, region, state,
      available: observed?.deployment?.available ?? (state === 'READY' || state === 'AVAILABLE_UPDATING'),
      observedVersionId: observed?.deployment?.observedVersionId,
    },
  };
}

export async function listAgentWorkbench({ catalog, inventory, receipts, scope, unlinkedDrafts, warnings, options, failures, observeHarness }) {
  const filter = options.filter || 'all';
  const publication = options.publication || 'all';
  const sort = options.sort;
  if (!['all', 'linked', 'local-only'].includes(filter)
    || !['all', 'published', 'unpublished', 'publishing', 'deleting', 'failed', 'unknown'].includes(publication)
    || (sort !== undefined && !['updated-asc', 'updated-desc'].includes(sort))) {
    throw Object.assign(new Error('Agent 协同筛选无效'), { code: 'INVALID_QUERY' });
  }
  const { page, pageSize } = catalogPagination(options);
  const needle = String(options.query || '').trim().toLowerCase();
  const cloud = new Map(inventory.cloud.map(agent => [catalogAgentId(agent), cloudSummary(agent)]));
  const receiptsByLocal = new Map(), activeReceiptsByCloud = new Map();
  const unconfirmed = new Set();
  for (const receipt of receipts || []) {
    if (!receiptsByLocal.has(receipt.agentId)) receiptsByLocal.set(receipt.agentId, []);
    receiptsByLocal.get(receipt.agentId).push(receipt);
    if (receipt.state === 'DELETED' || !/^ar-(?!local-)[A-Za-z0-9-]+$/.test(receipt.cloudAgentId)) continue;
    const group = activeReceiptsByCloud.get(receipt.cloudAgentId) || [];
    group.push(receipt);
    activeReceiptsByCloud.set(receipt.cloudAgentId, group);
  }
  // The managed catalog intentionally excludes cloud-only Harness entries.
  // An account-scoped Studio receipt can still point to a deployed Harness.
  // Resolve those exact IDs before applying publication filters and counts.
  if (filter !== 'local-only' && observeHarness) {
    const targets = [];
    for (const [id, group] of activeReceiptsByCloud) {
      const [receipt] = group;
      if (group.length !== 1 || receipt.runtime !== 'harness' || receipt.deploymentType !== 'ManagedRuntime') continue;
      cloud.delete(id);
      if (receipt.state === 'READY') targets.push(receipt);
    }
    await observeHarness(targets, cloud);
  }
  let conflictingReceipt = false;
  for (const [cloudId, group] of activeReceiptsByCloud) {
    if (group.length > 1) { conflictingReceipt = true; continue; }
    const [receipt] = group;
    const observed = cloud.get(cloudId);
    if (observed || (isStudioRuntimeType(receipt.runtime) && liveReceiptStates.has(receipt.state))) {
      // Keep the association for recovery, but an old READY receipt cannot establish live availability.
      if (!observed && receipt.deploymentType === 'ManagedRuntime' && receipt.state === 'READY') unconfirmed.add(cloudId);
      cloud.set(cloudId, receiptAgent(receipt, observed));
    }
  }
  if (conflictingReceipt) warnings.push({ code: 'DEPLOYMENT_LINK_AMBIGUOUS', message: '部分云端 Agent 有多条活动部署回执，关联未确认' });

  const rows = [];
  for (const localAgent of inventory.local) {
    const localId = catalogAgentId(localAgent);
    const related = receiptsByLocal.get(localId) || [];
    const active = related.filter(isDeploymentTarget);
    const confirmed = active.flatMap(receipt => {
      const agent = cloud.get(receipt.cloudAgentId);
      return agent?.source === 'studio-deployment' && agent.deployment.agentId === localId ? [agent] : [];
    });
    const origin = importedCloudAgentId(localAgent.metadata, scope);
    const imported = cloud.get(origin);
    if (!active.length && imported?.managedRuntime && !activeReceiptsByCloud.has(origin)) confirmed.push(imported);
    for (const agent of confirmed) cloud.delete(catalogAgentId(agent));
    const cloudAgent = confirmed.length === 1 ? confirmed[0] : null;
    const unknownLink = active.length > 0 || localAgent.metadata.restoreSource?.kind === 'cloud-declaration' || (receipts === null && !unlinkedDrafts.has(localId));
    const presence = confirmed.length ? 'linked' : unknownLink ? 'unknown' : 'local-only';
    const cloudStatus = active.length > 1 ? 'selection-required' : unconfirmed.has(active[0]?.cloudAgentId) ? 'unknown'
      : confirmed.length ? 'linked' : presence === 'unknown' ? 'unknown' : 'not-linked';
    if ([localAgent, ...confirmed].some(agent => catalogAgentMatches(agent, needle)) ||
      active.some(receipt => catalogAgentMatches({ id: receipt.cloudAgentId, metadata: { name: receipt.agentName } }, needle))) {
      rows.push({ agent: localAgent, localAgent, cloudAgent, deployments: related.map(summarizeDeployment), cloudStatus, presence,
        ...(failures?.has(localId) && { publicationFailed: true }) });
    }
  }
  for (const cloudAgent of cloud.values()) {
    if (!catalogAgentMatches(cloudAgent, needle)) continue;
    const group = activeReceiptsByCloud.get(catalogAgentId(cloudAgent)) || [];
    const presence = receipts === null || group.length > 1 ? 'unknown' : 'cloud-only';
    rows.push({ agent: cloudAgent, localAgent: null, cloudAgent, deployments: group.length === 1 ? group.map(summarizeDeployment) : [],
      cloudStatus: presence === 'unknown' || unconfirmed.has(catalogAgentId(cloudAgent)) ? 'unknown' : cloudAgent.source === 'studio-deployment' ? 'linked' : 'available', presence });
  }
  const statusCounts = {};
  const filtered = rows.filter(row => filter === 'all' || row.presence === filter).filter(row => {
    const state = agentPublicationStatus(row);
    statusCounts[state] = (statusCounts[state] || 0) + 1;
    return publication === 'all' || state === publication;
  }).sort((a, b) => {
    const byDate = sort ? (workbenchUpdatedAt(b) - workbenchUpdatedAt(a)) * (sort === 'updated-asc' ? -1 : 1) : 0;
    return byDate || compareCatalogAgents(a.agent, b.agent);
  });
  const items = await Promise.all(filtered.slice((page - 1) * pageSize, page * pageSize).map(async row => {
    if (!row.localAgent) return row;
    const localAgent = await catalog.withBuilds(row.localAgent);
    return { ...row, localAgent, agent: localAgent };
  }));
  return { items, total: filtered.length, page, pageSize, statusCounts, warnings: [...inventory.warnings, ...warnings], source: 'studio-catalog', collection: 'all' };
}
