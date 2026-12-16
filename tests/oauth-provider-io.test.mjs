import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { executeProviderIO } from '../src/oauth-harness/provider-io.mjs';

const iam = 'https://iam.api.ksyun.com';
const authority = iam + '/id/fixture-mcp';
const config = {
  id: 'cloud', resource: 'https://mcp.example.test/mcp',
  redirect_uri: 'https://gateway.example.test/agentengine/oauth/mcp/callback/cloud',
  scopes: ['ksc/mcpserver'], token_endpoint_auth_method: 'none',
};
const metadata = () => ({
  issuer: authority,
  authorization_endpoint: iam + '/oauth/authorize/id/fixture-mcp',
  token_endpoint: iam + '/oauth/token',
  registration_endpoint: iam + '/oauth/register/id/fixture-mcp',
  revocation_endpoint: iam + '/oauth/revoke',
  code_challenge_methods_supported: ['S256'],
});

function provider(data, auth = authority) {
  const calls = [], registrations = [];
  const resourceMetadata = new URL(config.resource).origin + '/.well-known/oauth-protected-resource/id/fixture-mcp';
  const fetchImpl = async (url, options) => {
    calls.push(url);
    assert.equal(options.redirect, 'error');
    if (url === config.resource) return new Response('', {status: 401,
      headers: {'www-authenticate': `Bearer resource_metadata="${resourceMetadata}"`}});
    if (url === resourceMetadata) return Response.json({resource: config.resource, authorization_servers: [auth]});
    const source = new URL(auth);
    if (url === source.origin + '/.well-known/oauth-authorization-server' + source.pathname.replace(/\/$/, ''))
      return Response.json(data);
    assert.equal(url, data.registration_endpoint);
    assert.equal(options.method, 'POST');
    registrations.push(JSON.parse(options.body));
    return Response.json({client_id: 'fixture-client', redirect_uris: registrations.at(-1).redirect_uris}, {status: 201});
  };
  return {fetchImpl, calls, registrations};
}

for (const issuer of [iam, authority]) {
  for (const suffix of ['', '/id/fixture-mcp', '/v3/consent']) {
    test(`prepare registers with IAM issuer ${issuer} and authorize suffix ${suffix || '(legacy)'}`, async () => {
      const data = {...metadata(), issuer, authorization_endpoint: iam + '/oauth/authorize' + suffix};
      const fixture = provider(data);
      const result = await executeProviderIO({schema: 'mcp.runtime-io/v1', kind: 'prepare', payload: {config}}, fixture);
      assert.deepEqual(result.metadata, data);
      assert.equal(result.client.client_id, 'fixture-client');
      assert.equal(fixture.calls.length, 4);
      assert.deepEqual(fixture.registrations[0].redirect_uris, [
        'https://gateway.example.test/agentengine/oauth/mcp/callback/' + createHash('sha256').update(iam).digest('hex'),
      ]);
      assert.equal(fixture.registrations[0].scope, 'ksc/mcpserver');
      assert.equal(fixture.registrations[0].token_endpoint_auth_method, 'none');
    });
  }
  for (const [field, value] of [
    ['authorization_endpoint', iam + '/oauth/authorize/id/fixture-mcp#fragment'],
    ['authorization_endpoint', 'http://iam.api.ksyun.com/oauth/authorize/id/fixture-mcp'],
    ['authorization_endpoint', 'https://iam.api.ksyun.com.evil.example/oauth/authorize/id/fixture-mcp'],
    ['authorization_endpoint', 'https://user@iam.api.ksyun.com/oauth/authorize/id/fixture-mcp'],
    ['token_endpoint', 'https://other.example.test/changed'],
    ['registration_endpoint', 'https://other.example.test/changed'],
    ['revocation_endpoint', 'https://other.example.test/changed'],
  ]) {
    test(`prepare rejects ${field}=${value} for issuer ${issuer} before registration`, async () => {
      const fixture = provider({...metadata(), issuer, [field]: value});
      await assert.rejects(executeProviderIO({schema: 'mcp.runtime-io/v1', kind: 'prepare', payload: {config}}, fixture),
        {code: 'OAUTH_UNTRUSTED_ENDPOINT'});
      assert.equal(fixture.registrations.length, 0);
      assert.equal(fixture.calls.length, 3);
    });
  }
}

