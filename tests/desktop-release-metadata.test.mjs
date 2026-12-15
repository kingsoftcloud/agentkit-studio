import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { assertPublishedBundleVersion, packagedBundleVersion, publishedDesktopMetadata, studioDesktopPublication, studioWindowsPublication } from '../src/desktop-release-metadata.mjs';
import { DEFAULT_RELEASE_CHANNEL } from '../src/desktop-release-channels.mjs';

const ORIGIN = 'https://agentkit.ks3-cn-beijing.ksyuncs.com';
const prereleaseVersion = '0.2.2-rc.1.20261109.1';
const execFileAsync = promisify(execFile);

test('generated ZIP links resolve to public binary objects without changing signed byte metadata', () => {
  const version = '0.2.0-rc.2.20261013.2';
  const file = { url: `deepseek-harness-${version}-mac-arm64.zip`, size: 123, sha512: 'signed-digest' };
  const metadata = { version, path: file.url, files: [file], sha512: file.sha512 };
  const result = publishedDesktopMetadata(metadata, version);
  const feed = 'https://ksadk.ks3-cn-beijing.ksyuncs.com/dsh-desk/feeds/mac-arm64/preview-mac.yml';
  assert.equal(new URL(result.files[0].url, feed).pathname, `/dsh-desk/bin/mac-arm64/${file.url}`);
  assert.equal(result.path, result.files[0].url);
  assert.equal(result.sha512, metadata.sha512);
  assert.deepEqual({ ...result.files[0], url: file.url }, file);
  assert.equal(metadata.path, file.url, 'original CI artifact is preserved');
});

test('Studio version directories preserve signed bytes and the official old blockmap lookup', () => {
  const version = '0.2.0-rc.2.20261013.13', old = '0.2.0-rc.2.20261013.12';
  const metadata = { version, files: [{ url: `deepseek-harness-${version}-mac-arm64.zip`, sha512: 'signed', size: 123 }] };
  const plan = studioDesktopPublication(metadata, { origin: ORIGIN });
  assert.equal(plan.feedKey, `studio/feeds/mac-arm64/${DEFAULT_RELEASE_CHANNEL}-mac.yml`);
  assert.equal(plan.assets.dmg, `studio/${version}/AgentKit-Studio-mac-arm64.dmg`);
  assert.equal(plan.metadata.files[0].url.replace(version, old) + '.blockmap', `https://agentkit.ks3-cn-beijing.ksyuncs.com/studio/${old}/AgentKit-Studio-mac-arm64.zip.blockmap`);
  assert.equal(plan.metadata.files[0].sha512, 'signed');
  const full = studioDesktopPublication(metadata, { origin: ORIGIN, mode: 'full' });
  assert.equal(full.metadata.agentkitUpdateMode, 'full');
  assert.notEqual(new URL(full.metadata.files[0].url).pathname.slice(1) + '.blockmap', full.assets.blockmap, 'full-only ZIP has no blockmap; normal blockmap remains available for the next incremental release');
});

test('publication refuses metadata for a different signed version', () => {
  assert.throws(() => publishedDesktopMetadata({ version: '1.0.0', files: [{ url: 'wrong.zip' }] }, '1.0.1'), /signed ZIP/);
});

test('Windows feed preserves signed installer metadata and gives the installed legacy client a bridge', () => {
  const version = '0.2.0-rc.2.20261014.8', sha512 = Buffer.alloc(64, 42).toString('base64');
  const metadata = { version, path: `deepseek-harness-${version}-win-x64.exe`, sha512,
    files: [{ url: `deepseek-harness-${version}-win-x64.exe`, size: 400000000, sha512 }] };
  const plan = studioWindowsPublication(metadata, { origin: ORIGIN, channel: 'preview' });
  assert.equal(plan.feedKey, 'studio/feeds/win-x64/preview.yml');
  assert.equal(plan.bridgeFeedKey, 'dsh-desk/feeds/win-x64/preview.yml');
  assert.equal(plan.metadata.files[0].sha512, sha512);
  assert.equal(plan.metadata.files[0].size, metadata.files[0].size);
  assert.equal(plan.metadata.files[0].url, `https://agentkit.ks3-cn-beijing.ksyuncs.com/studio/${version}/AgentKit-Studio-win-x64.exe`);
  assert.throws(() => studioWindowsPublication({ ...metadata, version: '1.0.0' }, { origin: ORIGIN }), /signed installer/);
});

