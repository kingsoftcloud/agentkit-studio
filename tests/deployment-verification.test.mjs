import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDeploymentStore } from '../src/deployment-store.mjs';
import { createDeploymentVerification } from '../src/deployment-verification.mjs';
import { createDeploymentRoutes } from '../src/host/routes/deployments.mjs';
import { createControlPlaneDispatcher } from '../src/host/routes/dispatcher.mjs';
import { STUDIO_OPERATION_IDS } from '../src/contracts/operations.mjs';
import { createProductClient } from '../src/remote/control-client.mjs';
import { AgentEngineError } from '../src/server-client.mjs';
import { createRuntimeResponsesContract, runtimeResponse } from '../src/runtime-responses-contract.mjs';
import { DSH_MANIFEST_FORMAT } from '../src/managed-runtime-manifest.mjs';
import { sha256 } from '../src/portable-resources.mjs';

const buildId = `build_${'b'.repeat(20)}`;
const agentId = 'ar-verification-test';
const model = 'bound-model';
const environment = 'pre-online';
const token = 'runtime-token-for-test-only';
const input = 'Private validation input';
const output = 'Private expected answer';
const credential = 'test-access-secret';
const manifest = `name: Verification Fixture
framework: dsh-native
artifact_type: ManagedRuntime
runtime:
  name: dsh-native
  version: v1
model: ${model}
prompt: Verification Fixture
`;
const manifestSha256 = sha256(manifest);
const cloudContract = 'agentengine.studio-deployment-verification/v1';
const verificationId = 'f6adc9df-5358-45a9-8e6d-ac801e767939';
function cloudReceipt(extra = {}) {
  return { VerificationId: verificationId, InvocationId: `studio-verify-${verificationId}`, AgentId: agentId,
    RuntimeId: 'runtime-fixture', VersionId: 'platform-v1', ManifestSha256: manifestSha256, Environment: environment,
    By: 'fixture-operator', Status: 'passed', Current: true, CreatedAt: '2026-12-02T02:10:38.731Z', CompletedAt: '2026-12-02T02:10:39.203Z',
    RunId: `resp_${'a'.repeat(32)}_${'b'.repeat(32)}_${'c'.repeat(32)}`, SessionId: `verify-${verificationId}`, ...extra };
}