test('prepare rejects metadata claiming a different resource issuer', async () => {
  const fixture = provider({...metadata(), issuer: iam + '/id/other-mcp'});
  await assert.rejects(executeProviderIO({schema: 'mcp.runtime-io/v1', kind: 'prepare', payload: {config}}, fixture),
    {code: 'OAUTH_ISSUER_MISMATCH'});
  assert.equal(fixture.registrations.length, 0);
});

test('generic providers keep their metadata-defined endpoint paths', async () => {
  const issuer = 'https://iam.example.test';
  const data = {...metadata(), issuer};
  for (const key of ['authorization_endpoint', 'token_endpoint', 'registration_endpoint', 'revocation_endpoint'])
    data[key] = issuer + '/custom/' + key;
  const fixture = provider(data, issuer);
  const result = await executeProviderIO({schema: 'mcp.runtime-io/v1', kind: 'prepare', payload: {config}}, fixture);
  assert.deepEqual(result.metadata, data);
  assert.deepEqual(fixture.registrations[0].redirect_uris, [config.redirect_uri]);
});

for (const key of ['authorization_endpoint', 'token_endpoint', 'registration_endpoint', 'revocation_endpoint']) {
  test(`metadata chooses a new path for ${key}`, async () => {
    const data = {...metadata(), [key]: iam + '/future/v9/endpoint?tenant=fixture'};
    const fixture = provider(data);
    const result = await executeProviderIO({schema:'mcp.runtime-io/v1', kind:'prepare', payload:{config}}, fixture);
    assert.deepEqual(result.metadata, data);
  });
}

test('metadata refresh reuses the saved client without registering again', async () => {
  const data = {...metadata(), authorization_endpoint:iam + '/future/consent'};
  const fixture = provider(data);
  const result = await executeProviderIO({schema:'mcp.runtime-io/v1', kind:'prepare', payload:{
    config:{...config, client_id:'existing-client'},
  }}, fixture);
  assert.equal(result.client.client_id, 'existing-client');
  assert.equal(fixture.registrations.length, 0);
  assert.equal(result.metadata.authorization_endpoint, data.authorization_endpoint);
});

test('prepare uses shared IAM callback for bare IAM authority and ksc_app_* hosted catalog client', async () => {
  const sharedCallback = 'https://gateway.example.test/agentengine/oauth/mcp/callback/'
    + createHash('sha256').update(iam).digest('hex');

  const bareData = {...metadata(), issuer: iam};
  const bareFixture = provider(bareData, iam);
  await executeProviderIO({schema:'mcp.runtime-io/v1', kind:'prepare', payload:{config}}, bareFixture);
  assert.deepEqual(bareFixture.registrations[0].redirect_uris, [sharedCallback]);

  const hostedCfg = {...config, resource: 'https://cloud-auth.aipro.ksyun.com/mcp', client_id: 'ksc_app_demo'};
  const hostedCalls = [];
  const hostedRegs = [];
  const resMeta = 'https://cloud-auth.aipro.ksyun.com/.well-known/oauth-protected-resource/id/fixture-mcp';
  const hostedFetch = async (url, options) => {
    hostedCalls.push(url);
    if (url === hostedCfg.resource) return new Response('', {status: 401, headers: {'www-authenticate': `Bearer resource_metadata="${resMeta}"`}});
    if (url === resMeta) return Response.json({resource: hostedCfg.resource, authorization_servers: [authority]});
    if (url.includes('/.well-known/oauth-authorization-server')) return Response.json(metadata());
    hostedRegs.push(JSON.parse(options.body));
    return Response.json({client_id: 'ksc_app_demo', redirect_uris: hostedRegs.at(-1).redirect_uris}, {status: 201});
  };
  await executeProviderIO({schema:'mcp.runtime-io/v1', kind:'prepare', payload:{config: hostedCfg}}, {fetchImpl: hostedFetch});
  assert.deepEqual(hostedRegs[0].redirect_uris, [sharedCallback]);
});
