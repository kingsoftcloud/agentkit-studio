/** The gateway evaluates the signed Action and resource without dispatching a write. */
const actions = new Map([['create', 'CreateAgentProduct'], ['update', 'UpdateAgent'], ['rollback', 'RollbackVersion']]);
const defaultRole = 'KsyunAgentEngineDefaultRole';
export const deploymentPermissionMessages = Object.freeze(Object.assign(Object.create(null), {
  DEPLOYMENT_PERMISSION_DENIED: '当前账号没有执行这项云端部署操作的权限。请联系管理员授权后重新检查。',
  DEPLOYMENT_PERMISSION_UNVERIFIED: '暂时无法核验云端部署权限，请检查云端连接后重试。',
  DEPLOYMENT_IAM_ROLE_MISSING: `当前账号缺少云端部署所需的 IAM 角色 ${defaultRole}。请联系管理员完成角色授权后重新检查。`,
  DEPLOYMENT_IAM_ROLE_CHECK_DENIED: '当前账号无权查询部署所需的 IAM 角色。请联系管理员授予 CheckIamRole 权限后重新检查。',
  DEPLOYMENT_IAM_ROLE_UNVERIFIED: '暂时无法校验云端部署所需的 IAM 角色，已停止部署。请稍后重新检查。',
  CLOUD_CREDENTIALS_INVALID: '云端凭证无效或已过期，请在设置中更新 AK/SK 后重新检查。',
}));

// KOP authorizes the operator. Server checks the owning account's service role.
export function createDeploymentPermissionCheck(perform, ErrorType, source) {
  async function check(name, agentId, signal, configuration) {
    const fixed = configuration ?? await source.resolve();
    const receipt = await perform(name, agentId ? { AgentId: agentId } : {}, { signal }, fixed, true);
    await perform('CheckIamRole', {}, { signal }, fixed);
    return receipt;
  }
  return (operation, agentId, { signal, configuration } = {}) => {
    const name = actions.get(operation);
    if (!name || (operation === 'create' ? agentId != null : typeof agentId !== 'string' || !/^ar-[A-Za-z0-9-]+$/.test(agentId))) {
      throw new ErrorType('INVALID_DEPLOYMENT_PERMISSION_TARGET', '请选择有效的部署操作和云端目标');
    }
    return check(name, agentId, signal, configuration);
  };
}

function missingRole(iamError) {
  if (iamError == null) return true;
  const error = iamError.Error;
  let code = error?.Code;
  // The IAM SDK wraps non-200 responses as ServerNetworkError, preserving
  // the upstream JSON body in Message. Never classify free-form error text.
  if (code === 'ServerNetworkError' && typeof error.Message === 'string') {
    try { code = JSON.parse(error.Message)?.Error?.Code; }
    catch { return false; }
  }
  return code === 'RoleNoSuchEntity' || code === 'NoSuchEntity.Role';
}

export function deploymentRoleError(status, envelope, gatewayCode) {
  const failure = deploymentGatewayError(gatewayCode, status);
  if (failure === 'DEPLOYMENT_PERMISSION_DENIED') return 'DEPLOYMENT_IAM_ROLE_CHECK_DENIED';
  if (failure) return failure;
  const data = envelope?.Data;
  const unknown = 'DEPLOYMENT_IAM_ROLE_UNVERIFIED';
  if (status !== 200 || gatewayCode || envelope?.Error || envelope?.ResponseMetadata?.Error ||
      envelope?.Action !== 'CheckIamRole' || data?.RoleName !== defaultRole) return unknown;
  if (envelope.Code === 0 && data.HasPermission === true && !data.IamError) return null;
  // Server can also wrap upstream IAM failures in Code=403. Only a definitive
  // negative lookup should instruct the user to grant a missing role.
  if (envelope.Code === 403 && data.HasPermission === false && missingRole(data.IamError)) return 'DEPLOYMENT_IAM_ROLE_MISSING';
  return unknown;
}

export const deploymentRejections = Object.freeze(Object.assign(Object.create(null), {
  AGENT_LIFECYCLE_BUSY: '实例正在执行其他操作，请等待操作完成后刷新。',
  DEPLOYMENT_DELETE_BUSY: '暂时无法删除，实例还有操作在进行。请等操作完成后再试。',
  DEPLOYMENT_DELETE_REJECTED: '云端拒绝了删除请求，请刷新实例状态并核对关联组件。若仍失败，请联系管理员。',
  DEPLOYMENT_INPUT_REJECTED: '云端拒绝了发布参数，请检查实例配置后重新发布。',
  DEPLOYMENT_DESCRIPTION_REJECTED: '云端未接受运行清单中的描述，原发布未生效。请检查描述后重新发布。',
  MANAGED_MANIFEST_INVALID: '云端拒绝了托管运行清单，请检查智能体配置后重新发布。',
}));

// Only a rejection for this write may release its local claim. A target or
// an acceptance receipt must be reconciled, even on an error response.
export function deploymentRejectionCode(name, status, envelope, payload, gatewayCode) {
  const data = envelope.Data;
  if (!['CreateAgentProduct', 'UpdateAgent', 'DeleteAgent'].includes(name)
    || data?.AgentId || data?.TargetVersionId || data?.InstanceId
    || (envelope.Action && envelope.Action !== name) || Number(envelope.Code) !== status) return null;
  const deleting = name === 'DeleteAgent';
  if (deleting && (envelope.Action !== name || data?.Accepted || data?.Deleted || data?.Status === 'DELETING')) return null;
  const reason = data?.Error?.Code;
  if (status === 409 && reason === 'AGENT_LIFECYCLE_BUSY')
    return deleting ? 'DEPLOYMENT_DELETE_BUSY' : 'AGENT_LIFECYCLE_BUSY';
  if (![400, 422].includes(status) || envelope.Action !== name) return null;
  const invalid = ['INVALID_PARAMETER', 'INVALID_ARGUMENT', 'VALIDATION_ERROR'].includes(reason);
  if (deleting) return data == null || invalid ? 'DEPLOYMENT_DELETE_REJECTED' : null;
  if (payload.DeploymentType === 'ManagedRuntime') {
    if (envelope.Message === 'MANAGED_MANIFEST_INVALID: invalid description') return 'DEPLOYMENT_DESCRIPTION_REJECTED';
    if ((reason ?? envelope.ReasonCode ?? gatewayCode) === 'MANAGED_MANIFEST_INVALID') return 'MANAGED_MANIFEST_INVALID';
  }
  return invalid ? 'DEPLOYMENT_INPUT_REJECTED' : null;
}

export function deploymentGatewayError(code, status) {
  if (status === 403 && code === 'AccessDenied') return 'DEPLOYMENT_PERMISSION_DENIED';
  if ([401, 403].includes(status) && ['InvalidClientTokenId', 'ExpiredToken', 'SignatureDoesNotMatch', 'MissingAuthenticationToken'].includes(code)) return 'CLOUD_CREDENTIALS_INVALID';
  return null;
}
