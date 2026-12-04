/** Local async operation framework for the Studio plugin Node host.
 *
 * Port of the legacy Studio Host OperationManager: idempotency-keyed
 * background tasks whose state and event trail persist as one JSON file per
 * operation, with interrupted-run recovery on startup. The plugin Node host
 * is a long-lived process, so timers replace asyncio tasks.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export const OPERATION_STATUSES = new Set(['queued', 'running', 'succeeded', 'failed', 'cancelled']);

export class OperationError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'OperationError';
    this.code = code;
    this.details = details;
  }
}
const OPERATION_ID_RE = /^op_[a-f0-9]{32}$/;
const MAX_OPERATION_EVENTS = 10_000;
const MAX_OPERATION_BYTES = 4 * 1024 * 1024;

export function createOperationManager({ storeDir, clock = Date.now } = {}) {
  const root = storeDir;
  const pending = new Map();
  const ready = (async () => {
    await mkdir(root, { recursive: true, mode: 0o700 });
    await recover();
  })();

  function pathOf(operationId) {
    if (!OPERATION_ID_RE.test(String(operationId || ''))) throw new OperationError('OPERATION_ID_INVALID', 'operation 标识无效', { operationId });
    return join(root, `${operationId}.json`);
  }

  async function loadAll() {
    let names;
    try { names = await readdir(root); } catch { return []; }
    const records = [];
    for (const name of names.filter(item => item.endsWith('.json')).sort()) {
      try {
        const parsed = JSON.parse(await readFile(join(root, name), 'utf8'));
        if (parsed?.operation?.id) records.push(parsed);
      } catch { /* corrupted operation record is skipped, not fatal */ }
    }
    return records;
  }

  async function write(record) {
    if (!Array.isArray(record.events) || record.events.length > MAX_OPERATION_EVENTS) throw new OperationError('OPERATION_TOO_LARGE', 'operation 事件超过数量上限');
    const target = pathOf(record.operation.id);
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    // Atomic tmp+rename: readers poll this file while the host writes it, and
    // a plain in-place write would hand JSON.parse a truncated record.
    const payload = JSON.stringify(record, null, 2);
    if (Buffer.byteLength(payload, 'utf8') > MAX_OPERATION_BYTES) throw new OperationError('OPERATION_TOO_LARGE', 'operation 记录超过大小上限');
    const tmp = `${target}.${randomUUID().slice(0, 8)}.tmp`;
    await writeFile(tmp, payload);
    await rename(tmp, target);
  }

  // Per-operation write lock: run() and cancel() read-modify-write the same
  // file, and stale snapshots must not overwrite fresher states (a cancelled
  // operation must stay cancelled even when its runner timer already fired).
  const locks = new Map();
  function withLock(operationId, fn) {
    const prev = locks.get(operationId) || Promise.resolve();
    const next = prev.then(fn, fn);
    const settled = next.catch(() => {});
    locks.set(operationId, settled);
    void settled.then(() => { if (locks.get(operationId) === settled) locks.delete(operationId); });
    return next;
  }

  async function recover() {
    for (const record of await loadAll()) {
      const operation = record.operation;
      if (operation.status === 'queued' || operation.status === 'running') {
        operation.status = 'failed';
        record.events.push({ at: new Date().toISOString(), type: 'operation.interrupted', data: { reason: 'host restarted before completion' } });
        await write(record);
      }
    }
  }

  async function findByKey(idempotencyKey) {
    for (const record of await loadAll()) {
      if (record.idempotencyKey === idempotencyKey) return record;
    }
    return null;
  }

  async function submit({ kind, resourceId, idempotencyKey, requestFingerprint, metadata = {}, runner }) {
    await ready;
    if (typeof runner !== 'function') throw new OperationError('OPERATION_RUNNER_MISSING', 'operation 需要 runner');
    const key = String(idempotencyKey || `request-${randomUUID()}`);
    return withLock(`submit:${key}`, async () => {
      const existing = await findByKey(key);
      if (existing) {
        if (existing.operation.kind !== String(kind || 'operation') || existing.operation.resourceId !== String(resourceId || '')
          || existing.requestFingerprint !== requestFingerprint) {
          throw new OperationError('OPERATION_IDEMPOTENCY_CONFLICT', '该请求标识已用于不同操作或内容，请使用新的请求标识');
        }
        return existing.operation;
      }
      const operation = {
        id: `op_${randomUUID().replace(/-/g, '')}`,
        kind: String(kind || 'operation'),
        resourceId: String(resourceId || ''),
        metadata,
        status: 'queued',
        createdAt: new Date(clock()).toISOString(),
        updatedAt: new Date(clock()).toISOString(),
        result: null,
      };
      const record = { operation, events: [{ at: operation.createdAt, type: 'operation.queued', data: { kind: operation.kind } }], idempotencyKey: key, ...(requestFingerprint ? { requestFingerprint } : {}) };
      await write(record);
      const timer = setTimeout(() => { void run(operation.id, runner); }, 0);
      if (typeof timer.unref === 'function') timer.unref();
      pending.set(operation.id, timer);
      return operation;
    });
  }

  async function run(operationId, runner) {
    // Claim phase holds the lock; the runner itself must not (cancel has to
    // be able to land while a runner is in flight).
    const claimed = await withLock(operationId, async () => {
      const record = await read(operationId);
      if (!record || record.operation.status !== 'queued') return false;
      record.operation.status = 'running';
      record.operation.updatedAt = new Date(clock()).toISOString();
      record.events.push({ at: record.operation.updatedAt, type: 'operation.started', data: {} });
      await write(record);
      return true;
    });
    if (!claimed) { pending.delete(operationId); return; }
    const finish = async (status, event, data, result) => {
      await withLock(operationId, async () => {
        const fresh = await read(operationId);
        if (!fresh || fresh.operation.status !== 'running') return;
        fresh.operation.status = status;
        if (result !== undefined) fresh.operation.result = result;
        fresh.operation.updatedAt = new Date(clock()).toISOString();
        fresh.events.push({ at: fresh.operation.updatedAt, type: event, data });
        await write(fresh);
      });
    };
    try {
      const result = await runner(operationId, progress => withLock(operationId, async () => {
        const record = await read(operationId);
        if (record?.operation.status !== 'running') return;
        const at = new Date(clock()).toISOString();
        record.operation.progress = progress;
        record.operation.updatedAt = at;
        record.events.push({ at, type: 'operation.progress', data: progress });
        await write(record);
      }));
      await finish('succeeded', 'operation.succeeded', { summary: String(result && typeof result === 'object' ? (result.summary || result.buildId || result.id || '') : String(result ?? '')) }, result ?? null);
    } catch (error) {
      const failure = { code: String(error?.code || 'OPERATION_FAILED'), message: String(error?.message || error).slice(0, 400) };
      await finish('failed', 'operation.failed', failure, failure);
    } finally {
      pending.delete(operationId);
    }
  }

  async function read(operationId) {
    try { return JSON.parse(await readFile(pathOf(operationId), 'utf8')); } catch { return null; }
  }

  async function get(operationId) {
    const record = await read(operationId);
    return record?.operation || null;
  }

  async function list({ resourceId, kind } = {}) {
    const records = await loadAll();
    return records
      .map(record => record.operation)
      .filter(operation => (!resourceId || operation.resourceId === resourceId) && (!kind || operation.kind === kind))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  async function cancel(operationId) {
    return withLock(operationId, async () => {
      const record = await read(operationId);
      if (!record) throw new OperationError('OPERATION_NOT_FOUND', 'operation 不存在', { operationId });
      if (['succeeded', 'failed', 'cancelled'].includes(record.operation.status)) return record.operation;
      if (record.operation.status !== 'queued') throw new OperationError('OPERATION_ALREADY_STARTED', '操作已开始，无法撤销已发生的处理，请等待实际结果');
      record.operation.status = 'cancelled';
      record.operation.updatedAt = new Date(clock()).toISOString();
      record.events.push({ at: record.operation.updatedAt, type: 'operation.cancelled', data: {} });
      await write(record);
      return record.operation;
    });
  }

  return { ready, submit, get, list, cancel, events: async operationId => (await read(operationId))?.events || [] };
}
