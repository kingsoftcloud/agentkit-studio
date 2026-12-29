import test from 'node:test';
import assert from 'node:assert/strict';
import { parseStudioImageCatalog, selectStudioImage, createDeploymentImages, STUDIO_IMAGE_CONFIG_KEY } from '../src/deployment-images.mjs';
import { createAgentEngineDeploymentClient } from '../src/server-client.mjs';
import { studioVersions } from '../src/studio-version.mjs';

const release = { id: '0.0.1-example', version: '0.0.1-example', label: 'Studio preview', channel: 'preview', enabled: true,
  image: `hub-vpc-cn-beijing-6.kce.ksyun.com/studio/runtime@sha256:${'a'.repeat(64)}`, port: 8080, platform: 'linux/amd64',
  runtimes: ['dsh-native', 'harness', 'codex'], bundleFormat: 'agentkit.portable-bundle/v1', minimumStudioVersion: '0.0.1', notices: ['Preview acceptance remains incomplete'] };
function response(change = {}) {
  return { Product: 'agentkit-studio', ClientType: 'studio', Region: 'cn-beijing-6', Environment: 'pre-online',
    Configs: { 'bootstrap.default_image': 'legacy/image:latest', [STUDIO_IMAGE_CONFIG_KEY]: {
      format: 'agentkit.runtime-images/v1', environment: 'pre-online', region: 'cn-beijing-6', defaultReleaseId: release.id,
      releases: [{ ...release }], ...change,
    } } };
}

test('image capability labels remain opaque to the Studio shell', () => {
  assert.deepEqual(parseStudioImageCatalog(response(), { runtime: 'dsh-native' }).releases[0].capabilities, []);
  const releases = [{ ...release, capabilities: ['plugin-specific/v1'] }];
  assert.deepEqual(parseStudioImageCatalog(response({ releases }), { runtime: 'dsh-native' }).releases[0].capabilities, ['plugin-specific/v1']);
  for (const capabilities of [null, true, 'plugin-specific/v1', ['plugin-specific/v1', 'plugin-specific/v1'], [{}]]) {
    assert.throws(() => parseStudioImageCatalog(response({ releases: [{ ...release, capabilities }] }), { runtime: 'dsh-native' }), { code: 'DEPLOYMENT_CATALOG_INVALID' });
  }
});

test('catalog compatibility uses the installed Studio version instead of a stale default', async () => {
  const { pluginVersion } = await studioVersions();
  let requestedVersion;
  const images = createDeploymentImages({ configuration: { resolve: async () => ({ values: { cloudRegion: 'pre-online' } }) },
    client: { getBootstrapConfig: async input => { requestedVersion = input.clientVersion; return { data: response({ releases: [{ ...release, minimumStudioVersion: pluginVersion }] }) }; } } });
  assert.equal((await images.resolve('dsh-native')).image.id, release.id);
  assert.equal(requestedVersion, pluginVersion);
});

test('Studio selects only its scoped digest-pinned release, independently of historical defaults', () => {
  for (const runtime of release.runtimes) {
    const catalog = parseStudioImageCatalog(response(), { runtime });
    const selected = selectStudioImage(catalog);
    assert.equal(selected.image, release.image); assert.equal(selected.digest, `sha256:${'a'.repeat(64)}`);
    assert.equal(selected.namespace, 'studio'); assert.equal(selected.repository, 'runtime');
    assert.equal(catalog.environment, 'pre-online');
    selected.notices.push('mutated'); assert.equal(catalog.releases[0].notices.length, 1);
  }
});

test('missing Studio metadata is not replaced by a historical framework image', () => {
  const data = response(); delete data.Configs[STUDIO_IMAGE_CONFIG_KEY];
  assert.throws(() => parseStudioImageCatalog(data, { runtime: 'harness' }), { code: 'DEPLOYMENT_CATALOG_MISSING' });
  assert.throws(() => parseStudioImageCatalog(response(), { runtime: 'openclaw' }), { code: 'DEPLOYMENT_RUNTIME_UNSUPPORTED' });
});

