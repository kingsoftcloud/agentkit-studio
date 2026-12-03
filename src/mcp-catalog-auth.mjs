/** Public catalog metadata only; OAuth credentials remain a Host responsibility. */
const QCC_ENDPOINTS = new Set([
  'https://agent.qcc.com/mcp/company/stream',
  'https://agent.qcc.com/mcp/legal/stream',
]);
const OAUTH_SETUP = '需要 OAuth 授权；当前 Studio 尚未提供该授权流程，不能通过无凭据探测完成连接。';

export function needsMcpOAuth(preset) {
  return preset?.authType === 'oauth';
}

export function normalizeMcpCatalogPreset(value, { hasLocalConnection = false } = {}) {
  if (!value) return value;
  const preset = structuredClone(value);
  // The published QCC entries currently omit auth metadata. Match the public
  // service, never a display name or a host suffix; keep explicit auth intact.
  if (preset.server?.transport === 'http'
    && QCC_ENDPOINTS.has(preset.server?.endpointUrl)
    && (!preset.authType || preset.authType === 'unspecified')) {
    preset.authType = 'oauth';
  }
  if (needsMcpOAuth(preset)) {
    preset.authorizationRequired = !hasLocalConnection;
    preset.autoInstall = false;
    if (!hasLocalConnection) {
      preset.setupReasons = [...new Set([...(preset.setupReasons || []), OAUTH_SETUP])];
    }
  }
  return preset;
}
