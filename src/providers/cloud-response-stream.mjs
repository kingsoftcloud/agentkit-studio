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
          // Only the transport read is ambiguous. Keep malformed frames,
          // explicit cloud failures and identity rejections distinguishable.
          let chunk;
          try { chunk = await reader.read(); }
          catch { throw Object.assign(new Error('云端 Agent 流连接中断'), { code: 'SERVER_UNAVAILABLE' }); }
          const { done, value } = chunk;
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

export const changedCloudItem = () => Object.assign(new Error('云端回复与已接收的内容不一致，请核对本轮结果。'), { code: 'CLOUD_STREAM_ITEM_CHANGED' });

const cloudPartKey = (kind, item, part) => JSON.stringify([kind, item, part ?? 0]);

function binding(outer, inner) {
  if (outer != null && inner != null && outer !== inner) throw changedCloudItem();
  return outer ?? inner;
}

function messageParts(item) {
  if (item?.type !== 'message' || item.role != null && item.role !== 'assistant') return [];
  if (item.status != null && item.status !== 'completed' || !Array.isArray(item.content)) throw changedCloudItem();
  const content = [];
  for (const [position, part] of item.content.entries()) {
    if (part?.type !== 'output_text') continue;
    if (typeof part.text !== 'string') throw changedCloudItem();
    binding(item.id, part.item_id);
    binding(position, part.content_index);
    content.push([position, part.text]);
  }
  return content;
}

// Some producers close only the content part or the output item and then
// send a bare response.completed. Use the same slots as output_text.done.
export function* cloudDoneParts(event) {
  const type = event.type || event.event;
  if (type === 'response.content_part.done' && event.part?.type === 'output_text') {
    if (typeof event.part.text !== 'string') throw changedCloudItem();
    yield { item_id: binding(event.item_id, event.part.item_id), output_index: binding(event.output_index, event.part.output_index),
      content_index: binding(event.content_index, event.part.content_index), text: event.part.text };
  } else if (type === 'response.output_item.done' && event.item?.content != null) {
    for (const [position, text] of messageParts(event.item)) {
      yield { item_id: binding(event.item_id, event.item.id), output_index: binding(event.output_index, event.item.output_index),
        content_index: position, text };
    }
  }
}

// Managed responses can contain completed messages from earlier tool steps,
// with output_text describing just the last attempt. Preserve message and
// content positions, including equal text in distinct slots.
function assistantOutput(output, identify) {
  if (!Array.isArray(output)) return;
  const messages = new Map(), parts = new Map(), starts = new Set();
  let body = '';
  for (const [index, item] of output.entries()) {
    const content = messageParts(item);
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

// Use explicit item IDs and output indices whenever present. Legacy streams
// can omit a binding, but a snapshot must never guess between two candidates.
export function cloudTextItems() {
  const byId = new Map(), byIndex = new Map(), numbered = new Map();
  const sole = new Map(), parts = new Map(), delivered = [];
  let next = 0, highest = -1;
  function identify(id, index, kind = 'text', snapshot = false) {
    const single = sole.get(kind);
    if (id == null && index == null && single === null) throw changedCloudItem();
    const named = byId.get(id), indexed = byIndex.get(index);
    const implicit = single && (id == null && index == null || single.id == null && single.index == null
      || snapshot && (id == null || single.id == null) && (index == null || single.index == null));
    const item = named || indexed || (implicit ? single : { key: next++, kind });
    if (item.kind !== kind || named && indexed && named !== indexed || id != null && item.id != null && item.id !== id
      || index != null && item.index != null && item.index !== index) throw changedCloudItem();
    if (id != null) { item.id = id; byId.set(id, item); }
    if (index != null) { item.index = index; byIndex.set(index, item); }
    sole.set(kind, single === undefined || single === item ? item : null);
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
  // A reasoning block can interrupt one logical text part. Track the latter
  // independently of how many native blocks the renderer has opened.
  function update(kind, event, done) {
    const value = done ? event.text : event.delta;
    if (value == null) return;
    if (typeof value !== 'string') throw changedCloudItem();
    const snapshot = done || event.replace === true;
    const identity = identify(event.item_id, event.output_index, kind, snapshot);
    const key = cloudPartKey(kind, identity, event.content_index ?? event.summary_index);
    if (!done && replay(event.sequence_number, key, value, snapshot)) return;
    const part = parts.get(key) || { key, text: '' };
    if (part.done && !done) throw changedCloudItem();
    const previous = part.text;
    if (done) part.done = true;
    parts.set(key, part);
    if (snapshot && value === previous || !snapshot && !value) return;
    const replace = snapshot && !value.startsWith(previous);
    if (replace && (event.replace !== true || !value)) throw changedCloudItem();
    if (kind === 'text') {
      if (!previous) delivered.push(part);
      else if (delivered.at(-1) !== part) throw changedCloudItem();
    }
    part.text = snapshot ? value : previous + value;
    return replace ? { key, previous, replacement: value } : { key, delta: snapshot ? value.slice(previous.length) : value };
  }

  function remainder(event) {
    const response = event.response;
    if ([event.status, response?.status].some(status => status != null && status !== 'completed')) throw changedCloudItem();
    const flat = response?.output_text ?? event.output_text;
    if (flat != null && typeof flat !== 'string') throw changedCloudItem();
    if (response?.output_text != null && event.output_text != null && response.output_text !== event.output_text) throw changedCloudItem();
    // A terminal array may omit incomplete tools. An explicit item ID keeps
    // its original output index even when array positions have shifted.
    const resolve = (item, index) => identify(item.id, item.output_index ?? byId.get(item.id)?.index ?? index);
    const snapshot = assistantOutput(response?.output ?? event.output, resolve);
    if (response?.output != null && event.output != null) {
      const mirror = assistantOutput(event.output, resolve);
      if (snapshot?.parts.size !== mirror?.parts.size) throw changedCloudItem();
      for (const [key, part] of mirror?.parts || []) {
        const original = snapshot.parts.get(key);
        if (original?.offset !== part.offset || original.text !== part.text) throw changedCloudItem();
      }
    }
    if (snapshot && flat && (!snapshot.body.endsWith(flat)
      || !snapshot.starts.has(snapshot.body.length - flat.length))) throw changedCloudItem();
    const body = snapshot?.body ?? flat;
    if (body == null || body === '') return '';
    let offset = 0;
    for (const part of delivered) {
      if (snapshot) {
        const target = snapshot.parts.get(part.key);
        if (target?.offset !== offset || !target.text.startsWith(part.text)) throw changedCloudItem();
      }
      if (!body.startsWith(part.text, offset)) throw changedCloudItem();
      offset += part.text.length;
    }
    return body.slice(offset);
  }
  return { identify, update, remainder };
}
