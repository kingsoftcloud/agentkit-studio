/** Local Agent build for the Studio plugin Node host.
 *
 * Port of the legacy Studio build semantics: freeze an Agent Revision into a
 * content-addressed `agent-bundle.zip` under the Studio store. The cloud
 * Agent carries its definition; the local bundle snapshots that definition
 * (manifest + spec + bindings) so later local runners and schedules execute
 * against a frozen revision. Deployment-to-cloud remains a server contract.
 */
import { link, lstat, mkdir, open, readFile, writeFile, stat, rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { join } from 'node:path';
import { createZip, buildIdFor, readZipEntry } from './zip.mjs';
import { buildExecutionEngine, validateBuildEngineManifest } from './build-engine.mjs';
import { exportReleaseDefinition } from './agent-draft-recovery.mjs';
import { sha256 } from './portable-resources.mjs';

export class BuildError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'BuildError';
    this.code = code;
    this.details = details;
  }
}

const bundleFormat = 'agentkit.agent-bundle/v1';
const maxFrozenBuildBytes = 256 * 1024;
const digestPattern = /^[a-f0-9]{64}$/;
const buildPattern = /^build_[a-f0-9]{20}$/;
const localAgentPattern = /^ar-local-[a-f0-9]{16}$/;
const cloudAgentPattern = /^ar-(?!local-)[A-Za-z0-9-]{1,61}$/;
const metadataFields = new Set(['id', 'name', 'description', 'local', 'revision', 'createdAt', 'updatedAt', 'restoreSource']);
const freeTextFields = new Set(['description', 'system', 'prompt', 'text']);
const pathField = /^(?:path|cwd|workingDirectory|(?:local|file|script|workspace)Path)$/i;
const localPath = /^(?:file:|\/|(?:~|\.{1,2})[/\\]|[A-Za-z]:[/\\]|\\\\)/i;
const sensitiveUrlParam = /credential|token|signature|secret|password|authorization|(?:api|access)[_-]?key/i;
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasFields = (value, fields) => isObject(value) && Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key));
const validRevision = value => Number.isSafeInteger(value) && value >= 1 && value < Number.MAX_SAFE_INTEGER;
const boundedId = (value, max = 128) => typeof value === 'string' && value.length <= max && /^[A-Za-z0-9_.:-]+$/.test(value);
const matches = (pattern, value) => typeof value === 'string' && pattern.test(value);
const validName = value => typeof value === 'string' && value.trim() && value.length <= 200 && !/[\u0000-\u001f\u007f]/.test(value);
const isTimestamp = value => matches(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const archiveUnsupported = () => new BuildError('BUILD_ARCHIVE_UNSUPPORTED', '发布构建含有无法安全归档的定义');
const archiveInvalid = () => new BuildError('BUILD_ARCHIVE_INVALID', '云端冻结构建与发布记录不匹配或包含不安全内容');

function validRestoreSource(source) {
  if (!isObject(source) || !matches(cloudAgentPattern, source.cloudAgentId) || !boundedId(source.cloudVersionId)
    || !matches(buildPattern, source.buildId) || !validRevision(source.revision)) return false;
  if (source.type === 'release') {
    return hasFields(source, ['type', 'cloudAgentId', 'candidateAgentId', 'releaseId', 'releaseGeneration', 'runtimeId',
      'cloudVersionId', 'manifestSha256', 'buildId', 'revision', 'environment', 'definitionSha256', 'authorityScope'])
      && matches(cloudAgentPattern, source.candidateAgentId) && boundedId(source.releaseId)
      && validRevision(source.releaseGeneration) && boundedId(source.runtimeId, 64) && boundedId(source.cloudVersionId, 36)
      && boundedId(source.environment)
      && [source.manifestSha256, source.definitionSha256, source.authorityScope].every(value => matches(digestPattern, value));
  }
  return hasFields(source, ['cloudAgentId', 'deploymentId', 'cloudVersionId', 'buildId', 'revision'])
    && matches(/^dep_[a-f0-9]{32}$/, source.deploymentId);
}

function checkArchiveReferences(value, freeText = false, depth = 0) {
  if (depth > 32) throw archiveUnsupported();
  if (typeof value === 'string') {
    const text = value.trim();
    if (!freeText && localPath.test(text)) throw archiveUnsupported();
    if (/^https?:\/\//i.test(text)) {
      const url = new URL(text);
      const query = [...url.searchParams.keys(), ...new URLSearchParams(url.hash.slice(1)).keys()];
      if (url.username || url.password || query.some(name => sensitiveUrlParam.test(name))) throw archiveUnsupported();
    }
  } else if (Array.isArray(value)) {
    for (const item of value) checkArchiveReferences(item, freeText, depth + 1);
  } else if (value && typeof value === 'object') {
    for (const [name, item] of Object.entries(value)) {
      if (pathField.test(name) && item) throw archiveUnsupported();
      checkArchiveReferences(item, freeTextFields.has(name.toLowerCase()), depth + 1);
    }
  }
}

function buildRecord(manifest, buildId) {
  const { agentId, name, revision, metadata, spec, bindings, executionEngine } = manifest;
  return {
    metadata: { ...metadata, id: agentId, name, revision },
    spec: { ...spec, bindings },
    bindings,
    buildId,
    ...(executionEngine ? { executionEngine } : {}),
  };
}

function freezeBuild(identity, createdAt, agentId, buildId) {
  if (!hasFields(identity, ['format', 'agentId', 'name', 'revision', 'bindings', 'metadata', 'spec'])
    || identity.format !== bundleFormat || identity.agentId !== agentId || !matches(localAgentPattern, agentId)
    || !validRevision(identity.revision) || !isTimestamp(createdAt)) throw archiveUnsupported();
  const { metadata, name, revision, spec, bindings } = identity;
  if (!isObject(metadata) || Object.keys(metadata).some(key => !metadataFields.has(key))
    || !validName(name) || (Object.hasOwn(metadata, 'name') && !validName(metadata.name)) || metadata.local !== true
    || (Object.hasOwn(metadata, 'id') && metadata.id !== agentId)
    || (Object.hasOwn(metadata, 'revision') && metadata.revision !== revision)
    || ['createdAt', 'updatedAt'].some(key => Object.hasOwn(metadata, key) && !isTimestamp(metadata[key]))
    || (Object.hasOwn(metadata, 'restoreSource') && !validRestoreSource(metadata.restoreSource))
    || !isObject(spec) || !isObject(bindings) || !isDeepStrictEqual(spec.bindings, bindings)) throw archiveUnsupported();
  const IdentityJson = JSON.stringify(identity);
  const Sha256 = sha256(IdentityJson);
  if (Buffer.byteLength(IdentityJson) > maxFrozenBuildBytes || `build_${Sha256.slice(0, 20)}` !== buildId) throw archiveUnsupported();
  checkArchiveReferences(identity);
  const manifest = { ...identity, createdAt };
  const record = buildRecord(manifest, buildId);
  const { DefinitionSha256 } = exportReleaseDefinition(record, buildId);
  return { manifest, record, DefinitionSha256, archive: { IdentityJson, Sha256, CreatedAt: createdAt } };
}

function bundleZip(manifest, buildId) {
  return createZip([
    { name: 'agent-bundle/manifest.json', data: JSON.stringify(manifest, null, 2) },
    { name: 'agent-bundle/spec.json', data: JSON.stringify({ spec: manifest.spec, bindings: manifest.bindings }, null, 2) },
    { name: 'agent-bundle/README.md', data: `# ${manifest.name}\n\nLocal build ${buildId} of revision ${manifest.revision}.\nFrozen by AgentKit Studio; deployed execution still requires the AgentEngine Server deployment contract.\n` },
  ]);
}

export function createStudioBuild({ storeDir, nativeEngineContract } = {}) {
  buildExecutionEngine({}, nativeEngineContract);
  const root = storeDir;
  const pending = new Map();

  function agentDir(agentId) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,179}$/.test(String(agentId)) || agentId === '..') throw new BuildError('BUILD_AGENT_ID_INVALID', 'AgentId 格式无效');
    return join(root, 'dist', agentId);
  }

  async function readBuilds(agentId) {
    let builds;
    try { builds = await readFile(join(agentDir(agentId), 'builds.json'), 'utf8'); } catch { return []; }
    try { const parsed = JSON.parse(builds); return Array.isArray(parsed.items) ? parsed.items : []; } catch { return []; }
  }

  async function writeBuilds(agentId, items) {
    const dir = agentDir(agentId);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await atomicWrite(join(dir, 'builds.json'), JSON.stringify({ items }, null, 2));
  }

  async function atomicWrite(path, value) {
    const temp = `${path}.${randomUUID()}.tmp`;
    try { await writeFile(temp, value, { mode: 0o600, flag: 'wx' }); await rename(temp, path); }
    finally { await rm(temp, { force: true }); }
  }

  async function installBundle(path, zip, signal) {
    const temp = `${path}.${randomUUID()}.tmp`;
    const file = await open(temp, 'wx', 0o600);
    try {
      try { await file.writeFile(zip); }
      finally { await file.close(); }
      signal?.throwIfAborted();
      try { await link(temp, path); }
      catch (error) { if (error.code === 'EEXIST') return false; throw error; }
      return true;
    } finally { await rm(temp, { force: true }); }
  }

  function build(input) {
    const snapshot = structuredClone(input);
    const key = String(snapshot?.agentId || '');
    const previous = pending.get(key) || Promise.resolve();
    const result = previous.then(() => buildSnapshot(snapshot));
    const settled = result.catch(() => {});
    pending.set(key, settled);
    void settled.then(() => { if (pending.get(key) === settled) pending.delete(key); });
    return result;
  }

  async function buildSnapshot({ agentId, agentName, revision, spec, bindings = {}, metadata = {}, executionEngine }) {
    if (!agentId) throw new BuildError('BUILD_AGENT_ID_MISSING', 'AgentId 不能为空');
    if (!Number.isSafeInteger(revision) || revision < 1 || (metadata.revision !== undefined && metadata.revision !== revision)) throw new BuildError('BUILD_REVISION_INVALID', '构建 Revision 无效或与 Agent 定义不一致');
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) throw new BuildError('BUILD_DEFINITION_INVALID', '构建缺少有效的 Agent 定义');
    // The build id is content-addressed over the frozen definition and engine,
    // never the wall clock, so rebuilding the same definition and engine is idempotent
    // (same contract as the legacy builder's resolved digest).
    const selectedEngine = buildExecutionEngine(spec, nativeEngineContract);
    if (executionEngine !== undefined && !isDeepStrictEqual(executionEngine, selectedEngine)) throw new BuildError('BUILD_ENGINE_BINDING_CHANGED', '构建引擎绑定已变化');
    const identity = { format: selectedEngine ? 'agentkit.agent-bundle/v2' : 'agentkit.agent-bundle/v1', agentId, name: String(agentName || agentId), revision: Number(revision) || 1, bindings, metadata, spec: spec ?? null,
      ...(selectedEngine ? { executionEngine: selectedEngine } : {}) };
    const buildId = buildIdFor(identity);
    const manifest = { ...identity, createdAt: new Date().toISOString() };
    const dir = join(agentDir(agentId), buildId);
    const path = join(dir, 'agent-bundle.zip');
    const reuseBundle = async () => {
      const { manifest: existing } = await verifiedArchive(agentId, buildId);
      const builds = await readBuilds(agentId);
      return builds.find(item => item.id === buildId) || { id: buildId, revision: existing.revision, status: 'SUCCEEDED', createdAt: existing.createdAt, artifact: 'agent-bundle.zip' };
    };
    let existing;
    try { existing = await stat(path); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (existing?.isFile()) return reuseBundle();
    const zip = bundleZip(manifest, buildId);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    if (!await installBundle(path, zip)) return reuseBundle();
    const record = {
      id: buildId,
      agentId,
      revision: manifest.revision,
      ...(selectedEngine ? { executionEngine: selectedEngine } : {}),
      status: 'SUCCEEDED',
      createdAt: manifest.createdAt,
      artifact: 'agent-bundle.zip',
      digest: buildId.replace('build_', ''),
      bytes: zip.length,
    };
    const builds = await readBuilds(agentId);
    builds.unshift(record);
    await writeBuilds(agentId, builds);
    return record;
  }

  async function list(agentId) {
    return readBuilds(agentId);
  }

  async function artifactPath(agentId, buildId) {
    if (!buildPattern.test(String(buildId))) throw new BuildError('BUILD_ID_INVALID', 'BuildId 格式无效');
    return join(agentDir(agentId), buildId, 'agent-bundle.zip');
  }

  async function verifiedArchive(agentId, buildId) {
    const path = await artifactPath(agentId, buildId);
    let zip;
    try { zip = await readFile(path); } catch (error) {
      if (error.code === 'ENOENT') throw new BuildError('BUILD_NOT_FOUND', '构建产物不存在', { agentId, buildId });
      throw error;
    }
    try {
      const manifest = JSON.parse(readZipEntry(zip, 'agent-bundle/manifest.json').toString('utf8'));
      const { createdAt, ...identity } = manifest;
      if (manifest.agentId !== agentId || buildIdFor(identity) !== buildId || !manifest.spec) throw new Error('bundle identity mismatch');
      validateBuildEngineManifest(manifest);
      const spec = JSON.parse(readZipEntry(zip, 'agent-bundle/spec.json').toString('utf8'));
      if (!isDeepStrictEqual(spec, { spec: manifest.spec, bindings: manifest.bindings })) throw new Error('bundle spec mismatch');
      return { zip, manifest, record: buildRecord(manifest, buildId) };
    } catch (error) {
      throw new BuildError('BUILD_ARTIFACT_INVALID', '构建产物损坏或与 BuildId 不匹配', { agentId, buildId });
    }
  }

  async function exportFrozenBuild(agentId, buildId) {
    const { manifest: { createdAt, ...identity } } = await verifiedArchive(agentId, buildId);
    try { return freezeBuild(identity, createdAt, agentId, buildId).archive; }
    catch { throw archiveUnsupported(); }
  }

  async function importFrozenBuild({ agentId, buildId, definitionSha256, FrozenBuild } = {}, { signal } = {}) {
    signal?.throwIfAborted();
    let frozen;
    try {
      if (!hasFields(FrozenBuild, ['IdentityJson', 'Sha256', 'CreatedAt']) || !matches(digestPattern, definitionSha256)
        || typeof FrozenBuild.IdentityJson !== 'string' || Buffer.byteLength(FrozenBuild.IdentityJson) > maxFrozenBuildBytes
        || !matches(digestPattern, FrozenBuild.Sha256) || sha256(FrozenBuild.IdentityJson) !== FrozenBuild.Sha256) throw archiveInvalid();
      const { IdentityJson, Sha256, CreatedAt } = FrozenBuild;
      frozen = freezeBuild(JSON.parse(IdentityJson), CreatedAt, agentId, buildId);
      if (frozen.archive.IdentityJson !== IdentityJson || frozen.archive.Sha256 !== Sha256 || frozen.DefinitionSha256 !== definitionSha256) throw archiveInvalid();
    } catch { throw archiveInvalid(); }

    const path = await artifactPath(agentId, buildId);
    for (const dir of [join(root, 'dist'), agentDir(agentId), join(agentDir(agentId), buildId)]) {
      signal?.throwIfAborted();
      await mkdir(dir, { recursive: true, mode: 0o700 });
      if (!(await lstat(dir)).isDirectory()) throw archiveInvalid();
    }
    // The Build index reflects local builds only. Rollback resolves the exact
    // bundle directly, without creating a draft, revision or Build history row.
    if (await installBundle(path, bundleZip(frozen.manifest, buildId), signal)) return frozen.record;
    if (!(await lstat(path)).isFile()) throw archiveInvalid();
    const existing = await verifiedArchive(agentId, buildId);
    if (JSON.stringify(existing.manifest) !== JSON.stringify(frozen.manifest)) throw archiveInvalid();
    return existing.record;
  }

  async function resolve(agentId, buildId) { return (await verifiedArchive(agentId, buildId)).record; }
  async function download(agentId, buildId) {
    const { zip } = await verifiedArchive(agentId, buildId);
    if (zip.length > 4 * 1024 * 1024) throw new BuildError('BUILD_DOWNLOAD_TOO_LARGE', '构建产物超过本地下载上限（4 MiB）');
    return { filename: `${agentId}-${buildId}.zip`, contentType: 'application/zip', bytes: zip.length, base64: zip.toString('base64') };
  }

  return { build, list, artifactPath, resolve, download, exportFrozenBuild, importFrozenBuild,
    executionEngineFor: spec => buildExecutionEngine(spec, nativeEngineContract) };
}
