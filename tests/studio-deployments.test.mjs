import test from 'node:test';
import { parse } from 'yaml';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStudioBuild } from '../src/studio-build.mjs';
import { submitAgentBuild } from '../src/build-operation.mjs';
import { createAgentCatalog } from '../src/agent-catalog.mjs';
import { createAgentStore } from '../src/agent-store.mjs';
import { createPortableBundles, verifyPortableBundle } from '../src/portable-bundle.mjs';
import { createOperationManager } from '../src/studio-operations.mjs';
import { createStudioDeployments } from '../src/studio-deployments.mjs';
import { createDeploymentPublications } from '../src/deployment-publications.mjs';
import { createStudioRoutes } from '../src/host/routes/index.mjs';
import { createAgentRoutes } from '../src/host/routes/agents.mjs';
import { createDeploymentRoutes } from '../src/host/routes/deployments.mjs';
import { createModelService } from '../src/model-service.mjs';
import { createAgentModelSelection } from '../src/host/services/model-selection.mjs';
import { cloudAgentModels, MANAGED_CLOUD_MODEL } from '../src/cloud-chat-contract.mjs';
import { localPublicationStatus } from '../src/agent-workbench-status.mjs';
import { summarizeDeployment } from '../src/host/services/agent-workbench-projection.mjs';
import { createDeploymentStore, credentialScopes } from '../src/deployment-store.mjs';
import { resolveDeploymentCredentials } from '../src/deployment-credentials.mjs';
import { createDeploymentConversation } from '../src/deployment-conversation.mjs';
import { AgentEngineError } from '../src/server-client.mjs';
import { CLOUD_PROVIDER, deploymentSessionId } from '../src/deployment-agents.mjs';
import { sha256 } from '../src/portable-resources.mjs';
import { createRuntimeResponsesContract } from '../src/runtime-responses-contract.mjs';
import { createRuntimeResponsesStream } from '../src/runtime-responses-stream.mjs';
import { modelCredentialName } from '../src/client/dsh/model-bridge.mjs';
import { createLocalMcpStore } from '../src/local-mcp-store.mjs';
import { createLocalResourceAdapters } from '../src/local-resource-adapters.mjs';
import { createSkillDiscovery } from '../src/skill-discovery.mjs';
import { parseManagedRuntimeManifest } from '../src/managed-runtime-manifest.mjs';
import { readCloudDeclarationDraft } from '../src/agent-draft-recovery.mjs';
import { validateDesktopKsxcAgent } from '../src/host/services/ksxc.mjs';
import { managedResourceBindings } from '../src/managed-resource-contract.mjs';
import { createMcpLoopbackService } from './fixtures/mcp-loopback-service.mjs';

