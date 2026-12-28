import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buffer } from 'node:stream/consumers';
import YAML from 'yaml';
import { uploadKs3ReleaseArtifact } from '../src/ks3-release-store.mjs';
import { feedObjectKey } from '../src/desktop-release-feed.mjs';
import { dshPin } from '../scripts/dsh-pin.mjs';
import { candidateKey, checkMirrorSource, origin, targets, assertUpgrade, requireStableRepair } from '../scripts/stable-candidate-feed.mjs';
import { prepareBaseline } from '../scripts/prepare-stable-baseline.mjs';
import { publishWindowsRelease } from '../scripts/publish-windows-release.mjs';
import { signedInputs, stage } from '../scripts/stable-desktop-qualification.mjs';
import { checkRun, localReleaseEnvironment, promote, publishFeeds, qualificationArtifact, verifyMain } from '../scripts/publish-stable.mjs';

const previous = '0.3.0-rc.2.20261215.3', version = '0.3.0-rc.2.20261216.9', source = 'a'.repeat(40);
const sha = bytes => createHash('sha512').update(bytes).digest('base64');
const live = target => feedObjectKey({ target, channel: 'stable', layout: 'studio' });
const metadata = (version, url, bytes) => YAML.stringify({ version, path: url, sha512: sha(bytes),
  files: [{ url, sha512: sha(bytes), size: bytes.length }] });

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'stable-qa-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const base = 'deepseek-harness-' + version;
  const mac = base + '-mac-arm64', win = base + '-win-x64.exe';
  const winProof = join(directory, 'windows-install.json');
  const app = join(directory, 'Sample.app/Contents');
  await mkdir(app, { recursive: true });
  await writeFile(join(app, 'Info.plist'), '<key>CFBundleShortVersionString</key><string>' + version + '</string>');
  execFileSync('zip', ['-qr', mac + '.zip', 'Sample.app'], { cwd: directory });
  const zip = await readFile(join(directory, mac + '.zip')), exe = Buffer.from('installer fixture');
  await writeFile(join(directory, 'stable-mac.yml'), metadata(version, mac + '.zip', zip));
  await writeFile(join(directory, mac + '.zip.blockmap'), 'mac blockmap');
  await writeFile(join(directory, mac + '.dmg'), 'mac dmg');
  await writeFile(join(directory, 'mac-arm64-release.json'), JSON.stringify({ version, target: 'mac-arm64', environment: 'production',
    channel: 'stable', publicUrl: origin + '/studio/feeds/mac-arm64/', commit: dshPin.commit }));
  await writeFile(join(directory, win), exe);
  await writeFile(join(directory, win + '.blockmap'), 'windows blockmap');
  await writeFile(join(directory, 'stable.yml'), metadata(version, win, exe));
  await writeFile(winProof, JSON.stringify({ version, installer: win, installerSigned: true, timestamped: true, installed: true,
    appSigned: true, uiVerified: true, installerSha256: createHash('sha256').update(exe).digest('hex') }));
  const input = await signedInputs({ directory, macDirectory: directory, winDirectory: directory, winProof, version, source, previous });
  input.output = directory;

  const writes = [], objects = new Map();
  const request = async (url, options = {}) => {
    assert.equal(new URL(url).origin, origin);
    const key = new URL(url).pathname.slice(1);
    if (options.method === 'PUT') {
      writes.push(key);
      objects.set(key, await buffer(options.body));
      return new Response('ok');
    }
    const data = objects.get(key);
    if (!data) return new Response(null, { status: 404 });
    const headers = { 'content-length': String(data.length), 'accept-ranges': 'bytes' };
    if (options.headers?.Range) return new Response(data.subarray(0, 1),
      { status: 206, headers: { ...headers, 'content-range': 'bytes 0-0/' + data.length } });
    return new Response(options.method === 'HEAD' ? null : data, { headers });
  };
  const upload = options => uploadKs3ReleaseArtifact({ ...options, bucket: 'agentkit', accessKey: 'fixture',
    secretKey: 'fixture', fetchImpl: request });
  const baselines = {};
  for (const target of targets) {
    const key = input.feeds[target].binaryUrl.slice(origin.length + 1).replace(version, previous);
    const bytes = Buffer.from('baseline ' + target);
    objects.set(key, bytes);
    objects.set(live(target), Buffer.from(metadata(previous, origin + '/' + key, bytes)));
    const output = join(directory, target);
    await prepareBaseline({ target, directory: output, previous, version, request });
    baselines[target] = JSON.parse(await readFile(join(output, 'baseline.json'), 'utf8'));
  }
  const shared = { targetVersion: version, channel: 'stable' };
  const evidence = { baselines,
    client: { sourceCommit: source, passed: true, installedSha256: 'c'.repeat(64), expectedSha256: 'c'.repeat(64) },
    mac: { baseline: baselines['mac-arm64'], stagedFeed: input.feeds['mac-arm64'],
      zip: { channel: 'stable', version, origin, updateMode: 'incremental', zipBytes: zip.length, zipSha512: sha(zip),
        zipUrl: input.feeds['mac-arm64'].binaryUrl, range: { status: 206, bytes: 1, contentRange: 'bytes 0-0/' + zip.length } } },
    windows: { ...shared, baselineVersion: previous, stagedFeed: input.feeds['win-x64'], nativeDownload: true,
      nativeInstallConfirmed: true, automaticRestart: true, sharedDataRetained: true, conversationVisibleAfterRestart: true,
      downloadEvidence: { kind: 'native-differential', transferredBytes: 3, fullBytes: exe.length, actualCompletedProgress: true } },
    successor: { actualAutoRestartedApp: true, originalUserMessageRetained: true, originalAssistantReplyRetained: true,
      signatureValid: true, timestamped: true, studioNavigationVerified: true },
    cleanup: { tracked: 3, taskkillExitCode: 128, remaining: [] },
  };
  return { input, evidence, upload, objects, writes, request };
}

