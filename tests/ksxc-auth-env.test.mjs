import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ksxcAuthEnvironment } from '../src/ksxc-auth-env.mjs';
import { manageCloudKsxcAuth } from '../src/host/services/ksxc-auth-env.mjs';

test('KSXC rotation uses the current deployment version and never returns the old credential', async () => {
  const token = 'ksxc-fixture-credential';
  const updates = [];
  const data = { Deployment: { DeploymentType: 'ManagedRuntime', RuntimeConfig: { Name: 'ksxc' } },
    DeploymentState: { Ready: true, ObservedVersionId: 'v2', DesiredVersionId: 'v2' },
    Advanced: { KsxcAuthConfig: { Configured: true, BaseUrl: 'https://gateway.example', CompanyCode: 'fixture',
      AuthToken: 'should-never-be-returned' } } };
  const client = { forAgent: id => {
    assert.equal(id, 'ar-test');
    return { get: async () => ({ data }), update: async patch => updates.push(patch) };
  } };
  const request = { client, agentId: 'ar-test', clientToken: randomUUID() };
  assert.deepEqual(await manageCloudKsxcAuth(request), { auth: { configured: true, baseUrl: 'https://gateway.example',
    companyCode: 'fixture' }, versionId: 'v2', ready: true });
  await assert.rejects(manageCloudKsxcAuth({ ...request, expectedVersionId: 'v1', credentials: { token } }), { code: 'KSXC_AUTH_VERSION_CHANGED' });
  assert.equal(updates.length, 0);
  assert.deepEqual(await manageCloudKsxcAuth({ ...request, expectedVersionId: 'v2', credentials: { token } }), { submitted: true });
  assert.deepEqual(updates[0], { ExpectedVersionId: 'v2', ClientToken: request.clientToken,
    EnvironmentVariablePatch: { Upsert: [{ Key: 'KSXC_AUTH_TOKEN', Value: token, IsSensitive: true }] } });
  await manageCloudKsxcAuth({ ...request, expectedVersionId: 'v2', credentials: { companyCode: 'new-company' } });
  assert.deepEqual(updates[1].EnvironmentVariablePatch, { Upsert: [{ Key: 'KSXC_COMPANY_CODE', Value: 'new-company', IsSensitive: false }] });
  await manageCloudKsxcAuth({ ...request, expectedVersionId: 'v2', credentials: { clear: true } });
  assert.deepEqual(updates[2].EnvironmentVariablePatch, { Delete: ['KSXC_AUTH_TOKEN'] });
});

test('KSXC inputs reject malformed credentials without echoing their value', () => {
  assert.throws(() => ksxcAuthEnvironment({ token: 'Ä' }), { code: 'KSXC_AUTH_TOKEN_REQUIRED' });
  assert.throws(() => ksxcAuthEnvironment({ token: 'a'.repeat(4097) }), { code: 'KSXC_AUTH_TOKEN_REQUIRED' });
  const gateway = new URL('https://gateway.example');
  gateway.username = 'fixture-user';
  gateway.password = 'fixture-pass';
  assert.throws(() => ksxcAuthEnvironment({ token: 'fixture', baseUrl: gateway.href }), { code: 'KSXC_BASE_URL_INVALID' });
});
