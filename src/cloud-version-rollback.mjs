import { randomUUID } from 'node:crypto';
import { managedDeclaration } from './deployment-versions.mjs';
import { portableError } from './portable-resources.mjs';
import { isManagedRuntimeType } from './runtime-types.mjs';

const stale = () => portableError('DEPLOYMENT_PREVIEW_STALE', '运行版本、目标版本或云端账号已变化，请刷新后重新确认回滚');
const versionId = value => typeof value === 'string' && /^[a-zA-Z0-9-]{1,36}$/.test(value);
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;

// Cloud history is authoritative even when this workspace never published the Agent.
export function createCloudVersionRollback({ configuration, client, scopeFor, sign }) {
  async function inspect({ agentId, expectedVersionId, targetVersionId, page }, signal) {
    if (typeof agentId !== 'string' || !/^ar-(?!local-)[a-zA-Z0-9-]+$/.test(agentId)
      || !versionId(expectedVersionId) || !versionId(targetVersionId) || expectedVersionId === targetVersionId
      || !Number.isSafeInteger(page) || page < 1) throw stale();
    const fixed = await configuration.resolve();
    const scope = await scopeFor(fixed);
    const account = fixed.values.cloudAccountId || '';
    const cloud = client.forAgent(agentId, fixed);
    await client.checkDeploymentPermission('rollback', agentId, { configuration: fixed, signal });
    const [{ data: detail }, { data: history }] = await Promise.all([
      cloud.get({}, { signal }), cloud.versions({ Page: page, PageSize: 10 }, { signal }),
    ]);
    const state = detail?.DeploymentState;
    if (detail?.Basic?.AgentId !== agentId || detail.Deployment?.DeploymentType !== 'ManagedRuntime'
      || !isManagedRuntimeType(managedDeclaration(detail).runtime.Name)
      || detail.Basic.Status !== 'RUNNING' || state?.Ready !== true
      || state.DesiredVersionId !== expectedVersionId || state.ObservedVersionId !== expectedVersionId) throw stale();
    const target = history?.Page === page && history.PageSize === 10 && Array.isArray(history.Versions)
      && history.Versions.find(row => row?.VersionId === targetVersionId);
    if (target?.Status !== 'historical' || target.CanRollback !== true) throw stale();
    const active = await configuration.resolve();
    if (await scopeFor(active) !== scope || (active.values.cloudAccountId || '') !== account) throw stale();
    const currentLabel = history.Versions.find(row => row?.VersionId === expectedVersionId)?.VersionName;
    return { cloud, scope: [scope, account], currentLabel, label: target.VersionName || targetVersionId };
  }

  function proof(scope, input, requestId) {
    return sign(['cloud-version-rollback', scope, input.agentId, input.expectedVersionId, input.targetVersionId, input.page, requestId]);
  }

  async function prepareCloudRollback(input, signal) {
    const { scope, label, currentLabel } = await inspect(input, signal);
    const requestId = randomUUID();
    return { agentId: input.agentId, expectedVersionId: input.expectedVersionId, targetVersionId: input.targetVersionId,
      page: input.page, label, currentLabel, requestId, previewId: proof(scope, input, requestId) };
  }

  async function applyCloudRollback(input, signal) {
    if (!uuid.test(input?.requestId) || !input.previewId) throw stale();
    const { cloud, scope } = await inspect(input, signal);
    if (proof(scope, input, input.requestId) !== input.previewId) throw stale();
    signal?.throwIfAborted();
    const { data } = await cloud.rollbackVersion({
      ExpectedVersionId: input.expectedVersionId, TargetVersionId: input.targetVersionId, ClientToken: input.requestId,
    }, { requestId: input.requestId, signal });
    if (data?.AgentId !== input.agentId || data?.TargetVersionId !== input.targetVersionId) {
      throw portableError('DEPLOYMENT_UPDATE_UNCONFIRMED', '平台暂未确认本次回滚，请刷新云端版本核对');
    }
    return { agentId: data.AgentId, targetVersionId: data.TargetVersionId };
  }
  return { prepareCloudRollback, applyCloudRollback };
}
