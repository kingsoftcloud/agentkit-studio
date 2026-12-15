import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import product from '../src/product.json' with { type: 'json' };
import { resolveProductInputs, resolveWorkflowProductOutputs } from '../scripts/product-config.mjs';
import { dshPin } from '../scripts/dsh-pin.mjs';
import { selectQualificationChannel } from '../scripts/installed-update-successor.mjs';

const run = promisify(execFile);

test('installed update qualification switches both ways and stops if the updater failed to switch', async () => {
  let channel = 'nightly';
  const requests = [];
  const updates = { channels: {
    get: async () => ({ channel }),
    set: async value => {
      requests.push(value);
      channel = value;
      return { kind: 'applied', state: { channel } };
    },
  } };
  for (const target of ['stable', 'stable', 'develop', 'stable']) await selectQualificationChannel(target, updates);
  assert.deepEqual(requests, ['stable', 'develop', 'stable']);
  updates.channels.set = async () => ({ kind: 'failed', reason: 'apply', state: { channel } });
  await assert.rejects(selectQualificationChannel('develop', updates), /could not select develop/);
  await assert.rejects(selectQualificationChannel('develop', {}), /cannot switch/);
  await selectQualificationChannel('stable', {});
});
const root = fileURLToPath(new URL('..', import.meta.url));

async function fixture(t, { fallback = false, allowPrerelease = true, stableBinaryIsolation = true, developBinaryIsolation = true, stagedRollout = true, studioDefaultChannel = true } = {}) {
  const dsh = await mkdtemp(join(tmpdir(), 'studio-desktop-contract-'));
  t.after(() => rm(dsh, { recursive: true, force: true }));
  await mkdir(join(dsh, 'apps/desktop/scripts'), { recursive: true });
  await mkdir(join(dsh, 'apps/desktop/src/updates/electron-updater'), { recursive: true });
  await mkdir(join(dsh, 'apps/desktop-publisher/src'), { recursive: true });
  const isolatedChannels = [stableBinaryIsolation && 'stable', developBinaryIsolation && 'develop'].filter(Boolean);
  const files = {
    'apps/desktop/package.json': JSON.stringify({ dependencies: { 'electron-updater': '6.8.9' } }),
    'apps/desktop/scripts/electron-builder-config.mjs': `
      import { resolveDesktopAutoUpdateConfig } from '@deepseek-ai/dsh-desktop-publisher/desktop-auto-update-environment.mjs'
      differentialPackage: true; publish: [{ channel: update.channel }]; appId = 'com.kingsoftcloud.agentkit-studio'
      resolveDesktopAutoUpdateConfig(env, platform, arch)
    `,
    'apps/desktop/src/update-coordinator.ts': `
      checkForUpdates downloadUpdate quitAndInstall autoDownload = false
      selectUpdateChannel(this.updater, channel)
      switchChannel(channel, persist) { await persist() }
    `,
    'apps/desktop/src/updates/electron-updater/channel.ts': `
      export function selectUpdateChannel(updater, channel: 'nightly' | 'stable' | 'develop'): void {
        updater.channel = channel
        updater.allowDowngrade = false
        updater.allowPrerelease = ${allowPrerelease}
      }
    `,
    'apps/desktop/src/update-settings.ts': `
      const result = await this.file.read()
      return { kind: 'ready', channel: this.defaultChannel }
      const channel = selected === 'nightly' && !unlocked ? 'stable' : selected ?? this.defaultChannel
      this.file.saveUpdates({ channel, channelUnlocked: unlocked })
    `,
    'apps/desktop/src/main.ts': `
      const defaultUpdateChannel = resolveDesktopDefaultUpdateChannel(manifest)
      updates.switchChannel(channel, async () => { await channelSettings.save(channel, unlocked) }, () => unlock && channelState?.unlocked === false)
      const channelSettings = new DesktopUpdateSettings(app.getPath('userData'), defaultUpdateChannel)
    `,
    'apps/desktop/src/update-channel.ts': `
      export function resolveDesktopDefaultUpdateChannel(manifest: Record<string, unknown>) {
        if (manifest.dshDesktopUpdateChannel === 'develop') return 'develop'
        return ${studioDefaultChannel} && manifest.dshDesktopAppId === 'com.kingsoftcloud.agentkit-studio'
          ? manifest.dshDesktopUpdateChannel : 'stable'
      }
    `,
    'apps/desktop/src/update-schedule.ts': 'intervalMs setTimeout check()',
    'apps/desktop/scripts/package-macos.ts': '.zip.blockmap',
    'apps/desktop/scripts/macos-app-update-config.mjs': `
      import { resolveDesktopUpdateChannel } from '@deepseek-ai/dsh-desktop-publisher/desktop-auto-update-environment.mjs'
      app-update.yml writeMacOSAppUpdateConfig
      ['nightly', 'stable', 'develop'].includes(provider.channel)
      resolveDesktopUpdateChannel({ DSH_DESKTOP_UPDATE_CHANNEL: provider.channel })
      useMultipleRangeRequest: false
    `,
    'apps/desktop-publisher/src/desktop-auto-update-environment.mjs': `
      import { valid } from 'semver'
      const fallbackOrigin = ${fallback ? "'https://download.deepseek.com'" : 'undefined'}
      export function resolveDesktopUpdateChannel(env) {
        const channel = env.DSH_DESKTOP_UPDATE_CHANNEL || 'stable'
        if (channel !== 'nightly' && channel !== 'stable' && channel !== 'develop') throw new Error('desktop auto-update: invalid update channel')
        return channel
      }
      function origin(env) {
        const value = env.DSH_DESKTOP_UPDATE_ORIGIN || fallbackOrigin
        if (!value) throw new Error('desktop auto-update: DSH_DESKTOP_UPDATE_ORIGIN is required')
        const parsed = new URL(value)
        if (parsed.protocol !== 'https:' || parsed.pathname !== '/') throw new Error('DSH_DESKTOP_UPDATE_ORIGIN must be an HTTPS origin')
        return parsed.origin
      }
      export function resolveDesktopAutoUpdateConfig(env, platform, arch) {
        const channel = resolveDesktopUpdateChannel(env)
        const target = platform === 'darwin' ? 'mac-' + arch : 'win-' + arch
        const publicOrigin = origin(env)
        return {
          channel,
          origin: publicOrigin,
          publicUrl: publicOrigin + '/studio/feeds/' + target + '/',
          binaryKeyPrefix: 'studio/bin/' + target + (${JSON.stringify(isolatedChannels)}.includes(channel) ? '/' + channel : ''),
        }
      }
      export function desktopUpdateMetadataFilename(version, platform, channel = 'stable') {
        if (valid(version) === null) throw new Error('invalid Desktop version')
        resolveDesktopUpdateChannel({ DSH_DESKTOP_UPDATE_CHANNEL: channel })
        return channel + (platform === 'darwin' ? '-mac' : '') + '.yml'
      }
    `,
    'apps/desktop-publisher/src/desktop-rollout.ts': `
      targetChannel: 'nightly' | 'stable' | 'develop'
      desktopUpdateMetadataFilename(source.version, platform, source.channel)
      ${stagedRollout ? 'stagingPercentage percentage cannot decrease' : ''}
    `,
    'apps/desktop/scripts/desktop-release-environment.mjs': 'production DSH_DESKTOP_APP_ID com.kingsoftcloud.agentkit-studio',
    'apps/desktop/scripts/package-target.ts': 'writeReleaseRecord com.kingsoftcloud.agentkit-studio',
  };
  for (const [name, contents] of Object.entries(files)) await writeFile(join(dsh, name), contents);
  return dsh;
}

