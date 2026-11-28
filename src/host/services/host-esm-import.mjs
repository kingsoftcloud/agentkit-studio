/** Import an ESM-only package from another package's dependency graph. */
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * `@earendil-works/pi-ai` declares every export with only the `import`
 * condition. Resolving it through `createRequire().resolve()` therefore depends
 * on Node's `require.resolve` `conditions` option, which older host runtimes
 * ignore — the load then fails with `No "exports" main defined` before any
 * request leaves the adapter. `resolve.paths()` only enumerates candidate
 * `node_modules` directories and never evaluates export conditions; reading the
 * package's own exports map afterwards locates the entry file, so the package
 * is always loaded through the ESM loader, on every supported Node.
 */
export async function importEsmFrom(anchorEntry, specifier) {
  const match = /^(@[^/]+\/[^/]+|[^/]+)(?:\/(.*))?$/.exec(specifier);
  if (!match) throw new Error(`Unsupported package specifier: ${specifier}`);
  const [, packageName, subpath] = match;
  const require = createRequire(anchorEntry);
  for (const dir of require.resolve.paths(packageName) ?? []) {
    const root = join(dir, packageName);
    let manifest;
    try { manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')); }
    catch { continue; }
    const target = exportTarget(manifest, subpath ? `./${subpath}` : '.');
    if (target) return import(pathToFileURL(join(root, target)).href);
  }
  throw Object.assign(new Error(`Cannot resolve ESM package "${specifier}" from the Host module graph`), { code: 'HOST_ESM_NOT_EXPORTED' });
}

/** Resolve one subpath against a package manifest's exports/main, including `*` patterns. */
function exportTarget(manifest, subpath) {
  const exports = manifest.exports;
  if (!exports || typeof exports !== 'object') return subpath === '.' ? manifest.main : undefined;
  const direct = exports[subpath];
  const target = conditionTarget(direct);
  if (target) return target;
  for (const [key, value] of Object.entries(exports)) {
    const star = key.indexOf('*');
    if (star < 0 || !subpath.startsWith(key.slice(0, star))) continue;
    const pattern = conditionTarget(value);
    if (pattern) return pattern.replaceAll('*', subpath.slice(star));
  }
  return subpath === '.' && direct === undefined && !Object.keys(exports).length ? manifest.main : undefined;
}

function conditionTarget(entry) {
  if (typeof entry === 'string') return entry;
  if (!entry || typeof entry !== 'object') return undefined;
  return entry.import ?? entry.default;
}
