import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ksxcAuthEnvironment, ksxcAuthPatch } from '../src/ksxc-auth-env.mjs';
import { manageCloudKsxcAuth } from '../src/host/services/ksxc-auth-env.mjs';
import { emptyKsxcCredentials, ksxcCredentialFields } from '../src/client/components/ksxc-credentials.mjs';
import { createAgentEngineClient } from '../src/server-client.mjs';
import { beginCloudWpsLogin, pollCloudWpsLogin } from '../src/client/components/ksxc-wps-login.mjs';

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
  assert.deepEqual(updates[2].EnvironmentVariablePatch, { Delete: ['KSXC_AUTH_TOKEN', 'KSXC_BASE_URL', 'KSXC_COMPANY_CODE'] });
  await manageCloudKsxcAuth({ ...request, expectedVersionId: 'v2', credentials: { baseUrl: 'https://GATEWAY.example:443/' } });
  assert.deepEqual(updates[3].EnvironmentVariablePatch, { Upsert: [{ Key: 'KSXC_BASE_URL', Value: 'https://GATEWAY.example:443/', IsSensitive: false }] });
  const baseUrl = 'http://new-gateway.example:8080';
  await assert.rejects(manageCloudKsxcAuth({ ...request, expectedVersionId: 'v2', credentials: { baseUrl } }),
    { code: 'KSXC_AUTH_TOKEN_REQUIRED_FOR_ORIGIN_CHANGE' });
  assert.equal(updates.length, 4);
  await manageCloudKsxcAuth({ ...request, expectedVersionId: 'v2', credentials: { token, baseUrl } });
  assert.deepEqual(updates[4].EnvironmentVariablePatch, { Upsert: [
    { Key: 'KSXC_AUTH_TOKEN', Value: token, IsSensitive: true },
    { Key: 'KSXC_BASE_URL', Value: baseUrl, IsSensitive: false },
  ] });
});

test('the Studio Action client reports the server origin-change token rule', async () => {
  const client = createAgentEngineClient({
    configuration: { resolve: async () => ({ values: { cloudServerUrl: 'http://127.0.0.1:8789' } }) },
    fetchImpl: async () => Response.json({ Code: 400, Message: 'KSXC_AUTH_TOKEN_REQUIRED_FOR_ORIGIN_CHANGE' }),
  });
  await assert.rejects(client.action('UpdateAgent', {}), { code: 'KSXC_AUTH_TOKEN_REQUIRED_FOR_ORIGIN_CHANGE', message: /请同时输入该网关/ });
});

test('a KSXC Agent WPS link mutation leaves explicit credentials and the personal connection alone', async () => {
  const updates = [];
  const data = { Deployment: { DeploymentType: 'ManagedRuntime', RuntimeConfig: { Name: 'ksxc' } },
    DeploymentState: { Ready: true, ObservedVersionId: 'v2', DesiredVersionId: 'v2' },
    Advanced: { KsxcAuthConfig: { Configured: true, WpsLinked: true, WpsReady: false, WpsToken: 'never-return' } } };
  const request = { client: { forAgent: () => ({ get: async () => ({ data }), update: async patch => updates.push(patch) }) },
    agentId: 'ar-test', clientToken: randomUUID(), expectedVersionId: 'v2' };
  assert.deepEqual(await manageCloudKsxcAuth(request), {
    auth: { configured: true }, versionId: 'v2', ready: true, wpsLinked: true, wpsReady: false,
  });
  await assert.rejects(manageCloudKsxcAuth({ ...request, credentials: { clear: true }, wpsLinked: false }), { code: 'KSXC_WPS_LINK_INVALID' });
  await manageCloudKsxcAuth({ ...request, wpsLinked: true });
  await manageCloudKsxcAuth({ ...request, wpsLinked: false });
  assert.deepEqual(updates, ['link', 'unlink'].map(Action => ({
    ExpectedVersionId: 'v2', ClientToken: request.clientToken, KsxcWpsLink: { Action },
  })));
  delete data.Advanced.KsxcAuthConfig.WpsLinked;
  await assert.rejects(manageCloudKsxcAuth({ ...request, wpsLinked: true }), { code: 'KSXC_WPS_LINK_UNAVAILABLE' });
});

test('the Studio Action client guides the user to WPS login when the current connection is missing', async () => {
  const client = createAgentEngineClient({
    configuration: { resolve: async () => ({ values: { cloudServerUrl: 'http://127.0.0.1:8789' } }) },
    fetchImpl: async () => Response.json({ Code: 409, Message: 'KSXC_WPS_CONNECTION_REQUIRED' }),
  });
  await assert.rejects(client.action('UpdateAgent', { KsxcWpsLink: { Action: 'link' } }),
    { code: 'KSXC_WPS_CONNECTION_REQUIRED', message: /登录 WPS 企业账号/ });
});