async function fixture(t, { environment = 'pre-online', runtime = 'harness', deploymentType = 'Container', versionedManaged = false, credentialName = 'MODEL_KEY', bindings: bindingOverrides = {}, systemPrompt = 'You are a helpful assistant.', studioDeployment, modelProfile, createError, responseLost = false, health = true, gatewayHealth = false, authReady = true, initialStatus = 'RUNNING', uploadDelayMs = 0, customMcp, cloudMcp } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'studio-deploy-')); t.after(() => rm(root, { force: true, recursive: true }));
  const agentId = 'ar-local-1234567890abcdef', cloudAgentId = 'ar-cloud-test';
  const values = { cloudServerUrl: 'https://aicp.api.ksyun.com', cloudRegion: environment === 'online' ? 'cn-beijing-6' : 'pre-online', cloudAccessKey: 'test-ak', cloudSecretKey: 'test-sk', cloudBucket: deploymentType === 'ManagedRuntime' ? '' : 'private-test' };
  const configuration = { resolve: async () => ({ values }) };
  const profile = { id: 'model', provider: 'ksyun', modelName: 'bound-model', baseUrl: 'https://model.example/v1', credentialName, apiKey: 'model-private', ...modelProfile };
  const mcp = { resourceId: 'search', endpoint: 'https://search.example/mcp', apiKey: 'search-private' };
  const models = { profile: async () => profile };
  const build = createStudioBuild({ storeDir: root }), bindings = { modelProfileId: 'model', mcpServers: ['search'], ...bindingOverrides };
  let adapters = { describeMcp: async () => mcp }, credentials;
  if (bindings.mcpServers.some(ref => ref?.authMode === 'oauth')) {
    adapters = createLocalResourceAdapters({ resourceStore: { get: async id => id === 'search' ? mcp : undefined } });
    t.after(() => adapters.close());
  } else if (cloudMcp) {
    bindings.mcpServers = [cloudMcp.binding];
    credentials = cloudMcp.credentials;
    adapters = createLocalResourceAdapters({ serverClient: cloudMcp.serverClient, credentials });
    t.after(() => adapters.close());
  }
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
  const built = await build.build({ agentId, revision: 2, metadata: { id: agentId, name: 'Agent', local: true, revision: 2 }, spec: { runtime: { type: runtime }, instructions: { system: systemPrompt }, bindings, ...(studioDeployment ? { studioDeployment } : {}) }, bindings });
  const portableBundles = createPortableBundles({ storeDir: root, build, models, adapters, configuration });
  const ksxc = runtime === 'ksxc';
  const release = { id: '0.0.1-test', version: '0.0.1-test', label: 'Test', channel: environment === 'online' ? 'stable' : 'preview', enabled: true, runtimeIdentity: true, image: `hub-vpc-cn-beijing-6.kce.ksyun.com/test/runtime@sha256:${'a'.repeat(64)}`,
    platform: 'linux/amd64', port: 8080, runtimes: ksxc ? ['ksxc'] : ['harness', 'dsh-native', 'codex'], bundleFormat: ksxc ? 'agentengine.dsh-manifest/v1' : 'agentkit.portable-bundle/v1', minimumStudioVersion: '0.0.1', notices: ['Preview'] };
  const calls = [], remote = {}, key = 'platform-private-runtime-token', access = { ready: authReady, error: 'UNAUTHORIZED' };
  const managedVersions = new Map();
  const control = { failNextDetail: null, managedLifecycleEnabled: versionedManaged || ksxc };
  let deleted = false;
  const setManagedReceipt = (config, version) => {
    if (!Object.hasOwn(config, 'StudioBundleArtifact')) config = { ...config, StudioBundleArtifact: remote.Deployment.RuntimeConfig.StudioBundleArtifact ?? null };
    managedVersions.set(version, config);
    const Manifest = '# normalized by platform fixture\n' + config.Manifest;
    Object.assign(remote.Deployment, { ManagedRuntimeConfig: { Manifest }, RuntimeConfig: { ...remote.Deployment.RuntimeConfig,
      Name: config.RuntimeName, Version: config.RuntimeVersion, ImageDigest: release.image, StudioBundleArtifact: config.StudioBundleArtifact,
      ManifestFormat: 'agentengine.dsh-manifest/v1', ManifestSha256: sha256(Manifest),
    } });
    remote.DeploymentState = { Ready: true, ObservedVersionId: version, DesiredVersionId: version };
  };
  const client = {
    checkDeploymentPermission: async () => ({}),
    inspectIdentity: async () => ({ kind: 'subaccount', accountId: deploymentType === 'ManagedRuntime' ? '123' : 'owner', userUuid: 'actor', userName: 'operator' }),
    getBootstrapConfig: async ({ runtime: framework } = {}) => ({ data: { Product: 'agentkit-studio', ClientType: 'studio', Region: 'cn-beijing-6', Environment: environment, Framework: framework,
      Capabilities: { ContainerStorage: { Contract: 'agentengine.container-storage/v1',
        Frameworks: ['harness', 'codex', ...(framework === 'ksxc' && control.managedLifecycleEnabled ? ['ksxc'] : [])],
        MinSizeGi: 20, MaxSizeGi: 500, MaxReplicas: 1, PaymentType: 'Daily' } }, Configs: { 'studio.runtime.images.v1': {
      format: 'agentkit.runtime-images/v1', environment, region: 'cn-beijing-6', defaultReleaseId: release.id, releases: [release],
    } } } }),
    createAgent: async payload => {
      calls.push(['create', payload]);
      if (createError && !responseLost) throw createError;
      const managed = payload.DeploymentType === 'ManagedRuntime';
      Object.assign(remote, { Basic: { AgentId: cloudAgentId, Name: payload.Name, Status: initialStatus, ReadyReplicas: initialStatus === 'RUNNING' ? 1 : 0 },
        Deployment: managed
          ? { DeploymentType: 'ManagedRuntime', ArtifactPath: payload.ManagedRuntimeConfig && release.image, RuntimeConfig: { Name: payload.ManagedRuntimeConfig.RuntimeName, Version: payload.ManagedRuntimeConfig.RuntimeVersion, ...(payload.ManagedRuntimeConfig.StudioBundleArtifact ? { StudioBundleArtifact: payload.ManagedRuntimeConfig.StudioBundleArtifact } : {}) }, Storage: payload.Storage }
          : { DeploymentType: 'Container', ArtifactPath: payload.ContainerConfig.ImageAddr, Storage: payload.Storage }, Advanced: { EnvironmentVariables: payload.Advanced.EnvironmentVariables },
        Network: { PublicEndpoint: `https://${cloudAgentId}.agent${environment === 'online' ? '' : '-pre'}.kspmas.ksyun.com` }, QuickAccess: { ApiKey: key } });
      if (managed && (ksxc || versionedManaged)) setManagedReceipt(payload.ManagedRuntimeConfig, 'v1');
      if (control.deferInitialVersion) remote.DeploymentState = { Ready: false };
      if (createError) throw createError;
      return { data: { AgentId: cloudAgentId } };
    },
    findByName: async () => ({ data: { Agents: remote.Basic ? [remote] : [] } }),
    forAgent: id => {
      assert.equal(id, cloudAgentId);
      return {
        get: async input => {
          if (input?.IncludeApiKey) control.keyReads = (control.keyReads || 0) + 1;
          if (control.failNextDetail) { const error = control.failNextDetail; control.failNextDetail = null; throw error; }
          if (deleted) throw Object.assign(Error('missing'), { status: 404 });
          return { data: remote };
        },
        update: async patch => {
          calls.push(['update', patch]);
          if (access.updateError && !access.responseLost) throw access.updateError;
          if (patch.DeploymentType === 'ManagedRuntime') {
            const previous = remote.DeploymentState.ObservedVersionId;
            assert.equal(patch.ExpectedVersionId, previous);
            const target = 'v' + (Number(previous.slice(1)) + 1);
            remote.Basic.Description = patch.Description;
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
        rollbackVersion: async (patch, { requestId }) => {
          calls.push(['rollback', patch]);
          const previous = remote.DeploymentState.ObservedVersionId;
          assert.equal(patch.ExpectedVersionId, previous);
          assert.equal(patch.ClientToken, requestId);
          assert.ok(managedVersions.has(patch.TargetVersionId));
          setManagedReceipt(managedVersions.get(patch.TargetVersionId), patch.TargetVersionId);
          if (access.rollbackError) throw access.rollbackError;
          return { data: { AgentId: id, TargetVersionId: patch.TargetVersionId, Status: 'UPDATING', Noop: false } };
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
      await control.onUpload?.();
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

test('first publication can reuse an explicitly confirmed Starflow connection without passing its public endpoint', async t => {
  const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime', versionedManaged: true,
    modelProfile: { connectionName: 'Selected gateway', baseUrl: 'https://kspmas.ksyun.com/v1/', protocol: 'openai-responses' } });
  const { agentId } = f.input;
  const draft = { metadata: { id: agentId, local: true, name: 'Publication test', revision: 3 },
    spec: { runtime: { type: 'dsh-native' }, instructions: { system: 'First publication' }, bindings: { modelProfileId: 'model' },
      studioDeployment: { cpu: 2, memoryGiB: 8, useLocalModel: true } } };
  // Both connections expose the same model. The default must never supply the selected connection's credential.
  const profiles = [{ ...f.profile, id: 'other', credentialName: 'OTHER', default: true }, f.profile];
  const models = createModelService({ configuration: { resolve: async () => ({ values: { modelProfiles: profiles } }) },
    credentials: { resolve: async name => ({ value: name === 'OTHER' ? 'other-private' : f.profile.apiKey }) } });
  const service = createStudioDeployments({ ...f.options, models, localStore: { get: async () => draft, getRevision: async () => draft } });
  const selection = { agentId, revision: 3, deploymentId: null };
  const publish = preview => service.publish({ ...selection, previewId: preview.previewId, requestId: randomUUID() });
  const preview = await service.preparePublication(selection);
  assert.match(preview.localModel, /Selected gateway.*星流内网/);
  assert.ok(!JSON.stringify(preview).includes(f.profile.apiKey));
  f.profile.apiKey = 'rotated-private';
  await assert.rejects(publish(preview), { code: 'PUBLICATION_PREVIEW_CHANGED' });
  assert.ok(!f.calls.some(([action]) => action === 'create'));
  await publish(await service.preparePublication(selection));
  await f.settled();
  const [[, payload]] = f.calls.filter(([action]) => action === 'create');
  assert.deepEqual(payload.ModelConfig, { Model: 'bound-model', Mode: 'aicp', ApiKey: f.profile.apiKey });
  assert.equal(parse(payload.ManagedRuntimeConfig.Manifest).model, payload.ModelConfig.Model);
  const [record] = (await service.publications(agentId)).items;
  draft.metadata.revision++;
  draft.spec.instructions.system = 'Edited publication';
  const edit = { ...selection, revision: draft.metadata.revision, deploymentId: record.deploymentId };
  const update = await service.preparePublication(edit);
  assert.equal(update.localModel, undefined);
  await service.publish({ ...edit, previewId: update.previewId, requestId: randomUUID() });
  await f.settled();
  const [[, patch]] = f.calls.filter(([action]) => action === 'update');
  assert.equal(patch.ModelConfig, undefined);
  for (const file of await readdir(f.root, { recursive: true, withFileTypes: true })) {
    if (file.isFile()) assert.ok(!(await readFile(join(file.parentPath, file.name))).includes(f.profile.apiKey), file.name);
  }
});

test('custom model reuse binds the endpoint and key to the preview and refuses an invalid or substituted profile', async t => {
  const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime',
    studioDeployment: { cpu: 2, memoryGiB: 8, useLocalModel: true },
    modelProfile: { provider: 'openai-compatible', baseUrl: 'https://model.example/team/v1/' } });
  assert.ok(!JSON.stringify(f.preview).includes(f.profile.apiKey));
  assert.ok(f.preview.warnings.some(item => item.includes('https://model.example')));
  const original = { enabled: true, headers: {}, protocol: 'openai-chat', ...f.profile };
  for (const invalid of [{ id: 'default' }, { enabled: false }, { headers: { Authorization: 'custom' } },
    { protocol: 'anthropic-messages' }, { protocol: 'openai-responses' }, { baseUrl: 'https://localhost/v1' }, { baseUrl: 'http://model.example/v1' },
    { apiKey: '********' }, { apiKey: '' }]) {
    Object.assign(f.profile, original, invalid);
    await assert.rejects(f.service.prepare(f.input), { code: 'apiKey' in invalid ? 'MODEL_CREDENTIAL_MISSING' : 'MANAGED_RUNTIME_MODEL_INVALID' });
  }
  Object.assign(f.profile, original, { baseUrl: 'https://model.example/different/v1' });
  await assert.rejects(f.service.create(f.request), { code: 'DEPLOYMENT_PREVIEW_STALE' });
  Object.assign(f.profile, original);
  await f.service.create(f.request);
  await f.settled();
  const [[, payload]] = f.calls.filter(([action]) => action === 'create');
  assert.deepEqual(payload.ModelConfig, { Mode: 'custom', Endpoint: 'https://model.example/team/v1', Model: 'bound-model', ApiKey: f.profile.apiKey });
});

test('one-click publication confirms history and can republish to the same instance after an external rollback', async t => {
  const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime', versionedManaged: true });
  const { agentId } = f.input;
  const draft = { metadata: { id: agentId, local: true, name: 'Publication test', revision: 3 },
    spec: { runtime: { type: 'dsh-native' }, instructions: { system: 'First publication' }, bindings: { modelProfileId: 'model', mcpServers: ['search'] },
      studioDeployment: { cpu: 2, memoryGiB: 8 } } };
  const localStore = { get: async id => id === agentId ? draft : null,
    getRevision: async (id, revision) => id === agentId && revision === draft.metadata.revision ? draft : null };
  const service = createStudioDeployments({ ...f.options, localStore });
  const routes = createDeploymentRoutes({ deployments: async () => service });
  const read = async () => (await routes('deployments/publications', { agentId })).value.items;
  const confirmation = async (deploymentId, verify = () => {}) => {
    const input = { agentId, revision: draft.metadata.revision, deploymentId };
    const { value: preview } = await routes('deployments/preparePublication', input);
    verify(preview.comparison);
    return { ...input, previewId: preview.previewId, requestId: randomUUID() };
  };
  const publish = async input => (await routes('deployments/publish', input)).value;
  const writes = () => f.calls.filter(([action]) => action === 'create' || action === 'update');

  const create = await confirmation(null, ({ running, candidate }) => {
    assert.equal(running, null);
    assert.equal(candidate.revision, 3);
    assert.equal(candidate.model, 'bound-model');
    assert.equal(candidate.resources.memoryGiB, 8);
    assert.deepEqual(candidate.bindings.mcpServers, ['search']);
    assert.equal(candidate.permissions.execution, 'workspace-write');
  });
  assert.equal(writes().length, 0);
  f.control.deferInitialVersion = true;
  const first = await Promise.all([publish(create), publish(create)]);
  assert.equal(first[0].id, first[1].id);
  await f.settled();
  f.control.deferInitialVersion = false;
  const [waiting] = await read();
  assert.equal(waiting.deploymentState, 'READY');
  assert.equal(waiting.state, 'running', 'the instance can start before its version receipt arrives');
  assert.equal(waiting.platformVersionId, undefined);
  f.remote.DeploymentState = { Ready: true, DesiredVersionId: 'v1', ObservedVersionId: 'v1' };
  await service.refresh(waiting.deploymentId);
  const [created] = await read();
  assert.equal(created.state, 'succeeded');
  assert.equal(created.platformVersionId, 'v1');
  assert.equal(created.mode, 'create');
  assert.equal(created.image, f.release.image);
  assert.ok(Number.isFinite(Date.parse(created.confirmedAt)));
  assert.ok(Number.isFinite(Date.parse(created.submittedAt)));
  assert.deepEqual(created.events.map(event => event.stage), ['build', 'deploy']);
  assert.match(writes()[0][1].ManagedRuntimeConfig.Manifest, /First publication/);
  assert.deepEqual(writes().map(([action]) => action), ['create']);
  assert.equal(writes()[0][1].Name, 'Publication test');
  await assert.rejects(confirmation(null), { code: 'PUBLICATION_TARGET_REQUIRED' });

  draft.metadata.revision = 4;
  draft.spec.instructions.system = 'Updated publication';
  draft.spec.bindings.mcpServers = [];
  draft.spec.studioDeployment = { cpu: 8, memoryGiB: 16 };
  f.remote.Deployment.Resource = { Cpu: 4, Memory: 8 };
  const update = await confirmation(created.deploymentId, ({ running, candidate }) => {
    assert.equal(running.versionId, 'v1');
    assert.equal(running.revision, 3);
    assert.equal(running.model, 'bound-model');
    assert.deepEqual(running.bindings.mcpServers, ['search']);
    assert.equal(running.resources.cpu, 4);
    assert.equal(candidate.revision, 4);
    assert.equal(candidate.resources.cpu, 2);
    assert.equal(candidate.resources.memoryGiB, 8);
    assert.deepEqual(candidate.bindings.mcpServers, []);
  });
  f.remote.DeploymentState = { Ready: true, DesiredVersionId: 'v0', ObservedVersionId: 'v0' };
  await assert.rejects(publish(update), { code: 'PUBLICATION_PREVIEW_CHANGED' });
  assert.deepEqual(writes().map(([action]) => action), ['create']);

  f.remote.DeploymentState = { Ready: true, DesiredVersionId: 'v1', ObservedVersionId: 'v1' };
  f.control.deferManagedReady = true;
  const submitted = await publish(update);
  await f.settled();
  const [pending, original] = await read();
  assert.equal(pending.state, 'running');
  assert.equal(pending.stage, 'verify');
  assert.equal(pending.mode, 'update');
  assert.equal(pending.previousPlatformVersionId, 'v1');
  assert.equal(pending.targetPlatformVersionId, 'v2');
  assert.equal(pending.confirmedAt, undefined);
  assert.equal(original.platformVersionId, 'v1');
  assert.equal(original.confirmedAt, created.confirmedAt);
  assert.equal(pending.platformVersionId, undefined);
  assert.equal(writes()[1][1].ExpectedVersionId, 'v1');
  assert.match(writes()[1][1].ManagedRuntimeConfig.Manifest, /Updated publication/);
  const now = Date.now();
  const clock = t.mock.method(Date, 'now', () => now + 181_000);
  try {
    const [expired] = await read();
    assert.equal(expired.id, submitted.id);
    assert.equal(expired.state, 'unknown');
    assert.equal(expired.platformVersionId, undefined);
    assert.match(expired.failure.message, /核对部署结果/);
    assert.equal(writes().length, 2);
  } finally { clock.mock.restore(); }

  f.remote.DeploymentState = { Ready: true, DesiredVersionId: 'v2', ObservedVersionId: 'v2' };
  await service.refresh(created.deploymentId);
  const [updated] = await read();
  assert.equal(updated.id, submitted.id);
  assert.equal(updated.state, 'succeeded');
  assert.equal(updated.platformVersionId, 'v2');
  assert.ok(Number.isFinite(Date.parse(updated.confirmedAt)));
  assert.equal(updated.cloudAgentId, created.cloudAgentId);
  assert.equal(updated.deploymentId, created.deploymentId);
  assert.equal((await publish(update)).id, submitted.id);
  assert.deepEqual(writes().map(([action]) => action), ['create', 'update']);
  await assert.rejects(confirmation(created.deploymentId), { code: 'PUBLICATION_VERSION_UNCHANGED' });

  // Reconcile the externally restored v1 without changing the r4 draft, then
  // update that same Agent using v1 CAS.
  f.control.deferManagedReady = false;
  const requestId = randomUUID();
  await f.options.client.forAgent(created.cloudAgentId).rollbackVersion({
    ExpectedVersionId: 'v2', TargetVersionId: 'v1', ClientToken: requestId,
  }, { requestId });
  const restored = await service.refresh(created.deploymentId);
  assert.equal(restored.state, 'READY');
  assert.equal(restored.versionId, 'initial');
  assert.equal(restored.revision, 3);
  assert.equal(restored.versions.length, 2);
  const rolledBack = await confirmation(created.deploymentId, ({ running, candidate }) => {
    assert.equal(running.versionId, 'v1');
    assert.equal(running.revision, 3);
    assert.deepEqual(running.bindings.mcpServers, ['search']);
    assert.equal(candidate.revision, 4);
  });
  f.remote.DeploymentState.ObservedVersionId = 'unrelated';
  f.remote.DeploymentState.DesiredVersionId = 'unrelated';
  // The declaration still matches the restored receipt, but the confirmation
  // is bound to v1. A changed declaration also fails the provenance check.
  await assert.rejects(publish(rolledBack), { code: 'PUBLICATION_PREVIEW_CHANGED' });
  const config = f.remote.Deployment.ManagedRuntimeConfig;
  const before = config.Manifest;
  config.Manifest = before.replace('First publication', 'Foreign publication');
  f.remote.Deployment.RuntimeConfig.ManifestSha256 = sha256(config.Manifest);
  await assert.rejects(publish(rolledBack), { code: 'DEPLOYMENT_PROVENANCE_MISMATCH' });
  assert.equal(writes().length, 2);
  config.Manifest = before;
  f.remote.Deployment.RuntimeConfig.ManifestSha256 = sha256(before);
  f.remote.DeploymentState.ObservedVersionId = 'v1';
  f.remote.DeploymentState.DesiredVersionId = 'v1';
  const republished = await publish(rolledBack);
  await f.settled();
  assert.deepEqual(writes().map(([action]) => action), ['create', 'update', 'update']);
  assert.equal(writes().at(-1)[1].ExpectedVersionId, 'v1');
  assert.match(writes().at(-1)[1].ManagedRuntimeConfig.Manifest, /Updated publication/);
  assert.equal((await service.refresh(created.deploymentId)).state, 'READY');
  assert.equal((await read()).find(item => item.id === republished.id)?.state, 'succeeded');

  f.values.cloudAccessKey = 'other-account';
  assert.deepEqual(await read(), []);
});

test('an external version binds a new managed conversation, never the frozen publication (#24406)', async t => {
  const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime', versionedManaged: true });
  const { id } = await f.service.create(f.request);
  await f.settled();
  const original = await f.service.refresh(id);
  const agentId = original.cloudAgentId;
  const agent = { metadata: { id: agentId, name: f.remote.Basic.Name, revision: 1, local: false, status: 'RUNNING' },
    managedRuntime: true, source: 'agentengine-managed-runtime', spec: { runtime: { type: 'dsh-native' } },
    deployment: { ...f.remote.Deployment, available: true, state: 'RUNNING', observedVersionId: 'v1' } };
  const service = createStudioDeployments({ ...f.options, serverClientPromise: Promise.resolve({
    getAgent: async () => agent,
    action: async () => ({ data: { Agent: { AgentId: agentId }, AuthorizationScopeKey: 'scope', Stream: true,
      ApiFormats: ['responses'], Modules: ['Chat'] } }),
  }) });
  const read = () => service.agents.get(agentId, { conversation: true });
  const store = createDeploymentStore({ storeDir: f.options.storeDir });
  await store.update(id, { platformVersionId: undefined, manifestSha256: undefined });
  const beforeReceipt = await read();
  assert.equal(beforeReceipt.source, 'studio-deployment');
  assert.equal((await service.refresh(id)).platformVersionId, 'v1');
  const afterReceipt = await read();
  assert.equal(afterReceipt.source, beforeReceipt.source);
  assert.equal(afterReceipt.deployment.versionId, beforeReceipt.deployment.versionId);
  // A Web edit may change only metadata. Even an identical manifest must
  // not reconnect a previous session to another platform version.
  const firstState = f.remote.DeploymentState;
  assert.equal((await service.agents.connect(agentId, { conversation: true })).managedIdentity.versionId, 'v1');
  f.remote.DeploymentState = { Ready: true, DesiredVersionId: 'metadata-only', ObservedVersionId: 'metadata-only' };
  await assert.rejects(service.agents.connect(agentId, { conversation: true }), { code: 'DEPLOYMENT_NOT_READY' });
  f.remote.DeploymentState = firstState;
  const originalName = agent.metadata.name;
  agent.metadata.name = f.remote.Basic.Name = 'Rename only';
  assert.equal((await read()).source, 'agentengine-managed-runtime');
  await assert.rejects(service.agents.connect(agentId), { code: 'DEPLOYMENT_PROVENANCE_MISMATCH' });
  agent.metadata.name = f.remote.Basic.Name = originalName;
  await f.options.client.forAgent(agentId).update({ DeploymentType: 'ManagedRuntime', ExpectedVersionId: 'v1',
    ManagedRuntimeConfig: { RuntimeName: 'dsh-native', RuntimeVersion: f.release.version,
      Manifest: f.remote.Deployment.ManagedRuntimeConfig.Manifest.replace('helpful assistant', 'Web assistant') } });
  Object.assign(agent.deployment, f.remote.Deployment, { observedVersionId: 'v2' });
  assert.equal((await read()).source, 'agentengine-managed-runtime');
  agent.metadata.name = f.remote.Basic.Name = 'Renamed in Web';
  const external = await read();
  assert.equal(external.metadata.name, 'Renamed in Web');
  assert.equal(external.source, 'agentengine-managed-runtime');
  assert.equal(external.metadata.id, agentId);
  assert.notEqual(external.deployment.versionId, original.versionId);
  assert.equal(external.deployment.buildId, undefined);
  assert.deepEqual(cloudAgentModels(external), [MANAGED_CLOUD_MODEL]);
  assert.equal((await service.get(id)).platformVersionId, 'v1');
  await assert.rejects(service.agents.connect(agentId), { code: 'DEPLOYMENT_PROVENANCE_MISMATCH' });
  assert.equal((await service.refresh(id)).state, 'ACTION_REQUIRED');
  assert.equal((await read()).deployment.versionId, external.deployment.versionId);
  // Older workspaces may have missed the initial receipt before the Web edit.
  await store.update(id, { platformVersionId: undefined, manifestSha256: undefined });
  assert.equal((await read()).deployment.versionId, external.deployment.versionId);
  assert.equal((await service.get(id)).platformVersionId, undefined);
  await assert.rejects(service.agents.connect(agentId), { code: 'DEPLOYMENT_NOT_READY' });
  agent.metadata.id = 'ar-other';
  await assert.rejects(read(), { code: 'DEPLOYMENT_PROVENANCE_MISMATCH' });
  agent.metadata.id = agentId;
  agent.deployment.RuntimeConfig.ManifestSha256 = '0'.repeat(64);
  await assert.rejects(read(), { code: 'DEPLOYMENT_PROVENANCE_MISMATCH' });
  f.values.cloudAccessKey = 'other-account';
  await assert.rejects(read(), { code: 'DEPLOYMENT_AGENT_NOT_FOUND' });
});

test('a recovered draft may create again only with its original scoped deletion receipt (#24405)', async t => {
  const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime', versionedManaged: true });
  const { agentId } = f.input;
  const { id: deploymentId } = await f.service.create(f.request);
  await f.settled();
  await f.service.refresh(deploymentId);
  const localStore = createAgentStore({ storeDir: join(f.root, 'agents') });
  const source = { cloudAgentId: f.remote.Basic.AgentId, deploymentId };
  await localStore.restoreDraft(await f.service.draftRestoreSource(source));
  const { metadata } = await localStore.get(agentId);
  const service = createStudioDeployments({ ...f.options, localStore });
  const prepare = () => service.preparePublication({ agentId, revision: metadata.revision });
  await assert.rejects(prepare(), { code: 'PUBLICATION_TARGET_REQUIRED' });
  assert.equal((await service.remove(deploymentId)).state, 'DELETED');
  f.values.cloudAccessKey = 'other-account';
  await assert.rejects(prepare(), { code: 'PUBLICATION_TARGET_REQUIRED' });
  f.values.cloudAccessKey = 'test-ak';
  const preview = await prepare();
  assert.equal(preview.deploymentId, null);
  assert.equal(preview.comparison.running, null);
  assert.deepEqual((await localStore.get(agentId)).metadata.restoreSource, metadata.restoreSource);
});

test('a deleted cloud target is retired before a publication can be recreated', async t => {
  const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime', versionedManaged: true });
  const { agentId } = f.input;
  const draft = { metadata: { id: agentId, local: true, name: 'Deleted target test', revision: 3 },
    spec: { runtime: { type: 'dsh-native' }, instructions: { system: 'Deleted target' }, bindings: { modelProfileId: 'model', mcpServers: ['search'] } } };
  const localStore = { get: async id => id === agentId ? draft : null,
    getRevision: async (id, revision) => id === agentId && revision === draft.metadata.revision ? draft : null };
  const created = await f.service.create(f.request);
  await f.settled();
  const service = createStudioDeployments({ ...f.options, localStore });
  await service.refresh(created.id);
  const checked = await service.preparePublication({ agentId, revision: draft.metadata.revision, deploymentId: created.id });
  f.control.failNextDetail = Object.assign(new Error('GetAgent 请求失败（404）'), { code: 'SERVER_ACTION_FAILED', status: 404, action: 'GetAgent' });
  await assert.rejects(() => service.preparePublication({ agentId, revision: draft.metadata.revision, deploymentId: created.id }), { code: 'DEPLOYMENT_CLOUD_DELETED' });
  assert.equal((await service.get(created.id)).state, 'DELETED');
  const recreated = await service.preparePublication({ agentId, revision: draft.metadata.revision });
  assert.equal(recreated.deploymentId, null);
  assert.notEqual(recreated.previewId, checked.previewId);
});

test('a deleted cloud target is also retired when the update dry run answers 404', async t => {
  const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime', versionedManaged: true });
  const { agentId } = f.input;
  const draft = { metadata: { id: agentId, local: true, name: 'Deleted target test', revision: 3 },
    spec: { runtime: { type: 'dsh-native' }, instructions: { system: 'Deleted target' }, bindings: { modelProfileId: 'model', mcpServers: ['search'] } } };
  const localStore = { get: async id => id === agentId ? draft : null,
    getRevision: async (id, revision) => id === agentId && revision === draft.metadata.revision ? draft : null };
  const created = await f.service.create(f.request);
  await f.settled();
  const service = createStudioDeployments({ ...f.options, localStore });
  await service.refresh(created.id);
  f.options.client.checkDeploymentPermission = async (operation, target) => {
    if (operation === 'update' && target === 'ar-cloud-test') {
      throw Object.assign(new Error('UpdateAgent 请求失败（404）'), { code: 'SERVER_ACTION_FAILED', status: 404, action: 'UpdateAgent' });
    }
    return {};
  };
  await assert.rejects(() => service.preparePublication({ agentId, revision: draft.metadata.revision, deploymentId: created.id }),
    { code: 'DEPLOYMENT_CLOUD_DELETED' });
  assert.equal((await service.get(created.id)).state, 'DELETED');
  const recreated = await service.preparePublication({ agentId, revision: draft.metadata.revision });
  assert.equal(recreated.deploymentId, null);
});

test('DSH Native KSMem publication records the manifest and request component binding', async t => {
  const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime', bindings: {
    mcpServers: [],
    plugins: [{ enabled: true, config: { binding: { resource: {
      kind: 'memory-instance', id: 'ksmem-1221', region: 'cn-beijing-6', memory_type: 'ksmem',
    } } } }],
  } });
  await f.service.create(f.request);
  await f.settled();
  const payload = f.calls.find(([action]) => action === 'create')[1];
  const manifest = parseManagedRuntimeManifest(payload.ManagedRuntimeConfig.Manifest, {
    runtimeName: payload.ManagedRuntimeConfig.RuntimeName,
    runtimeVersion: payload.ManagedRuntimeConfig.RuntimeVersion,
  });
  assert.deepEqual(manifest.resources.memory, { id: 'ksmem-1221', region: 'cn-beijing-6' });
  assert.deepEqual(payload.ComponentConfig, { Memory: { Id: 'ksmem-1221' } });
});

