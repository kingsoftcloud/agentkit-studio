import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { candidateArchive } from '../ci/candidate-archive.mjs';
import { studioTestFiles } from '../ci/studio-test-files.mjs';
import { transferPair } from '../scripts/stable-desktop-qualification.mjs';

const jobs = name => parse(readFileSync('.github/workflows/' + name + '.yml', 'utf8')).jobs;
const ci = jobs('ci');
const release = jobs('release-desktop');

test('both matrices cover the original suite exactly once and keep the public checks', () => {
  const expected = ['tests', 'tests/native-host/integration', 'packages/expert-catalog/test'].flatMap(dir =>
    readdirSync(dir).filter(f => f.endsWith('.test.mjs')).map(f => dir + '/' + f)).sort();
  assert.deepEqual(studioTestFiles().sort(), expected);
  for (const job of [ci['public-checks'], release['source-checks']]) {
    const shards = job.strategy.matrix.shard;
    assert.deepEqual(shards.flatMap(studioTestFiles).sort(), expected);
    assert.equal(job.strategy['fail-fast'], false);
    assert.ok(!job['continue-on-error']);
    assert.ok(job.steps.some(step => step.run?.includes('bash ci/run-public-gate.sh "${{ matrix.shard }}"') &&
      !step.if && !step['continue-on-error']));
  }
  for (const bad of ['0/3', '4/3', '1/2', '1', '1/3 ']) assert.throws(() => studioTestFiles(bad));
  assert.deepEqual(ci.test.needs, ['public-checks']);
  assert.equal(ci.test.if, 'always()');
  assert.equal(ci.test.steps[0].env.RESULT, '${{ needs.public-checks.result }}');
  assert.equal(ci.test.steps[0].run, 'test "$RESULT" = success');
  assert.deepEqual(release['source-gate'].needs, ['source-checks']);
  assert.equal(release['source-gate'].if, undefined);
  assert.equal(release['source-gate'].steps[0].with.ref, '${{ inputs.studio_ref }}');
  for (const name of ['macos-arm64', 'queue-windows', 'web-and-host']) {
    assert.ok(release[name].needs.includes('source-gate'));
  }
});

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'studio-candidate-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cache = join(dir, 'archives');
  const bytes = Buffer.from('signed fixture');
  const artifact = { id: 77, digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
    size_in_bytes: bytes.length, expired: false };
  let downloads = 0;
  const prepare = async (overrides = {}) => {
    const root = await mkdtemp(join(dir, 'prepare-'));
    const result = await candidateArchive({ root, cache, artifact, request: async () => {
      downloads++;
      return new Response(bytes);
    }, ...overrides });
    assert.deepEqual(await readFile(join(root, 'candidate.zip')), bytes);
    return result;
  };
  return { dir, cache, bytes, artifact, prepare, count: () => downloads };
}

test('dry run, staging and resume rehash isolated copies and download once per artifact', async t => {
  const { cache, prepare, count, bytes, artifact } = await fixture(t);
  assert.equal((await prepare()).cacheHit, false);
  assert.equal((await prepare()).cacheHit, true);
  assert.equal((await prepare()).cacheHit, true);
  assert.equal(count(), 1);
  const entries = await readdir(cache);
  assert.equal(entries.length, 1);
  await writeFile(join(cache, entries[0]), Buffer.alloc(bytes.length));
  assert.equal((await prepare()).cacheHit, false);
  assert.equal((await prepare()).cacheHit, true);
  assert.equal((await prepare({ artifact: { ...artifact, id: 78 } })).cacheHit, false);
  assert.equal((await prepare({ cache: undefined })).cacheHit, false);
  assert.equal(count(), 4);
  for (const change of [{ expired: true }, { id: 0 }, { digest: '' }, { size_in_bytes: 0 }]) {
    await assert.rejects(prepare({ artifact: { ...artifact, ...change } }), /Invalid GitHub/);
  }
  assert.equal(count(), 4);
});

test('bad downloads never become a usable archive or poison the cache', async t => {
  const { dir, cache, prepare, bytes } = await fixture(t);
  for (const data of [Buffer.alloc(bytes.length), bytes.subarray(1), Buffer.alloc(bytes.length + 1), Buffer.alloc(0)]) {
    await assert.rejects(prepare({ root: dir, request: () => new Response(data) }), /digest|size/);
    assert.deepEqual((await readdir(dir)).filter(name => name.endsWith('.zip')), []);
  }
  await assert.rejects(prepare({ request: () => new Response(null, { status: 403 }) }), /403/);
  await assert.rejects(readdir(cache), { code: 'ENOENT' });
  assert.equal((await prepare()).cacheHit, false);
});

