import { createHash } from 'node:crypto';
import { traceIdentifier } from '../../cloud-chat-contract.mjs';
import { traceTextPreview } from '../../observability-content.mjs';
import { textOf, isDshUserMessageEvent } from '../../providers/dsh-messages.mjs';
import { dshUsageTotals } from '../../telemetry/host-run.mjs';

const iso = time => new Date(time).toISOString();
const LIMIT = 256;

// Fold a single, already validated DSH turn. Only the session reader requests
// bodies. Tool parameters and results must never enter the Trace file or OTLP.
export function createLocalCallSpans(traceId, { previews = false } = {}) {
  const spans = [], tools = new Map();
  let step, attempt, inputs = [], budget = 64000;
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
    if (!step || spans.length >= LIMIT) return;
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
  function observe(event) {
    const { type, data = {}, time, seq } = event;
    if (!Number.isFinite(time) || Math.abs(time) > 8.64e15 || !Number.isSafeInteger(seq) || (event.surfaceOp && event.surfaceOp !== 'append')) return;
    if (type === 'step/start') {
      step = undefined;
      if (!Number.isSafeInteger(data.step) || spans.length >= LIMIT) return;
      const node = add('STEP', '第 ' + data.step + ' 步', time, 'step:' + seq, { step: data.step });
      step = { number: data.step, time, count: 0, node };
      attempt = undefined;
      tools.clear();
      return;
    }
    if (type === 'user/message' && previews && isDshUserMessageEvent(data)) {
      inputs.push(...preview('用户输入', textOf(data.message ?? data)));
      return;
    }
    if (!step || (data.step !== undefined && data.step !== step.number)) return;
    if (type === 'step/end') {
      const children = spans.filter(s => s.parentSpanId === step.node.spanId);
      const status = children.some(s => s.status === 'ERROR') ? 'ERROR'
        : children.length && children.every(s => s.status === 'OK') ? 'OK' : 'UNSET';
      finish(step.node, time, status);
      step = undefined;
    } else if (type === 'assistant/message' || type === 'assistant/attempt') {
      if (!attempt && spans.length >= LIMIT) return;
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
        const calls = blocks.filter(b => b?.type === 'tool-call').map(b => traceIdentifier(b.name)).filter(Boolean);
        span.outputs = [...preview('模型输出', textOf(message)), ...preview('请求工具', calls.join('、'))];
      }
      if (type === 'assistant/message') inputs = [];
      attempt = undefined;
      step.time = time;
    } else if (type === 'tool/call' && spans.length < LIMIT) {
      const callId = traceIdentifier(data.callId);
      if (!callId || tools.has(callId)) return;
      const span = add('TOOL', traceIdentifier(data.name) || '工具调用', time, 'tool:' + seq, { step: step.number, callId });
      span.parentSpanId = step.node.spanId;
      if (previews) span.inputs = preview('工具参数', data.arguments);
      tools.set(callId, span);
    } else if (type === 'tool/result') {
      const message = data.message;
      const span = tools.get(message?.source?.callId ?? data.callId);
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
    return spans;
  }
  return { observe, beginRequest, result };
}
