import { CODEX_TOOL_EVENT } from '../../providers/codex-tool-events.mjs';
import { codexSegments } from './codex-call-segments.mjs';
import { createHash } from 'node:crypto';
import { traceIdentifier } from '../../cloud-chat-contract.mjs';
import { traceTextPreview } from '../../observability-content.mjs';
import { textOf, isDshUserMessageEvent } from '../../providers/dsh-messages.mjs';
import { dshUsageTotals } from '../../telemetry/host-run.mjs';

const iso = time => new Date(time).toISOString();
// Bound metadata independently of message previews and streaming samples.
export const MAX_CALL_DETAILS = 1024;

// pi-ai can join the provider call and item IDs with "|". Keep the full
// identity for matching, without admitting compound IDs as run or file IDs.
export function traceToolCallId(value) {
  if (typeof value !== 'string' || !value.includes('|')) return traceIdentifier(value);
  const parts = value.split('|', 3);
  if (parts.length === 2 && parts.every(traceIdentifier))
    return 'call_' + createHash('sha256').update(value).digest('hex');
}

export function resultCallId(data) {
  return traceToolCallId(data.message?.source?.callId ?? data.message?.toolCallId ?? data.callId);
}

// Match DSH Chat's finalized reasoning blocks and signature suppression.
// Never inspect provider metadata, attempt streams or encrypted content.
export function visibleReasoning(event) {
  const { message, interrupted } = event.data ?? {};
  const isHidden = ({ hidden, internal, visible, redacted, encrypted, encryptedContent, encrypted_content, visibility }) =>
    hidden || internal || visible === false || redacted || encrypted || encryptedContent || encrypted_content
    || (visibility && visibility !== 'public');
  if (event.type !== 'assistant/message' || interrupted || message?.role !== 'assistant'
    || isHidden(message)
    || message.source?.kind !== 'model' || !Array.isArray(message.content)
    || (event.surfaceOp && event.surfaceOp !== 'append')) return '';
  return message.content.flatMap(block => {
    if (block?.type !== 'reasoning' || typeof block.text !== 'string' || isHidden(block)) return [];
    const text = block.text.replace(/^<signature>[\s\S]*?<\/signature>[\r\n]*/, '');
    return !text.trim() || '<signature>'.startsWith(text) || text.includes('<signature>') ? [] : [text];
  }).join('\n');
}