test('missing image metadata identifies the selected environment without changing it', () => {
  const data = response(); delete data.Configs[STUDIO_IMAGE_CONFIG_KEY]; data.Environment = 'online';
  assert.throws(() => parseStudioImageCatalog(data, { runtime: 'dsh-native' }), error =>
    error.code === 'DEPLOYMENT_CATALOG_MISSING' && /线上环境（cn-beijing-6）/.test(error.message));
  assert.equal(data.Environment, 'online');
});

test('invalid scopes, mutable image references and ambiguous releases are refused', () => {
  const cases = [
    { releases: [release, release] }, { defaultReleaseId: 'missing' },
    { releases: [{ ...release, image: 'hub.kce.ksyun.com/studio/runtime:latest' }] },
    { releases: [{ ...release, image: `attacker.invalid/studio/runtime@sha256:${'a'.repeat(64)}` }] },
    { releases: [{ ...release, bundleFormat: 'old-python/v1' }] }, { releases: [{ ...release, runtimes: ['langgraph'] }] },
    { releases: [{ ...release, minimumStudioVersion: '*' }] }, { releases: [{ ...release, port: 22 }] }, { releases: [{ ...release, platform: 'linux/arm64' }] },
  ];
  for (const invalid of cases) assert.throws(() => parseStudioImageCatalog(response(invalid), { runtime: 'harness' }), { code: 'DEPLOYMENT_CATALOG_INVALID' });
  for (const invalid of [{ Product: 'openclaw' }, { ClientType: 'cli' }]) {
    assert.throws(() => parseStudioImageCatalog({ ...response(), ...invalid }, { runtime: 'harness' }), { code: 'DEPLOYMENT_CATALOG_INVALID' });
  }
});

test('a pinned managed update ignores an incomplete sibling but still verifies the target, default and all IDs', async () => {
  const incomplete = { id: 'other', enabled: true, channel: 'preview', port: 8080, label: 'Other', image: 'studio:other' };
  const raw = { releases: [incomplete, release] };
  const target = { image: release.image, manifestFormat: 'agentengine.dsh-manifest/v1' };
  const images = createDeploymentImages({
    configuration: { resolve: async () => ({ values: { cloudRegion: 'pre-online' } }) },
    client: {
      getBootstrapConfig: async () => ({ data: response(raw) }),
      getManagedRuntimeCatalog: async () => ({ data: {
        Environment: 'pre-online', Region: 'cn-beijing-6', Framework: 'dsh-native',
        Configs: { 'runtime.catalog': { 'dsh-native': { versions: { [release.version]: target } } } },
      } }),
    },
  });
  const resolve = id => images.resolve('dsh-native', id, { managed: true });
  const invalid = { code: 'DEPLOYMENT_CATALOG_INVALID' };
  const pinned = await resolve(release.id);
  assert.equal(pinned.image.image, release.image);
  assert.deepEqual(pinned.catalog.releases.map(row => row.id), [release.id]);
  await assert.rejects(resolve(incomplete.id), invalid);
  await assert.rejects(resolve(), invalid);
  await assert.rejects(images.list('dsh-native'), invalid);
  await assert.rejects(resolve('missing'), { code: 'DEPLOYMENT_IMAGE_UNAVAILABLE' });
  target.image = release.image.replace('a'.repeat(64), 'b'.repeat(64));
  await assert.rejects(resolve(release.id), { code: 'DEPLOYMENT_IMAGE_UNAVAILABLE' });
  raw.defaultReleaseId = incomplete.id;
  await assert.rejects(resolve(release.id), invalid);
  raw.defaultReleaseId = release.id;
  raw.releases.push({ ...release, id: incomplete.id });
  await assert.rejects(resolve(release.id), invalid);
});

