import test from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'yaml';
import { dshPin } from '../scripts/dsh-pin.mjs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { dshModelRoute } from '../src/model-route.mjs';
import { applyDefaultBundles, DEFAULT_ENABLED_BUNDLES, defaultBundlesDisabled, hasSynchronizedDefaultModel } from '../src/host/default-bundles.mjs';

const MARKET = '@deepseek-ai/dsh-experimental-plugin-market-bundle';
const CONNECTOR = '@deepseek-ai/dsh-client-ui-connectors';

function bundle(name, extra = {}) {
  return { name, enabled: false, availability: 'installation', installed: true, ...extra };
}

const enabledOthers = DEFAULT_ENABLED_BUNDLES
  .filter(name => name !== MARKET && name !== CONNECTOR)
  .map(name => bundle(name, { enabled: true }));

function fakeManager(bundles) {
  const calls = [];
  return {
    calls,
    async listBundles() { return [...bundles, ...enabledOthers]; },
    async setBundleEnabled(name, enabled) { calls.push(['setBundleEnabled', name, enabled]); return { application: 'applied' }; },
    async installBundle(spec, options) { calls.push(['installBundle', spec, options]); return { application: 'applied' }; },
  };
}

async function withStore(run) {
  const storeDir = await mkdtemp(join(tmpdir(), 'studio-default-bundles-'));
  try {
    return await run(storeDir);
  } finally {
    await rm(storeDir, { recursive: true, force: true });
  }
}

test('shipped defaults are switched on and on-demand ones are installed', async () => {
  await withStore(async storeDir => {
    const manager = fakeManager([
      bundle(MARKET),
      bundle(CONNECTOR, { availability: 'missing', installed: false, installTarget: { spec: `${CONNECTOR}@0.2.2-rc.1` } }),
    ]);
    const result = await applyDefaultBundles({ manager, storeDir, version: '0.2.2-rc.1' });
    assert.equal(result.applied, true);
    assert.deepEqual(result.enabled, [MARKET, CONNECTOR]);
    assert.deepEqual(result.failed, []);
    assert.deepEqual(manager.calls, [
      ['setBundleEnabled', MARKET, true],
      ['installBundle', `${CONNECTOR}@0.2.2-rc.1`, { enabled: true, saveExact: true }],
    ]);
    const marker = JSON.parse(await readFile(join(storeDir, 'default-bundles.json'), 'utf8'));
    assert.equal(marker.appliedVersion, '0.2.2-rc.1');
    assert.deepEqual(marker.enabled, [MARKET, CONNECTOR]);
  });
});

test('an already enabled bundle is left alone', async () => {
  await withStore(async storeDir => {
    const manager = fakeManager([bundle(MARKET, { enabled: true }), bundle(CONNECTOR, { enabled: true })]);
    const result = await applyDefaultBundles({ manager, storeDir, version: '0.2.2-rc.1' });
    assert.equal(result.applied, true);
    assert.deepEqual(result.enabled, []);
    assert.deepEqual(manager.calls, []);
  });
});

test('defaults apply once per DSH version', async () => {
  await withStore(async storeDir => {
    const manager = fakeManager([bundle(MARKET), bundle(CONNECTOR)]);
    await applyDefaultBundles({ manager, storeDir, version: '0.2.2-rc.1' });
    manager.calls.length = 0;
    const second = await applyDefaultBundles({ manager, storeDir, version: '0.2.2-rc.1' });
    assert.equal(second.applied, false);
    assert.equal(second.reason, 'already-applied');
    assert.deepEqual(manager.calls, []);
    // A newer product version applies the defaults again.
    const next = await applyDefaultBundles({ manager, storeDir, version: '0.2.3-rc.1' });
    assert.equal(next.applied, true);
    assert.deepEqual(next.enabled, [MARKET, CONNECTOR]);
  });
});

test('a retryable failure leaves no marker so the next start tries again', async () => {
  await withStore(async storeDir => {
    const failing = {
      calls: [],
      async listBundles() { return [bundle(MARKET), bundle(CONNECTOR), ...enabledOthers]; },
      async setBundleEnabled() { throw new Error('pnpm offline'); },
    };
    const result = await applyDefaultBundles({ manager: failing, storeDir, version: '0.2.2-rc.1' });
    assert.equal(result.applied, true);
    assert.deepEqual(result.failed.map(entry => entry.name), [MARKET, CONNECTOR]);
    await assert.rejects(() => readFile(join(storeDir, 'default-bundles.json'), 'utf8'), /ENOENT/u);

    const manager = fakeManager([bundle(MARKET), bundle(CONNECTOR)]);
    const retry = await applyDefaultBundles({ manager, storeDir, version: '0.2.2-rc.1' });
    assert.equal(retry.applied, true);
    assert.deepEqual(retry.enabled, [MARKET, CONNECTOR]);
  });
});

