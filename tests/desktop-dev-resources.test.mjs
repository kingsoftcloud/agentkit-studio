import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { assertDesktopDevHome, assertDesktopDevResources, closeVerificationClient } from '../scripts/desktop-dev-resources.mjs';

test('desktop source links reject nested profiles, including paths through directory aliases', async t => {
  const root = await mkdtemp(join(tmpdir(), 'studio-desktop-home-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, 'dsh'), studio = join(root, 'studio');
  await mkdir(source); await mkdir(studio);
  await assertDesktopDevHome({ source, studio, home: join(root, 'user-home/dsh') });
  for (const base of [source, studio]) await assert.rejects(assertDesktopDevHome({ source, studio, home: join(base, 'new-home') }), /outside/);
  const alias = join(root, 'alias');
  await symlink(studio, alias, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(assertDesktopDevHome({ source, studio, home: join(alias, 'new-home') }), /outside/);
});

test('Desktop verifies the release lock, Office skill and bundled interpreters before launch', async t => {
  const source = await mkdtemp(join(tmpdir(), 'studio-desktop-resources-'));
  t.after(() => rm(source, { recursive: true, force: true }));
  const primaryRuntime = join(source, 'runtime/primary-runtime');
  async function file(path, contents = 'fixture') {
    const name = join(source, path);
    await mkdir(dirname(name), { recursive: true });
    await writeFile(name, typeof contents === 'string' ? contents : JSON.stringify(contents));
    return name;
  }
  const lock = { nodeVersion: '24.22.3', pythonVersion: '3.12.14', pythonPackages: { 'python-docx': '1.2.0' } };
  const manifest = { desktopVersion: '1', platform: process.platform, arch: process.arch,
    node: lock.nodeVersion, python: lock.pythonVersion, pythonPackages: lock.pythonPackages,
    pnpm: '11.28.5', payloadDigest: 'a'.repeat(64) };
  await file('scripts/primary-runtime/lock.json', lock);
  await file('scripts/primary-runtime/prepare.ts', "export const primaryRuntimePayloadDigest = () => 'a'.repeat(64)");
  await file('apps/desktop/scripts/desktop-build-paths.mjs', "export const resolveDesktopBuildTarget = () => 'fixture'");
  await file('apps/desktop/package.json', { version: manifest.desktopVersion });
  await file('apps/desktop/node_modules/pnpm/package.json', { version: manifest.pnpm });
  await file('packages/document/office-kit/node_modules/@deepseek-ai/libreoffice-kit/package.json', { name: '@deepseek-ai/libreoffice-kit' });
  await file('packages/document/office-kit/node_modules/@deepseek-ai/libreoffice-kit/lib/cli.js');
  const resource = path => file('runtime/primary-runtime/dependencies/' + path);
  await resource(process.platform === 'win32' ? 'node/bin/node.exe' : 'node/bin/node');
  const python = await resource(process.platform === 'win32' ? 'python/python.exe' : 'python/bin/python3');
  await resource('pnpm/bin/pnpm.mjs');
  const check = () => assertDesktopDevResources({ source, primaryRuntime });
  const save = changes => file('runtime/primary-runtime/runtime.json', { ...manifest, ...changes });
  await save({});
  await assert.rejects(check, /SKILL\.md/);
  await file('packages/skill/skill-office/assets/office/SKILL.md');
  await check();
  for (const change of [{ payloadDigest: 'b'.repeat(64) }, { desktopVersion: 'old' }, { pythonPackages: {} }]) {
    await save(change);
    await assert.rejects(check, /dependency lock/);
  }
  await save({});
  await rm(python);
  await assert.rejects(check, /python/);
});

test('a stuck Electron close cannot leave the verifier child running', async () => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  await once(child, 'spawn');
  const exited = once(child, 'exit');
  try {
    await closeVerificationClient({ process: () => child, close: () => new Promise(() => {}) }, 50);
    await exited;
    assert.equal(child.signalCode, 'SIGKILL');
  } finally { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }
});
