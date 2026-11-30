import { assertKsxcCatalogModel } from '../../providers/ksxc-runtime.mjs';
import { changedKsxcGatewayOrigin, ksxcAuthPatch, KSXC_ORIGIN_CHANGE_FAILURE, publicKsxcAuthConfig } from '../../ksxc-auth-env.mjs';

async function ksxcPreflightModels(client, payload, signal) {
  const { data } = await client.action('ListAgentModels', payload, { signal });
  const items = (Array.isArray(data?.Models) ? data.Models : []).flatMap(item => (
    typeof item?.id === 'string' && /^[^\s\x00-\x1f\x7f]{1,512}$/.test(item.id)
      ? [{ resourceId: item.id, name: typeof item.name === 'string' ? item.name : item.id, source: 'ksxc', provider: 'ksxc' }] : []
  ));
  return { items, ...(items.length === 1 ? { defaultModel: items[0].resourceId } : {}) };
}

export const ksxcEnvironmentModels = (client, environment, signal) => ksxcPreflightModels(client, { EnvironmentVariables: environment }, signal);
export const ksxcCloudWpsModels = (client, signal) => ksxcPreflightModels(client, { KsxcWpsCatalog: true }, signal);

export async function validateKsxcEnvironmentModel(client, environment, model, signal) {
  const { items } = await ksxcEnvironmentModels(client, environment, signal);
  assertKsxcCatalogModel(items.map(({ resourceId: id }) => ({ id })), model);
}

export async function validateKsxcCloudWpsModel(client, model, signal) {
  const { items } = await ksxcCloudWpsModels(client, signal);
  assertKsxcCatalogModel(items.map(({ resourceId: id }) => ({ id })), model);
}

const fail = (code, message, status = 400) => Object.assign(new Error(message), { code, status });

export async function manageCloudKsxcAuth({ client, agentId, credentials, clientToken, expectedVersionId, wpsLinked, signal }) {
  const agent = client.forAgent(agentId);
  const { data } = await agent.get({}, { signal });
  const deployment = data?.Deployment;
  if (deployment?.DeploymentType !== 'ManagedRuntime'
    || (deployment.RuntimeConfig || data?.RuntimeConfig)?.Name !== 'ksxc') {
    throw fail('KSXC_MANAGED_AGENT_REQUIRED', '请选择使用 KSXC 的托管 Agent。');
  }
  const state = data.DeploymentState;
  const ready = state?.Ready === true && Boolean(state.DesiredVersionId) && state.ObservedVersionId === state.DesiredVersionId;
  const config = data.Advanced?.KsxcAuthConfig;
  const status = { auth: publicKsxcAuthConfig(data.Advanced), versionId: state?.DesiredVersionId || null, ready,
    ...(typeof config?.WpsLinked === 'boolean' && typeof config.WpsReady === 'boolean'
      ? { wpsLinked: config.WpsLinked, wpsReady: config.WpsReady } : {}) };
  if (credentials === undefined && wpsLinked === undefined) return status;
  if (!status.auth) throw fail('KSXC_AUTH_CONFIG_UNAVAILABLE', '当前 AgentEngine 环境尚未启用 KSXC 环境变量认证。', 409);
  if (!ready || expectedVersionId !== status.versionId) {
    throw fail('KSXC_AUTH_VERSION_CHANGED', '云端实例版本已变化，请重新读取凭据状态后提交。', 409);
  }
  const update = { ExpectedVersionId: status.versionId, ClientToken: clientToken };
  if (wpsLinked !== undefined) {
    if (typeof wpsLinked !== 'boolean' || credentials !== undefined) {
      throw fail('KSXC_WPS_LINK_INVALID', '请选择关联或解除此 Agent 的 WPS 授权。');
    }
    if (status.wpsLinked === undefined) {
      throw fail('KSXC_WPS_LINK_UNAVAILABLE', '当前环境尚未开放 Agent 的 WPS 授权。', 409);
    }
    await agent.update({ ...update, KsxcWpsLink: { Action: wpsLinked ? 'link' : 'unlink' } }, { signal });
    return { submitted: true };
  }
  const patch = ksxcAuthPatch(credentials, status.auth.configured);
  if (credentials.clear !== true && status.auth.configured && !credentials.token && changedKsxcGatewayOrigin(status.auth.baseUrl, credentials.baseUrl)) {
    const { code, message, status: errorStatus } = KSXC_ORIGIN_CHANGE_FAILURE;
    throw fail(code, message, errorStatus);
  }
  await agent.update({ ...update, EnvironmentVariablePatch: patch }, { signal });
  return { submitted: true };
}
