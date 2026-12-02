import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStudioBuild } from '../src/studio-build.mjs';
import { createAgentStore } from '../src/agent-store.mjs';
import { createPortableBundles, verifyPortableBundle } from '../src/portable-bundle.mjs';
import { createOperationManager } from '../src/studio-operations.mjs';
import { createStudioDeployments } from '../src/studio-deployments.mjs';
import { createStudioRoutes } from '../src/host/routes/index.mjs';
import { createAgentRoutes } from '../src/host/routes/agents.mjs';
import { createDeploymentStore } from '../src/deployment-store.mjs';
import { resolveDeploymentCredentials } from '../src/deployment-credentials.mjs';
import { createDeploymentConversation } from '../src/deployment-conversation.mjs';
import { AgentEngineError } from '../src/server-client.mjs';
import { CLOUD_PROVIDER } from '../src/deployment-agents.mjs';
import { sha256 } from '../src/portable-resources.mjs';
import { createRuntimeResponsesContract } from '../src/runtime-responses-contract.mjs';
import { createRuntimeResponsesStream } from '../src/runtime-responses-stream.mjs';
import { modelCredentialName } from '../src/client/dsh/model-bridge.mjs';
import { createLocalMcpStore } from '../src/local-mcp-store.mjs';
import { createLocalResourceAdapters } from '../src/local-resource-adapters.mjs';
import { createSkillDiscovery } from '../src/skill-discovery.mjs';
import { parseManagedRuntimeManifest } from '../src/managed-runtime-manifest.mjs';
import { managedResourceBindings } from '../src/managed-resource-contract.mjs';
import { createMcpLoopbackService } from './fixtures/mcp-loopback-service.mjs';
import { exportReleaseDefinition } from '../src/agent-draft-recovery.mjs';

async function fixture(t, { runtime = 'harness', deploymentType = 'Container', versionedManaged = false, credentialName = 'MODEL_KEY', bindings: bindingOverrides = {}, systemPrompt = 'You are a helpful assistant.', createError, responseLost = false, health = true, gatewayHealth = false, authReady = true, initialStatus = 'RUNNING', uploadDelayMs = 0, customMcp } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'studio-deploy-')); t.after(() => rm(root, { force: true, recursive: true }));
  const agentId = 'ar-local-1234567890abcdef', cloudAgentId = 'ar-cloud-test';
  const values = { cloudServerUrl: 'https://aicp.api.ksyun.com', cloudRegion: 'pre-online', cloudAccessKey: 'test-ak', cloudSecretKey: 'test-sk', cloudBucket: deploymentType === 'ManagedRuntime' ? '' : 'private-test' };
  const configuration = { resolve: async () => ({ values }) };
  const profile = { id: 'model', provider: 'ksyun', modelName: 'bound-model', baseUrl: 'https://model.example/v1', credentialName, apiKey: 'model-private' };
  const mcp = { resourceId: 'search', endpoint: 'https://search.example/mcp', apiKey: 'search-private' };
  const models = { profile: async () => profile };
  const build = createStudioBuild({ storeDir: root }), bindings = { modelProfileId: 'model', mcpServers: ['search'], ...bindingOverrides };
  let adapters = { describeMcp: async () => mcp }, credentials;
  if (customMcp) {
    const resourceStore = createLocalMcpStore({ storeDir: join(root, 'mcps') });
    const record = await resourceStore.create({ server: { name: 'custom-header-mcp', endpointUrl: customMcp.endpoint,
      envRefs: { 'X-Service-Token': 'env://team/services.mcp' } } });
    const skillDiscovery = createSkillDiscovery({ storeDir: join(root, 'skills') }), skillSource = join(root, 'source');
    await mkdir(skillSource);
    await writeFile(join(skillSource, 'SKILL.md'), '---\nname: demo-skill\ndescription: Deployment fixture\n---\nDemo\n');
    const scan = await skillDiscovery.discover([skillSource]);
    const skill = await skillDiscovery.commitDiscovered(scan.inspectionToken, scan.candidates[0].candidateId);
    bindings.mcpServers = [record.resourceId];
    bindings.skills = [skill.resourceId];
    credentials = { resolve: async name => name === 'team/services.mcp' ? { value: customMcp.value } : null };
    adapters = createLocalResourceAdapters({ resourceStore, skillDiscovery, credentials });
    t.after(() => adapters.close());
  }
  const built = await build.build({ agentId, revision: 2, metadata: { id: agentId, name: 'Agent', local: true, revision: 2 }, spec: { runtime: { type: runtime }, instructions: { system: systemPrompt }, bindings }, bindings });
  const portableBundles = createPortableBundles({ storeDir: root, build, models, adapters, configuration });
  const ksxc = runtime === 'ksxc';
  const release = { id: '0.0.1-test', version: '0.0.1-test', label: 'Test', channel: 'preview', enabled: true, runtimeIdentity: true, image: `hub-vpc-cn-beijing-6.kce.ksyun.com/test/runtime@sha256:${'a'.repeat(64)}`,
    platform: 'linux/amd64', port: 8080, runtimes: ksxc ? ['ksxc'] : ['harness', 'dsh-native', 'codex'], bundleFormat: ksxc ? 'agentengine.dsh-manifest/v1' : 'agentkit.portable-bundle/v1', minimumStudioVersion: '0.0.1', notices: ['Preview'] };
  const calls = [], remote = {}, key = 'platform-private-runtime-token', access = { ready: authReady, error: 'UNAUTHORIZED' };
  const control = { failNextDetail: null, managedLifecycleEnabled: versionedManaged || ksxc };
  let deleted = false;
  const setManagedReceipt = (config, version) => {
    const Manifest = '# normalized by platform fixture\n' + config.Manifest;
    const binding = control.echoAuthoringBinding && config.AuthoringBuildId ? {
      AuthoringBuildId: config.AuthoringBuildId, AuthoringDefinitionSha256: config.AuthoringDefinitionSha256,
    } : {};
    Object.assign(remote.Deployment, { ManagedRuntimeConfig: { Manifest, ...binding }, RuntimeConfig: { ...remote.Deployment.RuntimeConfig,
      Name: config.RuntimeName, Version: config.RuntimeVersion, ImageDigest: release.image,
      ManifestFormat: 'agentengine.dsh-manifest/v1', ManifestSha256: sha256(Manifest),
    } });
    remote.DeploymentState = { Ready: true, ObservedVersionId: version, DesiredVersionId: version };
  };
  const client = {
    inspectIdentity: async () => ({ kind: 'subaccount', accountId: deploymentType === 'ManagedRuntime' ? '123' : 'owner', userUuid: 'actor', userName: 'operator' }),
    getBootstrapConfig: async ({ runtime: framework } = {}) => ({ data: { Product: 'agentkit-studio', ClientType: 'studio', Region: 'cn-beijing-6', Environment: 'pre-online', Framework: framework,
      Capabilities: { ContainerStorage: { Contract: 'agentengine.container-storage/v1',
        Frameworks: ['harness', 'codex', ...(framework === 'ksxc' && control.managedLifecycleEnabled ? ['ksxc'] : [])],
        MinSizeGi: 20, MaxSizeGi: 500, MaxReplicas: 1, PaymentType: 'Daily' } }, Configs: { 'studio.runtime.images.v1': {
      format: 'agentkit.runtime-images/v1', environment: 'pre-online', region: 'cn-beijing-6', defaultReleaseId: release.id, releases: [release],
    } } } }),
    createAgent: async payload => {
      calls.push(['create', payload]);
      if (createError && !responseLost) throw createError;
      const managed = payload.DeploymentType === 'ManagedRuntime';
      Object.assign(remote, { Basic: { AgentId: cloudAgentId, Name: payload.Name, Status: initialStatus, ReadyReplicas: initialStatus === 'RUNNING' ? 1 : 0 },
        Deployment: managed
          ? { DeploymentType: 'ManagedRuntime', ArtifactPath: payload.ManagedRuntimeConfig && release.image, RuntimeConfig: { Name: payload.ManagedRuntimeConfig.RuntimeName, Version: payload.ManagedRuntimeConfig.RuntimeVersion, ...(payload.ManagedRuntimeConfig.StudioBundleArtifact ? { StudioBundleArtifact: { SHA256: payload.ManagedRuntimeConfig.StudioBundleArtifact.SHA256 } } : {}) }, Storage: payload.Storage }
          : { DeploymentType: 'Container', ArtifactPath: payload.ContainerConfig.ImageAddr, Storage: payload.Storage }, Advanced: { EnvironmentVariables: payload.Advanced.EnvironmentVariables },
        Network: { PublicEndpoint: `https://${cloudAgentId}.agent-pre.kspmas.ksyun.com` }, QuickAccess: { ApiKey: key } });
      if (managed && (ksxc || versionedManaged)) setManagedReceipt(payload.ManagedRuntimeConfig, 'v1');
      if (createError) throw createError;
      return { data: { AgentId: cloudAgentId } };
    },
    findByName: async () => ({ data: { Agents: remote.Basic ? [remote] : [] } }),
    forAgent: id => {
      assert.equal(id, cloudAgentId);
      return {
        get: async () => {
          if (control.failNextDetail) { const error = control.failNextDetail; control.failNextDetail = null; throw error; }
          if (deleted) throw Object.assign(Error('missing'), { status: 404 });
          return { data: remote };
        },
        getReleaseHead: async () => {
          if (control.releaseError) throw control.releaseError;
          if (control.releaseHead === undefined) throw new AgentEngineError('SERVER_ACTION_NOT_REGISTERED', 'missing release head');
          return { data: control.releaseHead };
        },
        listReleases: async () => { throw new AgentEngineError('SERVER_ACTION_NOT_REGISTERED', 'missing release history'); },
        update: async patch => {
          calls.push(['update', patch]);
          if (access.updateError && !access.responseLost) throw access.updateError;
          if (patch.DeploymentType === 'ManagedRuntime') {
            const previous = remote.DeploymentState.ObservedVersionId;
            assert.equal(patch.ExpectedVersionId, previous);
            const target = 'v' + (Number(previous.slice(1)) + 1);
            setManagedReceipt(patch.ManagedRuntimeConfig, target);
            if (control.deferManagedReady) Object.assign(remote.DeploymentState, { Ready: false, ObservedVersionId: previous });
            if (access.updateError) throw access.updateError;
            return { data: { TargetVersionId: target } };
          }
          if (patch.ContainerConfig) remote.Deployment.ArtifactPath = patch.ContainerConfig.ImageAddr;
          const change = patch.EnvironmentVariablePatch;
          remote.Advanced.EnvironmentVariables = remote.Advanced.EnvironmentVariables.filter(row => !(change.Delete || []).includes(row.Key) && !change.Upsert.some(item => item.Key === row.Key));
          remote.Advanced.EnvironmentVariables.push(...change.Upsert.map(row => ({ ...row, Value: row.IsSensitive ? '********' : row.Value })));
          assert.equal(change.Upsert.find(row => row.Key === 'AGENTKIT_RUNTIME_TOKEN').Value, key);
          if (access.updateError) throw access.updateError;
          return { data: {} };
        },
        remove: async () => { calls.push(['delete']); deleted = true; return { data: { deleted: true } }; },
        logs: async () => ({ data: { Logs: [{ Content: `API ${key}, Authorization: Bearer private-token\ndsh web: http://127.0.0.1:34567/?token=private-launch-token\nhttps://example.test/?api_key=private-query&ok=1` }], Total: 1 } }),
      };
    },
  };
  const options = { storeDir: join(root, 'deployments'), build, portableBundles, models, adapters, credentials, configuration, client,
    operations: createOperationManager({ storeDir: join(root, 'operations') }),
    storageFactory: () => ({ upload: async (zip, reference) => {
      calls.push(['upload', reference]);
      if (uploadDelayMs) await new Promise(resolve => setTimeout(resolve, uploadDelayMs));
      return reference;
    } }),
    fetchImpl: async (url, init) => {
      calls.push(['health', String(url)]); assert.equal(init.headers.Authorization || init.headers.authorization, `Bearer ${key}`);
      if (String(url).endsWith('/v1/agentkit/runtime')) return Response.json(access.runtimeIdentity || {
        format: 'agentkit.runtime-identity/v1', status: 'ready', agentId, buildId: built.id,
        bundleSha256: remote.Advanced?.EnvironmentVariables?.find(item => item.Key === 'AGENTKIT_BUNDLE_SHA256')?.Value,
        deploymentVersion: 'initial', capabilities: [],
      });
      if (String(url).endsWith('/v1/responses')) {
        assert.deepEqual(JSON.parse(init.body), { input: '' });
        return Response.json({ error: { code: access.ready ? 'RESPONSES_SINGLE_USER_MESSAGE_REQUIRED' : access.error } }, { status: access.ready ? 400 : 401 });
      }
      return Response.json({ status: health ? gatewayHealth ? 'ok' : 'ready' : 'starting' });
    },
  };
  const service = createStudioDeployments(options);
  const input = { agentId, buildId: built.id, ...(deploymentType !== 'Container' ? { deploymentType } : {}), resources: { cpu: 2, memoryGiB: 8 } };
  const preview = await service.prepare(input);
  const request = { ...input, bundleId: preview.bundleId, ...(deploymentType === 'ManagedRuntime' ? { bundleUploadId: preview.bundleUploadId } : {}), releaseId: preview.releaseId, previewId: preview.previewId, idempotencyKey: 'request-test-123456' };
  async function settled() {
    const deadline = performance.now() + 10_000;
    let records = [];
    do {
      records = await options.operations.list();
      if (records.length && records.every(row => ['succeeded', 'failed'].includes(row.status))) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    } while (performance.now() < deadline);
    assert.fail(`deployment operation did not settle: ${JSON.stringify(records.map(({ id, status, result }) => ({ id, status, result })))}`);
  }
  return { root, service, options, input, preview, request, calls, remote, profile, mcp, values, settled, release, access, control };
}

test('formal candidate confirmation is scoped, independent and idempotent across a new Host', async t => {
  const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime', versionedManaged: true });
  f.control.echoAuthoringBinding = true;
  const baseline = await f.service.create(f.request);
  await f.settled();
  const { cloudAgentId: logical } = await f.service.get(baseline.id);
  const target = { AgentId: logical, RuntimeId: 'runtime-stable', VersionId: 'v1',
    ManifestSha256: f.remote.Deployment.RuntimeConfig.ManifestSha256 };
  const effective = { ReleaseId: 'rel-stable', Generation: 1, Status: 'applied', CreatedAt: '2026-12-01T02:00:00Z',
    AppliedAt: '2026-12-01T02:01:00Z', Candidate: target, Targets: [{ ...target, Weight: 100 }] };
  let history = { Contract: 'agentengine.studio-release-history/v1', AgentId: logical, AccountId: '123', Environment: 'pre-online',
    Generation: 1, EffectiveReleaseId: effective.ReleaseId, PendingReleaseId: null, RouteSubmissionEnabled: false, Releases: [effective] };
  const candidate = 'ar-cloud-distinct-candidate';
  const candidateCreates = [];
  const client = { ...f.options.client, forAgent: id => id === candidate
    ? { get: async () => ({ data: { ...f.remote, Basic: { ...f.remote.Basic, AgentId: candidate, Name: candidateCreates[0]?.Name } } }) }
    : { ...f.options.client.forAgent(id), listReleases: async () => ({ data: history }) },
    createAgent: async payload => { candidateCreates.push(payload); return { data: { AgentId: candidate } }; } };
  const options = { ...f.options, client };
  const first = createStudioDeployments(options);
  const input = { ...f.input, formalReleaseLogicalAgentId: logical };
  await assert.rejects(first.prepare(input), { code: 'DEPLOYMENT_CANDIDATE_ROUTE_UNAVAILABLE' });
  await assert.rejects(first.prepare({ ...input, formalReleaseLogicalAgentId: 'ar-foreign' }), { code: 'DEPLOYMENT_CANDIDATE_SCOPE_CHANGED' });
  history = { ...history, RouteSubmissionEnabled: true };
  const check = async service => {
    const next = await service.prepare(input);
    assert.equal(next.formalReleaseLogicalAgentId, logical);
    assert.equal(next.formalReleaseBaseId, effective.ReleaseId);
    return { ...input, previewId: next.previewId, releaseId: next.releaseId,
      bundleId: next.bundleId, bundleUploadId: next.bundleUploadId };
  };
  const confirmed = await check(first);
  const advanced = { ...effective, ReleaseId: 'rel-later', Generation: 2 };
  history = { ...history, Generation: 2, EffectiveReleaseId: advanced.ReleaseId, Releases: [advanced, effective] };
  await assert.rejects(first.create({ ...confirmed, idempotencyKey: 'candidate-check-stale' }), { code: 'DEPLOYMENT_PREVIEW_STALE' });
  history = { ...history, Generation: 1, EffectiveReleaseId: effective.ReleaseId, Releases: [effective] };
  const created = await first.create({ ...confirmed, idempotencyKey: 'candidate-request-first' });
  await f.settled();
  const restarted = createStudioDeployments(options);
  const repeated = await restarted.create({ ...await check(restarted), idempotencyKey: 'candidate-request-second' });
  assert.equal(repeated.id, created.id);
  assert.equal((await restarted.get(created.id)).formalReleaseLogicalAgentId, logical);
  assert.equal((await restarted.get(created.id)).cloudAgentId, candidate);
  await assert.rejects(restarted.prepareUpdate({ deploymentId: created.id, buildId: f.input.buildId }),
    { code: 'DEPLOYMENT_CANDIDATE_IMMUTABLE' });
  assert.equal((await restarted.get(baseline.id)).cloudAgentId, logical);
  assert.equal(candidateCreates.length, 1);
  assert.equal(f.calls.some(([action]) => action === 'update'), false);
});