test('single-platform repair requires both stable feeds and the exact published metadata', async t => {
  const { input, request, objects, upload } = await fixture(t);
  await stage(input, upload);
  const staged = objects.get(candidateKey('mac-arm64', version));
  const old = objects.get(live('mac-arm64'));
  t.mock.method(globalThis, 'fetch', request);
  for (const endpoint of [origin, origin.replace('.ksyuncs.com', '-internal.ksyuncs.com')]) {
    await assert.rejects(publishWindowsRelease({ candidate: input.win.candidate, origin: endpoint, channel: 'stable',
      evidence: input.win.candidate, sourceCommit: source }), /publish-desktop-stable/);
  }
  await assert.rejects(checkMirrorSource(staged, request), /publish-desktop-stable/);
  for (const target of targets) {
    const bytes = objects.get(candidateKey(target, version));
    const plan = YAML.parse(bytes.toString());
    await assert.rejects(requireStableRepair(target, plan, request), /publish-desktop-stable/);
    objects.set(live(target), bytes);
    if (target === targets[0]) await assert.rejects(requireStableRepair(target, plan, request), /publish-desktop-stable/);
  }
  await checkMirrorSource(staged, request);
  await assert.rejects(checkMirrorSource(old, request), /publish-desktop-stable/);
  await assert.rejects(checkMirrorSource(Buffer.concat([staged, Buffer.from('\n')]), request), /publish-desktop-stable/);
  for (const target of targets) {
    const plan = YAML.parse(objects.get(live(target)).toString());
    await requireStableRepair(target, plan, request);
    await assert.rejects(requireStableRepair(target, { ...plan, sha512: sha('replacement') }, request), /publish-desktop-stable/);
  }
});

