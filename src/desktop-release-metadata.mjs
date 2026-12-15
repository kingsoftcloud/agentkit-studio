/** Resolve generated desktop metadata against the separately published binary directory. */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { assertChannelSupportsVersion, channelMetadataFilename, DEFAULT_RELEASE_CHANNEL, windowsChannelMetadataFilename } from './desktop-release-channels.mjs';

const execute = promisify(execFile);

/**
 * The version the packaged bundle reports to `electron-updater`.
 *
 * The updater compares `app.getVersion()` — `CFBundleShortVersionString` — with
 * the version the feed advertises. A feed that names a version its binary does
 * not carry makes every installed client download and install the same build
 * forever, so publication has to prove the two agree.
 */
export async function packagedBundleVersion(zip) {
  const { stdout: listing } = await execute('unzip', ['-Z1', zip], { maxBuffer: 16 * 1024 * 1024 });
  // Helper bundles under `Contents/Frameworks` carry their own Info.plist and no
  // short version, so only the archive's top-level app bundle answers for the release.
  const plistPath = listing.split('\n').map(line => line.trim()).find(path => /^[^/]+\.app\/Contents\/Info\.plist$/u.test(path));
  if (!plistPath) throw new Error('candidate ZIP has no top-level app Info.plist');
  const { stdout } = await execute('unzip', ['-p', zip, plistPath], { maxBuffer: 16 * 1024 * 1024 });
  const match = /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/u.exec(stdout);
  if (!match) throw new Error('candidate app Info.plist has no CFBundleShortVersionString');
  return match[1].trim();
}

/** Refuse to publish a feed whose version the packaged bundle does not report. */
export function assertPublishedBundleVersion(bundleVersion, feedVersion) {
  if (bundleVersion === feedVersion) return;
  throw new Error(`candidate app reports version ${bundleVersion}, but its feed publishes ${feedVersion}; `
    + 'every installed client would reinstall this build forever');
}

export function publishedDesktopMetadata(metadata, version, target = 'mac-arm64') {
  const name = `deepseek-harness-${version}-${target}.zip`;
  if (metadata.version !== version || metadata.files?.length !== 1
    || typeof metadata.files[0].url !== 'string'
    || metadata.files[0].url.split('/').at(-1) !== name) {
    throw new Error('release metadata does not identify its signed ZIP');
  }
  const path = `../../bin/${target}/${name}`;
  return { ...metadata, path, files: [{ ...metadata.files[0], url: path }] };
}

/** Versioned KS3 storage; a stable basename keeps the updater's old-version URL valid. */
export function studioDesktopPublication(metadata, { origin, channel = DEFAULT_RELEASE_CHANNEL, target = 'mac-arm64', mode = 'incremental' } = {}) {
  const base = new URL(origin);
  if (base.protocol !== 'https:' || base.pathname !== '/' || base.username || base.password || base.search || base.hash) throw new Error('Studio storage must be an HTTPS origin');
  const feedName = channelMetadataFilename(channel);
  if (target !== 'mac-arm64' || !['incremental', 'full'].includes(mode)) throw new Error('Invalid Studio publication mode');
  const version = metadata.version;
  if (!/^[0-9]+\.[0-9]+\.[0-9]+(?:[-.][0-9A-Za-z.-]+)?$/.test(version)) throw new Error('Invalid Studio publication version');
  // Only the historical latest feed requires a three-segment stable version.
  assertChannelSupportsVersion(channel, version, 'Studio publication version');
  publishedDesktopMetadata(metadata, version, target);
  const root = `studio/${version}${channel === 'develop' ? '/develop' : ''}`, name = `AgentKit-Studio-${target}`;
  const assets = { dmg: `${root}/${name}.dmg`, zip: `${root}/${mode === 'full' ? 'full/' : ''}${name}.zip`, blockmap: `${root}/${name}.zip.blockmap` };
  const url = new URL(assets.zip, base).href;
  return { assets, feedKey: `studio/feeds/${target}/${feedName}`, releaseKey: `studio/feeds/${target}/${channel === 'develop' ? 'develop-' : ''}mac-arm64-release.json`,
    metadata: { ...metadata, path: url, files: [{ ...metadata.files[0], url }], agentkitUpdateMode: mode } };
}

/** Windows NSIS keeps its signed EXE and blockmap bytes while publishing an absolute URL. */
export function studioWindowsPublication(metadata, { origin, channel = DEFAULT_RELEASE_CHANNEL } = {}) {
  const base = new URL(origin);
  if (base.protocol !== 'https:' || base.pathname !== '/' || base.username || base.password || base.search || base.hash) throw new Error('Invalid Windows Studio publication');
  const feedName = windowsChannelMetadataFilename(channel);
  const version = metadata.version;
  if (!/^[0-9]+\.[0-9]+\.[0-9]+(?:[-.][0-9A-Za-z.-]+)?$/.test(version)
    || metadata.files?.length !== 1 || metadata.files[0].url !== `deepseek-harness-${version}-win-x64.exe`
    || metadata.sha512 !== metadata.files[0].sha512 || !/^[A-Za-z0-9+/]{86}==$/.test(metadata.sha512)
    || !Number.isSafeInteger(metadata.files[0].size) || metadata.files[0].size <= 0) throw new Error('Windows metadata does not identify its signed installer');
  assertChannelSupportsVersion(channel, version, 'Windows publication version');
  const exe = `studio/${version}/${channel === 'develop' ? 'develop/' : ''}AgentKit-Studio-win-x64.exe`;
  const url = new URL(exe, base).href;
  return { assets: { exe, blockmap: `${exe}.blockmap` }, feedKey: `studio/feeds/win-x64/${feedName}`,
    bridgeFeedKey: `dsh-desk/feeds/win-x64/${feedName}`, releaseKey: `studio/feeds/win-x64/${channel === 'develop' ? 'develop-' : ''}win-x64-release.json`,
    metadata: { ...metadata, path: url, files: [{ ...metadata.files[0], url }] } };
}