test('desktop update contract accepts 0.3 native channels and a configured Studio origin', async t => {
  const dsh = await fixture(t);
  const result = await run(process.execPath, ['scripts/verify-desktop-update-inputs.mjs'], {
    cwd: root, env: { ...process.env, AGENTKIT_DSH_ROOT: dsh },
  });
  const report = JSON.parse(result.stdout);
  assert.equal(report.status, 'source-inputs-passed');
  assert.equal(report.runtimeChannelSelection, 'persisted-settings');
  assert.equal(report.stagedRollout, true);
  assert.equal(report.stableBinaryIsolation, true);
  assert.equal(report.developBinaryIsolation, true);
  assert.deepEqual(report.channels, ['nightly', 'stable', 'develop', 'latest', 'preview']);
  assert.ok(report.artifacts.includes('nightly-mac.yml|stable-mac.yml|develop-mac.yml'));
  assert.ok(report.artifacts.includes('nightly.yml|stable.yml|develop.yml'));
  assert.ok(report.legacyFeedObjects.includes('latest-mac.yml|preview-mac.yml'));
  assert.deepEqual(report.compatibilityMirrors, ['nightly-mac.yml', 'nightly.yml', 'preview-mac.yml', 'preview.yml']);
});

test('desktop update contract rejects the DSH production download fallback', async t => {
  const dsh = await fixture(t, { fallback: true });
  await assert.rejects(run(process.execPath, ['scripts/verify-desktop-update-inputs.mjs'], {
    cwd: root, env: { ...process.env, AGENTKIT_DSH_ROOT: dsh },
  }), /DSH download origin/);
});

