/** Exercise the desktop build's AppUpdater against Studio metadata, without launching Electron. */
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { stringify } from 'yaml';
import { NATIVE_RELEASE_CHANNELS } from '../../src/desktop-release-channels.mjs';
import { studioDesktopPublication, studioWindowsPublication } from '../../src/desktop-release-metadata.mjs';
import { dshPin } from '../dsh-pin.mjs';

// Dates, next releases and rollout percentages are synthetic. An older RC built
// later still must not replace a newer one, even after a channel switch.
function trials(semver) {
  const pin = dshPin.version;
  const prerelease = semver.prerelease(pin);
  const current = prerelease ? `${pin}.20261212.1` : pin;
  const next = prerelease ? semver.inc(pin, 'prerelease') + '.20261213.1' : semver.inc(pin, 'patch');
  return [
    ['previous-desktop', '0.2.2-rc.1.20261211.2', current, true],
    ['alpha', '0.3.0-alpha.1.20261211.1', current, true],
    ['same-day', '0.3.0-rc.1.20261212.1', '0.3.0-rc.1.20261212.2', true],
    ['new-day', '0.3.0-rc.1.20261212.9', '0.3.0-rc.1.20261213.1', true],
    ['next', current, next, true],
    ['numeric-rc', '0.3.0-rc.9.20261212.1', '0.3.0-rc.10.20261213.1', true],
    ['same-build', current, current, false],
    ['older-build', next, current, false],
    ['older-rc-built-later', '0.3.0-rc.10.20261212.1', '0.3.0-rc.9.20261213.1', false],
    ['paused', current, next, false, 0],
  ];
}

export async function verifyDesktopFeeds({ dshRoot, requireUpdater, root, executor, files, origin, requests }) {
  const { AppUpdater } = requireUpdater('./AppUpdater.js');
  const { selectUpdateChannel } = await import(pathToFileURL(join(dshRoot, 'apps/desktop/src/updates/electron-updater/channel.ts')));
  const { tsImport } = createRequire(join(dshRoot, 'package.json'))('tsx/esm/api');
  const { installDesktopUpdateProvider } = await tsImport(join(dshRoot, 'apps/desktop/src/updates/electron-updater/provider.ts'), import.meta.url);
  const cases = trials(requireUpdater('semver'));
  const sha512 = Buffer.alloc(64, 42).toString('base64');
  const feedPaths = new Set();
  let checks = 0;
  let offered = 0;
  let isUseMultipleRangeRequest;
  for (const [platform, target, extension, publish] of [
    ['darwin', 'mac-arm64', 'zip', studioDesktopPublication],
    ['win32', 'win-x64', 'exe', studioWindowsPublication],
  ]) {
    const config = join(root, target + '-app-update.yml');
    await writeFile(config, stringify({ provider: 'generic', url: `${origin}/studio/feeds/${target}/`, useMultipleRangeRequest: false }));
    for (const [name, installed, version, available, stagingPercentage] of cases) {
      const updater = new AppUpdater(null, { version: installed, userDataPath: root, isPackaged: true, async whenReady() {} });
      updater.logger = null;
      updater.autoDownload = false;
      updater.httpExecutor = executor;
      updater._testOnlyOptions = { platform };
      updater.updateConfigPath = config;
      installDesktopUpdateProvider(updater, () => ({
        configVersion: '1', channel: updater.channel, channelSource: 'explicit',
        clientVersion: installed, bundledDshVersion: dshPin.version, platform, arch: target.split('-')[1],
      }));
      // Reuse one instance so stale channel or downgrade state cannot pass.
      for (const channel of NATIVE_RELEASE_CHANNELS) {
        const url = `deepseek-harness-${version}-${target}.${extension}`;
        const release = publish({ version, sha512, files: [{ url, size: 4096, sha512 }], stagingPercentage },
          { origin: 'https://studio.example.invalid', channel });
        const path = '/' + release.feedKey;
        const start = requests.length;
        files.set(path, Buffer.from(stringify(release.metadata)));
        selectUpdateChannel(updater, channel);
        assert.equal(updater.allowDowngrade, false);
        assert.equal(updater.allowPrerelease, true);
        const check = await updater.checkForUpdates();
        files.delete(path);
        const label = `${target} ${channel} ${name}`;
        isUseMultipleRangeRequest = (await updater.clientPromise).isUseMultipleRangeRequest;
        assert.equal(isUseMultipleRangeRequest, false, label + ' must retain single-range downloads');
        assert.deepEqual(requests.slice(start).map(item => item.path), [path], label);
        assert.equal(check?.updateInfo.version, version, label);
        assert.equal(check.updateInfo.files[0].url, release.metadata.path, label);
        assert.equal(check.isUpdateAvailable, available, label);
        assert.ok(!check.downloadPromise, label);
        feedPaths.add(path);
        checks++;
        if (check.isUpdateAvailable) offered++;
      }
    }
  }
  return {
    engine: 'AppUpdater.checkForUpdates', syntheticFeeds: true, isUseMultipleRangeRequest, checks, offered, withheld: checks - offered,
    paths: [...feedPaths],
    cases: cases.map(([name, installed, version, available, stagingPercentage]) =>
      ({ name, installed, version, available, stagingPercentage })),
  };
}