for (const createClaimWon of [false, true]) test(`formal candidate retry preserves its Build and ${createClaimWon ? 'rejects a competing create claim' : 'fences the prior runner'}`, async t => {
  const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime', versionedManaged: true });
  f.control.echoAuthoringBinding = true;
  const baseline = await f.service.create(f.request);
  await f.settled();
  const { cloudAgentId: logical } = await f.service.get(baseline.id);
  const target = { AgentId: logical, RuntimeId: 'runtime-stable', VersionId: 'v1',
    ManifestSha256: f.remote.Deployment.RuntimeConfig.ManifestSha256 };
  const effective = { ReleaseId: 'rel-stable', Generation: 1, Status: 'applied', CreatedAt: '2026-12-01T02:00:00Z',
    AppliedAt: '2026-12-01T02:01:00Z', Candidate: target, Targets: [{ ...target, Weight: 100 }] };
  const history = { Contract: 'agentengine.studio-release-history/v1', AgentId: logical, AccountId: '123', Environment: 'pre-online',
    Generation: 1, EffectiveReleaseId: effective.ReleaseId, PendingReleaseId: null, RouteSubmissionEnabled: true, Releases: [effective] };
  const candidate = 'ar-cloud-retry-candidate';
  const candidateCreates = [], jobs = new Map();
  let identityLost = false;
  const client = { ...f.options.client,
    inspectIdentity: () => identityLost ? Promise.resolve({ kind: 'main-account' }) : f.options.client.inspectIdentity(),
    forAgent: id => id === candidate ? { get: async () => ({ data: { ...f.remote,
      Basic: { ...f.remote.Basic, AgentId: candidate, Name: candidateCreates[0]?.Name } } }) }
      : { ...f.options.client.forAgent(id), listReleases: async () => ({ data: history }) },
    createAgent: async payload => { candidateCreates.push(payload); return { data: { AgentId: candidate } }; },
  };
  let queued, finishAdmission;
  const firstAdmission = new Promise(resolve => { queued = resolve; });
  const pauseAdmission = new Promise(resolve => { finishAdmission = resolve; });
  const options = { ...f.options, client, operations: { ready: Promise.resolve(), list: async () => [], async submit(job) {
    jobs.set(job.metadata.deploymentId, job);
    if (jobs.size === 1) { queued(job.metadata.deploymentId); await pauseAdmission; }
  } } };
  const service = createStudioDeployments(options);
  const input = { ...f.input, formalReleaseLogicalAgentId: logical };
  const confirm = async (selected, host = service) => {
    const preview = await host.prepare(selected);
    return { ...selected, previewId: preview.previewId, releaseId: preview.releaseId, bundleId: preview.bundleId, bundleUploadId: preview.bundleUploadId };
  };
  const initialCreate = service.create(await confirm(input));
  const initialId = await firstAdmission;
  try { assert.equal((await service.refresh(initialId)).state, 'PREPARED'); }
  finally { finishAdmission(); }
  const initial = await initialCreate;
  identityLost = true;
  await assert.rejects(jobs.get(initial.id).runner(), { code: 'CLOUD_SUBACCOUNT_REQUIRED' });
  identityLost = false;
  assert.deepEqual([initial.formalCandidateAttempt, (await service.get(initial.id)).state, (await service.get(initial.id)).canRetryBeforeCreate], [0, 'FAILED', true]);
  assert.equal((await service.workbenchReceipts()).find(record => record.id === initial.id)?.canRetryBeforeCreate, true);
  assert.equal(candidateCreates.length, 0);
  const retry = { ...input, retryDeploymentId: initial.id };
  const retryRequest = await confirm(retry);
  assert.equal((await service.prepare(retry)).retryDeploymentId, initial.id);
  const store = createDeploymentStore({ storeDir: join(f.root, 'deployments') });
  if (createClaimWon) {
    assert.equal(await store.claim(initial.id, 'create'), true);
    await assert.rejects(service.create(retryRequest), { code: 'DEPLOYMENT_CANDIDATE_RETRY_UNAVAILABLE' });
    assert.equal((await service.get(initial.id)).canRetryBeforeCreate, undefined);
    await store.update(initial.id, { state: 'CREATE_UNKNOWN' });
    await assert.rejects(service.prepare(retry), { code: 'DEPLOYMENT_CANDIDATE_RETRY_UNAVAILABLE' });
    assert.equal(jobs.size, 1);
    assert.equal(candidateCreates.length, 0);
    return;
  }
  const next = await service.create(retryRequest);
  assert.deepEqual([next.formalCandidateAttempt, next.retryDeploymentId, next.buildId, next.formalReleaseBaseId], [1, initial.id, input.buildId, effective.ReleaseId]);
  assert.notEqual(next.id, initial.id);
  assert.equal(await store.claim(initial.id, 'create'), false);
  assert.equal(candidateCreates.length, 0);
  await jobs.get(next.id).runner();
  const restarted = createStudioDeployments(options);
  const replacement = await restarted.create(await confirm(retry, restarted));
  assert.equal(replacement.id, next.id);
  assert.equal(replacement.cloudAgentId, candidate);
  assert.equal(candidateCreates.length, 1);
  assert.equal((await restarted.get(initial.id)).state, 'FAILED');
  await store.update(next.id, { state: 'FAILED' });
  await assert.rejects(restarted.prepare({ ...input, retryDeploymentId: next.id }), { code: 'DEPLOYMENT_CANDIDATE_RETRY_UNAVAILABLE' });
});

test('rollback pins the original Build, image and platform manifest when creating a replacement', async t => {
  const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime', versionedManaged: true });
  f.control.echoAuthoringBinding = true;
  const baseline = await f.service.create(f.request);
  await f.settled();
  const { cloudAgentId: logical } = await f.service.get(baseline.id);
  const old = { AgentId: 'ar-retired-instance', RuntimeId: 'runtime-archived', VersionId: 'archived-version',
    ManifestSha256: f.remote.Deployment.RuntimeConfig.ManifestSha256 };
  const live = { ...old, AgentId: logical, RuntimeId: 'runtime-live', VersionId: 'live-version', ManifestSha256: 'd'.repeat(64) };
  const applied = { ReleaseId: 'release-live', Generation: 2, Status: 'applied', CreatedAt: '2026-12-01T02:00:00Z',
    AppliedAt: '2026-12-01T02:01:00Z', Candidate: live, Targets: [{ ...live, Weight: 100 }] };
  const history = { Contract: 'agentengine.studio-release-history/v1', AgentId: logical, AccountId: '123',
    Environment: 'pre-online', Generation: 2, EffectiveReleaseId: applied.ReleaseId, PendingReleaseId: null,
    RouteSubmissionEnabled: true, FrozenBuildArchiveSupported: true, Releases: [applied] };
  const snapshot = exportReleaseDefinition(await f.options.build.resolve(f.input.agentId, f.input.buildId), f.input.buildId);
  const source = { Contract: 'agentengine.studio-rollback-source/v1', AgentId: logical, ReleaseId: 'release-old', Generation: 1,
    CandidateAgentId: old.AgentId, RuntimeId: old.RuntimeId, VersionId: old.VersionId, ManifestSha256: old.ManifestSha256,
    AccountId: '123', Environment: 'pre-online', EffectiveReleaseId: applied.ReleaseId, EffectiveGeneration: 2,
    Status: 'applied', RuntimeImageDigest: f.preview.image.digest, ...snapshot };
  let archived = source;
  const candidate = 'ar-rollback-replacement';
  const writes = [];
  const sourceReads = [];
  const frozenBuild = await f.options.build.exportFrozenBuild(f.input.agentId, f.input.buildId);
  const client = { ...f.options.client, forAgent: id => id === candidate
    ? { get: async () => ({ data: { ...f.remote, Basic: { ...f.remote.Basic, AgentId: candidate, Name: writes[0].Name } } }) }
    : { ...f.options.client.forAgent(id), listReleases: async () => ({ data: history }),
      getRollbackSource: async (releaseId, { includeFrozenBuild }) => {
        assert.equal(releaseId, source.ReleaseId);
        sourceReads.push(includeFrozenBuild);
        return { data: { ...archived, ...(includeFrozenBuild ? { FrozenBuild: frozenBuild } : {}) } };
      } },
  createAgent: async value => { writes.push(value); return { data: { AgentId: candidate } }; } };
  const service = createStudioDeployments({ ...f.options, client });
  const selection = { cloudAgentId: logical, releaseId: source.ReleaseId };
  archived = { ...source, RuntimeImageDigest: 'sha256:' + 'c'.repeat(64) };
  await assert.rejects(service.previewRollbackSource(selection), { code: 'DEPLOYMENT_ROLLBACK_IMAGE_UNAVAILABLE' });
  archived = source;
  const selected = await service.previewRollbackSource(selection);
  assert.equal(selected.buildId, f.input.buildId);
  assert.equal(selected.revision, 2);
  assert.ok(sourceReads.every(value => value === false));
  const freshBuild = createStudioBuild({ storeDir: join(f.root, 'fresh-workspace') });
  const fresh = createStudioDeployments({ ...f.options, client, build: freshBuild, storeDir: join(f.root, 'fresh-deployments') });
  await assert.rejects(freshBuild.resolve(f.input.agentId, f.input.buildId), { code: 'BUILD_NOT_FOUND' });
  assert.deepEqual(await fresh.previewRollbackSource(selection), selected);
  assert.deepEqual(sourceReads.slice(-2), [false, true]);
  assert.deepEqual(await freshBuild.resolve(f.input.agentId, f.input.buildId), await f.options.build.resolve(f.input.agentId, f.input.buildId));
  assert.deepEqual(await fresh.workbenchReceipts(), []);
  assert.deepEqual(writes, []);
  const input = { ...f.input, formalReleaseLogicalAgentId: logical, rollbackToReleaseId: source.ReleaseId };
  const preview = await service.prepare(input);
  assert.equal(preview.rollbackToReleaseId, source.ReleaseId);
  const confirmation = { ...input, previewId: preview.previewId, releaseId: preview.releaseId, bundleUploadId: preview.bundleUploadId };
  assert.deepEqual(writes, []);
  const created = await service.create(confirmation);
  await f.settled();
  const readback = await service.get(created.id);
  assert.equal(readback.cloudAgentId, candidate);
  assert.equal(readback.rollbackToReleaseId, source.ReleaseId);
  assert.equal(writes[0].ManagedRuntimeConfig.ManifestSHA256, old.ManifestSha256);
  assert.equal(writes[0].ManagedRuntimeConfig.AuthoringBuildId, source.BuildId);
  assert.equal((await service.create(confirmation)).id, created.id);
  assert.equal(writes.length, 1);
});

test('recovering an exact active managed deployment restores one local draft under its original ID', async t => {
  const bindings = { modelProfileId: 'ksxc-preference', mcpServers: [] };
  const f = await fixture(t, { runtime: 'ksxc', deploymentType: 'ManagedRuntime', bindings, systemPrompt: 'Frozen behavior' });
  const { id: deploymentId } = await f.service.create(f.request);
  await f.settled();
  const localAgentId = f.input.agentId, cloudAgentId = f.remote.Basic.AgentId;
  const store = createAgentStore({ storeDir: join(f.root, 'agents') });
  const routes = createAgentRoutes({ agentStorePromise: Promise.resolve(store), deployments: async () => f.service });
  const scope = { cloudAgentId, deploymentId };
  const revision = 5;
  await f.options.build.build({ agentId: localAgentId, revision, metadata: { id: localAgentId, local: true, revision },
    spec: { runtime: { type: 'ksxc' }, instructions: { system: 'Another local build' }, bindings }, bindings });
  const calls = f.calls.length;
  const denied = await routes('agents/restore-preview', { ...scope, cloudAgentId: 'ar-another' });
  assert.equal(denied.error.code, 'AGENT_RESTORE_SOURCE_UNAVAILABLE');
  f.values.cloudAccessKey = 'another-account-ak';
  assert.equal((await routes('agents/restore-preview', scope)).error.code, 'AGENT_RESTORE_SOURCE_UNAVAILABLE');
  f.values.cloudAccessKey = 'test-ak';
  f.remote.DeploymentState.Ready = false;
  assert.equal((await routes('agents/restore-preview', scope)).error.code, 'AGENT_RESTORE_SOURCE_UNAVAILABLE');
  f.remote.DeploymentState.Ready = true;
  f.remote.Advanced.EnvironmentVariables.push({ Key: 'SECRET_TOKEN', Value: 'fixture-raw-cloud-secret' });
  const preview = await routes('agents/restore-preview', scope);
  assert.equal(preview.ok, true, JSON.stringify(preview.error));
  const { proof, ...source } = preview.value;
  assert.deepEqual(source, { ...scope, cloudVersionId: 'v1', buildId: f.input.buildId, revision: 2, localAgentId, agentName: localAgentId });
  assert.equal(await store.get(localAgentId), null);
  assert.equal(JSON.stringify(preview).includes('fixture-raw-cloud-secret'), false);
  const request = { ...scope, proof };
  f.remote.DeploymentState.ObservedVersionId = 'another-version';
  assert.equal((await routes('agents/restore-local', request)).error.code, 'AGENT_RESTORE_SOURCE_CHANGED');
  assert.equal(await store.get(localAgentId), null);
  f.remote.DeploymentState.ObservedVersionId = 'v1';
  await assert.rejects(store.restoreDraft(await f.service.draftRestoreSource(scope), { signal: AbortSignal.abort() }));
  assert.equal(await store.get(localAgentId), null);
  const attempts = await Promise.all([routes('agents/restore-local', request), routes('agents/restore-local', request)]);
  assert.deepEqual(attempts.find(item => item.ok).value, { ...scope, localAgentId, revision: 6 });
  assert.deepEqual(attempts.find(item => !item.ok).error.details, { agentId: localAgentId });
  assert.equal(attempts.find(item => !item.ok).error.code, 'AGENT_RESTORE_DRAFT_EXISTS');
  const saved = await store.get(localAgentId);
  assert.deepEqual(saved.metadata.restoreSource, { ...scope, cloudVersionId: 'v1', buildId: f.input.buildId, revision: 2 });
  assert.equal(saved.spec.instructions.system, 'Frozen behavior');
  assert.equal(saved.spec.bindings.modelProfileId, 'ksxc-preference');
  assert.equal(JSON.stringify(saved).includes('fixture-raw-cloud-secret'), false);
  assert.equal((await f.options.build.list(localAgentId)).length, 2);
  assert.equal(f.calls.length, calls);
  assert.equal((await store.listRevisions(localAgentId)).length, 1);
});

