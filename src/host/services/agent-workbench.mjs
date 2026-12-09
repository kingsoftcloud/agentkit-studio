import { isManagedRuntimeType } from '../../runtime-contract.mjs';
import { cloudSummary, listAgentWorkbench, summarizeDeployment } from './agent-workbench-projection.mjs';

const localIdPattern = /^ar-local-[a-f0-9]{16}$/;
const cloudIdPattern = /^ar-(?!local-)[A-Za-z0-9-]+$/;
const deploymentIdPattern = /^dep_[a-f0-9]{32}$/;
const pendingStates = new Set(['CREATE_UNKNOWN', 'UPLOAD_UNKNOWN', 'UPDATE_UNKNOWN', 'DELETE_UNKNOWN', 'DELETING']);
const workbenchError = (code, message) => Object.assign(new Error(message), { code });
const notFound = () => workbenchError('AGENT_WORKBENCH_NOT_FOUND', '当前工作区或云端范围内找不到该 Agent 或部署');
const active = row => row.state !== 'DELETED';

function receiptStatus(rows, unavailable) {
  if (unavailable) return 'unknown';
  const targets = rows.filter(active);
  if (!targets.length) return 'not-linked';
  if (targets.length > 1) return 'selection-required';
  return cloudIdPattern.test(targets[0].cloudAgentId) && !pendingStates.has(targets[0].state) ? 'linked' : 'unknown';
}

export function createAgentWorkbench({ agentStorePromise, agentCatalogPromise, studioBuildPromise, deployments, serverClientPromise }) {
  async function readReceipts(warnings, signal) {
    try {
      return await (await deployments()).workbenchReceipts();
    } catch {
      signal?.throwIfAborted();
      warnings.push({ code: 'DEPLOYMENT_SCOPE_UNAVAILABLE', message: '当前云端范围的部署记录暂不可读取' });
      return null;
    }
  }

  async function list(options = {}, signal) {
    const { page, limit, query, source } = options;
    const catalog = await agentCatalogPromise;
    const warnings = [];
    if (source === 'all') {
      // Scoped receipts establish which drafts have no active cloud association.
      const inventorySource = options.filter === 'local-only' ? 'local' : 'all';
      const [inventory, receipts] = await Promise.all([
        catalog.inventory({ source: inventorySource, includeDeploymentProjections: false, signal }),
        readReceipts(warnings, signal),
      ]);
      signal?.throwIfAborted();
      return listAgentWorkbench({ catalog, inventory, receipts, warnings, options });
    }
    const [result, receipts] = await Promise.all([
      catalog.list({ source: 'local', page, limit, query }),
      readReceipts(warnings, signal),
    ]);
    signal?.throwIfAborted();
    const targets = new Map();
    for (const receipt of receipts || []) {
      const group = targets.get(receipt.agentId);
      if (group) group.push(receipt);
      else targets.set(receipt.agentId, [receipt]);
    }
    const items = result.items.map(localAgent => {
      const deployments = targets.get(localAgent.metadata.id) || [];
      return {
        localAgent,
        deployments: deployments.map(summarizeDeployment),
        cloudStatus: receiptStatus(deployments, receipts === null),
      };
    });
    return { ...result, items, warnings: [...(result.warnings || []), ...warnings] };
  }

  async function get({ agentId, deploymentId } = {}, signal) {
    const isLocal = typeof agentId === 'string' && localIdPattern.test(agentId);
    if (typeof agentId !== 'string' || (!isLocal && !cloudIdPattern.test(agentId))) {
      throw workbenchError('INVALID_AGENT_ID', 'AgentId 无效');
    }
    if (deploymentId !== undefined && (typeof deploymentId !== 'string' || !deploymentIdPattern.test(deploymentId))) {
      throw workbenchError('DEPLOYMENT_ID_INVALID', '部署记录标识无效');
    }
    const warnings = [];
    const receipts = await readReceipts(warnings, signal);
    const matching = (receipts || []).filter(row => (isLocal ? row.agentId : row.cloudAgentId) === agentId);
    const requested = deploymentId ? matching.find(row => row.id === deploymentId) : null;
    if (deploymentId && !requested) {
      if (receipts === null) throw workbenchError(warnings[0].code, warnings[0].message);
      throw notFound();
    }
    const candidates = matching.filter(active);
    const selected = requested || (candidates.length === 1 ? candidates[0] : null);
    const localAgentId = isLocal ? agentId : selected?.agentId;
    const related = localAgentId ? (receipts || []).filter(row => row.agentId === localAgentId) : matching;
    const studio = await studioBuildPromise;
    const saved = localAgentId ? await (await agentStorePromise).get(localAgentId) : null;
    if (isLocal && !saved && !related.length && receipts !== null) throw notFound();
    const localAgent = saved ? { ...saved, builds: await studio.build.list(localAgentId) } : null;
    let frozenAgent = null;
    if (selected?.buildId) {
      try {
        frozenAgent = await studio.build.resolve(selected.agentId, selected.buildId);
      } catch {
        warnings.push({ code: 'FROZEN_BUILD_UNAVAILABLE', message: '所选部署的本地冻结构建暂不可读取' });
      }
    }
    let cloudStatus = receiptStatus(matching, receipts === null);
    let cloudAgent = null;
    const cloudAgentId = isLocal ? selected?.cloudAgentId : agentId;
    const cloudOnly = !isLocal && matching.length === 0;
    if (cloudIdPattern.test(cloudAgentId) && (cloudOnly || (selected && active(selected)))) {
      let observed;
      try {
        observed = await (await serverClientPromise).getAgent(cloudAgentId, { signal });
      } catch {
        signal?.throwIfAborted();
        warnings.push({ code: 'CLOUD_AGENT_UNAVAILABLE', message: '云端 Agent 状态暂不可读取' });
      }
      if (observed && observed.metadata?.id !== cloudAgentId) {
        warnings.push({ code: 'CLOUD_AGENT_ID_MISMATCH', message: '云端返回的 Agent 身份与所选对象不一致' });
      } else if (observed) {
        if (cloudOnly && (observed.source !== 'agentengine-managed-runtime' || observed.managedRuntime !== true || !isManagedRuntimeType(observed.spec?.runtime?.type))) throw notFound();
        cloudAgent = cloudSummary(observed);
      }
      cloudStatus = cloudAgent ? 'available' : 'unknown';
    } else if (selected && active(selected)) {
      cloudStatus = 'unknown';
    } else if (selected) {
      cloudStatus = 'not-linked';
    }
    signal?.throwIfAborted();
    return { localAgent, deployments: related, selectedDeploymentId: selected?.id || null, frozenAgent, cloudAgent, cloudStatus, warnings };
  }

  return { list, get };
}
