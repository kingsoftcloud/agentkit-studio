import { existsSync, readFileSync } from 'node:fs';
import { delimiter, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { dshPin } from './dsh-pin.mjs';

const PLUGIN_PACKAGE = '@kingsoftcloud/agentkit-studio';
const PLUGIN_ID = 'agentkit-studio';
const EXPECTED_DSH = dshPin.version;

function readJson(path, label) {
  if (!existsSync(path)) throw new Error(`${label} is missing: ${path}`);
  return JSON.parse(readFileSync(path, 'utf8'));
}

// Source installs run pnpm in the Profile, outside both pinned workspaces.
// Existing stores cannot be relinked across pnpm majors by `pnpm add`.
export async function profileInstallPath(profileDir, hostDir, path = process.env.PATH) {
  const modules = resolve(profileDir, 'node_modules/.modules.yaml');
  if (!existsSync(modules)) return path;
  // The development doctor also imports this file before dependencies exist.
  const { parse } = await import('yaml');
  const installed = parse(readFileSync(modules, 'utf8'))?.packageManager;
  const major = /^pnpm@(\d+)\.\d+\.\d+$/.exec(installed)?.[1];
  if (!major) return path;
  const hostBin = resolve(hostDir, 'node_modules/.bin');
  const hostManifest = resolve(hostDir, 'node_modules/pnpm/package.json');
  if (!existsSync(resolve(hostBin, 'pnpm')) || !existsSync(hostManifest)) return path;
  const host = readJson(hostManifest, 'Host pnpm');
  if (host.name !== 'pnpm' || host.version?.split('.')[0] !== major) return path;
  const caller = execFileSync('pnpm', ['--version'], {
    cwd: profileDir, env: { ...process.env, PATH: path }, encoding: 'utf8',
  }).trim();
  return caller.split('.')[0] === major ? path : hostBin + delimiter + path;
}

export function checkInstalledProfile(profileDir, expectedVersion, archive) {
  const root = resolve(profileDir);
  const profile = readJson(resolve(root, 'package.json'), 'profile package.json');
  const dependency = profile.dependencies?.[PLUGIN_PACKAGE];
  if (typeof dependency !== 'string' || dependency.length === 0) {
    throw new Error(`profile dependencies omit ${PLUGIN_PACKAGE}`);
  }
  const bundles = profile.dsh?.profile?.bundles;
  if (!Array.isArray(bundles) || !bundles.includes(PLUGIN_PACKAGE)) {
    throw new Error(`profile bundle list omits ${PLUGIN_PACKAGE}`);
  }

  const pluginRoot = resolve(root, 'node_modules', '@kingsoftcloud', 'agentkit-studio');
  const packageJson = readJson(resolve(pluginRoot, 'package.json'), 'installed plugin package.json');
  const manifest = readJson(resolve(pluginRoot, 'studio.plugin.json'), 'installed plugin manifest');
  if (packageJson.name !== PLUGIN_PACKAGE) {
    throw new Error(`unexpected installed package: ${String(packageJson.name)}`);
  }
  if (packageJson.version !== expectedVersion) {
    throw new Error(`installed plugin version ${String(packageJson.version)} does not match ${expectedVersion}`);
  }
  if (manifest.id !== PLUGIN_ID || manifest.version !== expectedVersion) {
    throw new Error('installed plugin manifest identity/version does not match the release package');
  }
  if (manifest.requiredDsh !== EXPECTED_DSH || manifest.requiredHostApi !== `dsh-native/${EXPECTED_DSH}`) {
    throw new Error(`installed plugin requires an unexpected DSH baseline: ${String(manifest.requiredDsh)}`);
  }
  for (const path of ['dist/client.js', 'src/index.mjs', 'cordis.patch.yml']) {
    if (!existsSync(resolve(pluginRoot, path))) throw new Error(`installed plugin is missing ${path}`);
  }
  if (archive) {
    const packed = resolve(archive);
    const paths = execFileSync('tar', ['-tzf', packed], { encoding: 'utf8' }).split(/\r?\n/).filter(Boolean);
    for (const path of paths) {
      if (!path.startsWith('package/') || path.split('/').includes('..')) throw new Error('invalid packed artifact path');
      if (path.endsWith('/')) continue;
      const relative = path.slice('package/'.length);
      const installed = resolve(pluginRoot, relative);
      const expected = execFileSync('tar', ['-xOzf', packed, path], { maxBuffer: 32 * 1024 * 1024 });
      if (!existsSync(installed) || !readFileSync(installed).equals(expected)) {
        throw new Error(`installed plugin differs from packed artifact: ${relative}`);
      }
    }
  }
  return { profile: profile.name, version: packageJson.version, dependency };
}

async function main() {
  if (process.argv[2] === '--install-path') {
    process.stdout.write(await profileInstallPath(process.argv[3], process.argv[4]));
    return;
  }
  const profileDir = process.argv[2];
  const expectedVersion = process.argv[3];
  if (!profileDir || !expectedVersion) {
    console.error('usage: node scripts/check-profile.mjs <profile-dir> <expected-version>');
    process.exit(2);
  }
  const result = checkInstalledProfile(profileDir, expectedVersion, process.argv[4]);
  console.log(`profile integrity: ${result.profile} loads ${PLUGIN_PACKAGE}@${result.version} (${result.dependency})`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
