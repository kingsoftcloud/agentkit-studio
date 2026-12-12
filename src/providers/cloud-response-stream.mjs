/** Transport lifetime and per-delivery identities for cloud Responses streams. */
import { readSse } from '../sse.mjs';

export function cloudCancelledError(reason) {
  const detail = reason instanceof Error ? reason.message : String(reason || '');
  return Object.assign(new Error(detail && detail !== 'This operation was aborted' ? `云端 Agent 运行已取消：${detail}` : '云端 Agent 运行已取消'), {
    code: 'CLOUD_RUN_CANCELLED',
  });
}

export async function* readCloudEvents(body, signal) {
  if (signal?.aborted) throw cloudCancelledError(signal.reason);
  if (!body) return;
  const reader = body.getReader?.();
  if (!reader) return;
  const abort = () => { try { void reader.cancel?.(signal.reason); } catch {} };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    const chunks = {
      async *[Symbol.asyncIterator]() {
        for (;;) {
          if (signal?.aborted) throw cloudCancelledError(signal.reason);
          const { done, value } = await reader.read();
          if (signal?.aborted) throw cloudCancelledError(signal.reason);
          if (done) break;
          yield value;
        }
      },
    };
    yield* readSse(chunks, { repairDetachedResponseEvents: true });
  } catch (error) {
    if (signal?.aborted) throw cloudCancelledError(signal.reason);
    if (error instanceof SyntaxError) throw Object.assign(new Error('云端 Agent 流包含无效事件'), { code: 'CLOUD_STREAM_INVALID' });
    if (error?.code === 'UPSTREAM_STREAM_TRUNCATED') throw Object.assign(new Error('云端 Agent 流在事件结束前断开'), { code: 'CLOUD_STREAM_INCOMPLETE' });
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort);
    // A lifecycle terminal frame can precede the HTTP EOF by an arbitrary
    // delay. Release the unread transport without issuing a remote CancelRun.
    try { void reader.cancel().catch(() => {}); } catch {}
    try { reader.releaseLock?.(); } catch {}
  }
}

export const changedCloudItem = () => Object.assign(new Error('云端已接收的消息内容发生变化'), { code: 'CLOUD_STREAM_ITEM_CHANGED' });

// The same Responses item may first arrive by output index, then by item ID.
// Use an explicit pair to join them, never the visible text or arrival time.
export function cloudTextItems() {
  const byId = new Map(), byIndex = new Map(), numbered = new Map();
  let next = 0, highest = -1;
  function identify(id, index) {
    if (id == null && index == null) return;
    const named = byId.get(id), indexed = byIndex.get(index);
    const item = named || indexed || { key: next++ };
    if (named && indexed && named !== indexed || id != null && item.id != null && item.id !== id
      || index != null && item.index != null && item.index !== index) throw changedCloudItem();
    if (id != null) { item.id = id; byId.set(id, item); }
    if (index != null) { item.index = index; byIndex.set(index, item); }
    return item.key;
  }
  function replay(sequence, key, text, replace) {
    if (!Number.isSafeInteger(sequence) || sequence < 0) return false;
    if (sequence <= highest) {
      const prior = numbered.get(sequence);
      if (!prior || prior.key !== key || prior.text !== text || prior.replace !== replace) throw changedCloudItem();
      return true;
    }
    highest = sequence;
    numbered.set(sequence, { key, text, replace });
    // Bound the replay window. A deeper rewind cannot safely be appended.
    if (numbered.size > 512) numbered.delete(numbered.keys().next().value);
    return false;
  }
  return { identify, replay };
}
