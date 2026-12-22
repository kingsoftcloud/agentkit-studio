import { cloudMcpCredential } from './cloud-resource-management.mjs';

// Only the Host reads ParamConfig. Never treat remote placeholders as local
// credential names or forward a model key to an MCP endpoint.
export function customMcpConnection(row, values, serverUrl) {
  let config = row.ParamConfig;
  if (typeof config === 'string') {
    try { config = JSON.parse(config); } catch { return null; }
  }
  const entries = Object.values(config?.mcpServers || {});
  const service = entries[0];
  if (entries.length !== 1 || !URL.canParse(service?.url)) return null;
  const url = new URL(service.url);
  const type = String(service.type || 'streamable-http').toLowerCase().replaceAll('_', '-');
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash
    || !['sse', 'http', 'streamable-http'].includes(type)) return null;
  const headers = Object.keys(service.headers || {});
  if (headers.some(key => key.toLowerCase() !== 'authorization')) return null;
  const resourceId = row.McpServerId;
  const credentialRef = headers.length
    ? cloudMcpCredential(values, serverUrl, JSON.stringify(['custom', resourceId, url.href])) : undefined;
  return { resourceId, endpoint: url.href, transport: type === 'sse' ? 'sse' : 'http', credentialRef };
}
