/** Preflight disposable Desktop resources before starting a native window. */
import { readFile, realpath, stat } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { createRequire } from 'node:module';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';

async function canonicalPath(path) {
  try { return await realpath(path); }
  catch (error) {
    if (error.code !== 'ENOENT' || dirname(path) === path) throw error;
    return join(await canonicalPath(dirname(path)), basename(path));
  }
}

/** DSH package-resolution scopes must not contain their own profile directory. */
export async function assertDesktopDevHome({ source, studio, home }) {
  const actualHome = await canonicalPath(resolve(home));
  for (const root of [source, studio]) {
    const path = relative(await canonicalPath(resolve(root)), actualHome);
    if (!path || (!path.startsWith('..' + (process.platform === 'win32' ? '\\' : '/')) && path !== '..' && !isAbsolute(path))) {
      throw new Error('Set DSH_HOME outside the Studio and DSH source checkouts; nested profiles prevent development plugins from loading');
    }
  }
}

export async function assertDesktopDevResources({ source, primaryRuntime }) {
  if (!source || !primaryRuntime || !isAbsolute(source) || !isAbsolute(primaryRuntime)) {
    throw new Error('Specify absolute DSH source and prepared primary runtime paths; run prepare-studio-desktop-dev.mjs first');
  }
  const load = file => import(pathToFileURL(join(source, file)).href);
  const json = async file => JSON.parse(await readFile(file, 'utf8'));
  const { primaryRuntimePayloadDigest } = await load('scripts/primary-runtime/prepare.ts');
  const { resolveDesktopBuildTarget } = await load('apps/desktop/scripts/desktop-build-paths.mjs');
  const lock = await json(join(source, 'scripts/primary-runtime/lock.json'));
  const desktop = join(source, 'apps/desktop');
  const { version } = await json(join(desktop, 'package.json'));
  const { version: pnpm } = await json(join(desktop, 'node_modules/pnpm/package.json'));
  const manifest = await json(join(primaryRuntime, 'runtime.json'));
  // The digest identifies the locked inputs. DSH's preparePrimaryRuntime runs
  // the actual interpreter and Office document round trips before this check.
  if (manifest.desktopVersion !== version || manifest.platform !== process.platform || manifest.arch !== process.arch
    || manifest.node !== lock.nodeVersion || manifest.pnpm !== pnpm || manifest.python !== lock.pythonVersion
    || !isDeepStrictEqual(manifest.pythonPackages, lock.pythonPackages)
    || manifest.payloadDigest !== primaryRuntimePayloadDigest(resolveDesktopBuildTarget(), lock, pnpm)) {
    throw new Error('Desktop runtime does not match the DSH release and dependency lock. Run prepare-studio-desktop-dev.mjs again');
  }
  const require = createRequire(join(source, 'packages/document/office-kit/package.json'));
  const cli = join(dirname(require.resolve('@deepseek-ai/libreoffice-kit/package.json')), 'lib/cli.js');
  const required = [
    cli,
    join(source, 'packages/skill/skill-office/assets/office/SKILL.md'),
    join(primaryRuntime, 'dependencies/node/bin', process.platform === 'win32' ? 'node.exe' : 'node'),
    join(primaryRuntime, 'dependencies/python', process.platform === 'win32' ? 'python.exe' : 'bin/python3'),
    join(primaryRuntime, 'dependencies/pnpm/bin/pnpm.mjs'),
  ];
  for (const path of required) {
    const entry = await stat(path);
    if (!entry.isFile() || !entry.size) throw new Error(`Missing or empty Desktop resource: ${path}`);
  }
}

/** A fatal native modal can block graceful close; only terminate this verifier's child. */
export async function closeVerificationClient(client, timeoutMs = 5000) {
  if (!client) return;
  const child = client.process?.();
  let timer;
  try {
    await Promise.race([client.close(), new Promise(resolve => { timer = setTimeout(resolve, timeoutMs); })]);
  } finally {
    clearTimeout(timer);
    if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
}
