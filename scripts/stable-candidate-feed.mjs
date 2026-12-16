/** Qualification is limited to versioned metadata on the real update origin. */
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gt, valid } from 'semver';
import YAML from 'yaml';
import product from '../src/product.json' with { type: 'json' };
import { ks3Variants } from '../src/ks3-endpoints.mjs';
import { feedObjectKey, verifyMirroredFeed } from '../src/desktop-release-feed.mjs';

export const origin = product.desktop.updates.origin;
export const targets = ['mac-arm64', 'win-x64'];

// Both KS3 endpoints address the same bucket and therefore the same feeds.
export function isProductionOrigin(value) {
  return value === origin || ks3Variants(value)?.publicUrl.hostname === new URL(origin).hostname;
}

export async function readPublicFeed(target, request = fetch) {
  const key = feedObjectKey({ layout: 'studio', target, channel: 'stable' });
  const response = await request(new URL(key, origin), { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw Error(`Cannot read ${target} stable feed: ${response.status}`);
  return { key, bytes: Buffer.from(await response.arrayBuffer()) };
}

// The original single-platform CLIs can repair a published pair, never
// introduce a new production version or finish a half-promoted pair.
export async function requireStableRepair(target, metadata, request = fetch) {
  for (const platform of targets) {
    const { bytes } = await readPublicFeed(platform, request);
    if (YAML.parse(bytes.toString()).version !== metadata.version ||
        (platform === target && !bytes.equals(Buffer.from(YAML.stringify(metadata))))) {
      throw Error('Use pnpm publish-desktop-stable for a new or partially promoted stable release');
    }
    identifyFeed(bytes, platform, metadata.version);
  }
}

// An older staged candidate might have failed qualification. A smaller
// version number alone is not evidence that the file was ever published.
export async function checkMirrorSource(source, request = fetch) {
  const { bytes } = await readPublicFeed('mac-arm64', request);
  if (!bytes.equals(source)) throw Error('Mirror the current stable bytes or use pnpm publish-desktop-stable');
}

export function candidateKey(target, version) {
  if (!targets.includes(target) || !version || valid(version) !== version) throw Error('Invalid stable candidate identity');
  const name = feedObjectKey({ layout: 'studio', target, channel: 'stable' }).split('/').at(-1);
  return `studio/${version}/qualification/${name}`;
}

export function assertUpgrade(previous, version) {
  if (!previous || valid(previous) !== previous || !version || valid(version) !== version || !gt(version, previous)) {
    throw Error('The stable candidate must be newer than the installed baseline');
  }
}

function installerUrl(target, version) {
  const file = target === 'mac-arm64' ? 'AgentKit-Studio-mac-arm64.zip' : 'AgentKit-Studio-win-x64.exe';
  return `${origin}/studio/${version}/${file}`;
}

export function identifyFeed(bytes, target, version) {
  const key = candidateKey(target, version);
  const feed = verifyMirroredFeed(bytes, { expectedVersion: version, storageOrigin: origin });
  const data = YAML.parse(bytes.toString());
  if (data.files.length !== 1 || data.sha512 !== feed.sha512 || data.path !== feed.binaryUrl ||
      feed.binaryUrl !== installerUrl(target, version) || data.agentkitUpdateMode === 'full') {
    throw Error('Expected a single incremental stable update at its immutable URL');
  }
  return { ...feed, key, sha256: createHash('sha256').update(bytes).digest('hex') };
}

// Only the baseline Electron process uses this temporary config. Do not edit
// the signed bundle, install a proxy, or change the packaged update channel.
export async function directUpdaterToCandidate(electron, target, version, directory) {
  const key = candidateKey(target, version);
  const resources = await electron.evaluate(() => process.resourcesPath);
  const config = YAML.parse(await readFile(join(resources, 'app-update.yml'), 'utf8'));
  // Some previous public builds shipped with the historical nightly default.
  // The UI selects stable before checking, just as in the public-feed test.
  if (config.provider !== 'generic' || config.url !== `${origin}/studio/feeds/${target}/` || !['stable', 'nightly'].includes(config.channel)) {
    throw Error('Expected an installed Studio public baseline');
  }
  const path = join(directory, 'candidate-update.yml');
  const url = new URL('.', new URL(key, origin)).href;
  await writeFile(path, YAML.stringify({ ...config, url }), { mode: 0o600, flag: 'wx' });
  await electron.evaluate(({ app, session }, { path, expected, binary }) => {
    const load = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const { autoUpdater } = load('electron-updater');
    autoUpdater.updateConfigPath = path;
    const requests = session.fromPartition('electron-updater', { cache: false }).webRequest;
    globalThis.__studioCompletedRanges = [];
    requests.onCompleted({ urls: [expected + '*', binary + '*'] }, details => {
      const url = new URL(details.url);
      if (details.method !== 'GET') return;
      if (details.statusCode === 200 && url.origin + url.pathname === expected) {
        globalThis.__studioQualifiedFeed = expected;
      }
      if (url.origin + url.pathname === binary) {
        const range = Object.entries(details.responseHeaders || {}).find(([key]) => key.toLowerCase() === 'content-range');
        globalThis.__studioCompletedRanges.push(details.statusCode === 206 ? range?.[1]?.[0] : null);
      }
    });
  }, { path, expected: new URL(key, origin).href, binary: installerUrl(target, version) });
}

export async function assertCandidateRequested(electron, target, version) {
  const expected = new URL(candidateKey(target, version), origin).href;
  const { feed, ranges } = await electron.evaluate(() => ({
    feed: globalThis.__studioQualifiedFeed, ranges: globalThis.__studioCompletedRanges,
  }));
  if (feed !== expected) throw Error('Native updater did not fetch the staged stable feed');
  return ranges;
}
