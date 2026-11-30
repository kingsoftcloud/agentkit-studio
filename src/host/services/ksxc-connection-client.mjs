import { createHash } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { hostFetch } from '../../http-fetch.mjs';
import { KsxcRuntimeError } from '../../providers/ksxc-command.mjs';
import { validKsxcCompanyCode } from '../../ksxc-auth-env.mjs';

const failure = (code, message, status) => Object.assign(new KsxcRuntimeError(code, message), { status });
const unavailable = () => failure('KSXC_CONNECTION_SERVICE_UNAVAILABLE', '暂时无法读取 KSXC 企业连接。', 503);
const tokenValue = value => typeof value === 'string' && /^[^\s\x00-\x1f\x7f]{1,8192}$/.test(value);
const cacheFileFor = (directory, userId) => join(directory, `${createHash('sha256').update(userId).digest('hex')}.json`);

const callerErrors = new Map([
  ['KSXC_EXPLICIT_AUTH_REQUIRED', ['KSXC_EXPLICIT_AUTH_REQUIRED', '此 Agent 尚未配置显式 KSXC 凭据。', 403]],
  ['KSXC_EXPLICIT_AUTH_REJECTED', ['KSXC_EXPLICIT_AUTH_REJECTED', 'KSXC 环境变量凭据无效或已失效，请更新 Agent 的 KSXC 认证。', 403]],
  ['KSXC_ENTERPRISE_CONNECTION_REQUIRED', ['KSXC_CONNECTION_REQUIRED', '请先连接你自己的 KSXC 企业账号。', 403]],
  ['KSXC_CALLER_IDENTITY_REQUIRED', ['KSXC_CALLER_REQUIRED', '运行 KSXC 需要可验证的平台调用人。', 401]],
  ['KSXC_CALLER_PERMIT_REQUIRED', ['KSXC_CALLER_PERMIT_REQUIRED', 'KSXC 需要当前用户的托管调用许可。', 403]],
  ['KSXC_CALLER_PERMIT_STALE', ['KSXC_CALLER_PERMIT_STALE', '企业连接已变更，请刷新后发起新请求。', 403]],
  ['KSXC_TARGET_VERSION_UNAVAILABLE', ['KSXC_TARGET_VERSION_UNAVAILABLE', '当前部署版本不可用，请刷新。', 409]],
  ['KSXC_RELEASE_DISABLED', ['KSXC_RELEASE_DISABLED', '此 KSXC 发布版本已停用。', 409]],
]);

export function readManagedKsxcConnectionConfig(env) {
  try {
    const root = new URL(env.AGENTENGINE_RESOURCE_SERVER_URL);
    const loopback = ['127.0.0.1', '[::1]', 'localhost'].includes(root.hostname);
    const transport = root.protocol === 'https:' || root.protocol === 'http:' && loopback && env.AGENTKIT_KSXC_ALLOW_HTTP === '1';
    const token = env.AGENTKIT_RUNTIME_TOKEN;
    if (!transport || root.username || root.password || root.search || root.hash || root.pathname !== '/' || !tokenValue(token) || token.length < 24) throw unavailable();
    return { root, token };
  } catch { throw unavailable(); }
}

export function createManagedKsxcConnectionClient({ identity, companyConfig, env, stateRoot = join(env.AGENTKIT_USER_HOME || process.cwd(), '.ksxc'), getCallerPermit, fetchImpl = hostFetch }) {
  const { root, token } = readManagedKsxcConnectionConfig(env);
  const { agentId, versionId, manifestSha256 } = identity;
  const endpoint = new URL(`/agentengine/internal/v1/dsh/agents/${encodeURIComponent(agentId)}/ksxc/connection`, root);
  const cacheDirectory = join(stateRoot, 'connections');
  const clear = async userId => {
    if (!userId) { await rm(cacheDirectory, { recursive: true, force: true }); return; }
    if (!/^aeu_[a-f0-9]{64}$/.test(userId)) return;
    await rm(cacheFileFor(cacheDirectory, userId), { force: true });
  };
  const verifyCredentialFailure = async (companyCode, permit, signal) => {
    const accountEndpoint = new URL('/cli/userInfo', root);
    accountEndpoint.searchParams.set('client', 'ksxc-cli');
    accountEndpoint.searchParams.set('company_id', companyCode);
    const timeout = AbortSignal.timeout(2500);
    try {
      const response = await fetchImpl(accountEndpoint, {
        redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        headers: { authorization: `Bearer ${permit}`, accept: 'application/json',
          'x-ksc-company-code': companyCode, 'ksyun-code-type': 'ksxc-cli' },
      });
      if (response.status === 403) return (await response.json())?.detail === 'KSXC_EXPLICIT_AUTH_REJECTED';
      await response.body?.cancel();
      return false;
    } catch {
      signal?.throwIfAborted();
      return false;
    }
  };
  const getConnection = async ({ userId, signal }) => {
    if (!/^aeu_[a-f0-9]{64}$/.test(userId || '')) throw failure('KSXC_CALLER_REQUIRED', '运行 KSXC 需要可验证的平台调用人。', 401);
    // Server authorizes the current permit and credential generation on each request.
    const permit = getCallerPermit?.(userId);
    if (!permit) throw failure('KSXC_CALLER_PERMIT_REQUIRED', 'KSXC 需要当前用户的托管调用许可。', 403);
    let response, envelope;
    try {
      const timeout = AbortSignal.timeout(10000);
      response = await fetchImpl(endpoint, {
        method: 'POST', redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        headers: { authorization: `Bearer ${token}`, 'x-agentengine-target-version-id': versionId,
          'x-agentengine-manifest-sha256': manifestSha256, 'x-agentengine-resource-permit': permit },
      });
      envelope = await response.json();
    } catch { signal?.throwIfAborted(); throw unavailable(); }
    if (!response.ok) {
      const args = callerErrors.get(envelope?.detail);
      throw args ? failure(...args) : unavailable();
    }
    const data = envelope?.Data;
    const explicit = data?.CredentialSource === 'environment';
    const agentWps = data?.CredentialSource === 'agent-wps';
    if (envelope?.Code !== 0 || !tokenValue(data?.AuthToken)
      || typeof data?.ConnectionRef !== 'string' || !/^[a-f0-9]{64}$/.test(data.ConnectionRef)
      || typeof data.Environment !== 'string' || !data.Environment) throw unavailable();
    if ((explicit || agentWps) && data.AuthToken !== permit) throw unavailable();
    if (explicit ? !validKsxcCompanyCode(data.CompanyCode) : data.CompanyCode !== companyConfig.code) throw unavailable();
    return { accountId: `${data.Environment}:${data.ConnectionRef}`, token: data.AuthToken,
      ...(explicit ? { companyCode: data.CompanyCode,
        verifyCredentialFailure: signal => verifyCredentialFailure(data.CompanyCode, permit, signal) } : {}) };
  };
  getConnection.clear = clear;
  getConnection.cacheDirectory = cacheDirectory;
  return getConnection;
}
