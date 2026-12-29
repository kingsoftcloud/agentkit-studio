/** Durable intent and single-attempt claims. No credentials or API responses. */
import * as nodeFs from 'node:fs/promises';
import { basename, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { sha256, portableError } from './portable-resources.mjs';

const valid = id => /^dep_[a-f0-9]{32}$/.test(id || '');
const validVerification = id => /^verify_[a-f0-9]{32}$/.test(id || '');
export const deploymentIdForRequest = key => `dep_${sha256(key).slice(0, 32)}`;
// The pre-online transport sends "pre" for both spellings. Keep the common
// empty-source digest stable and accept earlier explicit-pre receipts on read.
export function credentialScopes(values) {
  const region = values.cloudRegion || 'cn-beijing-6';
  const digest = source => sha256(JSON.stringify([values.cloudServerUrl || 'https://aicp.api.ksyun.com', region, source, values.cloudAccessKey]));
  const source = values.cloudCustomSource || '';
  return region === 'pre-online' && (!source || source === 'pre') ? [digest(''), digest('pre')] : [digest(source)];
}
export const credentialScope = values => credentialScopes(values)[0];
const withoutCredentials = ({ managedEnvironment, ...plan }) => plan;
const intentFingerprint = ({ resourceCounts, ...plan }) => sha256(JSON.stringify(plan));

function removeLegacyCredentials(record) {
  record.plan = withoutCredentials(record.plan);
  for (const version of [record.activeVersion, record.rollout, ...(record.versions || []), ...(record.rolloutHistory || [])]) {
    if (version?.plan) version.plan = withoutCredentials(version.plan);
  }
  return record;
}
// Network homes, synced folders and filesystems without directory fsync support
// reject fsync with these codes while still accepting the write. Directory fsync
// only protects the new directory entry against power loss and the record content
// is already flushed, so degrade that step instead of dead-ending the deployment
// at the confirm button, which is the last point the user can act on.
const UNSYNCABLE = new Set(['EPERM', 'EINVAL', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS']);
export const unsyncableDirectory = error => UNSYNCABLE.has(String(error?.code || ''));
const storageFailure = (error, action, storeDir) => error?.syscall
  ? portableError('DEPLOYMENT_STORE_IO_FAILED', `本机部署记录${action}失败（${error.syscall} ${error.code}）：${error.path || storeDir}。请确认记录目录位于本机可写磁盘，网络主目录或同步盘会拒绝文件同步，安全软件也可能拦截；可通过 AGENTKIT_HOME 指向本机目录后重试`)
  : error;

export function createDeploymentStore({ storeDir, clock = Date.now, fs = nodeFs, onDeleted }) {
  const ready = fs.mkdir(storeDir, { recursive: true, mode: 0o700 })
    .catch(error => { throw storageFailure(error, '初始化', storeDir); });
  const locks = new Map();
  const path = id => {
    if (!valid(id)) throw portableError('DEPLOYMENT_ID_INVALID', '部署记录标识无效');
    return join(storeDir, `${id}.json`);
  };
  const timestamp = () => new Date(clock()).toISOString();
  async function durableWrite(target, value) {
    const handle = await fs.open(target, 'wx', 0o600);
    try { await handle.writeFile(JSON.stringify(value, null, 2)); await handle.sync(); }
    finally { await handle.close(); }
  }
  async function syncDirectory() {
    let directory;
    try { directory = await fs.open(storeDir, 'r'); }
    catch (error) { if (unsyncableDirectory(error)) return; throw error; }
    try { await directory.sync(); }
    catch (error) { if (!unsyncableDirectory(error)) throw error; }
    finally { await directory.close(); }
  }
  // Surface a disk that cannot persist the receipt during the read-only preview,
  // not after the user has already committed a billable cloud create.
  async function preflight() {
    await ready;
    const probe = join(storeDir, `.preflight-${randomUUID()}`);
    try { await durableWrite(probe, { format: 'agentkit.deployment-probe/v1' }); await syncDirectory(); }
    catch (error) { throw storageFailure(error, '写入', storeDir); }
    finally { await fs.rm(probe, { force: true }); }
  }
  async function get(id) {
    await ready;
    let text;
    try { text = await fs.readFile(path(id), 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') return null; throw storageFailure(error, '读取', storeDir); }
    try {
      const record = JSON.parse(text);
      if (record.id !== id || record.format !== 'agentkit.deployment/v1' || !record.plan || !Array.isArray(record.events)) throw Error();
      return removeLegacyCredentials(record);
    } catch { throw portableError('DEPLOYMENT_RECORD_CORRUPT', '部署记录损坏，请保留文件并核对云端结果，不能重新提交创建'); }
  }
  async function create(plan, idempotencyKey, adoption) {
    await ready;
    if (typeof idempotencyKey !== 'string' || !/^[A-Za-z0-9._:-]{8,200}$/.test(idempotencyKey)) throw portableError('DEPLOYMENT_REQUEST_ID_REQUIRED', '部署需要独立的请求标识');
    plan = withoutCredentials(plan);
    const id = deploymentIdForRequest(idempotencyKey), fingerprint = sha256(JSON.stringify(plan)), now = timestamp();
    const record = { format: 'agentkit.deployment/v1', id, fingerprint, plan, state: 'PREPARED', createdAt: now, updatedAt: now,
      cloudAgentId: null, requestId: randomUUID(), events: [{ at: now, state: 'PREPARED' }] };
    // Link the verified base and pending update atomically. A crash must
    // never leave an import looking like an unsent CreateAgent intent.
    if (adoption) {
      const { cloudAgentId, manifestSha256, platformVersionId, rollout } = adoption;
      Object.assign(record, { cloudAgentId, manifestSha256, platformVersionId, state: 'UPDATING', rollout,
        events: [{ at: now, state: 'UPDATING' }] });
    }
    const temporary = `${path(id)}.${randomUUID()}.tmp`;
    try { await durableWrite(temporary, record); await fs.link(temporary, path(id)); await syncDirectory(); return { record, created: true }; }
    catch (error) {
      if (error.code !== 'EEXIST') throw storageFailure(error, '写入', storeDir);
      if (adoption) throw portableError('DEPLOYMENT_PREVIEW_STALE', '原云端实例已有部署记录，请刷新后核对。');
      const existing = await get(id);
      if (existing.fingerprint !== fingerprint && intentFingerprint(existing.plan) !== intentFingerprint(plan)) throw portableError('DEPLOYMENT_IDEMPOTENCY_CONFLICT', '同一请求标识已用于不同部署，请刷新后检查已有记录');
      return { record: existing, created: false };
    }
    finally { await fs.rm(temporary, { force: true }); }
  }
  function exclusive(id, fn) {
    path(id);
    const next = (locks.get(id) || Promise.resolve()).then(fn, fn), settled = next.catch(() => {});
    locks.set(id, settled);
    void settled.then(() => { if (locks.get(id) === settled) locks.delete(id); });
    return next;
  }
  async function update(id, patch) {
    return exclusive(id, async () => {
      const record = await get(id);
      if (!record) throw portableError('DEPLOYMENT_NOT_FOUND', '部署记录不存在');
      const allowed = new Set(['state', 'cloudAgentId', 'source', 'failure', 'cloudStatus', 'cloudPhase', 'stepLabel', 'readyReplicas', 'platformVersionId', 'platformVersionConfirmedAt', 'manifestSha256', 'endpoint', 'tokenBound', 'lastCheckedAt', 'activeVersion', 'versions', 'rollout', 'rolloutHistory']);
      if (Object.keys(patch).some(key => !allowed.has(key))) throw portableError('DEPLOYMENT_PATCH_INVALID', '部署记录只允许更新执行状态');
      const next = { ...record, ...patch, updatedAt: timestamp() };
      if (next.state !== record.state) next.events = [...record.events, { at: next.updatedAt, state: next.state }].slice(-200);
      const temp = `${path(id)}.${randomUUID()}.tmp`;
      try { await durableWrite(temp, next); await fs.rename(temp, path(id)); await syncDirectory(); }
      catch (error) { throw storageFailure(error, '更新', storeDir); }
      finally { await fs.rm(temp, { force: true }); }
      // A remove and a later status refresh can both confirm the deletion.
      if (next.state === 'DELETED' && record.state !== 'DELETED' && next.cloudAgentId) {
        await onDeleted?.(next.cloudAgentId);
      }
      return next;
    });
  }
  async function claim(id, action) {
    if (!['upload', 'create', 'token', 'token-repair', 'delete'].includes(action) && !/^upd_[a-f0-9]{32}-(upload|apply)$/.test(action)) throw portableError('DEPLOYMENT_CLAIM_INVALID', '部署动作无效');
    if (!await get(id)) throw portableError('DEPLOYMENT_NOT_FOUND', '部署记录不存在');
    try { await durableWrite(`${path(id)}.${action}`, { at: timestamp() }); await syncDirectory(); return true; }
    catch (error) { if (error.code === 'EEXIST') return false; throw storageFailure(error, '写入', storeDir); }
  }
  async function releaseRejectedDelete(id) {
    await fs.unlink(`${path(id)}.delete`);
    await syncDirectory();
  }
  async function list() {
    await ready;
    let names;
    try { names = (await fs.readdir(storeDir)).filter(name => /^dep_[a-f0-9]{32}\.json$/.test(name)); }
    catch (error) { throw storageFailure(error, '读取', storeDir); }
    return (await Promise.all(names.map(name => get(name.slice(0, -5))))).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  function verificationPath(deploymentId, id, kind) {
    if (!validVerification(id)) throw portableError('DEPLOYMENT_VERIFICATION_ID_INVALID', '业务验证标识无效');
    return `${path(deploymentId)}.${id}.${kind}`;
  }
  async function readVerificationFile(deploymentId, id, kind) {
    const file = verificationPath(deploymentId, id, kind);
    let text;
    try { text = await fs.readFile(file, 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') return null; throw storageFailure(error, '读取', storeDir); }
    try {
      const value = JSON.parse(text);
      if (value.format !== `agentkit.deployment-verification-${kind}/v1` || value.deploymentId !== deploymentId || value.id !== id) throw Error();
      return value;
    } catch {
      throw portableError('DEPLOYMENT_VERIFICATION_RECORD_CORRUPT', '本机业务验证记录损坏，请保留原记录并核对云端运行');
    }
  }
  async function writeVerificationFile(deploymentId, id, kind, value) {
    const target = verificationPath(deploymentId, id, kind);
    const temporary = `${target}.${randomUUID()}.tmp`;
    try {
      await durableWrite(temporary, { ...value, format: `agentkit.deployment-verification-${kind}/v1`, deploymentId, id });
      await fs.link(temporary, target);
      await syncDirectory();
      return true;
    } catch (error) {
      if (error.code === 'EEXIST') return false;
      throw storageFailure(error, '写入', storeDir);
    } finally { await fs.rm(temporary, { force: true }); }
  }
  async function readVerification(deploymentId, id) {
    const intent = await readVerificationFile(deploymentId, id, 'intent');
    if (!intent) return null;
    const result = await readVerificationFile(deploymentId, id, 'result');
    return { intent, result };
  }
  async function beginVerification(deploymentId, id, intent) {
    return writeVerificationFile(deploymentId, id, 'intent', { ...intent, createdAt: timestamp() });
  }
  async function finishVerification(deploymentId, id, result) {
    return writeVerificationFile(deploymentId, id, 'result', { ...result, completedAt: timestamp() });
  }
  async function listVerifications(deploymentId) {
    const prefix = `${basename(path(deploymentId))}.`;
    await ready;
    const names = (await fs.readdir(storeDir)).filter(name => name.startsWith(prefix) && name.endsWith('.intent')
      && validVerification(name.slice(prefix.length, -'.intent'.length)));
    const attempts = await Promise.all(names.map(name => readVerification(deploymentId, name.slice(prefix.length, -'.intent'.length))));
    return attempts.filter(Boolean).sort((left, right) => right.intent.createdAt.localeCompare(left.intent.createdAt)).slice(0, 30);
  }
  return { ready, preflight, create, get, update, claim, releaseRejectedDelete, list, readVerification, beginVerification, finishVerification, listVerifications };
}
