/** Public catalog metadata only; OAuth credentials remain a Host responsibility. */
const OAUTH_SETUP = '需要 OAuth 授权；当前 Studio 尚未提供该授权流程，不能通过无凭据探测完成连接。';

export function needsMcpOAuth(preset) {
  return preset?.authType === 'oauth';
}

export function normalizeMcpCatalogPreset(value, { hasLocalConnection = false } = {}) {
  if (!value) return value;
  const preset = structuredClone(value);
  if (needsMcpOAuth(preset)) {
    preset.authorizationRequired = !hasLocalConnection;
    preset.autoInstall = false;
    if (!hasLocalConnection) {
      preset.setupReasons = [...new Set([...(preset.setupReasons || []), OAUTH_SETUP])];
    }
  }
  return preset;
}
