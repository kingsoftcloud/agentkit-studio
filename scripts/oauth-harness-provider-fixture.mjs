/** Agent-side HTTP for the local fixture only. Never an accepted product provider adapter. */
export async function executeFixtureProviderIO(operation) {
  if (operation.schema !== 'mcp.runtime-io/v1') throw Error('INVALID_IO_SCHEMA');
  const { config, metadata, client, data } = operation.payload;
  const origin = 'http://127.0.0.1:19991';
  const request = async (url, init) => {
    if (new URL(url).origin !== origin) throw Error('FIXTURE_ENDPOINT_REQUIRED');
    const response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw Error('FIXTURE_PROVIDER_FAILED');
    return response.json();
  };
  if (operation.kind === 'prepare') {
    const resource = await request(origin + '/.well-known/oauth-protected-resource');
    const metadata = await request(origin + '/.well-known/oauth-authorization-server');
    const client = await request(metadata.registration_endpoint, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ redirect_uris: [config.redirect_uri], grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'], token_endpoint_auth_method: 'none', client_name: 'local-harness' }) });
    return { resource_metadata: resource, metadata, client };
  }
  if (operation.kind === 'exchange' || operation.kind === 'refresh') return request(metadata.token_endpoint, {
    method: 'POST', body: new URLSearchParams({ ...data, client_id: client.client_id, resource: config.resource }) });
  throw Error('UNSUPPORTED_FIXTURE_OPERATION');
}
