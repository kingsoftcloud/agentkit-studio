/** Installers for the native checks come from the current public release, not a new build. */
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { feedObjectKey } from '../src/desktop-release-feed.mjs';
import { assertUpgrade, identifyFeed, origin } from './stable-candidate-feed.mjs';

export async function readStableFeed(target, version, request = fetch) {
  const key = feedObjectKey({ layout: 'studio', target, channel: 'stable' });
  const response = await request(new URL(key, origin), { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw Error(`Cannot read public ${target} baseline: ${response.status}`);
  const feed = identifyFeed(Buffer.from(await response.arrayBuffer()), target, version);
  return { ...feed, key };
}

export async function prepareBaseline({ target, previous, version, directory, request = fetch }) {
  assertUpgrade(previous, version);
  const feed = await readStableFeed(target, previous, request);
  const response = await request(feed.binaryUrl, { redirect: 'error', signal: AbortSignal.timeout(900000) });
  if (!response.ok || !response.body) throw Error(`Baseline download failed: ${response.status}`);
  await mkdir(directory, { recursive: true });
  const path = join(directory, target === 'mac-arm64' ? 'update.zip' : 'baseline.exe');
  const digest = createHash('sha512');
  let size = 0;
  await pipeline(response.body, async function* (source) {
    for await (const bytes of source) { size += bytes.length; digest.update(bytes); yield bytes; }
  }, createWriteStream(path, { flags: 'wx' }));
  if (size !== feed.size || digest.digest('base64') !== feed.sha512) throw Error('Public baseline bytes differ from the feed');
  await writeFile(join(directory, 'baseline.json'), JSON.stringify(feed, null, 2));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { BASELINE_VERSION: previous, TARGET_VERSION: version, GITHUB_SHA, STUDIO_REF } = process.env;
  if (process.env.GITHUB_REF !== 'refs/heads/main' || !GITHUB_SHA || GITHUB_SHA !== STUDIO_REF) throw Error('Expected pinned main');
  await prepareBaseline({ target: process.argv[2], previous, version, directory: '.artifacts/stable-check' });
}