test('failure filter reconciles interrupted submissions against the same scoped receipt as history', async () => {
  const agentId = 'ar-local-0123456789abcdef';
  const job = { id: 'op', resourceId: agentId, createdAt: '2026-01-01T10:00:00Z', status: 'failed',
    metadata: { scope: 'a', targetId: 'target' }, progress: { buildId: 'build' } };
  const receipt = { id: 'target', plan: { agentId, credentialScope: 'a', buildId: 'build' },
    createdAt: '2026-01-01T10:01:00Z', lastCheckedAt: new Date().toISOString() };
  const service = createDeploymentPublications({
    scopesFor: async () => ['a'], store: { get: async () => receipt },
    operations: { list: async () => [{ ...job, metadata: { scope: 'other' } }, job],
      events: async () => [{ type: 'operation.interrupted', at: '2026-01-01T10:02:00Z' }] },
    refresh: () => assert.fail('filter must not refresh cloud state'),
  });
  const check = async state => {
    assert.equal((await service.workbenchPublicationFailures()).has(agentId), state === 'failed');
    assert.equal((await service.publications(agentId)).items[0].state, state);
  };
  Object.assign(receipt, { state: 'READY', platformVersionId: 'v1' });
  await check('succeeded');
  delete receipt.platformVersionId;
  receipt.state = 'CREATE_UNKNOWN';
  await check('unknown');
  receipt.createdAt = '2026-01-01T10:03:00Z';
  await check('failed');
  job.status = 'succeeded';
  job.result = { deploymentId: receipt.id };
  receipt.state = 'ACTION_REQUIRED';
  await check('failed');
  receipt.plan.buildId = 'different';
  assert.equal((await service.workbenchPublicationFailures()).has(agentId), false);
});

test('one-click publication reconciles a lost create response without a second cloud write', async t => {
  const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime', versionedManaged: true,
    createError: Object.assign(new Error('transport lost the response'), { code: 'ECONNRESET' }), responseLost: true });
  const { agentId } = f.input;
  const localStore = { get: async () => ({ metadata: { id: agentId, local: true, revision: 2, name: 'Agent' }, spec: { runtime: { type: 'dsh-native' } } }) };
  const service = createStudioDeployments({ ...f.options, localStore });
  const preview = await service.preparePublication({ agentId, revision: 2 });
  const input = { agentId, revision: 2, previewId: preview.previewId, requestId: randomUUID() };
  const { id } = await service.publish(input);
  await f.settled();

  const restarted = createStudioDeployments({ ...f.options, localStore,
    operations: createOperationManager({ storeDir: join(f.root, 'operations') }) });
  const [unknown] = (await restarted.publications(agentId)).items;
  assert.equal(unknown.id, id);
  assert.equal(unknown.state, 'unknown');
  assert.equal((await restarted.publish(input)).id, id);
  await assert.rejects(restarted.preparePublication({ agentId, revision: 2 }), { code: 'PUBLICATION_TARGET_REQUIRED' });

  await restarted.reconcile(unknown.deploymentId);
  const [confirmed] = (await restarted.publications(agentId)).items;
  assert.equal(confirmed.id, id);
  assert.equal(confirmed.state, 'succeeded');
  assert.equal(confirmed.platformVersionId, 'v1');
  assert.equal(f.calls.filter(([action]) => action === 'create').length, 1);
});

test('retrying a frozen draft does not rewrite an earlier failed publication', async t => {
  const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime', versionedManaged: true });
  const { agentId } = f.input;
  const draft = { metadata: { id: agentId, local: true, revision: 2, name: 'Agent' }, spec: { runtime: { type: 'dsh-native' } } };
  const service = createStudioDeployments({ ...f.options, localStore: { get: async () => draft } });
  const publish = async () => {
    const input = { agentId, revision: 2 };
    const { previewId } = await service.preparePublication(input);
    return service.publish({ ...input, previewId, requestId: randomUUID() });
  };

  f.profile.modelName = 'invalid model name';
  const first = await publish();
  await f.settled();
  const [failed] = (await service.publications(agentId)).items;
  assert.equal(failed.id, first.id);
  assert.equal(failed.state, 'failed');
  assert.equal(failed.failure.code, 'MANAGED_RUNTIME_MODEL_INVALID');

  f.profile.modelName = 'bound-model';
  const retry = await publish();
  await f.settled();
  const [success, original] = (await service.publications(agentId)).items;
  assert.equal(success.id, retry.id);
  assert.equal(success.state, 'succeeded');
  assert.equal(success.buildId, original.buildId);
  assert.equal(original.id, first.id);
  assert.equal(original.state, 'failed');
  assert.equal(original.failure.code, 'MANAGED_RUNTIME_MODEL_INVALID');
  assert.equal(original.deploymentId, undefined);
  assert.equal(f.calls.filter(([action]) => action === 'create').length, 1);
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

test('restore accepts a workbench frozen definition that carries studioDeployment', async t => {
  const bindings = { modelProfileId: 'ksxc-preference', mcpServers: [] };
  const f = await fixture(t, { runtime: 'ksxc', deploymentType: 'ManagedRuntime', bindings, systemPrompt: 'Frozen behavior', studioDeployment: { cpu: 2, memoryGiB: 4 } });
  const { id: deploymentId } = await f.service.create(f.request);
  await f.settled();
  const candidate = await f.service.draftRestoreSource({ cloudAgentId: f.remote.Basic.AgentId, deploymentId });
  assert.deepEqual(candidate.definition.spec.studioDeployment, { cpu: 2, memoryGiB: 4 });
});

test('restore rejects a Studio frozen definition with an inline credential', async t => {
  const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime',
    bindings: { mcpServers: [], apiKey: 'fixture-inline-key' } });
  const { id: deploymentId } = await f.service.create(f.request);
  await f.settled();
  const { Manifest } = f.calls.find(([action]) => action === 'create')[1].ManagedRuntimeConfig;
  f.remote.Deployment.ManagedRuntimeConfig = { Manifest };
  Object.assign(f.remote.Deployment.RuntimeConfig, { ImageDigest: f.release.image, ManifestFormat: 'agentengine.dsh-manifest/v1', ManifestSha256: sha256(Manifest) });
  f.remote.DeploymentState = { Ready: true, DesiredVersionId: 'v1', ObservedVersionId: 'v1' };
  await assert.rejects(f.service.draftRestoreSource({ cloudAgentId: f.remote.Basic.AgentId, deploymentId }), error =>
    error.code === 'AGENT_RESTORE_DEFINITION_UNSUPPORTED' && !error.message.includes('fixture-inline-key'));
});

test('a fresh workspace can generate a Native draft from the running cloud manifest', async t => {
  const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime', versionedManaged: true, systemPrompt: 'Production prompt' });
  await f.service.create(f.request);
  await f.settled();
  const service = createStudioDeployments({ ...f.options, storeDir: join(f.root, 'fresh-deployments') });
  const store = createAgentStore({ storeDir: join(f.root, 'fresh-agents') });
  const cloud = { metadata: { id: f.remote.Basic.AgentId, name: f.remote.Basic.Name, status: 'RUNNING' },
    spec: { runtime: { type: 'dsh-native' } }, managedRuntime: true, source: 'agentengine-managed-runtime' };
  const catalog = createAgentCatalog({ store: async () => store, managedAgents: async () => ({ items: [cloud] }) });
  const routes = createAgentRoutes({ agentStorePromise: Promise.resolve(store), deployments: async () => service,
    configurationPromise: Promise.resolve(f.options.configuration), agentCatalogPromise: Promise.resolve(catalog),
    studioBuildPromise: Promise.resolve({ build: f.options.build }), serverClientPromise: Promise.resolve({ getAgent: async () => cloud }) });
  const query = { source: 'all', preferCached: true };
  const detailQuery = { agentId: cloud.metadata.id, preferCached: true };
  assert.equal((await routes('agents/workbench-list', query)).value.items[0].presence, 'cloud-only');
  assert.equal((await routes('agents/workbench', detailQuery)).value.localAgent, null);
  const scope = { cloudAgentId: f.remote.Basic.AgentId, deploymentId: null };
  const manifest = f.remote.Deployment.ManagedRuntimeConfig.Manifest;
  delete f.remote.Deployment.ManagedRuntimeConfig.Manifest;
  f.remote.SystemPrompt = 'Unverified legacy prompt';
  const unavailable = await routes('agents/restore-preview', scope);
  assert.equal(unavailable.error.code, 'AGENT_RESTORE_SOURCE_UNAVAILABLE');
  assert.match(unavailable.error.message, /云端未返回可用于生成草稿的运行定义/);
  assert.deepEqual(await store.list(), []);
  f.remote.Deployment.ManagedRuntimeConfig.Manifest = manifest;

  const preview = await routes('agents/restore-preview', scope);
  assert.equal(preview.ok, true);
  assert.equal(preview.value.kind, 'cloud-declaration');
  assert.equal(preview.value.buildId, undefined);
  assert.equal(preview.value.cloudVersionId, 'v1');
  assert.deepEqual(await store.list(), []);
  const request = { ...scope, proof: preview.value.proof };
  f.remote.DeploymentState.DesiredVersionId = 'v2';
  assert.equal((await routes('agents/restore-local', request)).error.code, 'AGENT_RESTORE_SOURCE_CHANGED');
  f.remote.DeploymentState.DesiredVersionId = 'v1';
  f.remote.Deployment.ManagedRuntimeConfig.Manifest = manifest.replace('Production prompt', 'Unverified prompt');
  assert.equal((await routes('agents/restore-local', request)).error.code, 'AGENT_RESTORE_SOURCE_CHANGED');
  f.remote.Deployment.ManagedRuntimeConfig.Manifest = manifest;
  const response = await routes('agents/restore-local', request);
  assert.equal(response.ok, true);
  assert.equal(response.value.localAgentId, preview.value.localAgentId);
  assert.equal(response.value.revision, 1);
  const saved = await store.get(response.value.localAgentId);
  assert.equal(saved.spec.instructions.system, 'Production prompt');
  assert.deepEqual(saved.spec.bindings, { skills: [], plugins: [] });
  assert.deepEqual(saved.metadata.restoreSource, { kind: 'cloud-declaration', ...scope, cloudVersionId: 'v1', manifestSha256: sha256(manifest) });
  const localModel = { provider: 'fixture', model: 'local-model' };
  const selectAgentModel = createAgentModelSelection({
    agentStorePromise: Promise.resolve(store),
    models: { settings: async () => ({}) },
    dshModelSelection: () => localModel,
  });
  assert.deepEqual(await selectAgentModel(saved), localModel);
  const revisionPath = join(store.root, 'revisions', saved.metadata.id, '1.json');
  assert.deepEqual(JSON.parse(await readFile(revisionPath, 'utf8')), saved);
  const edited = await routes('agents/update-local', {
    agentId: saved.metadata.id, expectedRevision: 1, name: 'Local draft',
  });
  assert.equal(edited.ok, true);
  assert.equal(edited.value.metadata.revision, 2);
  assert.deepEqual(await store.getRevision(saved.metadata.id, 1), saved);
  const { build, operations } = f.options;
  const { operationId } = await submitAgentBuild({
    payload: { agentId: saved.metadata.id, revision: 2 }, localStore: store, build, operations,
  });
  await f.settled();
  const buildOperation = await operations.get(operationId);
  assert.equal(buildOperation.status, 'succeeded');
  const frozen = await build.resolve(saved.metadata.id, buildOperation.result.buildId);
  assert.equal(frozen.metadata.revision, 2);
  assert.equal(frozen.spec.instructions.system, saved.spec.instructions.system);
  assert.equal((await routes('agents/restore-preview', scope)).error.code, 'AGENT_RESTORE_DRAFT_EXISTS');
  const linked = await routes('agents/workbench-list', query);
  assert.deepEqual(linked.value.items.map(row => row.presence), ['linked']);
  assert.equal((await routes('agents/workbench', detailQuery)).value.localAgent.metadata.revision, 2);
  assert.equal((await routes('agents/local-delete', { agentId: saved.metadata.id })).ok, true);
  assert.deepEqual((await routes('agents/workbench-list', query)).value.items.map(row => row.presence), ['cloud-only']);
  assert.equal((await routes('agents/workbench', detailQuery)).value.localAgent, null);
  const nextPreview = await routes('agents/restore-preview', scope);
  const restored = await routes('agents/restore-local', { ...scope, proof: nextPreview.value.proof });
  assert.equal(restored.value.localAgentId, saved.metadata.id);
  assert.equal(restored.value.revision, 3);
  assert.equal((await store.get(saved.metadata.id)).metadata.restoreSource.localRevision, 3);
  assert.equal((await routes('agents/workbench', detailQuery)).value.localAgent.metadata.name, saved.metadata.name);
  assert.deepEqual((await routes('agents/workbench-list', query)).value.items.map(row => row.presence), ['linked']);
  // A workspace last used by an older release may retain a build but no deletion marker.
  await routes('agents/local-delete', { agentId: saved.metadata.id });
  await rm(join(store.root, 'revisions', saved.metadata.id + '.last-deleted'));
  const legacyPreview = await routes('agents/restore-preview', scope);
  const legacyRestore = await routes('agents/restore-local', { ...scope, proof: legacyPreview.value.proof });
  assert.equal(legacyRestore.value.revision, frozen.metadata.revision + 1);
  assert.deepEqual(f.calls.filter(([action]) => action !== 'health').map(([action]) => action), ['create']);
});

