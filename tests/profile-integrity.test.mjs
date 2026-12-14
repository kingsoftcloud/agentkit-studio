import test from 'node:test';
import assert from 'node:assert/strict';
import { dshPin } from '../scripts/dsh-pin.mjs';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, resolve } from 'node:path';
import { checkInstalledProfile, profileInstallPath } from '../scripts/check-profile.mjs';
import { execFileSync } from 'node:child_process';

const packageName = '@kingsoftcloud/agentkit-studio';

test('Profile installs reuse a compatible local pnpm without changing the caller or resetting the store', {
  skip: process.platform === 'win32', // Source Make targets require a POSIX shell.
}, async t => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const host = resolve(root, 'host with spaces');
  const hostBin = resolve(host, 'node_modules/.bin');
  const modules = resolve(root, 'node_modules/.modules.yaml');
  const originalPath = process.env.PATH;
  const shim = (dir, version) => writeFile(resolve(dir, 'pnpm'), `#!/bin/sh\necho ${version}\n`, { mode: 0o755 });
  await mkdir(hostBin, { recursive: true });
  await mkdir(resolve(host, 'node_modules/pnpm'));
  await writeFile(resolve(host, 'node_modules/pnpm/package.json'), JSON.stringify({ name: 'pnpm', version: '11.28.5' }));
  await shim(root, '10.33.2');
  assert.equal(await profileInstallPath(root, host, root), root);
  await writeFile(modules, 'packageManager: pnpm@10.33.2\n');
  assert.equal(await profileInstallPath(root, host, root), root);
  await writeFile(modules, JSON.stringify({ packageManager: 'pnpm@11.7.0' }));
  assert.equal(await profileInstallPath(root, host, root), root);
  await shim(hostBin, '11.28.5');
  const selected = await profileInstallPath(root, host, root);
  assert.equal(selected, hostBin + delimiter + root);
  assert.equal(execFileSync('pnpm', ['--version'], { env: { PATH: selected }, encoding: 'utf8' }).trim(), '11.28.5');
  await shim(root, '11.8.0');
  assert.equal(await profileInstallPath(root, host, root), root);
  await writeFile(modules, 'packageManager: npm@10.9.0\n');
  assert.equal(await profileInstallPath(root, host, root), root);
  assert.equal(process.env.PATH, originalPath);
});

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