test('restore rejects a Studio frozen definition with an inline credential', async t => {
  const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime',
    bindings: { mcpServers: [], apiKey: 'fixture-inline-key' } });
  const { id: deploymentId } = await f.service.create(f.request);
  await f.settled();
  const managedConfig = f.calls.find(([action]) => action === 'create')[1].ManagedRuntimeConfig;
  const { Manifest } = managedConfig;
  assert.equal(managedConfig.AuthoringBuildId, undefined);
  assert.equal(managedConfig.AuthoringDefinitionSha256, undefined);
  assert.doesNotMatch(JSON.stringify(managedConfig), /fixture-inline-key/);
  f.remote.Deployment.ManagedRuntimeConfig = { Manifest };
  Object.assign(f.remote.Deployment.RuntimeConfig, { ImageDigest: f.release.image, ManifestFormat: 'agentengine.dsh-manifest/v1', ManifestSha256: sha256(Manifest) });
  f.remote.DeploymentState = { Ready: true, DesiredVersionId: 'v1', ObservedVersionId: 'v1' };
  await assert.rejects(f.service.draftRestoreSource({ cloudAgentId: f.remote.Basic.AgentId, deploymentId }), error =>
    error.code === 'AGENT_RESTORE_DEFINITION_UNSUPPORTED' && !error.message.includes('fixture-inline-key'));
});

test('a legacy deployment proof cannot restore an older draft after Release authority is available', async t => {
  const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime', versionedManaged: true,
    bindings: { modelProfileId: 'model', mcpServers: [] }, systemPrompt: 'Old deployment' });
  f.control.echoAuthoringBinding = true;
  const { id: deploymentId } = await f.service.create(f.request);
  await f.settled();
  assert.equal((await f.service.refresh(deploymentId)).state, 'READY');
  const cloudAgentId = f.remote.Basic.AgentId;
  const oldSource = { cloudAgentId, deploymentId };
  const snapshot = await f.service.releaseDefinition({ ...oldSource, cloudVersionId: 'v1', buildId: f.input.buildId,
    manifestSha256: f.remote.Deployment.RuntimeConfig.ManifestSha256 });
  const definition = JSON.parse(snapshot.DefinitionJson);
  definition.spec.instructions.system = 'Current effective release';
  const liveJson = JSON.stringify(definition);
  const live = { ...snapshot, Contract: 'agentengine.studio-release-head/v1', AgentId: cloudAgentId,
    AccountId: '123', Environment: 'pre-online', ReleaseId: 'rel-current', Generation: 1, Status: 'applied',
    VersionId: 'v2', CandidateAgentId: 'ar-new-candidate', RuntimeId: 'current-runtime', BuildId: 'build_' + 'b'.repeat(20),
    DefinitionFormat: 'agentkit.studio-release-definition/v1', DefinitionJson: liveJson, DefinitionSha256: sha256(liveJson), Revision: 2 };
  const lane = { AgentId: live.CandidateAgentId, RuntimeId: live.RuntimeId, VersionId: live.VersionId, ManifestSha256: live.ManifestSha256 };
  const history = { Contract: 'agentengine.studio-release-history/v1', AgentId: cloudAgentId, AccountId: '123', Environment: 'pre-online',
    Generation: 1, EffectiveReleaseId: live.ReleaseId, PendingReleaseId: null, RouteSubmissionEnabled: false,
    Releases: [{ ReleaseId: live.ReleaseId, Generation: 1, Status: 'applied', CreatedAt: '2026-12-01T01:00:00Z',
      AppliedAt: '2026-12-01T01:01:00Z', BuildId: live.BuildId, Candidate: lane, Targets: [{ ...lane, Weight: 100 }] }] };
  const unsupported = () => { throw new AgentEngineError('SERVER_ACTION_NOT_REGISTERED', 'missing'); };
  let readHead = unsupported;
  let readHistory = unsupported;
  const client = { ...f.options.client, forAgent: id => ({ ...f.options.client.forAgent(id), getReleaseHead: async () => readHead(),
    listReleases: async () => readHistory() }) };
  const service = createStudioDeployments({ ...f.options, client });
  const agents = createAgentStore({ storeDir: join(f.root, 'agents') });
  const route = createAgentRoutes({ agentStorePromise: Promise.resolve(agents), deployments: async () => service });
  const preflight = await route('agents/restore-preview', oldSource);
  assert.equal(preflight.ok, true, JSON.stringify(preflight.error));
  assert.equal(preflight.value.cloudVersionId, 'v1');

  const deployments = createDeploymentStore({ storeDir: f.options.storeDir });
  const { plan } = await deployments.get(deploymentId);
  const { record: candidate } = await deployments.create({ ...plan, formalReleaseLogicalAgentId: 'ar-logical-agent' }, 'unpublished-candidate-restore');
  await deployments.update(candidate.id, { state: 'READY', cloudAgentId, platformVersionId: 'v1', manifestSha256: snapshot.ManifestSha256 });
  assert.equal((await route('agents/restore-preview', { cloudAgentId, deploymentId: candidate.id })).error?.code, 'AGENT_RESTORE_RELEASE_REQUIRED');

  readHistory = () => ({ data: history });
  assert.equal((await route('agents/restore-preview', oldSource)).error?.code, 'AGENT_RESTORE_SOURCE_UNAVAILABLE');
  const publishedSource = { cloudAgentId, source: 'release' };
  assert.equal((await route('agents/restore-preview', publishedSource)).error?.code, 'AGENT_RESTORE_SOURCE_UNAVAILABLE');

  readHead = () => { throw new AgentEngineError('SERVER_ACTION_FAILED', 'missing effective release', { status: 404 }); };
  readHistory = () => ({ data: { ...history, Generation: 0, EffectiveReleaseId: null, PendingReleaseId: live.ReleaseId,
    Releases: [{ ...history.Releases[0], Status: 'pending', AppliedAt: null }] } });
  assert.equal((await route('agents/restore-preview', oldSource)).error?.code, 'AGENT_RESTORE_RELEASE_NOT_APPLIED');
  assert.equal((await route('agents/restore-preview', publishedSource)).error?.code, 'AGENT_RESTORE_RELEASE_NOT_APPLIED');

  readHead = () => ({ data: live });
  readHistory = unsupported;
  assert.equal((await route('agents/restore-local', { ...oldSource, proof: preflight.value.proof })).error?.code,
    'AGENT_RESTORE_SOURCE_CHANGED');
  assert.deepEqual(await agents.list(), []);
  const preview = await route('agents/restore-preview', publishedSource);
  assert.equal(preview.value.releaseId, live.ReleaseId);
  assert.equal(preview.value.cloudVersionId, 'v2');
  assert.equal((await route('agents/restore-local', { ...publishedSource, proof: preview.value.proof })).ok, true);
  const restored = await agents.get(f.input.agentId);
  assert.equal(restored.spec.instructions.system, 'Current effective release');
  assert.equal(restored.metadata.restoreSource.releaseId, live.ReleaseId);
});

test('an applied release restores one draft on a device without the deployment receipt or Build', async t => {
  const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime', versionedManaged: true,
    bindings: { modelProfileId: 'model', mcpServers: [] }, systemPrompt: 'Publish the frozen definition' });
  f.control.echoAuthoringBinding = true;
  const { id: deploymentId } = await f.service.create(f.request);
  await f.settled();
  assert.equal((await f.service.refresh(deploymentId)).state, 'READY');
  const cloudAgentId = f.remote.Basic.AgentId, localAgentId = f.input.agentId;
  const candidate = { cloudAgentId, deploymentId, buildId: f.input.buildId, cloudVersionId: 'v1',
    manifestSha256: f.remote.Deployment.RuntimeConfig.ManifestSha256 };
  const calls = f.calls.length;
  await assert.rejects(() => f.service.releaseDefinition({ ...candidate, cloudVersionId: 'v2' }), { code: 'AGENT_RESTORE_SOURCE_UNAVAILABLE' });
  const frozenDeclaration = f.remote.Deployment.ManagedRuntimeConfig;
  f.remote.Deployment.ManagedRuntimeConfig = { Manifest: frozenDeclaration.Manifest };
  await assert.rejects(() => f.service.releaseDefinition(candidate), { code: 'AGENT_RESTORE_SOURCE_UNAVAILABLE' });
  f.remote.Deployment.ManagedRuntimeConfig = frozenDeclaration;
  const snapshot = await f.service.releaseDefinition(candidate);
  assert.equal(snapshot.CandidateAgentId, cloudAgentId);
  assert.equal(snapshot.VersionId, candidate.cloudVersionId);
  assert.equal(snapshot.ManifestSha256, candidate.manifestSha256);
  assert.equal(snapshot.DefinitionSha256, sha256(snapshot.DefinitionJson));
  assert.equal(snapshot.BuildId, candidate.buildId);
  assert.deepEqual(Object.keys(snapshot).sort(), ['BuildId', 'CandidateAgentId', 'DefinitionJson', 'DefinitionSha256', 'ManifestSha256', 'VersionId']);
  assert.equal(JSON.parse(snapshot.DefinitionJson).metadata.revision, 2);
  assert.equal(JSON.stringify(snapshot).includes('model-private'), false);
  assert.equal(JSON.stringify(snapshot).includes('platform-private-runtime-token'), false);
  const managedConfig = f.calls.find(([action]) => action === 'create')[1].ManagedRuntimeConfig;
  assert.equal(managedConfig.AuthoringBuildId, snapshot.BuildId);
  assert.equal(managedConfig.AuthoringDefinitionSha256, snapshot.DefinitionSha256);
  assert.equal(managedConfig.DefinitionJson, undefined);
  assert.doesNotMatch(managedConfig.Manifest, /AuthoringBuildId|AuthoringDefinitionSha256|studio-release-definition/);
  assert.equal(f.preview.authoringDefinitionSha256, undefined);
  const { plan } = await createDeploymentStore({ storeDir: f.options.storeDir }).get(deploymentId);
  assert.equal(plan.buildId, snapshot.BuildId);
  assert.equal(plan.authoringDefinitionSha256, snapshot.DefinitionSha256);
  assert.equal(f.calls.length, calls);

  const fresh = createStudioDeployments({ ...f.options, storeDir: join(f.root, 'independent-deployments'),
    build: { list: async id => { assert.equal(id, localAgentId); return []; }, resolve: async () => assert.fail('local Build must not be read') },
    adapters: { describeMcp: async () => assert.fail('resources are references'), loadSkill: async () => assert.fail('resources are references') } });
  assert.deepEqual(await fresh.workbenchReceipts(), []);
  const store = createAgentStore({ storeDir: join(f.root, 'independent-agents') });
  const routes = createAgentRoutes({ agentStorePromise: Promise.resolve(store), deployments: async () => fresh });
  const payload = { cloudAgentId, source: 'release' };
  const head = { Contract: 'agentengine.studio-release-head/v1', AgentId: cloudAgentId, AccountId: '123', Environment: 'pre-online',
    ReleaseId: 'release-one', Generation: 1, Status: 'applied', RuntimeId: 'runtime-test', PromotionRevision: 0,
    DefinitionFormat: 'agentkit.studio-release-definition/v1', Revision: 2, ...snapshot };
  for (const wrongHead of [
    { Status: 'pending' }, { AgentId: 'ar-another' }, { AccountId: 'foreign' }, { Environment: 'online' },
    { ManifestSha256: 'bad' }, { DefinitionSha256: 'b'.repeat(64) }, { DefinitionFormat: 'unknown' }, { Generation: 0 },
    { Revision: undefined }, { Revision: 99 },
  ]) {
    f.control.releaseHead = { ...head, ...wrongHead };
    assert.equal((await routes('agents/restore-preview', payload)).error.code, 'AGENT_RESTORE_SOURCE_UNAVAILABLE');
  }
  const unsafe = JSON.parse(snapshot.DefinitionJson);
  unsafe.spec.bindings.apiKey = 'inline-test-value';
  const unsafeJson = JSON.stringify(unsafe);
  f.control.releaseHead = { ...head, DefinitionJson: unsafeJson, DefinitionSha256: sha256(unsafeJson) };
  const denied = await routes('agents/restore-preview', payload);
  assert.equal(denied.error.code, 'AGENT_RESTORE_DEFINITION_UNSUPPORTED');
  assert.equal(JSON.stringify(denied).includes('inline-test-value'), false);

  f.control.releaseHead = head;
  const preview = await routes('agents/restore-preview', payload);
  assert.equal(preview.ok, true, JSON.stringify(preview.error));
  assert.equal(preview.value.localAgentId, localAgentId);
  assert.equal(preview.value.releaseGeneration, 1);
  assert.equal(preview.value.cloudVersionId, 'v1');
  assert.equal(preview.value.buildId, candidate.buildId);
  assert.equal(preview.value.deploymentId, undefined);
  assert.equal(preview.value.DefinitionJson, undefined);
  assert.equal(preview.value.authorityScope, undefined);
  assert.equal(JSON.stringify(preview).includes('Publish the frozen definition'), false);
  const request = { ...payload, proof: preview.value.proof };
  f.control.releaseError = new AgentEngineError('STUDIO_RELEASE_PROMOTION_PAUSED', 'paused', { status: 409 });
  assert.equal((await routes('agents/restore-preview', payload)).error.code, 'AGENT_RESTORE_RELEASE_PAUSED');
  assert.equal((await routes('agents/restore-local', request)).error.code, 'AGENT_RESTORE_RELEASE_PAUSED');
  f.control.releaseError = null;
  for (const drift of [
    { ReleaseId: 'release-two', Generation: 2 }, { VersionId: 'v2' }, { ManifestSha256: 'c'.repeat(64) },
    { BuildId: 'build_' + 'd'.repeat(20) }, { PromotionRevision: 2 },
  ]) {
    f.control.releaseHead = { ...head, ...drift };
    assert.equal((await routes('agents/restore-local', request)).error.code, 'AGENT_RESTORE_SOURCE_CHANGED');
    assert.equal(await store.get(localAgentId), null);
  }
  f.control.releaseHead = head;
  const attempts = await Promise.all([routes('agents/restore-local', request), routes('agents/restore-local', request)]);
  assert.deepEqual(attempts.find(item => item.ok).value, { cloudAgentId, localAgentId, revision: 3,
    type: 'release', releaseId: 'release-one', releaseGeneration: 1 });
  assert.equal(attempts.find(item => !item.ok).error.code, 'AGENT_RESTORE_DRAFT_EXISTS');
  const draft = await store.get(localAgentId);
  assert.equal(draft.spec.instructions.system, 'Publish the frozen definition');
  assert.equal(draft.spec.bindings.modelProfileId, 'model');
  assert.equal(draft.metadata.restoreSource.type, 'release');
  assert.equal(draft.metadata.restoreSource.definitionSha256, snapshot.DefinitionSha256);
  assert.equal(draft.metadata.restoreSource.authorityScope, (await fresh.workbenchReleaseScope()).authorityScope);
  assert.deepEqual(await fresh.workbenchReceipts(), []);
  assert.equal(f.calls.length, calls);

  const edited = await store.update(localAgentId, { spec: { ...draft.spec, instructions: { system: 'Edit on the new workstation' } } });
  const newBuild = createStudioBuild({ storeDir: join(f.root, 'independent-builds') });
  const built = await newBuild.build({ agentId: localAgentId, revision: edited.metadata.revision,
    ...edited });
  const candidateCloudId = 'ar-cross-device-candidate';
  const createdCandidates = [];
  const lane = { AgentId: cloudAgentId, RuntimeId: head.RuntimeId, VersionId: head.VersionId, ManifestSha256: head.ManifestSha256 };
  const liveRow = { ReleaseId: head.ReleaseId, Generation: head.Generation, Status: 'applied', BuildId: head.BuildId,
    CreatedAt: '2026-12-01T00:00:00Z', AppliedAt: '2026-12-01T00:01:00Z', Candidate: lane, Targets: [{ ...lane, Weight: 100 }] };
  let historyRow = liveRow, capability = true;
  const client = { ...f.options.client,
    async createAgent(payload) {
      createdCandidates.push(payload);
      return { data: { AgentId: candidateCloudId } };
    },
    forAgent(id) {
      if (id === candidateCloudId) return { get: async () => ({ data: { ...f.remote, Basic: { ...f.remote.Basic, AgentId: id, Name: createdCandidates[0]?.Name } } }) };
      return { ...f.options.client.forAgent(id), listReleases: async () => ({ data: {
        Contract: 'agentengine.studio-release-history/v1', AgentId: cloudAgentId, AccountId: '123', Environment: 'pre-online',
        Generation: historyRow.Generation, EffectiveReleaseId: historyRow.ReleaseId, PendingReleaseId: null,
        RouteSubmissionEnabled: capability, Releases: [historyRow],
      } }) };
    },
  };
  const resumedOptions = { ...f.options, client, storeDir: join(f.root, 'independent-deployments'),
    build: newBuild, agentStorePromise: Promise.resolve(store) };
  const resumed = createStudioDeployments(resumedOptions);
  const deployInput = { ...f.input, buildId: built.id };
  const formal = { ...deployInput, formalReleaseLogicalAgentId: cloudAgentId };
  const scopeChanged = { code: 'DEPLOYMENT_CANDIDATE_SCOPE_CHANGED' };
  await assert.rejects(resumed.prepare(deployInput), scopeChanged);
  await assert.rejects(resumed.prepare({ ...formal, formalReleaseLogicalAgentId: 'ar-foreign' }), scopeChanged);
  capability = false;
  await assert.rejects(resumed.prepare(formal), { code: 'DEPLOYMENT_CANDIDATE_ROUTE_UNAVAILABLE' });
  capability = true;
  const endpoint = f.values.cloudServerUrl;
  f.values.cloudServerUrl = 'https://example.test';
  await assert.rejects(resumed.prepare(formal), scopeChanged);
  f.values.cloudServerUrl = endpoint;
  const foreignDefinition = JSON.parse(head.DefinitionJson);
  foreignDefinition.metadata.id = 'ar-local-1111111111111111';
  const foreignText = JSON.stringify(foreignDefinition);
  f.control.releaseHead = { ...head, DefinitionJson: foreignText, DefinitionSha256: sha256(foreignText) };
  await assert.rejects(resumed.prepare(formal), scopeChanged);
  f.control.releaseHead = { ...head, VersionId: 'wrong-current-version' };
  await assert.rejects(resumed.prepare(formal), scopeChanged);

  // A legitimately restored older release can fall outside the history page.
  // The currently applied snapshot must still carry the same local identity.
  historyRow = { ...liveRow, ReleaseId: 'release-new', Generation: 32 };
  f.control.releaseHead = { ...head, ReleaseId: historyRow.ReleaseId, Generation: historyRow.Generation };
  const previewCandidate = await resumed.prepare(formal);
  assert.equal(previewCandidate.formalReleaseLogicalAgentId, cloudAgentId);
  assert.equal(previewCandidate.formalReleaseBaseId, historyRow.ReleaseId);
  assert.equal(createdCandidates.length, 0);
  const submit = async (service, preview) => service.create({ ...formal, previewId: preview.previewId, releaseId: preview.releaseId,
    bundleId: preview.bundleId, bundleUploadId: preview.bundleUploadId, idempotencyKey: 'restored-candidate' });
  await assert.rejects(resumed.create({ ...deployInput, previewId: previewCandidate.previewId }), scopeChanged);
  const result = await submit(resumed, previewCandidate);
  await f.settled();
  assert.equal(createdCandidates.length, 1);
  const restarted = createStudioDeployments(resumedOptions);
  const current = await restarted.get(result.id);
  assert.equal(current.cloudAgentId, candidateCloudId);
  assert.equal(current.formalReleaseLogicalAgentId, cloudAgentId);
  assert.equal((await submit(restarted, await restarted.prepare(formal))).id, result.id);
  assert.equal(createdCandidates.length, 1);
  assert.equal((await restarted.workbenchReceipts()).some(item => item.cloudAgentId === cloudAgentId), false);
  assert.equal(f.calls.some(([action]) => action === 'update'), false);
});

