/** Local Studio Agent store for the plugin Node host.
 *
 * The legacy Studio Host persisted locally-authored AgentDrafts; this store
 * restores that contract: conversation authoring writes an Agent here, the
 * Agents list merges local rows with cloud Agents, and local builds package
 * them. Shape matches the browser's `{ metadata, spec, bindings }` contract.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile, rm, link, rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { closeSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { syncDirectory } from './host/private-state.mjs';
import { defaultNativeToolBindings } from './native-tool-catalog.mjs';
import { draftIdError, STUDIO_DEFAULT_AUTHORING_RUNTIME } from './authoring-defaults.mjs';
import { NATIVE_AGENT_POLICY_CONTRACT, nativeAgentPolicyFromSpec } from './native-agent-policy.mjs';

export class AgentStoreError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'AgentStoreError';
    this.code = code;
    this.details = details;
  }
}

function resourceId(value) { return String(value?.resourceId || value?.id || value || '').trim(); }

function normalizeDraftSlug(value) {
  const issue = draftIdError(value);
  if (issue) throw new AgentStoreError('INVALID_DRAFT_ID', issue);
  return value?.trim() || undefined;
}

function looksLikeCloudSkillSpace(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(resourceId(value));
}

/** Migrate the pre-platform-picker shape without changing local Skill IDs. */
export function normalizeAgentBindings(bindings = {}) {
  const source = bindings && typeof bindings === 'object' ? bindings : {};
  const plugins = Array.isArray(source.plugins) ? [...source.plugins] : [];
  const hasSkillSpace = plugins.some(item => item?.config?.binding?.resource?.kind === 'skill-space');
  const skills = [];
  for (const value of Array.isArray(source.skills) ? source.skills : []) {
    if (looksLikeCloudSkillSpace(value)) {
      if (!hasSkillSpace) plugins.push({
        ecosystem: 'dsh', pluginRef: '@kingsoftcloud/agentkit-studio/platform-resources', enabled: true,
        config: { schemaVersion: 1, selectionMode: 'discovery', executionMode: 'outer-agent', binding: { id: 'platform-skill-space', resource: { kind: 'skill-space', id: resourceId(value), required: true } } },
      });
    } else skills.push(value);
  }
  return { ...source, skills, plugins };
}

function normalizeRecord(record) {
  if (!record || typeof record !== 'object') return record;
  const bindings = normalizeAgentBindings(record.spec?.bindings || record.bindings || {});
  return { ...record, spec: { ...(record.spec || {}), bindings }, bindings };
}

/** New local Native Revisions always carry an explicit policy. Reading a
 * historical Revision does not synthesize one or change its frozen behavior. */
function bindNewNativePolicy(record) {
  if (record.spec.runtime?.type !== 'harness') return;
  const policy = nativeAgentPolicyFromSpec(record.spec) ?? {
    contract: NATIVE_AGENT_POLICY_CONTRACT, mode: 'strict', rules: {},
  };
  record.spec.bindings = { ...record.spec.bindings, nativeAgentPolicy: policy };
  record.bindings = record.spec.bindings;
}

