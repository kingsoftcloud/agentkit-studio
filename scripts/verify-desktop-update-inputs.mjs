import { readFile, stat } from 'node:fs/promises';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { withDesktopCheckout } from './desktop-checkout.mjs';
import { dshPin, dshPatchRoot } from './dsh-pin.mjs';
import { channelMetadataFilename, NATIVE_RELEASE_CHANNELS, STUDIO_RELEASE_CHANNELS, windowsChannelMetadataFilename } from '../src/desktop-release-channels.mjs';
import { compatMirrorPlan, feedObjectKey } from '../src/desktop-release-feed.mjs';
import { studioDesktopPublication, studioWindowsPublication } from '../src/desktop-release-metadata.mjs';
import { resolveProductInputs, resolveWorkflowProductOutputs } from './product-config.mjs';

const studioRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dshRoot = resolve(process.env.AGENTKIT_DSH_ROOT || join(studioRoot, '../../deepseek-harness'));
const patchRoot = resolve(process.env.AGENTKIT_DESKTOP_UPDATE_PATCHES || dshPatchRoot);
const read = path => readFile(path, 'utf8');
const require = createRequire(import.meta.url);

function check(value, message) {
  if (!value) throw new Error(message);
}

function requireFragments(label, source, fragments) {
  for (const fragment of fragments) check(source.includes(fragment), `${label} is missing ${fragment}`);
}

function expectThrow(action, label, pattern) {
  try { action(); }
  catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    check(pattern === undefined || pattern.test(message), `${label} rejected the input for an unexpected reason: ${message}`);
    return;
  }
  throw new Error(`${label} accepted an invalid input`);
}

