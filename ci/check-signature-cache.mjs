// GitHub caches may be read from forks. Allow only DSH's distributable
// standalone binaries and their digest records, never a signing directory.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export async function checkCache(root, mac) {
  assert((await lstat(root)).isDirectory());
  const keys = await readdir(root);
  const payload = mac ? 'code' : 'payload';
  for (const key of keys) {
    assert.match(key, /^[a-f0-9]{64}$/);
    const entry = join(root, key);
    assert((await lstat(entry)).isDirectory());
    assert.deepEqual((await readdir(entry)).sort(), [payload, 'record.json']);
    for (const name of [payload, 'record.json']) {
      const info = await lstat(join(entry, name));
      assert(info.isFile() && info.nlink === 1);
    }
    const record = JSON.parse(await readFile(join(entry, 'record.json'), 'utf8'));
    assert.deepEqual(Object.keys(record).sort(), mac ? ['key', 'sha256'] :
      ['identity', 'inputDigest', 'key', 'signedDigest', 'version']);
    assert.equal(record.key, key);
    const hash = createHash('sha256').update(await readFile(join(entry, payload))).digest('hex');
    assert.equal(mac ? record.sha256 : record.signedDigest, hash);
  }
  return keys.length;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log('Verified signature entries:', await checkCache(
    join(process.env.RUNNER_TEMP, 'studio-signature-cache'), process.platform === 'darwin'));
}