async function fixture(t, { cloudActions = false } = {}) {
  const storeDir = await mkdtemp(join(tmpdir(), 'studio-business-verification-'));
  t.after(() => rm(storeDir, { recursive: true, force: true }));
  const store = createDeploymentStore({ storeDir });
  const identity = { kind: 'subaccount', accountId: 'fixture-account', userUuid: 'fixture-operator' };
  const plan = { identity, buildId, revision: 4, environment, deploymentType: 'ManagedRuntime', runtime: 'dsh-native', runtimeVersion: 'v1',
    managedManifest: manifest, managedManifestSha256: manifestSha256, image: { image: 'fixture-image' } };
  const { record } = await store.create(plan, 'fixture-deployment');
  const deploymentId = record.id;
  await store.update(deploymentId, { state: 'READY', cloudAgentId: agentId });
  const cloud = { version: 'platform-v1', calls: [], ready: true, scopes: ['read-only', 'workspace-write'], reads: [], creates: [],
    receipts: [], listContract: cloudContract };
  const remote = () => ({ Basic: { Status: 'RUNNING', ReadyReplicas: 1, AgentId: agentId },
    DeploymentState: { Ready: cloud.ready, ObservedVersionId: cloud.version, DesiredVersionId: cloud.version },
    Deployment: { RuntimeConfig: { Name: 'dsh-native', Version: 'v1', ImageDigest: plan.image.image, ManifestFormat: DSH_MANIFEST_FORMAT,
      ManifestSha256: manifestSha256 }, ManagedRuntimeConfig: { Manifest: manifest } } });
  const start = () => {
    const privateStore = createDeploymentStore({ storeDir });
    return createDeploymentVerification({ store: privateStore, owned: async id => {
      const found = await privateStore.get(id);
      if (!found) throw Error('missing deployment');
      return found;
    }, detail: async () => remote(), client: { inspectIdentity: async () => cloud.actor || identity, ...(cloudActions ? {
      forAgent: id => ({ verifications: {
        list: async () => {
          cloud.reads.push(id);
          if (cloud.listError) throw cloud.listError;
          return { data: { Contract: cloud.listContract, Items: cloud.receipts } };
        },
        create: async payload => {
          cloud.creates.push([id, payload]);
          const receipt = cloud.nextReceipt || cloudReceipt();
          await cloud.onCreate?.();
          cloud.receipts.push(receipt);
          if (cloud.createError) throw cloud.createError;
          return { data: receipt };
        },
      } }),
    } : {}) },
    configuration: { resolve: async () => ({ values: { cloudSecretKey: credential } }) },
    agents: { connect: async () => ({ agent: { deployment: { id: cloud.boundDeployment || deploymentId, buildId, versionId: 'initial', model } },
      endpoint: 'https://agent.fixture', token, managedIdentity: { agentId, versionId: cloud.version, manifestSha256 }, allowedPermissionModes: cloud.scopes }) },
    fetchImpl: async (url, options) => {
      const data = JSON.parse(options.body);
      cloud.calls.push([url, options, data]);
      await cloud.onRun?.();
      if (cloud.transportLost) throw Error('private transport detail');
      const response = createRuntimeResponsesContract({ agentId, versionId: cloud.runtimeVersion || cloud.version,
        definitionId: manifestSha256, token, model }).parse(data);
      const reply = runtimeResponse(response, { output }, 'completed');
      if (cloud.hideAttempt) delete reply.metadata.studio_verification;
      if (cloud.postflightVersion) cloud.version = cloud.postflightVersion;
      return Response.json(reply);
    } });
  };
  const service = start();
  const routes = createDeploymentRoutes({ deployments: async () => ({
    verify: service.verify, verifications: service.list, cloudVerifications: service.cloudList,
  }) });
  const unusedDomain = () => { throw Error('unexpected Host domain'); };
  const domains = Object.fromEntries(STUDIO_OPERATION_IDS.map(operation => [operation.split('/')[0], unusedDomain]));
  const dispatch = createControlPlaneDispatcher({ bridge: {}, routes: { ...domains, deployments: routes } });
  const client = createProductClient({ rpc: { call: (_channel, action, payload, signal) => dispatch(action, payload, signal) } },
    { window: { location: { hash: '' } } });
  const request = { deploymentId, buildId, deploymentVersion: 'initial', idempotencyKey: 'verification-request-1', input, expectedOutput: `  ${output}\n` };
  return { store, storeDir, cloud, start, client, request };
}

test('negotiated business verification sends the exact platform revision and projects authoritative history', async t => {
  const f = await fixture(t, { cloudActions: true });
  const receipt = await f.client.verifyDeployment(f.request);
  const [agent, command] = f.cloud.creates[0];
  assert.deepEqual(f.cloud.reads, [agentId]);
  assert.equal(agent, agentId);
  assert.match(command.ClientToken, /^verify_[a-f0-9]{32}$/);
  assert.deepEqual(command, { ClientToken: command.ClientToken, VersionId: 'platform-v1', ManifestSha256: manifestSha256,
    Input: input, ExpectedOutput: output });
  assert.equal(f.cloud.calls.length, 0);
  assert.equal(receipt.id, verificationId);
  assert.equal(receipt.buildId, buildId);
  assert.equal(receipt.deploymentVersion, 'initial');
  assert.equal(receipt.current, true);
  assert.equal(receipt.status, 'passed');
  assert.equal(receipt.source, 'cloud');
  assert.equal(receipt.environment, environment);
  assert.deepEqual(await f.start().verify(f.request), receipt);
  assert.equal(f.cloud.creates.length, 1);
  await assert.rejects(() => f.start().verify({ ...f.request, input: 'different' }), { code: 'DEPLOYMENT_VERIFICATION_CONFLICT' });
  assert.deepEqual(await f.client.deploymentVerifications(f.request.deploymentId), { items: [receipt], cloudAvailable: true });
  const files = (await readdir(f.storeDir)).filter(name => name.includes('.verify_'));
  const disk = (await Promise.all(files.map(name => readFile(join(f.storeDir, name), 'utf8')))).join('\n');
  for (const privateValue of [input, output, token, credential]) assert.equal(disk.includes(privateValue), false);
});

