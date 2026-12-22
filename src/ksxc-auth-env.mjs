const TOKEN = 'KSXC_AUTH_TOKEN';
const BASE_URL = 'KSXC_BASE_URL';
const COMPANY = 'KSXC_COMPANY_CODE';

export const KSXC_ENV_AUTH = 'environment';
export const KSXC_CLOUD_WPS_AUTH = 'cloud-wps';
export const ksxcUsesCloudAuth = mode => mode === KSXC_ENV_AUTH || mode === KSXC_CLOUD_WPS_AUTH;

export const validKsxcCompanyCode = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(value);
export const KSXC_ORIGIN_CHANGE_FAILURE = Object.freeze({
  code: 'KSXC_AUTH_TOKEN_REQUIRED_FOR_ORIGIN_CHANGE',
  message: '更换 KSXC 网关地址时，请同时输入该网关的 KSXC_AUTH_TOKEN。',
  status: 400,
});

function ksxcGatewayOrigin(value) {
  // This is the Server-to-enterprise model gateway, which can use private HTTP.
  // The WPS approval URL and the managed Host-to-Server URL have separate policies.
  if (typeof value !== 'string' || !/^https?:\/\/[^\s/?#@\\]+\/?$/i.test(value)) return null;
  try {
    const url = new URL(value);
    return url.hostname && url.pathname === '/' ? url.origin : null;
  } catch { return null; }
}

export function changedKsxcGatewayOrigin(previous, next) {
  const from = ksxcGatewayOrigin(previous);
  const to = ksxcGatewayOrigin(next);
  return Boolean(from && to && from !== to);
}

const wpsRequired = {
  code: 'KSXC_CONNECTION_REQUIRED', message: '请在「设置 → 模型 → 提供商 → KSXC → 托管 Agent」绑定 WPS 企业账号。',
};
const ksxcChatFailures = new Map([
  ['KSXC_EXPLICIT_AUTH_REJECTED', {
    code: 'KSXC_EXPLICIT_AUTH_REJECTED', message: 'KSXC 企业网关拒绝了凭据。请更新 Agent 的 KSXC 认证。',
  }],
  ['KSXC_MODEL_FORBIDDEN', {
    code: 'KSXC_MODEL_FORBIDDEN', message: '当前账号无权使用此 KSXC 模型，请重新选择。',
  }],
  ['KSXC_CALLER_IDENTITY_REQUIRED', {
    code: 'KSXC_CALLER_IDENTITY_REQUIRED', message: '托管 KSXC 对话需要有该 Agent 权限的个人子账号凭证，请检查 Studio 的云端 AK/SK 配置。',
  }],
  ['KSXC_ENTERPRISE_CONNECTION_REQUIRED', wpsRequired],
  ['KSXC_CONNECTION_REQUIRED', wpsRequired],
]);

export function ksxcChatFailure(...reasons) {
  for (const reason of reasons) {
    const known = ksxcChatFailures.get(reason);
    if (known) return { ...known, status: 403 };
  }
}

export function ksxcAuthEnvironment(input, { required = true } = {}) {
  const { token, baseUrl, companyCode } = input ?? {};
  const invalid = (code, message) => Object.assign(new Error(message), { code, status: 400 });
  if ((required || token) && (typeof token !== 'string' || !/^[\x21-\x7e]{1,4096}$/.test(token))) {
    throw invalid('KSXC_AUTH_TOKEN_REQUIRED', '请输入有效的 KSXC_AUTH_TOKEN。');
  }
  if (baseUrl && !ksxcGatewayOrigin(baseUrl)) {
    throw invalid('KSXC_BASE_URL_INVALID', 'KSXC_BASE_URL 须为不含凭据、路径、查询或片段的网关地址。');
  }
  if (companyCode && !validKsxcCompanyCode(companyCode)) {
    throw invalid('KSXC_COMPANY_CODE_INVALID', '请输入有效的 KSXC_COMPANY_CODE。');
  }
  return [
    ...(token ? [{ Key: TOKEN, Value: token, IsSensitive: true }] : []),
    ...(baseUrl ? [{ Key: BASE_URL, Value: baseUrl, IsSensitive: false }] : []),
    ...(companyCode ? [{ Key: COMPANY, Value: companyCode, IsSensitive: false }] : []),
  ];
}

export function ksxcAuthPatch(input, configured) {
  if (input?.clear === true) {
    if (input.token || input.baseUrl || input.companyCode) {
      throw Object.assign(new Error('清除 KSXC 环境变量时请勿同时填写新值。'), { code: 'KSXC_AUTH_CLEAR_CONFLICT', status: 400 });
    }
    return { Delete: [TOKEN, BASE_URL, COMPANY] };
  }
  const Upsert = ksxcAuthEnvironment(input, { required: !configured });
  if (!Upsert.length) throw Object.assign(new Error('请输入要更新的 KSXC 环境变量。'), { code: 'KSXC_AUTH_UPDATE_EMPTY', status: 400 });
  return { Upsert };
}

export function publicKsxcAuthConfig(advanced) {
  const config = advanced?.KsxcAuthConfig;
  if (!config || typeof config.Configured !== 'boolean') return null;
  return { configured: config.Configured,
    ...(typeof config.BaseUrl === 'string' ? { baseUrl: config.BaseUrl } : {}),
    ...(typeof config.CompanyCode === 'string' ? { companyCode: config.CompanyCode } : {}) };
}
