/** Resolve Studio's own immutable image releases from the existing Server metadata API. */
import { createHash } from 'node:crypto';
import { containerStorageCapability } from './deployment-storage.mjs';
import { studioVersions } from './studio-version.mjs';
import { isStudioRuntimeType } from './runtime-contract.mjs';
import { DSH_MANIFEST_FORMAT } from './managed-runtime-manifest.mjs';

export const STUDIO_IMAGE_CONFIG_KEY = 'studio.runtime.images.v1';
const FORMAT = 'agentkit.runtime-images/v1';
const VERSION = /^\d+\.\d+\.\d+$/;
const ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/;
const IMAGE = /^(hub(?:-vpc)?(?:-[a-z0-9-]+)?\.kce\.ksyun\.com)\/([a-z0-9][a-z0-9_-]*)\/([a-z0-9][a-z0-9_.-]*)@sha256:([a-f0-9]{64})$/;
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const object = value => value && typeof value === 'object' && !Array.isArray(value);
// Shape errors are catalog corruption, but an unknown capability name is a
// forward-compatibility signal from a newer image: it must only retire that
// release for this client, never the whole catalog other clients can still use.
const capabilityList = value => value === undefined
  || (Array.isArray(value) && value.every(item => typeof item === 'string') && new Set(value).size === value.length);
const supportedVersion = (current, minimum) => {
  const left = current.split('.').map(Number), right = minimum.split('.').map(Number);
  for (let index = 0; index < 3; index++) { if (left[index] !== right[index]) return left[index] > right[index]; }
  return true;
};