test('an ambiguous cloud submission never replays locally and reconciles through the cloud-only Agent history', async t => {
  const f = await fixture(t, { cloudActions: true });
  f.cloud.createError = new AgentEngineError('SERVER_UNAVAILABLE', 'lost reply');
  const result = await f.client.verifyDeployment(f.request);
  assert.equal(result.status, 'unconfirmed');
  assert.equal(result.source, 'cloud');
  assert.equal(result.current, false);
  assert.equal(result.runId, undefined);
  f.cloud.listError = new AgentEngineError('SERVER_ACTION_NOT_REGISTERED', 'route unavailable');
  assert.equal((await f.start().verify(f.request)).status, 'unconfirmed');
  assert.equal(f.cloud.creates.length, 1);
  assert.equal(f.cloud.calls.length, 0);

  f.cloud.listError = null;
  f.cloud.receipts.push(cloudReceipt({ AgentId: 'ar-other' }), cloudReceipt({ SessionId: 'unproved-session' }));
  const history = await f.client.cloudDeploymentVerifications(agentId);
  assert.equal(history.cloudAvailable, true);
  assert.deepEqual(history.items.map(item => item.id), [verificationId]);
  assert.equal(history.items[0].deploymentId, undefined);
  assert.equal(history.items[0].buildId, undefined);
  assert.equal(history.items[0].current, true);
  assert.equal(history.items[0].status, 'passed');
  assert.equal((await f.client.deploymentVerifications(f.request.deploymentId)).items[0].id, verificationId);
});

test('business verification uses legacy Runtime only on an explicitly unavailable contract', async t => {
  const f = await fixture(t, { cloudActions: true });
  f.cloud.listError = new AgentEngineError('SERVER_UNAVAILABLE', 'read timed out');
  await assert.rejects(() => f.client.verifyDeployment(f.request), { code: 'SERVER_UNAVAILABLE' });
  f.cloud.listError = null;
  f.cloud.listContract = 'agentengine.unrelated/v1';
  await assert.rejects(() => f.client.verifyDeployment(f.request), { code: 'DEPLOYMENT_VERIFICATION_CLOUD_UNAVAILABLE' });
  assert.equal(f.cloud.calls.length, 0);
  assert.equal(f.cloud.creates.length, 0);

  f.cloud.listError = new AgentEngineError('SERVER_ACTION_NOT_REGISTERED', 'route unavailable');
  assert.equal((await f.client.verifyDeployment(f.request)).status, 'passed');
  assert.equal(f.cloud.calls.length, 1);
  f.cloud.listError = null;
  f.cloud.listContract = cloudContract;
  assert.equal((await f.start().verify(f.request)).status, 'passed');
  assert.equal(f.cloud.creates.length, 0);
  assert.equal(f.cloud.calls.length, 1);

  f.cloud.listError = new AgentEngineError('SERVER_ACTION_FAILED', 'forbidden', { status: 403 });
  const localHistory = await f.client.deploymentVerifications(f.request.deploymentId);
  assert.equal(localHistory.cloudUnavailable, true);
  assert.deepEqual(localHistory.items.map(item => item.status), ['passed']);
  await assert.rejects(() => f.start().verify({ ...f.request, idempotencyKey: 'verification-request-2' }), { status: 403 });
  assert.equal(f.cloud.calls.length, 1);
  assert.equal(f.cloud.creates.length, 0);
});