// Fold a single, already validated DSH turn. Only the session reader requests
// bodies. Tool parameters and results must never enter the Trace file or OTLP.
export function createLocalCallSpans(traceId, { previews = false, includeReasoning = false } = {}) {
  const spans = [], tools = new Map();
  let step, attempt, inputs = [], budget = 64000, summaryBudget = 64000;
  let truncated = false;
  function full() {
    if (spans.length >= MAX_CALL_DETAILS) truncated = true;
    return truncated;
  }
  function add(kind, name, time, key, attributes) {
    const span = {
      spanId: createHash('sha256').update(traceId + ':' + key).digest('hex').slice(0, 16),
      kind, name, startedAt: iso(time), attributes, status: 'UNSET',
    };
    spans.push(span);
    return span;
  }
  function preview(label, text) {
    if (!previews || !text || budget <= 0) return [];
    const body = traceTextPreview(text);
    budget -= body.text.length;
    return [{ label, ...body }];
  }
  function finish(span, time, status) {
    if (time >= Date.parse(span.startedAt)) span.endedAt = iso(time);
    span.status = status;
  }
  function beginRequest() {
    if (!step || full()) return;
    const span = model(Date.now(), 'request');
    return status => finish(span, Date.now(), status);
  }
  function model(time, basis) {
    const index = ++step.count;
    attempt = add('LLM', '模型调用', time, 'model:' + step.number + ':' + index,
      { step: step.number, attempt: index, timing: basis });
    attempt.parentSpanId = step.node.spanId;
    return attempt;
  }
  function attachSummary(span, event) {
    if (!previews || !includeReasoning || summaryBudget <= 0
      || event.data.step !== step.number || !Number.isSafeInteger(event.data.turn)) return;
    const summary = visibleReasoning(event);
    if (!summary) return;
    span.reasoning = { ...traceTextPreview(summary), chars: summary.length };
    summaryBudget -= span.reasoning.text.length;
  }
  function toolSpan(callId, name, time, seq, data) {
    const span = add('TOOL', name, time, 'tool:' + seq, { step: step.number, callId });
    span.parentSpanId = step.node.spanId;
    if (previews) span.inputs = preview('工具参数', data.arguments);
    tools.set(callId, span);
    return span;
  }
  function codexTool({ data, seq, time }) {
    const callId = traceToolCallId(data.callId);
    if (!callId || typeof data.name !== 'string' || !/^[\w.:-]+(?:\/[\w.:-]+)?$/.test(data.name) || data.name.length > 128) return;
    const { phase, name, itemTime, turnStartedAt, modelIndex } = data;
    const at = Number.isSafeInteger(itemTime) && itemTime >= step.time && itemTime <= time ? itemTime : time;
    if (phase === 'started' && !tools.has(callId) && !full()) {
      const span = toolSpan(callId, name, at, seq, data);
      span.sourceSeq = seq;
      if (itemTime == null) span.attributes.timing = 'card';
      step.cards.push({ span, time, turnStartedAt, modelIndex });
      return;
    }
    const span = tools.get(callId);
    if (!span || span.endedAt || span.name !== name || !['completed', 'failed'].includes(phase)
      || !step.cards.some(card => card.span === span)) {
      step.ambiguous = true;
      return;
    }
    // Original command cards stored the executor duration in their second,
    // structured block. The first block is untrusted stdout.
    let end = at;
    if (name === 'codex/command' && span.attributes.timing === 'card' && data.content?.length === 2) {
      const metadata = data.content[1]?.text;
      if (typeof metadata === 'string' && metadata.length < 512) {
        try {
          const { durationMs } = JSON.parse(metadata);
          const start = Date.parse(span.startedAt);
          if (Number.isSafeInteger(durationMs) && durationMs >= 0 && start + durationMs <= at) {
            end = start + durationMs;
            delete span.attributes.timing;
          }
        } catch { /* No typed duration on older cards. */ }
      }
    }
    finish(span, end, phase === 'failed' ? 'ERROR' : 'OK');
    if (previews) {
      const blocks = Array.isArray(data.content) ? data.content : [];
      span.outputs = preview('工具结果', blocks.filter(b => b?.type === 'text').map(b => b.text).join('\n'));
    }
  }
  function splitCodex(event) {
    if (attempt || !step.cards.length || step.ambiguous || step.cards.length !== tools.size) return false;
    const segments = codexSegments(event, step, step.cards);
    if (!segments || spans.length + segments.length > MAX_CALL_DETAILS) return false;
    const { message } = event.data;
    for (const part of segments) {
      const span = model(part.start, step.cards[0].turnStartedAt == null ? 'usage' : 'item');
      span.name = traceIdentifier(message.source.model) || span.name;
      span.sourceSeq = event.seq;
      Object.assign(span.attributes, part.usage);
      finish(span, part.end, 'OK');
      if (previews) {
        span.events = [{ event_type: 'model.usage', spanId: span.spanId, at: iso(part.time),
          payload: { sourceSeq: event.seq, usage: part.usage } }];
        const partial = { ...message, content: part.content };
        span.inputs = inputs;
        span.outputs = preview('模型输出', textOf(partial));
        attachSummary(span, { ...event, data: { ...event.data, message: partial } });
        if (span.reasoning) span.events.push({ event_type: 'turn.reasoning', spanId: span.spanId, at: iso(part.summaryAt ?? part.end),
          payload: { sourceSeq: event.seq, chars: span.reasoning.chars, operation: 'snapshot' } });
        inputs = [];
        for (const tool of part.tools) {
          span.outputs.push({ label: '请求工具', text: tool.name, toolCallId: tool.attributes.callId });
          if (tool.outputs?.length) inputs.push({ ...tool.outputs[0], label: tool.name + ' 返回' });
        }
      }
    }
    attempt = undefined;
    step.time = event.time;
    return true;
  }
  function observe(event) {
    const { type, data = {}, time, seq } = event;
    if (!Number.isFinite(time) || Math.abs(time) > 8.64e15 || !Number.isSafeInteger(seq) || (event.surfaceOp && event.surfaceOp !== 'append')) return;
    if (type === 'step/start') {
      step = undefined;
      if (!Number.isSafeInteger(data.step) || full()) return;
      const node = add('STEP', '第 ' + data.step + ' 步', time, 'step:' + seq, { step: data.step });
      step = { number: data.step, time, count: 0, node, cards: [] };
      attempt = undefined;
      tools.clear();
      return;
    }
    if (type === 'user/message' && previews && isDshUserMessageEvent(data)) {
      inputs.push(...preview('用户输入', textOf(data.message ?? data)));
      return;
    }
    if (!step || (data.step !== undefined && data.step !== step.number)) return;
    if (type === CODEX_TOOL_EVENT) {
      codexTool(event);
    } else if (type === 'step/end') {
      const children = spans.filter(s => s.parentSpanId === step.node.spanId);
      const status = children.some(s => s.status === 'ERROR') ? 'ERROR'
        : children.length && children.every(s => s.status === 'OK') ? 'OK' : 'UNSET';
      finish(step.node, time, status);
      step = undefined;
    } else if (type === 'assistant/message' || type === 'assistant/attempt') {
      if (!attempt && full()) return;
      if (splitCodex(event)) return;
      const span = attempt ?? model(step.time, 'step');
      const message = data.message;
      const status = data.interrupted ? '中断' : type === 'assistant/attempt' ? '未提交' : 'OK';
      if (!span.endedAt) finish(span, time, status);
      if (data.interrupted) span.status = status;
      span.sourceSeq = seq;
      if (previews) {
        span.events = [{ event_type: type, at: iso(time), payload: { seq, step: step.number } }];
        if (inputs.length && type === 'assistant/message') span.inputs = inputs.slice();
      }
      const name = traceIdentifier(message?.source?.model);
      if (name) span.name = name;
      Object.assign(span.attributes, dshUsageTotals(data.usage));
      if (previews && message?.role === 'assistant' && !data.interrupted) {
        const blocks = Array.isArray(message.content) ? message.content : [];
        span.outputs = preview('模型输出', textOf(message));
        for (const block of blocks) {
          if (block?.type !== 'tool-call') continue;
          const [request] = preview('请求工具', traceIdentifier(block.name));
          if (!request) continue;
          if (type === 'assistant/message') request.toolCallId = traceToolCallId(block.id ?? block.callId);
          span.outputs.push(request);
        }
        attachSummary(span, event);
      }
      if (type === 'assistant/message') inputs = [];
      attempt = undefined;
      step.time = time;
    } else if (type === 'tool/call' && !full()) {
      const callId = traceToolCallId(data.callId);
      if (!callId || tools.has(callId)) return;
      toolSpan(callId, traceIdentifier(data.name) || '工具调用', time, seq, data);
    } else if (type === 'tool/result') {
      const message = data.message;
      const span = tools.get(resultCallId(data));
      if (!span || span.endedAt || span.parentSpanId !== step.node.spanId) return;
      finish(span, time, message?.isError || data.error ? 'ERROR' : 'OK');
      if (previews) {
        const blocks = Array.isArray(message?.content) ? message.content : [];
        const text = blocks.filter(b => b?.type === 'tool-result').map(textOf).join('\n') || textOf(message);
        span.outputs = preview('工具结果', text);
        if (span.outputs.length) inputs.push({ ...span.outputs[0], label: span.name + ' 返回' });
      }
    }
  }
  function result() {
    if (!spans.some(s => s.kind !== 'STEP')) return [];
    if (spans.some(s => s.attributes.timing === 'usage' || s.attributes.timing === 'item'))
      return spans.toSorted((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
    return spans;
  }
  return { observe, beginRequest, result, get truncated() { return truncated; } };
}
