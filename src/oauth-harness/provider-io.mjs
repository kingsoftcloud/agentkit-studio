import { createHash } from 'node:crypto';
import { hostFetch } from '../http-fetch.mjs';

const fail = code => { throw Object.assign(new Error(code), {code}); };
const ksyun = value => /^https:\/\/iam\.api\.ksyun\.com(?:\/id\/[A-Za-z0-9_-]+)?\/?$/.test(value);
function isKsyunHostedCatalogClientId(clientId, resourceUrl) {
  const cid = String(clientId || '').trim();
  if (!cid || (cid !== 'ksc_official_mcp_server' && !cid.startsWith('ksc_app_'))) return false;
  try {
    const parsed = new URL(String(resourceUrl || ''));
    return parsed.protocol === 'https:' && parsed.hostname.endsWith('.aipro.ksyun.com');
  } catch {
    return false;
  }
}
function endpoint(value, sameOrigin) {
  let url;
  try { url = new URL(value); } catch { fail('OAUTH_UNTRUSTED_ENDPOINT'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || (sameOrigin && url.origin !== sameOrigin))
    fail('OAUTH_UNTRUSTED_ENDPOINT');
  return url;
}

/** No redirect following; metadata is independently checked again by Broker. */
export async function executeProviderIO(operation, {fetchImpl = hostFetch} = {}) {
  if (operation.schema !== 'mcp.runtime-io/v1') fail('MCP_RUNTIME_IO_CONTRACT_MISMATCH');
  const payload = operation.payload, config = payload.config;
  const resource = endpoint(config.resource);
  async function request(url, init = {}, challenge = false) {
    endpoint(url);
    let response;
    try { response = await fetchImpl(url, {...init, redirect:'error', signal:AbortSignal.timeout(20000)}); }
    catch { fail(['exchange', 'refresh'].includes(operation.kind) ? 'TOKEN_EXCHANGE_OUTCOME_UNKNOWN' : 'OAUTH_DISCOVERY_FAILED'); }
    if (challenge) return response;
    if (!response.ok) fail(['exchange', 'refresh'].includes(operation.kind) ? 'TOKEN_EXCHANGE_FAILED' : 'OAUTH_DISCOVERY_FAILED');
    const raw = await response.text();
    if (Buffer.byteLength(raw) > 1024 * 1024) fail('OAUTH_RESPONSE_TOO_LARGE');
    try { return JSON.parse(raw); } catch { fail('OAUTH_RESPONSE_INVALID'); }
  }
  if (operation.kind === 'prepare') {
    const response = await request(config.resource, {}, true);
    const matches = [...(response.headers.get('www-authenticate') || '').matchAll(/resource_metadata="([^"\s]+)"/g)];
    const metadataUrl = config.protected_resource_metadata_url || (matches.length === 1 ? matches[0][1]
      : resource.origin + '/.well-known/oauth-protected-resource' + resource.pathname);
    endpoint(metadataUrl, resource.origin);
    const resourceMetadata = await request(metadataUrl);
    if (resourceMetadata.resource !== config.resource || !Array.isArray(resourceMetadata.authorization_servers)
      || resourceMetadata.authorization_servers.length !== 1) fail('OAUTH_RESOURCE_MISMATCH');
    const authority = endpoint(resourceMetadata.authorization_servers[0]);
    if (authority.search) fail('OAUTH_UNTRUSTED_ENDPOINT');
    const metadata = await request(authority.origin + '/.well-known/oauth-authorization-server' + authority.pathname.replace(/\/$/, ''));
    if (![authority.href.replace(/\/$/, ''), ...(ksyun(authority.href) ? ['https://iam.api.ksyun.com'] : [])].includes(metadata.issuer)
      || !metadata.code_challenge_methods_supported?.includes('S256')) fail('OAUTH_ISSUER_MISMATCH');
    for (const key of ['authorization_endpoint','token_endpoint','registration_endpoint','revocation_endpoint'])
      if (metadata[key]) endpoint(metadata[key], authority.origin);
    // The verified issuer supplies endpoint paths; no vendor path allowlist.
    for (const key of ['authorization_endpoint', 'token_endpoint'])
      if (typeof metadata[key] !== 'string' || !metadata[key]) fail('OAUTH_CLIENT_INCOMPATIBLE');
    let redirectUri = config.redirect_uri;
    const redirect = new URL(redirectUri);
    const hostedKsyunClient = config.client_id === 'ksc_official_mcp_server'
      || isKsyunHostedCatalogClientId(config.client_id, config.resource);
    if ((hostedKsyunClient || (!config.client_id && ksyun(authority.href))) && redirect.protocol === 'https:'
      && redirect.pathname === '/agentengine/oauth/mcp/callback/' + config.id && !redirect.search)
      redirectUri = redirect.origin + '/agentengine/oauth/mcp/callback/' + createHash('sha256').update('https://iam.api.ksyun.com').digest('hex');
    const client = (config.client_id && !hostedKsyunClient) ? { client_id:config.client_id, client_secret:config.client_secret,
      token_endpoint_auth_method:config.token_endpoint_auth_method } : await request(metadata.registration_endpoint, {
        method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({client_name:'AgentEngine MCP',
          redirect_uris:[redirectUri],grant_types:['authorization_code','refresh_token'],response_types:['code'],
          token_endpoint_auth_method:config.token_endpoint_auth_method,scope:config.scopes.join(' ')}) });
    return {resource_metadata:resourceMetadata,metadata,client};
  }
  const {metadata, client} = payload;
  endpoint(metadata.token_endpoint, endpoint(config.issuer).origin);
  const form = data => {
    const values = {...data,client_id:client.client_id,resource:config.resource}, headers = {};
    if (config.token_endpoint_auth_method === 'client_secret_basic') headers.authorization = 'Basic ' + Buffer.from(client.client_id+':'+client.client_secret).toString('base64');
    if (config.token_endpoint_auth_method === 'client_secret_post') values.client_secret = client.client_secret;
    return {method:'POST',headers,body:new URLSearchParams(values)};
  };
  if (['exchange','refresh'].includes(operation.kind)) return request(metadata.token_endpoint,form(payload.data));
  if (operation.kind === 'revoke') {
    if (!metadata.revocation_endpoint) return {};
    endpoint(metadata.revocation_endpoint, endpoint(config.issuer).origin);
    for (const name of ['refresh_token','access_token']) if (payload.tokens[name]) {
      const response = await request(metadata.revocation_endpoint,form({token:payload.tokens[name],token_type_hint:name}),true);
      if (!response.ok) fail('REVOCATION_FAILED');
    }
    return {};
  }
  fail('INVALID_RUNTIME_IO_OPERATION');
}