for (const runtime of ['codex', 'ksxc']) {
  test(`a cloud-only ${runtime} draft keeps its native type across restart without copying cloud bindings`, async t => {
    const root = await mkdtemp(join(tmpdir(), 'studio-cloud-draft-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const cloudAgentId = 'ar-cloud-test', version = '1.0.0';
    const manifest = JSON.stringify({
      name: 'Cloud editor', description: 'Cloud description', framework: runtime, artifact_type: 'ManagedRuntime',
      runtime: { name: runtime, version }, model: 'cloud-model', prompt: 'Current deployed prompt',
      resources: { mcp_servers: [{ id: 'team-tool', endpoint: 'https://team.example/mcp', env_refs: { Authorization: 'TEAM_ONLY_AUTH' } }] },
    });
    const runtimeConfig = { Name: runtime, Version: version, ManifestFormat: 'agentengine.dsh-manifest/v1', ManifestSha256: sha256(manifest) };
    const remote = {
      Basic: { AgentId: cloudAgentId, Status: 'RUNNING' },
      Deployment: { DeploymentType: 'ManagedRuntime', RuntimeConfig: runtimeConfig, ManagedRuntimeConfig: { Manifest: manifest } },
      DeploymentState: { DesiredVersionId: 'v1', ObservedVersionId: 'v1', Ready: true },
    };
    const input = { cloudAgentId, remote, scope: 'test-account' };
    // The local importer does not install the cloud-only MCP. Runtime loading still validates its credential references.
    assert.throws(() => parseManagedRuntimeManifest(manifest, { runtimeName: runtime, runtimeVersion: version }), { code: 'MANAGED_RESOURCE_INVALID' });
    const candidate = readCloudDeclarationDraft(input);
    const options = { storeDir: root, validateAgent: (record, context) => validateDesktopKsxcAgent(null, record, context) };
    const store = createAgentStore(options);
    const saved = await store.restoreDraft(candidate);
    assert.equal(saved.spec.runtime.type, runtime);
    assert.equal(saved.metadata.name, 'Cloud editor');
    assert.equal(saved.spec.description, 'Cloud description');
    assert.equal(saved.spec.instructions.system, 'Current deployed prompt');
    assert.deepEqual(saved.spec.bindings, { skills: [], plugins: [] });
    assert.equal(JSON.stringify(saved).includes('TEAM_ONLY_AUTH'), false);
    assert.deepEqual(await createAgentStore(options).get(saved.metadata.id), saved);
    await assert.rejects(store.restoreDraft(candidate), { code: 'AGENT_RESTORE_DRAFT_EXISTS' });
    if (runtime === 'ksxc') {
      const renamed = await store.update(saved.metadata.id, { name: 'Renamed locally', expectedRevision: 1 });
      assert.equal(renamed.metadata.name, 'Renamed locally');
      assert.equal(renamed.metadata.revision, 2);
      await assert.rejects(store.update(saved.metadata.id, { spec: { instructions: { system: 'Changed definition' } } }), { code: 'KSXC_MODEL_INVALID' });
    }
    remote.DeploymentState.DesiredVersionId = 'v2';
    assert.throws(() => readCloudDeclarationDraft(input), { code: 'AGENT_RESTORE_SOURCE_UNAVAILABLE' });
  });
}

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
    const retired = [];
    const deleting = createStudioDeployments({ ...f.options, onDeleted: id => retired.push(id) });
    assert.equal((await deleting.remove(first.id)).state, 'DELETED');
    assert.equal((await f.service.agents.list()).items.length, 0);
    assert.equal((await f.service.agents.recover()).items[0].deployment.state, 'DELETED', 'deleted deployment history still restores its native preset');
    assert.deepEqual((await f.service.agents.recover({ includeDeleted: false })).items, []);
    await assert.rejects(() => f.service.agents.connect(ready.cloudAgentId), { code: 'DEPLOYMENT_DELETED' });
    await deleting.remove(first.id); assert.equal(f.calls.filter(([action]) => action === 'delete').length, 1);
    assert.deepEqual(retired, [ready.cloudAgentId]);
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
  assert.deepEqual(payload.ModelConfig, { Mode: 'aicp', Model: 'bound-model' });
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
  // The published address must be reachable from the managed instance.
  // Route the fixture's HTTP transport to the local test server only at call time.
  customMcp.endpoint = 'https://fixture.example/mcp';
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
  assert.equal(binding.endpointUrl, customMcp.endpoint);
  const served = createLocalResourceAdapters({
    credentials: { resolve: async name => ({ value: environment.find(row => row.Key === name)?.Value }) },
    fetchImpl: (url, options) => {
      assert.equal(String(url), customMcp.endpoint);
      return fetch(loopback.endpoint, options);
    },
  });
  try { assert.equal((await served.callMcpTool(binding, loopback.toolName, {}))[0].text, loopback.receipt); }
  finally { await served.close(); }
  assert.equal(loopback.counts.authenticated, loopback.counts.requests);
  assert.equal((await f.service.refresh(created.id)).state, 'READY');
});

for (const [environment, signed] of [['online', true], ['pre-online', true], ['pre-online', false]]) test(`Studio checks ${environment} managed identity over ${!signed ? 'direct Responses' : environment === 'pre-online' ? 'signed RunAgent' : 'signed admission and API key stream'}`, async t => {
  const f = await fixture(t, { environment, runtime: 'dsh-native', deploymentType: 'ManagedRuntime' });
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
    if (pathname === '/agentengine/api/v1/RunAgent') {
      assert.equal(signed && environment !== 'pre-online', true);
      const body = JSON.parse(init.body);
      assert.equal(body.ApiFormat, 'responses');
      assert.equal(body.Model, 'bound-model');
      assert.equal(body.Stream, true);
      assert.equal(init.headers['x-agentkit-permission-mode'], 'workspace-write');
      return reply({ input: body.ResponsesInput, session_id: body.SessionId, request_id: body.InvocationId,
        model: body.Model, stream: body.Stream });
    }
    assert.equal(signed, false, 'signed conversations must not contact a private runtime URL');
    if (pathname === '/v1/agentkit/runtime') return Response.json({ error: { code: 'RUNTIME_UNAUTHORIZED' } }, { status: 401 });
    if (pathname === '/agentengine/api/v1/GetAgentUiBootstrap') {
      assert.deepEqual(JSON.parse(init.body), { AgentId: agentId });
      return Response.json({ Code: 0, Data: { Agent: { AgentId: agentId }, ApiFormats: ['responses'], Capabilities: {
        ExecutionPolicy: { Format: 'agentkit.execution-policy/v1', Modes: ['read-only', 'workspace-write'], DefaultMode: 'workspace-write' },
      } } });
    }
    assert.equal(pathname, '/v1/responses');
    assert.equal(init.headers['x-agentkit-permission-mode'], 'workspace-write');
    return reply(JSON.parse(init.body));
  };
  const reply = body => {
    const contract = createRuntimeResponsesContract({ agentId: responseIdentity.agentId, versionId: responseIdentity.versionId,
      definitionId: responseIdentity.manifestSha256, model: 'bound-model', token: 'test-managed-runtime-deployment-token' });
    const events = [];
    const writer = createRuntimeResponsesStream({ ...contract.parse(body), publicSessionId: body.session_id }, (_type, value) => events.push(value));
    writer.start();
    writer.frame({ kind: 'assistant', value: { type: 'chunk', attemptId: 'first', chunk: { type: 'text-delta', index: 0, text: 'OK' } } });
    writer.frame({ kind: 'assistant', value: { type: 'end', attemptId: 'first', outcome: { kind: 'committed', eventType: 'assistant/message' } } });
    writer.complete({ output: 'OK' });
    return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'Content-Type': 'text/event-stream' } });
  };
  const signedClient = {
    async action(name, payload) {
      if (name === 'CancelRun') return;
      if (name === 'GetSession') {
        assert.deepEqual(payload, { SessionId: deploymentSessionId('studio-session') });
        requests.push(name);
        return { data: { Session: { SessionId: payload.SessionId } } };
      }
      assert.equal(name, 'GetAgentUiBootstrap');
      assert.deepEqual(payload, { AgentId: agentId });
      requests.push(name);
      return { data: { Agent: { AgentId: agentId }, AuthorizationScopeKey: 'test-scope',
        Stream: true, Modules: ['Chat'], ApiFormats: ['responses'], Capabilities: {
          ExecutionPolicy: { Format: 'agentkit.execution-policy/v1', Modes: ['read-only', 'workspace-write'] },
        } } };
    },
    async streamAction(name, payload) {
      requests.push(name);
      assert.equal(name, 'RunAgent');
      assert.equal(payload.AgentId, agentId);
      assert.equal(payload.Metadata.agentengine.permission_mode, 'workspace-write');
      assert.equal(payload.Stream, true);
      return reply({ input: payload.ResponsesInput, session_id: payload.SessionId, request_id: payload.InvocationId,
        model: payload.Model, stream: payload.Stream });
    },
  };
  const service = createStudioDeployments({ ...f.options, fetchImpl, serverClientPromise: signed ? Promise.resolve(signedClient) : undefined });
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
  assert.deepEqual(requests, !signed ? ['/agentengine/api/v1/GetAgentUiBootstrap', '/v1/responses']
    : environment === 'pre-online' ? ['GetAgentUiBootstrap', 'RunAgent']
    : ['GetAgentUiBootstrap', 'GetSession', '/agentengine/api/v1/RunAgent']);
  assert.equal(traces[0].provenance.runtimeVersionId, versionId);
  if (signed) {
    assert.equal(f.control.keyReads, environment === 'pre-online' ? undefined : 1);
    assert.equal(traces[0].provenance.cloudSessionId, deploymentSessionId('studio-session'));
  }
  for (const mismatched of [{ versionId: 'other-version' }, { manifestSha256: 'f'.repeat(64) }, { agentId: 'ar-other' }]) {
    responseIdentity = { ...identity, ...mismatched };
    await assert.rejects(run, { code: 'DEPLOYMENT_RESPONSE_MISMATCH' });
  }
  if (signed) {
    signedClient.action = async () => { throw Object.assign(new Error('Denied'), { code: 'ACCESS_DENIED' }); };
    await assert.rejects(run, { code: 'ACCESS_DENIED' });
    if (environment === 'pre-online') assert.equal(f.control.keyReads, undefined);
  }
  assert.deepEqual(deltas, ['OK']);
  const previousRequests = requests.length;
  f.remote.DeploymentState.ObservedVersionId = 'stale-version';
  await assert.rejects(run, { code: 'DEPLOYMENT_NOT_READY' });
  assert.equal(requests.length, previousRequests);
});

test('pre-online codex conversations stay on the signed Server transport with the same identity checks (#23618)', async t => {
  const f = await fixture(t, { runtime: 'codex', deploymentType: 'ManagedRuntime' });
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
  const fetchImpl = async () => { throw new Error('codex pre-online chat must not dial the private runtime endpoint'); };
  const reply = body => {
    const contract = createRuntimeResponsesContract({ agentId: responseIdentity.agentId, versionId: responseIdentity.versionId,
      definitionId: responseIdentity.manifestSha256, model: 'bound-model', token: 'test-managed-runtime-deployment-token' });
    const events = [];
    const writer = createRuntimeResponsesStream({ ...contract.parse(body), publicSessionId: body.session_id }, (_type, value) => events.push(value));
    writer.start();
    writer.frame({ kind: 'assistant', value: { type: 'chunk', attemptId: 'first', chunk: { type: 'text-delta', index: 0, text: 'OK' } } });
    writer.frame({ kind: 'assistant', value: { type: 'end', attemptId: 'first', outcome: { kind: 'committed', eventType: 'assistant/message' } } });
    writer.complete({ output: 'OK' });
    return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'Content-Type': 'text/event-stream' } });
  };
  const signedClient = {
    async action(name, payload) {
      if (name === 'CancelRun') return;
      assert.equal(name, 'GetAgentUiBootstrap');
      assert.deepEqual(payload, { AgentId: agentId });
      requests.push(name);
      return { data: { Agent: { AgentId: agentId }, AuthorizationScopeKey: 'test-scope',
        Stream: true, Modules: ['Chat'], ApiFormats: ['responses'], Capabilities: {
          ExecutionPolicy: { Format: 'agentkit.execution-policy/v1', Modes: ['read-only', 'workspace-write'] },
        } } };
    },
    async streamAction(name, payload) {
      requests.push(name);
      assert.equal(name, 'RunAgent');
      assert.equal(payload.ApiFormat, 'responses');
      return reply({ input: payload.ResponsesInput, session_id: payload.SessionId, request_id: payload.InvocationId,
        model: payload.Model, stream: payload.Stream });
    },
  };
  const service = createStudioDeployments({ ...f.options, fetchImpl, serverClientPromise: Promise.resolve(signedClient) });
  const stream = createDeploymentConversation({ agents: async () => service.agents, fetchImpl,
    observability: { syncTrace: async trace => traces.push(trace) } });
  const deltas = [];
  for await (const frame of stream({ agentId, provider: CLOUD_PROVIDER, model: 'bound-model', input: 'Reply OK',
    userMessage: { id: 'message-1' }, sessionId: 'studio-session' })) {
    if (frame.type === 'text-delta') deltas.push(frame.text);
  }
  assert.equal(deltas.join(''), 'OK');
  assert.deepEqual(requests, ['GetAgentUiBootstrap', 'RunAgent']);
  assert.equal(traces[0].provenance.runtimeVersionId, versionId);
  for (const mismatched of [{ versionId: 'other-version' }, { manifestSha256: 'f'.repeat(64) }]) {
    responseIdentity = { ...identity, ...mismatched };
    await assert.rejects(async () => {
      for await (const frame of stream({ agentId, provider: CLOUD_PROVIDER, model: 'bound-model', input: 'Reply OK',
        userMessage: { id: 'message-2' }, sessionId: 'studio-session' })) void frame;
    }, { code: 'DEPLOYMENT_RESPONSE_MISMATCH' });
  }
  responseIdentity = identity;
  f.remote.DeploymentState.ObservedVersionId = 'stale-version';
  await assert.rejects(async () => {
    for await (const frame of stream({ agentId, provider: CLOUD_PROVIDER, model: 'bound-model', input: 'Reply OK',
      userMessage: { id: 'message-3' }, sessionId: 'studio-session' })) void frame;
  }, { code: 'DEPLOYMENT_NOT_READY' });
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