test('desktop update contract requires prerelease support on all native runtime channels', async t => {
  const dsh = await fixture(t, { allowPrerelease: false });
  await assert.rejects(run(process.execPath, ['scripts/verify-desktop-update-inputs.mjs'], {
    cwd: root, env: { ...process.env, AGENTKIT_DSH_ROOT: dsh },
  }), /native runtime channel policy.*allowPrerelease = true/);
});

test('desktop update contract catches a channel assignment that re-enables downgrades', async t => {
  const dsh = await fixture(t);
  const file = join(dsh, 'apps/desktop/src/updates/electron-updater/channel.ts');
  const source = await readFile(file, 'utf8');
  await writeFile(file, source.replace(/updater.channel = channel\s+updater.allowDowngrade = false/u,
    'updater.allowDowngrade = false\n        updater.channel = channel'));
  await assert.rejects(run(process.execPath, ['scripts/verify-desktop-update-inputs.mjs'], {
    cwd: root, env: { ...process.env, AGENTKIT_DSH_ROOT: dsh },
  }), /channel selection allowed downgrades/);
});

test('desktop update contract requires stable binary isolation', async t => {
  const dsh = await fixture(t, { stableBinaryIsolation: false });
  await assert.rejects(run(process.execPath, ['scripts/verify-desktop-update-inputs.mjs'], {
    cwd: root, env: { ...process.env, AGENTKIT_DSH_ROOT: dsh },
  }), /isolated stable binary prefix/);
});

test('desktop update contract rejects a develop build that would share the nightly binary path', async t => {
  const dsh = await fixture(t, { developBinaryIsolation: false });
  await assert.rejects(run(process.execPath, ['scripts/verify-desktop-update-inputs.mjs'], {
    cwd: root, env: { ...process.env, AGENTKIT_DSH_ROOT: dsh },
  }), /isolated develop binary prefix/);
});

test('desktop update contract requires staged native rollout', async t => {
  const dsh = await fixture(t, { stagedRollout: false });
  await assert.rejects(run(process.execPath, ['scripts/verify-desktop-update-inputs.mjs'], {
    cwd: root, env: { ...process.env, AGENTKIT_DSH_ROOT: dsh },
  }), /staged native publication.*stagingPercentage/);
});

test('desktop update contract rejects a Studio startup channel without its successor feed', async t => {
  const dsh = await fixture(t, { studioDefaultChannel: false });
  await assert.rejects(run(process.execPath, ['scripts/verify-desktop-update-inputs.mjs'], {
    cwd: root, env: { ...process.env, AGENTKIT_DSH_ROOT: dsh },
  }), /new Studio installation does not follow its packaged update channel/);
});

test('the product definition defaults to stable while native stable accepts the pinned prerelease', () => {
  assert.equal(product.desktop.updates.channel, 'stable');
  const outputs = resolveWorkflowProductOutputs({});
  assert.equal(outputs.channel, 'stable');
  assert.equal(outputs.build_version, dshPin.version, 'an omitted build version falls back to the pinned DSH version');
  assert.equal(resolveWorkflowProductOutputs({ channel: 'nightly', buildVersion: '0.2.2-rc.1.20261109.1' }).channel, 'nightly');
  assert.equal(resolveWorkflowProductOutputs({ channel: 'stable', buildVersion: '0.2.2-rc.1.20261109.1' }).channel, 'stable');
  assert.equal(resolveWorkflowProductOutputs({ channel: 'develop' }).channel, 'develop');
});

test('historical channels never become native packaging settings', () => {
  for (const channel of ['latest', 'preview']) {
    assert.throws(() => resolveProductInputs({ buildVersion: '1.2.3', updateChannel: channel }), /invalid public/);
    assert.throws(() => resolveWorkflowProductOutputs({ channel, buildVersion: '0.2.2-rc.1.20261109.1' }), /invalid public/);
  }
  assert.equal(resolveWorkflowProductOutputs({ channel: 'preview', reuseCandidate: true, buildVersion: '0.2.2-rc.1.20261109.1' }).channel, 'preview');
  assert.throws(() => resolveWorkflowProductOutputs({ channel: 'latest', reuseCandidate: true, buildVersion: '0.2.2-rc.1.20261109.1' }), /requires a stable three-segment version/);
  for (const channel of ['nightly', 'stable', 'develop']) {
    assert.equal(resolveProductInputs({ buildVersion: '1.2.3-rc.1', updateChannel: channel }).settings.DSH_DESKTOP_UPDATE_CHANNEL, channel);
    assert.equal(resolveProductInputs({ buildVersion: '1.2.3', updateChannel: channel }).settings.DSH_DESKTOP_UPDATE_CHANNEL, channel);
  }
});
