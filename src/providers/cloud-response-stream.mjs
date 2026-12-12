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

export const cloudPartKey = (kind, item, part) => JSON.stringify([kind, item, part ?? 0]);

// Managed responses can contain completed messages from earlier tool steps,
// with output_text describing just the last attempt. Preserve message and
// content positions, including equal text in distinct slots.
function assistantOutput(output, identify) {
  if (!Array.isArray(output)) return;
  const messages = new Map(), parts = new Map(), starts = new Set();
  let body = '';
  for (const [index, item] of output.entries()) {
    if (item?.type !== 'message' || item.role != null && item.role !== 'assistant') continue;
    if (item.status != null && item.status !== 'completed' || !Array.isArray(item.content)) throw changedCloudItem();
    const content = [];
    for (const [position, part] of item.content.entries()) {
      if (part?.type !== 'output_text') continue;
      if (typeof part.text !== 'string') throw changedCloudItem();
      content.push([position, part.text]);
    }
    if (!content.length) continue;
    const id = identify(item, index);
    const signature = JSON.stringify(content);
    if (messages.has(id)) {
      if (messages.get(id) !== signature) throw changedCloudItem();
      continue;
    }
    messages.set(id, signature);
    starts.add(body.length);
    for (const [position, text] of content) {
      parts.set(cloudPartKey('text', id, position), { offset: body.length, text });
      body += text;
    }
  }
  if (parts.size) return { body, parts, starts };
}

// The same Responses item may first arrive by output index, then by item ID.
// Use an explicit pair to join them, never the visible text or arrival time.
export function cloudTextItems() {
  const byId = new Map(), byIndex = new Map(), numbered = new Map();
  const delivered = [];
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
  // Track the authoritative native blocks, not just the last delta. A replace
  // can update an open block without emitting any additional delta.
  function remember(state, key) {
    if (state.currentKind !== 'text') return;
    const last = delivered.at(-1);
    if (last?.index === state.currentIndex) last.text = state.currentText;
    else delivered.push({ index: state.currentIndex, key, text: state.currentText });
  }

  function remainder(event) {
    const response = event.response;
    const flat = response?.output_text ?? event.output_text;
    if (response?.output_text != null && event.output_text != null && response.output_text !== event.output_text) throw changedCloudItem();
    // A terminal array may omit incomplete tools. An explicit item ID keeps
    // its original output index even when array positions have shifted.
    const resolve = (item, index) => identify(item.id, item.output_index ?? byId.get(item.id)?.index ?? index);
    const snapshot = assistantOutput(response?.output ?? event.output, resolve);
    if (snapshot && flat && (typeof flat !== 'string' || !snapshot.body.endsWith(flat)
      || !snapshot.starts.has(snapshot.body.length - flat.length))) throw changedCloudItem();
    const body = snapshot?.body ?? flat;
    if (body == null || body === '') return '';
    if (typeof body !== 'string') throw changedCloudItem();
    let offset = 0;
    for (const block of delivered) {
      if (snapshot && block.key != null) {
        const part = snapshot.parts.get(block.key);
        if (part?.offset !== offset || !part.text.startsWith(block.text)) throw changedCloudItem();
      }
      if (!body.startsWith(block.text, offset)) throw changedCloudItem();
      offset += block.text.length;
    }
    return body.slice(offset);
  }
  return { identify, replay, remember, remainder };
}