test('generated model credentials survive deployment preflight and container creation', async t => {
  for (const credentialName of ['AGENTKIT_MODEL_API_KEY_MH7E4S', modelCredentialName({ id: 'custom:vision' })]) {
    const f = await fixture(t, { credentialName });
    assert.equal(f.calls.length, 0, 'preflight cannot create billable resources');
    await f.service.create(f.request); await f.settled();
    const payload = f.calls.find(([action]) => action === 'create')[1];
    for (const name of [credentialName, 'OPENAI_API_KEY']) {
      assert.deepEqual(payload.Advanced.EnvironmentVariables.find(row => row.Key === name), { Key: name, Value: 'model-private', IsSensitive: true });
    }
  }
});

test('deployment checks wait for background uploads before asserting the final state', async t => {
  const f = await fixture(t, { uploadDelayMs: 1700 });
  const deployment = await f.service.create(f.request);
  let completed = false;
  // Keep cleanup behind the runner even when the wait assertion fails.
  try {
    await f.settled();
    completed = true;
    const operations = await f.options.operations.list();
    assert.equal(operations.length, 1);
    assert.equal(operations[0].status, 'succeeded');
    assert.equal((await f.service.get(deployment.id)).state, 'TOKEN_PENDING');
    assert.equal(f.calls.filter(([action]) => action === 'create').length, 1);
  } finally {
    if (!completed) await new Promise(resolve => setTimeout(resolve, 1800));
  }
});

test('three runtimes create from a frozen Build, synchronize the platform token, verify health and delete only the owned Agent', async t => {
  for (const runtime of ['harness', 'dsh-native', 'codex']) {
    const f = await fixture(t, { runtime });
    assert.equal(f.calls.length, 0, 'preflight must not upload, create or invoke a model');
    const first = await f.service.create(f.request); await f.settled();
    assert.equal((await f.service.get(first.id)).state, 'TOKEN_PENDING');
    const ready = await f.service.refresh(first.id); assert.equal(ready.state, 'READY');
    const cloud = (await f.service.agents.list()).items[0];
    assert.equal(cloud.metadata.id, ready.cloudAgentId);
    assert.equal(cloud.metadata.local, false);
    assert.equal(cloud.source, 'studio-deployment');
    assert.equal(cloud.deployment.model, 'bound-model');
    assert.equal(cloud.deployment.buildId, f.input.buildId);
    assert.equal(cloud.buildId, undefined, 'cloud must not accidentally execute a local Build');
    f.profile.modelName = 'desktop-model-changed';
    assert.equal((await f.service.agents.get(ready.cloudAgentId)).deployment.model, 'bound-model');
    assert.equal((await f.service.agents.connect(ready.cloudAgentId)).token, 'platform-private-runtime-token');
    f.profile.modelName = 'bound-model';
    assert.equal(JSON.stringify(cloud).includes('private-runtime-token'), false);
    const duplicate = await f.service.create(f.request); assert.equal(duplicate.id, first.id);
    assert.equal(f.calls.filter(([action]) => action === 'create').length, 1);
    const payload = f.calls.find(([action]) => action === 'create')[1];
    assert.equal(payload.ContainerConfig.ImageAddr, f.release.image);
    assert.equal(payload.Framework, runtime === 'codex' ? 'codex' : 'harness');
    assert.deepEqual(payload.Storage, { MountPath: '/home/node', SizeGi: 20 });
    assert.equal(payload.Advanced.EnvironmentVariables.find(row => row.Key === 'OPENAI_MODEL_NAME').Value, 'bound-model');
    const serialized = JSON.stringify(await f.service.list());
    const disk = await readFile(join(f.root, 'deployments', `${first.id}.json`), 'utf8');
    for (const secret of ['model-private', 'search-private', 'test-sk', 'platform-private-runtime-token']) {
      assert.equal(serialized.includes(secret), false); assert.equal(disk.includes(secret), false);
    }
    assert.equal((await stat(join(f.root, 'deployments', `${first.id}.json`))).mode & 0o077, 0);
    assert.equal((await f.service.remove(first.id)).state, 'DELETED');
    assert.equal((await f.service.agents.list()).items.length, 0);
    assert.equal((await f.service.agents.recover()).items[0].deployment.state, 'DELETED', 'deleted deployment history still restores its native preset');
    await assert.rejects(() => f.service.agents.connect(ready.cloudAgentId), { code: 'DEPLOYMENT_DELETED' });
    await f.service.remove(first.id); assert.equal(f.calls.filter(([action]) => action === 'delete').length, 1);
  }
});

test('ManagedRuntime delivery skips KS3 for prompt and direct MCP-only bindings', async t => {
  const f = await fixture(t, { runtime: 'harness', deploymentType: 'ManagedRuntime' });
  const created = await f.service.create(f.request);
  await f.settled();
  const payload = f.calls.find(([action]) => action === 'create')[1];
  assert.equal(payload.DeploymentType, 'ManagedRuntime');
  assert.equal(payload.ManagedRuntimeConfig.RuntimeName, 'harness');
  assert.equal(payload.ManagedRuntimeConfig.StudioBundleArtifact, undefined);
  assert.match(payload.ManagedRuntimeConfig.Manifest, /artifact_type: ManagedRuntime/);
  assert.match(payload.ManagedRuntimeConfig.Manifest, /mcp_servers:/);
  assert.match(payload.ManagedRuntimeConfig.Manifest, /endpoint: https:\/\/search\.example\/mcp/);
  assert.equal(payload.ModelConfig.Model, 'bound-model');
  assert.equal(payload.Advanced.EnvironmentVariables.filter(row => row.Key.startsWith('MCP_STUDIO_')).length, 1);
  assert.equal(f.calls.filter(([action]) => action === 'upload').length, 0);
  assert.equal((await f.service.get(created.id)).state, 'READY');
  const cloud = await f.service.agents.get('ar-cloud-test');
  assert.equal(cloud.deployment.model, 'bound-model');
});

for (const deploymentType of ['ManagedRuntime', 'Container']) test(`${deploymentType} ships custom MCP Headers with a local Skill bundle using only sensitive environment values`, async t => {
  const customMcp = { value: 'fixture-only-service-value' };
  const loopback = await createMcpLoopbackService({ transport: 'http', credentialHeader: 'x-service-token', getCredential: () => customMcp.value });
  t.after(() => loopback.close());
  customMcp.endpoint = loopback.endpoint;
  const f = await fixture(t, { deploymentType, customMcp });
  assert.equal(f.preview.resourceCounts.mcps, 1);
  assert.equal(f.preview.resourceCounts.skills, 1);
  assert.ok(!JSON.stringify(f.preview).includes(customMcp.value));
  const bundle = await f.options.portableBundles.download(f.input.agentId, f.input.buildId, f.preview.bundleId);
  const archive = verifyPortableBundle(Buffer.from(bundle.base64, 'base64'));
  assert.ok(!archive.files.some(file => file.name.endsWith('.studio-installation.json')));
  assert.ok(!JSON.stringify(archive.manifest).includes('team/services.mcp'));
  if (deploymentType === 'ManagedRuntime') {
    const original = customMcp.value;
    customMcp.value = 'fixture-only-rotated-value';
    await assert.rejects(f.service.create(f.request), { code: 'DEPLOYMENT_PREVIEW_STALE' });
    assert.deepEqual(f.calls, []);
    customMcp.value = original;
  }
  const created = await f.service.create(f.request);
  await f.settled();
  const payload = f.calls.find(([action]) => action === 'create')[1];
  const manifestConfig = payload.ManagedRuntimeConfig;
  const binding = manifestConfig
    ? managedResourceBindings(parseManagedRuntimeManifest(manifestConfig.Manifest, { runtimeName: manifestConfig.RuntimeName, runtimeVersion: manifestConfig.RuntimeVersion }).resources).mcpServers[0]
    : archive.manifest.resources.mcps[0];
  const envName = binding.envRefs['X-Service-Token'];
  assert.match(envName, /^MCP_STUDIO_[A-F0-9]+_TOKEN$/);
  const environment = payload.Advanced.EnvironmentVariables;
  assert.deepEqual(environment.find(row => row.Key === envName), { Key: envName, Value: customMcp.value, IsSensitive: true });
  assert.ok(!JSON.stringify(manifestConfig || {}).includes(customMcp.value));
  assert.ok(!(await readFile(join(f.root, 'deployments', `${created.id}.json`), 'utf8')).includes(customMcp.value));
  const served = createLocalResourceAdapters({ credentials: { resolve: async name => ({ value: environment.find(row => row.Key === name)?.Value }) } });
  try { assert.equal((await served.callMcpTool(binding, loopback.toolName, {}))[0].text, loopback.receipt); }
  finally { await served.close(); }
  assert.equal(loopback.counts.authenticated, loopback.counts.requests);
  assert.equal((await f.service.refresh(created.id)).state, 'READY');
});

test('Studio streams a managed deployment through public Responses with the observed runtime identity', async t => {
  const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime' });
  await f.service.create(f.request);
  await f.settled();
  const agentId = f.remote.Basic.AgentId;
  const versionId = 'managed-target-version-1';
  const { Manifest } = f.calls.find(([action]) => action === 'create')[1].ManagedRuntimeConfig;
  const manifestSha256 = sha256(Manifest);
  Object.assign(f.remote.Deployment.RuntimeConfig, { ManifestFormat: 'agentengine.dsh-manifest/v1', ManifestSha256: manifestSha256 });
  f.remote.DeploymentState = { DesiredVersionId: versionId, ObservedVersionId: versionId, Ready: true };
  const identity = { agentId, versionId, manifestSha256 };
  const requests = [], traces = [];
  let responseIdentity = identity;
  const fetchImpl = async (url, init) => {
    const { pathname } = new URL(url);
    requests.push(pathname);
    assert.equal(init.headers.Authorization, `Bearer ${f.remote.QuickAccess.ApiKey}`);
    assert.equal(init.redirect, 'error');
    if (pathname === '/v1/agentkit/runtime') return Response.json({ error: { code: 'RUNTIME_UNAUTHORIZED' } }, { status: 401 });
    if (pathname === '/agentengine/api/v1/GetAgentUiBootstrap') {
      assert.deepEqual(JSON.parse(init.body), { AgentId: agentId });
      return Response.json({ Code: 0, Data: { Agent: { AgentId: agentId }, ApiFormats: ['responses'], Capabilities: {
        ExecutionPolicy: { Format: 'agentkit.execution-policy/v1', Modes: ['read-only', 'workspace-write'], DefaultMode: 'workspace-write' },
      } } });
    }
    assert.equal(pathname, '/v1/responses');
    assert.equal(init.headers['x-agentkit-permission-mode'], 'workspace-write');
    const contract = createRuntimeResponsesContract({ agentId: responseIdentity.agentId, versionId: responseIdentity.versionId,
      definitionId: responseIdentity.manifestSha256, model: 'bound-model', token: 'test-managed-runtime-deployment-token' });
    const events = [];
    const writer = createRuntimeResponsesStream(contract.parse(JSON.parse(init.body)), (_type, value) => events.push(value));
    writer.start();
    writer.frame({ kind: 'assistant', value: { type: 'chunk', attemptId: 'first', chunk: { type: 'text-delta', index: 0, text: 'OK' } } });
    writer.frame({ kind: 'assistant', value: { type: 'end', attemptId: 'first', outcome: { kind: 'committed', eventType: 'assistant/message' } } });
    writer.complete({ output: 'OK' });
    return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'Content-Type': 'text/event-stream' } });
  };
  const service = createStudioDeployments({ ...f.options, fetchImpl });
  const stream = createDeploymentConversation({ agents: async () => service.agents, fetchImpl,
    permissionModeFor: async () => 'workspace-write', observability: { syncTrace: async trace => traces.push(trace) } });
  const deltas = [];
  const run = async () => {
    for await (const frame of stream({ agentId, provider: CLOUD_PROVIDER, model: 'bound-model', input: 'Reply OK',
      userMessage: { id: 'message-1' }, sessionId: 'studio-session' })) {
      if (frame.type === 'text-delta') deltas.push(frame.text);
    }
  };
  await run();
  assert.equal(deltas.join(''), 'OK');
  assert.deepEqual(requests, ['/agentengine/api/v1/GetAgentUiBootstrap', '/v1/responses']);
  assert.equal(traces[0].provenance.runtimeVersionId, versionId);
  for (const mismatched of [{ versionId: 'other-version' }, { manifestSha256: 'f'.repeat(64) }, { agentId: 'ar-other' }]) {
    responseIdentity = { ...identity, ...mismatched };
    await assert.rejects(run, { code: 'DEPLOYMENT_RESPONSE_MISMATCH' });
  }
  assert.deepEqual(deltas, ['OK']);
  const previousRequests = requests.length;
  f.remote.DeploymentState.ObservedVersionId = 'stale-version';
  await assert.rejects(run, { code: 'DEPLOYMENT_NOT_READY' });
  assert.equal(requests.length, previousRequests);
});