test('local publication uses one complete credential pair and rejects runner writes', async t => {
  const home = await mkdtemp(join(tmpdir(), 'studio-release-home-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  await assert.rejects(localReleaseEnvironment({}, home), /complete KS3 credential pair/);
  const legacy = join(home, '.agentengine');
  await mkdir(legacy);
  await writeFile(join(legacy, 'settings.json'), JSON.stringify({ cloudAccessKey: 'host', cloudSecretKey: 'host-secret' }));
  const pair = { STUDIO_DOWNLOAD_PROD_KS3_ACCESS_KEY: 'host', STUDIO_DOWNLOAD_PROD_KS3_SECRET_KEY: 'host-secret' };
  assert.deepEqual(await localReleaseEnvironment({}, home), pair);
  const selected = { ...pair, STUDIO_DOWNLOAD_PROD_KS3_ACCESS_KEY: 'explicit' };
  assert.deepEqual(await localReleaseEnvironment({ ...selected, GH_TOKEN: 'unrelated' }, home), selected);
  await assert.rejects(localReleaseEnvironment({ KS3_ACCESS_KEY: 'partial' }, home), /Incomplete KS3/);
  await assert.rejects(localReleaseEnvironment({ ...pair, GITHUB_ACTIONS: 'true' }, home), /maintainer machine/);
});

test('one stable build per OS, immutable staging then metadata-only promotion after both receipts', async t => {
  const { input, evidence, objects, writes, request, upload } = await fixture(t);
  await stage(input, upload);
  await stage(input, upload);
  assert.equal(writes.length, 7);
  assert(writes.every(key => key.startsWith('studio/' + version + '/')));
  for (const target of targets) assert.equal(YAML.parse(objects.get(live(target)).toString()).version, previous);
  const staged = new Map(objects);
  writes.length = 0;
  t.mock.method(globalThis, 'fetch', request);
  const environment = await localReleaseEnvironment({ KS3_ACCESS_KEY: 'fixture', KS3_SECRET_KEY: 'fixture' });
  let aliases = 0;
  const refresh = async credentials => {
    assert.equal(credentials, environment);
    for (const target of targets) {
      const bytes = staged.get(candidateKey(target, version));
      assert.deepEqual(objects.get(live(target)), bytes);
      assert.deepEqual(objects.get(live(target).replace('studio/', 'dsh-desk/')), bytes);
    }
    aliases++;
    const latest = origin + '/studio/latest/AgentKit-Studio-';
    const mac = latest + 'mac-arm64.zip', win = latest + 'win-x64.exe';
    return { stage: 'alias-updated',
      mac: { ...input.feeds['mac-arm64'], url: mac, blockmap: mac + '.blockmap', dmg: latest + 'mac-arm64.dmg' },
      win: { ...input.feeds['win-x64'], url: win, blockmap: win + '.blockmap' } };
  };
  const options = { request, verify: (sha, partial) => { assert.equal(sha, source); assert.equal(partial, aliases > 0); },
    publishBoth: (...args) => publishFeeds(...args, refresh, environment) };
  await promote(input, evidence, options);
  // Resume a partial metadata write without making or replacing any assets.
  objects.set(live('win-x64'), staged.get(live('win-x64')));
  await promote(input, evidence, options);
  assert.equal(aliases, 2);
  assert(writes.every(key => key.includes('/feeds/')), 'no re-upload or re-signing on promotion');
  await assert.rejects(promote(input, evidence, { ...options, publishBoth: (...args) =>
    publishFeeds(...args, async credentials => {
      const missing = await refresh(credentials);
      delete missing.mac.dmg;
      return missing;
    }, environment) }), /Download links/);
});

test('stable rejects a signed Mac candidate from a custom update origin', async t => {
  const { input } = await fixture(t);
  const directory = input.output;
  await writeFile(join(directory, 'mac-arm64-release.json'), JSON.stringify({
    ...input.mac.release, publicUrl: 'https://example.com/studio/feeds/mac-arm64/',
  }));
  await assert.rejects(signedInputs({ directory, macDirectory: directory, winDirectory: directory,
    winProof: input.win.proof, source, previous, version }), /stable target/);
});

test('only a partial promotion can use a later main descended from the verified commit', async () => {
  const head = 'f'.repeat(40);
  const runs = ['ci', 'secret-patterns'].map(name => ({
    path: `.github/workflows/${name}.yml`, head_sha: source, conclusion: 'success',
  }));
  let status = 'ahead';
  const read = async path => {
    if (path === 'git/ref/heads/main') return { object: { sha: head } };
    if (path === `compare/${source}...${head}`) return { status };
    assert(path.includes('head_sha=' + source));
    return { workflow_runs: runs };
  };
  await assert.rejects(verifyMain(source, false, read), /no longer main/);
  await verifyMain(source, true, read);
  status = 'diverged';
  await assert.rejects(verifyMain(source, true, read), /no longer main/);
  status = 'ahead';
  runs[0].conclusion = 'failure';
  await assert.rejects(verifyMain(source, true, read), /checks have not passed/);
});

test('wrong version, failed upgrades, stale feeds and replaced bytes cannot promote either OS', async t => {
  const { input, evidence, objects, request, upload, writes } = await fixture(t);
  await stage(input, upload);
  const options = { request, verify: () => {}, publishBoth: () => { writes.push('unexpected live write'); } };
  for (const mutate of [
    e => { e.mac.zip.zipSha512 = 'another ZIP'; },
    e => { e.mac.zip.updateMode = 'full'; },
    e => { e.mac.zip.range.status = 200; },
    e => { e.mac.zip.zipBytes++; },
    e => { e.mac.stagedFeed.sha256 = 'another feed'; },
    e => { delete e.mac; },
    e => { delete e.client; },
    e => { e.baselines['mac-arm64'].sha256 = 'c'.repeat(64); },
    e => { e.client.sourceCommit = 'b'.repeat(40); },
    e => { e.client.installedSha256 = 'a'.repeat(64); },
    e => { e.windows.automaticRestart = false; },
    e => { e.windows.downloadEvidence.transferredBytes = e.windows.downloadEvidence.fullBytes; },
    e => { e.windows.downloadEvidence.kind = 'full-fallback'; },
    e => { e.windows.downloadEvidence.actualCompletedProgress = false; },
    e => { e.windows.baselineVersion = version; },
    e => { e.windows.stagedFeed.sha256 = 'another feed'; },
    e => { e.successor.originalAssistantReplyRetained = false; },
    e => { e.successor.signatureValid = false; },
    e => { e.cleanup = { tracked: 3, taskkillExitCode: 0, remaining: [1234] }; },
    e => { delete e.cleanup; },
    e => { delete e.windows; },
  ]) {
    const modified = structuredClone(evidence);
    mutate(modified);
    await assert.rejects(promote(input, modified, options));
  }
  for (const key of [live('win-x64'), ...input.files.map(file => file.key)]) {
    const before = objects.get(key);
    objects.set(key, Buffer.concat([before, Buffer.from('\n')]));
    await assert.rejects(promote(input, evidence, options), /changed|differs/);
    if (key.includes('qualification/')) await assert.rejects(stage(input, upload), /immutable/);
    objects.set(key, before);
  }
  assert.equal(writes.length, 7);
});

test('one-platform retry uses the latest evidence per OS without mixing previous failed attempts', () => {
  const reports = ['mac-arm64-1', 'win-x64-9', 'win-x64-10'].map(name => ({ name: 'stable-check-' + name }));
  assert.equal(qualificationArtifact(reports, 'mac-arm64'), 'stable-check-mac-arm64-1');
  assert.equal(qualificationArtifact(reports, 'win-x64'), 'stable-check-win-x64-10');
  reports[2].expired = true;
  assert.throws(() => qualificationArtifact(reports, 'win-x64'), /unavailable/);
});

test('qualification is restricted to a newer version and a successful manual run on the pinned main commit', () => {
  assert.throws(() => candidateKey('mac-arm64', '../feeds'), /Invalid/);
  assert.throws(() => assertUpgrade(version, previous), /newer/);
  assert.throws(() => assertUpgrade(version, version), /newer/);
  const file = 'qualify-stable-candidate.yml';
  const run = { path: '.github/workflows/' + file, head_sha: source, head_branch: 'main',
    event: 'workflow_dispatch', status: 'completed', conclusion: 'success' };
  checkRun(run, source, file);
  for (const change of [{ head_sha: 'b'.repeat(40) }, { head_branch: 'other' }, { event: 'push' },
    { conclusion: 'failure' }, { path: '.github/workflows/other.yml' }]) {
    assert.throws(() => checkRun({ ...run, ...change }, source, file), /successful/);
  }
});

test('interrupted staging leaves no qualification feeds and resumes without repeating successful writes', async t => {
  const { input, upload, writes } = await fixture(t);
  input.files.reverse();
  const failed = input.files.find(file => file.key.endsWith('.exe')).key;
  await assert.rejects(stage(input, object => {
    if (object.objectKey === failed) throw Error('upload interrupted');
    return upload(object);
  }), /upload interrupted/);
  assert.ok(writes.length > 0);
  assert.ok(writes.every(key => !key.includes('/qualification/')));
  await stage(input, upload);
  assert.deepEqual([...writes].sort(), input.files.map(file => file.key).sort());
  assert.ok(writes.slice(-2).every(key => key.includes('/qualification/')));
});
