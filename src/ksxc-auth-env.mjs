const TOKEN = 'KSXC_AUTH_TOKEN';
const BASE_URL = 'KSXC_BASE_URL';
const COMPANY = 'KSXC_COMPANY_CODE';

export const KSXC_ENV_AUTH = 'environment';

export function ksxcAuthEnvironment(input, { required = true } = {}) {
  const { token, baseUrl, companyCode } = input ?? {};
  const invalid = (code, message) => Object.assign(new Error(message), { code, status: 400 });
  if ((required || token) && (typeof token !== 'string' || !/^[\x21-\x7e]{1,4096}$/.test(token))) {
    throw invalid('KSXC_AUTH_TOKEN_REQUIRED', '请输入有效的 KSXC_AUTH_TOKEN。');
  }
  if (baseUrl) {
    let url;
    try { url = new URL(baseUrl); } catch { /* Validate the parsed URL below. */ }
    if (typeof baseUrl !== 'string' || !url || !['https:', 'http:'].includes(url.protocol)
      || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
      throw invalid('KSXC_BASE_URL_INVALID', 'KSXC_BASE_URL 须为不含凭据、路径、查询或片段的网关地址。');
    }
  }
  if (companyCode && (typeof companyCode !== 'string' || !/^[^\s\x00-\x1f\x7f]{1,128}$/.test(companyCode))) {
    throw invalid('KSXC_COMPANY_CODE_INVALID', '请输入有效的 KSXC_COMPANY_CODE。');
  }
  return [
    ...(token ? [{ Key: TOKEN, Value: token, IsSensitive: true }] : []),
    ...(baseUrl ? [{ Key: BASE_URL, Value: baseUrl, IsSensitive: false }] : []),
    ...(companyCode ? [{ Key: COMPANY, Value: companyCode, IsSensitive: false }] : []),
  ];
}

export function ksxcAuthPatch(input, configured) {
  if (input?.clear === true) return { Delete: [TOKEN] };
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
