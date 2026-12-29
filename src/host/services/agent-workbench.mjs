import { createHash } from 'node:crypto';
import { cloudDeclarationDraftId, importedCloudAgentId } from '../../agent-draft-recovery.mjs';
import { agentPublicationStatus, canChatWithExternalVersion, isDeploymentTarget as active, localPublicationStatus, receiptPlatformVersionId, servingVersionChanged } from '../../agent-workbench-status.mjs';
import { credentialScopes } from '../../deployment-store.mjs';
import { cloudAgentGone } from '../../deployment-versions.mjs';
import { isManagedRuntimeType } from '../../runtime-contract.mjs';
import { cloudSummary, listAgentWorkbench, summarizeDeployment } from './agent-workbench-projection.mjs';

const localIdPattern = /^ar-local-[a-f0-9]{16}$/;
const cloudIdPattern = /^ar-(?!local-)[A-Za-z0-9-]+$/;
const deploymentIdPattern = /^dep_[a-f0-9]{32}$/;
const WORKBENCH_CACHE_TTL_MS = 10_000;
const DETAIL_CACHE_LIMIT = 24;
const pendingStates = new Set(['CREATE_UNKNOWN', 'UPLOAD_UNKNOWN', 'UPDATE_UNKNOWN', 'DELETE_UNKNOWN', 'DELETING']);
const workbenchError = (code, message) => Object.assign(new Error(message), { code });
const notFound = () => workbenchError('AGENT_WORKBENCH_NOT_FOUND', '当前工作区或云端范围内找不到该 Agent 或部署');

function matchesHarnessTarget(receipt, observed) {
  return observed?.metadata?.id === receipt.cloudAgentId && observed.managedRuntime === true
    && observed.source === 'agentengine-managed-runtime' && observed.spec?.runtime?.type === 'harness';
}

// An old local receipt is evidence of what was sent, not of current availability.
function hasHarnessObservation(agent) {
  return [agent.metadata.status, agent.deployment?.state, agent.deployment?.observedVersionId]
    .some(value => typeof value === 'string' && value.trim());
}

function declarationScope(configuration) {
  const values = configuration?.values;
  return values?.cloudAccessKey && values.cloudSecretKey ? credentialScopes(values) : null;
}

function receiptStatus(rows, unavailable) {
  if (unavailable) return 'unknown';
  const targets = rows.filter(active);
  if (!targets.length) return 'not-linked';
  if (targets.length > 1) return 'selection-required';
  return cloudIdPattern.test(targets[0].cloudAgentId) && !pendingStates.has(targets[0].state) ? 'linked' : 'unknown';
}

function scopedKey(values, selection) {
  return createHash('sha256').update(JSON.stringify([selection, values.cloudServerUrl, values.cloudRegion, values.cloudCustomSource,
    values.cloudAccountId, values.cloudAccessKey, values.cloudSecretKey, values.cloudSessionToken, values.cloudServiceToken])).digest('hex');
}