test('the shared WPS login flow accepts only the hosted approval response', async () => {
  const signal = new AbortController().signal;
  const host = {
    ksxcCloudLogin: async () => ({ Status: 'pending', LoginUrl: 'https://login.example/authorize', AttemptId: 'fixture' }),
    ksxcCloudLoginResult: async (id, requestSignal) => {
      assert.equal(id, 'fixture');
      assert.equal(requestSignal, signal);
      return { Status: 'connected', Account: 'display-name', AuthToken: 'never-return' };
    },
  };
  assert.deepEqual(await beginCloudWpsLogin(host), { id: 'fixture', url: 'https://login.example/authorize' });
  assert.deepEqual(await pollCloudWpsLogin(host, 'fixture', signal), { status: 'connected', connection: { connected: true, account: 'display-name' } });
  const invalidLoginUrl = new URL('https://login.example/');
  invalidLoginUrl.username = 'fixture-user';
  invalidLoginUrl.password = 'fixture-pass';
  await assert.rejects(beginCloudWpsLogin({
    ksxcCloudLogin: async () => ({ Status: 'pending', LoginUrl: invalidLoginUrl.href, AttemptId: 'fixture' }),
  }), /无效授权入口/);
});

test('KSXC inputs reject malformed credentials without echoing their value', () => {
  assert.throws(() => ksxcAuthPatch({ clear: true, baseUrl: 'https://new.example' }, true), { code: 'KSXC_AUTH_CLEAR_CONFLICT' });
  assert.throws(() => ksxcAuthPatch({ companyCode: 'other' }, false), { code: 'KSXC_AUTH_TOKEN_REQUIRED' });
  assert.throws(() => ksxcAuthEnvironment({ token: 'Ä' }), { code: 'KSXC_AUTH_TOKEN_REQUIRED' });
  assert.throws(() => ksxcAuthEnvironment({ token: 'a'.repeat(4097) }), { code: 'KSXC_AUTH_TOKEN_REQUIRED' });
  const gateway = new URL('https://gateway.example');
  gateway.username = 'fixture-user';
  gateway.password = 'fixture-pass';
  assert.throws(() => ksxcAuthEnvironment({ token: 'fixture', baseUrl: gateway.href }), { code: 'KSXC_BASE_URL_INVALID' });
  for (const baseUrl of ['https:gateway.example', 'http://gateway.example/path', 'http://gateway.example/?', 'https://gateway.example/#']) {
    assert.throws(() => ksxcAuthEnvironment({ token: 'fixture', baseUrl }), { code: 'KSXC_BASE_URL_INVALID' });
  }
  assert.throws(() => ksxcAuthEnvironment({ token: 'fixture', companyCode: '_invalid' }), { code: 'KSXC_COMPANY_CODE_INVALID' });
});

test('Studio credential fields preserve user-entered origins and company codes through create and edit', () => {
  const entered = { KSXC_AUTH_TOKEN: 'ksxc-fixture-credential', KSXC_BASE_URL: 'http://gateway.example:8080/', KSXC_COMPANY_CODE: 'Other.company_02' };
  let values = emptyKsxcCredentials();
  const fields = () => ksxcCredentialFields({
    h: (_tag, _props, ...children) => children, Field: (_props, child) => child, Input: props => props,
    values, onChange: next => { values = next; },
    placeholders: { baseUrl: 'https://old.example', companyCode: 'old-company' },
  });
  assert.deepEqual(fields().filter(field => field?.['aria-label']).map(field => field.value), ['', '', '']);
  assert.equal(fields()[0].type, 'password');
  for (const label of Object.keys(entered)) {
    const field = fields().find(input => input['aria-label'] === label);
    field.onChange({ target: { value: entered[label] } });
  }
  const expected = Object.entries(entered).map(([Key, Value]) => ({ Key, Value, IsSensitive: Key === 'KSXC_AUTH_TOKEN' }));
  assert.match(fields().flat().at(-1), /HTTP/);
  assert.deepEqual(ksxcAuthEnvironment(values), expected);
  assert.deepEqual(ksxcAuthPatch(values, true), { Upsert: expected });
  assert.deepEqual(ksxcAuthPatch({ baseUrl: 'https://new.example:9443' }, true),
    { Upsert: [{ Key: 'KSXC_BASE_URL', Value: 'https://new.example:9443', IsSensitive: false }] });
});