test('a failed bundle result is retried and a saved selection awaiting restart is accepted', async () => {
  await withStore(async storeDir => {
    const bundles = [bundle(MARKET, { enabled: true }), bundle(CONNECTOR)];
    const manager = fakeManager(bundles);
    manager.setBundleEnabled = async () => ({ application: 'failed' });
    const first = await applyDefaultBundles({ manager, storeDir, version: dshPin.version });
    assert.deepEqual(first.enabled, []);
    assert.deepEqual(first.failed, [{ name: CONNECTOR, reason: 'plugin manager returned failed' }]);
    await assert.rejects(readFile(join(storeDir, 'default-bundles.json'), 'utf8'), { code: 'ENOENT' });

    manager.setBundleEnabled = async () => ({ application: 'restart-required' });
    const second = await applyDefaultBundles({ manager, storeDir, version: dshPin.version });
    assert.deepEqual(second.enabled, [CONNECTOR]);
    assert.deepEqual(second.failed, []);
    const marker = JSON.parse(await readFile(join(storeDir, 'default-bundles.json'), 'utf8'));
    assert.deepEqual(marker.enabled, [CONNECTOR]);
  });
});

test('a bundle the installation does not carry is recorded without retrying', async () => {
  await withStore(async storeDir => {
    const manager = fakeManager([bundle(MARKET)]);
    const result = await applyDefaultBundles({ manager, storeDir, version: '0.2.2-rc.1' });
    assert.deepEqual(result.failed, [{ name: CONNECTOR, reason: 'not-shipped' }]);
    const marker = JSON.parse(await readFile(join(storeDir, 'default-bundles.json'), 'utf8'));
    assert.deepEqual(marker.failed, [{ name: CONNECTOR, reason: 'not-shipped' }]);
  });
});

test('the environment opt-out and an unavailable Host skip alignment', async () => {
  assert.equal(defaultBundlesDisabled({ AGENTKIT_STUDIO_DEFAULT_BUNDLES: '0' }), true);
  assert.equal(defaultBundlesDisabled({ AGENTKIT_STUDIO_DEFAULT_BUNDLES: 'off' }), true);
  assert.equal(defaultBundlesDisabled({}), false);
  assert.equal(defaultBundlesDisabled({ AGENTKIT_STUDIO_DEFAULT_BUNDLES: '1' }), false);
  await withStore(async storeDir => {
    const manager = fakeManager([bundle(MARKET), bundle(CONNECTOR)]);
    const optedOut = await applyDefaultBundles({ manager, storeDir, version: '0.2.2-rc.1', env: { AGENTKIT_STUDIO_DEFAULT_BUNDLES: '0' } });
    assert.equal(optedOut.reason, 'disabled-by-environment');
    assert.deepEqual(manager.calls, []);
    const noManager = await applyDefaultBundles({ manager: undefined, storeDir, version: '0.2.2-rc.1' });
    assert.equal(noManager.reason, 'plugin-manager-unavailable');
    const noVersion = await applyDefaultBundles({ manager, storeDir, version: '' });
    assert.equal(noVersion.reason, 'version-unavailable');
    const noStore = await applyDefaultBundles({ manager, storeDir: '', version: '0.2.2-rc.1' });
    assert.equal(noStore.reason, 'store-unavailable');
    assert.deepEqual(manager.calls, []);
  });
});

test('Studio enables the selected optional bundles, Computer Use and file preview with Session Log uploads off', async () => {
  const expected = [
    MARKET, CONNECTOR,
    'experimental-voice-input-bundle', 'timeline',
    'experimental-terminal-bundle', 'experimental-cot-translation-bundle', 'experimental-session-titles-bundle',
    'office-frame-forwarding-bundle', 'session-auto-resume',
  ].map(name => name.startsWith('@') ? name : '@deepseek-ai/dsh-' + name);
  assert.deepEqual([...DEFAULT_ENABLED_BUNDLES].sort(), expected.sort());
  const rows = parse(await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8'));
  assert.equal(rows.find(row => row.id === 'ui-cua')?.config.enabled, true);
  assert.equal(rows.find(row => row.id === 'ui-sidebar-documentpreview')?.config.newFilePreview, true);
  assert.equal(rows.find(row => row.id === 'session-log-deepseek')?.config.enabled, false);
});

test('a profile that is still onboarding is left untouched and retried next start', async () => {
  await withStore(async storeDir => {
    const manager = fakeManager([
      bundle(MARKET),
      bundle(CONNECTOR, { availability: 'missing', installed: false, installTarget: { spec: `${CONNECTOR}@0.2.2-rc.1` } }),
    ]);
    const result = await applyDefaultBundles({ manager, storeDir, version: '0.2.2-rc.1', profileConfigured: async () => false });
    assert.equal(result.applied, false);
    assert.equal(result.reason, 'profile-not-configured');
    // No profile write, and no marker: the next start must try again.
    assert.deepEqual(manager.calls, []);
    await assert.rejects(readFile(join(storeDir, 'default-bundles.json'), 'utf8'), { code: 'ENOENT' });
  });
});


test('background bundle installation waits for the configured model to reach the DSH default', () => {
  const model = { connectionId: 'provider-a', modelName: 'shared-model', default: true };
  const configuration = { modelConfigured: true, modelProfiles: [model] };
  const namespace = value => [{ ns: 'agent-default-model', value }];
  assert.equal(hasSynchronizedDefaultModel(configuration, []), false);
  assert.equal(hasSynchronizedDefaultModel(configuration, namespace({ provider: 'provider-b', model: model.modelName })), false);
  assert.equal(hasSynchronizedDefaultModel(configuration, namespace({ provider: dshModelRoute(model), model: model.modelName })), true);
});
