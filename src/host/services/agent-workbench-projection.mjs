import { catalogAgentId, catalogAgentMatches, catalogPagination, compareCatalogAgents } from '../../agent-catalog.mjs';
import { restoredRelease } from '../../agent-draft-recovery.mjs';
import { isStudioRuntimeType } from '../../runtime-contract.mjs';

const liveReceiptStates = new Set(['PROVISIONING', 'CONFIGURING', 'TOKEN_PENDING', 'STARTING', 'READY', 'AVAILABLE_UPDATING', 'UPDATING']);

export const isReleaseCloudAgent = agent => agent?.managedRuntime === true && agent.source === 'agentengine-managed-runtime'
  && agent.spec?.runtime?.type === 'dsh-native';

export function scopedRestoredReleases(localAgents, receipts, scope) {
  const active = receipts.filter(row => row.state !== 'DELETED');
  const deployedLocal = new Map();
  for (const row of active) {
    const linked = deployedLocal.get(row.agentId) || [];
    linked.push(row);
    deployedLocal.set(row.agentId, linked);
  }
  const deployedCloud = new Set(active.map(row => row.cloudAgentId));
  const links = new Map();
  for (const agent of localAgents) {
    const source = restoredRelease(agent);
    if (!source || source.authorityScope !== scope?.authorityScope || source.environment !== scope.environment
      || deployedLocal.get(agent.metadata.id)?.some(row => row.formalReleaseLogicalAgentId !== source.cloudAgentId)
      || deployedCloud.has(source.cloudAgentId)) continue;
    // Multiple independent drafts must not claim the same published Agent.
    links.set(source.cloudAgentId, links.has(source.cloudAgentId) ? null : agent);
  }
  return links;
}

export const summarizeDeployment = ({ id, state, cloudAgentId, region, environment, formalReleaseLogicalAgentId }) => ({
  id, state, cloudAgentId, region, environment,
  ...(formalReleaseLogicalAgentId ? { formalReleaseLogicalAgentId } : {}),
});

export function cloudSummary(agent) {
  const { id, name, revision, status, phase, createdAt, updatedAt } = agent.metadata;
  const { region, managedRuntime, source } = agent;
  const spec = agent.spec || {};
  const plugins = (spec.bindings?.plugins || []).flatMap(plugin => {
    const resource = plugin.config?.binding?.resource;
    if (!resource?.id) return [];
    const { kind, id, name, region } = resource;
    return [{ config: { binding: { resource: { kind, id, name, region } } } }];
  });
  return {
    id, name, metadata: { id, name, revision, status, phase, createdAt, updatedAt, local: false },
    spec: {
      runtime: { type: spec.runtime?.type },
      description: spec.description,
      ...(typeof spec.instructions?.system === 'string' ? { instructions: { system: spec.instructions.system } } : {}),
      bindings: { plugins },
    },
    deployment: { state: agent.deployment?.state || status, available: agent.deployment?.available },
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
      available: state === 'READY' || state === 'AVAILABLE_UPDATING',
    },
  };
}

