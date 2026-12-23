import { createLocalCallSpans, MAX_CALL_DETAILS, resultCallId, traceToolCallId, visibleReasoning } from './local-call-spans.mjs';
import { createHash } from 'node:crypto';
import { cloudApprovalMode, createCloudExchange, recoverCloudTrace } from './cloud-turn-recovery.mjs';
import { cloudChatError, cloudRouteUnavailable, normalizeFailureStage, traceIdentifier, TURN_EXECUTION_EVENT } from '../../cloud-chat-contract.mjs';
import { isProcessRuntimeType } from '../../runtime-types.mjs';
import { dshUsageTotals, startDesktopRun } from '../../telemetry/host-run.mjs';
import { isDshUserMessageEvent, textOf } from '../../providers/dsh-messages.mjs';
import { localInputPayload, withoutLocalTurnBody } from '../../local-trace-text.mjs';
import { traceTextPreview } from '../../observability-content.mjs';

const timestamp = value => new Date(typeof value === 'number' && Number.isFinite(value) ? value : Date.now()).toISOString();
const turnStatus = kind => kind === 'completed' ? 'completed' : kind === 'aborted' ? 'canceled' : 'failed';
const MAX_EVENTS = 256;
const scopeDigest = (traceId, scope) => createHash('sha256').update(JSON.stringify([traceId, scope])).digest('hex');

export const dshTurnTraceId = (sessionId, seq) =>
  'dsh_' + createHash('sha256').update(JSON.stringify([sessionId, seq])).digest('hex');

function rememberConversationEvent(turn, event) {
  const data = event.data || {};
  if (turn.target !== 'local' || turn.unbound || !Number.isSafeInteger(event.seq) || event.seq <= turn.seq) return;
  const message = data.message ?? data;
  if (event.type === 'user/message' && isDshUserMessageEvent(data)) {
    turn.reply = undefined;
    if (turn.inputs.length >= MAX_EVENTS) return;
    const text = textOf(message);
    if (text) turn.inputs.push({ event_type: 'turn.input', at: timestamp(event.time), payload: localInputPayload(text) });
  } else if (event.type === 'assistant/message') {
    const callsTool = Array.isArray(message.content) && message.content.some(part => part?.type === 'tool-call');
    const text = message.role === 'assistant' && !callsTool ? textOf(message) : '';
    turn.reply = text ? { event_type: 'turn.text', at: timestamp(event.time),
      payload: { chars: text.length, operation: 'snapshot', ...traceTextPreview(text) } } : undefined;
  } else if (['step/start', 'assistant/attempt', 'tool/call', 'tool/result'].includes(event.type)) {
    turn.reply = undefined;
  }
}

function limitSupplement(events) {
  if (events.length <= MAX_EVENTS) return events;
  // Preserve the final settled answer and metadata when many stream deltas fill the budget.
  const chosen = new Set();
  const lastSnapshot = events.findLastIndex(event => event.event_type === 'turn.text' && event.payload?.operation === 'snapshot');
  if (lastSnapshot >= 0) chosen.add(lastSnapshot);
  for (const [index, event] of events.entries()) {
    if (chosen.size === MAX_EVENTS) break;
    if (event.payload?.operation !== 'append') chosen.add(index);
  }
  for (let index = 0; chosen.size < MAX_EVENTS; index++) chosen.add(index);
  return events.filter((_, index) => chosen.has(index));
}