test('a catalogue copied from another environment names the mismatched scope', () => {
  // Scope mismatch errors retain the actual and expected values so the
  // operator knows which catalogue field needs repair.
  assert.throws(() => parseStudioImageCatalog(response({ environment: 'production' }), { runtime: 'harness' }),
    error => error.code === 'SCOPE_ENVIRONMENT_MISMATCH' && /production/.test(error.message) && /pre-online/.test(error.message));
  assert.throws(() => parseStudioImageCatalog(response({ region: 'cn-guangzhou-1' }), { runtime: 'harness' }),
    error => error.code === 'SCOPE_REGION_MISMATCH' && /cn-guangzhou-1/.test(error.message) && /cn-beijing-6/.test(error.message));
  // A genuinely malformed catalogue keeps the format error.
  assert.throws(() => parseStudioImageCatalog(response({ format: 'agentkit.runtime-images/v0' }), { runtime: 'harness' }), { code: 'DEPLOYMENT_CATALOG_INVALID' });
});

test('disabled, incompatible and removed defaults never silently choose another release', () => {
  for (const unavailable of [{ enabled: false }, { runtimes: ['codex'] }]) {
    const catalog = parseStudioImageCatalog(response({ releases: [{ ...release, ...unavailable }, { ...release, id: 'another' }] }), { runtime: 'harness' });
    assert.equal(catalog.defaultReleaseId, null);
    assert.throws(() => selectStudioImage(catalog), { code: 'DEPLOYMENT_IMAGE_UNAVAILABLE' });
    assert.equal(selectStudioImage(catalog, 'another').id, 'another');
  }
  // A default this client is too old for names the required Studio version
  // instead of the unactionable "no image available".
  const outdated = parseStudioImageCatalog(response({ releases: [{ ...release, minimumStudioVersion: '0.9.0' }, { ...release, id: 'another' }] }), { runtime: 'harness' });
  assert.deepEqual(outdated.outdatedReleases, [{ id: release.id, minimumStudioVersion: '0.9.0' }]);
  assert.throws(() => selectStudioImage(outdated), error =>
    error.code === 'DEPLOYMENT_CLIENT_UPDATE_REQUIRED' && /需要 Studio 0\.9\.0 或更高版本/.test(error.message));
});

test('preview metadata can never become a production target by moving its database scope', () => {
  const stable = { ...release, id: 'stable-online', channel: 'stable' };
  const data = response({ environment: 'production', defaultReleaseId: stable.id, releases: [stable, { ...release }] });
  data.Environment = 'production';
  const catalog = parseStudioImageCatalog(data, { runtime: 'harness' });
  // The preview entry is retired instead of poisoning the whole catalog: an
  // accidental copy of the pre-online history must not disable every deployment.
  assert.deepEqual(catalog.releases.map(item => item.id), [stable.id]);
  assert.deepEqual(catalog.retiredReleases, [{ id: release.id, reason: 'preview-outside-pre-online' }]);
  assert.equal(catalog.defaultReleaseId, stable.id);
  assert.equal(selectStudioImage(catalog).id, stable.id);
  assert.throws(() => selectStudioImage(catalog, release.id), { code: 'DEPLOYMENT_IMAGE_RETIRED' });
  // With no usable release left the catalog stays deployable-free, not silently promoted.
  const only = response({ environment: 'production' }); only.Environment = 'production';
  assert.throws(() => selectStudioImage(parseStudioImageCatalog(only, { runtime: 'harness' })),
    error => error.code === 'DEPLOYMENT_IMAGE_RETIRED' && /暂无其他可用版本/.test(error.message));
});