export async function listAgentWorkbench({ catalog, inventory, receipts, releaseLinks, warnings, options }) {
  const filter = options.filter || 'all';
  if (!['all', 'linked', 'local-only'].includes(filter)) {
    throw Object.assign(new Error('Agent 协同筛选无效'), { code: 'INVALID_QUERY' });
  }
  const { page, pageSize } = catalogPagination(options);
  const needle = String(options.query || '').trim().toLowerCase();
  const cloud = new Map(inventory.cloud.map(agent => [catalogAgentId(agent), cloudSummary(agent)]));
  const receiptsByLocal = new Map(), activeReceiptsByCloud = new Map();
  for (const receipt of receipts || []) {
    if (!receiptsByLocal.has(receipt.agentId)) receiptsByLocal.set(receipt.agentId, []);
    receiptsByLocal.get(receipt.agentId).push(receipt);
    if (receipt.state === 'DELETED' || !/^ar-(?!local-)[A-Za-z0-9-]+$/.test(receipt.cloudAgentId)) continue;
    const group = activeReceiptsByCloud.get(receipt.cloudAgentId) || [];
    group.push(receipt);
    activeReceiptsByCloud.set(receipt.cloudAgentId, group);
  }
  let conflictingReceipt = false;
  for (const [cloudId, group] of activeReceiptsByCloud) {
    if (group.length > 1) { conflictingReceipt = true; continue; }
    const [receipt] = group;
    const observed = cloud.get(cloudId);
    if (observed || (isStudioRuntimeType(receipt.runtime) && liveReceiptStates.has(receipt.state))) {
      cloud.set(cloudId, receiptAgent(receipt, observed));
    }
  }
  if (conflictingReceipt) warnings.push({ code: 'DEPLOYMENT_LINK_AMBIGUOUS', message: '部分云端 Agent 有多条活动部署回执，关联未确认' });

  const rows = [];
  for (const localAgent of inventory.local) {
    const localId = catalogAgentId(localAgent);
    const related = receiptsByLocal.get(localId) || [];
    const active = related.filter(receipt => receipt.state !== 'DELETED');
    const stable = active.filter(receipt => !receipt.formalReleaseLogicalAgentId);
    const confirmed = stable.flatMap(receipt => {
      const agent = cloud.get(receipt.cloudAgentId);
      return agent?.source === 'studio-deployment' && agent.deployment.agentId === localId ? [agent] : [];
    });
    const restoredCloudId = restoredRelease(localAgent)?.cloudAgentId;
    if (releaseLinks.get(restoredCloudId) === localAgent && isReleaseCloudAgent(cloud.get(restoredCloudId))) {
      confirmed.push(cloud.get(restoredCloudId));
    }
    const confirmedIds = new Set(confirmed.map(catalogAgentId));
    for (const id of confirmedIds) cloud.delete(id);
    for (const candidate of active) {
      if (confirmedIds.has(candidate.formalReleaseLogicalAgentId) && activeReceiptsByCloud.get(candidate.cloudAgentId)?.length === 1) {
        cloud.delete(candidate.cloudAgentId);
      }
    }
    const cloudAgent = confirmed.length === 1 ? confirmed[0] : null;
    const presence = confirmed.length ? 'linked' : receipts === null || active.length ? 'unknown' : 'local-only';
    const cloudStatus = stable.length > 1 ? 'selection-required' : confirmed.length ? 'linked' : presence === 'unknown' ? 'unknown' : 'not-linked';
    if ([localAgent, ...confirmed].some(agent => catalogAgentMatches(agent, needle)) ||
      active.some(receipt => catalogAgentMatches({ id: receipt.cloudAgentId, metadata: { name: receipt.agentName } }, needle))) {
      rows.push({ agent: localAgent, localAgent, cloudAgent, deployments: related.map(summarizeDeployment), cloudStatus, presence });
    }
  }
  for (const cloudAgent of cloud.values()) {
    if (!catalogAgentMatches(cloudAgent, needle)) continue;
    const group = activeReceiptsByCloud.get(catalogAgentId(cloudAgent)) || [];
    const presence = receipts === null || group.length > 1 ? 'unknown' : 'cloud-only';
    rows.push({ agent: cloudAgent, localAgent: null, cloudAgent, deployments: group.length === 1 ? group.map(summarizeDeployment) : [],
      cloudStatus: presence === 'unknown' ? 'unknown' : cloudAgent.source === 'studio-deployment' ? 'linked' : 'available', presence });
  }
  const filtered = rows.filter(row => filter === 'all' || row.presence === filter)
    .sort((a, b) => compareCatalogAgents(a.agent, b.agent));
  const items = await Promise.all(filtered.slice((page - 1) * pageSize, page * pageSize).map(async row => {
    if (!row.localAgent) return row;
    const localAgent = await catalog.withBuilds(row.localAgent);
    return { ...row, localAgent, agent: localAgent };
  }));
  return { items, total: filtered.length, page, pageSize, warnings: [...inventory.warnings, ...warnings], source: 'studio-catalog', collection: 'all' };
}
