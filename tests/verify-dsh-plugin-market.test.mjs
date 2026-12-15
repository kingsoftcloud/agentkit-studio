import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { DEFAULT_ENABLED_BUNDLES } from '../src/host/default-bundles.mjs';
import { checkLoadedBundles, configureBundles, probeOptions } from '../scripts/verify-dsh-plugin-market.mjs';

const market = '@deepseek-ai/dsh-experimental-plugin-market-bundle';
const connectors = '@deepseek-ai/dsh-client-ui-connectors';
const onDemand = '@deepseek-ai/dsh-subagent-codex';
const shipped = name => ({ name, availability: 'installation', enabled: true, installed: false,
  rows: [{ entryId: 'entry-1' }, { entryId: 'entry-2' }] });

test('the default bundle probe follows Studio defaults, including connectors, and honors --plugin', () => {
  const env = { AGENTKIT_DSH_HOME: 'test-home', AGENTKIT_PLUGIN: market };
  const all = probeOptions(['--execute', '--all'], env);
  assert.deepEqual(all.selected, [...DEFAULT_ENABLED_BUNDLES]);
  assert.ok(all.selected.includes('@deepseek-ai/dsh-client-ui-connectors'));
  assert.equal(all.home, resolve('test-home'));
  assert.deepEqual(probeOptions(['--execute', '--plugin', connectors], env).selected, [connectors]);
  assert.deepEqual(probeOptions(['--execute'], { DSH_HOME: 'test-home' }).selected, [market]);
});

test('no activation without an explicit home, execution flag and unambiguous default selection', () => {
  const env = { DSH_HOME: 'test-home' };
  assert.throws(() => probeOptions(['--execute'], { DSH_HOME: '  ' }), /DSH_HOME/);
  assert.throws(() => probeOptions(['--all'], env), /execute/);
  assert.throws(() => probeOptions(['--execute', '--all', '--plugin', market], env), /plugin/);
  assert.throws(() => probeOptions(['--execute', '--plugin', 'unexpected'], env), /默认清单/);
});

test('enable shipped bundles, preserve enabled ones, and install only the Host-provided missing spec', async () => {
  const calls = [];
  const spec = onDemand + '@0.3.0-rc.2';
  const manager = {
    async listBundles() {
      return [{ ...shipped(market), enabled: false }, shipped(connectors),
        { name: onDemand, availability: 'missing', installTarget: { spec } }];
    },
    async setBundleEnabled(...args) { calls.push(args); return { application: 'applied' }; },
    async installBundle(...args) { calls.push(args); return { application: 'restart-required' }; },
  };
  assert.deepEqual(await configureBundles(manager, [market, connectors, onDemand]), {
    [market]: 'applied', [onDemand]: 'restart-required', [connectors]: 'already-enabled',
  });
  assert.deepEqual(calls, [[market, true], [spec, { enabled: true, saveExact: true }]]);
});

test('missing entries, absent install targets and pending builds fail the probe', async () => {
  await assert.rejects(configureBundles({ listBundles: () => [] }, [market]), /catalog/);
  await assert.rejects(configureBundles({ listBundles: () => [{ name: onDemand, availability: 'missing' }] }, [onDemand]), /target/);
  await assert.rejects(configureBundles({
    listBundles: () => [{ ...shipped(market), enabled: false }],
    setBundleEnabled: () => ({ application: 'restart-required', error: { code: 'pending-build' } }),
  }, [market]), /pending-build/);
});

test('restart confirms live entries from shipped and declared packages independently', () => {
  const loaded = checkLoadedBundles([shipped(market), { ...shipped(onDemand), installed: true, availability: 'profile' }], [market, onDemand]);
  assert.deepEqual(loaded.map(bundle => [bundle.installed, bundle.loadedEntries]), [[false, 2], [true, 2]]);
  for (const partial of [
    { enabled: false }, { availability: 'profile' }, { availability: 'missing', installed: true },
    { error: { code: 'incompatible-version' } }, { rows: [] }, { rows: [{ entryId: 'entry-1' }, {}] },
    { rows: [{ entryId: null }] }, { rows: [{ entryId: '' }] },
  ]) {
    assert.throws(() => checkLoadedBundles([{ ...shipped(market), ...partial }], [market]), /after restart/);
  }
  assert.throws(() => checkLoadedBundles([], [market]), /after restart/);
});