test('ManagedRuntime maps Skill Center, knowledge base and memory without a bundle artifact', async t => {
  const f = await fixture(t, { runtime: 'codex', deploymentType: 'ManagedRuntime', bindings: {
    mcpServers: [],
    plugins: [
      { enabled: true, config: { binding: { resource: { kind: 'knowledge-base', id: 'kb-1' } } } },
      { enabled: true, config: { binding: { resource: { kind: 'memory-instance', id: 'memory-1' } } } },
      { enabled: true, config: { binding: { resource: { kind: 'skill-space', id: 'space-1' } } } },
    ],
  } });
  await f.service.create(f.request);
  await f.settled();
  const payload = f.calls.find(([action]) => action === 'create')[1];
  assert.equal(payload.ManagedRuntimeConfig.StudioBundleArtifact, undefined);
  assert.match(payload.ManagedRuntimeConfig.Manifest, /knowledge_base:/);
  assert.match(payload.ManagedRuntimeConfig.Manifest, /memory:/);
  assert.match(payload.ManagedRuntimeConfig.Manifest, /skill_spaces:/);
  assert.match(payload.ManagedRuntimeConfig.Manifest, /id: space-1/);
  assert.deepEqual(payload.ComponentConfig, { KnowledgeBase: { Id: 'kb-1' }, Memory: { Id: 'memory-1' } });
  assert.equal(f.calls.filter(([action]) => action === 'upload').length, 0);
});

test('unset bucket uses verified account and physical region, retaining an isolated private bundle prefix', async t => {
  const f = await fixture(t, { runtime: 'dsh-native' });
  f.values.cloudBucket = '';
  f.options.client.inspectIdentity = async () => ({ kind: 'subaccount', accountId: '1234567890', userUuid: 'actor', userName: 'operator' });
  const preview = await f.service.prepare(f.input);
  const record = await f.service.create({ ...f.request, previewId: preview.previewId, bundleId: preview.bundleId });
  await f.settled();
  const source = f.calls.find(([action]) => action === 'upload')[1];
  assert.equal(source.bucket, 'agentengine-1234567890-cn-beijing-6');
  assert.match(source.objectKey, /^studio-bundles\/v1\//);
  assert.equal(f.values.cloudBucket, '', 'default resolution must not alter saved settings');
  assert.equal((await f.service.refresh(record.id)).state, 'READY');
});

test('unknown account cannot fabricate a default bucket or create resources', async t => {
  const f = await fixture(t);
  f.values.cloudBucket = '';
  for (const accountId of [null, '', 'unverified', '123/other']) {
    f.options.client.inspectIdentity = async () => ({ kind: 'subaccount', accountId, userUuid: 'actor' });
    await assert.rejects(() => f.service.prepare(f.input), { code: 'KS3_BUCKET_REQUIRED' });
  }
  assert.equal(f.calls.length, 0);
});

test('interrupted provisioning exposes uncertainty instead of an endless spinner or another create', async t => {
  for (const [state, expected] of [['PREPARED', 'FAILED'], ['UPLOADING', 'UPLOAD_UNKNOWN'], ['UPLOADED', 'FAILED'], ['CREATING', 'CREATE_UNKNOWN']]) {
    const f = await fixture(t);
    // Persist the intent with a queued operation, as if the host exited before
    // the operation runner was able to start or finish its next write.
    const queued = [];
    const service = createStudioDeployments({ ...f.options, operations: { submit: async input => queued.push(input) } });
    const record = await service.create(f.request);
    const store = createDeploymentStore({ storeDir: join(f.root, 'deployments') });
    await store.update(record.id, { state });
    const restarted = createStudioDeployments({ ...f.options, operations: createOperationManager({ storeDir: join(f.root, 'operations') }) });
    const result = await restarted.refresh(record.id);
    assert.equal(result.state, expected);
    assert.equal(result.failure.code, 'DEPLOYMENT_CREATE_INTERRUPTED');
    await restarted.create(f.request);
    await restarted.refresh(record.id);
    assert.equal(f.calls.filter(([action]) => action === 'create' || action === 'upload').length, 0);
  }
});

test('root credentials stop both preflight and a changed identity before upload or creation', async t => {
  const f = await fixture(t);
  f.options.client.inspectIdentity = async () => ({ kind: 'main-account' });
  await assert.rejects(() => f.service.prepare(f.input), { code: 'CLOUD_SUBACCOUNT_REQUIRED' });
  assert.equal(f.calls.length, 0);
  let inspections = 0;
  f.options.client.inspectIdentity = async () => ++inspections === 1
    ? { kind: 'subaccount', accountId: 'owner', userUuid: 'actor', userName: 'operator' } : { kind: 'main-account' };
  const record = await f.service.create(f.request); await f.settled();
  assert.equal((await f.service.get(record.id)).state, 'FAILED');
  assert.equal(f.calls.length, 0);
});

test('invalid persistence capacities cannot upload or create billable resources', async t => {
  const f = await fixture(t);
  for (const storageGiB of [-1, 19, 501, 20.5, '20', null]) {
    await assert.rejects(() => f.service.prepare({ ...f.input, resources: { ...f.input.resources, storageGiB } }), { code: 'DEPLOYMENT_STORAGE_INVALID' });
  }
  assert.equal(f.calls.length, 0);
});

test('deployment preflight defaults to 1:2 and preserves selected CPU and memory in the create request', async t => {
  const f = await fixture(t);
  for (const resources of [undefined, { cpu: 1 }, { cpu: 2, memoryGiB: 4 }, { cpu: 4, memoryGiB: 8 }, { cpu: 2, memoryGiB: 8 }, { cpu: 2, memoryGiB: 16 }]) {
    const preview = await f.service.prepare({ ...f.input, resources });
    assert.equal(preview.resources.cpu, resources?.cpu ?? 2);
    assert.equal(preview.resources.memoryGiB, resources?.memoryGiB ?? (resources?.cpu ?? 2) * 2);
  }
  assert.equal(f.calls.length, 0, 'preflight cannot create billable resources');
  for (const resources of [{ cpu: 3, memoryGiB: 6 }, { cpu: 2, memoryGiB: 6 }, { cpu: 1, memoryGiB: 1 }]) {
    await assert.rejects(() => f.service.prepare({ ...f.input, resources }), { code: 'DEPLOYMENT_RESOURCE_INVALID' });
  }
  const preview = await f.service.prepare({ ...f.input, resources: { cpu: 1, memoryGiB: 2 } });
  await f.service.create({ ...f.request, previewId: preview.previewId, bundleId: preview.bundleId, resources: preview.resources });
  await f.settled();
  assert.deepEqual(f.calls.find(([action]) => action === 'create')[1].Resource, { Cpu: 1, Memory: 2 });
});

test('old Server cannot silently discard persistent storage; temporary storage remains explicit', async t => {
  const f = await fixture(t);
  const bootstrap = f.options.client.getBootstrapConfig;
  f.options.client.getBootstrapConfig = async () => { const response = await bootstrap(); delete response.data.Capabilities; return response; };
  await assert.rejects(() => f.service.prepare(f.input), { code: 'DEPLOYMENT_STORAGE_UNAVAILABLE' });
  assert.equal(f.calls.length, 0);
  const input = { ...f.input, resources: { ...f.input.resources, storageGiB: 0 } };
  const preview = await f.service.prepare(input);
  const record = await f.service.create({ ...input, bundleId: preview.bundleId, releaseId: preview.releaseId, previewId: preview.previewId, idempotencyKey: 'explicit-temporary' });
  await f.settled();
  assert.equal(f.calls.find(([type]) => type === 'create')[1].Storage, undefined);
  assert.equal((await f.service.refresh(record.id)).state, 'READY');
});

test('missing or changed cloud storage blocks readiness and invocation, but retains cleanup', async t => {
  const f = await fixture(t);
  const record = await f.service.create(f.request); await f.settled();
  await f.service.refresh(record.id);
  delete f.remote.Deployment.Storage;
  await assert.rejects(() => f.service.agents.connect('ar-cloud-test'), { code: 'DEPLOYMENT_STORAGE_MISMATCH' });
  const checked = await f.service.refresh(record.id);
  assert.equal(checked.state, 'ACTION_REQUIRED');
  assert.equal(checked.failure.code, 'DEPLOYMENT_STORAGE_MISMATCH');
  assert.equal((await f.service.remove(record.id)).state, 'DELETED');
});

test('a transient status read failure keeps the deployment state instead of reporting a failed write', async t => {
  const f = await fixture(t);
  const record = await f.service.create(f.request); await f.settled();
  const before = await f.service.get(record.id);
  f.control.failNextDetail = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }) });
  const checked = await f.service.refresh(record.id);
  assert.equal(checked.state, before.state);
  assert.equal(checked.failure, null);
  assert.notEqual(checked.lastCheckedAt, before.lastCheckedAt);
  const recovered = await f.service.refresh(record.id);
  assert.equal(recovered.failure, null);
  f.control.failNextDetail = Object.assign(new Error('platform denied the request'), { code: 'SERVICE_DENIED' });
  const surfaced = await f.service.refresh(record.id);
  assert.equal(surfaced.failure.code, 'SERVICE_DENIED');
  assert.equal((await f.service.refresh(record.id)).failure, null);
});

test('cloud admission requires the current credential scope, live availability and frozen provenance', async t => {
  const f = await fixture(t);
  const record = await f.service.create(f.request); await f.settled();
  await assert.rejects(() => f.service.agents.connect('ar-cloud-test'), { code: 'DEPLOYMENT_NOT_READY' });
  await f.service.refresh(record.id);
  f.remote.Basic.Status = 'DELETING';
  await assert.rejects(() => f.service.agents.connect('ar-cloud-test'), { code: 'DEPLOYMENT_NOT_READY' });
  f.remote.Basic.Status = 'RUNNING'; f.remote.Deployment.ArtifactPath = 'other-image';
  await assert.rejects(() => f.service.agents.connect('ar-cloud-test'), { code: 'DEPLOYMENT_PROVENANCE_MISMATCH' });
  f.values.cloudAccessKey = 'another-operator';
  assert.equal((await f.service.agents.list()).items.length, 0);
  await assert.rejects(() => f.service.agents.connect('ar-cloud-test'), { code: 'DEPLOYMENT_AGENT_NOT_FOUND' });
});

test('unknown create outcome persists across restart and never creates again on a repeated request', async t => {
  const f = await fixture(t, { createError: Error('connection lost with secret detail') });
  const record = await f.service.create(f.request); await f.settled();
  assert.equal((await f.service.get(record.id)).state, 'CREATE_UNKNOWN');
  const restarted = createStudioDeployments(f.options);
  await restarted.create(f.request); await restarted.refresh(record.id);
  assert.equal(f.calls.filter(([action]) => action === 'create').length, 1);
  assert.equal(JSON.stringify(await restarted.list()).includes('secret detail'), false);
});

test('changed image catalog or model endpoint invalidates confirmation before any cloud mutation', async t => {
  const f = await fixture(t);
  f.release.version = '0.0.1-next';
  await assert.rejects(() => f.service.create(f.request), { code: 'DEPLOYMENT_PREVIEW_STALE' });
  assert.equal(f.calls.length, 0);
  f.release.version = '0.0.1-test'; f.profile.baseUrl = 'https://another.example/v1';
  await assert.rejects(() => f.service.create(f.request), { code: 'DEPLOYMENT_RESOURCE_CHANGED' });
  assert.equal(f.calls.length, 0);
});

test('readiness needs an actual healthy endpoint and management rejects changed provenance or account', async t => {
  const f = await fixture(t, { health: false });
  const record = await f.service.create(f.request); await f.settled();
  assert.equal((await f.service.refresh(record.id)).state, 'STARTING');
  f.remote.Deployment.ArtifactPath = 'unrelated-image';
  await assert.rejects(() => f.service.remove(record.id), { code: 'DEPLOYMENT_PROVENANCE_MISMATCH' });
  assert.equal(f.calls.some(([action]) => action === 'delete'), false);
  f.values.cloudAccessKey = 'different-account';
  await assert.rejects(() => f.service.refresh(record.id), { code: 'DEPLOYMENT_ACCOUNT_CHANGED' });
});

test('frozen MCP credentials rotate only for the same endpoint and remain correctly formatted', async t => {
  const f = await fixture(t);
  const zip = Buffer.from((await f.options.portableBundles.download(f.input.agentId, f.input.buildId, f.preview.bundleId)).base64, 'base64');
  f.mcp.apiKey = 'rotated-private';
  const resolved = await resolveDeploymentCredentials({ ...f.options, zip });
  assert.ok(Object.values(resolved).includes('Bearer rotated-private'));
  f.mcp.endpoint = 'https://changed.example/mcp';
  await assert.rejects(() => resolveDeploymentCredentials({ ...f.options, zip }), { code: 'DEPLOYMENT_RESOURCE_CHANGED' });
});

test('gateway health does not prove runtime authorization or hide a pending platform update', async t => {
  const f = await fixture(t, { gatewayHealth: true });
  const record = await f.service.create(f.request); await f.settled();
  f.remote.Basic.Status = 'UPDATING';
  const updating = await f.service.refresh(record.id);
  assert.equal(updating.state, 'AVAILABLE_UPDATING');
  assert.equal(updating.tokenBound, true);
  assert.equal(updating.cloudStatus, 'UPDATING');
  f.remote.Basic.Status = 'RUNNING';
  assert.equal((await f.service.refresh(record.id)).state, 'READY');
  assert.equal(f.calls.filter(([action]) => action === 'update').length, 1, 'masked token must not cause repeated writes');
  const rejected = await fixture(t, { gatewayHealth: true, authReady: false });
  const denied = await rejected.service.create(rejected.request); await rejected.settled();
  assert.equal((await rejected.service.refresh(denied.id)).state, 'TOKEN_PENDING');
  assert.equal((await rejected.service.get(denied.id)).tokenBound, false);
});

test('a lost create response is reconciled only against matching immutable provenance, without a new create', async t => {
  const f = await fixture(t, { createError: Error('response lost'), responseLost: true });
  const record = await f.service.create(f.request); await f.settled();
  const restarted = createStudioDeployments(f.options);
  const find = f.options.client.findByName;
  f.options.client.findByName = async () => ({ data: { Agents: [f.remote], Total: 101 } });
  await assert.rejects(() => restarted.reconcile(record.id), { code: 'DEPLOYMENT_CREATE_UNCONFIRMED' });
  f.options.client.findByName = find;
  const digest = f.remote.Advanced.EnvironmentVariables.find(row => row.Key === 'AGENTKIT_BUNDLE_SHA256');
  const expected = digest.Value; digest.Value = 'foreign-bundle';
  await assert.rejects(() => restarted.reconcile(record.id), { code: 'DEPLOYMENT_PROVENANCE_MISMATCH' });
  assert.equal((await restarted.get(record.id)).cloudAgentId, null);
  digest.Value = expected;
  const reconciled = await restarted.reconcile(record.id);
  assert.equal(reconciled.cloudAgentId, 'ar-cloud-test');
  assert.equal(f.calls.filter(([action]) => action === 'create').length, 1);
  const logs = await restarted.logs(record.id);
  assert.equal(logs.lines.length, 1);
  assert.equal(logs.lines[0].includes('private'), false);
  assert.match(logs.lines[0], /已隐藏凭证/);
});