test('parallel transfers preserve order, drain failures and stop before the next pair', async () => {
  const calls = [];
  const tick = () => new Promise(resolve => setImmediate(resolve));
  await assert.rejects(transferPair([1, 2, 3], async n => {
    calls.push(n);
    if (n === 1) throw Error('transport failed');
    await tick();
    calls.push('done');
  }), /transport failed/);
  assert.deepEqual(calls, [1, 2, 'done']);
  let running = 0, peak = 0;
  const values = [1, 2, 3, 4, 5];
  assert.deepEqual(await transferPair(values, async n => {
    peak = Math.max(peak, ++running);
    if (n % 2) await tick();
    running--;
    return n;
  }), values);
  assert.equal(peak, 2);
});

test('one Windows upgrade gate still requires both feeds, Mac build proof and native checks', () => {
  const gate = jobs('qualify-stable-candidate')['native-upgrade'];
  assert.deepEqual(gate.strategy.matrix.include, [{ target: 'win-x64', os: 'windows-2025' }]);
  assert.match(gate.if, /github.sha == inputs.studio_ref/);
  assert.ok(gate.steps.some(s => s.run?.includes('ci/qualify-mac-feed.mjs') && !s.if));
  assert.ok(gate.steps.some(s => s.run?.includes('verify-windows-online-update.mjs') && s.run.includes('Get-AuthenticodeSignature')));
  const mac = release['macos-arm64'].steps;
  for (const name of ['verify-desktop-client-source.mjs', 'client-source-proof.json" "$staging/', 'Build, sign and notarize Studio', 'Verify native Studio first-use configuration']) {
    assert.ok(mac.some(s => (s.run?.includes(name) || s.name === name) && !s['continue-on-error']), name);
  }
  const workflow = parse(readFileSync('.github/workflows/publish-stable.yml', 'utf8'));
  const publish = workflow.jobs.publish;
  assert.equal(publish.environment, 'studio-signing');
  assert.match(publish.if, /refs\/heads\/main.*github.sha == inputs.studio_ref/);
  assert.deepEqual(workflow.on.workflow_dispatch.inputs.mode.options, ['dry-run']);
  assert.doesNotMatch(JSON.stringify(publish), /KS3_|secrets\.|--stage-only/);
  const preview = publish.steps.find(s => s.run?.includes('node scripts/publish-stable.mjs'));
  assert.match(preview.run, /test "\$MODE" = dry-run/);
  assert.match(preview.run, /args=\(--dry-run\)/);
  assert.match(preview.run, /args\+=\(--qualification-run "\$QA"\)/);
  assert.match(preview.run, /--no-cache "\${args\[@\]}"/);
});

test('release signing caches are scoped to stable main and saved only after cleanup and audit', () => {
  for (const job of [release['macos-arm64'], jobs('release-windows')['windows-x64']]) {
    const steps = job.steps;
    const cache = steps.filter(s => s.with?.path === '${{ runner.temp }}/studio-signature-cache');
    assert.deepEqual(cache.map(s => s.uses), ['actions/cache/restore@v4', 'actions/cache/save@v4']);
    assert.equal(cache[0].with.key, cache[1].with.key);
    for (const s of cache) {
      assert.match(s.if, /refs\/heads\/main.*github.sha == inputs.studio_ref.*stable/);
      assert.doesNotMatch(s.if, /always\(/);
    }
    const at = steps.indexOf(cache[1]);
    assert.match(steps[at - 1].run, /check-signature-cache.mjs/);
    assert.match(steps[at - 2].name, /Remove .*signing/);
  }
});

test('cache export rejects extra files, wrong payloads and linked files on both platforms', async t => {
  const { checkCache } = await import('../ci/check-signature-cache.mjs');
  const { mkdir, link } = await import('node:fs/promises');
  for (const mac of [true, false]) {
    const root = await mkdtemp(join(tmpdir(), 'studio-signatures-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const key = 'b'.repeat(64);
    const entry = join(root, key);
    const file = join(entry, mac ? 'code' : 'payload');
    const sha256 = createHash('sha256').update('artifact').digest('hex');
    await mkdir(entry);
    await writeFile(join(entry, 'record.json'), JSON.stringify(mac ? { key, sha256 } :
      { version: 1, key, identity: 'signer', inputDigest: 'd'.repeat(64), signedDigest: sha256 }));
    await writeFile(file, 'artifact');
    assert.equal(await checkCache(root, mac), 1);
    await writeFile(join(entry, '.env'), 'unexpected');
    await assert.rejects(checkCache(root, mac));
    await rm(join(entry, '.env'));
    await writeFile(file, 'changed');
    await assert.rejects(checkCache(root, mac));
    await writeFile(file, 'artifact');
    const duplicate = root + '-linked';
    await link(file, duplicate);
    try { await assert.rejects(checkCache(root, mac)); } finally { await rm(duplicate); }
  }
});
