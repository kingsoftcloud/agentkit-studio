import { KSXC_DESKTOP_USER } from '../services/ksxc.mjs';
import { ksxcAuthEnvironment } from '../../ksxc-auth-env.mjs';
import { ksxcCloudWpsModels, ksxcEnvironmentModels, manageCloudKsxcAuth } from '../services/ksxc-auth-env.mjs';

export function createKsxcRoute(ksxc, modelsChanged, { serverClientPromise, deploymentClientPromise, ksxcAuthDrafts } = {}) {
  return async (endpoint, payload, signal) => {
    const user = { userId: KSXC_DESKTOP_USER };
    const { releases, accounts, gatewayStatus } = ksxc || {};
    if (endpoint === 'ksxc/environment-models') {
      const environment = payload?.credentials === undefined && ksxcAuthDrafts?.has(payload?.agentId)
        ? ksxcAuthDrafts.get(payload.agentId) : ksxcAuthEnvironment(payload?.credentials);
      return { ok: true, value: await ksxcEnvironmentModels(await serverClientPromise, environment, signal) };
    }
    if (endpoint === 'ksxc/cloud-wps-models') {
      return { ok: true, value: await ksxcCloudWpsModels(await serverClientPromise, signal) };
    }
    if (endpoint === 'ksxc/cloud-auth') {
      const value = await manageCloudKsxcAuth({ client: await deploymentClientPromise,
        agentId: payload?.agentId, credentials: payload?.credentials, clientToken: payload?.clientToken,
        expectedVersionId: payload?.expectedVersionId, wpsLinked: payload?.wpsLinked, signal });
      return { ok: true, value };
    }
    if (endpoint === 'ksxc/status') {
      if (!releases || !accounts) return { ok: true, value: { supported: false } };
      if (payload?.gatewayOnly) {
        return { ok: true, value: { supported: true, gateway: await gatewayStatus?.status({ refresh: payload.refresh === true }) } };
      }
      const [release, connection, gateway] = await Promise.all([
        releases.status(payload?.refresh ? { refresh: true } : undefined),
        accounts.status(user),
        gatewayStatus?.status({ refresh: payload?.refresh === true }),
      ]);
      return { ok: true, value: { supported: true, release, connection, gateway } };
    }
    if (endpoint === 'ksxc/install-start' || endpoint === 'ksxc/install-status') {
      if (!releases?.startInstall) throw Object.assign(new Error('当前 Studio Host 不支持安装 KSXC。'), { code: 'KSXC_HOST_UNAVAILABLE' });
      return { ok: true, value: endpoint === 'ksxc/install-start'
        ? releases.startInstall(payload?.version) : releases.installStatus(payload?.requestId) };
    }
    if (endpoint === 'ksxc/cache-clear') {
      if (!ksxc?.managedConnection?.clear) return { ok: true, value: { cleared: false } };
      await ksxc.managedConnection.clear(payload?.userId);
      return { ok: true, value: { cleared: true } };
    }
    if (!accounts || !releases) throw Object.assign(new Error('当前 Studio Host 尚未配置 KSXC。'), { code: 'KSXC_HOST_UNAVAILABLE' });
    const operations = {
      'ksxc/activate': () => releases.activate(payload?.version),
      'ksxc/enable': () => releases.enable(payload?.enabled),
      'ksxc/rollback': () => releases.rollback(),
      'ksxc/login': () => payload?.source === 'terminal' ? accounts.useTerminal(user) : accounts.begin(user),
      'ksxc/login-result': () => accounts.poll({ ...user, id: payload?.id }),
      'ksxc/login-cancel': () => accounts.cancel({ ...user, id: payload?.id }),
      'ksxc/disconnect': () => accounts.disconnect(user),
      'ksxc/models': () => ksxc.desktopModels(signal),
    };
    const value = await operations[endpoint]();
    if (endpoint === 'ksxc/disconnect' || (endpoint === 'ksxc/login' && value.connected) || (endpoint === 'ksxc/login-result' && value.status === 'connected')) {
      ksxc.modelAccess?.invalidate();
      modelsChanged?.();
    }
    return { ok: true, value };
  };
}