test('durable intent is atomic under concurrent submission; claims survive restart and corrupt records refuse replay', async t => {
  const root = await mkdtemp(join(tmpdir(), 'deployment-record-')); t.after(() => rm(root, { force: true, recursive: true }));
  const store = createDeploymentStore({ storeDir: root }), plan = { agentId: 'local' };
  const results = await Promise.all(Array.from({ length: 8 }, () => store.create(plan, 'same-request-key')));
  assert.equal(results.filter(result => result.created).length, 1);
  const id = results[0].record.id;
  assert.equal(await store.claim(id, 'create'), true);
  assert.equal(await createDeploymentStore({ storeDir: root }).claim(id, 'create'), false);
  await assert.rejects(() => store.create({ agentId: 'other' }, 'same-request-key'), { code: 'DEPLOYMENT_IDEMPOTENCY_CONFLICT' });
  await writeFile(join(root, `${id}.json`), '{');
  await assert.rejects(() => store.create(plan, 'same-request-key'), { code: 'DEPLOYMENT_RECORD_CORRUPT' });
  assert.equal((await readdir(root)).filter(name => name.endsWith('.tmp')).length, 0);
});

test('updating deployment rejects deletion before claiming the action and can be deleted once running', async t => {
  const f = await fixture(t);
  const record = await f.service.create(f.request); await f.settled();
  f.remote.Basic.Status = 'UPDATING';
  await assert.rejects(() => f.service.remove(record.id), { code: 'DEPLOYMENT_DELETE_BUSY' });
  assert.equal(f.calls.some(([action]) => action === 'delete'), false);
  f.remote.Basic.Status = 'RUNNING';
  assert.equal((await f.service.remove(record.id)).state, 'DELETED');
});

test('refresh preserves an unknown deletion error without resubmitting deletion', async t => {
  const f = await fixture(t);
  const record = await f.service.create(f.request); await f.settled();
  const forAgent = f.options.client.forAgent; let count = 0;
  f.options.client.forAgent = id => ({ ...forAgent(id), remove: async () => { count++; throw Object.assign(Error('lost response'), { code: 'SERVER_UNAVAILABLE' }); } });
  const result = await f.service.remove(record.id);
  assert.equal(result.state, 'DELETE_UNKNOWN');
  assert.equal(result.failure.code, 'SERVER_UNAVAILABLE');
  assert.equal((await f.service.refresh(record.id)).failure.code, 'SERVER_UNAVAILABLE');
  await f.service.remove(record.id);
  assert.equal(count, 1);
});

test('deletion waits for an in-flight health check so a late ready result cannot overwrite deleted state', async t => {
  const f = await fixture(t);
  const record = await f.service.create(f.request); await f.settled();
  let release, started;
  const gate = new Promise(resolve => { release = resolve; });
  const checking = new Promise(resolve => { started = resolve; });
  const service = createStudioDeployments({ ...f.options, fetchImpl: async (...args) => {
    started(); await gate; return f.options.fetchImpl(...args);
  } });
  const refreshing = service.refresh(record.id); await checking;
  const deleting = service.remove(record.id);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.calls.some(([action]) => action === 'delete'), false);
  release(); await refreshing;
  assert.equal((await deleting).state, 'DELETED');
  assert.equal((await service.get(record.id)).state, 'DELETED');
});

test('token synchronization waits for initial readiness; explicit repair requires a proven runtime mismatch and is single attempt', async t => {
  const f = await fixture(t, { initialStatus: 'CREATING', authReady: false });
  const record = await f.service.create(f.request); await f.settled();
  assert.equal(f.calls.some(([action]) => action === 'update'), false);
  f.remote.Basic.Status = 'RUNNING'; f.remote.Basic.ReadyReplicas = 1;
  await f.service.refresh(record.id);
  assert.equal(f.calls.filter(([action]) => action === 'update').length, 1);
  await f.service.refresh(record.id);
  await assert.rejects(() => f.service.repairAccess(record.id), { code: 'DEPLOYMENT_ACCESS_REPAIR_UNAVAILABLE' });
  f.access.error = 'RUNTIME_UNAUTHORIZED';
  assert.equal((await f.service.repairAccess(record.id)).state, 'TOKEN_PENDING');
  assert.equal(f.calls.filter(([action]) => action === 'update').length, 2);
  await assert.rejects(() => f.service.repairAccess(record.id), { code: 'DEPLOYMENT_ACCESS_REPAIR_PENDING' });
  f.access.ready = true;
  assert.equal((await f.service.refresh(record.id)).state, 'READY');
  assert.equal(f.calls.filter(([action]) => action === 'create').length, 1);
});

async function updatePreview(f, id, revision = 3) {
  const bindings = { modelProfileId: 'model' };
  const build = await f.options.build.build({ agentId: f.input.agentId, revision, metadata: { id: f.input.agentId, local: true, name: 'Updated', revision },
    spec: { runtime: { type: f.preview.runtime }, instructions: { system: `revision-${revision}` }, bindings }, bindings });
  const preview = await f.service.prepareUpdate({ deploymentId: id, buildId: build.id });
  return { ...preview, idempotencyKey: `upgrade-request-${revision}` };
}
function serving(f, preview) {
  f.access.runtimeIdentity = { deploymentVersion: f.remote.Advanced.EnvironmentVariables.find(row => row.Key === 'AGENTKIT_DEPLOYMENT_VERSION')?.Value, format: 'agentkit.runtime-identity/v1', status: 'ready', agentId: preview.agentId, buildId: preview.buildId, bundleSha256: preview.bundleSha256 };
}

test('a running instance with a broken application can be repaired using a new frozen build', async t => {
  const f = await fixture(t, { health: false });
  const initial = await f.service.create(f.request); await f.settled();
  await f.service.refresh(initial.id);
  assert.equal((await f.service.refresh(initial.id)).state, 'STARTING');
  const preview = await updatePreview(f, initial.id);
  f.remote.Basic.ReadyReplicas = 0;
  await assert.rejects(f.service.prepareUpdate({ deploymentId: initial.id, buildId: preview.buildId }), { code: 'DEPLOYMENT_UPDATE_UNAVAILABLE' });
  f.remote.Basic.ReadyReplicas = 1;
  await f.service.applyUpdate(preview); await f.settled();
  // An accepted control-plane update alone cannot establish application readiness.
  assert.equal((await f.service.refresh(initial.id)).state, 'UPDATING');
  serving(f, preview);
  const repaired = createStudioDeployments({ ...f.options, fetchImpl: (url, init) => String(url).endsWith('/health')
    ? Promise.resolve(Response.json({ status: 'ready' })) : f.options.fetchImpl(url, init) });
  const ready = await repaired.refresh(initial.id);
  assert.equal(ready.state, 'READY');
  assert.equal(ready.cloudAgentId, 'ar-cloud-test');
  assert.equal(ready.buildId, preview.buildId);
  assert.equal(f.calls.filter(([action]) => action === 'create').length, 1);
});

test('cloud TLS validation failures remain actionable without exposing transport errors', async t => {
  const f = await fixture(t);
  const initial = await f.service.create(f.request); await f.settled(); await f.service.refresh(initial.id);
  const checked = createStudioDeployments({ ...f.options, fetchImpl: async () => {
    throw Object.assign(new Error('private transport diagnostic'), { cause: { code: 'SELF_SIGNED_CERT_IN_CHAIN' } });
  } });
  const state = await checked.refresh(initial.id);
  assert.equal(state.failure.code, 'DEPLOYMENT_TLS_UNTRUSTED');
  assert.match(state.failure.message, /CA|证书/);
  assert.doesNotMatch(JSON.stringify(state.failure), /private transport diagnostic/);
});

test('recommended image updates can preserve the same frozen Build and cloud instance', async t => {
  const f = await fixture(t);
  const initial = await f.service.create(f.request); await f.settled(); await f.service.refresh(initial.id);
  const catalog = await f.options.client.getBootstrapConfig();
  const next = { ...f.release, id: '0.0.1-next', version: '0.0.1-next', image: f.release.image.replace('a'.repeat(64), 'b'.repeat(64)) };
  const config = catalog.data.Configs['studio.runtime.images.v1']; config.releases.push(next); config.defaultReleaseId = next.id;
  f.options.client.getBootstrapConfig = async () => catalog;
  f.options.portableBundles.prepare = async () => { throw Error('image-only update must reuse the archived resource files'); };
  await assert.rejects(f.service.prepareUpdate({ deploymentId: initial.id, buildId: f.input.buildId }), { code: 'DEPLOYMENT_VERSION_UNCHANGED' });
  const preview = await f.service.prepareUpdate({ deploymentId: initial.id, buildId: f.input.buildId, useRecommendedImage: true });
  assert.equal(preview.image.id, next.id); assert.equal(preview.buildId, f.input.buildId);
  assert.equal(preview.bundleSha256, f.preview.bundleSha256);
  assert.equal(f.calls.filter(([action]) => action === 'create').length, 1);
  await f.service.applyUpdate({ ...preview, idempotencyKey: 'same-build-image-upgrade' }); await f.settled(); serving(f, preview);
  const updated = await f.service.refresh(initial.id);
  assert.equal(updated.state, 'READY'); assert.equal(updated.cloudAgentId, 'ar-cloud-test');
  assert.equal(updated.imageVersion, next.version); assert.equal(updated.buildId, f.input.buildId);
  assert.equal(f.calls.filter(([action]) => action === 'create').length, 1);
});

test('in-place upgrades and exact rollbacks require serving identity; all runtimes preserve history and platform secrets', async t => {
  for (const runtime of ['harness', 'dsh-native', 'codex']) {
    const f = await fixture(t, { runtime });
    const initial = await f.service.create(f.request); await f.settled(); await f.service.refresh(initial.id);
    const preview = await updatePreview(f, initial.id);
    f.remote.Advanced.EnvironmentVariables.push({ Key: 'KSYUN_SECRET_KEY', Value: 'platform-injected', IsSensitive: true });
    const pending = await f.service.applyUpdate(preview); await f.settled();
    assert.equal(pending.state, 'UPDATING');
    const patch = f.calls.filter(([action]) => action === 'update').at(-1)[1];
    assert(patch.EnvironmentVariablePatch.Delete.some(key => key.startsWith('MCP_STUDIO_')));
    assert(!patch.EnvironmentVariablePatch.Delete.includes('KSYUN_SECRET_KEY'));
    assert.equal(f.remote.Advanced.EnvironmentVariables.find(row => row.Key === 'KSYUN_SECRET_KEY').Value, 'platform-injected');
    assert.equal((await f.service.refresh(initial.id)).state, 'UPDATING', 'new control-plane fields and healthy old pod must not pass');
    await assert.rejects(() => f.service.agents.connect('ar-cloud-test'), { code: 'DEPLOYMENT_NOT_READY' });
    serving(f, preview); f.remote.Basic.Status = 'UPDATING';
    assert.equal((await f.service.refresh(initial.id)).state, 'UPDATING', 'do not accept rolling mixed replicas');
    f.remote.Basic.Status = 'RUNNING';
    const ready = await f.service.refresh(initial.id);
    assert.equal(ready.state, 'READY'); assert.equal(ready.buildId, preview.buildId); assert.equal(ready.versions.length, 2);
    assert.equal((await f.service.agents.get('ar-cloud-test')).deployment.versionId, ready.versionId);
    assert.equal((await f.service.agents.recover()).items.length, 2);
    f.access.runtimeIdentity.deploymentVersion = 'old-version';
    assert.equal((await f.service.refresh(initial.id)).state, 'STARTING');
    serving(f, preview); assert.equal((await f.service.refresh(initial.id)).state, 'READY');
    const raw = JSON.parse(await readFile(join(f.root, 'deployments', `${initial.id}.json`)));
    assert.equal(raw.plan.buildId, f.input.buildId, 'creation intent remains immutable');
    const restarted = createStudioDeployments(f.options);
    await restarted.applyUpdate(preview); assert.equal(f.calls.filter(([action]) => action === 'update').length, 2);
    const rollback = await restarted.prepareUpdate({ deploymentId: initial.id, rollbackVersionId: 'initial' });
    assert.equal(rollback.bundleSha256, f.preview.bundleSha256);
    await restarted.applyUpdate({ ...rollback, idempotencyKey: 'rollback-request' }); await f.settled();
    assert.equal((await restarted.refresh(initial.id)).state, 'UPDATING', 'serving the upgrade must not confirm rollback');
    serving(f, rollback);
    const restored = await restarted.refresh(initial.id);
    assert.equal(restored.state, 'READY'); assert.equal(restored.buildId, f.input.buildId); assert.equal(restored.versions.length, 3);
    assert.notEqual(restored.versionId, 'initial'); assert.equal(restored.cloudAgentId, 'ar-cloud-test');
    assert.equal(f.calls.filter(([action]) => action === 'create').length, 1);
    const publicJson = JSON.stringify(await restarted.list());
    for (const hidden of ['credentialScope', 'objectKey', 'storageEndpoint', 'platform-injected', 'model-private', 'test-sk']) assert(!publicJson.includes(hidden));
    assert.equal((await restarted.remove(initial.id)).state, 'DELETED');
  }
});

test('changed previews, foreign mutations and root identity cannot submit updates', async t => {
  const f = await fixture(t); const initial = await f.service.create(f.request); await f.settled(); await f.service.refresh(initial.id);
  await assert.rejects(() => f.service.prepareUpdate({ deploymentId: initial.id, buildId: f.input.buildId }), { code: 'DEPLOYMENT_VERSION_UNCHANGED' });
  const preview = await updatePreview(f, initial.id);
  await assert.rejects(() => f.service.applyUpdate({ ...preview, previewId: 'stale' }), { code: 'DEPLOYMENT_PREVIEW_STALE' });
  f.options.client.inspectIdentity = async () => ({ kind: 'main-account' });
  await assert.rejects(() => f.service.applyUpdate(preview), { code: 'CLOUD_SUBACCOUNT_REQUIRED' });
  f.options.client.inspectIdentity = async () => ({ kind: 'subaccount', accountId: 'owner', userUuid: 'actor' });
  f.remote.Deployment.ArtifactPath = 'foreign';
  await assert.rejects(() => f.service.applyUpdate(preview), { code: 'DEPLOYMENT_PROVENANCE_MISMATCH' });
  assert.equal(f.calls.filter(([action]) => action === 'update').length, 1);
});

test('lost update responses reconcile by serving identity after restart without replaying a cloud write', async t => {
  const f = await fixture(t); const initial = await f.service.create(f.request); await f.settled(); await f.service.refresh(initial.id);
  const preview = await updatePreview(f, initial.id);
  f.access.updateError = Error('private secret from upstream'); f.access.responseLost = true;
  await f.service.applyUpdate(preview); await f.settled();
  assert.equal((await f.service.get(initial.id)).state, 'UPDATE_UNKNOWN');
  const restarted = createStudioDeployments(f.options);
  await restarted.applyUpdate(preview);
  await assert.rejects(() => restarted.applyUpdate({ ...preview, buildId: 'different' }), { code: 'DEPLOYMENT_IDEMPOTENCY_CONFLICT' });
  assert.equal((await restarted.refresh(initial.id)).state, 'UPDATE_UNKNOWN');
  serving(f, preview);
  assert.equal((await restarted.refresh(initial.id)).state, 'READY');
  assert.equal(f.calls.filter(([action]) => action === 'update').length, 2);
  assert(!JSON.stringify(await restarted.list()).includes('private secret'));
});

test('old images cannot advertise an unverifiable update; interrupted pre-submit work can recover without a write', async t => {
  const f = await fixture(t); const initial = await f.service.create(f.request); await f.settled(); await f.service.refresh(initial.id);
  f.release.runtimeIdentity = false;
  await assert.rejects(() => updatePreview(f, initial.id), { code: 'DEPLOYMENT_IMAGE_UPGRADE_REQUIRED' });
  f.release.runtimeIdentity = true;
  const preview = await updatePreview(f, initial.id);
  const store = createDeploymentStore({ storeDir: f.options.storeDir });
  const raw = await store.get(initial.id);
  await store.update(initial.id, { state: 'UPDATING', rollout: { id: 'upd_' + 'c'.repeat(32), status: 'PREPARED', plan: raw.plan } });
  assert.equal((await f.service.refresh(initial.id)).state, 'ACTION_REQUIRED');
  assert.equal((await f.service.refresh(initial.id)).state, 'READY');
  await f.service.applyUpdate(preview); await f.settled(); serving(f, preview);
  assert.equal((await f.service.refresh(initial.id)).state, 'READY');
  assert.equal(f.calls.filter(([action]) => action === 'update').length, 2);
});

