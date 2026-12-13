import test from 'node:test';
import assert from 'node:assert/strict';
import { dshPin } from '../scripts/dsh-pin.mjs';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { checkInstalledProfile } from '../scripts/check-profile.mjs';
import { execFileSync } from 'node:child_process';

const packageName = '@kingsoftcloud/agentkit-studio';

async function fixture() {
  const root = await mkdtemp(resolve(tmpdir(), 'agentkit-studio-profile-test-'));
  const pluginRoot = resolve(root, 'node_modules', '@kingsoftcloud', 'agentkit-studio');
  await mkdir(resolve(pluginRoot, 'dist'), { recursive: true });
  await mkdir(resolve(pluginRoot, 'src'), { recursive: true });
  await writeFile(resolve(root, 'package.json'), JSON.stringify({
    name: 'dsh-profile-agentkit-studio',
    dependencies: { [packageName]: 'file:studio.tgz' },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', packageName] } },
  }));
  await writeFile(resolve(pluginRoot, 'package.json'), JSON.stringify({ name: packageName, version: '0.0.1' }));
  await writeFile(resolve(pluginRoot, 'studio.plugin.json'), JSON.stringify({
    id: 'agentkit-studio',
    version: '0.0.1',
    requiredDsh: dshPin.version,
    requiredHostApi: `dsh-native/${dshPin.version}`,
  }));
  await writeFile(resolve(pluginRoot, 'dist/client.js'), '');
  await writeFile(resolve(pluginRoot, 'src/index.mjs'), '');
  await writeFile(resolve(pluginRoot, 'cordis.patch.yml'), '');
  return root;
}

test('installed profile contains the release package and bundle registration', async t => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.deepEqual(checkInstalledProfile(root, '0.0.1'), {
    profile: 'dsh-profile-agentkit-studio',
    version: '0.0.1',
    dependency: 'file:studio.tgz',
  });
});

test('installed profile fails closed when Studio is not a profile bundle', async t => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(resolve(root, 'package.json'), JSON.stringify({
    name: 'dsh-profile-agentkit-studio',
    dependencies: { [packageName]: 'file:studio.tgz' },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } },
  }));
  assert.throws(() => checkInstalledProfile(root, '0.0.1'), /bundle list omits/);
});

test('same-version stale installed files are rejected against the packed artifact', async t => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = resolve(root, 'input');
  await mkdir(resolve(input, 'package', 'dist'), { recursive: true });
  await writeFile(resolve(input, 'package', 'dist', 'client.js'), 'current client');
  const archive = resolve(root, 'plugin.tgz');
  execFileSync('tar', ['-czf', archive, '-C', input, 'package']);
  assert.throws(() => checkInstalledProfile(root, '0.0.1', archive), /differs from packed artifact: dist\/client.js/);
  await writeFile(resolve(root, 'node_modules', '@kingsoftcloud', 'agentkit-studio', 'dist', 'client.js'), 'current client');
  assert.equal(checkInstalledProfile(root, '0.0.1', archive).version, '0.0.1');
});