export function parseStudioImageCatalog(data, { runtime, clientVersion = '0.0.1', releaseId } = {}) {
  if (!isStudioRuntimeType(runtime) || !VERSION.test(clientVersion)) fail('DEPLOYMENT_RUNTIME_UNSUPPORTED', '部署运行时或 Studio 版本无效');
  if (!object(data) || data.Product !== 'agentkit-studio' || data.ClientType !== 'studio'
    || !ID.test(data.Environment || '') || !ID.test(data.Region || '')) {
    fail('DEPLOYMENT_CATALOG_INVALID', '云端镜像目录的产品、环境或区域不匹配');
  }
  const raw = data.Configs?.[STUDIO_IMAGE_CONFIG_KEY];
  if (!raw) fail('DEPLOYMENT_CATALOG_MISSING', `${data.Environment === 'online' ? '线上' : data.Environment === 'pre-online' ? '预发' : data.Environment}环境（${data.Region}）尚未发布 Studio 运行镜像。请在设置中核对云端环境，或由管理员发布该环境的镜像目录。`);
  if (!object(raw) || raw.format !== FORMAT || !Array.isArray(raw.releases) || raw.releases.length > 100) {
    fail('DEPLOYMENT_CATALOG_INVALID', 'Studio 镜像目录格式或目标环境无效');
  }
  // A catalogue copied from another environment keeps that environment
  // inside its JSON. Report the mismatched scope instead of a generic
  // format error so the operator knows which field needs repair.
  if (raw.environment !== data.Environment) {
    fail('SCOPE_ENVIRONMENT_MISMATCH', `Studio 镜像目录的环境（${raw.environment || '未声明'}）与服务端环境（${data.Environment}）不一致；请由管理员按环境重新发布该目录，或修复目录内层 environment`);
  }
  if (raw.region !== data.Region) {
    fail('SCOPE_REGION_MISMATCH', `Studio 镜像目录的区域（${raw.region || '未声明'}）与服务端区域（${data.Region}）不一致；请由管理员按区域重新发布该目录，或修复目录内层 region`);
  }
  const releases = [], ids = new Set(), incompatible = new Map(), retired = new Map(), outdated = new Map();
  for (const item of raw.releases) {
    const identity = object(item) && typeof item.id === 'string' && ID.test(item.id) ? item.id : null;
    if (!identity || ids.has(identity)) fail('DEPLOYMENT_CATALOG_INVALID', 'Studio 镜像版本标识无效或重复');
    ids.add(identity);
    const image = typeof item?.image === 'string' && IMAGE.exec(item.image);
    if (!image
      || !capabilityList(item.capabilities)
      || (item.runtimeIdentity !== undefined && typeof item.runtimeIdentity !== 'boolean')
      || typeof item.enabled !== 'boolean' || !['preview', 'stable'].includes(item.channel)
      || !Array.isArray(item.runtimes) || !item.runtimes.length || new Set(item.runtimes).size !== item.runtimes.length
      || item.runtimes.some(value => !isStudioRuntimeType(value))
      || (item.runtimes.includes('ksxc') ? item.runtimes.length !== 1 || item.bundleFormat !== 'agentengine.dsh-manifest/v1'
        : item.bundleFormat !== 'agentkit.portable-bundle/v1')
      || !VERSION.test(item.minimumStudioVersion || '') || !Number.isInteger(item.port) || item.port !== 8080 || item.platform !== 'linux/amd64'
      || !ID.test(item.version || '') || typeof item.label !== 'string' || !item.label.trim() || item.label.length > 120
      || !Array.isArray(item.notices) || item.notices.some(value => typeof value !== 'string' || value.length > 300)) {
      // An unrelated, incomplete release must not block an explicitly pinned
      // update. Full listings, defaults and the requested image stay strict.
      if (releaseId && identity !== releaseId && identity !== raw.defaultReleaseId) continue;
      fail('DEPLOYMENT_CATALOG_INVALID', `Studio 镜像版本 ${identity} 缺少有效摘要、兼容范围或发布信息`);
    }
    // Preview releases are never promoted through a production scope. Retire the
    // offending entry instead of the whole catalog: a mis-scoped copy of the
    // pre-online history must never disable every deployment in an environment,
    // and the retired id stays unreachable as a default or an explicit choice.
    if (item.enabled && item.channel === 'preview' && raw.environment !== 'pre-online') {
      retired.set(item.id, 'preview-outside-pre-online'); continue;
    }
    // Capability labels are opaque to Studio. Product plugins interpret their
    // own optional capabilities after selecting a DSH-compatible runtime image.
    if (!item.enabled || !item.runtimes.includes(runtime)) continue;
    // Keep the reason a release was filtered so a stored default can report
    // "update Studio" instead of the unactionable "no image available".
    if (!supportedVersion(clientVersion, item.minimumStudioVersion)) { outdated.set(item.id, item.minimumStudioVersion); continue; }
    releases.push({ id: item.id, label: item.label, channel: item.channel, image: item.image, version: item.version,
      runtimeIdentity: item.runtimeIdentity === true, capabilities: [...(item.capabilities || [])], digest: `sha256:${image[4]}`, registry: image[1], namespace: image[2], repository: image[3], port: item.port, platform: item.platform,
      runtimes: [...item.runtimes], bundleFormat: item.bundleFormat, minimumStudioVersion: item.minimumStudioVersion,
      notices: [...item.notices] });
  }
  if (raw.defaultReleaseId !== null && !ID.test(raw.defaultReleaseId || '')) fail('DEPLOYMENT_CATALOG_INVALID', '镜像目录默认版本无效');
  if (raw.defaultReleaseId && !ids.has(raw.defaultReleaseId)) fail('DEPLOYMENT_CATALOG_INVALID', '镜像目录默认版本不存在');
  const configuredDefaultReleaseId = raw.defaultReleaseId ?? null;
  let defaultReleaseId = releases.some(item => item.id === configuredDefaultReleaseId) ? configuredDefaultReleaseId : null;
  if (runtime === 'ksxc' && !defaultReleaseId && releases.length === 1) defaultReleaseId = releases[0].id;
  let fallback = null;
  // Only a release this build cannot use for a scope reason may fall back to
  // another one: the publisher did not disable or remove it on purpose. A
  // disabled or removed default, or a default filtered out by the installed
  // Studio version, keeps the previous fail-closed behavior below.
  if (!defaultReleaseId && configuredDefaultReleaseId && incompatible.has(configuredDefaultReleaseId) && releases.length) {
    const compatible = releases[releases.length - 1];
    compatible.notices.push('当前 Studio 版本暂不支持云端最新镜像能力，已自动选择兼容的镜像版本；升级 Studio 后可部署最新镜像');
    defaultReleaseId = compatible.id;
    fallback = { configured: configuredDefaultReleaseId, id: compatible.id, capabilities: [...incompatible.get(configuredDefaultReleaseId)] };
  }
  if (!defaultReleaseId && configuredDefaultReleaseId && retired.has(configuredDefaultReleaseId) && releases.length) {
    const usable = releases[releases.length - 1];
    usable.notices.push('云端推荐镜像是预发候选，不能用于当前环境，已自动选择已发布的镜像版本');
    defaultReleaseId = usable.id;
    fallback = { configured: configuredDefaultReleaseId, id: usable.id, retired: retired.get(configuredDefaultReleaseId) };
  }
  const containerStorage = containerStorageCapability(data);
  return { format: FORMAT, environment: raw.environment, region: raw.region, runtime, defaultReleaseId,
    configuredDefaultReleaseId, defaultReleaseFallback: fallback,
    incompatibleReleases: [...incompatible].map(([id, capabilities]) => ({ id, capabilities })),
    outdatedReleases: [...outdated].map(([id, minimumStudioVersion]) => ({ id, minimumStudioVersion })),
    retiredReleases: [...retired].map(([id, reason]) => ({ id, reason })),
    containerStorage, revision: createHash('sha256').update(JSON.stringify([raw, containerStorage])).digest('hex'), releases };
}

