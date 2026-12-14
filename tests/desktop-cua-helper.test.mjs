import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import test from 'node:test';
import { dshPin } from '../scripts/dsh-pin.mjs';
import { fetchMacCuaProvider, macCuaProvider, verifyMacCuaApplication } from '../scripts/desktop-cua-helper.mjs';

test('Mac Computer Use uses the reviewed npm tarball for the pinned DSH only', () => {
  const pin = macCuaProvider(dshPin.version);
  assert.equal(pin.url, 'https://registry.npmjs.org/@deepseek-ai/dsh-cua-macos/-/dsh-cua-macos-' + dshPin.version + '.tgz');
  assert.match(pin.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/);
  assert.ok(pin.size > 0);
  assert.throws(() => macCuaProvider('next'), /provider pin/);
});

test('Computer Use rejects failed, oversized, truncated and substituted packages before extraction', async () => {
  const bytes = Buffer.from('approved');
  const pin = { url: 'https://example.invalid/provider', size: bytes.length,
    integrity: 'sha512-' + createHash('sha512').update(bytes).digest('base64') };
  const result = await fetchMacCuaProvider(pin, async (url, init) => {
    assert.equal(url, pin.url);
    assert.equal(init.redirect, 'error');
    assert.ok(init.signal instanceof AbortSignal);
    return new Response(bytes);
  });
  assert.deepEqual(result, bytes);
  for (const [body, status, error] of [['', 404, /HTTP 404/], ['approved!', 200, /exceeds/],
    ['approve', 200, /integrity/], ['modified', 200, /integrity/]]) {
    await assert.rejects(fetchMacCuaProvider(pin, async () => new Response(body, { status })), error);
  }
});

for (const arch of ['arm64', 'x64']) {
  test('Mac ' + arch + ' release checks the unpacked helper used by LaunchServices', () => {
    const resources = join('AgentKit Studio.app', 'Contents', 'Resources');
    const expected = '1'.repeat(64);
    const directory = join(resources, 'app.asar.unpacked/dsh/node_modules/@deepseek-ai/dsh-cua-macos/native/bin/darwin-' + arch);
    const application = join(directory, expected, 'DSH Computer Use.app');
    let verified = 0;
    const inputs = {
      resources, target: 'mac-' + arch, expected,
      readCuaApplication(folder) {
        assert.equal(folder, directory);
        return { application, bundle: expected };
      },
      verifyMacOSNotarizedApplication(path, publisher) {
        assert.equal(path, application);
        assert.equal(publisher.teamId, 'NAN929V4UM');
        verified++;
      },
    };
    verifyMacCuaApplication(inputs);
    assert.throws(() => verifyMacCuaApplication({ ...inputs, target: 'win-x64' }), /macOS target/);
    assert.throws(() => verifyMacCuaApplication({ ...inputs, expected: '2'.repeat(64) }), /differs/);
    assert.throws(() => verifyMacCuaApplication({ ...inputs, readCuaApplication() { throw Error('missing receipt'); } }), /missing receipt/);
    assert.throws(() => verifyMacCuaApplication({ ...inputs, verifyMacOSNotarizedApplication() { throw Error('not notarized'); } }), /not notarized/);
    assert.equal(verified, 1);
  });
}
