/** Stage only immutable versioned files. The public feeds are promotion outputs. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import YAML from 'yaml';
import { studioDesktopPublication } from '../src/desktop-release-metadata.mjs';
import { desktopReleaseUploads } from '../src/desktop-release-uploads.mjs';
import { feedObjectKey } from '../src/desktop-release-feed.mjs';
import { dshPin } from './dsh-pin.mjs';
import { readCandidate } from './desktop-release.mjs';
import { readWindowsCandidate } from './publish-windows-candidate.mjs';
import { assertUpgrade, identifyFeed, origin, readPublicFeed, targets } from './stable-candidate-feed.mjs';

export async function signedInputs({ directory, macDirectory, winDirectory, winProof, version, previous, source }) {
  assertUpgrade(previous, version);
  const channel = 'stable';
  const mac = await readCandidate(macDirectory, channel);
  if (mac.release.version !== version || mac.release.channel !== channel || mac.release.commit !== dshPin.commit ||
      mac.release.environment !== 'production' || mac.release.publicUrl !== `${origin}/studio/feeds/mac-arm64/`) {
    throw Error('macOS release was not signed for this stable target');
  }
  const macPlan = studioDesktopPublication(mac.metadata, { origin, channel });
  const win = { candidate: winDirectory, proof: winProof, origin, version, previous, source, channel };
  const { plan: winPlan, installer, blockmap } = await readWindowsCandidate(win);
  const files = desktopReleaseUploads({ expectedBase: mac.expectedBase, plan: macPlan, selectedChannel: channel })
    .filter(([, key]) => Object.values(macPlan.assets).includes(key))
    .map(([name, key, contentType]) => ({ path: join(mac.root, name), key, contentType }));
  files.push({ path: installer, key: winPlan.assets.exe, contentType: 'application/vnd.microsoft.portable-executable' },
    { path: blockmap, key: winPlan.assets.blockmap, contentType: 'application/octet-stream' });
  const feeds = {};
  for (const [target, plan] of [['mac-arm64', macPlan], ['win-x64', winPlan]]) {
    const bytes = YAML.stringify(plan.metadata);
    const path = join(directory, `${target}.yml`);
    await writeFile(path, bytes);
    feeds[target] = identifyFeed(bytes, target, version);
    files.push({ path, key: feeds[target].key, contentType: 'application/yaml' });
  }
  return { mac, win, files, feeds, source, version, previous };
}

async function digest(stream) {
  const hash = createHash('sha512');
  for await (const bytes of stream) hash.update(bytes);
  return hash.digest('base64');
}

// Wait for in-flight work to settle before cleanup or the next batch. In
// particular a failed upload must not let a qualification feed race ahead.
export async function transferPair(items, transfer) {
  const values = [];
  for (let i = 0; i < items.length; i += 2) {
    const batch = await Promise.allSettled(items.slice(i, i + 2).map(async item => transfer(item)));
    const failed = batch.find(result => result.status === 'rejected');
    if (failed) throw failed.reason;
    values.push(...batch.map(result => result.value));
  }
  return values;
}

// Recheck both sets of bytes before changing either public feed, including
// assets such as the DMG and blockmaps that do not carry their own feed hash.
export async function verifyStagedFiles(files, request = fetch) {
  await transferPair(files, async ({ path, key }) => {
    const response = await request(new URL(key, origin), { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(900000) });
    if (!response.ok || !response.body || await digest(response.body) !== await digest(createReadStream(path))) {
      throw Error(`Staged object differs from the signed release: ${key}`);
    }
  });
}

export async function stage({ files, version }, upload) {
  const root = `studio/${version}/`;
  const expected = ['AgentKit-Studio-mac-arm64.dmg', 'AgentKit-Studio-mac-arm64.zip', 'AgentKit-Studio-mac-arm64.zip.blockmap',
    'AgentKit-Studio-win-x64.exe', 'AgentKit-Studio-win-x64.exe.blockmap', 'qualification/stable-mac.yml', 'qualification/stable.yml'];
  assert.deepEqual(files.map(file => file.key).sort(), expected.map(name => root + name).sort(), 'Unexpected stable staging keys');
  const put = ({ key: objectKey, path, contentType }) => upload({ origin, objectKey, path, contentType });
  const feed = file => file.key.startsWith(root + 'qualification/');
  await transferPair(files.filter(file => !feed(file)), put);
  await transferPair(files.filter(feed), put);
}

function requireChecks(report, checks, platform) {
  for (const check of checks) if (report?.[check] !== true) throw Error(`${platform} missing ${check}`);
}

export function checkEvidence({ source, version, previous, feeds }, { baselines, client, mac, windows, successor, cleanup }) {
  for (const target of targets) {
    const baseline = baselines[target];
    assert.equal(baseline.version, previous, 'Qualification used another baseline');
    assert.equal(baseline.key, feedObjectKey({ target, channel: 'stable', layout: 'studio' }));
    const report = target === 'mac-arm64' ? mac : windows;
    assert.equal(report.channel, 'stable');
    assert.equal(report.targetVersion, version);
    assert.deepEqual(report.stagedFeed, feeds[target], 'The native check used a different feed');
    const download = report.downloadEvidence;
    assert.equal(download.kind, 'native-differential');
    assert.equal(download.actualCompletedProgress, true);
    assert.equal(download.fullBytes, feeds[target].size);
    assert(Number.isSafeInteger(download.transferredBytes) && download.transferredBytes > 0 &&
      download.transferredBytes < download.fullBytes, `${target} differential transfer missing`);
  }
  assert.equal(client.sourceCommit, source);
  assert.equal(client.passed, true);
  assert.match(client.installedSha256, /^[0-9a-f]{64}$/);
  assert.equal(client.installedSha256, client.expectedSha256);
  requireChecks(mac, ['accepted', 'realElectron', 'restarted', 'signatureVerifiedAfter', 'differential', 'dataRetained'], 'macOS');
  assert.equal(mac.fullDownload, false);
  assert.equal(mac.before.version, previous);
  assert.equal(mac.after.version, version);
  assert.equal(mac.after.commit, dshPin.commit);
  assert.equal(mac.verifiedCache.targetVerified, true);
  assert.equal(mac.verifiedCache.before.sha512, baselines['mac-arm64'].sha512);
  assert.equal(mac.verifiedCache.after.sha512, feeds['mac-arm64'].sha512);
  assert(mac.transfers.some(t => t.downloadedKB > 0 && t.downloadedKB < t.fullKB), 'macOS differential transfer missing');
  requireChecks(windows, ['nativeDownload', 'nativeInstallConfirmed', 'automaticRestart',
    'sharedDataRetained', 'conversationVisibleAfterRestart'], 'Windows');
  requireChecks(successor, ['actualAutoRestartedApp', 'originalUserMessageRetained', 'originalAssistantReplyRetained',
    'signatureValid', 'timestamped', 'studioNavigationVerified'], 'Windows successor');
  assert(cleanup.tracked > 0, 'Windows process tree was not inspected');
  assert.deepEqual(cleanup.remaining, [], 'Windows update processes remain');
  assert.equal(windows.baselineVersion, previous);
}

// A retry after a partial promotion can only finish the very same release.
export async function checkLiveFeeds({ previous, feeds }, { baselines } = {}, request = fetch) {
  const current = {};
  for (const target of targets) {
    const { bytes } = await readPublicFeed(target, request);
    if (baselines && createHash('sha256').update(bytes).digest('hex') === feeds[target].sha256) {
      current[target] = feeds[target].version;
    } else {
      const feed = identifyFeed(bytes, target, previous);
      if (baselines && feed.sha256 !== baselines[target].sha256) throw Error(`Published ${target} baseline changed during qualification`);
      current[target] = previous;
    }
  }
  return current;
}