/** Project the DSH turn boundary once, including every step of a tool turn. */
export function createDshTurnObservation({ observability, cloudAgentIdForSession, nativeAgentIdForSession, canAppendReceipt = () => true, warn = console.warn }) {
  const active = new Map();
  const writes = new Map(), reads = new Set();

  // Reuse the turn lifetime, including the handoff to the atomic Trace write.
  // Only expose identity after forRequest has resolved a local Agent binding.
  observability?.setRunningLocalTraceReader?.(() => [...active.values(), ...writes.values()]
    .filter(turn => turn.target === 'local' && turn.agentId && !turn.unbound)
    .map(turn => ({ traceId: turn.traceId, sessionId: turn.session.id, agentId: turn.agentId,
      runId: turn.runId || turn.traceId, startedAt: turn.startedAt })));

  function onSessionEvent(session, event) {
    if (!session?.id) return;
    const sessionId = session.id, data = event?.data || {};
    if (event?.type === 'turn/start') {
      if (!Number.isSafeInteger(event.seq) || !Number.isSafeInteger(data.turn)) return;
      // A later turn may finish before a slow history request comes back.
      // Checking only active.has(sessionId) on completion would miss it.
      for (const read of reads) if (read.sessionId === sessionId) read.stale = true;
      const traceId = dshTurnTraceId(sessionId, event.seq);
      const cloudId = cloudAgentIdForSession?.(sessionId);
      const startedAt = timestamp(event.time);
      const turn = { session, traceId, seq: event.seq, number: data.turn, startedAt, location: 'none',
        calls: cloudId ? null : createLocalCallSpans(traceId),
        target: cloudId ? 'cloud' : 'local', agentId: cloudId, events: [], inputs: [], toolNames: new Map(),
        omittedEvents: 0, toolCalls: 0, toolResults: 0 };
      active.set(sessionId, turn);
      return;
    }
    const turn = active.get(sessionId);
    if (turn?.session !== session) return;
    if (event?.type === 'turn/end') {
      if (data.turn !== turn.number) return;
      active.delete(sessionId);
      finish(turn, data.reason, timestamp(event.time));
      return;
    }
    if (!event || (data.turn !== undefined && data.turn !== turn.number)
      || (event.surfaceOp && event.surfaceOp !== 'append')) return;
    rememberConversationEvent(turn, event);
    if (turn.target === 'local' && !turn.unbound && event.seq > turn.seq) turn.calls?.observe(event);
    if (event.type === 'assistant/message' || event.type === 'assistant/attempt') {
      const stream = turn.reasoningStream;
      turn.reasoningStream = undefined;
      if (turn.target === 'local' && turn.agentId && !turn.unbound && data.turn === turn.number
        && Number.isSafeInteger(data.step) && Number.isSafeInteger(event.seq) && event.seq > turn.seq) {
        const chars = visibleReasoning(event).length;
        if (chars) {
          const ref = { sourceSeq: event.seq, step: data.step };
          if (stream?.length) {
            for (const part of stream) Object.assign(part.payload, ref);
          } else append(turn, 'turn.reasoning', { ...ref, operation: 'snapshot', chars }, event.time);
        }
      }
    }
    if (event.type === 'step/start') {
      turn.toolNames.clear();
    } else if (event.type === 'user/message') {
      turn.requestId ||= traceIdentifier(data.source?.rpcId || data.message?.source?.rpcId);
    } else if (event.type === 'assistant/message' && data.usage) {
      const usage = dshUsageTotals(data.usage);
      if (usage) {
        // Count committed usage even when the bounded detail is full. Transport
        // snapshots can repeat the same usage, so they are only a fallback.
        turn.usage ??= { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
        turn.usage.inputTokens += usage.inputTokens;
        turn.usage.outputTokens += usage.outputTokens;
        turn.usage.totalTokens += usage.inputTokens + usage.outputTokens;
        append(turn, 'model.usage', { usage, ...(turn.target === 'local' && Number.isSafeInteger(data.step) && { sourceSeq: event.seq }) }, event.time);
      }
    } else if (event.type === 'tool/call') {
      const callId = traceToolCallId(data.callId);
      const name = traceIdentifier(data.name);
      turn.toolCalls++;
      if (callId && name && turn.toolNames.size < MAX_CALL_DETAILS) turn.toolNames.set(callId, name);
      if (name) append(turn, 'tool.started', { name, ...(callId ? { callId } : {}) }, event.time);
    } else if (event.type === 'tool/result') {
      const callId = resultCallId(data);
      const name = turn.toolNames.get(callId);
      turn.toolResults++;
      if (name) {
        turn.toolNames.delete(callId);
        append(turn, 'tool.completed', { name, callId, ...(data.message?.isError || data.error ? { status: 'failed' } : {}) }, event.time);
      }
    }
  }

  function append(turn, type, payload, time) {
    if (turn.events.length < MAX_CALL_DETAILS) turn.events.push({ event_type: type, at: timestamp(time), payload });
    else turn.omittedEvents++;
  }

  function fail(turn, error) {
    const status = Number(error?.status);
    const code = traceIdentifier(error?.code);
    // A pre-stream authorization or input rejection never started a turn.
    // Gateway failures and conflicts still need a lookup.
    if (turn.stage === 'authorization' || turn.stage === 'dispatch' && ([401, 403].includes(status) || code === 'CLOUD_INPUT_REJECTED')) {
      turn.exchange?.admissionDenied();
    }
    turn.code = code === 'CLOUD_RUN_FAILED' && turn.code ? turn.code : code || turn.code;
    turn.requestId = traceIdentifier(error?.requestId) || turn.requestId;
    turn.failureStage = normalizeFailureStage(error?.failureStage)
      || (status === 401 || status === 403 ? 'authorization' : undefined) || turn.failureStage || turn.stage || 'execution';
  }

  function finish(turn, reason, completedAt) {
    const status = turnStatus(reason?.kind);
    if (turn.target === 'local' && turn.reportLocalRun) {
      const outcome = ['blocked', 'interrupted'].includes(reason?.kind) ? reason.kind : status;
      turn.reportLocalRun(outcome, { usage: turn.localUsage ?? turn.usage, error: reason?.error });
    }
    const failure = status === 'failed' ? {
      failureStage: turn.failureStage || turn.stage || 'execution',
      ...(turn.code || traceIdentifier(reason?.error?.code) ? { errorCode: turn.code || reason.error.code } : {}),
    } : {};
    const runId = turn.runId || turn.traceId;
    const receipt = { traceId: turn.traceId, sessionId: turn.session.id, runId, status, executionLocation: turn.location,
      ...(turn.requestId ? { requestId: turn.requestId } : {}), ...failure };
    const provenance = { ...turn.supplement?.provenance, ...turn.exchange?.provenance(), actualLocation: turn.location,
      ...(turn.unbound && turn.location === 'local' && { localConversationUnavailable: true }),
      ...(turn.toolCalls && { toolCalls: turn.toolCalls, toolResults: turn.toolResults }),
      ...(turn.omittedEvents && { omittedEvents: turn.omittedEvents }),
      ...(turn.calls?.truncated && { spansTruncated: true }),
      ...(turn.requestId ? { requestId: turn.requestId } : {}), ...failure };
    const localConversation = turn.target === 'local' && turn.location === 'local' && turn.agentId && !turn.unbound;
    const inputs = localConversation ? turn.inputs : [];
    const supplement = turn.supplement?.events || [];
    const reply = localConversation && status === 'completed' && turn.reply
      && !supplement.some(event => event.event_type === 'turn.text' && event.payload?.operation === 'snapshot') ? [turn.reply] : [];
    const details = [...inputs, ...turn.events, ...supplement.filter(event => {
      if (inputs.length && event.event_type === 'turn.input') return false;
      const usage = event.payload?.usage || event.payload?.tokenUsage;
      return usage ? !turn.usage : !/^run\./.test(event.event_type || '');
    }).map(event => /^run\./.test(event.event_type || '') ? { ...event, event_type: 'model.usage' } : event), ...reply];
    const events = [
      { event_type: 'run.started', at: turn.startedAt },
      ...(localConversation ? details : details.map(withoutLocalTurnBody)).sort((a, b) => Date.parse(a.at) - Date.parse(b.at)),
      { event_type: 'run.' + status, at: completedAt, payload: failure },
    ].map(event => ({ ...event, run_id: runId, session_id: turn.session.id }));

    const write = Promise.resolve().then(async () => {
      await turn.checkpoint?.catch(() => {});
      try { if (canAppendReceipt()) turn.session.append(TURN_EXECUTION_EVENT, receipt, { ignorable: true }); }
      catch (error) { warn('[agentkit-studio] turn receipt failed:', error?.code || 'SESSION_UNAVAILABLE'); }
      await observability?.syncTrace({ traceId: turn.traceId, sessionId: turn.session.id,
        agentId: turn.agentId, agentName: turn.supplement?.agentName || turn.agentId, status,
        executionLocation: turn.location === 'none' ? turn.target : turn.location, provenance,
        startedAt: turn.startedAt, completedAt, events, measuredTokenUsage: turn.usage,
        ...(turn.target === 'local' && !turn.unbound && turn.agentId && { localCalls: turn.calls?.result() }) });
    }).catch(error => warn('[agentkit-studio] turn trace failed:', error?.code || 'TRACE_UNAVAILABLE'));
    writes.set(write, turn);
    void write.finally(() => writes.delete(write));
  }

  function forRequest(sessionId, route) {
    const turn = active.get(sessionId);
    if (!turn) return undefined;
    if (turn.exchange) throw cloudRouteUnavailable();
    // Direct DSH presets skip the runtime bridge. Resolve identity only for
    // observation, leaving transport selection and unbound redaction intact.
    if (!route && turn.target === 'local') {
      const agentId = nativeAgentIdForSession?.(turn.session);
      if (agentId) route = { local: true, runtime: 'dsh-native', agentId };
    }
    if (route?.local !== true || !route.agentId || (turn.agentId && turn.agentId !== route.agentId)) turn.unbound = true;
    if (route?.agentId) turn.agentId ||= route.agentId;
    if (route?.local === false) turn.target = 'cloud';
    // Keep transport fragments scoped to this request, including retries.
    const reasoningStream = [];
    turn.reasoningStream = reasoningStream;
    const localDsh = turn.target === 'local' && !isProcessRuntimeType(route?.runtime);
    if (localDsh) turn.reportLocalRun ??= startDesktopRun('studio-local', turn.traceId);
    turn.failureStage = undefined;
    turn.code = undefined;
    return {
      beginModelRequest: localDsh ? turn.calls?.beginRequest : undefined,
      reportsLocalRun: localDsh && Boolean(turn.reportLocalRun),
      addLocalUsage({ inputTokens, outputTokens }) {
        turn.localUsage ??= { inputTokens: 0, outputTokens: 0 };
        turn.localUsage.inputTokens += inputTokens;
        turn.localUsage.outputTokens += outputTokens;
      },
      stage(value) { turn.stage = value; },
      async beginCloud({ agentId, invocationId, wireSessionId = sessionId, bootstrap }) {
        if (active.get(sessionId) !== turn || turn.target !== 'cloud' || turn.agentId !== agentId || turn.exchange
          || turn.wireSessionId && turn.wireSessionId !== wireSessionId
          || bootstrap && turn.scope && turn.scope !== bootstrap.AuthorizationScopeKey) {
          throw cloudRouteUnavailable();
        }
        const exchange = createCloudExchange({ sessionId: wireSessionId, agentId, invocationId, scope: turn.scope,
          approvalMode: turn.scope && (bootstrap ? cloudApprovalMode(bootstrap) : turn.approvalMode),
          scopeDigest: turn.scope && scopeDigest(turn.traceId, turn.scope) });
        turn.exchange = exchange;
        turn.runId = invocationId;
        if (observability?.checkpointCloudTurn) {
          try {
            turn.checkpoint = observability.checkpointCloudTurn({ traceId: turn.traceId, sessionId, agentId,
              startedAt: turn.startedAt, provenance: exchange.provenance() });
            await turn.checkpoint;
          } catch {
            turn.exchange = undefined;
            throw cloudChatError('CLOUD_TURN_CHECKPOINT_FAILED', '无法保存本轮恢复记录，消息尚未发送。请检查本机可用空间。', 'resources');
          }
          if (active.get(sessionId) !== turn) throw cloudRouteUnavailable();
        }
        return exchange;
      },
      cloud({ runId, requestId }) {
        turn.unbound = true;
        turn.location = 'cloud';
        turn.runId = traceIdentifier(runId) || turn.runId;
        turn.requestId = traceIdentifier(requestId) || turn.requestId;
      },
      request({ runId, requestId }) {
        turn.runId = traceIdentifier(runId) || turn.runId;
        turn.requestId = traceIdentifier(requestId) || turn.requestId;
      },
      local() { turn.location = 'local'; },
      failure(error) { fail(turn, error); },
      event: (type, payload) => append(turn, type, payload),
      async syncTrace(trace) {
        const events = (trace.events || []).map(event => {
          if (event.event_type !== 'turn.reasoning') return event;
          const { chars, operation } = event.payload ?? {};
          const part = { ...event, payload: { chars, ...(operation && { operation }) } };
          if (localDsh && !turn.unbound) reasoningStream.push(part);
          return part;
        });
        turn.supplement = { ...turn.supplement, ...trace, events: limitSupplement([...(turn.supplement?.events || []), ...events]) };
        if (trace.provenance?.responseId) turn.runId = traceIdentifier(trace.provenance.responseId) || turn.runId;
      },
    };
  }

  return {
    onSessionEvent, forRequest,
    authorize(session, info, wireSessionId = session.id) {
      const turn = active.get(session.id);
      if (turn?.session === session && turn.agentId === info.Agent.AgentId && !turn.exchange) {
        turn.scope = info.AuthorizationScopeKey;
        turn.approvalMode = cloudApprovalMode(info);
        turn.wireSessionId = wireSessionId;
      }
    },
    async recover({ sessionId, agentId, info, server, signal, wireSessionId = sessionId }) {
      const turn = active.get(sessionId);
      if (turn) {
        if (turn.agentId !== agentId || turn.target !== 'cloud' || turn.wireSessionId && turn.wireSessionId !== wireSessionId) throw cloudRouteUnavailable();
        return turn.exchange?.snapshot(info) || { status: 'starting' };
      }
      const read = { sessionId, stale: false };
      reads.add(read);
      try {
        await Promise.all([...writes].filter(([, pending]) => pending.session.id === sessionId).map(([write]) => write));
        const result = await observability?.list({ range: '30d', agentId, sessionId, executionLocation: 'cloud', limit: 1 });
        signal?.throwIfAborted();
        if (read.stale) return { status: 'settling' };
        const trace = result?.items?.[0];
        if (trace && (trace.sessionId !== sessionId || trace.agentId !== agentId || trace.executionLocation !== 'cloud')) throw cloudRouteUnavailable();
        if (trace?.provenance?.cloudScopeDigest && trace.provenance.cloudScopeDigest !== scopeDigest(trace.traceId, info.AuthorizationScopeKey)) {
          throw cloudChatError('CLOUD_CHAT_ACCOUNT_CHANGED', '当前云端身份与本轮任务不一致，请切回原账号后再继续。', 'authorization');
        }
        const recovered = await recoverCloudTrace(trace, server, signal, wireSessionId);
        return read.stale ? { status: 'settling' } : recovered;
      } finally { reads.delete(read); }
    },
    submit({ sessionId, agentId, info, server, signal, wireSessionId }, payload) {
      const turn = active.get(sessionId);
      if (turn?.agentId !== agentId || !turn.exchange || turn.wireSessionId !== wireSessionId) throw cloudRouteUnavailable();
      return turn.exchange.submit(info, payload, server, signal);
    },
    failure(sessionId, error, inputRequestId) {
      const turn = active.get(sessionId);
      if (!turn) return;
      turn.requestId ||= traceIdentifier(inputRequestId);
      fail(turn, error);
    },
    release(session) { if (active.get(session?.id)?.session === session) active.delete(session.id); },
    async flush() { await Promise.all(writes.keys()); },
  };
}
