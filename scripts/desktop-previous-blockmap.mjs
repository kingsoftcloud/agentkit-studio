import { writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { gunzipSync } from 'node:zlib';

/**
 * Electron substitutes the installed version in the new binary URL. When a feed
 * switches between stable and development paths, copy only the prior blockmap
 * to that path. Keep a separately published map for the same version intact.
 */
export async function seedPreviousBlockmap({ origin, version, file, blockmap, output, read, send }) {
  if (!file || typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:[-.][0-9A-Za-z.-]+)?$/.test(version)) return;
  const name = basename(blockmap);
  const root = `studio/${version}/${name}`;
  const development = `studio/${version}/develop/${name}`;
  const toDevelopment = blockmap.endsWith('/develop/' + name);
  const source = toDevelopment ? root : development;
  const key = toDevelopment ? development : root;
  if (typeof file.url !== 'string' || file.url + '.blockmap' !== new URL(source, origin).href) return;
  if (key === blockmap) return;
  if (await read(key)) return { key, status: 'retained' };
  const bytes = await read(source);
  if (!bytes) return { key, status: 'unavailable' };
  // A missing or invalid old map should leave full downloads available.
  let map;
  try {
    map = JSON.parse(gunzipSync(bytes, { maxOutputLength: 16 * 1024 * 1024 }));
  } catch {
    return { key, status: 'invalid' };
  }
  const entry = map?.files?.[0];
  if (entry?.offset !== 0 || map.files.length !== 1 || !Array.isArray(entry.sizes) || !entry.sizes.length
    || !Array.isArray(entry.checksums) || entry.sizes.length !== entry.checksums.length
    || !entry.sizes.every(size => Number.isSafeInteger(size) && size > 0)
    || entry.sizes.reduce((sum, size) => sum + size, 0) !== file.size) return { key, status: 'invalid' };
  const path = join(output, 'previous-' + name);
  await writeFile(path, bytes, { mode: 0o600 });
  await send(key, path, 'application/octet-stream');
  const uploaded = await read(key);
  if (!uploaded?.equals(bytes)) throw Error('Previous blockmap verification failed');
  return { key, status: 'seeded' };
}