export function createAgentStore({ storeDir, validateAgent } = {}) {
  const root = storeDir;

  async function ensureDir() { await mkdir(root, { recursive: true, mode: 0o700 }); }

  // Serializes publication of an Agent's current pointer across Host processes.
  // SQLite owns the lock lifetime, so process death cannot leave a stale file
  // lock. busy_timeout=0 plus asynchronous retry keeps the Host event loop free.
  function withMutationLock(agentId, callback) {
    pathFor(agentId);
    return withStoreLock(agentId, callback, { agentId });
  }

  async function withStoreLock(lockName, callback, details) {
    await ensureDir();
    const directory = join(root, '.mutation-locks');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const deadline = performance.now() + 5000;
    for (;;) {
      const db = new DatabaseSync(join(directory, `${lockName}.sqlite`));
      try { db.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE;'); }
      catch (error) {
        db.close();
        if (error.errcode !== 5 && error.errcode !== 6) throw error;
        if (performance.now() >= deadline) throw new AgentStoreError('AGENT_MUTATION_BUSY', 'Agent 正在更新，请稍后重试', details);
        await delay(10); continue;
      }
      try { return await callback(); }
      finally { try { db.exec('ROLLBACK'); } finally { db.close(); } }
    }
  }

  function pathFor(agentId) {
    if (!/^ar-local-[a-f0-9]{16}$/.test(agentId)) throw new AgentStoreError('INVALID_AGENT_ID', '本地 Agent ID 无效');
    return join(root, `${agentId}.json`);
  }

  function revisionPath(agentId, revision) {
    pathFor(agentId);
    if (!Number.isSafeInteger(revision) || revision < 1) throw new AgentStoreError('INVALID_AGENT_REVISION','Agent Revision 无效');
    return join(root,'revisions',agentId,`${revision}.json`);
  }

  const deletedRevisionPath = agentId => join(root, 'revisions', `${agentId}.last-deleted`);

  async function lastDeletedRevision(agentId) {
    let value;
    try { value = Number(await readFile(deletedRevisionPath(agentId), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return 0; throw error; }
    if (!Number.isSafeInteger(value) || value < 1) throw new AgentStoreError('INVALID_AGENT_REVISION', '无法核对此 Agent 上次删除的修订号');
    return value;
  }

  async function captureRevision(value) {
    const normalized = normalizeRecord(value);
    const record = JSON.parse(JSON.stringify({metadata:normalized.metadata,spec:normalized.spec,bindings:normalized.bindings}));
    const path = revisionPath(record.metadata.id,Number(record.metadata.revision));
    await mkdir(dirname(path),{recursive:true,mode:0o700});
    const temporary = `${path}.${randomUUID()}.tmp`;
    try { await writeFile(temporary,JSON.stringify(record,null,2),{flag:'wx',mode:0o600}); await link(temporary,path); }
    catch(error) {
      if(error.code!=='EEXIST') throw error;
      // Older imports omitted binding defaults. Compare the same read view
      // while leaving the immutable snapshot on disk intact.
      const saved = normalizeRecord(JSON.parse(await readFile(path, 'utf8')));
      if (!isDeepStrictEqual(saved, record)) throw new AgentStoreError('AGENT_REVISION_CONFLICT', '已保存的 Agent Revision 不能被覆盖');
    } finally { await rm(temporary,{force:true}); }
    return record;
  }

  async function getRevision(agentId, revision) {
    try { return normalizeRecord(JSON.parse(await readFile(revisionPath(agentId,Number(revision)),'utf8'))); }
    catch(error) { if(error.code==='ENOENT') return null; throw error; }
  }

  async function listRevisions(agentId) {
    const dir = dirname(revisionPath(agentId,1));
    const names = await readdir(dir).catch(error=>{if(error.code==='ENOENT') return [];throw error;});
    const revisions = [];
    for(const name of names.filter(name=>/^[1-9][0-9]*\.json$/.test(name)).sort((a,b)=>parseInt(a)-parseInt(b))) revisions.push(await getRevision(agentId,parseInt(name)));
    return revisions.filter(Boolean);
  }

  async function create({ name, slug, runtimeType, description = '', spec = {}, bindings = {}, templateSource, creationKey, teamRole, purpose }) {
    await ensureDir();
    const agentId = `ar-local-${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const draftSlug = normalizeDraftSlug(slug);
    const rawBindings = structuredClone(spec.bindings ?? bindings);
    const type = runtimeType ?? spec.runtime?.type ?? STUDIO_DEFAULT_AUTHORING_RUNTIME;
    if (type === 'harness' && !Object.hasOwn(rawBindings, 'tools')) rawBindings.tools = defaultNativeToolBindings();
    const normalizedBindings = normalizeAgentBindings(rawBindings);
    const record = {
      metadata: {
        id: agentId,
        ...(draftSlug ? { slug: draftSlug } : {}),
        name: String(name || '未命名 Agent'),
        description: String(description || ''),
        revision: 1,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        local: true,
        ...(templateSource ? { templateSource: structuredClone(templateSource) } : {}),
        ...(teamRole ? { teamRole: structuredClone(teamRole) } : {}),
        ...(creationKey ? { creationKey: String(creationKey) } : {}),
      },
      spec: { ...spec, bindings: normalizedBindings, runtime: { ...spec.runtime, type: runtimeType ?? spec.runtime?.type ?? STUDIO_DEFAULT_AUTHORING_RUNTIME } },
      bindings: normalizedBindings,
    };
    bindNewNativePolicy(record);
    await validateAgent?.(record);
    await publishNewDraft(record);
    return record;
  }

  function publishNewDraft(record, signal) {
    const slug = record.metadata.slug;
    const publish = () => { signal?.throwIfAborted(); publishRecord(record); };
    if (!slug) return publish();
    // Two Hosts sharing a workspace must not both claim the same visible ID.
    return withStoreLock('draft-slugs', async () => {
      const drafts = await list({ includeTeamRoles: true });
      if (drafts.some(draft => draft.metadata.slug?.toLowerCase() === slug.toLowerCase()))
        throw new AgentStoreError('DRAFT_ID_TAKEN', '这个 Agent ID 已被本地草稿使用，请换一个 ID');
      publish();
    });
  }

  async function list({ includeTeamRoles = false } = {}) {
    await ensureDir();
    let names;
    try { names = await readdir(root); } catch { return []; }
    const items = [];
    for (const name of names.filter(item => item.endsWith('.json')).sort()) {
      try {
        const record = normalizeRecord(JSON.parse(await readFile(join(root, name), 'utf8')));
        if (record.metadata?.teamRole && !includeTeamRoles) continue;
        items.push({
          metadata: record.metadata,
          spec: record.spec || {},
          bindings: record.bindings || {},
          builds: [],
          source: 'local-store',
        });
      } catch { /* corrupt local agent is skipped */ }
    }
    return items;
  }

  async function get(agentId) {
    try { return normalizeRecord(JSON.parse(await readFile(pathFor(agentId), 'utf8'))); } catch { return null; }
  }

  async function update(agentId, patch = {}, { assertCurrent = () => true } = {}) {
    // An approved binding proposal is based on a particular revision. Retain
    // its exact bytes across the async lock rather than reading a mutable object.
    const fixed = structuredClone(patch);
    if (fixed.expectedRevision !== undefined && (!Number.isSafeInteger(fixed.expectedRevision) || fixed.expectedRevision < 1))
      throw new AgentStoreError('INVALID_EXPECTED_AGENT_REVISION', '预期 Agent Revision 无效');
    const guard = () => {
      const value = assertCurrent();
      if (value && typeof value.then === 'function') Promise.resolve(value).catch(() => {});
      if (value !== true) throw new AgentStoreError('AGENT_UPDATE_AUTHORITY_LOST', 'Agent update authority is no longer current');
    };
    guard(); return withMutationLock(agentId, () => updateLocked(agentId, fixed, guard));
  }

  async function updateLocked(agentId, patch, guard) {
    guard();
    const record = await get(agentId);
    guard();
    if (!record) throw new AgentStoreError('AGENT_NOT_FOUND', '本地 Agent 不存在', { agentId });
    if (patch.expectedRevision !== undefined && record.metadata.revision !== patch.expectedRevision)
      throw new AgentStoreError('AGENT_EXPECTED_REVISION_CONFLICT', 'Agent 已更新，请重新核对绑定', {
        agentId, expectedRevision: patch.expectedRevision, actualRevision: record.metadata.revision,
      });
    // Confirming an editor without changes must not spend a revision: keep the
    // pre-update record so the post-normalization state can be compared.
    const unchanged = structuredClone({ metadata: record.metadata, spec: record.spec, bindings: record.bindings });
    await captureRevision(record);
    guard();
    if (patch.name) record.metadata.name = String(patch.name);
    if (patch.description !== undefined) record.metadata.description = String(patch.description);
    if (patch.spec?.runtime && patch.spec.runtime.type !== record.spec?.runtime?.type
      && [patch.spec.runtime.type, record.spec?.runtime?.type].includes('ksxc')) {
      throw new AgentStoreError('KSXC_RUNTIME_IMMUTABLE', '请选择 KSXC 运行时创建新的 Agent。');
    }
    if (patch.spec) record.spec = { ...record.spec, ...patch.spec, runtime: patch.spec?.runtime || record.spec?.runtime || { type: 'dsh-native' } };
    if (patch.bindings) record.bindings = { ...record.bindings, ...patch.bindings };
    if (patch.spec?.bindings) record.bindings = patch.spec.bindings;
    else if (patch.bindings) record.spec.bindings = record.bindings;
    const normalized = normalizeAgentBindings(record.spec.bindings || record.bindings || {});
    record.spec.bindings = normalized;
    record.bindings = normalized;
    bindNewNativePolicy(record);
    const importedMetadataOnly = record.metadata.restoreSource?.kind === 'cloud-declaration'
      && patch.spec === undefined && patch.bindings === undefined;
    await validateAgent?.(record, { fromCloudDeclaration: importedMetadataOnly });
    if (isDeepStrictEqual({ metadata: record.metadata, spec: record.spec, bindings: record.bindings }, unchanged)) {
      // Identical normalized content: revision, updatedAt and the published
      // pointer stay exactly as they were.
      return record;
    }
    record.metadata.revision = (Number(record.metadata.revision) || 1) + 1;
    record.metadata.updatedAt = new Date().toISOString();
    guard();
    publishRecord(record, { replace: true });
    return record;
  }

  function publishRecord(record, { replace = false } = {}) {
    // No await between the final live-authority check and durable publication.
    // Cancellation during asynchronous preparation cannot publish a new draft.
    // A crash after revision publication but before pointer publication leaves
    // an immutable revision for explicit recovery, never silent replacement.
    const agentId = record.metadata.id;
    const target = pathFor(agentId);
    const tmp = `${target}.${randomUUID().slice(0, 8)}.tmp`;
    const revision = revisionPath(agentId, record.metadata.revision), text = JSON.stringify(record, null, 2);
    mkdirSync(dirname(revision), { recursive: true, mode: 0o700 });
    const fd = openSync(tmp, 'wx', 0o600);
    try {
      writeFileSync(fd, text); fsyncSync(fd);
      try { linkSync(tmp, revision); }
      catch (error) {
        if (error.code !== 'EEXIST') throw error;
        if (!isDeepStrictEqual(JSON.parse(readFileSync(revision, 'utf8')), JSON.parse(text)))
          throw new AgentStoreError('AGENT_REVISION_CONFLICT', '已保存的 Agent Revision 不能被覆盖');
      }
      syncDirectory(dirname(revision));
      // The editable pointer and immutable history must not share an inode.
      const pointer = `${tmp}.pointer`, pointerFd = openSync(pointer, 'wx', 0o600);
      try {
        writeFileSync(pointerFd, text); fsyncSync(pointerFd);
        if (replace) renameSync(pointer, target);
        else {
          try { linkSync(pointer, target); }
          catch (error) { if (error.code === 'EEXIST') throw draftExists(agentId); throw error; }
        }
        syncDirectory(dirname(target));
      }
      finally { closeSync(pointerFd); if (existsSync(pointer)) unlinkSync(pointer); }
    } finally { closeSync(fd); if (existsSync(tmp)) unlinkSync(tmp); }
  }

  function draftExists(agentId) {
    return new AgentStoreError('AGENT_RESTORE_DRAFT_EXISTS', '当前工作区已存在同一个 Agent 的草稿', { agentId });
  }

  async function restoreDraft({ definition, source, highestBuildRevision }, { signal } = {}) {
    const agentId = definition.metadata.id;
    return withMutationLock(agentId, async () => {
      signal?.throwIfAborted();
      if (existsSync(pathFor(agentId))) throw draftExists(agentId);
      const revisions = await listRevisions(agentId);
      const minimum = Math.max(highestBuildRevision, await lastDeletedRevision(agentId));
      const previous = revisions.reduce((highest, item) => Math.max(highest, item.metadata.revision), minimum);
      const revision = previous + 1;
      const now = new Date().toISOString();
      const spec = structuredClone(definition.spec);
      spec.bindings = normalizeAgentBindings(spec.bindings);
      const slug = normalizeDraftSlug(definition.metadata.slug);
      const record = {
        metadata: {
          id: agentId, name: definition.metadata.name, description: definition.metadata.description, local: true,
          ...(slug ? { slug } : {}),
          revision, createdAt: definition.metadata.createdAt || now, updatedAt: now,
          restoreSource: { ...source, ...(source.kind === 'cloud-declaration' && previous > 0 ? { localRevision: revision } : {}) },
        },
        spec, bindings: spec.bindings,
      };
      await validateAgent?.(record, { fromCloudDeclaration: source.kind === 'cloud-declaration' });
      signal?.throwIfAborted();
      await publishNewDraft(record, signal);
      return record;
    });
  }

  async function remove(agentId) {
    return withMutationLock(agentId, async () => {
      const record = await get(agentId);
      if (record) {
        // Preserve just the revision number before unlinking the draft. A stale
        // editor or frozen build must never match a reimport of the same ID.
        const path = deletedRevisionPath(agentId), temp = path + '.' + randomUUID() + '.tmp';
        const revision = Math.max(record.metadata.revision, await lastDeletedRevision(agentId));
        await mkdir(dirname(path), { recursive: true, mode: 0o700 });
        try {
          await writeFile(temp, String(revision), { flag: 'wx', mode: 0o600, flush: true });
          await rename(temp, path);
          syncDirectory(dirname(path));
        } finally { await rm(temp, { force: true }); }
      }
      await rm(pathFor(agentId), { force: true });
      await rm(dirname(revisionPath(agentId,1)),{recursive:true,force:true});
      return { agentId, deleted: true, revision: record?.metadata.revision };
    });
  }

  return { create, list, get, update, remove, captureRevision, getRevision, listRevisions, restoreDraft, root };
}
