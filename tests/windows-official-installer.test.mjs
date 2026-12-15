import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dshPin } from '../scripts/dsh-pin.mjs';
import { officialWindowsInstaller, downloadOfficialInstaller } from '../scripts/windows-official-installer.mjs';

test('the signed coexistence installer must move with the DSH pin, even if the new URL layout changes', () => {
  const pin = officialWindowsInstaller(dshPin.version);
  assert.equal(new URL(pin.url).origin, 'https://download.deepseek.com');
  assert.ok(pin.url.endsWith('/deepseek-harness-' + dshPin.version + '-win-x64.exe'));
  assert.match(pin.sha256, /^[0-9a-f]{64}$/);
  assert.throws(() => officialWindowsInstaller('0.0.0-future'), /official Windows installer/);
});

test('coexistence never installs an HTTP error, a truncated download or different same-size bytes', async t => {
  const root = await mkdtemp(join(tmpdir(), 'studio-official-win-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const get = async (name, bytes, status = 200) => downloadOfficialInstaller(
    { url: 'https://example.invalid/installer.exe', size: 4, sha256: createHash('sha256').update('good').digest('hex') },
    join(root, name), async (url, options) => {
      assert.equal(url, 'https://example.invalid/installer.exe');
      assert.equal(options.redirect, 'error');
      return new Response(bytes, { status });
    });
  await assert.rejects(get('missing', 'not found', 404), /HTTP 404/);
  await assert.rejects(get('short', 'goo'), /size/);
  await assert.rejects(get('changed', 'evil'), /digest/);
  const receipt = await get('ok', 'good');
  assert.equal(receipt.downloadedSha256, receipt.expectedSha256);
  assert.equal(receipt.size, 4);
  assert.equal(await readFile(join(root, 'ok'), 'utf8'), 'good');
  await assert.rejects(get('ok', 'good'), { code: 'EEXIST' });
});
