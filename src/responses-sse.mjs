import { matchesDetachedResponseEvent } from './sse.mjs';

const eventPrefix = Buffer.from('event:');
const dataPrefix = Buffer.from('data:');
const startsWith = (bytes, prefix) => bytes.subarray(0, prefix.length).equals(prefix);
const join = parts => parts.length === 1 ? parts[0] : Buffer.concat(parts);

function payloadMatches(event, block) {
  if (block.some(bytes => startsWith(bytes, eventPrefix))) return false;
  const data = block.filter(bytes => startsWith(bytes, dataPrefix))
    .map(bytes => bytes.toString('utf8', dataPrefix.length).replace(/[\r\n]+$/, '')).join('\n');
  try { return matchesDetachedResponseEvent(event, JSON.parse(data)); }
  catch { return false; } // Empty or malformed data still goes to the downstream SDK.
}

/** Preserve native Responses SSE bytes. Only a detached event field needs lookahead. */
export async function* normalizeResponsesSse(body, onChunk) {
  let first = true, header, orphan, dataBlock = [];
  let parts = [], forwardingLine = false, trailingCR = false;

  function line(bytes, ending, out) {
    const blank = ending !== 0 && bytes.length === ending;
    if (orphan) {
      if (dataBlock.length || startsWith(bytes, dataPrefix)) {
        dataBlock.push(bytes);
        if (!blank) return;
        if (payloadMatches(orphan.type, dataBlock)) out.push(orphan.bytes);
        out.push(join(dataBlock));
        dataBlock = []; orphan = undefined; first = true;
        return;
      }
      orphan = undefined;
    }
    if (header) {
      if (blank) { orphan = header; header = undefined; first = true; return; }
      out.push(header.bytes);
      header = undefined;
    }
    if (first && ending && startsWith(bytes, eventPrefix)) {
      header = { bytes, type: bytes.toString('utf8', eventPrefix.length, bytes.length - ending).replace(/^ /, '') };
    } else {
      out.push(bytes);
    }
    first = blank;
  }

  function scan(bytes, out) {
    let start = 0;
    for (let i = 0; i < bytes.length; i++) {
      const byte = bytes[i];
      if (byte !== 10 && byte !== 13) continue;
      const ending = byte === 13 && bytes[i + 1] === 10 ? 2 : 1;
      i += ending - 1;
      const tail = bytes.subarray(start, i + 1);
      if (forwardingLine) {
        out.push(tail);
        forwardingLine = false;
        first = false;
      } else {
        parts.push(tail);
        line(join(parts), ending, out);
        parts = [];
      }
      start = i + 1;
    }
    if (start === bytes.length) return;
    const tail = bytes.subarray(start);
    // Ordinary fields (including heartbeats and large data lines) can stream immediately.
    const mayBeEvent = first && tail[0] === eventPrefix[0];
    if (!orphan && !parts.length && (forwardingLine || !mayBeEvent)) {
      if (header) { out.push(header.bytes); header = undefined; }
      out.push(tail);
      forwardingLine = true;
    } else {
      parts.push(tail);
    }
  }

  for await (const chunk of body) {
    if (!chunk.length) continue;
    onChunk?.();
    let bytes = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    if (trailingCR) bytes = Buffer.concat([Buffer.from('\r'), bytes]);
    trailingCR = bytes.at(-1) === 13;
    if (trailingCR) bytes = bytes.subarray(0, -1);
    const out = [];
    scan(bytes, out);
    if (out.length) yield join(out);
  }
  const out = [];
  if (trailingCR) scan(Buffer.from('\r'), out);
  if (parts.length) line(join(parts), 0, out);
  if (header) out.push(header.bytes);
  if (dataBlock.length) out.push(join(dataBlock));
  if (out.length) yield join(out);
}