/** A cloud Agent deleted from the console answers GetAgent with 404 forever. */
function cloudAgentGone() {
  return Object.assign(new Error('GetAgent 请求失败（404）'), { code: 'SERVER_ACTION_FAILED', status: 404, action: 'GetAgent' });
}

test('deleting a receipt whose cloud Agent was deleted elsewhere retires it locally', async t => {
  const f = await fixture(t);
  const record = await f.service.create(f.request); await f.settled();
  f.control.failNextDetail = cloudAgentGone();
  assert.equal((await f.service.remove(record.id)).state, 'DELETED');
  assert.equal(f.calls.some(([action]) => action === 'delete'), false);
  assert.equal((await f.service.get(record.id)).state, 'DELETED');
});

test('an update preview retires the receipt and explains the deletion instead of leaking the 404', async t => {
  const f = await fixture(t);
  const record = await f.service.create(f.request); await f.settled();
  assert.equal((await f.service.refresh(record.id)).state, 'READY');
  f.control.failNextDetail = cloudAgentGone();
  await assert.rejects(() => f.service.prepareUpdate({ deploymentId: record.id }), { code: 'DEPLOYMENT_CLOUD_DELETED' });
  assert.equal((await f.service.get(record.id)).state, 'DELETED');
});

test('logs and access repair retire the receipt when the cloud Agent is gone', async t => {
  const f = await fixture(t);
  const record = await f.service.create(f.request); await f.settled();
  f.control.failNextDetail = cloudAgentGone();
  await assert.rejects(() => f.service.logs(record.id), { code: 'DEPLOYMENT_CLOUD_DELETED' });
  assert.equal((await f.service.get(record.id)).state, 'DELETED');
  const other = await fixture(t);
  const second = await other.service.create(other.request); await other.settled();
  other.control.failNextDetail = cloudAgentGone();
  await assert.rejects(() => other.service.repairAccess(second.id), { code: 'DEPLOYMENT_CLOUD_DELETED' });
  assert.equal((await other.service.get(second.id)).state, 'DELETED');
});


test('Studio creates and updates KSXC using canonical manifest receipts, without portable or model secrets', async t => {
  const f = await fixture(t, { runtime: 'ksxc', deploymentType: 'ManagedRuntime', health: false, bindings: { modelProfileId: 'ksxc-preference', mcpServers: [] } });
  const creation = await f.service.create(f.request);
  await f.settled();
  const create = f.calls.find(([action]) => action === 'create')[1];
  assert.equal(create.Framework, 'ksxc');
  assert.equal(create.ManagedRuntimeConfig.RuntimeName, 'ksxc');
  assert.equal(create.ManagedRuntimeConfig.RuntimeVersion, f.release.version);
  assert.equal(create.ManagedRuntimeConfig.AuthoringBuildId, undefined);
  assert.equal(create.ManagedRuntimeConfig.AuthoringDefinitionSha256, undefined);
  assert.equal(create.ManagedRuntimeConfig.StudioBundleArtifact, undefined);
  assert.equal(create.KsxcWpsLink, undefined);
  assert.deepEqual(create.ModelConfig, { Mode: 'ksxc', Model: 'ksxc-preference' });
  assert.match(create.ManagedRuntimeConfig.Manifest, /^model: ksxc-preference$/m);
  assert.notEqual(f.remote.Deployment.RuntimeConfig.ManifestSha256, sha256(create.ManagedRuntimeConfig.Manifest));
  delete f.remote.Network;
  delete f.remote.QuickAccess;
  f.remote.DeploymentState.ObservedVersionId = 'stale-version';
  assert.equal((await f.service.refresh(creation.id)).status, 'STARTING');
  f.remote.DeploymentState.ObservedVersionId = f.remote.DeploymentState.DesiredVersionId;
  const ready = await f.service.refresh(creation.id);
  assert.equal(ready.status, 'READY', JSON.stringify(ready.failure));
  const cloud = await f.service.agents.get(ready.cloudAgentId);
  assert.equal(cloud.deployment.model, 'ksxc-preference');
  assert.deepEqual(cloud.deployment.models, ['ksxc-preference']);
  const input = { agentId: f.input.agentId, revision: 3,
    metadata: { id: f.input.agentId, name: 'Agent', local: true, revision: 3 },
    spec: { runtime: { type: 'ksxc' }, instructions: { system: 'New behavior' }, bindings: { modelProfileId: 'ksxc-preference' } },
  };
  const built = await f.options.build.build({ ...input, bindings: input.spec.bindings });
  const preview = await f.service.prepareUpdate({ deploymentId: creation.id, buildId: built.id });
  await f.service.applyUpdate({ deploymentId: creation.id, buildId: built.id, releaseId: preview.releaseId,
    previewId: preview.previewId, idempotencyKey: 'ksxc-update-fixture' });
  await f.settled();
  const update = f.calls.find(([action]) => action === 'update')[1];
  assert.equal(update.DeploymentType, 'ManagedRuntime');
  assert.equal(update.ExpectedVersionId, 'v1');
  assert.equal(update.ManagedRuntimeConfig.AuthoringBuildId, undefined);
  assert.equal(update.ManagedRuntimeConfig.AuthoringDefinitionSha256, undefined);
  assert.match(update.ManagedRuntimeConfig.Manifest, /^prompt: New behavior$/m);
  assert.equal(update.ManagedRuntimeConfig.RuntimeVersion, f.release.version);
  assert.equal(update.ContainerConfig, undefined);
  const updated = await f.service.refresh(creation.id);
  assert.equal(updated.status, 'READY');
  assert.equal(updated.rollout.status, 'SUCCEEDED');
  assert.equal(updated.revision, 3);
  assert.equal(f.calls.some(([action]) => action === 'upload' || action === 'health'), false);

  f.remote.Deployment.RuntimeConfig.ManifestSha256 = 'b'.repeat(64);
  const mismatched = await f.service.refresh(creation.id);
  assert.equal(mismatched.status, 'ACTION_REQUIRED');
  assert.equal(mismatched.failure.code, 'DEPLOYMENT_PROVENANCE_MISMATCH');
});

test('a WPS deployment confirms and sends the Agent association in its single create request', async t => {
  const f = await fixture(t, { runtime: 'ksxc', deploymentType: 'ManagedRuntime', health: false, bindings: { modelProfileId: 'ksxc-preference', mcpServers: [] } });
  const connection = { AgentLinkSupported: true, Status: 'disconnected', Token: 'never-serialize' };
  const service = createStudioDeployments({ ...f.options, serverClientPromise: Promise.resolve({ action: async (name, payload) => {
    if (name === 'GetKsxcConnection') return { data: connection };
    assert.equal(name, 'ListAgentModels');
    assert.deepEqual(payload, { KsxcWpsCatalog: true });
    return { data: { Models: [{ id: 'ksxc-preference' }] } };
  } }) });
  await assert.rejects(service.prepare(f.input), { code: 'KSXC_WPS_CONNECTION_REQUIRED' });
  assert.equal(f.calls.some(([action]) => action === 'create'), false);
  connection.Status = 'connected';
  const preview = await service.prepare(f.input);
  assert.equal(preview.ksxcWpsLink, true);
  assert.ok(!JSON.stringify(preview).includes(connection.Token));
  const request = { ...f.request, previewId: preview.previewId, releaseId: preview.releaseId };
  connection.AgentLinkSupported = false;
  await assert.rejects(service.create(request), { code: 'DEPLOYMENT_PREVIEW_STALE' });
  connection.AgentLinkSupported = true;
  await service.create(request);
  await f.settled();
  const creates = f.calls.filter(([action]) => action === 'create');
  assert.equal(creates.length, 1);
  assert.deepEqual(creates[0][1].KsxcWpsLink, { Action: 'link' });
  assert.ok(!JSON.stringify(creates[0][1]).includes(connection.Token));
  assert.equal(f.calls.some(([action]) => action === 'update'), false);
});

test('KSXC environment credentials are confirmed in memory and reach only the platform create request', async t => {
  const f = await fixture(t, { runtime: 'ksxc', deploymentType: 'ManagedRuntime', health: false,
    bindings: { modelProfileId: 'fixture-ksxc-model', mcpServers: [] } });
  const token = 'ksxc-fixture-credential';
  const environment = [{ Key: 'KSXC_AUTH_TOKEN', Value: token, IsSensitive: true },
    { Key: 'KSXC_BASE_URL', Value: 'https://gateway.example', IsSensitive: false },
    { Key: 'KSXC_COMPANY_CODE', Value: 'fixture-company', IsSensitive: false }];
  const spec = { runtime: { type: 'ksxc', authMode: 'environment' }, instructions: { system: 'Fixture' },
    bindings: { modelProfileId: 'fixture-ksxc-model' } };
  const { id: buildId } = await f.options.build.build({ agentId: f.input.agentId, revision: 3, spec, bindings: spec.bindings });
  const input = { ...f.input, buildId };
  const credentials = { token, baseUrl: 'https://gateway.example', companyCode: 'fixture-company' };
  const drafts = new Map();
  const serverClientPromise = Promise.resolve({
    async action(action, payload) {
      assert.equal(action, 'ListAgentModels');
      if (!payload.KsxcWpsCatalog) assert.deepEqual(payload, { EnvironmentVariables: environment });
      return { data: { Models: [{ id: 'fixture-ksxc-model', name: 'KSXC fixture' }] } };
    },
  });
  const service = createStudioDeployments({ ...f.options, ksxcAuthDrafts: drafts, serverClientPromise });
  const data = { Deployment: {} };
  const routes = createStudioRoutes({}, { ksxcAuthDrafts: drafts, serverClientPromise, deployments: () => service,
    deploymentClientPromise: Promise.resolve({ forAgent: () => ({ get: async () => ({ data }) }) }),
    templateAuthoring: { create: async () => ({ metadata: { id: input.agentId }, spec }) } });
  await assert.rejects(routes.ksxc('ksxc/environment-models', { agentId: input.agentId }), { code: 'KSXC_AUTH_TOKEN_REQUIRED' });
  const author = await routes.agents('agents/create-local', { spec, ksxcCredentials: credentials });
  assert.equal(author.ok, true);
  assert.ok(!JSON.stringify(author).includes(token));
  const models = await routes.ksxc('ksxc/environment-models', { agentId: input.agentId });
  assert.equal(models.value.defaultModel, 'fixture-ksxc-model');
  assert.deepEqual(await routes.ksxc('ksxc/cloud-wps-models', {}), models);
  const update = { agentId: 'ar-fixture', credentials };
  await assert.rejects(routes.ksxc('ksxc/cloud-auth', update), { code: 'KSXC_MANAGED_AGENT_REQUIRED' });
  data.Deployment = { DeploymentType: 'ManagedRuntime', RuntimeConfig: { Name: 'ksxc' } };
  await assert.rejects(routes.ksxc('ksxc/cloud-auth', update), { code: 'KSXC_AUTH_CONFIG_UNAVAILABLE' });
  const preview = await service.prepare(input);
  assert.equal(JSON.stringify(preview).includes(token), false);
  const request = { ...input, previewId: preview.previewId, idempotencyKey: 'ksxc-auth-fixture' };
  await assert.rejects(service.create({ ...request, ksxcCredentials: { token: 'changed-token' } }), { code: 'DEPLOYMENT_PREVIEW_STALE' });
  // User re-entered the same credential in the deployment form.
  const { value: deployment } = await routes.deployments('deployments/create', { ...request, ksxcCredentials: credentials });
  await f.settled();
  await assert.rejects(routes.ksxc('ksxc/environment-models', { agentId: input.agentId }), { code: 'KSXC_AUTH_TOKEN_REQUIRED' });
  const payload = f.calls.find(([action]) => action === 'create')[1];
  assert.deepEqual(payload.Advanced.EnvironmentVariables, environment);
  assert.equal(payload.ManagedRuntimeConfig.Manifest.includes(token), false);
  assert.equal(JSON.stringify(deployment).includes(token), false);
  assert.equal(JSON.stringify(await service.get(deployment.id)).includes(token), false);
});

test('a platform-canonicalized declaration keeps managed provenance for non-KSXC runtimes', async t => {
  const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime',
    systemPrompt: '先确定变更范围和预期行为。\n围绕正确性与回归风险检查代码。' });
  const creation = await f.service.create(f.request); await f.settled();
  const record = JSON.parse(await readFile(join(f.root, 'deployments', `${creation.id}.json`), 'utf8'));
  const manifest = record.plan.managedManifest;
  // Studio serializes a multi-line prompt as a block literal; the platform re-dumps
  // the declaration with PyYAML, which quotes and folds it instead. The canonical
  // bytes therefore never equal the Studio bytes, and neither do the digests.
  assert.match(manifest, /prompt: \|-/);
  const canonical = `# canonicalized by the platform fixture\n${manifest}`;
  assert.notEqual(sha256(canonical), record.plan.managedManifestSha256);
  Object.assign(f.remote.Deployment, {
    ManagedRuntimeConfig: { Manifest: canonical },
    RuntimeConfig: { Name: record.plan.runtime, Version: record.plan.runtimeVersion,
      ImageDigest: record.plan.image.image, ManifestFormat: 'agentengine.dsh-manifest/v1', ManifestSha256: sha256(canonical) },
  });
  f.remote.DeploymentState = { Ready: true, ObservedVersionId: 'v1', DesiredVersionId: 'v1' };
  // The Pod reports the platform-canonical digest it mounted, not the Studio one.
  f.access.runtimeIdentity = { format: 'agentengine.managed-runtime/v1', status: 'ready', agentId: record.plan.agentId,
    versionId: record.plan.runtimeVersion, manifestSha256: sha256(canonical) };
  const ready = await f.service.refresh(creation.id);
  assert.equal(ready.state, 'READY', JSON.stringify(ready.failure));
  assert.equal(ready.failure, null);
  // The declaration itself must still match: only the byte-level comparison is relaxed.
  const changed = canonical.replace('围绕正确性与回归风险检查代码。', '只写风格建议。');
  f.remote.Deployment.ManagedRuntimeConfig.Manifest = changed;
  f.remote.Deployment.RuntimeConfig.ManifestSha256 = sha256(changed);
  const mismatched = await f.service.refresh(creation.id);
  assert.equal(mismatched.state, 'ACTION_REQUIRED');
  assert.equal(mismatched.failure.code, 'DEPLOYMENT_PROVENANCE_MISMATCH');
});

