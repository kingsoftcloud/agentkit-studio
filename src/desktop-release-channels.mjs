/** Update channels shared by the Studio release tools and the DSH updater.
 *
 * DSH 0.4.0-rc.1 native runtime channels are `nightly`, `stable` and `develop`.
 * The packaging channel selects the publication feed and the initial channel
 * for Studio installations without a saved choice. All native channels accept
 * prereleases and explicitly disable downgrade.
 *
 * `latest` and `preview` remain parseable for historical feeds, candidates and
 * release records. Existing `latest` clients use a legacy stable-only feed and
 * still reject prereleases. `preview` remains the compatibility mirror for
 * historical nightly clients; native `stable` must not inherit `latest`'s old
 * prerelease restriction.
 */

/** Only these channels can be selected for a new Studio package or publication. */
export const STUDIO_RELEASE_CHANNELS = Object.freeze(['stable', 'develop']);

export function assertStudioReleaseChannel(value, label = 'channel') {
  if (!STUDIO_RELEASE_CHANNELS.includes(value)) throw new Error(`${label} must be one of ${STUDIO_RELEASE_CHANNELS.join(', ')}`);
  return value;
}

/** Native runtime channels supported by DSH 0.4.0-rc.1. */
export const NATIVE_RELEASE_CHANNELS = Object.freeze(['nightly', ...STUDIO_RELEASE_CHANNELS]);

/** Historical feed and candidate channels retained for backward compatibility. */
export const LEGACY_RELEASE_CHANNELS = Object.freeze(['latest', 'preview']);

/** Every channel the release tools can parse, verify or publish. */
export const RELEASE_CHANNELS = Object.freeze([...NATIVE_RELEASE_CHANNELS, ...LEGACY_RELEASE_CHANNELS]);

/**
 * Historical channels whose installed clients refuse prerelease versions.
 *
 * Only legacy `latest` is stable-only. All native channels and the legacy
 * `preview` compatibility mirror accept prerelease builds.
 */
export const STABLE_ONLY_RELEASE_CHANNELS = Object.freeze(['latest']);

/** Old Studio packages continue to read these feeds on the stable cadence. */
export const COMPATIBILITY_RELEASE_CHANNELS = Object.freeze(['nightly', 'preview']);

/** Feed targets (electron-builder platform directories) the tools publish. */
export const RELEASE_FEED_TARGETS = Object.freeze(['mac-arm64', 'win-x64']);

/** New installations follow stable until the user opts into development builds. */
export const DEFAULT_RELEASE_CHANNEL = 'stable';

/** Operator defaults must not inherit the installed client's channel. */
export const DEFAULT_PUBLISH_CHANNEL = 'develop';

/** True for DSH's native runtime channels. */
export function isNativeReleaseChannel(value) {
  return NATIVE_RELEASE_CHANNELS.includes(value);
}

/** True when the value names any channel these tools understand. */
export function isReleaseChannel(value) {
  return typeof value === 'string' && RELEASE_CHANNELS.includes(value);
}

/** True for the compatibility lanes that follow stable. */
export function isCompatibilityReleaseChannel(value) {
  return typeof value === 'string' && COMPATIBILITY_RELEASE_CHANNELS.includes(value.trim());
}

/** Validate one channel name and return it normalized for use in object keys. */
export function assertReleaseChannel(value, label = 'channel') {
  const selected = typeof value === 'string' ? value.trim() : '';
  if (!selected) throw new Error(`${label} is required`);
  if (!isReleaseChannel(selected)) {
    throw new Error(`${label} must be one of ${RELEASE_CHANNELS.join(', ')}`);
  }
  return selected;
}

/**
 * Parse a comma-separated channel list (for example `--compat-channels`).
 * Order is preserved and duplicates are removed.
 */
export function parseReleaseChannelList(value, label = 'channels') {
  const selected = typeof value === 'string' ? value.trim() : '';
  if (!selected) throw new Error(`${label} is required`);
  return [...new Set(selected.split(',').map(part => assertReleaseChannel(part, label)))];
}

/**
 * True when the version is a plain `x.y.z` release.
 *
 * The historical latest lane rejects a prerelease suffix, and electron-updater only
 * compares three-segment semantic versions. Studio's `<dsh version>.<date>.<n>`
 * naming yields `x.y.z` only when the build is deliberately versioned as a GA
 * release without the date suffix.
 */
export function isStableDesktopVersion(value) {
  return typeof value === 'string' && /^[0-9]+\.[0-9]+\.[0-9]+$/u.test(value.trim());
}

/**
 * Fail fast when a channel cannot serve a version.
 *
 * Legacy `latest` only accepts a plain three-segment version because its
 * installed clients reject prerelease feeds. All native channels and the
 * historical `preview` mirror accept prerelease builds.
 */
export function assertChannelSupportsVersion(channel, version, label = 'version') {
  const lane = assertReleaseChannel(channel);
  const selected = typeof version === 'string' ? version.trim() : '';
  if (!selected) throw new Error(`${label} is required`);
  if (STABLE_ONLY_RELEASE_CHANNELS.includes(lane) && !isStableDesktopVersion(selected)) {
    throw new Error(`${lane} channel requires a stable three-segment version without a prerelease, but ${label} is ${selected}`);
  }
  return selected;
}

/** electron-builder emits one channel metadata file per channel and platform. */
export function channelMetadataFilename(channel) {
  return `${assertReleaseChannel(channel)}-mac.yml`;
}

/** Windows keeps the platform-neutral channel metadata name. */
export function windowsChannelMetadataFilename(channel) {
  return `${assertReleaseChannel(channel)}.yml`;
}
