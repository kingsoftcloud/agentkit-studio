import { createHash } from 'node:crypto';
import { cloudApprovalMode, createCloudExchange, recoverCloudTrace } from './cloud-turn-recovery.mjs';
import { cloudChatError, cloudRouteUnavailable, normalizeFailureStage, traceIdentifier, TURN_EXECUTION_EVENT } from '../../cloud-chat-contract.mjs';
import { isProcessRuntimeType } from '../../runtime-types.mjs';
import { dshUsageTotals, startDesktopRun } from '../../telemetry/host-run.mjs';

const timestamp = value => new Date(typeof value === 'number' && Number.isFinite(value) ? value : Date.now()).toISOString();
const turnStatus = kind => kind === 'completed' ? 'completed' : kind === 'aborted' ? 'canceled' : 'failed';
const MAX_EVENTS = 256;
const scopeDigest = (traceId, scope) => createHash('sha256').update(JSON.stringify([traceId, scope])).digest('hex');

/** Project the DSH turn boundary once, including every step of a tool turn. */
export function createDshTurnObservation({ observability, cloudAgentIdForSession, canAppendReceipt = () => true, warn = console.warn }) {
  const active = new Map();
  const writes = new Map(), reads = new Set();

  function onSessionEvent(session, event) {
    if (!session?.id) return;
    const sessionId = session.id, data = event?.data || {};
    if (event?.type === 'turn/start') {
      if (!Number.isSafeInteger(event.seq) || !Number.isSafeInteger(data.turn)) return;
      // A later turn may finish before a slow history request comes back.
      // Checking only active.has(sessionId) on completion would miss it.
      for (const read of reads) if (read.sessionId === sessionId) read.stale = true;
      const traceId = 'dsh_' + createHash('sha256').update(JSON.stringify([sessionId, event.seq])).digest('hex');
      const cloudId = cloudAgentIdForSession?.(sessionId);
      const startedAt = timestamp(event.time);
      const turn = { session, traceId, seq: event.seq, number: data.turn, startedAt, location: 'none',
        target: cloudId ? 'cloud' : 'local', agentId: cloudId, events: [], toolNames: new Map() };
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
    if (event?.type === 'user/message') {
      turn.requestId ||= traceIdentifier(data.source?.rpcId || data.message?.source?.rpcId);
    } else if (event?.type === 'assistant/message' && data.usage) {
      const usage = dshUsageTotals(data.usage);
      if (usage) {
        append(turn, 'model.usage', { usage }, event.time);
        turn.hasUsage = true;
      }
    } else if (event?.type === 'tool/call') {
      const callId = traceIdentifier(data.callId);
      const name = traceIdentifier(data.name);
      if (callId && name && turn.toolNames.size < MAX_EVENTS) turn.toolNames.set(callId, name);
      if (name) append(turn, 'tool.started', { name, ...(callId ? { callId } : {}) }, event.time);
    } else if (event?.type === 'tool/result') {
      const callId = traceIdentifier(data.message?.source?.callId || data.callId);
      const name = turn.toolNames.get(callId);
      if (name) append(turn, 'tool.completed', { name, callId, ...(data.message?.isError === true ? { status: 'failed' } : {}) }, event.time);
    }
  }

  function append(turn, type, payload, time) {
    if (turn.events.length < MAX_EVENTS) turn.events.push({ event_type: type, at: timestamp(time), payload });
  }

  function fail(turn, error) {
    const status = Number(error?.status);
    const code = traceIdentifier(error?.code);
    // A pre-stream 401/403 is a denial. A gateway failure or a conflict
    // can mean the invocation is already running and still needs a lookup.
    if (turn.stage === 'authorization' || turn.stage === 'dispatch' && [401, 403].includes(status)) {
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
      turn.reportLocalRun(outcome, { usage: turn.localUsage, error: reason?.error });
    }
    const failure = status === 'failed' ? {
      failureStage: turn.failureStage || turn.stage || 'execution',
      ...(turn.code || traceIdentifier(reason?.error?.code) ? { errorCode: turn.code || reason.error.code } : {}),
    } : {};
    const runId = turn.runId || turn.traceId;
    const receipt = { traceId: turn.traceId, sessionId: turn.session.id, runId, status, executionLocation: turn.location,
      ...(turn.requestId ? { requestId: turn.requestId } : {}), ...failure };
    const provenance = { ...turn.supplement?.provenance, ...turn.exchange?.provenance(), actualLocation: turn.location,
      ...(turn.requestId ? { requestId: turn.requestId } : {}), ...failure };
    const details = [...turn.events, ...(turn.supplement?.events || []).filter(event => {
      const usage = event.payload?.usage || event.payload?.tokenUsage;
      return usage ? !turn.hasUsage : !/^run\./.test(event.event_type || '');
    }).map(event => /^run\./.test(event.event_type || '') ? { ...event, event_type: 'model.usage' } : event)];
    const events = [
      { event_type: 'run.started', at: turn.startedAt },
      ...details.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)),
      { event_type: 'run.' + status, at: completedAt, payload: failure },
    ].map(event => ({ ...event, run_id: runId, session_id: turn.session.id }));

    const write = Promise.resolve().then(async () => {
      await turn.checkpoint?.catch(() => {});
      try { if (canAppendReceipt()) turn.session.append(TURN_EXECUTION_EVENT, receipt, { ignorable: true }); }
      catch (error) { warn('[agentkit-studio] turn receipt failed:', error?.code || 'SESSION_UNAVAILABLE'); }
      await observability?.syncTrace({ traceId: turn.traceId, sessionId: turn.session.id,
        agentId: turn.agentId, agentName: turn.supplement?.agentName || turn.agentId, status,
        executionLocation: turn.location === 'none' ? turn.target : turn.location, provenance,
        startedAt: turn.startedAt, completedAt, events });
    }).catch(error => warn('[agentkit-studio] turn trace failed:', error?.code || 'TRACE_UNAVAILABLE'));
    writes.set(write, turn.session.id);
    void write.finally(() => writes.delete(write));
  }

  function forRequest(sessionId, route) {
    const turn = active.get(sessionId);
    if (!turn) return undefined;
    if (turn.exchange) throw cloudRouteUnavailable();
    if (route?.agentId) turn.agentId ||= route.agentId;
    if (route?.local === false) turn.target = 'cloud';
    const localDsh = turn.target === 'local' && !isProcessRuntimeType(route?.runtime);
    if (localDsh) turn.reportLocalRun ??= startDesktopRun('studio-local', turn.traceId);
    turn.failureStage = undefined;
    turn.code = undefined;
    return {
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
        turn.supplement = { ...turn.supplement, ...trace, events: [...(turn.supplement?.events || []), ...(trace.events || [])].slice(0, MAX_EVENTS) };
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
        await Promise.all([...writes].filter(([, id]) => id === sessionId).map(([write]) => write));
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
