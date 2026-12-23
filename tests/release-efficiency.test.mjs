import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { candidateArchive } from '../scripts/candidate-archive.mjs';
import { studioTestFiles } from '../scripts/studio-test-files.mjs';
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
