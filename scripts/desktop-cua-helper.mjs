/** Stage the separately notarized DSH Computer Use apps for source-built macOS packages. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

// npm dist.integrity, reviewed alongside the DSH tag. Never resolve a dist-tag at build time.
const provider = Object.freeze({
  version: '0.4.0-rc.1',
  size: 2812415,
  integrity: 'sha512-i8PU2d/uhTBHTxmydpK3z3tYd1f4q5sRrAZzEu/cf/KsSpvLuAWCN6ipNPLQGUaUiTBpj8VeycCuzA4V3WWGYA==',
});

export function macCuaProvider(version) {
  if (version !== provider.version) throw new Error('Update the notarized Computer Use provider pin for DSH ' + version);
  return { ...provider, url: 'https://registry.npmjs.org/@deepseek-ai/dsh-cua-macos/-/dsh-cua-macos-' + version + '.tgz' };
}

export async function fetchMacCuaProvider(pin, request = fetch) {
  const response = await request(pin.url, { redirect: 'error', signal: AbortSignal.timeout(90000) });
  if (!response.ok || !response.body) throw new Error('Computer Use provider unavailable (HTTP ' + response.status + ')');
  const parts = [];
  let size = 0;
  for await (const part of response.body) {
    size += part.length;
    if (size > pin.size) throw new Error('Computer Use provider exceeds the pinned size');
    parts.push(part);
  }
  const data = Buffer.concat(parts);
  if (size !== pin.size || 'sha512-' + createHash('sha512').update(data).digest('base64') !== pin.integrity) {
    throw new Error('Computer Use provider failed integrity verification');
  }
  return data;
}

const publisher = {
  teamId: 'NAN929V4UM',
  signingIdentity: 'Hangzhou DeepSeek Artificial Intelligence Co., Ltd (NAN929V4UM)',
};

function macArchitecture(target) {
  if (!['mac-arm64', 'mac-x64'].includes(target)) throw new Error('Computer Use provider requires a macOS target');
  return target.slice(4);
}

function applicationFolder(resources, target) {
  const arch = macArchitecture(target);
  return join(resources, 'app.asar.unpacked/dsh/node_modules/@deepseek-ai/dsh-cua-macos/native/bin', 'darwin-' + arch);
}

export function verifyMacCuaApplication({ resources, target, expected, readCuaApplication, verifyMacOSNotarizedApplication }) {
  const { bundle, application } = readCuaApplication(applicationFolder(resources, target));
  if (bundle !== expected) throw new Error('Packaged Computer Use application differs from the signed provider');
  verifyMacOSNotarizedApplication(application, publisher);
}

// Compare the updater's extracted payload to the app verified against the npm receipt during packaging.
export async function verifyMacCuaUpdate({ checkout, builtResources, resources, target }) {
  const { readCuaApplication } = await import(pathToFileURL(join(checkout, 'scripts/cua-helper/payload.ts')).href);
  const { verifyMacOSNotarizedApplication } = await import(pathToFileURL(join(checkout, 'apps/desktop/scripts/verify-macos-signature.mjs')).href);
  const { bundle: expected } = readCuaApplication(applicationFolder(builtResources, target));
  verifyMacCuaApplication({ resources, target, expected, readCuaApplication, verifyMacOSNotarizedApplication });
}

export async function stageMacCuaHelper({ checkout, source, target, dshVersion }) {
  const pin = macCuaProvider(dshVersion);
  const arch = macArchitecture(target);
  const load = file => import(pathToFileURL(join(checkout, file)).href);
  const { cuaHelperSourceDigest } = await load('scripts/cua-helper/build-inputs.ts');
  const { cuaHelperArchitectures, stageCuaHelperPayload, readCuaApplication, verifyCuaHelperPayload } = await load('scripts/cua-helper/payload.ts');
  const { verifyMacOSNotarizedApplication } = await load('apps/desktop/scripts/verify-macos-signature.mjs');
  // Upstream hashes the entire Desktop packaging toolchain. Check that against
  // the original tag, and separately forbid changes to the helper sources.
  execFileSync('git', ['diff', '--exit-code', 'HEAD', '--', 'packages/computer-use/cua-macos/native',
    'packages/computer-use/app-cast/native/macos', 'scripts/cua-helper'], { cwd: checkout, stdio: 'pipe' });
  // The npm provider contains both architectures, even for a single-target Desktop build.
  const payload = { sourceDigest: cuaHelperSourceDigest(source), architectures: cuaHelperArchitectures() };
  const destination = join(checkout, 'packages/computer-use/cua-macos');
  const outputs = [join(destination, 'native/bin'), join(destination, 'cua-helper.json')];
  for (const path of outputs) {
    const present = await lstat(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (present) throw new Error('Desktop checkout already contains Computer Use build output. Use a clean package directory.');
  }
  const dispose = () => Promise.all(outputs.map(path => rm(path, { recursive: true, force: true })));
  const work = await mkdtemp(join(dirname(checkout), 'cua-provider-'));
  try {
    const archive = join(work, 'provider.tgz');
    await writeFile(archive, await fetchMacCuaProvider(pin), { flag: 'wx' });
    execFileSync('/usr/bin/tar', ['-xzf', archive, 'package/cua-helper.json', 'package/native/bin'], { cwd: work });
    const root = join(work, 'package');
    const manifest = verifyCuaHelperPayload(root, payload);
    if (manifest.version !== pin.version || manifest.teamId !== publisher.teamId) {
      throw new Error('Computer Use provider has an unexpected release or publisher');
    }
    const expected = manifest.applications.find(entry => entry.architecture === arch).bundle;
    const { application } = readCuaApplication(join(root, 'native/bin/darwin-' + arch));
    verifyMacOSNotarizedApplication(application, publisher);
    try { stageCuaHelperPayload(root, destination, payload); }
    catch (error) { await dispose(); throw error; }
    return {
      verify: resources => verifyMacCuaApplication({ resources, target, expected, readCuaApplication, verifyMacOSNotarizedApplication }),
      dispose,
    };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
