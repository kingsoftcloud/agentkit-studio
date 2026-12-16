import { traceTextPreview } from '../../observability-content.mjs';
import { isDshUserMessageEvent, textOf } from '../../providers/dsh-messages.mjs';
import { matchesLocalAgentPreset } from '../../harness-service-preset.mjs';
import { dshTurnTraceId } from './dsh-turn-observation.mjs';
import { NATIVE_TRACE_PROJECTION } from '../../providers/native-trace-projection.mjs';
import { hostModuleAnchor, importHostModule } from '../compatibility.mjs';
import { isCountOnlyOutput, legacyTraceOutput } from './legacy-trace-output.mjs';
import { createLocalCallSpans } from './local-call-spans.mjs';

const MAX_MESSAGES = 256;
const empty = (traceId, agentId) => ({ traceId, agentId, turn: null, messages: [] });

function messagePreview(event, role) {
  const data = event.data;
  const preview = traceTextPreview(textOf(data?.message ?? data));
  if (!preview.text) return;
  return { seq: event.seq, role, ...preview, ...(Number.isSafeInteger(data?.step) && { step: data.step }) };
}

// The producer's hash binds a Trace to one turn/start in exactly one Session.
// Read recorded messages only within that turn. No time windows or "latest" fallback.
export function projectTraceConversation(trace, snapshot, expandStream, includeReasoning = false) {
  const { traceId, agentId, sessionId } = trace;
  const result = empty(traceId, agentId);
  if (snapshot?.session?.id !== sessionId || !Array.isArray(snapshot.events)) return result;
  const calls = createLocalCallSpans(traceId, { previews: true, includeReasoning });
  let preset = snapshot.session.agentPreset, finalAssistant, assistantCount = 0, singleAttempt = true;
  for (const event of snapshot.events) {
    if (event.type === 'agent-preset/selected') preset = event.data?.agentPreset;
    if (event.type === 'turn/start') {
      if (result.turn !== null) break;
      if (!Number.isSafeInteger(event.seq) || event.seq < (snapshot.inheritedEventCount ?? 0)
        || !Number.isSafeInteger(event.data?.turn) || dshTurnTraceId(sessionId, event.seq) !== traceId) continue;
      if (!matchesLocalAgentPreset(preset, agentId)) return result;
      result.turn = event.data.turn;
      continue;
    }
    if (result.turn === null) continue;
    if (!matchesLocalAgentPreset(preset, agentId)) break;
    if (event.data?.turn !== undefined && event.data.turn !== result.turn) continue;
    calls.observe(event);
    if (event.type === 'turn/end') {
      const spans = calls.result();
      if (spans.length) result.calls = spans;
      if (event.data.turn === result.turn && event.data.reason?.kind === 'completed' && finalAssistant) {
        const output = messagePreview(finalAssistant, 'assistant');
        if (output) result.messages.push(output);
        if (singleAttempt && assistantCount === 1 && finalAssistant.data.step === 1 && finalAssistant.data.turn === result.turn && expandStream) {
          const bodies = legacyTraceOutput(trace, finalAssistant.data, expandStream);
          if (bodies?.length) result.eventBodies = bodies;
        }
      }
      break;
    }
    if (event.type === 'assistant/attempt' || event.type === 'tool/call' || event.type === 'tool/result'
      || (event.type === 'step/start' && event.data?.step !== 1)) singleAttempt = false;
    if (event.type === 'assistant/message') assistantCount++;
    if (event.surfaceOp && event.surfaceOp !== 'append') continue;
    if (event.type === 'user/message' && isDshUserMessageEvent(event.data)) {
      finalAssistant = undefined;
      if (result.messages.length < MAX_MESSAGES - 1) {
        const input = messagePreview(event, 'user');
        if (input) result.messages.push(input);
      } else result.truncated = true;
    } else if (event.type === 'assistant/message') {
      const message = event.data?.message;
      const hasToolCall = Array.isArray(message?.content) && message.content.some(block => block?.type === 'tool-call');
      finalAssistant = message?.role === 'assistant' && !hasToolCall ? event : undefined;
    } else if (['step/start', 'assistant/attempt', 'tool/call', 'tool/result'].includes(event.type)) {
      finalAssistant = undefined;
    }
  }
  return result;
}

export async function readTraceConversation(observability, getSessionQuery, payload, signal) {
  const { traceId, agentId } = payload || {};
  const result = empty(traceId, agentId);
  if (typeof traceId !== 'string' || !/^(?:dsh|native)_[a-f0-9]{64}$/.test(traceId)
    || typeof agentId !== 'string' || !/^ar-local-[a-f0-9]{16}$/.test(agentId)) return result;
  signal?.throwIfAborted();
  const trace = await observability.get(traceId);
  if (trace?.traceId !== traceId || trace.agentId !== agentId || trace.executionLocation !== 'local'
    || trace.provenance?.localConversationUnavailable || !['local', 'none'].includes(trace.provenance?.actualLocation ?? 'local')
    || !trace.sessionId) return result;
  signal?.throwIfAborted();
  if (traceId.startsWith('native_')) {
    const projection = trace.provenance?.nativeProjection;
    if (projection?.contract !== NATIVE_TRACE_PROJECTION || traceId !== 'native_' + projection.identity
      || !trace.runId || projection.runId !== trace.runId) return result;
    // The ledger's terminal fact has the settled answer. Model candidates can be rejected.
    const terminal = trace.events?.findLast(event => event.event_type === 'run.terminal'
      && event.run_id === trace.runId && event.session_id === trace.sessionId);
    const preview = traceTextPreview(terminal?.payload?.phase === 'completed' ? terminal.payload.finalText : '');
    if (preview.text) result.messages.push({ seq: terminal.seq, role: 'assistant', ...preview });
    return result;
  }
  try {
    const query = getSessionQuery();
    if (!query) throw new Error('session query unavailable');
    const snapshot = await query.readSession(trace.sessionId);
    signal?.throwIfAborted();
    let expandStream;
    if (trace.events?.some(isCountOnlyOutput)) {
      // Use the pinned Host's validating decoder for compact and raw stream records.
      const llm = await importHostModule('@deepseek-ai/dsh-llm', hostModuleAnchor()).catch(() => null);
      expandStream = llm?.expandAssistantStream;
    }
    signal?.throwIfAborted();
    return projectTraceConversation(trace, snapshot, expandStream, payload.includeReasoning === true);
  } catch (error) {
    signal?.throwIfAborted();
    if (error?.code === 'SESSION_QUERY_SESSION_NOT_FOUND') return result;
    throw Object.assign(new Error('暂时无法读取本机会话正文'), { code: 'TRACE_CONVERSATION_UNAVAILABLE' });
  }
}