test('a definitive Server target rejection requires refresh and cannot replay on legacy Runtime', async t => {
  const f = await fixture(t, { cloudActions: true });
  f.cloud.onCreate = () => {
    throw new AgentEngineError('DEPLOYMENT_VERIFICATION_TARGET_CHANGED', 'private upstream detail',
      { status: 409, action: 'CreateDeploymentVerification' });
  };
  const expected = { code: 'DEPLOYMENT_VERIFICATION_TARGET_CHANGED', message: '目标部署版本已变化，请刷新后重新验证' };
  await assert.rejects(() => f.client.verifyDeployment(f.request), expected);
  f.cloud.listError = new AgentEngineError('SERVER_ACTION_NOT_REGISTERED', 'route unavailable');
  await assert.rejects(() => f.start().verify(f.request), expected);
  assert.equal(f.cloud.creates.length, 1);
  assert.equal(f.cloud.calls.length, 0);
  assert.equal(f.cloud.receipts.length, 0);
});

test('cloud verification requires matching caller and environment and checks current against the latest local target', async t => {
  const f = await fixture(t, { cloudActions: true });
  f.cloud.nextReceipt = cloudReceipt({ By: 'different-operator' });
  assert.equal((await f.start().verify(f.request)).status, 'unconfirmed');
  f.cloud.nextReceipt = cloudReceipt({ Environment: 'online' });
  assert.equal((await f.start().verify({ ...f.request, idempotencyKey: 'verification-request-2' })).status, 'unconfirmed');
  f.cloud.nextReceipt = cloudReceipt();
  f.cloud.onCreate = () => { f.cloud.version = 'platform-v2'; };
  const former = await f.start().verify({ ...f.request, idempotencyKey: 'verification-request-3' });
  assert.equal(former.status, 'passed');
  assert.equal(former.current, false);
  assert.equal(former.versionId, 'platform-v1');
  assert.equal(f.cloud.creates.length, 3);
  assert.equal(f.cloud.calls.length, 0);
});

test('business verification only passes a deterministic assertion on an exact deployment and stores evidence without text', async t => {
  const f = await fixture(t);
  const receipt = await f.client.verifyDeployment(f.request);
  assert.equal(receipt.status, 'passed');
  assert.equal(receipt.current, true);
  assert.equal(receipt.versionId, 'platform-v1');
  assert.equal(receipt.manifestSha256, manifestSha256);
  assert.equal(receipt.revision, 4);
  assert.equal(receipt.environment, environment);
  assert.match(receipt.runId, /^resp_/);
  assert.match(receipt.sessionId, /^conv_/);
  assert.deepEqual((await f.client.deploymentVerifications(f.request.deploymentId)).items, [receipt]);
  const [[url, options, payload]] = f.cloud.calls;
  assert.equal(url, 'https://agent.fixture/v1/responses');
  assert.equal(options.headers.Authorization, `Bearer ${token}`);
  assert.equal(options.headers['x-agentkit-permission-mode'], 'read-only');
  assert.equal(options.headers['x-agentengine-target-version-id'], 'platform-v1');
  assert.equal(options.headers['x-agentengine-manifest-sha256'], manifestSha256);
  assert.deepEqual(payload, { input, model, stream: false, session_id: receipt.invocationId, request_id: receipt.invocationId,
    metadata: { studio_verification: receipt.id } });
  const failed = await f.client.verifyDeployment({ ...f.request, idempotencyKey: 'verification-request-2', expectedOutput: 'different' });
  assert.equal(failed.status, 'failed');
  assert.notEqual(failed.runId, receipt.runId);
  assert.notEqual(failed.sessionId, receipt.sessionId);

  const files = (await readdir(f.storeDir)).filter(name => name.includes('.verify_'));
  assert.equal(files.length, 4);
  const disk = (await Promise.all(files.map(name => readFile(join(f.storeDir, name), 'utf8')))).join('\n');
  for (const secret of [input, output, token, credential]) {
    assert.equal(disk.includes(secret), false);
    assert.equal(JSON.stringify(receipt).includes(secret), false);
  }
  assert.equal(receipt.by, 'fixture-operator');
  assert.equal('fingerprint' in receipt, false);
  assert.equal(receipt.deploymentVersion, 'initial');
  f.cloud.version = 'platform-v2';
  const history = (await f.client.deploymentVerifications(f.request.deploymentId)).items;
  assert.equal(history.length, 2);
  assert.ok(history.every(item => !item.current));
});

