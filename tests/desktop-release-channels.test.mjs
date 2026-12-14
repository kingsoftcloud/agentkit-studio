import test from 'node:test'
import assert from 'node:assert/strict'
import { assertReleaseChannel, channelMetadataFilename, DEFAULT_RELEASE_CHANNEL, isNativeReleaseChannel, isReleaseChannel,
  LEGACY_RELEASE_CHANNELS, NATIVE_RELEASE_CHANNELS, RELEASE_CHANNELS, windowsChannelMetadataFilename } from '../src/desktop-release-channels.mjs'

test('the DSH-native lanes lead the channels the release tools understand', () => {
  assert.deepEqual([...NATIVE_RELEASE_CHANNELS], ['nightly', 'stable', 'develop'])
  assert.deepEqual([...LEGACY_RELEASE_CHANNELS], ['latest', 'preview'])
  assert.deepEqual([...RELEASE_CHANNELS], ['nightly', 'stable', 'develop', 'latest', 'preview'])
  assert.equal(DEFAULT_RELEASE_CHANNEL, 'nightly')
})

test('channel metadata filenames preserve native and historical feed objects', () => {
  assert.equal(channelMetadataFilename('nightly'), 'nightly-mac.yml')
  assert.equal(channelMetadataFilename('stable'), 'stable-mac.yml')
  assert.equal(channelMetadataFilename('develop'), 'develop-mac.yml')
  assert.equal(channelMetadataFilename('latest'), 'latest-mac.yml')
  assert.equal(channelMetadataFilename('preview'), 'preview-mac.yml')
  assert.equal(windowsChannelMetadataFilename('nightly'), 'nightly.yml')
  assert.equal(windowsChannelMetadataFilename('stable'), 'stable.yml')
  assert.equal(windowsChannelMetadataFilename('develop'), 'develop.yml')
  assert.equal(windowsChannelMetadataFilename('latest'), 'latest.yml')
  assert.equal(windowsChannelMetadataFilename('preview'), 'preview.yml')
})

test('one channel selector accepts exactly the five lanes and normalises whitespace', () => {
  for (const channel of ['nightly', 'stable', 'develop', 'latest', 'preview']) {
    assert.equal(assertReleaseChannel(channel), channel)
    assert.equal(assertReleaseChannel(` ${channel} `), channel)
    assert.equal(isReleaseChannel(channel), true)
    assert.equal(isNativeReleaseChannel(channel), channel === 'nightly' || channel === 'stable' || channel === 'develop')
  }
  for (const channel of ['beta', 'canary', 'LATEST', 'latest beta']) {
    assert.throws(() => assertReleaseChannel(channel), /channel must be one of nightly, stable, develop, latest, preview/, channel)
    assert.equal(isReleaseChannel(channel), false)
  }
  for (const channel of ['', '   ', undefined, null, 7]) {
    assert.throws(() => assertReleaseChannel(channel), /channel is required/, String(channel))
    assert.equal(isReleaseChannel(channel), false)
  }
})

test('callers can label the rejected input so operators see which flag failed', () => {
  assert.throws(() => assertReleaseChannel('beta', '--from-channel'), /--from-channel must be one of nightly, stable, develop, latest, preview/)
})
