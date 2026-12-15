import { SPAN_LABELS } from './local-trace-spans.mjs';

const labels = {
  ...SPAN_LABELS, 'run.started': '运行开始', 'run.completed': '运行完成', 'run.failed': '运行失败',
  'run.canceled': '运行取消', 'run.interrupted': '运行中断', exception: '异常',
};
const number = new Intl.NumberFormat('zh-CN');
const list = value => Array.isArray(value) ? value : [];
const string = value => typeof value === 'string' ? value : '';
export const isTurnTextEvent = type => type === 'turn.input' || type === 'turn.text';
export const hasEventBody = event => isTurnTextEvent(event.type) && typeof event.payload.text === 'string';
export const canShowEventBody = event => hasEventBody(event) || Boolean(event.sessionBody);

// Legacy Span events can carry their own origin inside a Trace. Only use the
// enclosing turn's transcript when the event's recorded identifiers agree.
export function matchesEventTurn(event, trace, turn) {
  for (const source of [event.raw, event.payload]) {
    if (!source) continue;
    const session = source.session_id ?? source.sessionId, run = source.run_id ?? source.runId;
    const agent = source.agent_id ?? source.agentId, number = source.turn ?? source.turnId ?? source.turn_id;
    if ((session && session !== trace.sessionId) || (run && run !== (trace.runId || trace.traceId))
      || (agent && agent !== trace.agentId) || (Number.isSafeInteger(number) && Number.isSafeInteger(turn) && number !== turn)) return false;
  }
  return true;
}

function otlpValue(value) {
  if (value?.arrayValue) return list(value.arrayValue.values).map(otlpValue);
  if (value?.kvlistValue) return attributes(value.kvlistValue.values);
  for (const key of ['stringValue', 'boolValue', 'intValue', 'doubleValue', 'bytesValue']) {
    if (value != null && Object.hasOwn(value, key)) return value[key];
  }
  return value;
}

export function attributes(value) {
  if (Array.isArray(value)) return Object.fromEntries(value.filter(item => typeof item?.key === 'string')
    .map(({ key, value: item }) => [key, otlpValue(item)]));
  return value && typeof value === 'object' ? value : {};
}