test('business verification never passes a version race, missing attempt identity, or unconfirmed transport', async t => {
  const f = await fixture(t);
  f.cloud.runtimeVersion = 'wrong-runtime';
  const mismatch = await f.client.verifyDeployment(f.request);
  assert.equal(mismatch.status, 'unconfirmed');
  assert.equal(mismatch.runId, undefined);
  f.cloud.runtimeVersion = undefined;
  f.cloud.hideAttempt = true;
  const missing = await f.client.verifyDeployment({ ...f.request, idempotencyKey: 'verification-request-2' });
  assert.equal(missing.status, 'unconfirmed');
  assert.equal(missing.runId, undefined);
  f.cloud.hideAttempt = false;
  f.cloud.postflightVersion = 'platform-v2';
  const changed = await f.client.verifyDeployment({ ...f.request, idempotencyKey: 'verification-request-3' });
  assert.equal(changed.status, 'unconfirmed');
  assert.equal(changed.current, false);
  assert.match(changed.runId, /^resp_/);
  f.cloud.transportLost = true;
  const lost = { ...f.request, idempotencyKey: 'verification-request-4' };
  assert.equal((await f.client.verifyDeployment(lost)).status, 'unconfirmed');
  assert.equal((await f.start().verify(lost)).status, 'unconfirmed');
  assert.equal(f.cloud.calls.length, 4);
  const { items } = await f.start().list(f.request.deploymentId);
  assert.equal(items.length, 4);
  assert.deepEqual(items.filter(item => item.current).map(item => item.versionId), ['platform-v2']);
});

test('verification intent admits one dispatch from independent hosts and a cold retry reads the same result', async t => {
  const f = await fixture(t);
  const reachedRun = Promise.withResolvers();
  const finishRun = Promise.withResolvers();
  f.cloud.onRun = async () => { reachedRun.resolve(); await finishRun.promise; };
  const first = f.start().verify(f.request);
  const second = f.start().verify(f.request);
  try {
    await reachedRun.promise;
    assert.equal((await Promise.race([first, second])).status, 'pending');
    assert.equal((await f.start().verify(f.request)).status, 'pending');
  } finally { finishRun.resolve(); }
  const outcomes = await Promise.all([first, second]);
  const passed = outcomes.find(record => record.status === 'passed');
  assert.deepEqual(await f.start().verify(f.request), passed);
  await assert.rejects(f.start().verify({ ...f.request, input: 'changed' }), { code: 'DEPLOYMENT_VERIFICATION_CONFLICT' });
  assert.equal(f.cloud.calls.length, 1);
});

test('fresh attempts stop before network on wrong build, caller, receipt, or execution policy', async t => {
  const f = await fixture(t);
  const service = f.start();
  await assert.rejects(service.verify({ ...f.request, buildId: `build_${'a'.repeat(20)}` }), { code: 'DEPLOYMENT_VERIFICATION_TARGET_UNAVAILABLE' });
  await assert.rejects(service.verify({ ...f.request, deploymentVersion: `upd_${'c'.repeat(32)}` }), { code: 'DEPLOYMENT_VERIFICATION_TARGET_UNAVAILABLE' });
  f.cloud.actor = { kind: 'subaccount', accountId: 'other', userUuid: 'other' };
  await assert.rejects(service.verify(f.request), { code: 'CLOUD_SUBACCOUNT_REQUIRED' });
  f.cloud.actor = undefined;
  f.cloud.boundDeployment = 'foreign-deployment';
  await assert.rejects(service.verify(f.request), { code: 'DEPLOYMENT_VERIFICATION_TARGET_UNAVAILABLE' });
  f.cloud.boundDeployment = undefined;
  f.cloud.scopes = ['workspace-write'];
  await assert.rejects(service.verify(f.request), { code: 'DEPLOYMENT_VERIFICATION_TARGET_UNAVAILABLE' });
  assert.deepEqual(f.cloud.calls, []);
  assert.deepEqual((await service.list(f.request.deploymentId)).items, []);
});
