/** Coexistence uses the official binary for the pinned DSH, never a floating latest installer. */
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

// Copy the URL and size from https://download.deepseek.com/dsh-desk/feeds/win-x64/nightly.yml
// after checking its SHA-512 against the download. Keep the reviewed SHA-256 pinned offline.
const published = Object.freeze({
  url: 'https://download.deepseek.com/dsh-desk/bin/win-x64/stable/deepseek-harness-0.3.0-rc.2-win-x64.exe',
  size: 312603688,
  sha256: '4fe6938d392f2620ef1b80542ddbff8ad6a23893356a255e5ef1e495cb7b2dd9',
});

export function officialWindowsInstaller(version) {
  if (!published.url.endsWith('/deepseek-harness-' + version + '-win-x64.exe')) {
    throw new Error('Update the official Windows installer URL, size and SHA-256 for DSH ' + version);
  }
  return published;
}

export async function downloadOfficialInstaller(pin, destination, request = fetch) {
  const response = await request(pin.url, { redirect: 'error', signal: AbortSignal.timeout(600000) });
  if (!response.ok || !response.body) throw new Error('Official DSH installer is unavailable (HTTP ' + response.status + ')');
  const hash = createHash('sha256');
  let size = 0;
  await pipeline(Readable.fromWeb(response.body), new Transform({
    transform(bytes, _encoding, done) {
      size += bytes.length;
      if (size > pin.size) return done(new Error('Official installer exceeds the pinned size'));
      hash.update(bytes);
      done(null, bytes);
    },
  }), createWriteStream(destination, { flags: 'wx' }));
  if (size !== pin.size) throw new Error('Official installer size differs: ' + size);
  const downloadedSha256 = hash.digest('hex');
  if (downloadedSha256 !== pin.sha256) throw new Error('Pinned official installer digest differs: ' + downloadedSha256);
  return { url: pin.url, size, expectedSha256: pin.sha256, downloadedSha256 };
}