export function createAgentWorkbench({ agentStorePromise, agentCatalogPromise, studioBuildPromise, configurationPromise, deployments, serverClientPromise }) {
  const detailCache = new Map();
  let recentList;

  async function readReceipts(warnings, signal, configuration, failures) {
    try {
      const service = await deployments();
      const receipts = await service.workbenchReceipts(configuration);
      if (failures && service.workbenchPublicationFailures) {
        const failed = await service.workbenchPublicationFailures(configuration, receipts).catch(() => {
          warnings.push({ code: 'PUBLICATION_HISTORY_UNAVAILABLE', message: '暂时无法核对最近的发布记录' });
          return [];
        });
        for (const id of failed) failures.add(id);
      }
      return receipts;
    } catch {
      signal?.throwIfAborted();
      warnings.push({ code: 'DEPLOYMENT_SCOPE_UNAVAILABLE', message: '当前云端范围的部署记录暂不可读取' });
      return null;
    }
  }

  async function unlinkedDraftsWhenUnscoped(receipts, localAgents, signal) {
    if (receipts !== null || !localAgents.length) return new Set();
    try {
      // Only report absence proved by the local ledger. Never return another account's receipts.
      return await (await deployments()).draftsWithoutActiveReceipts(localAgents.map(agent => agent.metadata.id));
    } catch {
      signal?.throwIfAborted();
      return new Set();
    }
  }

  async function list(options = {}, signal) {
    if (options.source !== 'all' || typeof options.preferCached !== 'boolean') return readList(options, signal);
    const configuration = await configurationPromise?.then(config => config.resolve()).catch(() => null);
    signal?.throwIfAborted();
    if (!configuration?.values) return readList(options, signal);
    const { page, limit, query, source, filter, publication, sort } = options;
    const key = scopedKey(configuration.values, [page, limit, query, source, filter, publication, sort]);
    if (options.preferCached && recentList?.key === key && recentList.expiresAt > Date.now()) {
      return { ...recentList.value, cached: true };
    }
    // Keep a single short-lived page per Host. Older reads cannot replace a newer scope or refresh.
    const entry = recentList?.key === key ? { ...recentList } : { key };
    recentList = entry;
    try {
      const result = await readList(options, signal, configuration);
      signal?.throwIfAborted();
      if (entry === recentList) {
        if (result.warnings.length) recentList = undefined;
        else {
          entry.value = result;
          entry.expiresAt = Date.now() + WORKBENCH_CACHE_TTL_MS;
        }
      }
      return result;
    } catch (error) {
      if (entry === recentList && !signal?.aborted) recentList = undefined;
      throw error;
    }
  }

  // Both list enrichments use the same account snapshot and time budget.
  // A partial or timed-out lookup must never prove that an Agent is running.
  async function observeTargets(targets, lookupSignal, configuration, apply) {
    if (!targets.length || !serverClientPromise) return;
    const server = await serverClientPromise;
    for (let start = 0; start < targets.length && !lookupSignal.aborted; start += 4) {
      await Promise.all(targets.slice(start, start + 4).map(async target => {
        const id = target.cloudAgentId;
        const observed = await server.getAgent(id, { signal: lookupSignal, workbenchDetail: true }, configuration).catch(() => null);
        if (!lookupSignal.aborted && observed?.metadata?.id === id && observed.managedRuntime) apply(target, observed);
      }));
    }
  }

  async function confirmListedVersions(rows, signal, configuration) {
    const pending = rows.filter(row => {
      const target = row.deployments.find(active);
      return row.cloudStatus === 'linked' && row.cloudAgent?.managedRuntime && row.cloudAgent.spec?.runtime?.type !== 'harness'
        && cloudIdPattern.test(target?.cloudAgentId) && target.state === 'READY'
        && target.platformVersionId && !row.cloudAgent.deployment?.observedVersionId
        && agentPublicationStatus({ cloudAgent: row.cloudAgent }) === 'published'
        && localPublicationStatus(row.localAgent, row.deployments, row.cloudStatus, row.cloudAgent) === 'unknown';
    });
    await observeTargets(pending.map(row => ({ row, cloudAgentId: row.cloudAgent.metadata.id })), signal, configuration,
      ({ row }, observed) => {
        const version = observed.deployment?.observedVersionId;
        if (typeof version === 'string' && version.trim() && agentPublicationStatus({ cloudAgent: observed }) === 'published') {
          row.cloudAgent.deployment.observedVersionId = version;
        }
      });
  }

  async function readList(options, signal, configuration) {
    const { page, limit, query, source } = options;
    const catalog = await agentCatalogPromise;
    const warnings = [];
    configuration ??= await configurationPromise?.then(config => config.resolve()).catch(() => null);
    const scope = declarationScope(configuration);
    if (source === 'all') {
      const inventorySource = options.filter === 'local-only' ? 'local' : 'all';
      const failures = new Set();
      const [inventory, receipts] = await Promise.all([
        catalog.inventory({ source: inventorySource, includeDeploymentProjections: false, signal, configuration }),
        readReceipts(warnings, signal, configuration, failures),
      ]);
      const unlinkedDrafts = await unlinkedDraftsWhenUnscoped(receipts, inventory.local, signal);
      signal?.throwIfAborted();
      const deadline = AbortSignal.timeout(3000);
      const lookupSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
      const observeHarness = async (targets, cloud) => {
        if (!configuration) return;
        await observeTargets(targets, lookupSignal, configuration, (target, observed) => {
          if (matchesHarnessTarget(target, observed) && hasHarnessObservation(observed)) cloud.set(target.cloudAgentId, cloudSummary(observed));
        });
      };
      const result = await listAgentWorkbench({ catalog, inventory, receipts, scope, unlinkedDrafts, warnings, options, failures, observeHarness });
      await confirmListedVersions(result.items, lookupSignal, configuration);
      signal?.throwIfAborted();
      return result;
    }
    const [result, receipts] = await Promise.all([
      catalog.list({ source: 'local', page, limit, query }),
      readReceipts(warnings, signal, configuration),
    ]);
    const unlinkedDrafts = await unlinkedDraftsWhenUnscoped(receipts, result.items, signal);
    signal?.throwIfAborted();
    const targets = new Map();
    for (const receipt of receipts || []) {
      const group = targets.get(receipt.agentId);
      if (group) group.push(receipt);
      else targets.set(receipt.agentId, [receipt]);
    }
    const items = result.items.map(localAgent => {
      const deployments = targets.get(localAgent.metadata.id) || [];
      const origin = importedCloudAgentId(localAgent.metadata, scope);
      const receiptState = receiptStatus(deployments, receipts === null && !unlinkedDrafts.has(localAgent.metadata.id));
      const hasOrigin = localAgent.metadata.restoreSource?.kind === 'cloud-declaration';
      return {
        localAgent,
        deployments: deployments.map(summarizeDeployment),
        cloudStatus: hasOrigin && receiptState === 'not-linked' ? (origin ? 'linked' : 'unknown') : receiptState,
      };
    });
    return { ...result, items, warnings: [...(result.warnings || []), ...warnings] };
  }

  async function get({ agentId, deploymentId, preferCached, recoverSnapshot } = {}, signal, { cache = false } = {}) {
    const isLocal = typeof agentId === 'string' && localIdPattern.test(agentId);
    if (typeof agentId !== 'string' || (!isLocal && !cloudIdPattern.test(agentId))) {
      throw workbenchError('INVALID_AGENT_ID', 'AgentId 无效');
    }
    if (deploymentId !== undefined && (typeof deploymentId !== 'string' || !deploymentIdPattern.test(deploymentId))) {
      throw workbenchError('DEPLOYMENT_ID_INVALID', '部署记录标识无效');
    }
    const configuration = await configurationPromise?.then(config => config.resolve()).catch(() => null);
    signal?.throwIfAborted();
    if (!cache || !configuration?.values) return readDetail(agentId, deploymentId, isLocal, signal, configuration);

    // Pin the receipt scope and signed cloud request to the same credentials as the snapshot.
    const values = configuration.values;
    const key = scopedKey(values, [agentId, deploymentId]);
    const previous = detailCache.get(key);
    const valid = previous?.expiresAt > Date.now();
    if (preferCached === true && valid) return { ...previous.value, cached: true };

    // An older response must not replace a newer read of the same target.
    const entry = valid ? { ...previous } : {};
    detailCache.delete(key);
    detailCache.set(key, entry);
    if (detailCache.size > DETAIL_CACHE_LIMIT) detailCache.delete(detailCache.keys().next().value);
    try {
      const value = await readDetail(agentId, deploymentId, isLocal, signal, configuration);
      if (recoverSnapshot === true && detailCache.get(key) === entry && previous?.expiresAt > Date.now()
        && previous.value.cloudAgent && previous.value.selectedDeploymentId === value.selectedDeploymentId
        && value.warnings.length === 1 && value.warnings[0].code === 'CLOUD_AGENT_TEMPORARILY_UNAVAILABLE') {
        return { ...value, cloudAgent: previous.value.cloudAgent, stale: true };
      }
      if (detailCache.get(key) === entry) {
        if (value.warnings.length || value.cloudStatus === 'unknown') detailCache.delete(key);
        else {
          entry.value = value;
          entry.expiresAt = Date.now() + WORKBENCH_CACHE_TTL_MS;
        }
      }
      return value;
    } catch (error) {
      if ((!valid || !signal?.aborted) && detailCache.get(key) === entry) detailCache.delete(key);
      throw error;
    }
  }

  async function readDetail(agentId, deploymentId, isLocal, signal, configuration, rechecked = false) {
    const warnings = [];
    const failures = new Set();
    const receipts = await readReceipts(warnings, signal, configuration, failures);
    const matching = (receipts || []).filter(row => (isLocal ? row.agentId : row.cloudAgentId) === agentId);
    const requested = deploymentId ? matching.find(row => row.id === deploymentId) : null;
    if (deploymentId && !requested) {
      if (receipts === null) throw workbenchError(warnings[0].code, warnings[0].message);
      throw notFound();
    }
    const candidates = matching.filter(active);
    const selected = requested || (candidates.length === 1 ? candidates[0] : null);
    const scope = declarationScope(configuration);
    const store = await agentStorePromise;
    const candidatesByScope = isLocal ? [agentId] : selected ? [selected.agentId]
      : scope && !matching.length ? scope.map(key => cloudDeclarationDraftId(key, agentId)) : [];
    let saved = null;
    for (const id of candidatesByScope) {
      saved = await store.get(id);
      if (saved) break;
    }
    const candidateId = saved?.metadata.id;
    const origin = importedCloudAgentId(saved?.metadata, scope);
    const fromDeclaration = origin && !selected && !deploymentId
      && (isLocal || origin === agentId)
      && !(receipts || []).some(row => active(row) && (row.agentId === candidateId || row.cloudAgentId === origin));
    if (!isLocal && !selected && !fromDeclaration) saved = null;
    const localAgentId = isLocal ? agentId : selected?.agentId || saved?.metadata.id;
    const related = localAgentId ? (receipts || []).filter(row => row.agentId === localAgentId) : matching;
    const studio = await studioBuildPromise;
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
    const unlinkedDrafts = await unlinkedDraftsWhenUnscoped(receipts, isLocal && saved ? [saved] : [], signal);
    let cloudStatus = receiptStatus(matching, (receipts === null && !unlinkedDrafts.has(agentId))
      || (!selected && isLocal && saved?.metadata.restoreSource?.kind === 'cloud-declaration'));
    let cloudAgent = null;
    const cloudAgentId = isLocal ? selected?.cloudAgentId || (fromDeclaration ? origin : null) : agentId;
    const cloudOnly = fromDeclaration || (!isLocal && matching.length === 0);
    if (cloudIdPattern.test(cloudAgentId) && (cloudOnly || (selected && active(selected)))) {
      let observed;
      try {
        observed = await (await serverClientPromise).getAgent(cloudAgentId, { signal, workbenchDetail: true }, configuration);
      } catch (error) {
        signal?.throwIfAborted();
        const status = error?.status || error?.details?.status;
        const transient = status ? [408, 429, 502, 503, 504].includes(status) : error?.code === 'SERVER_UNAVAILABLE';
        // A definitive 404 proves the cloud Agent was deleted elsewhere (e.g. the
        // Web console). Retire the stale receipt through the deployment ledger and
        // re-read, so the workbench offers a fresh publication instead of keeping
        // 「发布至云端」 disabled forever. Uncertain failures leave the receipt alone.
        if (cloudAgentGone(error) && selected && active(selected) && !rechecked) {
          const refreshed = await deployments().then(service => service.refresh(selected.id)).catch(() => null);
          if (refreshed?.state === 'DELETED') return readDetail(agentId, deploymentId, isLocal, signal, configuration, true);
        }
        warnings.push({ code: transient ? 'CLOUD_AGENT_TEMPORARILY_UNAVAILABLE' : 'CLOUD_AGENT_UNAVAILABLE', message: '云端 Agent 状态暂不可读取' });
      }
      const linkedHarness = selected?.runtime === 'harness' && selected.deploymentType === 'ManagedRuntime';
      if (observed && (observed.metadata?.id !== cloudAgentId || (linkedHarness && !matchesHarnessTarget(selected, observed)))) {
        warnings.push({ code: 'CLOUD_AGENT_ID_MISMATCH', message: '云端返回的 Agent 身份与所选对象不一致' });
      } else if (observed && linkedHarness && !hasHarnessObservation(observed)) {
        warnings.push({ code: 'CLOUD_AGENT_UNAVAILABLE', message: '云端未返回运行状态或已生效版本' });
      } else if (observed) {
        if (cloudOnly && (observed.source !== 'agentengine-managed-runtime' || observed.managedRuntime !== true || !isManagedRuntimeType(observed.spec?.runtime?.type))) throw notFound();
        cloudAgent = cloudSummary(observed);
        if (servingVersionChanged(selected, cloudAgent)) {
          // The summary alone cannot prove which local build the platform restored.
          // Refresh against the full declaration and archive before showing a frozen build.
          const serving = cloudAgent.deployment.observedVersionId;
          if (!rechecked && selected.deploymentType === 'ManagedRuntime' && selected.versions?.some(item => item.platformVersionId === serving)) {
            const refreshed = await deployments().then(service => service.refresh(selected.id)).catch(() => null);
            if (refreshed?.state === 'READY' && receiptPlatformVersionId(refreshed) === serving) {
              return readDetail(agentId, deploymentId, isLocal, signal, configuration, true);
            }
          }
          frozenAgent = null;
          warnings.push({ code: 'CLOUD_VERSION_CHANGED', message: canChatWithExternalVersion(selected, cloudAgent)
            ? '云端运行版本已变化，对话将使用当前云端版本。重新发布前请核对云端定义。'
            : '云端运行版本已变化，当前展示云端定义。请核对版本后再发布或发起对话。' });
        }
      }
      cloudStatus = cloudAgent ? 'available' : 'unknown';
    } else if (selected && active(selected)) {
      cloudStatus = 'unknown';
    } else if (selected) {
      cloudStatus = 'not-linked';
    }
    signal?.throwIfAborted();
    return { localAgent, deployments: related, selectedDeploymentId: selected?.id || null, frozenAgent, cloudAgent, cloudStatus, warnings,
      ...(failures.has(localAgentId) && { publicationFailed: true }) };
  }

  function invalidate() {
    recentList = undefined;
    detailCache.clear();
  }
  return { list, get, invalidate };
}