test('a retired preview default falls back to a published release and says so', () => {
  const stable = { ...release, id: 'stable-online', channel: 'stable' };
  const data = response({ environment: 'production', defaultReleaseId: release.id, releases: [stable, { ...release }] });
  data.Environment = 'production';
  const catalog = parseStudioImageCatalog(data, { runtime: 'harness' });
  assert.equal(catalog.configuredDefaultReleaseId, release.id);
  assert.equal(catalog.defaultReleaseId, stable.id);
  assert.deepEqual(catalog.defaultReleaseFallback, { configured: release.id, id: stable.id, retired: 'preview-outside-pre-online' });
  assert.match(catalog.releases[0].notices.at(-1), /预发候选/);
  assert.equal(selectStudioImage(catalog).id, stable.id);
});

test('image lookup uses the existing signed bootstrap Action and makes no mutation or IAM call', async () => {
  const calls = [];
  const configuration = { resolve: async () => ({ values: { cloudAccessKey: 'test-ak', cloudSecretKey: 'test-sk', cloudRegion: 'pre-online' } }) };
  const client = createAgentEngineDeploymentClient({ configuration, fetchImpl: async (url, init) => {
    calls.push({ url, init }); return new Response(JSON.stringify({ Code: 0, Data: response() }));
  } });
  const images = createDeploymentImages({ client, configuration });
  const { image } = await images.resolve('harness'); assert.equal(image.image, release.image);
  assert.equal(calls.length, 1);
  const { init } = calls[0], payload = JSON.parse(init.body);
  assert.equal(payload.Action, 'GetClientBootstrapConfig');
  assert.equal(payload.Product, 'agentkit-studio'); assert.equal(payload.ClientType, 'studio');
  assert.equal(payload.Framework, 'harness'); assert.equal(payload.Region, 'cn-beijing-6');
  assert.equal(init.headers['X-KSC-CUSTOM-SOURCE'], 'pre');
  assert.match(init.headers.Authorization, /cn-beijing-6\/aicp\/aws4_request/);
});

test('managed publication uses a published image also admitted by the scoped Server runtime catalogue', async () => {
  const compatible = {
    ...release, id: 'shared', version: 'shared',
    image: release.image.replace('a'.repeat(64), 'b'.repeat(64)),
  };
  const authority = {
    Environment: 'pre-online', Region: 'cn-beijing-6', Framework: 'dsh-native',
    Configs: { 'runtime.catalog': { 'dsh-native': {
      default_version: 'server-only',
      versions: {
        shared: { image: compatible.image, manifestFormat: 'agentengine.dsh-manifest/v1' },
        'server-only': { image: release.image, manifestFormat: 'agentengine.dsh-manifest/v1' },
      },
    } } },
  };
  const scopes = [];
  const images = createDeploymentImages({
    configuration: { resolve: async () => ({ values: { cloudRegion: 'pre-online' } }) },
    clientVersion: '0.1.0',
    client: {
      getBootstrapConfig: async () => ({ data: response({ releases: [release, compatible] }) }),
      getManagedRuntimeCatalog: async scope => { scopes.push(scope); return { data: authority }; },
    },
  });
  assert.equal((await images.resolve('dsh-native')).image.id, release.id);
  assert.equal(scopes.length, 0);
  assert.equal((await images.resolve('dsh-native', null, { managed: true })).image.id, compatible.id);
  assert.deepEqual(scopes[0], { region: 'pre-online', runtime: 'dsh-native', clientVersion: '0.1.0' });
  await assert.rejects(images.resolve('dsh-native', release.id, { managed: true }), { code: 'DEPLOYMENT_IMAGE_UNAVAILABLE' });
  authority.Configs['runtime.catalog']['dsh-native'].versions.shared.image = release.image;
  await assert.rejects(images.resolve('dsh-native', null, { managed: true }), { code: 'DEPLOYMENT_IMAGE_UNAVAILABLE' });
  authority.Region = 'cn-guangzhou-1';
  await assert.rejects(images.resolve('dsh-native', null, { managed: true }), { code: 'DEPLOYMENT_CATALOG_INVALID' });
});