/** Execute the relocated publisher module without installing dependencies into the DSH checkout. */
async function loadPublisherEnvironment(source) {
  const semverImport = /import\s*\{\s*valid\s*\}\s*from\s*['"]semver['"]/u;
  check(semverImport.test(source), 'DSH publisher environment no longer imports valid from semver');
  const semver = JSON.stringify(pathToFileURL(require.resolve('semver')).href);
  const executable = source.replace(semverImport, `import { valid } from ${semver}`);
  return import(`data:text/javascript;base64,${Buffer.from(executable).toString('base64')}`);
}

async function verifyPublisherEnvironment(source) {
  const environment = await loadPublisherEnvironment(source);
  for (const name of ['resolveDesktopUpdateChannel', 'resolveDesktopAutoUpdateConfig', 'desktopUpdateMetadataFilename']) {
    check(typeof environment[name] === 'function', `DSH publisher environment does not export ${name}`);
  }
  const origin = 'https://studio-updates.example.com';
  const production = {
    DSH_DESKTOP_AUTO_UPDATE_ENV: 'production',
    DSH_DESKTOP_APP_ID: 'com.kingsoftcloud.agentkit-studio',
    DSH_DESKTOP_UPDATE_ORIGIN: origin,
    DSH_DESKTOP_UPDATE_CHANNEL: 'stable',
  };
  for (const [platform, arch, target, filename] of [
    ['darwin', 'arm64', 'mac-arm64', channelMetadataFilename],
    ['win32', 'x64', 'win-x64', windowsChannelMetadataFilename],
  ]) {
    for (const channel of NATIVE_RELEASE_CHANNELS) {
      const config = environment.resolveDesktopAutoUpdateConfig({ ...production, DSH_DESKTOP_UPDATE_CHANNEL: channel }, platform, arch);
      check(config.origin === origin && config.publicUrl === `${origin}/studio/feeds/${target}/`,
        config.origin === 'https://download.deepseek.com'
          ? 'Studio updater still falls back to the DSH download origin'
          : `Studio ${target} ${channel} does not use DSH_DESKTOP_UPDATE_ORIGIN and the Studio feed prefix`);
      const prefix = `studio/bin/${target}${channel === 'nightly' ? '' : '/' + channel}`;
      check(config.channel === channel && config.binaryKeyPrefix === prefix,
        `native ${channel} does not retain the Studio ${channel === 'nightly' ? '' : 'isolated ' + channel + ' '}binary prefix for ${target}`);
      check(environment.desktopUpdateMetadataFilename(dshPin.version, platform, channel) === filename(channel),
        `native ${channel} does not emit ${filename(channel)} for ${dshPin.version}`);
    }
  }

  let missingOrigin;
  try {
    missingOrigin = environment.resolveDesktopAutoUpdateConfig({
      DSH_DESKTOP_AUTO_UPDATE_ENV: 'production', DSH_DESKTOP_UPDATE_CHANNEL: 'stable',
    }, 'darwin', 'arm64');
  } catch (error) {
    check(/DSH_DESKTOP_UPDATE_ORIGIN/u.test(error instanceof Error ? error.message : String(error)),
      'missing Studio production origin fails without naming DSH_DESKTOP_UPDATE_ORIGIN');
  }
  check(missingOrigin === undefined, missingOrigin?.origin === 'https://download.deepseek.com'
    ? 'Studio updater still falls back to the DSH download origin'
    : 'Studio production updater does not require DSH_DESKTOP_UPDATE_ORIGIN');
  expectThrow(() => environment.resolveDesktopAutoUpdateConfig({ ...production, DSH_DESKTOP_UPDATE_ORIGIN: 'http://studio-updates.example.com' }, 'darwin', 'arm64'),
    'Studio production origin validation', /HTTPS origin|DSH_DESKTOP_UPDATE_ORIGIN/u);

  for (const legacy of ['latest', 'preview']) {
    expectThrow(() => environment.resolveDesktopUpdateChannel({ DSH_DESKTOP_UPDATE_CHANNEL: legacy }),
      `native ${legacy} channel validation`, /channel/u);
  }
}

async function loadPolicy(source) {
  const executable = stripTypeScriptTypes(source);
  return import(`data:text/javascript;base64,${Buffer.from(executable).toString('base64')}`);
}

async function verifyStudioUpdateContinuity(source, nativeChannel) {
  const { resolveDesktopDefaultUpdateChannel } = await loadPolicy(source);
  const { selectUpdateChannel } = await loadPolicy(nativeChannel);
  check(typeof resolveDesktopDefaultUpdateChannel === 'function', 'DSH updater does not resolve a packaged Studio default');
  const defaults = resolveWorkflowProductOutputs();
  check(resolveProductInputs().settings.DSH_DESKTOP_UPDATE_CHANNEL === 'stable', 'New Studio installations must follow the stable feed by default');
  check(defaults.channel === 'develop', 'Desktop publication must default to the development feed');
  check(resolveDesktopDefaultUpdateChannel({ dshDesktopAppId: defaults.app_id, dshDesktopUpdateChannel: 'nightly' }) === 'stable',
    'old Studio defaults must migrate to stable');
  const incoming = `${dshPin.version}.20261212.1`;
  const successor = `${dshPin.version}.20261212.2`;
  const { gt } = require('semver');
  for (const previous of ['0.2.2-rc.1.20261211.1', '0.2.3-alpha.3.20261211.1']) {
    check(gt(incoming, previous) && gt(successor, incoming), `Studio updates must advance from ${previous} through ${incoming}`);
  }
  const sha512 = Buffer.alloc(64, 42).toString('base64');
  for (const channel of STUDIO_RELEASE_CHANNELS) {
    // Match the side effect of AppUpdater.channel even without a desktop dependency install.
    const updater = {
      set channel(value) { this.selected = value; this.allowDowngrade = true; },
      get channel() { return this.selected; },
    };
    selectUpdateChannel(updater, channel);
    check(updater.channel === channel, `channel selection did not use ${channel}`);
    check(updater.allowDowngrade === false, `${channel} channel selection allowed downgrades`);
    check(updater.allowPrerelease === true, `${channel} channel selection blocked prereleases`);
    const { app_id: appId, update_origin: origin } = resolveWorkflowProductOutputs({ channel });
    const reader = resolveDesktopDefaultUpdateChannel({ dshDesktopAppId: appId, dshDesktopUpdateChannel: channel });
    check(reader === channel, `a new Studio installation does not follow its packaged update channel ${channel}`);
    check(resolveDesktopDefaultUpdateChannel({ dshDesktopAppId: 'com.deepseek.dsh', dshDesktopUpdateChannel: channel })
      === (channel === 'develop' ? 'develop' : 'stable'), 'the Harness public channel defaults must remain unchanged');
    for (const [target, extension, publish] of [['mac-arm64', 'zip', studioDesktopPublication], ['win-x64', 'exe', studioWindowsPublication]]) {
      for (const version of [incoming, successor]) {
        const url = `deepseek-harness-${version}-${target}.${extension}`;
        const release = publish({ version, sha512, files: [{ url, size: 4096, sha512 }] }, { origin, channel });
        check(release.feedKey === feedObjectKey({ layout: 'studio', channel: reader, target }),
          `Studio ${target} ${version} is missing the ${reader} feed requested by its update client`);
        const { mirrors } = compatMirrorPlan({ version, sourceChannel: channel, target });
        const expected = channel === 'stable' ? ['develop', 'nightly', 'preview'] : [];
        check(mirrors.length === 2 * expected.length && expected.every(lane =>
          ['studio', 'legacy'].every(layout => mirrors.some(row => row.targetChannel === lane && row.targetLayout === layout))),
          `Studio ${target} ${version} violates the ${channel} update policy`);
      }
    }
  }
}

async function verify(checkout) {
  const paths = {
    desktopPackage: join(checkout, 'apps/desktop/package.json'),
    builderConfig: join(checkout, 'apps/desktop/scripts/electron-builder-config.mjs'),
    coordinator: join(checkout, 'apps/desktop/src/update-coordinator.ts'),
    desktopMain: join(checkout, 'apps/desktop/src/main.ts'),
    updateChannel: join(checkout, 'apps/desktop/src/update-channel.ts'),
    nativeChannel: join(checkout, 'apps/desktop/src/updates/electron-updater/channel.ts'),
    updateSettings: join(checkout, 'apps/desktop/src/update-settings.ts'),
    updateSchedule: join(checkout, 'apps/desktop/src/update-schedule.ts'),
    packageMac: join(checkout, 'apps/desktop/scripts/package-macos.ts'),
    macUpdateConfig: join(checkout, 'apps/desktop/scripts/macos-app-update-config.mjs'),
    autoUpdateEnvironment: join(checkout, 'apps/desktop-publisher/src/desktop-auto-update-environment.mjs'),
    publisherRollout: join(checkout, 'apps/desktop-publisher/src/desktop-rollout.ts'),
    releaseEnvironment: join(checkout, 'apps/desktop/scripts/desktop-release-environment.mjs'),
    packageTarget: join(checkout, 'apps/desktop/scripts/package-target.ts'),
    makefile: join(studioRoot, 'Makefile'),
    releaseTool: join(studioRoot, 'scripts/desktop-release.mjs'),
    installTool: join(studioRoot, 'scripts/verify-desktop-installed-update.mjs'),
  };
  const sources = Object.fromEntries(await Promise.all(Object.entries(paths).map(async ([name, path]) => [name, await read(path)])));
  const { desktopPackage, builderConfig, coordinator, desktopMain, updateChannel, nativeChannel, updateSettings, updateSchedule, packageMac,
    macUpdateConfig, autoUpdateEnvironment, publisherRollout, releaseEnvironment, packageTarget, makefile, releaseTool, installTool } = sources;
  const packageJson = JSON.parse(desktopPackage);
  check(packageJson.dependencies?.['electron-updater'], 'DSH Desktop updater dependency is missing');
  check(/differentialPackage\s*:\s*true/u.test(builderConfig), 'electron-builder differentialPackage is not enabled');
  check(!/download\.deepseek\.com/u.test(builderConfig + coordinator + packageTarget + makefile),
    'Studio updater still falls back to the DSH download origin');
  await verifyPublisherEnvironment(autoUpdateEnvironment);
  requireFragments('electron-builder publisher integration', builderConfig, [
    '@deepseek-ai/dsh-desktop-publisher/desktop-auto-update-environment.mjs', 'resolveDesktopAutoUpdateConfig',
  ]);
  check(/setTimeout|intervalMs|check\(/u.test(updateSchedule), 'automatic update checking is missing');
  check(/production[\s\S]*(?:DESKTOP_APP_ID_ENV|DSH_DESKTOP_APP_ID)[\s\S]*com\.kingsoftcloud\.agentkit-studio/u.test(releaseEnvironment),
    'Studio desktop App ID input is missing');
  check(/channel\s*:\s*update\.channel/u.test(builderConfig), 'electron-builder does not publish the selected Studio channel');
  requireFragments('native runtime channel policy', nativeChannel, [
    "channel: 'nightly' | 'stable' | 'develop'", 'updater.channel = channel', 'updater.allowDowngrade = false', 'updater.allowPrerelease = true',
  ]);
  requireFragments('persisted runtime channel settings', updateSettings, [
    'this.file.read()', 'this.file.saveUpdates({ channel, channelUnlocked: unlocked })', 'channel: this.defaultChannel',
    "selected === 'nightly' && !unlocked ? 'stable' : selected ?? this.defaultChannel",
  ]);
  requireFragments('packaged Studio updater startup', desktopMain, [
    'unlock && channelState?.unlocked === false', 'await channelSettings.save(channel, unlocked)',
    'resolveDesktopDefaultUpdateChannel(manifest)', "new DesktopUpdateSettings(app.getPath('userData'), defaultUpdateChannel, studioDesktop)",
  ]);
  await verifyStudioUpdateContinuity(updateChannel, nativeChannel);
  requireFragments('native macOS updater configuration', macUpdateConfig, [
    '@deepseek-ai/dsh-desktop-publisher/desktop-auto-update-environment.mjs', "['nightly', 'stable', 'develop'].includes(provider.channel)",
    'resolveDesktopUpdateChannel', 'app-update.yml', 'writeMacOSAppUpdateConfig',
  ]);
  check(/useMultipleRangeRequest\s*:\s*false/u.test(macUpdateConfig), 'KS3 single byte ranges are not sealed in the macOS updater config');
  requireFragments('staged native publication', publisherRollout, [
    "targetChannel: 'nightly' | 'stable' | 'develop'", 'desktopUpdateMetadataFilename', 'stagingPercentage', 'percentage cannot decrease',
  ]);
  for (const [label, source, patterns] of [
    ['coordinator', coordinator, ['checkForUpdates', 'downloadUpdate', 'quitAndInstall', 'autoDownload = false', 'selectUpdateChannel(this.updater, channel)', 'switchChannel', 'await persist()']],
    ['mac package', packageMac, ['.zip.blockmap']],
    ['desktop package', packageTarget, ['writeReleaseRecord']],
    ['Studio package preflight', makefile, ['desktop-package-preflight', 'DSH_DESKTOP_PLUGIN_INPUTS']],
    ['Studio release publisher', releaseTool, ['ks3-release-store.mjs', 'uploadKs3ReleaseArtifact', 'Range', 'publish']],
    ['Studio installed update qualification', installTool, ['hdiutil', 'codesign', 'spctl', 'real Electron', 'DSH_HOME', 'install-confirmed']],
  ]) requireFragments(label, source, patterns);
  console.log(JSON.stringify({
    dsh: checkout,
    updater: 'electron-updater',
    differentialPackage: true,
    useMultipleRangeRequest: false,
    runtimeChannelSelection: 'persisted-settings',
    stagedRollout: true,
    stableBinaryIsolation: true,
    developBinaryIsolation: true,
    artifacts: ['DMG', 'ZIP', 'ZIP.blockmap', STUDIO_RELEASE_CHANNELS.map(channelMetadataFilename).join('|'),
      STUDIO_RELEASE_CHANNELS.map(windowsChannelMetadataFilename).join('|')],
    legacyFeedObjects: ['latest-mac.yml|preview-mac.yml', 'latest.yml|preview.yml (explicit historical feeds only)'],
    compatibilityMirrors: ['nightly-mac.yml', 'nightly.yml', 'preview-mac.yml', 'preview.yml'],
    productIdentity: 'com.kingsoftcloud.agentkit-studio (release input; local unsigned default is isolated)',
    channels: [...STUDIO_RELEASE_CHANNELS],
    studioPluginInput: 'verified npm tarball',
    status: 'source-inputs-passed',
  }, null, 2));
}

let isGitCheckout = false;
try { await stat(join(dshRoot, '.git')); isGitCheckout = true; } catch { /* fixture or extracted source */ }
if (isGitCheckout) {
  await withDesktopCheckout({
    source: dshRoot,
    output: join(studioRoot, '.artifacts', 'update-verification'),
    patches: patchRoot,
    commit: process.env.DSH_COMMIT || dshPin.commit,
  }, verify);
} else {
  await verify(dshRoot);
}