function count(value) {
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

// Usage is a per-event observation. A stream can contain several snapshots of the same request.
export function eventTokenUsage(payload) {
  const usage = payload?.usage ?? payload?.tokenUsage ?? payload;
  const input = count(usage?.inputTokens ?? usage?.input_tokens ?? usage?.prompt_tokens);
  const output = count(usage?.outputTokens ?? usage?.output_tokens ?? usage?.completion_tokens);
  const total = count(usage?.totalTokens ?? usage?.total_tokens) ?? (input !== null && output !== null ? count(input + output) : null);
  return { input, output, total };
}

function timestamp(event) {
  const value = event?.at ?? event?.timestamp ?? event?.time;
  let ms = typeof value === 'number' ? value : Date.parse(value);
  if (!Number.isFinite(ms) && /^\d{1,22}$/.test(event?.timeUnixNano ?? '')) {
    ms = Number(BigInt(event.timeUnixNano) / 1000000n);
  }
  return Number.isFinite(new Date(ms).getTime()) ? ms : null;
}

function summary(type, payload, failed) {
  const bits = [];
  if (type.startsWith('tool.')) bits.push(string(payload.name ?? payload.toolName));
  if (type.startsWith('turn.') && count(payload.chars) !== null) bits.push(number.format(payload.chars) + ' 字符');
  if (type === 'model.request') {
    bits.push(string(payload.model));
    if (count(payload.requestChars) !== null) bits.push(number.format(payload.requestChars) + ' 字符');
    if (count(payload.toolCount) !== null) bits.push(number.format(payload.toolCount) + ' 个工具');
  }
  if (type === 'resource.checked') {
    bits.push(string(payload.kind), string(payload.action));
    if (count(payload.durationMs) !== null) bits.push(number.format(payload.durationMs) + ' ms');
  }
  if (failed) bits.push(string(payload.errorCode ?? payload.code ?? payload.error?.code), string(payload.failureStage));
  return bits.filter(Boolean).join(' · ');
}

function readEvent(raw, key, span, scope, index) {
  const type = string(raw?.event_type ?? raw?.type ?? raw?.name ?? raw);
  const data = raw?.payload;
  const payload = data == null ? attributes(raw?.attributes ?? raw?.data) : typeof data === 'object' ? data : { value: data };
  const prefix = type.split('.')[0];
  const family = ['run', 'turn', 'model', 'tool'].includes(prefix) ? prefix : 'other';
  const status = payload.status ?? raw?.status;
  const failed = /(^|\.)(failed|error|exception)$/.test(type) || ['failed', 'error'].includes(string(status).toLowerCase())
    || status?.code === 2 || status?.code === 'ERROR' || payload.isError === true;
  let label = type === 'tool.completed' && failed ? labels['tool.failed'] : Object.hasOwn(labels, type) ? labels[type] : type || '事件';
  if (type === 'turn.text' && payload.operation === 'snapshot') label = '输出快照';
  if (type === 'turn.text' && payload.operation === 'append') label = '输出片段';
  const spanId = string(raw?.spanId ?? raw?.span_id ?? payload.spanId ?? payload.span_id ?? span?.spanId ?? span?.id) || null;
  const source = span ? String(span.name || span.spanName || spanId || 'Span') : spanId;
  const stream = !failed && (type === 'turn.text' && payload.operation !== 'snapshot' || type === 'turn.reasoning')
    ? JSON.stringify([type, scope, spanId, raw?.run_id ?? raw?.runId ?? payload.runId ?? payload.run_id,
      raw?.session_id ?? raw?.sessionId ?? payload.sessionId ?? payload.session_id,
      raw?.turn_id ?? raw?.turnId ?? raw?.turn ?? payload.turnId ?? payload.turn_id ?? payload.turn, raw?.source ?? payload.source,
      raw?.requestId ?? raw?.request_id ?? payload.requestId ?? payload.request_id, raw?.messageId ?? raw?.message_id ?? payload.messageId ?? payload.message_id])
    : null;
  return { key, type, label, family, failed, time: timestamp(raw), source, spanId, payload,
    summary: summary(type, payload, failed), raw, stream, index };
}

export function buildLocalTraceEvents(trace, conversation) {
  const records = [];
  const sessionBodies = new Map((conversation?.eventBodies || []).map(body => [body.eventIndex, body]));
  function append(events, scope, span) {
    list(events).forEach((raw, index) => {
      const event = readEvent(raw, scope + ':' + index, span, scope, index);
      if (scope === 'trace' && event.type === 'turn.text' && !hasEventBody(event)
        && sessionBodies.has(index) && conversation.traceId === trace.traceId && conversation.agentId === trace.agentId
        && matchesEventTurn(event, trace, conversation.turn)) event.sessionBody = sessionBodies.get(index);
      records.push(event);
    });
  }
  append(list(trace?.events).length ? trace.events : trace?.event, 'trace');
  list(trace?.spans).forEach((span, index) => append(span?.events, 'span:' + index, span));
  records.sort((a, b) => (a.time ?? Infinity) - (b.time ?? Infinity) || 0);
  const groups = [];
  let previous;
  for (const event of records) {
    if (event.stream && event.stream === previous?.stream && event.index === previous.index + 1) {
      groups.at(-1).events.push(event);
    } else {
      const { key, type, label, family, failed, summary } = event;
      groups.push({ key, type, label, family, failed, summary, events: [event] });
    }
    previous = event;
  }
  for (const group of groups) {
    if (group.events.length === 1) continue;
    if (group.events.every(event => event.sessionBody)) {
      const chunks = group.events.filter(event => event.sessionBody.operation === 'append').length;
      const snapshots = group.events.length - chunks;
      group.summary = [chunks && chunks + ' 个输出片段', snapshots && snapshots + ' 条完整回复'].filter(Boolean).join(' · ');
      continue;
    }
    // The local producer records both append lengths and a final full-text snapshot.
    const sample = group.events.slice(0, 3).map(event => count(event.payload.chars));
    group.summary = sample.every(n => n !== null)
      ? '各条长度 ' + sample.map(n => number.format(n)).join('、') + (group.events.length > sample.length ? '…' : '') + ' 字符' : '';
  }
  return groups;
}