test('managed Native update keeps its instance, uses exact version CAS and waits for the new declaration to serve', async t => {
  const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime', versionedManaged: true });
  const creation = await f.service.create(f.request); await f.settled(); await f.service.refresh(creation.id);
  const input = { agentId: f.input.agentId, revision: 3,
    metadata: { id: f.input.agentId, name: 'Agent', local: true, revision: 3 },
    spec: { runtime: { type: 'dsh-native' }, instructions: { system: 'New behavior' }, bindings: { modelProfileId: 'model' } },
  };
  const built = await f.options.build.build({ ...input, bindings: input.spec.bindings });
  f.control.managedLifecycleEnabled = false;
  await assert.rejects(f.service.prepareUpdate({ deploymentId: creation.id, buildId: built.id }), { code: 'DEPLOYMENT_UPDATE_LIFECYCLE_UNAVAILABLE' });
  f.control.managedLifecycleEnabled = true;
  const preview = await f.service.prepareUpdate({ deploymentId: creation.id, buildId: built.id });
  assert.equal(preview.deploymentType, 'ManagedRuntime');
  assert.equal(preview.runtime, 'dsh-native');
  assert.equal(preview.buildId, built.id);
  const request = { ...preview, idempotencyKey: 'managed-native-update' };
  f.remote.DeploymentState = { Ready: true, DesiredVersionId: 'v0', ObservedVersionId: 'v0' };
  await assert.rejects(f.service.applyUpdate(request), { code: 'DEPLOYMENT_PREVIEW_STALE' });
  assert.equal(f.calls.filter(([action]) => action === 'update').length, 0);
  f.remote.DeploymentState = { Ready: true, DesiredVersionId: 'v1', ObservedVersionId: 'v1' };
  f.control.deferManagedReady = true;
  assert.equal((await f.service.applyUpdate(request)).state, 'UPDATING');
  await f.settled();
  const patch = f.calls.find(([action]) => action === 'update')[1];
  assert.equal(patch.ExpectedVersionId, 'v1');
  assert.match(patch.ClientToken, /^[a-f0-9-]{36}$/);
  assert.match(patch.ManagedRuntimeConfig.Manifest, /New behavior/);
  assert.equal(patch.ManagedRuntimeConfig.RuntimeName, 'dsh-native');
  assert.equal(patch.ContainerConfig, undefined);
  assert.match(patch.EnvironmentVariablePatch.Delete[0], /^MCP_STUDIO_.*_TOKEN$/);
  assert.equal(f.calls.filter(([action]) => action === 'upload').length, 0);
  assert.equal((await f.service.refresh(creation.id)).state, 'UPDATING');
  f.remote.DeploymentState = { Ready: true, DesiredVersionId: 'v3', ObservedVersionId: 'v3' };
  assert.equal((await f.service.refresh(creation.id)).state, 'UPDATING', 'the same manifest from another platform version cannot complete the rollout');
  f.remote.DeploymentState = { Ready: true, DesiredVersionId: 'v2', ObservedVersionId: 'v2' };
  const ready = await f.service.refresh(creation.id);
  assert.equal(ready.state, 'READY');
  assert.equal(ready.cloudAgentId, f.remote.Basic.AgentId);
  assert.equal(ready.buildId, built.id);
  assert.equal(ready.rollout.status, 'SUCCEEDED');
  assert.equal(ready.tokenBound, true);
  assert.equal((await f.service.applyUpdate(request)).state, 'READY');
  assert.equal(f.calls.filter(([action]) => action === 'update').length, 1);
  const rollback = await f.service.prepareUpdate({ deploymentId: creation.id, rollbackVersionId: 'initial' });
  assert.equal(rollback.buildId, f.input.buildId);
  assert.equal(rollback.deploymentType, 'ManagedRuntime');
  const bundledBindings = { ...input.spec.bindings, skills: ['needs-bundle'] };
  const bundled = await f.options.build.build({ ...input, revision: 4, metadata: { ...input.metadata, revision: 4 },
    spec: { ...input.spec, bindings: bundledBindings }, bindings: bundledBindings });
  await assert.rejects(f.service.prepareUpdate({ deploymentId: creation.id, buildId: bundled.id }),
    { code: 'DEPLOYMENT_UPDATE_BUNDLED_UNSUPPORTED' });
});

test('in-place deployment checks Release ownership before confirmation and again before the cloud write', async t => {
  const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime', versionedManaged: true });
  const creation = await f.service.create(f.request);
  await f.settled();
  await f.service.refresh(creation.id);
  const cloudAgentId = f.remote.Basic.AgentId;
  const target = { AgentId: cloudAgentId, RuntimeId: 'stable-runtime', VersionId: 'v1',
    ManifestSha256: f.remote.Deployment.RuntimeConfig.ManifestSha256 };
  const empty = { Contract: 'agentengine.studio-release-history/v1', AgentId: cloudAgentId, AccountId: '123', Environment: 'pre-online',
    Generation: 0, EffectiveReleaseId: null, PendingReleaseId: null, RouteSubmissionEnabled: false, Releases: [] };
  const record = { ReleaseId: 'rel-stable', Generation: 1, Status: 'applied', CreatedAt: '2026-12-01T02:00:00Z',
    AppliedAt: '2026-12-01T02:01:00Z', Candidate: target, Targets: [{ ...target, Weight: 100 }] };
  const active = { ...empty, Generation: 1, EffectiveReleaseId: record.ReleaseId, Releases: [record] };
  let readHistory = async () => { throw new AgentEngineError('SERVER_UNAVAILABLE'); };
  const client = { ...f.options.client, forAgent: id => ({ ...f.options.client.forAgent(id), listReleases: () => readHistory() }) };
  const service = createStudioDeployments({ ...f.options, client });
  const { agentId } = f.input;
  const bindings = { modelProfileId: 'model' };
  const build = await f.options.build.build({ agentId, revision: 3, bindings,
    metadata: { id: agentId, name: 'Agent', local: true, revision: 3 },
    spec: { runtime: { type: 'dsh-native' }, instructions: { system: 'Updated draft' }, bindings } });
  const input = { deploymentId: creation.id, buildId: build.id };

  await assert.rejects(service.prepareUpdate(input), { code: 'DEPLOYMENT_UPDATE_RELEASE_UNCONFIRMED' });
  readHistory = async () => ({ data: active });
  await assert.rejects(service.prepareUpdate(input), { code: 'DEPLOYMENT_UPDATE_RELEASE_MANAGED' });
  readHistory = async () => { throw new AgentEngineError('SERVER_ACTION_NOT_REGISTERED'); };
  const preview = await service.prepareUpdate(input);
  const request = { ...preview, idempotencyKey: 'managed-release-admission-race' };
  readHistory = async () => ({ data: active });
  await assert.rejects(service.applyUpdate(request), { code: 'DEPLOYMENT_UPDATE_RELEASE_MANAGED' });

  let reads = 0;
  readHistory = async () => ({ data: ++reads === 1 ? empty : active });
  assert.equal((await service.applyUpdate(request)).state, 'UPDATING');
  await f.settled();
  assert.equal(reads, 2);
  const rejected = await service.get(creation.id);
  assert.equal(rejected.rollout.status, 'FAILED');
  assert.equal(rejected.failure.code, 'DEPLOYMENT_UPDATE_RELEASE_MANAGED');
  assert.equal(f.calls.filter(([action]) => action === 'update').length, 0);
  assert.equal(f.remote.DeploymentState.ObservedVersionId, 'v1');
});

test('a DSH Native draft-only change sends a new frozen authoring binding without changing its deployed manifest', async t => {
  const bindings = { modelProfileId: 'model', mcpServers: [] };
  const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime', versionedManaged: true, bindings });
  f.control.echoAuthoringBinding = true;
  const creation = await f.service.create(f.request); await f.settled(); await f.service.refresh(creation.id);
  const { agentId, buildId } = f.input;
  const original = f.calls.find(([action]) => action === 'create')[1].ManagedRuntimeConfig;
  await assert.rejects(f.service.prepareUpdate({ deploymentId: creation.id, buildId }), { code: 'DEPLOYMENT_VERSION_UNCHANGED' });

  const scope = { cloudAgentId: f.remote.Basic.AgentId, deploymentId: creation.id };
  const originalSnapshot = await f.service.releaseDefinition({ ...scope, buildId, cloudVersionId: 'v1',
    manifestSha256: f.remote.Deployment.RuntimeConfig.ManifestSha256 });
  const built = await f.options.build.build({ agentId, revision: 3, bindings,
    metadata: { id: agentId, name: 'Agent', local: true, revision: 3 },
    spec: { runtime: { type: 'dsh-native' }, instructions: { system: 'You are a helpful assistant.', task: 'draft-only step' }, bindings } });
  const target = { deploymentId: creation.id, buildId: built.id };
  const echoed = f.remote.Deployment.ManagedRuntimeConfig;
  const legacy = { Manifest: echoed.Manifest };
  for (const unproved of [
    legacy,
    { ...legacy, AuthoringBuildId: echoed.AuthoringBuildId },
    { ...echoed, AuthoringBuildId: built.id },
    { ...echoed, AuthoringDefinitionSha256: 'f'.repeat(64) },
  ]) {
    f.remote.Deployment.ManagedRuntimeConfig = unproved;
    await assert.rejects(f.service.prepareUpdate(target), { code: 'DEPLOYMENT_VERSION_UNCHANGED' });
  }
  f.remote.Deployment.ManagedRuntimeConfig = echoed;
  const preview = await f.service.prepareUpdate(target);
  assert.equal(preview.authoringDefinitionSha256, undefined);
  assert.doesNotMatch(JSON.stringify(preview), /draft-only step/);
  assert.equal(preview.managedManifest, original.Manifest);

  const request = { ...preview, idempotencyKey: 'managed-draft-only-authoring' };
  f.remote.Deployment.ManagedRuntimeConfig = legacy;
  await assert.rejects(f.service.applyUpdate(request), { code: 'DEPLOYMENT_VERSION_UNCHANGED' });
  assert.equal(f.calls.some(([action]) => action === 'update'), false);
  f.remote.Deployment.ManagedRuntimeConfig = echoed;
  assert.equal((await f.service.applyUpdate(request)).state, 'UPDATING');
  await f.settled();
  const [, update] = f.calls.find(([action]) => action === 'update');
  assert.equal(update.ExpectedVersionId, 'v1');
  assert.equal(update.ManagedRuntimeConfig.AuthoringBuildId, built.id);
  assert.equal(update.ManagedRuntimeConfig.Manifest, original.Manifest);
  assert.doesNotMatch(JSON.stringify(update), /draft-only step|DefinitionJson/);
  const updated = await f.service.refresh(creation.id);
  assert.equal(updated.state, 'READY');
  assert.equal(updated.buildId, built.id);
  const snapshot = await f.service.releaseDefinition({ ...scope, buildId: built.id, cloudVersionId: 'v2',
    manifestSha256: f.remote.Deployment.RuntimeConfig.ManifestSha256 });
  assert.match(snapshot.DefinitionJson, /draft-only step/);
  assert.notEqual(snapshot.DefinitionSha256, originalSnapshot.DefinitionSha256);
  assert.equal(snapshot.DefinitionSha256, sha256(snapshot.DefinitionJson));
  assert.equal(snapshot.DefinitionSha256, update.ManagedRuntimeConfig.AuthoringDefinitionSha256);
  const { activeVersion } = await createDeploymentStore({ storeDir: f.options.storeDir }).get(creation.id);
  assert.equal(activeVersion.plan.buildId, built.id);
  assert.equal(activeVersion.plan.authoringDefinitionSha256, snapshot.DefinitionSha256);
  await f.service.applyUpdate(request);
  assert.equal(f.calls.filter(([action]) => action === 'update').length, 1);
});

test('a drifted managed receipt can restore its original frozen build in place', async t => {
  const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime', versionedManaged: true });
  const creation = await f.service.create(f.request); await f.settled(); await f.service.refresh(creation.id);
  const input = { deploymentId: creation.id, buildId: f.input.buildId };
  await assert.rejects(() => f.service.prepareUpdate(input), { code: 'DEPLOYMENT_VERSION_UNCHANGED' });
  const original = f.remote.Deployment.ManagedRuntimeConfig.Manifest;
  const foreign = original.replace('You are a helpful assistant.', 'Foreign behavior.');
  f.remote.Deployment.ManagedRuntimeConfig = { Manifest: foreign };
  f.remote.Deployment.RuntimeConfig.ManifestSha256 = sha256(foreign);
  f.remote.DeploymentState = { Ready: true, DesiredVersionId: 'v2', ObservedVersionId: 'v2' };
  await assert.rejects(() => f.service.prepareUpdate(input), { code: 'DEPLOYMENT_PROVENANCE_MISMATCH' });
  assert.equal((await f.service.get(creation.id)).state, 'ACTION_REQUIRED');

  const preview = await f.service.prepareUpdate(input);
  assert.equal(preview.deploymentId, creation.id);
  assert.equal(preview.buildId, f.input.buildId);
  assert.equal((await f.service.applyUpdate({ ...preview, idempotencyKey: 'managed-native-repair' })).state, 'UPDATING');
  await f.settled();
  const ready = await f.service.refresh(creation.id);
  const updates = f.calls.filter(([action]) => action === 'update');
  assert.equal(updates.length, 1);
  assert.equal(updates[0][1].ExpectedVersionId, 'v2');
  assert.equal(f.remote.Deployment.ManagedRuntimeConfig.Manifest, original);
  assert.equal(f.remote.DeploymentState.ObservedVersionId, 'v3');
  assert.equal(ready.state, 'READY');
  assert.equal(ready.buildId, f.input.buildId);
});

test('definitive ManagedRuntime rejections do not leave an unknown cloud write', async t => {
  for (const code of ['DEPLOYMENT_PREVIEW_STALE', 'DEPLOYMENT_UPDATE_RELEASE_MANAGED', 'SERVER_ACTION_FAILED']) {
    await t.test(code, async t => {
      const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime', versionedManaged: true });
      const creation = await f.service.create(f.request); await f.settled(); await f.service.refresh(creation.id);
      const { agentId } = f.input;
      const bindings = { modelProfileId: 'model' };
      const built = await f.options.build.build({ agentId, revision: 3, bindings,
        metadata: { id: agentId, name: 'Agent', local: true, revision: 3 },
        spec: { runtime: { type: 'dsh-native' }, instructions: { system: 'New behavior' }, bindings } });
      const input = { deploymentId: creation.id, buildId: built.id };
      const preview = await f.service.prepareUpdate(input);
      const request = { ...preview, idempotencyKey: 'managed-native-rejected' };
      f.access.updateError = new AgentEngineError(code, 'request rejected', { status: 409, action: 'UpdateAgent' });
      assert.equal((await f.service.applyUpdate(request)).state, 'UPDATING');
      await f.settled();
      const rejected = await f.service.get(creation.id);
      const writes = () => f.calls.filter(([action]) => action === 'update').map(([, patch]) => patch);
      assert.equal(rejected.failure.code, code);
      assert.equal(writes().length, 1);
      assert.equal((await f.service.applyUpdate(request)).state, rejected.state);
      assert.equal(writes().length, 1);

      if (code === 'SERVER_ACTION_FAILED') {
        assert.equal(rejected.state, 'UPDATE_UNKNOWN');
        assert.equal(rejected.rollout.status, 'UNKNOWN');
        assert.equal((await f.service.refresh(creation.id)).state, 'UPDATE_UNKNOWN');
        await assert.rejects(() => f.service.prepareUpdate(input), { code: 'DEPLOYMENT_UPDATE_UNAVAILABLE' });
        return;
      }

      assert.equal(rejected.state, 'ACTION_REQUIRED');
      assert.equal(rejected.rollout.status, 'FAILED');
      if (code === 'DEPLOYMENT_UPDATE_RELEASE_MANAGED') {
        assert.equal(f.remote.DeploymentState.ObservedVersionId, 'v1');
        return;
      }
      assert.equal(rejected.failure.message, '云端运行版本已变化，请重新检查部署');
      f.access.updateError = null;
      f.remote.DeploymentState = { Ready: true, DesiredVersionId: 'v2', ObservedVersionId: 'v2' };
      await assert.rejects(() => f.service.prepareUpdate({ ...input, buildId: f.input.buildId }), { code: 'DEPLOYMENT_VERSION_UNCHANGED' });
      const retry = await f.service.prepareUpdate(input);
      assert.notEqual(retry.previewId, preview.previewId);
      await f.service.applyUpdate({ ...retry, idempotencyKey: 'managed-native-rechecked' });
      await f.settled();
      assert.deepEqual(writes().map(patch => patch.ExpectedVersionId), ['v1', 'v2']);
      assert.notEqual(writes()[0].ClientToken, writes()[1].ClientToken);
      assert.equal((await f.service.refresh(creation.id)).state, 'READY');
    });
  }
});

test('a scope drift names the field that changed', async t => {
  const f = await fixture(t);
  const initial = await f.service.create(f.request); await f.settled(); await f.service.refresh(initial.id);
  const input = { agentId: f.input.agentId, revision: 3,
    metadata: { id: f.input.agentId, name: 'Agent', local: true, revision: 3 },
    spec: { runtime: { type: 'harness' }, instructions: { system: 'New behavior' }, bindings: { modelProfileId: 'model' } },
  };
  const built = await f.options.build.build({ ...input, bindings: input.spec.bindings });
  f.values.cloudBucket = 'another-bucket';
  await assert.rejects(() => f.service.prepareUpdate({ deploymentId: initial.id, buildId: built.id }), error => {
    assert.equal(error.code, 'DEPLOYMENT_UPDATE_SCOPE_CHANGED');
    assert.match(error.message, /存储桶（private-test → another-bucket）/);
    return true;
  });
});
