import { isDeepStrictEqual } from 'node:util';
import { createLocalOutputCapture } from '../../local-trace-text.mjs';

const isProjected = name => /^(?:tool|turn|model)\./.test(name) || name === 'resource.checked';
const typeOf = event => event?.event_type || event?.type;

// Older Spans have no event index. Replay the original projection order and
// verify each row, including when several output events share a time and size.
function projectedSpanIds(trace) {
  const spans = Array.isArray(trace.spans) ? trace.spans : [];
  const roots = spans.filter(span => span.name === 'run' && !span.parentSpanId);
  if (roots.length !== 1 || roots[0].attributes?.['session.id'] !== trace.sessionId
    || roots[0].attributes?.['run.id'] !== trace.runId) return;
  const children = spans.filter(span => isProjected(span.name));
  const events = trace.events.map((event, index) => ({ event, index })).filter(({ event }) => isProjected(typeOf(event)));
  if (children.length !== events.length || new Set(spans.map(span => span.spanId)).size !== spans.length) return;
  const ids = new Map();
  for (const [i, { event, index }] of events.entries()) {
    const span = children[i];
    if (!span.spanId || span.parentSpanId !== roots[0].spanId || span.name !== typeOf(event)
      || (span.eventIndex !== undefined && span.eventIndex !== index) || !event.at
      || span.startedAt !== event.at || span.endedAt !== event.at
      || !isDeepStrictEqual(span.attributes, { seq: event.seq || 0, ...event.payload })) return;
    ids.set(index, span.spanId);
  }
  return ids;
}

export function isCountOnlyOutput(event) {
  return typeOf(event) === 'turn.text' && Number.isSafeInteger(event.payload?.chars) && event.payload.chars > 0
    && Object.keys(event.payload).length === 1;
}

export function legacyTraceOutput(trace, data, expandStream) {
  if (!expandStream || !Array.isArray(data.stream) || !Array.isArray(trace.events) || data.message.source?.kind !== 'model'
    || !Array.isArray(data.message.content) || !['completed', 'succeeded'].includes(trace.status)
    || !trace.runId || typeOf(trace.events[0]) !== 'run.started' || typeOf(trace.events.at(-1)) !== 'run.completed'
    || trace.events.some(event => event.run_id !== trace.runId || event.session_id !== trace.sessionId)) return;
  const outputs = trace.events.map((event, index) => ({ event, index })).filter(({ event }) => typeOf(event) === 'turn.text');
  if (outputs.length < 2 || outputs.some(({ event }) => !isCountOnlyOutput(event))) return;
  let chunks;
  try { chunks = expandStream(data.stream).map(frame => frame.chunk); } catch { return; }
  const finish = chunks.at(-1);
  if (finish?.type !== 'finish' || finish.reason?.kind !== 'stop') return;
  const fragments = [], open = new Map(), ended = new Set();
  for (const chunk of chunks) {
    const index = chunk.index, block = data.message.content[index];
    if (chunk.type === 'finish' && chunk !== finish) return;
    if (chunk.type === 'block-start' && chunk.blockType === 'text') {
      if (!Number.isSafeInteger(index) || block?.type !== 'text' || open.has(index) || ended.has(index)) return;
      open.set(index, []);
    } else if (chunk.type === 'text-delta') {
      if (!open.has(index) || typeof chunk.text !== 'string') return;
      if (!chunk.text.length) continue;
      if (outputs[fragments.length]?.event.payload.chars !== chunk.text.length) return;
      open.get(index).push(chunk.text);
      fragments.push(chunk.text);
    } else if (chunk.type === 'block-end' && (open.has(index) || chunk.block?.type === 'text')) {
      if (!open.has(index) || chunk.block?.type !== 'text' || chunk.block.text !== block.text
        || open.get(index).join('') !== block.text) return;
      open.delete(index);
      ended.add(index);
    }
  }
  const textBlocks = data.message.content.filter(block => block?.type === 'text');
  const text = textBlocks.map(block => block.text).join('');
  if (open.size || ended.size !== textBlocks.length || fragments.length + 1 !== outputs.length
    || text.length !== outputs.at(-1).event.payload.chars || fragments.join('') !== text) return;
  const capture = createLocalOutputCapture();
  const payloads = fragments.map(fragment => capture.append(fragment));
  payloads.push(capture.settle(text));
  const ids = projectedSpanIds(trace);
  return payloads.flatMap(({ operation, text, truncated }, i) => {
    if (typeof text !== 'string') return [];
    const eventIndex = outputs[i].index, spanId = ids?.get(eventIndex);
    return [{ eventIndex, ...(spanId && { spanId }), operation, text, ...(truncated && { truncated }) }];
  });
}
