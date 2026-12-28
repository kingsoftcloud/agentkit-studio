import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import YAML from 'yaml';
import { publishWindowsCandidate } from '../scripts/publish-windows-candidate.mjs';

async function fixture(t, channel = 'stable') {
  const root = await mkdtemp(join(tmpdir(), 'windows-publication-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const version = '0.2.2-rc.1.20261019.5', name = `deepseek-harness-${version}-win-x64.exe`;
  const bytes = Buffer.from('original signed installer bytes'), sha512 = createHash('sha512').update(bytes).digest('base64');
  const receipt = { version, installer: name, installerSha256: createHash('sha256').update(bytes).digest('hex'),
    installerSigned: true, timestamped: true, installed: true, appSigned: true, uiVerified: true };
  const proof = join(root, 'windows-install.json');
  await writeFile(join(root, name), bytes); await writeFile(join(root, name + '.blockmap'), 'signed blockmap');
  await writeFile(join(root, `${channel}.yml`), YAML.stringify({ version, path: name, sha512, files: [{ url: name, size: bytes.length, sha512 }] }));
  await writeFile(proof, JSON.stringify(receipt));
  const objects = new Map(), uploads = [], reads = [];
  const fetchImpl = async (url, init) => {
    const key = url.pathname.slice(1); reads.push({ key, method: init.method || 'GET' });
    const body = objects.get(key); if (!body) return new Response(null, { status: 404 });
    if (init.method === 'HEAD') return new Response(null, { headers: { 'content-length': body.length } });
    if (init.headers?.Range) return new Response(body.subarray(0, 1), { status: 206,
      headers: { 'accept-ranges': 'bytes', 'content-range': `bytes 0-0/${body.length}` } });
    return new Response(body);
  };
  const upload = async ({ objectKey, path, bucket }) => {
    assert.equal(bucket, 'agentkit', 'the publication origin owns the signed KS3 bucket');
    uploads.push(objectKey); objects.set(objectKey, await readFile(path));
  };
  const options = { candidate: root, proof, version, channel, source: 'a'.repeat(40), previous: 'absent', origin: 'https://agentkit.ks3-cn-beijing.ksyuncs.com',
    environment: { STUDIO_DOWNLOAD_PROD_KS3_BUCKET: 'different-bucket', STUDIO_DOWNLOAD_PROD_KS3_ACCESS_KEY: 'synthetic-access-key', STUDIO_DOWNLOAD_PROD_KS3_SECRET_KEY: 'synthetic-secret' }, fetchImpl, upload };
  return { root, proof, receipt, objects, uploads, reads, options, upload, name };
}

test('Windows publication verifies original bytes and ranges before advancing both feeds', async t => {
  const f = await fixture(t), result = await publishWindowsCandidate(f.options);
  assert.equal(result.installedUiVerified, true);
  assert.deepEqual(f.uploads.slice(-2), ['studio/feeds/win-x64/preview.yml', 'dsh-desk/feeds/win-x64/preview.yml']);
  assert.ok(f.reads.some(row => row.method === 'HEAD' && row.key.endsWith('.exe')));
  for (const key of f.uploads.slice(-2)) {
    const feed = YAML.parse(f.objects.get(key).toString());
    assert.equal(feed.files[0].url, `https://agentkit.ks3-cn-beijing.ksyuncs.com/studio/${f.options.version}/AgentKit-Studio-win-x64.exe`);
  }
});

test('Windows publication rejects unsigned, uninstalled or UI-unverified candidates before uploading', async t => {
  const f = await fixture(t);
  for (const key of ['installerSigned', 'timestamped', 'installed', 'appSigned', 'uiVerified']) {
    await writeFile(f.proof, JSON.stringify({ ...f.receipt, [key]: false }));
    await assert.rejects(publishWindowsCandidate(f.options), /acceptance is incomplete/);
  }
  assert.equal(f.uploads.length, 0);
});

test('tampered installer bytes cannot be promoted', async t => {
  const f = await fixture(t); await writeFile(join(f.root, f.name), 'changed installer');
  await assert.rejects(publishWindowsCandidate(f.options), /digest differs/);
  assert.equal(f.uploads.length, 0);
});

test('changed previous feed blocks promotion without altering public objects', async t => {
  const f = await fixture(t); f.objects.set('studio/feeds/win-x64/stable.yml', Buffer.from('version: unexpected\n'));
  await assert.rejects(publishWindowsCandidate(f.options), /Previous feed changed/);
  assert.equal(f.uploads.length, 0);
});

test('public binary corruption cannot advance the canonical or compatibility feed', async t => {
  const f = await fixture(t);
  await assert.rejects(publishWindowsCandidate({ ...f.options, upload: async input => {
    await f.upload(input);
    if (input.objectKey.endsWith('.exe')) { const body = Buffer.from(f.objects.get(input.objectKey)); body[0] ^= 1; f.objects.set(input.objectKey, body); }
  } }), /Public release bytes differ/);
  assert.equal(f.uploads.some(key => key.endsWith('.yml')), false);
});

test('omitted Windows channel publishes only the development build and feeds', async t => {
  const f = await fixture(t, 'develop');
  const { channel, ...options } = f.options;
  const result = await publishWindowsCandidate(options);
  assert.deepEqual(result.compatMirrors, []);
  assert.ok(f.uploads.length > 0);
  assert.deepEqual(f.uploads.filter(key => !key.includes('/develop/') && !key.includes('/win-x64/develop')), []);
});

test('development publication isolates the installer, receipt and feeds from stable and legacy users', async t => {
  const f = await fixture(t, 'develop');
  const result = await publishWindowsCandidate(f.options);
  assert.deepEqual(result.compatMirrors, []);
  assert.deepEqual(f.uploads.filter(key => key.endsWith('.yml')), ['studio/feeds/win-x64/develop.yml', 'dsh-desk/feeds/win-x64/develop.yml']);
  assert.ok(f.uploads.includes(`studio/${f.options.version}/develop/AgentKit-Studio-win-x64.exe`));
  assert.ok(f.uploads.includes('studio/feeds/win-x64/develop-win-x64-release.json'));
});

test('the first Windows development update after a stable mirror can find its previous blockmap', async t => {
  const f = await fixture(t, 'develop'), previous = '0.2.2-rc.1.20261019.4';
  const feed = 'studio/feeds/win-x64/develop.yml', name = 'AgentKit-Studio-win-x64.exe';
  const url = `${f.options.origin}/studio/${previous}/${name}`;
  const map = gzipSync(JSON.stringify({ version: '2', files: [{ offset: 0, sizes: [42], checksums: ['abc'] }] }));
  f.objects.set(feed, Buffer.from(YAML.stringify({ version: previous, files: [{ url, size: 42 }] })));
  f.objects.set(`studio/${previous}/${name}.blockmap`, map);
  await publishWindowsCandidate({ ...f.options, previous });
  const next = YAML.parse(f.objects.get(feed).toString());
  const oldKey = new URL(next.files[0].url.replace(next.version, previous)).pathname.slice(1) + '.blockmap';
  assert.deepEqual(f.objects.get(oldKey), map);
  assert.ok(f.uploads.indexOf(oldKey) < f.uploads.indexOf(feed));
  assert.deepEqual(f.uploads.filter(key => key.includes(previous)), [oldKey]);
});

test('Windows preserves differential downloads before moving development clients to a newer stable release', async t => {
  const f = await fixture(t), previous = '0.2.2-rc.1.20261019.4';
  const feed = 'studio/feeds/win-x64/develop.yml', name = 'AgentKit-Studio-win-x64.exe';
  const source = 'studio/' + previous + '/develop/' + name;
  const map = gzipSync(JSON.stringify({ files: [{ offset: 0, sizes: [42], checksums: ['abc'] }] }));
  f.objects.set(feed, Buffer.from(YAML.stringify({ version: previous, files: [{ url: f.options.origin + '/' + source, size: 42 }] })));
  f.objects.set(source + '.blockmap', map);
  await publishWindowsCandidate(f.options);
  const next = YAML.parse(f.objects.get(feed).toString());
  const oldKey = new URL(next.files[0].url.replace(next.version, previous)).pathname.slice(1) + '.blockmap';
  assert.deepEqual(f.objects.get(oldKey), map);
  assert.ok(f.uploads.indexOf(oldKey) < f.uploads.indexOf(feed));
  assert.deepEqual(f.uploads.filter(key => key.includes(previous)), [oldKey]);
});

test('stable publication advances an older development feed without replacing an equal development build', async t => {
  const f = await fixture(t, 'stable');
  const dev = 'studio/feeds/win-x64/develop.yml', old = 'dsh-desk/feeds/win-x64/develop.yml';
  const deployed = Buffer.from(YAML.stringify({ version: f.options.version, files: [{ url: 'https://example.org/develop/app.exe' }] }));
  f.objects.set(dev, deployed);
  f.objects.set(old, Buffer.from(YAML.stringify({ version: f.options.version.replace(/\.5$/, '.3') })));
  await publishWindowsCandidate(f.options);
  assert.deepEqual(f.objects.get(dev), deployed);
  assert.deepEqual(f.objects.get(old), f.objects.get('studio/feeds/win-x64/stable.yml'));
});

test('stable publication leaves a newer development release untouched in each layout', async t => {
  const f = await fixture(t, 'stable');
  const next = f.options.version.replace(/\.5$/, '.10');
  const existing = Buffer.from(YAML.stringify({ version: next, files: [{ url: 'https://example.org/dev.exe' }] }));
  for (const root of ['studio', 'dsh-desk']) f.objects.set(root + '/feeds/win-x64/develop.yml', existing);
  const { compatMirrors } = await publishWindowsCandidate(f.options);
  assert.equal(f.uploads.some(key => key.endsWith('/develop.yml')), false);
  const retained = compatMirrors.filter(row => row.targetChannel === 'develop');
  assert.equal(retained.length, 2);
  for (const row of retained) {
    assert.equal(row.status, 'retained');
    assert.equal(row.version, next);
    assert.deepEqual(row.uploaded, []);
    assert.equal(row.feedSha512, createHash('sha512').update(existing).digest('base64'));
  }
});

test('explicit stable Windows publication seeds development and both prior Studio feeds', async t => {
  const f = await fixture(t, 'stable');
  const { channel, ...defaults } = f.options;
  await assert.rejects(publishWindowsCandidate(defaults), /develop\.yml/);
  assert.deepEqual(f.uploads, []);
  const result = await publishWindowsCandidate(f.options);
  assert.equal(result.compatMirrors.length, 6);
  const stable = f.objects.get('studio/feeds/win-x64/stable.yml');
  assert.ok(stable);
  for (const root of ['studio', 'dsh-desk']) {
    for (const target of ['stable', 'develop', 'nightly', 'preview']) {
      assert.deepEqual(f.objects.get(root + '/feeds/win-x64/' + target + '.yml'), stable);
    }
  }
  assert.ok(!f.uploads.some(key => key.endsWith('/latest.yml')));
  for (const channel of ['nightly', 'preview', 'latest', 'beta']) {
    const rejected = await fixture(t, channel);
    await assert.rejects(publishWindowsCandidate(rejected.options), /channel must be one of stable, develop/);
    assert.equal(rejected.uploads.length, 0);
  }
});
