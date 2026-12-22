import { matchesEventTurn, isSegmentedCall } from './local-trace-event-data.mjs';

// A Trace without a matching session may still contain a settled exchange.
// Keep it on the run rather than implying a measured model call.
function recordedExchange(events) {
  const inputs = events.filter(e => e.event_type === 'turn.input' && e.payload?.operation === 'input');
  const replies = events.filter(e => e.event_type === 'turn.text' && e.payload?.operation === 'snapshot');
  if (!inputs.length || replies.length !== 1 || ![...inputs, ...replies].every(e => typeof e.payload.text === 'string')) return;
  return { inputs: inputs.map(e => e.payload), replies: replies.map(e => e.payload) };
}

// Preserve native/custom trees. Only replace the old DSH point projection
// when the same turn has actual call records, never by timestamp proximity.
export function localCallTree(trace, conversation) {
  const spans = trace.spans ?? [];
  const root = spans.find(s => s?.name === 'run' && !s.parentSpanId);
  if (!root || !trace.traceId?.startsWith('dsh_') || trace.executionLocation !== 'local') return trace;
  const saved = spans.some(s => s?.kind === 'STEP');
  const recovered = conversation?.traceId === trace.traceId && conversation.agentId === trace.agentId
    ? conversation.calls ?? [] : [];
  const events = (trace.events ?? []).filter(e => e && matchesEventTurn({ raw: e, payload: e.payload }, trace, conversation?.turn));
  const exchange = !conversation?.messages?.length && recordedExchange(events);
  if (!saved && !recovered.length) {
    const flat = spans.every(s => s === root || (s.parentSpanId === root.spanId && s.startedAt === s.endedAt
      && ['turn.input', 'turn.text', 'model.usage'].includes(s.name)));
    if (!exchange || !flat) return trace;
    return { ...trace, spans: [{ ...root, kind: 'AGENT', status: trace.status, events, exchange, summaryOnly: true }] };
  }
  const byId = new Map(recovered.map(s => [s.spanId, s]));
  const savedCalls = spans.filter(s => ['STEP', 'LLM', 'TOOL'].includes(s.kind));
  const projected = new Set(savedCalls);
  // Earlier versions saved a single aggregate model span. Upgrade that
  // step only when the same committed message and deterministic IDs match.
  const calls = saved ? savedCalls.flatMap(span => {
    if (span.kind !== 'LLM' || span.attributes?.timing !== 'step') return [span];
    const model = byId.get(span.spanId);
    if (!model || model.parentSpanId !== span.parentSpanId || model.sourceSeq !== span.sourceSeq
      || model.attributes.step !== span.attributes.step || !Number.isSafeInteger(model.sourceSeq)
      || savedCalls.some(s => s !== span && s.parentSpanId === span.parentSpanId)) return [span];
    const children = recovered.filter(s => s.parentSpanId === span.parentSpanId);
    return isSegmentedCall(model) ? children : [span, ...children.filter(s => s.kind === 'TOOL' && s.sourceSeq != null)];
  }) : recovered;
  const other = spans.filter(s => s !== root && !projected.has(s) &&
    !(/^(turn|tool|model)\./.test(s.name) && s.startedAt === s.endedAt && s.parentSpanId === root.spanId));
  const result = [{ ...root, kind: 'AGENT', status: trace.status, exchange,
    events: events.filter(e => e.event_type?.startsWith('run.')) }];
  for (const span of calls) {
    const body = byId.get(span.spanId);
    const same = body && body.sourceSeq === span.sourceSeq && body.attributes.callId === span.attributes.callId
      && body.kind === span.kind && body.attributes.step === span.attributes.step;
    const attached = events.filter(e => {
      if (e.spanId || e.span_id) return (e.spanId ?? e.span_id) === span.spanId;
      if (span.kind === 'TOOL') return e.event_type?.startsWith('tool.') && e.payload?.callId === span.attributes.callId;
      return span.kind === 'LLM' && !isSegmentedCall(span) && Number.isSafeInteger(span.sourceSeq)
        && ['model.usage', 'turn.reasoning'].includes(e.event_type) && e.payload?.sourceSeq === span.sourceSeq;
    });
    if (same && body.events) attached.push(...body.events);
    result.push({ ...span, parentSpanId: span.parentSpanId || root.spanId, events: attached,
      ...(same && { inputs: body.inputs, outputs: body.outputs, reasoning: body.reasoning }) });
  }
  const steps = new Map(result.filter(s => s.kind === 'STEP').map(s => [s.spanId, s]));
  // 子调用的事件会汇总到步骤上，先标记没有独立事件的单步分组。
  if (steps.size === 1) {
    const [step] = steps.values();
    if (!step.events.length) step.groupOnly = true;
  }
  for (const call of result) {
    const step = steps.get(call.parentSpanId);
    if (step) step.events.push(...call.events);
  }
  for (const step of steps.values()) step.events.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return { ...trace, spans: [...result, ...other] };
}