test('a rejected delete preserves the existing deployment and allows a new explicit attempt after the service recovers', async t => {
  const f = await fixture(t);
  const record = await f.service.create(f.request); await f.settled();
  const before = await f.service.get(record.id);
  const forAgent = f.options.client.forAgent;
  let attempts = 0;
  f.options.client.forAgent = id => ({ ...forAgent(id), remove: async () => {
    attempts++;
    throw Object.assign(Error('private'), { code: 'DEPLOYMENT_DELETE_REJECTED', action: 'DeleteAgent', status: 400 });
  } });
  await assert.rejects(() => f.service.remove(record.id), { code: 'DEPLOYMENT_DELETE_REJECTED', message: /云端拒绝/ });
  assert.equal((await f.service.get(record.id)).state, before.state);
  await f.service.refresh(record.id);
  assert.equal(attempts, 1);
  f.options.client.forAgent = forAgent;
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

test('GetAgent can briefly return 404 after an accepted creation without losing the ID or replaying the write', async t => {
  const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime', versionedManaged: true });
  f.control.failNextDetail = cloudAgentGone();
  const record = await f.service.create(f.request); await f.settled();
  const pending = await f.service.get(record.id);
  assert.equal(pending.state, 'PROVISIONING');
  assert.equal(pending.failure, null);
  assert.ok(pending.cloudAgentId);
  const ready = await f.service.refresh(record.id);
  assert.equal(ready.cloudAgentId, pending.cloudAgentId);
  assert.equal(ready.state, 'READY');
  assert.equal(f.calls.filter(([action]) => action === 'create').length, 1);
});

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
  assert.equal(create.ManagedRuntimeConfig.StudioBundleArtifact, undefined);
  assert.equal(create.KsxcWpsLink, undefined);
  assert.deepEqual(create.ModelConfig, { Mode: 'ksxc', Model: 'ksxc-preference' });
  assert.match(create.ManagedRuntimeConfig.Manifest, /^model: ksxc-preference$/m);
  assert.notEqual(f.remote.Deployment.RuntimeConfig.ManifestSha256, sha256(create.ManagedRuntimeConfig.Manifest));
  delete f.remote.Network;
  delete f.remote.QuickAccess;
  f.remote.DeploymentState.ObservedVersionId = 'stale-version';
  assert.equal((await f.service.refresh(creation.id)).status, 'READY', 'RUNNING is authoritative even while version confirmation is pending');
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

test('a managed Skill update reconciles a late initial version before checking its running package', async t => {
  const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime', versionedManaged: true,
    customMcp: { endpoint: 'https://mcp.example/mcp', value: 'fixture-only' } });
  const { agentId } = f.input;
  const { skills } = (await f.options.build.resolve(agentId, f.input.buildId)).spec.bindings;
  const draft = { metadata: { id: agentId, local: true, name: 'Late receipt', revision: 3 },
    spec: { runtime: { type: 'dsh-native' }, instructions: { system: 'Initial' }, bindings: { modelProfileId: 'model', skills } } };
  const service = createStudioDeployments({ ...f.options, localStore: { get: async () => draft, getRevision: async () => draft } });
  const publish = async deploymentId => {
    const input = { agentId, revision: draft.metadata.revision, deploymentId };
    const { previewId } = await service.preparePublication(input);
    await service.publish({ ...input, previewId, requestId: randomUUID() });
    await f.settled();
  };
  f.control.deferInitialVersion = true;
  await publish(null);
  const [first] = (await service.publications(agentId)).items;
  assert.equal(first.state, 'running');
  assert.ok(f.remote.Deployment.RuntimeConfig.StudioBundleArtifact);
  f.remote.DeploymentState = { Ready: true, DesiredVersionId: 'v1', ObservedVersionId: 'v1' };
  draft.metadata.revision++;
  draft.spec.instructions.system = 'Second';
  await publish(first.deploymentId);
  await service.refresh(first.deploymentId);
  const rows = (await service.publications(agentId)).items;
  assert.deepEqual(rows.map(row => [row.state, row.platformVersionId]), [['succeeded', 'v2'], ['succeeded', 'v1']]);
  assert.equal(f.calls.filter(([action]) => action === 'update').length, 1);
});

test('one-click updates add, replace, remove and roll back a managed local Skill with remote resources (#24271)', async t => {
  const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime', versionedManaged: true,
    customMcp: { endpoint: 'https://mcp.example/mcp', value: 'fixture-only' } });
  const { agentId } = f.input;
  const { skills, mcpServers } = (await f.options.build.resolve(agentId, f.input.buildId)).spec.bindings;
  const draft = { metadata: { id: agentId, local: true, name: 'Skill update', revision: 3 },
    spec: { runtime: { type: 'dsh-native' }, instructions: { system: 'First\nSecond' }, bindings: { modelProfileId: 'model' } } };
  const service = createStudioDeployments({ ...f.options, localStore: { get: async () => draft, getRevision: async () => draft } });
  let deploymentId;
  async function publish(bindings) {
    draft.spec.bindings = { modelProfileId: 'model', ...bindings };
    const input = { agentId, revision: draft.metadata.revision, deploymentId };
    const { previewId } = await service.preparePublication(input);
    await service.publish({ ...input, previewId, requestId: randomUUID() });
    await f.settled();
    const [latest] = (await service.publications(agentId)).items;
    deploymentId ??= latest.deploymentId;
    assert.equal(latest.deploymentId, deploymentId);
    const ready = await service.refresh(deploymentId);
    assert.equal(ready.state, 'READY', JSON.stringify(ready.failure));
    assert.equal(ready.cloudAgentId, f.remote.Basic.AgentId);
    draft.metadata.revision++;
    return ready;
  }
  await publish({});
  const added = await publish({ skills });
  const previous = f.remote.Deployment.RuntimeConfig.StudioBundleArtifact;
  assert.ok(previous?.ObjectKey);
  const resources = [{ kind: 'knowledge-base', id: 'kb-example' }, { kind: 'memory-instance', id: 'ksmem-example', memory_type: 'ksmem' },
    { kind: 'skill-space', id: 'sp-remote' }];
  const plugins = resources.map(resource => ({ enabled: true, config: { binding: { resource } } }));
  draft.spec.description = '第一行\r\n第二行';
  await publish({ skills, mcpServers, plugins });
  const patch = f.calls.filter(([action]) => action === 'update').at(-1)[1];
  assert.equal(patch.Description, '第一行\n第二行');
  const manifest = parse(patch.ManagedRuntimeConfig.Manifest);
  assert.equal(manifest.description, '第一行 第二行');
  assert.equal(manifest.prompt, 'First\nSecond');
  assert.equal(manifest.resources.knowledge_base.id, 'kb-example');
  assert.equal(manifest.resources.memory.id, 'ksmem-example');
  assert.equal(manifest.resources.skill_spaces[0].id, 'sp-remote');
  assert.equal(manifest.resources.mcp_servers[0].endpoint, 'https://mcp.example/mcp');
  assert.notEqual(patch.ManagedRuntimeConfig.StudioBundleArtifact.ObjectKey, previous.ObjectKey);
  const uploads = f.calls.filter(([name]) => name === 'upload');
  assert.equal(uploads.length, 2);
  assert.equal(uploads[1][1].objectKey, patch.ManagedRuntimeConfig.StudioBundleArtifact.ObjectKey);
  await publish({ mcpServers, plugins });
  assert.equal(f.calls.filter(([name]) => name === 'update').at(-1)[1].ManagedRuntimeConfig.StudioBundleArtifact, null);
  const rollback = await service.prepareUpdate({ deploymentId, rollbackVersionId: added.versions.at(-1).id });
  await service.applyUpdate({ ...rollback, idempotencyKey: randomUUID() });
  await f.settled();
  assert.equal((await service.refresh(deploymentId)).state, 'READY');
  assert.deepEqual(f.remote.Deployment.RuntimeConfig.StudioBundleArtifact, previous);
  assert.equal(f.calls.filter(([name]) => name === 'upload').length, 2);
  assert.equal(f.calls.filter(([name]) => name === 'create').length, 1);
});

test('managed updates wait for the exact artifact when only the local Skill changes', async t => {
  const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime', versionedManaged: true,
    customMcp: { endpoint: 'https://mcp.example/mcp', value: 'fixture-only' } });
  const { id } = await f.service.create(f.request);
  await f.settled();
  const first = await f.service.refresh(id);
  assert.equal(first.state, 'READY', JSON.stringify(first.failure));
  const original = f.remote.Deployment.RuntimeConfig.StudioBundleArtifact;
  const frozen = await f.options.build.resolve(f.input.agentId, f.input.buildId);
  const directory = await createSkillDiscovery({ storeDir: join(f.root, 'skills') }).resolveInstalled(frozen.spec.bindings.skills[0]);
  await writeFile(join(directory, 'SKILL.md'), '---\nname: demo-skill\ndescription: Deployment fixture\n---\nUpdated instructions\n');
  const next = await f.options.build.build({ agentId: f.input.agentId, revision: 3,
    metadata: { ...frozen.metadata, revision: 3 }, spec: frozen.spec, bindings: frozen.spec.bindings });
  const preview = await f.service.prepareUpdate({ deploymentId: id, buildId: next.id });
  const { base64 } = await f.options.portableBundles.download(f.input.agentId, next.id, preview.bundleId);
  const skill = verifyPortableBundle(Buffer.from(base64, 'base64')).files.find(file => file.name.endsWith('/SKILL.md'));
  assert.match(skill.data.toString(), /Updated instructions/);
  await assert.rejects(f.service.applyUpdate({ ...preview, bundleUploadId: randomUUID(), idempotencyKey: randomUUID() }),
    { code: 'DEPLOYMENT_PREVIEW_STALE' });
  const request = { ...preview, idempotencyKey: randomUUID() };
  f.access.updateError = Error('response lost');
  f.access.responseLost = true;
  await f.service.applyUpdate(request);
  await f.settled();
  const current = f.remote.Deployment.RuntimeConfig;
  const target = current.StudioBundleArtifact;
  for (const stale of [null, original, { ...target, ObjectKey: original.ObjectKey }]) {
    current.StudioBundleArtifact = stale;
    assert.notEqual((await f.service.refresh(id)).state, 'READY');
  }
  current.StudioBundleArtifact = target;
  assert.equal((await f.service.refresh(id)).state, 'READY');
  await f.service.applyUpdate(request);
  assert.equal(f.calls.filter(([name]) => name === 'upload').length, 2);
  assert.equal(f.calls.filter(([name]) => name === 'update').length, 1);

  // Same declaration, different local Skill. A platform version ID alone
  // must not restore the old build while the newer archive is still served.
  const requestId = randomUUID();
  await f.options.client.forAgent(first.cloudAgentId).rollbackVersion({
    ExpectedVersionId: 'v2', TargetVersionId: 'v1', ClientToken: requestId,
  }, { requestId });
  f.remote.Deployment.RuntimeConfig.StudioBundleArtifact = target;
  assert.equal((await f.service.refresh(id)).buildId, next.id);
  f.remote.Deployment.RuntimeConfig.StudioBundleArtifact = original;
  const restored = await f.service.refresh(id);
  assert.equal(restored.state, 'READY');
  assert.equal(restored.buildId, first.buildId);
  assert.equal(restored.versionId, first.versionId);
  assert.equal(restored.versions.length, 2);
});

for (const reason of ['upload failed', 'serving version changed', 'permission revoked']) {
  test(`managed Skill update stops before UpdateAgent when ${reason} during upload`, async t => {
    const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime', versionedManaged: true,
      customMcp: { endpoint: 'https://mcp.example/mcp', value: 'fixture-only' } });
    const { id } = await f.service.create(f.request);
    await f.settled();
    const first = await f.service.refresh(id);
    const { agentId } = f.input;
    const frozen = await f.options.build.resolve(agentId, f.input.buildId);
    const next = await f.options.build.build({ agentId, revision: 3, metadata: { ...frozen.metadata, revision: 3 },
      spec: { ...frozen.spec, description: 'new description' }, bindings: frozen.spec.bindings });
    const preview = await f.service.prepareUpdate({ deploymentId: id, buildId: next.id });
    f.control.onUpload = () => {
      if (reason === 'upload failed') throw new Error('interrupted upload');
      if (reason === 'permission revoked') {
        f.options.client.checkDeploymentPermission = async () => {
          throw Object.assign(new Error('Revoked'), { code: 'DEPLOYMENT_PERMISSION_DENIED' });
        };
        return;
      }
      f.remote.DeploymentState = { Ready: true, DesiredVersionId: 'external', ObservedVersionId: 'external' };
    };
    await f.service.applyUpdate({ ...preview, idempotencyKey: randomUUID() });
    await f.settled();
    const stopped = await f.service.get(id);
    assert.equal(stopped.state, reason === 'permission revoked' ? 'READY' : 'ACTION_REQUIRED');
    if (reason === 'permission revoked') assert.equal(stopped.failure.code, 'DEPLOYMENT_PERMISSION_DENIED');
    assert.equal(stopped.platformVersionId, first.platformVersionId);
    assert.equal(f.calls.filter(([action]) => action === 'upload').length, 2);
    assert.ok(!f.calls.some(([action]) => action === 'update'));
  });
}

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
  assert.equal(ready.tokenBound, false, 'platform status does not authenticate the runtime endpoint');
  assert.equal((await f.service.applyUpdate(request)).state, 'READY');
  assert.equal(f.calls.filter(([action]) => action === 'update').length, 1);
  const [visible] = await f.service.workbenchReceipts();
  assert.deepEqual(visible.versions.map(version => version.platformVersionId), ['v1', 'v2']);
  assert.ok(visible.versions.every(version => !version.manifestSha256 && !version.plan));
  const rollback = await f.service.prepareUpdate({ deploymentId: creation.id, rollbackVersionId: 'initial' });
  assert.equal(rollback.buildId, f.input.buildId);
  assert.equal(rollback.deploymentType, 'ManagedRuntime');
  assert.equal(rollback.rollbackPlatformVersionId, 'v1');
  const restore = { ...rollback, idempotencyKey: 'rollback-platform-version' };
  f.access.rollbackError = Error('the response was lost');
  assert.equal((await f.service.applyUpdate(restore)).state, 'UPDATING');
  await f.settled();
  const rolledBack = await f.service.refresh(creation.id);
  assert.equal(rolledBack.state, 'READY');
  assert.equal(rolledBack.buildId, f.input.buildId);
  assert.equal(rolledBack.rollout.status, 'SUCCEEDED');
  assert.equal((await f.service.applyUpdate(restore)).state, 'READY');
  assert.equal(f.calls.filter(([action]) => action === 'update').length, 1);
  const rollbackCalls = f.calls.filter(([action]) => action === 'rollback');
  assert.equal(rollbackCalls.length, 1);
  assert.equal(rollbackCalls[0][1].TargetVersionId, 'v1');
  assert.equal(rollbackCalls[0][1].ExpectedVersionId, 'v2');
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

