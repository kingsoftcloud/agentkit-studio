import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dshPin } from '../scripts/dsh-pin.mjs';
import { checkDshCandidate } from '../scripts/check-dsh-candidate.mjs';
import { rehearsePatches } from '../scripts/rehearse-dsh-patches.mjs';
import { writeReviewedPatchFixture } from './helpers/reviewed-patch-series.mjs';

async function fixture(t, initial = 'base', withContext = false) {
  const root = await mkdtemp(join(tmpdir(), 'studio-upgrade-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const checkout = join(root, 'candidate with spaces'), patches = join(root, 'patches');
  await mkdir(checkout); await mkdir(patches);
  const git = (...args) => execFileSync('git', args, { cwd: checkout, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q');
  await writeFile(join(checkout, 'profile.txt'), `${initial}\n` + (withContext ? 'anchor\noriginal\n' : ''));
  await writeFile(join(checkout, 'other.txt'), 'base\n');
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'candidate');
  const patch = (file, before, after) => {
    const context = withContext && file === 'profile.txt';
    const range = context ? '1,2' : '1';
    return `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -${range} +${range} @@\n-${before}\n+${after}\n`
      + (context ? ' anchor\n' : '');
  };
  await writeFile(join(patches, '001-profile.patch'), patch('profile.txt', 'base', 'product'));
  await writeFile(join(patches, '002-profile.patch'), patch('profile.txt', 'product', 'upgraded'));
  await writeFile(join(patches, '003-other.patch'), patch('other.txt', 'base', 'independent'));
  const commit = git('rev-parse', 'HEAD');
  await writeReviewedPatchFixture(patches, commit, checkout);
  return { checkout, patches, commit, git, run: () => rehearsePatches({ checkout, patches, commit }) };
}

test('checks a dependent series using a private index and never treats application as acceptance', async t => {
  const f = await fixture(t), index = f.git('ls-files', '--stage');
  const result = await f.run();
  assert.equal(result.applicationPassed, true);
  assert.equal(result.acceptancePassed, false);
  assert.deepEqual(result.verifiedRemovals, []);
  assert.equal(result.patches.length, 3);
  assert.equal(await readFile(join(f.checkout, 'profile.txt'), 'utf8'), 'base\n');
  assert.equal(f.git('ls-files', '--stage'), index);
  assert.equal(f.git('status', '--porcelain'), '');
});

test('distinguishes a direct conflict from blocked dependencies and still checks independent work', async t => {
  const f = await fixture(t, 'changed-upstream');
  const result = await f.run();
  assert.equal(result.applicationPassed, false);
  assert.equal(result.candidateSource, null);
  assert.equal(result.missingTests, null);
  assert.equal(result.sourceCheckPassed, false);
  assert.deepEqual(result.patches.map(patch => patch.application), ['needs-rework', 'dependency-blocked', 'applied']);
  assert.equal(result.patches[0].threeWay, 'unavailable');
  assert.deepEqual(result.patches[1].blockedBy, ['001']);
  assert.equal(f.git('status', '--porcelain'), '');
});

for (const [first, last, expected] of [
  ['upstream', 'base', 'clean'],
  ['first', 'upstream', 'conflict'],
  ['first', 'product', 'unchanged'],
]) test(`three-way preview reports ${expected} without unblocking or retiring the patch`, async t => {
  const f = await fixture(t, `${first}\nmiddle\n${last}`);
  const blob = text => execFileSync('git', ['hash-object', '-w', '--stdin'], {
    cwd: f.checkout, encoding: 'utf8', input: `first\nmiddle\n${text}\n`,
  }).trim();
  const patch = join(f.patches, '001-profile.patch');
  const before = blob('base');
  const after = blob('product');
  await writeFile(patch, `diff --git a/profile.txt b/profile.txt
index ${before}..${after} 100644
--- a/profile.txt
+++ b/profile.txt
@@ -1,3 +1,3 @@
 first
 middle
-base
+product
`);
  await writeReviewedPatchFixture(f.patches, f.commit, f.checkout);
  const index = f.git('ls-files', '--stage');
  const result = await f.run();
  assert.equal(result.patches[0].threeWay, expected);
  assert.deepEqual(result.patches.map(p => p.application), ['needs-rework', 'dependency-blocked', 'applied']);
  assert.equal(result.applicationPassed, false);
  assert.equal(result.acceptancePassed, false);
  assert.deepEqual(result.verifiedRemovals, []);
  assert.equal(f.git('ls-files', '--stage'), index);
  assert.equal(f.git('status', '--porcelain'), '');
});

test('an already present textual change is not automatically considered an equivalent removable patch', async t => {
  const f = await fixture(t, 'product');
  const result = await f.run();
  assert.equal(result.patches[0].application, 'needs-rework');
  assert.equal(result.patches[0].removalVerified, false);
  assert.deepEqual(result.verifiedRemovals, []);
});

test('rejects a moving ref or dirty candidate before checking patches', async t => {
  const f = await fixture(t);
  await assert.rejects(rehearsePatches({ ...f, commit: '0'.repeat(40) }), /HEAD does not match/);
  await writeFile(join(f.checkout, 'profile.txt'), 'user change\n');
  await assert.rejects(f.run(), /must be clean/);
  assert.equal(await readFile(join(f.checkout, 'profile.txt'), 'utf8'), 'user change\n');
});

test('rejects altered patch content against its reviewed digest', async t => {
  const f = await fixture(t);
  await writeFile(join(f.patches, '001-profile.patch'), 'unreviewed change\n');
  await assert.rejects(f.run(), /content digest mismatch/);
  assert.equal(f.git('status', '--porcelain'), '');
});

const releaseTag = 'dsh-v0.3.0-rc.1';

async function releaseFixture(t, override = {}) {
  const f = await fixture(t, 'base', true);
  for (const [path, key] of [
    ['.', 'dsh-root'], ['apps/cli', 'dsh'], ['packages/team/agent-team', 'dsh-agent-team'],
    ['packages/api/gateway', 'dsh-api-gateway'], ['packages/util/values', 'dsh-util-values'], ['vendor/cordis', 'cordis'],
  ]) {
    const dir = join(f.checkout, path);
    await mkdir(dir, { recursive: true });
    const pkg = { name: '@deepseek-ai/' + key, version: key === 'cordis' ? '4.2.0' : '0.3.0-rc.1',
      engines: { node: '>=24' }, ...override[key] };
    await writeFile(join(dir, 'package.json'), JSON.stringify(pkg));
  }
  // Both patches can still apply despite an upstream change in their file.
  await writeFile(join(f.checkout, 'profile.txt'), 'base\nanchor\nupstream change\n');
  f.git('add', '.');
  f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'release');
  f.git('tag', releaseTag);
  return { ...f, tag: releaseTag };
}

function published(url) {
  const [name, version] = new URL(url).pathname.slice(1).split('/');
  return Response.json({ name: decodeURIComponent(name), version, engines: { node: '>=24' }, dist: { integrity: 'sha512-' + Buffer.alloc(64).toString('base64') } });
}

test('release check finds upstream edits even if patches apply and uses the independent Cordis version', async t => {
  const f = await releaseFixture(t);
  const report = await checkDshCandidate({ ...f, request: published });
  assert.equal(report.publicationPassed, true);
  assert.equal(report.applicationPassed, true);
  assert.equal(report.acceptancePassed, false);
  assert.equal(report.nodeRange, '>=24');
  assert.equal(report.nodeRangeChanged, dshPin.nodeRange !== '>=24');
  assert.equal(report.sourceCheckPassed, true);
  assert.equal(report.matchesReviewedSource, null);
  assert.deepEqual(report.missingTests, []);
  assert.equal(report.candidateCommit, f.git('rev-parse', 'HEAD'));
  assert.equal(report.upstreamFileCount, 7);
  assert.deepEqual(report.reviewPatches, ['001', '002']);
  assert.deepEqual(report.patches[0].upstreamFiles, ['profile.txt']);
  assert.deepEqual(report.patches[2].upstreamFiles, []);
  assert.equal(report.publications.length, 5);
  assert.equal(report.publications.find(p => p.name === '@deepseek-ai/cordis').version, '4.2.0');
  assert.equal(f.git('status', '--porcelain'), '');
});

test('registry delays, malformed packages and network failures cannot pass the publication check', async t => {
  const f = await releaseFixture(t);
  const report = await checkDshCandidate({ ...f, request(url) {
    if (url.includes('dsh-agent-team/')) return new Response(null, { status: 404 });
    if (url.includes('dsh-api-gateway/')) return published(url.replace('rc.1', 'rc.2'));
    if (url.includes('dsh-util-values/')) return new Response(null, { status: 503 });
    if (url.includes('cordis/')) throw new Error('offline');
    return published(url);
  } });
  assert.equal(report.publicationPassed, false);
  assert.equal(report.applicationPassed, true);
  assert.deepEqual(report.publications.map(p => p.status), ['published', 'missing', 'invalid', 'unavailable', 'unavailable']);
});

test('a wrong release tag or mismatched package fails before querying npm', async t => {
  const f = await releaseFixture(t, { 'dsh-agent-team': { version: '0.3.0-alpha.1' } });
  let calls = 0;
  const request = () => { calls++; };
  await assert.rejects(checkDshCandidate({ ...f, tag: 'main', request }), /release tag/);
  await assert.rejects(checkDshCandidate({ ...f, request }), /dsh-agent-team/);
  assert.equal(calls, 0);
});

test('a missing prior baseline cannot be confused with zero overlapping files', async t => {
  const f = await releaseFixture(t);
  await writeReviewedPatchFixture(f.patches, '1'.repeat(40), f.checkout);
  const report = await checkDshCandidate({ ...f, request: published });
  assert.equal(report.upstreamFileCount, null);
  assert.equal(report.reviewPatches, null);
  assert.equal(report.patches[0].upstreamFiles, null);
  assert.equal(report.applicationPassed, true);
});

test('a tag move during publication checks invalidates the candidate', async t => {
  const f = await releaseFixture(t);
  let moved = false;
  const request = url => {
    if (!moved) {
      moved = true;
      f.git('tag', '-f', releaseTag, f.commit);
    }
    return published(url);
  };
  await assert.rejects(checkDshCandidate({ ...f, request }), /candidate changed/);
});

test('the private replay fingerprints the exact patched tree and detects stale reviewed identities', async t => {
  const f = await fixture(t);
  const first = await f.run();
  // The synthetic fixture initially describes the unpatched tree.
  assert.equal(first.applicationPassed, true);
  assert.equal(first.matchesReviewedSource, false);
  assert.equal(first.sourceCheckPassed, false);
  assert.equal(f.git('show', first.candidateSource.tree + ':profile.txt'), 'upgraded');
  assert.equal(f.git('show', first.candidateSource.tree + ':other.txt'), 'independent');
  const file = join(f.patches, 'manifest.json');
  const manifest = JSON.parse(await readFile(file, 'utf8'));
  manifest.patchedTree = first.candidateSource.tree;
  manifest.patchedSourceSha256 = first.candidateSource.sha256;
  await writeFile(file, JSON.stringify(manifest));
  const second = await f.run();
  assert.equal(second.matchesReviewedSource, true);
  assert.equal(second.sourceCheckPassed, true);
  assert.deepEqual(second.candidateSource, first.candidateSource);
  assert.equal(f.git('status', '--porcelain'), '');
});

test('candidate checks missing and newly created tests in the patched tree', async t => {
  const f = await releaseFixture(t);
  const host = 'covered.spec.ts', native = 'native/system/test/gone.test.js';
  await writeFile(join(f.checkout, host), 'official test\n');
  f.git('add', host);
  f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'upstream test');
  f.git('tag', '-f', releaseTag);
  const added = 'added.spec.ts';
  await writeFile(join(f.patches, '004-test.patch'), [
    'diff --git a/' + added + ' b/' + added, 'new file mode 100644', '--- /dev/null', '+++ b/' + added,
    '@@ -0,0 +1 @@', '+test only', '',
  ].join('\n'));
  await writeReviewedPatchFixture(f.patches, f.commit, f.checkout);
  const file = join(f.patches, 'manifest.json');
  const manifest = JSON.parse(await readFile(file, 'utf8'));
  manifest.patches[2].verification = { hostTests: [host, 'gone.spec.ts', added], nativeTests: [native], integrations: ['source'] };
  await writeFile(file, JSON.stringify(manifest));
  const report = await checkDshCandidate({ ...f, request: published });
  assert.equal(report.applicationPassed, true);
  assert.equal(report.sourceCheckPassed, false);
  assert.deepEqual(report.missingTests, ['gone.spec.ts', native]);
  assert.deepEqual(report.patches[2].upstreamTests, [host]);
  assert.deepEqual(report.reviewPatches, ['001', '002', '003']);
  assert.equal(f.git('status', '--porcelain'), '');
});

test('a published CLI must declare the Node range from its release tag', async t => {
  const f = await releaseFixture(t, { 'dsh-root': { engines: { node: dshPin.nodeRange } }, dsh: { engines: { node: dshPin.nodeRange } } });
  const report = await checkDshCandidate({ ...f, request: async url => {
    const pkg = await published(url).json();
    return Response.json({ ...pkg, engines: { node: dshPin.nodeRange + ' || >=99' } });
  } });
  assert.equal(report.nodeRangeChanged, false);
  assert.equal(report.publicationPassed, false);
  assert.equal(report.publications[0].status, 'invalid');
});

test('uncommitted edits while reading npm invalidate the candidate without losing the edit', async t => {
  const f = await releaseFixture(t);
  const file = join(f.checkout, 'concurrent.txt');
  const request = async url => {
    if (url.includes('dsh-agent-team/')) await writeFile(file, 'editing');
    return published(url);
  };
  await assert.rejects(checkDshCandidate({ ...f, request }), /candidate changed/);
  assert.equal(await readFile(file, 'utf8'), 'editing');
});
