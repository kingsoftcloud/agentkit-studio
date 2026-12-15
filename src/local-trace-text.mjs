import { TRACE_TEXT_MAX_BYTES, traceTextPreview } from './observability-content.mjs';

export function hasLocalTurnBody(event) {
  const type = event?.event_type || event?.type;
  const operation = event?.payload?.operation;
  return typeof event?.payload?.text === 'string' && (type === 'turn.input' && operation === 'input'
    || type === 'turn.text' && (operation === 'append' || operation === 'snapshot'));
}

export function withoutLocalTurnBody(event) {
  if (!hasLocalTurnBody(event)) return event;
  const { text, truncated, ...payload } = event.payload;
  return { ...event, payload };
}

export function localInputPayload(text) {
  return { chars: text.length, operation: 'input', ...traceTextPreview(text) };
}

// Keep original offsets until the complete visible message has been redacted.
// A credential can span several deltas. Sanitizing each delta in isolation
// would expose its parts even when the snapshot was properly redacted.
export function createLocalOutputCapture() {
  let length = 0, prefix = '';
  const fragments = [];
  return {
    append(text) {
      const payload = { chars: text.length, operation: 'append' };
      if (text.length && prefix.length < TRACE_TEXT_MAX_BYTES) {
        fragments.push({ start: length, payload });
        prefix += text.slice(0, TRACE_TEXT_MAX_BYTES - prefix.length);
      }
      length += text.length;
      return payload;
    },
    settle(text) {
      const preview = traceTextPreview(text);
      const visible = preview.truncated ? preview.text.slice(0, -1) : preview.text;
      if (length === text.length && text.startsWith(visible) && prefix.startsWith(visible)) {
        for (const { start, payload } of fragments) {
          if (start >= visible.length) break;
          const part = visible.slice(start, start + payload.chars);
          if (!part.isWellFormed()) continue;
          if (part.length === payload.chars) payload.text = part;
          else Object.assign(payload, { text: part + '…', truncated: true });
        }
      }
      length = 0;
      prefix = '';
      fragments.length = 0;
      return { chars: text.length, operation: 'snapshot', ...preview };
    },
  };
}