test('only a definitive ManagedRuntime version rejection allows a new deployment attempt', async t => {
  for (const code of ['DEPLOYMENT_PREVIEW_STALE', 'SERVER_ACTION_FAILED']) {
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

test('managed lifecycle reads use only the control plane and distinguish RUNNING from confirmation of a version', async t => {
  for (const runtime of ['dsh-native', 'codex', 'ksxc']) {
    const f = await fixture(t, { runtime, deploymentType: 'ManagedRuntime', versionedManaged: true });
    let endpointReads = 0;
    const service = createStudioDeployments({ ...f.options, fetchImpl: async () => {
      endpointReads++;
      throw new TypeError('runtime is unreachable from this desktop');
    } });
    const checked = await service.prepare(f.input);
    const receipt = await service.create({ ...f.request, previewId: checked.previewId });
    await f.settled();
    f.remote.Basic.Status = 'CREATING';
    assert.equal((await service.refresh(receipt.id)).state, 'STARTING');
    f.remote.Basic.Status = 'RUNNING';
    delete f.remote.Basic.ReadyReplicas;
    f.remote.DeploymentState.Ready = false;
    assert.equal((await service.refresh(receipt.id)).state, 'READY');
    assert.equal(endpointReads, 0, runtime);
    f.remote.DeploymentState.Ready = true;
    f.remote.Basic.ReadyReplicas = 1;
    assert.equal((await service.refresh(receipt.id)).platformVersionId, 'v1');
    assert.equal(endpointReads, 0, runtime);
  }
});

test('a cloud-derived draft without a verified update target cannot silently publish a new instance', async t => {
  const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime', versionedManaged: true });
  const { agentId } = f.input;
  const localStore = { get: async () => ({ metadata: { id: agentId, revision: 2, local: true, restoreSource: { cloudAgentId: 'ar-existing' } },
    spec: { runtime: { type: 'dsh-native' } } }) };
  const service = createStudioDeployments({ ...f.options, localStore });
  await assert.rejects(service.preparePublication({ agentId, revision: 2 }), { code: 'PUBLICATION_TARGET_REQUIRED' });
  assert.equal(f.calls.filter(([action]) => action === 'create').length, 0);
});

test('the Pod log route accepts a cloud-only managed Agent and binds stdout to an instance name in the current account', async t => {
  const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime', versionedManaged: true });
  const id = 'ar-cloud-test';
  const queries = [];
  let reportedId = id;
  const client = { ...f.options.client, forAgent(agentId, scope) {
    assert.equal(agentId, id);
    assert.ok(scope.values);
    return {
      get: async () => ({ data: { Basic: { AgentId: id }, Deployment: { DeploymentType: 'ManagedRuntime', RuntimeConfig: { Name: 'dsh-native' } } } }),
      instances: async () => ({ data: { AgentId: reportedId, Total: 1, Instances: [{ InstanceId: 'instance-uuid', InstanceName: id + '-0' }] } }),
      logs: async query => { queries.push(query); return { data: { AgentId: id, Instance: id + '-0', Total: 1, Logs: ['ready'] } }; },
    };
  } };
  const service = createStudioDeployments({ ...f.options, client });
  const routes = createDeploymentRoutes({ deployments: async () => service });
  const listing = await routes('deployments/runtimeLogs', { agentId: id, listOnly: true });
  assert.equal(listing.value.records[0].name, id + '-0');
  assert.equal(queries.length, 0);
  assert.deepEqual((await routes('deployments/runtimeLogs', { agentId: id, instance: id + '-0' })).value.lines, ['ready']);
  assert.equal(queries[0].Instance, id + '-0');
  assert.equal((await service.runtimeLogs({ agentId: id, instance: 'instance-uuid' })).unavailable, true);
  reportedId = 'ar-another';
  await assert.rejects(service.runtimeLogs({ agentId: id }), { code: 'DEPLOYMENT_LOGS_UNAVAILABLE' });
  assert.equal(queries.length, 1);
  // Historical logs must not depend on there still being a live Pod.
  const release = { stepCode: 'init_container', startTime: 1765188000000, endTime: 1765188045000 };
  const reply = await routes('deployments/runtimeLogs', { agentId: id, release });
  assert.deepEqual(reply.value.release, release);
  assert.deepEqual(queries[1], { Page: 1, PageSize: 200, LogType: 'Stdout', Keyword: 'init_container',
    StartTime: release.startTime, EndTime: release.endTime });
  for (const invalid of [{}, { stepCode: 'init* OR release' }, { ...release, endTime: 1 }]) {
    await assert.rejects(service.runtimeLogs({ agentId: id, release: invalid }), { code: 'INVALID_QUERY' });
  }
  assert.equal(queries.length, 2);
  reportedId = id;
  const range = { startTime: 1765188000000, endTime: 1765274400000 };
  const pod = await routes('deployments/runtimeLogs', { agentId: id, instance: id + '-0', range });
  assert.deepEqual(pod.value.range, range);
  assert.deepEqual(queries[2], { Page: 1, PageSize: 200, LogType: 'Stdout', Instance: id + '-0',
    StartTime: range.startTime, EndTime: range.endTime });
  for (const input of [{ range, release }, { range, listOnly: true }, { range: {} },
    { range: { ...range, endTime: range.startTime } }, { range: { ...range, startTime: -1 } }]) {
    await assert.rejects(service.runtimeLogs({ agentId: id, ...input }), { code: 'INVALID_QUERY' });
  }
  assert.equal(queries.length, 3);
});

test('denied deployment keeps the local draft and blocks previews, confirmed publication and direct creation before writes', async t => {
  const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime', versionedManaged: true });
  const { agentId } = f.input;
  const draft = { metadata: { id: agentId, local: true, name: 'Local draft', revision: 2 }, spec: { runtime: { type: 'dsh-native' }, bindings: {} } };
  const service = createStudioDeployments({ ...f.options, localStore: { get: async () => draft } });
  const publication = { agentId, revision: 2, deploymentId: null };
  const preview = await service.preparePublication(publication);
  const checks = [];
  f.options.client.checkDeploymentPermission = async (op, id) => {
    checks.push([op, id]); throw Object.assign(new Error('Permission denied'), { code: 'DEPLOYMENT_PERMISSION_DENIED' });
  };
  const before = f.calls.length;
  for (const attempt of [() => service.preparePublication(publication),
    () => service.publish({ ...publication, previewId: preview.previewId, requestId: randomUUID() }),
    () => service.prepare(f.input), () => service.create(f.request)]) {
    await assert.rejects(attempt(), { code: 'DEPLOYMENT_PERMISSION_DENIED' });
  }
  assert.deepEqual(checks.map(([op]) => op), Array(4).fill('create'));
  assert.equal(f.calls.length, before);
  assert.deepEqual(await f.options.operations.list(), []);
});

test('scoped update and rollback authorization is checked on the original Agent again after preview', async t => {
  const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime', versionedManaged: true });
  const creation = await f.service.create(f.request); await f.settled(); await f.service.refresh(creation.id);
  const { agentId } = f.input;
  const definition = { agentId, revision: 3, metadata: { id: agentId, name: 'Agent', local: true, revision: 3 },
    spec: { runtime: { type: 'dsh-native' }, instructions: { system: 'Changed locally' }, bindings: { modelProfileId: 'model' } } };
  const build = await f.options.build.build({ ...definition, bindings: definition.spec.bindings });
  const update = { deploymentId: creation.id, buildId: build.id };
  const preview = await f.service.prepareUpdate(update);
  const checks = [];
  f.options.client.checkDeploymentPermission = async (op, target) => {
    checks.push([op, target]);
    throw Object.assign(new Error('Denied'), { code: 'DEPLOYMENT_PERMISSION_DENIED' });
  };
  await assert.rejects(f.service.applyUpdate({ ...preview, idempotencyKey: 'permission-test-update' }), { code: 'DEPLOYMENT_PERMISSION_DENIED' });
  await assert.rejects(f.service.prepareUpdate({ deploymentId: creation.id, rollbackVersionId: 'initial' }), { code: 'DEPLOYMENT_PERMISSION_DENIED' });
  assert.deepEqual(checks, [['update', f.remote.Basic.AgentId], ['rollback', f.remote.Basic.AgentId]]);
  let admitted = true;
  f.options.client.checkDeploymentPermission = async () => {
    if (!admitted) throw Object.assign(new Error('Revoked'), { code: 'DEPLOYMENT_PERMISSION_DENIED' });
    admitted = false;
  };
  await f.service.applyUpdate({ ...preview, idempotencyKey: 'permission-test-queue' });
  await f.settled();
  const current = await f.service.get(creation.id);
  assert.equal(current.rollout.status, 'FAILED');
  assert.equal(current.failure.code, 'DEPLOYMENT_PERMISSION_DENIED');
  assert.equal(current.state, 'READY');
  assert.deepEqual(f.calls.filter(([name]) => ['update', 'rollback'].includes(name)), []);
});

for (const legacy of [false, true]) test(`imported draft confirms the original single-replica Agent and never creates (legacy pre: ${legacy})`, async t => {
  const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime', versionedManaged: true });
  await f.service.create(f.request);
  await f.settled();
  const { remote, values, options } = f;
  Object.assign(remote.Deployment, { Region: 'cn-beijing-6', Resource: { Cpu: 2, Memory: 8 },
    Scaling: { MinReplicas: 1, MaxReplicas: 1 } });
  const cloudAgentId = remote.Basic.AgentId;
  f.release.id = 'catalog-alias-for-current-version';
  const storeDir = join(f.root, 'other-deployments');
  const localStore = createAgentStore({ storeDir: join(f.root, 'other-local') });
  const service = createStudioDeployments({ ...options, storeDir, localStore });
  const source = legacy ? readCloudDeclarationDraft({ cloudAgentId, remote, scope: credentialScopes(values)[1] })
    : await service.draftRestoreSource({ cloudAgentId });
  if (legacy) delete source.source.manifestSha256;
  const saved = await localStore.restoreDraft(source);
  if (legacy) await assert.rejects(service.draftRestoreSource({ cloudAgentId }), { code: 'AGENT_RESTORE_DRAFT_EXISTS' });
  const agentId = saved.metadata.id;
  await assert.rejects(service.preparePublication({ agentId, revision: 1, sourceCloudAgentId: cloudAgentId }),
    { code: 'MANAGED_RUNTIME_MODEL_INVALID' });
  await localStore.update(agentId, { expectedRevision: 1, spec: { ...saved.spec, instructions: { system: 'after import' },
    bindings: { modelProfileId: 'model' } } });
  const input = { agentId, revision: 2, sourceCloudAgentId: cloudAgentId };
  const prepare = () => service.preparePublication(input);
  await assert.rejects(service.preparePublication({ agentId, revision: 2 }), { code: 'PUBLICATION_TARGET_REQUIRED' });
  await assert.rejects(service.preparePublication({ ...input, sourceCloudAgentId: 'ar-other' }), { code: 'PUBLICATION_PREVIEW_CHANGED' });
  values.cloudCustomSource = 'another';
  await assert.rejects(prepare(), { code: 'PUBLICATION_TARGET_REQUIRED' });
  values.cloudCustomSource = 'pre';
  remote.Deployment.Scaling.MaxReplicas = 3;
  await assert.rejects(prepare(), { code: 'DEPLOYMENT_RESOURCE_INVALID' });
  remote.Deployment.Scaling.MaxReplicas = 1;
  const check = options.client.checkDeploymentPermission;
  options.client.checkDeploymentPermission = async () => { throw Object.assign(Error('denied'), { code: 'DEPLOYMENT_PERMISSION_DENIED' }); };
  await assert.rejects(prepare(), { code: 'DEPLOYMENT_PERMISSION_DENIED' });
  options.client.checkDeploymentPermission = async (action, id) => {
    assert.equal(action, 'update');
    assert.equal(id, cloudAgentId);
    return check(action, id);
  };
  const preview = await prepare();
  assert.equal(preview.cloudAgentId, cloudAgentId);
  assert.equal(preview.platformVersionId, 'v1');
  assert.equal(preview.resources.memoryGiB, 8);
  assert.equal(preview.releaseId, f.release.id);
  assert.deepEqual(preview.comparison.running.bindings.mcpServers, ['search']);
  const payload = { ...input, previewId: preview.previewId, requestId: randomUUID() };
  remote.DeploymentState.DesiredVersionId = remote.DeploymentState.ObservedVersionId = 'v-other';
  await assert.rejects(service.publish(payload), { code: 'PUBLICATION_PREVIEW_CHANGED' });
  remote.DeploymentState.DesiredVersionId = remote.DeploymentState.ObservedVersionId = 'v1';
  assert.deepEqual(await service.workbenchReceipts(), []);
  const op = await service.publish(payload);
  assert.equal((await service.publish(payload)).id, op.id);
  await f.settled();
  const state = await options.operations.get(op.id);
  assert.equal(state.status, 'succeeded', JSON.stringify(state.result));
  assert.deepEqual(f.calls.filter(([a]) => ['create', 'update'].includes(a)).map(([a]) => a), ['create', 'update']);
  const change = f.calls.find(([a]) => a === 'update')[1];
  assert.equal(change.ExpectedVersionId, 'v1');
  assert.match(change.ManagedRuntimeConfig.Manifest, /after import/);
  const [item] = (await service.publications(agentId)).items;
  assert.equal(item.mode, 'update');
  assert.equal(item.state, 'succeeded');
  assert.equal(item.platformVersionId, 'v2');
  values.cloudCustomSource = '';
  const again = createStudioDeployments({ ...options, storeDir, localStore });
  const [receipt] = await again.workbenchReceipts();
  assert.equal(receipt.cloudAgentId, cloudAgentId);
  assert.equal(receipt.revision, 2);
  const json = await readFile(join(storeDir, receipt.id + '.json'), 'utf8');
  assert.doesNotMatch(json, /model-private|search-private|test-sk|normalized by platform fixture/);
  assert.equal((await again.publications(agentId)).items[0].state, 'succeeded');
  options.client.checkDeploymentPermission = check;
  const rollback = await again.prepareUpdate({ deploymentId: receipt.id, rollbackVersionId: 'initial' });
  assert.equal(rollback.rollbackPlatformVersionId, 'v1');
  await again.applyUpdate({ ...rollback, idempotencyKey: randomUUID() });
  await f.settled();
  const original = await again.refresh(receipt.id);
  assert.equal(original.state, 'READY');
  assert.equal(localPublicationStatus(await localStore.get(agentId), [summarizeDeployment(original)], 'available'), 'changed');
  const restored = await again.draftRestoreSource({ cloudAgentId, deploymentId: receipt.id });
  assert.equal(restored.source.cloudVersionId, 'v1');
  assert.equal(restored.definition.metadata.id, agentId);
  assert.equal(restored.highestBuildRevision, 2);
  const repeat = await again.preparePublication({ agentId, revision: 2, deploymentId: receipt.id });
  assert.equal(repeat.comparison.running.versionId, 'v1');
  assert.equal(repeat.comparison.running.model, preview.comparison.running.model);
  assert.deepEqual(repeat.comparison.running.bindings.mcpServers, ['search']);
});

test('KSXC freezes the OAuth declaration alongside the existing API key binding', async t => {
  const cloud = { resourceId: 'cloud', endpointUrl: 'https://cloud.example/mcp', description: 'Cloud tools',
    authMode: 'oauth', oauth: { scopes: ['read'], client_id: 'public' } };
  const f = await fixture(t, { runtime: 'ksxc', deploymentType: 'ManagedRuntime', health: false,
    bindings: { modelProfileId: 'ksxc-preference', mcpServers: ['search', cloud] } });
  await f.service.create(f.request);
  await f.settled();
  const creation = f.calls.find(([action]) => action === 'create')[1];
  const config = creation.ManagedRuntimeConfig;
  const resources = parseManagedRuntimeManifest(config.Manifest, { runtimeName: 'ksxc', runtimeVersion: config.RuntimeVersion }).resources;
  const [key, oauth] = resources.mcp_servers;
  assert.equal(key.endpoint, 'https://search.example/mcp');
  assert.ok(key.env_refs.Authorization);
  assert.deepEqual(oauth, { id: 'cloud', endpoint: cloud.endpointUrl, transport: 'http', description: cloud.description,
    auth_mode: 'oauth', oauth: cloud.oauth });
  assert.equal(creation.Advanced.EnvironmentVariables.filter(row => row.Key.startsWith('MCP_STUDIO_')).length, 1);
  assert.ok(!config.Manifest.includes('search-private'));
});

for (const runtime of ['harness', 'dsh-native']) {
  test(runtime + ' publication preview rejects an installed local MCP before confirming (#24014)', async t => {
    const storeDir = await mkdtemp(join(tmpdir(), 'local-mcp-24014-'));
    t.after(() => rm(storeDir, { force: true, recursive: true }));
    const store = createLocalMcpStore({ storeDir });
    const record = await store.create({ name: 'installed-stdio-mcp', server: { name: 'installed-stdio-mcp', transport: 'stdio', command: 'npx', args: ['-y', 'fixture-mcp'] } });
    const adapters = createLocalResourceAdapters({ resourceStore: store });
    t.after(() => adapters.close());
    const f = await fixture(t, { runtime, deploymentType: 'ManagedRuntime', versionedManaged: true });
    f.options.adapters = adapters;
    const agentId = f.input.agentId;
    const draft = { metadata: { id: agentId, local: true, name: 'Local MCP', revision: 3 },
      spec: { runtime: { type: runtime }, instructions: { system: 'prompt' }, bindings: { modelProfileId: 'model', mcpServers: [record.resourceId] } } };
    const service = createStudioDeployments({ ...f.options, localStore: { get: async () => draft, getRevision: async () => draft } });
    await assert.rejects(service.preparePublication({ agentId, revision: 3, deploymentId: null }),
      { code: 'MANAGED_RUNTIME_MCP_LOCAL_UNSUPPORTED', message: /本机安装的 MCP 进程/ });
    for (const endpointUrl of ['http://127.1:8080/mcp', 'http://localhost:8888/sse', 'http://[::1]/mcp',
      'http://[::ffff:127.0.0.2]/mcp', 'http://[::ffff:0.0.0.0]/mcp', 'https://service.localhost./mcp']) {
      const local = await store.create({ name: 'desktop-http', server: { name: 'desktop-http', transport: 'http', endpointUrl } });
      draft.spec.bindings.mcpServers = [local.resourceId];
      await assert.rejects(service.preparePublication({ agentId, revision: 3, deploymentId: null }),
        { code: 'MANAGED_RUNTIME_MCP_LOCAL_UNSUPPORTED', message: /本机回环地址/ });
    }
    for (const endpointUrl of ['https://mcp.example/service', 'https://localhost-api.example/mcp', 'https://127.example/mcp']) {
      const remote = await store.create({ name: 'remote-http', server: { name: 'remote-http', transport: 'http', endpointUrl } });
      draft.spec.bindings.mcpServers = [remote.resourceId];
      assert.ok((await service.preparePublication({ agentId, revision: 3, deploymentId: null })).previewId);
    }
    assert.equal(f.calls.some(([action]) => ['create', 'update', 'upload'].includes(action)), false,
      'a rejected preview must not freeze a build or touch the cloud target');
  });

  test(runtime + ' publication keeps OAuth cloud MCP authorization instead of dropping it silently (#24014)', async t => {
    const binding = { resourceId: 'mcp-oauth-cloud' };
    const detail = { mcp_id: 'mcp-oauth-cloud', name: 'oauth cloud mcp', mcp_endpoint: 'https://cloud.example/mcp',
      auth_mode: 'oauth', oauth: { scopes: ['mcp:read'] } };
    const adapters = createLocalResourceAdapters({ serverClient: { action: async () => ({ data: detail }) },
      credentials: { resolve: async () => null } });
    t.after(() => adapters.close());
    const f = await fixture(t, { runtime, deploymentType: 'ManagedRuntime', versionedManaged: true, bindings: { mcpServers: [binding] } });
    f.options.adapters = adapters;
    const agentId = f.input.agentId;
    const draft = { metadata: { id: agentId, local: true, name: 'OAuth MCP', revision: 3 },
      spec: { runtime: { type: runtime }, instructions: { system: 'prompt' }, bindings: { modelProfileId: 'model', mcpServers: [binding] } } };
    const service = createStudioDeployments({ ...f.options, localStore: { get: async () => draft, getRevision: async () => draft } });
    const preview = await service.preparePublication({ agentId, revision: 3, deploymentId: null });
    await service.publish({ agentId, revision: 3, deploymentId: null, previewId: preview.previewId, requestId: randomUUID() });
    await f.settled();
    const [receipt] = (await service.publications(agentId)).items;
    assert.equal(receipt.state, 'succeeded', JSON.stringify(receipt.failure));
    const creation = f.calls.find(([action]) => action === 'create')[1];
    const config = creation.ManagedRuntimeConfig;
    const declaration = parseManagedRuntimeManifest(config.Manifest, { runtimeName: runtime, runtimeVersion: config.RuntimeVersion });
    assert.deepEqual(declaration.resources.mcp_servers, [{ id: 'mcp-oauth-cloud', endpoint: 'https://cloud.example/mcp',
      transport: 'http', auth_mode: 'oauth', description: 'mcp-oauth-cloud', oauth: { scopes: ['mcp:read'] } }]);
    assert.equal((creation.Advanced.EnvironmentVariables || []).some(row => row.Key.startsWith('MCP_STUDIO_')), false);
  });

  test(runtime + ' publication preview rejects an OAuth MCP mixed with static credentials (#24014)', async t => {
    const binding = { resourceId: 'mcp-oauth-mixed', endpointUrl: 'https://cloud.example/mcp', authMode: 'oauth', oauth: { scopes: ['read'] } };
    const adapters = createLocalResourceAdapters({ resourceStore: { get: async () => null } });
    t.after(() => adapters.close());
    const f = await fixture(t, { runtime, deploymentType: 'ManagedRuntime', versionedManaged: true });
    f.options.adapters = adapters;
    const agentId = f.input.agentId;
    const draft = { metadata: { id: agentId, local: true, name: 'Mixed OAuth', revision: 3 },
      spec: { runtime: { type: runtime }, instructions: { system: 'prompt' }, bindings: { modelProfileId: 'model', mcpServers: [{ ...binding, credentialRef: 'env://legacy-token' }] } } };
    const service = createStudioDeployments({ ...f.options, localStore: { get: async () => draft, getRevision: async () => draft }, credentials: { resolve: async () => ({ value: 'legacy' }) } });
    await assert.rejects(service.preparePublication({ agentId, revision: 3, deploymentId: null }),
      { code: 'MANAGED_RUNTIME_MCP_AUTH_INVALID' });
    draft.spec.bindings.mcpServers = [{ ...binding, oauth: { scopes: [] } }];
    await assert.rejects(service.preparePublication({ agentId, revision: 3, deploymentId: null }),
      { code: 'MANAGED_RESOURCE_INVALID' });
    assert.deepEqual(f.calls, []);
  });

  test(runtime + ' publishes a custom MCP with only its own sensitive credential', async t => {
    const binding = { resourceId: 'custom-id', catalog: 'custom-mcp', credentialRef: 'AGENTKIT_MCP_TEST' };
    const endpoint = 'https://custom.example/mcp/';
    const token = 'private-mcp-fixture';
    const value = runtime === 'dsh-native' ? `Bearer ${token}` : token;
    const cloudMcp = { binding,
      credentials: { resolve: async name => name === binding.credentialRef ? { value } : null },
      serverClient: { customMcpServers: async ({ id }) => id === binding.resourceId ? { ...binding, endpoint, transport: 'http' } : null } };
    const f = await fixture(t, { runtime, deploymentType: 'ManagedRuntime', cloudMcp });
    const created = await f.service.create(f.request);
    await f.settled();
    const payload = f.calls.find(([action]) => action === 'create')[1];
    const config = payload.ManagedRuntimeConfig;
    const declaration = parseManagedRuntimeManifest(config.Manifest, { runtimeName: runtime, runtimeVersion: config.RuntimeVersion });
    const [mcp] = declaration.resources.mcp_servers;
    assert.equal(mcp.id, binding.resourceId);
    assert.equal(mcp.endpoint, endpoint);
    const environment = payload.Advanced.EnvironmentVariables;
    assert.deepEqual(environment.find(row => row.Key === mcp.env_refs.Authorization),
      { Key: mcp.env_refs.Authorization, Value: 'Bearer private-mcp-fixture', IsSensitive: true });
    assert.doesNotMatch(JSON.stringify([declaration, f.preview, await f.service.get(created.id)]), /private-mcp-fixture/);
    assert.equal(f.calls.some(([action]) => action === 'upload'), false);
    const server = await createMcpLoopbackService({ transport: 'http', getCredential: () => token });
    const served = createLocalResourceAdapters({
      credentials: { resolve: async name => ({ value: environment.find(row => row.Key === name)?.Value }) },
      fetchImpl: (url, options) => {
        assert.equal(String(url), endpoint);
        return fetch(server.endpoint, options);
      },
    });
    t.after(async () => { await served.close(); await server.close(); });
    const [resource] = managedResourceBindings(declaration.resources).mcpServers;
    assert.equal((await served.callMcpTool(resource, server.toolName, {}))[0].text, server.receipt);
    assert.equal(server.counts.called, 1);
    assert.equal(server.counts.authenticated, server.counts.requests);
  });

  test(runtime + ' publishes a changed description with unchanged instructions and KSMem default region', async t => {
    const f = await fixture(t, { runtime, deploymentType: 'ManagedRuntime', versionedManaged: true, bindings: { mcpServers: [] } });
    const { agentId } = f.input;
    const draft = { metadata: { id: agentId, local: true, name: 'Test agent', description: 'Old text', revision: 3 },
      spec: { runtime: { type: runtime }, description: 'Old text', instructions: { system: 'Same prompt' },
        bindings: { modelProfileId: 'model', plugins: [{ enabled: true, config: { binding: { resource: {
          kind: 'memory-instance', id: 'ksmem-test', region: 'Default-CN', memory_type: 'ksmem',
        } } } }] } } };
    const service = createStudioDeployments({ ...f.options, localStore: { get: async () => draft, getRevision: async () => draft } });
    const publish = async deploymentId => {
      const input = { agentId, revision: draft.metadata.revision, deploymentId };
      const preview = await service.preparePublication(input);
      await service.publish({ ...input, previewId: preview.previewId, requestId: randomUUID() });
      await f.settled();
      if (deploymentId) await service.refresh(deploymentId);
      const [receipt] = (await service.publications(agentId)).items;
      assert.equal(receipt.state, 'succeeded', JSON.stringify(receipt.error));
      return receipt.deploymentId;
    };
    const id = await publish(null);
    await service.refresh(id);
    draft.metadata.revision++;
    draft.spec.description = 'New text';
    await publish(id);
    const writes = f.calls.filter(([action]) => ['create', 'update'].includes(action));
    assert.deepEqual(writes.map(([, data]) => data.Description), ['Old text', 'New text']);
    for (const [, data] of writes) {
      const config = data.ManagedRuntimeConfig;
      const declaration = parseManagedRuntimeManifest(config.Manifest, { runtimeName: config.RuntimeName, runtimeVersion: config.RuntimeVersion });
      assert.deepEqual(declaration.resources.memory, { id: 'ksmem-test' });
      assert.equal(declaration.description, data.Description);
    }
    draft.metadata.revision++;
    draft.spec.bindings.plugins[0].config.binding.resource.region = 'invalid region';
    await assert.rejects(fixture(t, { runtime, deploymentType: 'ManagedRuntime', bindings: draft.spec.bindings }), /记忆库/);
  });
}

test('KSXC publication preview names the local-file bindings that cannot deploy declaratively (#23920)', async t => {
  const f = await fixture(t, { runtime: 'ksxc', deploymentType: 'ManagedRuntime', health: false,
    bindings: { modelProfileId: 'ksxc-preference', mcpServers: [] } });
  const agentId = f.input.agentId;
  const draft = { metadata: { id: agentId, local: true, name: 'KSXC local skill', revision: 3 },
    spec: { runtime: { type: 'ksxc' }, instructions: { system: 'prompt' },
      bindings: { modelProfileId: 'ksxc-preference', skills: ['skill-local-1'] } } };
  const service = createStudioDeployments({ ...f.options, localStore: { get: async () => draft, getRevision: async () => draft } });
  await assert.rejects(service.preparePublication({ agentId, revision: 3, deploymentId: null }),
    { code: 'KSXC_DEPLOYMENT_UNSUPPORTED', message: /KSXC 仅支持声明式托管部署：本地技能（1 个）需要运行包/ });
  assert.equal(f.calls.some(([action]) => ['create', 'update', 'upload'].includes(action)), false,
    'a rejected preview must not freeze a build or touch the cloud target');
});

async function publishDescriptionChange(t, runtime, loseResponse) {
  const f = await fixture(t, { runtime, deploymentType: 'ManagedRuntime', versionedManaged: true });
  const { agentId } = f.input;
  const draft = { metadata: { id: agentId, local: true, name: 'Edit test', revision: 3 },
    spec: { runtime: { type: runtime }, description: 'Before', instructions: { system: 'Same prompt' },
      bindings: { modelProfileId: 'model', mcpServers: ['search'] } } };
  const options = { ...f.options, localStore: { get: async () => draft, getRevision: async () => draft } };
  const service = createStudioDeployments(options);
  const submit = async deploymentId => {
    const input = { agentId, revision: draft.metadata.revision, deploymentId };
    const { previewId } = await service.preparePublication(input);
    await service.publish({ ...input, previewId, requestId: randomUUID() });
    await f.settled();
  };
  await submit(null);
  const [first] = (await service.publications(agentId)).items;
  assert.equal(first.state, 'succeeded');
  draft.metadata.revision++;
  draft.spec.description = 'After';
  f.control.deferManagedReady = true;
  if (loseResponse) {
    f.access.responseLost = true;
    f.access.updateError = Object.assign(new Error('secret upstream payload'), { code: 'ECONNRESET' });
  }
  await submit(first.deploymentId);
  return { f, first, agentId, restart: createStudioDeployments(options) };
}

test('a failed update to v2 is reported without failing the still-running v1 or replaying the update', async t => {
  const { f, first, agentId, restart } = await publishDescriptionChange(t, 'dsh-native', false);
  assert.equal(f.remote.Basic.Status, 'RUNNING');
  assert.equal(f.remote.DeploymentState.ObservedVersionId, 'v1');
  Object.assign(f.remote.DeploymentState, { Phase: 'FAILED', Error: { Code: 'RUNTIME_DEPLOYMENT_FAILED' } });
  assert.equal((await restart.refresh(first.deploymentId)).state, 'ACTION_REQUIRED');
  const [failed, previous] = (await restart.publications(agentId)).items;
  assert.equal(failed.state, 'failed');
  assert.equal(failed.failure.code, 'RUNTIME_DEPLOYMENT_FAILED');
  assert.equal(failed.targetPlatformVersionId, 'v2');
  assert.equal(previous.state, 'succeeded');
  assert.equal(previous.platformVersionId, 'v1');
  assert.equal(f.calls.filter(([action]) => action === 'update').length, 1);
});

for (const runtime of ['dsh-native', 'harness', 'codex']) {
  test(runtime + ' recovers an unacknowledged description-only update from a new frozen version (#23553)', async t => {
    const { f, first, agentId, restart } = await publishDescriptionChange(t, runtime, true);
    const [pending] = (await restart.publications(agentId)).items;
    assert.equal(pending.state, 'unknown');
    assert.ok(pending.retryReadUntil > Date.now());
    assert.equal(JSON.stringify(pending).includes('secret upstream payload'), false);
    const refresh = async () => (await restart.refresh(first.deploymentId)).state;
    f.remote.Basic.Description = 'After';
    assert.equal(await refresh(), 'UPDATE_UNKNOWN', 'old serving version');
    Object.assign(f.remote.DeploymentState, { Ready: true, ObservedVersionId: 'v2', DesiredVersionId: 'v3' });
    f.remote.DeploymentState.Phase = 'FAILED';
    assert.equal(await refresh(), 'UPDATE_UNKNOWN', 'unrelated failed target is not this operation');
    f.remote.DeploymentState.Phase = 'READY';
    f.remote.DeploymentState.DesiredVersionId = 'v2';
    f.remote.Basic.Description = 'Before';
    assert.equal(await refresh(), 'UPDATE_UNKNOWN', 'wrong description');
    f.remote.Basic.Description = 'After';
    assert.equal(await refresh(), 'READY');
    const [confirmed, original] = (await restart.publications(agentId)).items;
    assert.equal(confirmed.platformVersionId, 'v2');
    assert.equal(confirmed.state, 'succeeded');
    assert.equal(confirmed.cloudAgentId, first.cloudAgentId);
    assert.equal(confirmed.failure, null);
    assert.equal(original.platformVersionId, 'v1');
    assert.equal(f.calls.filter(([kind]) => kind === 'update').length, 1);
  });
}

test('recreation after deleting the old instance requires a fresh, unique matching receipt (#23702)', async t => {
  const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime', versionedManaged: true });
  const { agentId } = f.input;
  const initial = await f.service.create(f.request);
  await f.settled();
  const draft = { metadata: { id: agentId, local: true, name: 'New name', revision: 4 },
    spec: { runtime: { type: 'dsh-native' }, description: 'New description', instructions: { system: 'New instructions' },
      bindings: { modelProfileId: 'model', mcpServers: ['search'] } } };
  const localStore = { get: async () => draft, getRevision: async () => draft };
  const client = { ...f.options.client, createAgent: async payload => {
    await f.options.client.createAgent(payload);
    Object.assign(f.remote.Basic, { Description: payload.Description, Creator: 'operator', CreatedAt: new Date().toISOString() });
    throw new Error('lost response');
  }, forAgent: id => id === 'ar-cloud-new' ? { get: async () => ({ data: f.remote }) } : f.options.client.forAgent(id) };
  const service = createStudioDeployments({ ...f.options, localStore, client });
  f.control.failNextDetail = Object.assign(new Error('Gone'), { status: 404, action: 'GetAgent' });
  await assert.rejects(service.preparePublication({ agentId, revision: 4, deploymentId: initial.id }), { code: 'DEPLOYMENT_CLOUD_DELETED' });
  const { previewId } = await service.preparePublication({ agentId, revision: 4 });
  await service.publish({ agentId, revision: 4, previewId, requestId: randomUUID() });
  await f.settled();
  const read = async () => (await service.publications(agentId)).items[0];
  assert.equal((await read()).state, 'unknown', 'cannot reuse a retired ID');
  f.remote.Basic.AgentId = 'ar-cloud-new';
  f.remote.Network.PublicEndpoint = 'https://ar-cloud-new.agent-pre.kspmas.ksyun.com';
  f.remote.Basic.Creator = 'someone-else';
  assert.equal((await read()).state, 'unknown');
  f.remote.Basic.Creator = 'operator';
  const time = f.remote.Basic.CreatedAt;
  f.remote.Basic.CreatedAt = '2000-01-01T00:00:00Z';
  assert.equal((await read()).state, 'unknown');
  f.remote.Basic.CreatedAt = time;
  const result = await read();
  assert.equal(result.state, 'succeeded');
  assert.equal(result.cloudAgentId, 'ar-cloud-new');
  assert.equal(f.remote.Basic.Name, draft.metadata.name);
  const requests = f.calls.filter(([kind]) => kind === 'create');
  assert.equal(requests.length, 2);
  assert.match(requests[1][1].ManagedRuntimeConfig.Manifest, /New instructions/);
});

test('a failed target stops the spinner even when Basic still says CREATING', async t => {
  const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime', versionedManaged: true, initialStatus: 'CREATING' });
  const created = await f.service.create(f.request);
  await f.settled();
  Object.assign(f.remote.DeploymentState, { Ready: false, Phase: 'FAILED', ObservedVersionId: null,
    Error: { Code: 'RUNTIME_DEPLOYMENT_FAILED', Message: 'upstream private details' } });
  const record = await f.service.refresh(created.id);
  assert.equal(record.state, 'FAILED');
  assert.equal(record.failure.code, 'RUNTIME_DEPLOYMENT_FAILED');
  assert.doesNotMatch(JSON.stringify(record), /upstream private details/);
  assert.equal(record.cloudAgentId, created.cloudAgentId || f.remote.Basic.AgentId);
});

for (const runtime of ['dsh-native', 'harness', 'codex']) {
  test(runtime + ' preserves multiline Agent metadata while publishing a valid manifest (#23553)', async t => {
    const f = await fixture(t, { runtime, deploymentType: 'ManagedRuntime', versionedManaged: true, bindings: { mcpServers: [] } });
    const { agentId } = f.input;
    const prompt = 'First instruction\nSecond instruction';
    const draft = { metadata: { id: agentId, local: true, name: 'Description test', revision: 3, description: 'Old metadata' },
      spec: { runtime: { type: runtime }, instructions: { system: prompt }, bindings: { modelProfileId: 'model', mcpServers: [] } } };
    const service = createStudioDeployments({ ...f.options, localStore: { get: async () => draft, getRevision: async () => draft } });
    let deploymentId = null, previousVersion;
    const editedPrompt = 'Revised instruction\nSecond instruction';
    for (const [raw, expected, currentPrompt = prompt] of [
      ['第一行\r\n第二行', '第一行\n第二行'],
      ['1. 发布后编辑，修改描述\n2. 保留原实例，再次发布', '1. 发布后编辑，修改描述\n2. 保留原实例，再次发布'],
      // Edit only the prompt while retaining the previously published multiline description.
      ['1. 发布后编辑，修改描述\n2. 保留原实例，再次发布', '1. 发布后编辑，修改描述\n2. 保留原实例，再次发布', editedPrompt],
      ['First\rLast', 'First\nLast', editedPrompt],
      ['First Last', 'First Last', editedPrompt],
    ]) {
      draft.spec.description = raw;
      draft.spec.instructions = { system: currentPrompt };
      const input = { agentId, revision: draft.metadata.revision, deploymentId };
      const { previewId } = await service.preparePublication(input);
      await service.publish({ ...input, previewId, requestId: randomUUID() });
      await f.settled();
      if (deploymentId) await service.refresh(deploymentId);
      const [receipt] = (await service.publications(agentId)).items;
      assert.equal(receipt.state, 'succeeded', JSON.stringify(receipt.failure));
      if (!deploymentId) deploymentId = receipt.deploymentId;
      assert.equal(receipt.deploymentId, deploymentId);
      const [, payload] = f.calls.findLast(([action]) => ['create', 'update'].includes(action));
      assert.equal(receipt.cloudAgentId, f.remote.Basic.AgentId);
      assert.equal(payload.ExpectedVersionId, previousVersion);
      assert.equal(receipt.platformVersionId, f.remote.DeploymentState.ObservedVersionId);
      assert.notEqual(receipt.platformVersionId, previousVersion);
      previousVersion = receipt.platformVersionId;
      assert.equal(payload.Description, expected);
      assert.equal(draft.spec.description, raw);
      const config = payload.ManagedRuntimeConfig;
      const manifest = parseManagedRuntimeManifest(config.Manifest, { runtimeName: config.RuntimeName, runtimeVersion: config.RuntimeVersion });
      assert.equal(manifest.description, expected.replaceAll('\n', ' '));
      assert.equal(manifest.prompt, currentPrompt);
      draft.metadata.revision++;
    }
    assert.deepEqual(f.calls.map(([action]) => action).filter(x => ['create', 'update'].includes(x)), ['create', 'update', 'update', 'update', 'update']);
  });
}

test('a legacy multiline 400 can be resubmitted only after verifying its unchanged base (#23553)', async t => {
  const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime', versionedManaged: true, bindings: { mcpServers: [] } });
  const { agentId } = f.input;
  const draft = { metadata: { id: agentId, name: 'Test agent', local: true, revision: 3 },
    spec: { runtime: { type: 'dsh-native' }, description: 'Before', instructions: { system: 'Same prompt' },
      bindings: { modelProfileId: 'model', mcpServers: [] } } };
  const options = { ...f.options, localStore: { get: async () => draft, getRevision: async () => draft } };
  const service = createStudioDeployments(options);
  const submit = async (api, deploymentId) => {
    const input = { agentId, revision: draft.metadata.revision, deploymentId };
    const { previewId } = await api.preparePublication(input);
    await api.publish({ ...input, previewId, requestId: randomUUID() });
    await f.settled();
  };
  await submit(service, null);
  const [{ deploymentId }] = (await service.publications(agentId)).items;
  await service.refresh(deploymentId);
  draft.metadata.revision++;
  draft.spec.description = 'One\nTwo';
  const requestId = randomUUID();
  f.access.updateError = new AgentEngineError('SERVER_ACTION_FAILED', 'upstream', { action: 'UpdateAgent', status: 400, requestId });
  await submit(service, deploymentId);
  const restart = createStudioDeployments(options);
  const store = createDeploymentStore({ storeDir: options.storeDir });
  const { rollout } = await store.get(deploymentId);
  assert.equal((await restart.refresh(deploymentId)).state, 'UPDATE_UNKNOWN', 'generic 400 with valid manifest remains uncertain');
  const managedManifest = rollout.plan.managedManifest.replace('description: One Two', 'description: "One\\nTwo"');
  assert.notEqual(managedManifest, rollout.plan.managedManifest);
  const legacy = { ...rollout, plan: { ...rollout.plan, managedManifest, managedManifestSha256: sha256(managedManifest) } };
  for (const change of [{ targetVersion: 'v2' }, { failure: { ...rollout.failure, status: 503 } }, { base: { ...rollout.base, manifestSha256: 'bad' } }]) {
    await store.update(deploymentId, { rollout: { ...legacy, ...change } });
    assert.equal((await restart.refresh(deploymentId)).state, 'UPDATE_UNKNOWN');
  }
  await store.update(deploymentId, { rollout: legacy });
  f.remote.DeploymentState.Ready = false;
  assert.equal((await restart.refresh(deploymentId)).state, 'UPDATE_UNKNOWN');
  f.remote.DeploymentState.Ready = true;
  assert.equal((await restart.refresh(deploymentId)).state, 'READY');
  const [rejected] = (await restart.publications(agentId)).items;
  assert.equal(rejected.state, 'failed');
  assert.equal(rejected.failure.code, 'DEPLOYMENT_DESCRIPTION_REJECTED');
  assert.equal(rejected.failure.requestId, requestId);
  assert.equal(f.calls.filter(([action]) => action === 'update').length, 1, 'never replay the old write on refresh');
  f.access.updateError = null;
  await submit(restart, deploymentId);
  await restart.refresh(deploymentId);
  const [retried, old] = (await restart.publications(agentId)).items;
  assert.equal(retried.state, 'succeeded');
  assert.equal(retried.platformVersionId, 'v2');
  assert.equal(old.state, 'failed');
  assert.equal(f.calls.filter(([action]) => action === 'update').length, 2);
});

test('managed publication resolves only the bound primary, including historical object lists', async t => {
  const f = await fixture(t, { runtime: 'dsh-native', deploymentType: 'ManagedRuntime', versionedManaged: true });
  const { agentId } = f.input;
  const draft = { metadata: { id: agentId, local: true, name: 'Preview', revision: 3 },
    spec: { runtime: { type: 'dsh-native' }, instructions: { system: 'Preview' },
      bindings: { modelProfileIds: [{ resourceId: 'model' }, 'retired'] },
      studioDeployment: { cpu: 2, memoryGiB: 8 } } };
  const models = { profile: async id => {
    if (id !== 'model') throw Object.assign(new Error('unavailable'), { code: 'MODEL_NOT_FOUND' });
    return f.profile;
  } };
  const service = createStudioDeployments({ ...f.options, models, localStore: { get: async () => draft } });
  const prepare = () => service.preparePublication({ agentId, revision: 3, deploymentId: null });
  const preview = await prepare();
  assert.ok(preview.previewId);
  draft.spec.bindings.modelProfileId = 'retired';
  await assert.rejects(prepare(), { code: 'MODEL_NOT_FOUND', message: /默认模型/ });
  assert.ok(!f.calls.some(([action]) => action === 'create'));
});
