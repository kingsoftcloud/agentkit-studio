/** The gateway evaluates the signed Action and resource without dispatching a write. */
const actions = new Map([['create', 'CreateAgentProduct'], ['update', 'UpdateAgent'], ['rollback', 'RollbackVersion']]);
export const deploymentPermissionMessages = Object.freeze(Object.assign(Object.create(null), {
  DEPLOYMENT_PERMISSION_DENIED: '当前账号没有执行这项云端部署操作的权限。请联系管理员授权后重新检查。',
  DEPLOYMENT_PERMISSION_UNVERIFIED: '暂时无法核验云端部署权限，请检查云端连接后重试。',
  CLOUD_CREDENTIALS_INVALID: '云端凭证无效或已过期，请在设置中更新 AK/SK 后重新检查。',
}));
export function createDeploymentPermissionCheck(perform, ErrorType) {
  return (operation, agentId, { signal, configuration } = {}) => {
    const name = actions.get(operation);
    if (!name || (operation === 'create' ? agentId != null : typeof agentId !== 'string' || !/^ar-[A-Za-z0-9-]+$/.test(agentId))) {
      throw new ErrorType('INVALID_DEPLOYMENT_PERMISSION_TARGET', '请选择有效的部署操作和云端目标');
    }
    return perform(name, agentId ? { AgentId: agentId } : {}, { signal }, configuration, true);
  };
}
export function deploymentGatewayError(code, status) {
  if (status === 403 && code === 'AccessDenied') return 'DEPLOYMENT_PERMISSION_DENIED';
  if ([401, 403].includes(status) && ['InvalidClientTokenId', 'ExpiredToken', 'SignatureDoesNotMatch', 'MissingAuthenticationToken'].includes(code)) return 'CLOUD_CREDENTIALS_INVALID';
  return null;
}
