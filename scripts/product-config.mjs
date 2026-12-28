/** Public product inputs only. Signing credentials remain in platform-owned dotenv files. */
import product from '../src/product.json' with { type: 'json' };
import legacyWorkflowProduct from '../src/legacy-workflow-product.json' with { type: 'json' };
import { resolveProductCopy } from '../src/product-copy.mjs';
import { AGENTKIT_STUDIO_MARK_SVG } from '../src/brand.js';
import { isReleaseChannel, DEFAULT_PUBLISH_CHANNEL, STUDIO_RELEASE_CHANNELS, assertChannelSupportsVersion } from '../src/desktop-release-channels.mjs';
import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const semver = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const packageName = /^@?[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)?$/;
const invalid = () => { throw new Error('product configuration: invalid public product inputs'); };
function publicOrigin(value) {
  let url;
  try { url = new URL(value); } catch { invalid(); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') invalid();
  return url.origin;
}
function publicPluginIndexUrl(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || !/^https:\/\/[^\s\\]+$/iu.test(value)) invalid();
  const url = URL.parse(value);
  if (!url || url.username || url.password || /[?#]/u.test(url.href)) invalid();
  return url.href;
}
function assetPath(value, directory) {
  if (typeof value !== 'string' || value.includes('\\') || /[\0\r\n]/.test(value) || isAbsolute(value)) invalid();
  const path = resolve(directory, value), child = relative(directory, path);
  if (!child || child === '..' || child.startsWith(`..${sep}`) || isAbsolute(child)) invalid();
  return path;
}
/** Fail before packaging: historical latest clients cannot serve a prerelease build. */
function assertVersionChannelPair(channel, version) {
  try { assertChannelSupportsVersion(channel, version, 'desktop version'); }
  catch (error) { throw new Error(`product configuration: ${error instanceof Error ? error.message : String(error)}`); }
}

export function resolveProductInputs({ target, dshVersion, buildVersion, pluginVersion: requestedPluginVersion, updateOrigin, updateChannel, updateEnvironment, configuration = product, directory = root } = {}) {
  const { brand, desktop, versionSources } = configuration;
  if (configuration.schemaVersion !== 1 || !brand || !desktop || !versionSources) invalid();
  if (![brand.name, brand.shortName].every(value => typeof value === 'string' && /^[A-Za-z0-9 ._-]+$/.test(value))) invalid();
  if (versionSources.plugin !== 'package.json#version' || versionSources.desktop !== 'explicit-build-version-or-dsh-version') invalid();
  if (!/^[A-Za-z][\w-]*(?:\.[A-Za-z][\w-]*)+$/.test(desktop.appId || '')) invalid();
  for (const entries of [desktop.pluginRoots, desktop.defaultBundles]) if (!Array.isArray(entries) || !entries.length || entries.some(value => typeof value !== 'string' || !packageName.test(value)) || new Set(entries).size !== entries.length) invalid();
  const pluginVersion = JSON.parse(readFileSync(resolve(directory, 'package.json'), 'utf8')).version;
  if (requestedPluginVersion !== undefined && requestedPluginVersion !== pluginVersion) invalid();
  const desktopVersion = buildVersion ?? dshVersion;
  if (!semver.test(pluginVersion) || (desktopVersion !== undefined && !semver.test(desktopVersion))) invalid();
  const origin = publicOrigin(updateOrigin ?? desktop.updates?.origin);
  const defaultPluginIndexUrl = publicPluginIndexUrl(desktop.defaultPluginIndexUrl);
  const channel = updateChannel ?? desktop.updates?.channel;
  const environment = updateEnvironment ?? desktop.updates?.environment;
  if (!STUDIO_RELEASE_CHANNELS.includes(channel) || !['production', 'test'].includes(environment)) invalid();
  if (desktopVersion !== undefined) assertVersionChannelPair(channel, desktopVersion);
  const platforms = {};
  for (const platform of ['mac-arm64', 'mac-x64', 'win-x64']) {
    const inputs = desktop.platforms?.[platform];
    if (!inputs) invalid();
    platforms[platform] = { icon: assetPath(inputs.icon, directory), trayIcon: assetPath(inputs.trayIcon, directory) };
  }
  if (target !== undefined && !Object.hasOwn(platforms, target)) invalid();
  return {
    name: brand.name, shortName: brand.shortName, pluginVersion, desktopVersion,
    appId: desktop.appId, platforms, defaultPluginIndexUrl,
    environment: {
      DSH_CLIENT_TITLE: brand.name,
      DSH_CLIENT_LOCALE_OVERRIDES: JSON.stringify(resolveProductCopy(configuration)),
      DSH_CLIENT_BRAND_MARK_URL: `data:image/svg+xml,${encodeURIComponent(AGENTKIT_STUDIO_MARK_SVG.replaceAll(product.brand.name, brand.name))}`,
      DSH_DESKTOP_PLUGIN_ROOTS: desktop.pluginRoots.join(','),
      DSH_DESKTOP_PLUGIN_BUNDLES: desktop.defaultBundles.join(','),
      ...(target === undefined ? {} : { DSH_DESKTOP_PRODUCT_ICON: platforms[target].icon, DSH_DESKTOP_PRODUCT_TRAY_ICON: platforms[target].trayIcon }),
    },
    settings: {
      DSH_DESKTOP_APP_ID: desktop.appId,
      DSH_DESKTOP_AUTO_UPDATE_ENV: environment,
      DSH_DESKTOP_UPDATE_ORIGIN: origin,
      DSH_DESKTOP_MANDATORY_UPDATE_PROD_ORIGIN: origin,
      DSH_DESKTOP_UPDATE_CHANNEL: channel,
    },
  };
}

/** Normalize workflow inputs before signing or publication credentials are loaded. */
export function resolveWorkflowProductOutputs(values = {}, { directory = root, configuration = product } = {}) {
  const dshVersion = JSON.parse(readFileSync(resolve(directory, 'studio.plugin.json'), 'utf8')).requiredDsh;
  const historicalChannel = values.reuseCandidate && isReleaseChannel(values.channel) && !STUDIO_RELEASE_CHANNELS.includes(values.channel)
    ? values.channel : undefined;
  const inputs = resolveProductInputs({ dshVersion, buildVersion: values.buildVersion || undefined,
    updateOrigin: values.updateOrigin || undefined, updateChannel: historicalChannel ? undefined : values.channel || DEFAULT_PUBLISH_CHANNEL, directory, configuration });
  if (historicalChannel) assertVersionChannelPair(historicalChannel, inputs.desktopVersion);
  return {
    name: inputs.name, app_id: inputs.appId, plugin_version: inputs.pluginVersion, build_version: inputs.desktopVersion,
    channel: historicalChannel ?? inputs.settings.DSH_DESKTOP_UPDATE_CHANNEL, update_origin: inputs.settings.DSH_DESKTOP_UPDATE_ORIGIN,
    storage_origin: publicOrigin(values.storageOrigin || inputs.settings.DSH_DESKTOP_UPDATE_ORIGIN),
    update_environment: inputs.settings.DSH_DESKTOP_AUTO_UPDATE_ENV,
    plugin_roots: inputs.environment.DSH_DESKTOP_PLUGIN_ROOTS, plugin_bundles: inputs.environment.DSH_DESKTOP_PLUGIN_BUNDLES,
    windows_icon: configuration.desktop.platforms['win-x64'].icon, windows_tray_icon: configuration.desktop.platforms['win-x64'].trayIcon,
  };
}

/** Read public settings from the qualified App source; legacy candidates require their original explicit release inputs. */
export function resolveWorkflowSourceOutputs(directory, values = {}) {
  const source = resolve(directory);
  const metadata = JSON.parse(readFileSync(resolve(source, 'package.json'), 'utf8'));
  if (metadata.name !== JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).name) invalid();
  let configuration, hasConfiguration = true;
  try { configuration = JSON.parse(readFileSync(resolve(source, 'src/product.json'), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; hasConfiguration = false; }
  if (hasConfiguration) {
    if (!configuration || typeof configuration !== 'object' || Array.isArray(configuration)) invalid();
    return { ...resolveWorkflowProductOutputs(values, { directory: source, configuration }), product_definition: 'source' };
  }
  if (!legacyWorkflowProduct.supportedPluginVersions.includes(metadata.version) || !values.buildVersion || !values.channel || !values.updateOrigin) {
    throw new Error('Legacy App sources require a supported plugin version and explicit build version, channel and update origin');
  }
  if (!semver.test(values.buildVersion) || !isReleaseChannel(values.channel)) invalid();
  assertVersionChannelPair(values.channel, values.buildVersion);
  const origin = publicOrigin(values.updateOrigin);
  return {
    name: legacyWorkflowProduct.name, app_id: legacyWorkflowProduct.appId, plugin_version: metadata.version,
    build_version: values.buildVersion, channel: values.channel, update_origin: origin,
    storage_origin: publicOrigin(values.storageOrigin || origin), update_environment: legacyWorkflowProduct.updateEnvironment,
    plugin_roots: legacyWorkflowProduct.pluginRoots.join(','), plugin_bundles: legacyWorkflowProduct.defaultBundles.join(','),
    windows_icon: legacyWorkflowProduct.windowsIcon, windows_tray_icon: legacyWorkflowProduct.windowsTrayIcon,
    product_definition: 'legacy-workflow-v1',
  };
}

/** Read the DSH packaging inputs from the exact qualified Studio source. */
export function resolveWorkflowDshOutputs(directory, { expectedRef, expectedCommit, reuseCandidate = false } = {}) {
  let pin;
  try {
    pin = JSON.parse(readFileSync(resolve(directory, 'dsh-pin.json'), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT' || !reuseCandidate) throw error;
    // Historical signed candidates can predate dsh-pin.json. Reuse can
    // describe their original source without defining a new packaging pin.
    if (!expectedRef && !expectedCommit) return {};
    if (typeof expectedRef !== 'string' || !/^[a-z0-9][a-z0-9._/-]*$/iu.test(expectedRef)
      || typeof expectedCommit !== 'string' || !/^[a-f0-9]{40}$/u.test(expectedCommit)) {
      throw new Error('Historical candidate DSH ref and commit must be supplied together');
    }
    return { dsh_ref: expectedRef, dsh_commit: expectedCommit };
  }
  const requiredDsh = JSON.parse(readFileSync(resolve(directory, 'studio.plugin.json'), 'utf8')).requiredDsh;
  if (pin?.schemaVersion !== 1 || !semver.test(pin.version ?? '') || pin.version !== requiredDsh
    || !/^[a-f0-9]{40}$/u.test(pin.commit ?? '') || pin.baseCommit !== pin.commit
    || pin.ref !== `dsh-v${pin.version}` || pin.patchDirectory !== `patches/${pin.ref}`) {
    throw new Error('Qualified Studio source has an invalid DSH pin');
  }
  if ((expectedRef && ![pin.ref, `refs/tags/${pin.ref}`, pin.commit].includes(expectedRef))
    || (expectedCommit && expectedCommit !== pin.commit)) {
    throw new Error('Requested DSH ref or commit disagrees with the qualified Studio source pin');
  }
  return { dsh_ref: pin.ref, dsh_commit: pin.commit, dsh_version: pin.version, dsh_patches: pin.patchDirectory };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (['github-outputs', 'github-dsh-outputs'].includes(process.argv[2])) {
    const directory = process.argv[3] || root;
    const reuseCandidate = process.env.STUDIO_REUSE_CANDIDATE === 'true';
    const outputs = process.argv[2] === 'github-dsh-outputs'
      ? resolveWorkflowDshOutputs(directory, { expectedRef: process.env.STUDIO_EXPECTED_DSH_REF, expectedCommit: process.env.STUDIO_EXPECTED_DSH_COMMIT, reuseCandidate })
      : resolveWorkflowSourceOutputs(directory, { buildVersion: process.env.STUDIO_PRODUCT_BUILD_VERSION,
        updateOrigin: process.env.STUDIO_PRODUCT_UPDATE_ORIGIN, storageOrigin: process.env.STUDIO_PRODUCT_STORAGE_ORIGIN,
        channel: process.env.STUDIO_PRODUCT_CHANNEL, reuseCandidate });
    if (Object.values(outputs).some(value => typeof value !== 'string' || /[\0\r\n]/.test(value))) invalid();
    console.log(Object.entries(outputs).map(([name, value]) => `${name}=${value}`).join('\n'));
  } else {
  const inputs = resolveProductInputs();
  const key = process.argv[2];
  const values = { name: inputs.name, 'app-id': inputs.appId, 'update-env': inputs.settings.DSH_DESKTOP_AUTO_UPDATE_ENV,
    channel: inputs.settings.DSH_DESKTOP_UPDATE_CHANNEL, roots: inputs.environment.DSH_DESKTOP_PLUGIN_ROOTS,
    bundles: inputs.environment.DSH_DESKTOP_PLUGIN_BUNDLES, icon: inputs.platforms['mac-arm64'].icon, tray: inputs.platforms['mac-arm64'].trayIcon };
  if (!Object.hasOwn(values, key)) throw new Error('usage: product-config.mjs <name|app-id|update-env|channel|roots|bundles|icon|tray>');
  console.log(values[key]);
  }
}
