import { dshUsageTotals } from '../../telemetry/host-run.mjs';

// The App Server emits cumulative usage once per completed generation. DSH
// commits one assistant message for the entire turn. Only read structural
// frames here. Text and public summaries come from the finalized message.
export function codexSegments(event, step, tools) {
  const { stream, message, usage, interrupted, turn } = event.data;
  const blocks = message?.content;
  if (!tools.length || interrupted || event.type !== 'assistant/message' || step.count
    || event.data.step !== step.number || !Number.isSafeInteger(turn)
    || message?.role !== 'assistant' || message.source?.kind !== 'model'
    || !Array.isArray(stream) || !Array.isArray(blocks)) return;
  const total = dshUsageTotals(usage);
  const segments = [];
  let previous = { inputTokens: 0, outputTokens: 0 };
  let time = step.time, index = 0, content = [], summaryAt;
  for (const frame of stream) {
    const chunk = frame?.chunk;
    if (chunk?.type !== 'usage' && chunk?.type !== 'block-start') continue;
    if (!Number.isSafeInteger(frame.time) || frame.time < time || frame.time > event.time) return;
    time = frame.time;
    if (chunk.type === 'block-start') {
      const block = blocks[index++];
      if (!block || block.type !== chunk.blockType || chunk.index !== index - 1) return;
      if (block.type === 'reasoning') summaryAt ??= time;
      content.push(block);
      continue;
    }
    const next = dshUsageTotals(chunk.usage);
    if (!next || next.inputTokens < previous.inputTokens || next.outputTokens < previous.outputTokens) return;
    const inputTokens = next.inputTokens - previous.inputTokens, outputTokens = next.outputTokens - previous.outputTokens;
    if (!inputTokens && !outputTokens) continue;
    segments.push({ time, content, summaryAt, tools: [], usage: { inputTokens, outputTokens } });
    if (segments.length > tools.length + 1) return;
    previous = next;
    content = [];
    summaryAt = undefined;
  }
  if (segments.length < 2 || content.length || index !== blocks.length
    || total?.inputTokens !== previous.inputTokens || total.outputTokens !== previous.outputTokens) return;

  // Older tool cards have no model index. Accept only unambiguous intervals
  // in this same step, never infer identity from a command name or result order.
  const { turnStartedAt } = tools[0];
  let cursor = 0;
  for (const tool of tools) {
    if (!tool.span.endedAt || tool.turnStartedAt !== turnStartedAt) return;
    while (cursor < segments.length && tool.time > segments[cursor].time) cursor++;
    if (cursor >= segments.length - 1 || tool.time === segments[cursor].time && tool.modelIndex == null
      || tool.modelIndex != null && tool.modelIndex !== cursor + 1) return;
    segments[cursor].tools.push(tool.span);
  }
  let start = turnStartedAt ?? step.time;
  for (const segment of segments) {
    if (!segment.tools.length && segment !== segments.at(-1)) return;
    const end = segment.tools.length ? Math.min(...segment.tools.map(t => Date.parse(t.startedAt))) : segment.time;
    if (!Number.isSafeInteger(start) || start < step.time || start > end || end > event.time) return;
    Object.assign(segment, { start, end });
    // Old cards can be flushed together after the final response. Their
    // receipt time is not the start of the next model call.
    start = turnStartedAt == null ? segment.time : Math.max(segment.time, ...segment.tools.map(t => Date.parse(t.endedAt)));
  }
  return segments;
}