test('every accepted lane publishes its own macOS and Windows feed object', () => {
  const macMetadata = { version: prereleaseVersion, files: [{ url: `deepseek-harness-${prereleaseVersion}-mac-arm64.zip`, sha512: 'signed', size: 123 }] };
  const sha512 = Buffer.alloc(64, 42).toString('base64');
  const windowsMetadata = { version: prereleaseVersion, sha512, files: [{ url: `deepseek-harness-${prereleaseVersion}-win-x64.exe`, size: 4000, sha512 }] };
  for (const channel of ['nightly', 'stable', 'develop', 'latest', 'preview']) {
    // Only the historical latest feed rejects prereleases.
    const version = channel === 'latest' ? '1.2.3' : prereleaseVersion;
    const mac = { ...macMetadata, version, files: [{ ...macMetadata.files[0], url: `deepseek-harness-${version}-mac-arm64.zip` }] };
    const win = { ...windowsMetadata, version, files: [{ ...windowsMetadata.files[0], url: `deepseek-harness-${version}-win-x64.exe` }] };
    assert.equal(studioDesktopPublication(mac, { origin: ORIGIN, channel }).feedKey, `studio/feeds/mac-arm64/${channel}-mac.yml`);
    assert.equal(studioWindowsPublication(win, { origin: ORIGIN, channel }).feedKey, `studio/feeds/win-x64/${channel}.yml`);
    assert.equal(studioWindowsPublication(win, { origin: ORIGIN, channel }).bridgeFeedKey, `dsh-desk/feeds/win-x64/${channel}.yml`);
    const padded = { origin: ORIGIN, channel: ` ${channel} ` };
    assert.equal(studioDesktopPublication(mac, padded).feedKey, `studio/feeds/mac-arm64/${channel}-mac.yml`);
    assert.equal(studioWindowsPublication(win, padded).feedKey, `studio/feeds/win-x64/${channel}.yml`);
  }
  assert.throws(() => studioDesktopPublication(macMetadata, { origin: ORIGIN, channel: 'beta' }), /channel must be one of nightly, stable, develop, latest, preview/);
  assert.throws(() => studioWindowsPublication(windowsMetadata, { origin: ORIGIN, channel: 'beta' }), /channel must be one of nightly, stable, develop, latest, preview/);
});

test('a prerelease build cannot be planned onto historical latest, but native stable accepts it', () => {
  const macMetadata = { version: prereleaseVersion, files: [{ url: `deepseek-harness-${prereleaseVersion}-mac-arm64.zip`, sha512: 'signed', size: 123 }] };
  const sha512 = Buffer.alloc(64, 42).toString('base64');
  const windowsMetadata = { version: prereleaseVersion, sha512, files: [{ url: `deepseek-harness-${prereleaseVersion}-win-x64.exe`, size: 4000, sha512 }] };
  assert.throws(() => studioDesktopPublication(macMetadata, { origin: ORIGIN, channel: 'latest' }), /requires a stable three-segment version/);
  assert.throws(() => studioWindowsPublication(windowsMetadata, { origin: ORIGIN, channel: 'latest' }), /requires a stable three-segment version/);
  for (const channel of ['nightly', 'stable', 'develop', 'preview']) {
    assert.equal(studioDesktopPublication(macMetadata, { origin: ORIGIN, channel }).feedKey, `studio/feeds/mac-arm64/${channel}-mac.yml`);
    assert.equal(studioWindowsPublication(windowsMetadata, { origin: ORIGIN, channel }).feedKey, `studio/feeds/win-x64/${channel}.yml`);
  }
});

test('publication refuses a feed version the packaged bundle does not report', () => {
  // 0.2.2-rc.1.20261129.1 shipped a bundle that reported 0.2.2-rc.1, so every
  // installed client reinstalled the same 516 MB build on every check.
  assert.doesNotThrow(() => assertPublishedBundleVersion('0.2.2-rc.1.20261129.1', '0.2.2-rc.1.20261129.1'));
  assert.throws(() => assertPublishedBundleVersion('0.2.2-rc.1', '0.2.2-rc.1.20261129.1'),
    /candidate app reports version 0\.2\.2-rc\.1, but its feed publishes 0\.2\.2-rc\.1\.20261129\.1/u);
});

test('the bundle version is read from the app Info.plist inside the ZIP', async t => {
  const root = await mkdtemp(join(tmpdir(), 'studio-bundle-version-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const app = join(root, 'AgentKit Studio.app', 'Contents');
  await mkdir(app, { recursive: true });
  await writeFile(join(app, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleShortVersionString</key>
  <string>0.2.2-rc.1.20261129.1</string>
  <key>CFBundleVersion</key>
  <string>0.2.2-rc.1.20261129.1</string>
</dict>
</plist>
`);
  const zip = join(root, 'candidate.zip');
  await execFileAsync("zip", ["-qr", zip, "AgentKit Studio.app"], { cwd: root });
  assert.equal(await packagedBundleVersion(zip), '0.2.2-rc.1.20261129.1');
});