export function selectStudioImage(catalog, releaseId) {
  const selected = catalog.releases.find(item => item.id === (releaseId || catalog.defaultReleaseId));
  if (!selected) {
    const incompatible = catalog.incompatibleReleases?.find(item =>
      item.id === (releaseId || catalog.configuredDefaultReleaseId));
    if (incompatible) fail('DEPLOYMENT_CLIENT_UPDATE_REQUIRED', `云端镜像 ${incompatible.id} 需要更新 Studio 客户端后才能部署（新增能力：${incompatible.capabilities.join('、')}）；请升级 Studio 后重试`);
    const retired = catalog.retiredReleases?.find(item => item.id === (releaseId || catalog.configuredDefaultReleaseId));
    const outdated = catalog.outdatedReleases?.find(item => item.id === (releaseId || catalog.configuredDefaultReleaseId));
    if (outdated) fail('DEPLOYMENT_CLIENT_UPDATE_REQUIRED', `云端镜像 ${outdated.id} 需要 Studio ${outdated.minimumStudioVersion} 或更高版本；请升级 Studio 后重试`);
    if (retired) fail('DEPLOYMENT_IMAGE_RETIRED', catalog.releases.length
      ? `云端镜像 ${retired.id} 是预发候选（preview），不能部署到 ${catalog.environment} 环境；请选择已发布版本`
      : `云端镜像 ${retired.id} 是预发候选（preview），不能部署到 ${catalog.environment} 环境，且该环境暂无其他可用版本；请联系管理员更新镜像目录`);
    fail('DEPLOYMENT_IMAGE_UNAVAILABLE', '当前运行时没有可用的镜像版本，请更新目录或选择兼容版本');
  }
  return structuredClone(selected);
}

export function createDeploymentImages({ client, configuration, clientVersion }) {
  async function readScope(runtime) {
    const version = clientVersion ?? (await studioVersions()).pluginVersion;
    const { values } = await configuration.resolve();
    return { region: values.cloudRegion || 'cn-beijing-6', runtime, clientVersion: version };
  }
  async function readStudioCatalog(scope, options, releaseId) {
    const response = await client.getBootstrapConfig(scope, options);
    return parseStudioImageCatalog(response.data, { ...scope, releaseId });
  }
  async function list(runtime, options = {}) {
    return readStudioCatalog(await readScope(runtime), options);
  }
  async function resolve(runtime, releaseId, { managed = false, servingImage, ...options } = {}) {
    const scope = await readScope(runtime);
    const [catalog, authority] = await Promise.all([
      readStudioCatalog(scope, options, releaseId),
      managed && client.getManagedRuntimeCatalog ? client.getManagedRuntimeCatalog(scope, options).then(response => response.data) : null,
    ]);
    if (servingImage) {
      const matches = catalog.releases.filter(row => row.version === servingImage.version && row.image === servingImage.image);
      if (matches.length !== 1) fail('DEPLOYMENT_IMAGE_UNAVAILABLE', '无法在当前目录中唯一确认原实例的运行时镜像，已停止更新。');
      releaseId = matches[0].id;
    }
    const image = selectStudioImage(catalog, releaseId);
    const runtimeCatalog = authority?.Configs?.['runtime.catalog'];
    // Older environments only advertise the Studio projection.
    if (runtimeCatalog === undefined) return { catalog, image };
    if (authority.Environment !== catalog.environment || authority.Region !== catalog.region || authority.Framework !== runtime
      || !object(runtimeCatalog)) {
      fail('DEPLOYMENT_CATALOG_INVALID', '托管运行时目录的环境、区域或框架与发布目标不一致');
    }
    const family = runtimeCatalog[runtime];
    const isAvailable = release => {
      const serverRelease = (family?.versions || family)?.[release.version];
      return serverRelease?.manifestFormat === DSH_MANIFEST_FORMAT && serverRelease.image === release.image;
    };
    if (isAvailable(image)) return { catalog, image };
    if (releaseId) fail('DEPLOYMENT_IMAGE_UNAVAILABLE', '所选镜像已不在托管运行时目录，请重新选择发布版本');
    const available = catalog.releases.filter(isAvailable);
    const replacement = available.find(release => release.version === family?.default_version) || available.at(-1);
    if (!replacement) fail('DEPLOYMENT_IMAGE_UNAVAILABLE', 'Studio 与托管运行时目录没有共同可用的版本，请同步该环境的镜像目录');
    return { catalog, image: { ...replacement, notices: [...replacement.notices, 'Studio 默认镜像已下架，本次将使用可用的托管运行时版本。'] } };
  }
  return { list, resolve };
}
