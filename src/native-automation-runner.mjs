import { isOAuthPauseRuntimeType } from './runtime-types.mjs';
import { currentOAuth, MCP_AUTHORIZATION_SUSPENDED } from './oauth-harness/managed.mjs';
/** Run automated work through the same public DSH Session/Agent API as native chats. */
import { UNATTENDED_EXECUTION_POLICY, readExecutionMode } from './execution-policy.mjs';
import { readNativeRequestEvents } from './native-request-history.mjs';
import { CODEX_TOOL_EVENT } from './providers/codex-tool-events.mjs';
import { RESOURCE_CHECK_EVENT, sanitizeResourceCheck } from './resource-checks.mjs';

async function persistCompletedSession(persistence, session, signal) {
  signal.throwIfAborted();
  let abort;
  const canceled = new Promise((_, reject) => {
    abort = () => reject(signal.reason); signal.addEventListener('abort', abort, { once: true });
  });
  try {
    // whenIdle observes the SDK's in-memory terminal. The public flush must
    // also persist turn/end before a presentation-only crash can lose it.
    const flushed = await Promise.race([Promise.resolve().then(() => {
      signal.throwIfAborted(); return persistence.flush(session);
    }), canceled]);
    signal.throwIfAborted();
    if (flushed !== true) throw Object.assign(new Error('Completed Session is not durable'),
      { code: 'AUTOMATION_SESSION_NOT_DURABLE', status: 409 });
  } finally { signal.removeEventListener('abort', abort); }
}

export function createNativeAutomationRunner({ getService, admit, observe, selectModel, loadReplay, assertHostCompatible, executionPolicy, traceIdForTurn, timeoutMs = 300000, reuseSession = false } = {}) {
  // A frozen cloud runtime declares its own default; unattended local automation
  // keeps the stricter headless default.
  const declaredMode = readExecutionMode(executionPolicy?.permissionMode) || UNATTENDED_EXECUTION_POLICY.permissionMode;
  const lanes = new Map();
  const service = name => {
    const value = getService?.(name);
    if (!value) throw Object.assign(new Error(`自动化需要 DSH ${name} 服务`), { code: 'AUTOMATION_SERVICE_UNAVAILABLE' });
    return value;
  };
  const run = async ({ agentId, sessionId, occurrenceId, input, images, model, requestFingerprint, requireReplay = false, buildId = '', timeoutSeconds, signal: callerSignal, onFrame, approvalPolicy = UNATTENDED_EXECUTION_POLICY.approvalPolicy, permissionMode }) => service('agents').withoutInitiator(async () => {
    const startedAt = Date.now();
    const controller = service('sessionController');
    const expiry = AbortSignal.timeout(timeoutSeconds ? Math.max(1000, Number(timeoutSeconds) * 1000) : timeoutMs);
    const executionSignal = callerSignal ? AbortSignal.any([callerSignal, expiry]) : expiry;
    const oauth = currentOAuth();
    const pause = isOAuthPauseRuntimeType(oauth?.service.runtime.identity.runtimeName) ? new AbortController() : null;
    const signal = pause ? AbortSignal.any([executionSignal, pause.signal]) : executionSignal;
    signal.throwIfAborted();
    const existing = reuseSession && await controller.projections({ sessionId }, signal);
    if (existing && loadReplay && !currentOAuth()?.continuation) {
      const replay = await loadReplay({ controller, sessionId, occurrenceId, input, images, model, requestFingerprint, signal });
      signal.throwIfAborted();
      if (replay) {
        if (!requireReplay && onFrame) replayNativeRequestFrames(replay, onFrame);
        return nativeRunResult(replay, sessionId, startedAt, traceIdForTurn);
      }
    }
    // A committed delivery projection restricts execution; it never grants
    // permission to replace missing original engine/request history.
    if (requireReplay) throw Object.assign(new Error('Original request history unavailable'), { code: 'RUNTIME_REQUEST_HISTORY_UNAVAILABLE', status: 409 });
    if (!existing) {
      const admission = await admit(agentId, buildId);
      await controller.create({ sessionId, agentPreset: admission.presetId,
        ...(admission.workspaceRoot ? { cwd: admission.workspaceRoot } : {}) });
      if (admission.modelSelection) await controller.selectModel({ sessionId, ...admission.modelSelection, saveDefault: false });
    }
    if (model !== undefined && selectModel) {
      const selection = await selectModel(model);
      await controller.selectModel({ sessionId, ...selection, saveDefault: false });
    }
    const resolved = await controller.resolveAgent(sessionId);
    if (resolved.error) throw resolved.error;
    const agent = resolved.agent;
    signal.throwIfAborted();
    const persistence = service('sessions');
    if (typeof persistence.flush !== 'function') throw Object.assign(new Error('Session persistence unavailable'),
      { code: 'AUTOMATION_SERVICE_UNAVAILABLE' });
    // The command is a user action and would misattribute its approval notice.
    // Only a validated request mode can narrow the default unattended policy.
    service('permissionPresets').set(agent.session, readExecutionMode(permissionMode) || declaredMode);
    // A managed run may ask a person through the Host's approval answerer;
    // every other run stays headless and rejects escalation through the same
    // public approval service. Confinement is unchanged either way.
    service('approval').setPolicy(agent, approvalPolicy ?? UNATTENDED_EXECUTION_POLICY.approvalPolicy, { actor: 'automation' });
    signal.throwIfAborted();
    const unobserve = onFrame ? observe?.(agent, onFrame) : undefined;
    if (pause) {
      oauth.nativeSignal = signal;
      oauth.suspendForAuthorization = () => {
        pause.abort(MCP_AUTHORIZATION_SUSPENDED);
        throw MCP_AUTHORIZATION_SUSPENDED;
      };
    }
    try {
      let onAbort, submitted = false;
      const canceled = new Promise((_, reject) => {
        onAbort = () => {
          try { if (submitted) agent.cancel({ kind: 'user' }); }
          catch (error) { reject(error); return; }
          reject(signal.reason || Object.assign(new Error('自动化运行超时'), { code: 'AUTOMATION_TIMEOUT' }));
        };
        signal.addEventListener('abort', onAbort, { once: true });
      });
      try {
        // Dispatch can wait for Host preparation after work has started. Own
        // cancellation before awaiting its acknowledgement, not only when idle.
        signal.throwIfAborted(); submitted = true;
        const continuation=currentOAuth()?.continuation;
        const dispatch = continuation ? async () => {
          const {createUserMessage}=await import('@deepseek-ai/dsh-llm');
          agent.followup(createUserMessage({source:{kind:'mcp-oauth',rpcId:occurrenceId},content:[{
            type:'text',text:'The pending MCP tool '+continuation.callId+' completed: '+JSON.stringify(continuation.result)+'. Continue the original request using this result; do not repeat completed tools.'}]}));
        } : () => controller.prompt({ sessionId, requestId: occurrenceId,
          ...(requestFingerprint === undefined ? {} : { requestFingerprint }), mode: 'queue',
          content: [...(input || !images?.length ? [{ type: 'text', text: String(input || '') }] : []), ...(images ?? [])], clientTimeZone: 'Asia/Shanghai' }, signal);
        await Promise.race([dispatch(), canceled]);
        signal.throwIfAborted();
        await Promise.race([agent.whenIdle(), canceled]);
        signal.throwIfAborted();
      } finally { signal.removeEventListener('abort', onAbort); }
      await persistCompletedSession(persistence, agent.session, signal);
      let events;
      if (reuseSession) {
        try { events = await readNativeRequestEvents(controller, sessionId, occurrenceId, signal); }
        catch (error) {
          // A turn that fails before DSH persists its user message (admission or
          // model routing) leaves no request to page back to. Prefer the failure
          // the turn already recorded over the opaque missing-request code.
          if (error?.code !== 'HISTORY_REQUEST_NOT_FOUND') throw error;
          const tail = await readNativeTailEvents(controller, sessionId, signal);
          const reason = tail.findLast(item => item.type === 'turn/end')?.data?.reason;
          if (!reason?.kind || reason.kind === 'completed') throw error;
          return nativeRunResult(tail, sessionId, startedAt, traceIdForTurn);
        }
      }
      else {
        const projection = await controller.projections({ sessionId }, signal);
        const page = await controller.events({ address: { kind: 'session', sessionId }, throughSeq: projection?.asOfSeq ?? -1, maxMessages: 200 }, signal);
        events = (page?.records || []).filter(item => item.type === 'event').map(item => item.event);
      }
      return nativeRunResult(events, sessionId, startedAt, traceIdForTurn);
    } catch (error) {
      if (error === MCP_AUTHORIZATION_SUSPENDED) {
        // Never continue while the old native turn can still issue tools.
        await agent.whenIdle();
        await persistCompletedSession(persistence, agent.session, executionSignal);
      }
      throw error;
    } finally {
      if (pause) { delete oauth.suspendForAuthorization; delete oauth.nativeSignal; }
      unobserve?.();
    }
  });
  const runner = request => {
    const previous = lanes.get(request.sessionId) || Promise.resolve();
    const task = previous.catch(() => {}).then(() => { assertHostCompatible?.(); return run(request); });
    lanes.set(request.sessionId, task);
    void task.finally(() => { if (lanes.get(request.sessionId) === task) lanes.delete(request.sessionId); }).catch(() => {});
    return task;
  };
  runner.executionPolicy = UNATTENDED_EXECUTION_POLICY;
  return runner;
}

function replayNativeRequestFrames(events, onFrame) {
  for (const event of events) {
    if (['assistant/message', 'assistant/attempt'].includes(event.type)) {
      const attemptId = `durable-request-${event.seq}`;
      const chunks = event.data.stream?.filter(frame => frame.type === 'chunk') ?? [];
      if (chunks.length) for (const frame of chunks) onFrame({ kind: 'assistant', value: { ...frame, attemptId } });
      else for (const [index, block] of (event.data.message?.content || []).entries()) {
        const type = block.type === 'text' ? 'text-delta' : block.type === 'reasoning' ? 'reasoning-delta' : null;
        if (type) onFrame({ kind: 'assistant', value: { type: 'chunk', attemptId, chunk: { type, index, text: block.text || '' } } });
      }
      onFrame({ kind: 'assistant', value: { type: 'end', attemptId, outcome: { kind: 'committed', eventType: event.type } } });
    }
    onFrame({ kind: 'event', value: event });
  }
}

/** Trailing session events; used when a failed turn recorded no accepted request. */
async function readNativeTailEvents(controller, sessionId, signal) {
  const projection = await controller.projections({ sessionId }, signal);
  const page = await controller.events({ address: { kind: 'session', sessionId }, throughSeq: projection?.asOfSeq ?? -1, maxMessages: 200 }, signal);
  return (page?.records || []).filter(item => item.type === 'event').map(item => item.event);
}

function nativeRunResult(events, sessionId, startedAt, traceIdForTurn) {
  const endIndex = events.findLastIndex(item => item.type === 'turn/end');
  const end = events[endIndex];
  const runId = end && `dsh:${sessionId}:${end.seq}`;
  const start = traceIdForTurn && end && events.slice(0, endIndex).findLast(item => item.type === 'turn/start' || item.type === 'turn/end');
  const identity = start?.type === 'turn/start' && Number.isSafeInteger(start.seq) && start.seq >= 0
    && Number.isSafeInteger(start.data?.turn) && start.data.turn === end.data?.turn
    && Number.isSafeInteger(end.seq) && start.seq < end.seq ? { traceId: traceIdForTurn(sessionId, start.seq), turnStartSeq: start.seq } : undefined;
  if (end?.data?.reason?.kind !== 'completed') {
    const reason = end?.data?.reason;
    throw Object.assign(new Error(reason?.error?.message || `自动化运行未完成：${reason?.kind || '没有回合结束记录'}`), {
      code: reason?.error?.code || 'AUTOMATION_RUN_FAILED',
      ...(traceIdForTurn && Number.isSafeInteger(end?.seq) && end.seq > 0 && { evaluationTrace: { sessionId, runId, ...identity } }),
    });
  }
  const messages = events.filter(event => event.type === 'assistant/message');
  const output = (messages.at(-1)?.data?.message?.content || []).filter(part => part.type === 'text').map(part => part.text || '').join('');
  const usages = messages.map(event => event.data?.usage).filter(usage =>
    [usage?.inputTokens, usage?.outputTokens].every(value => Number.isSafeInteger(value) && value >= 0));
  const tokenUsage = usages.length ? {
    inputTokens: usages.reduce((sum, usage) => sum + usage.inputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0), 0),
    outputTokens: usages.reduce((sum, usage) => sum + usage.outputTokens, 0),
  } : undefined;
  const toolCalls = [...new Map(events.filter(event => event.type === 'tool/call' || event.type === CODEX_TOOL_EVENT).map(event => [event.data.callId, { name: event.data.name, callId: event.data.callId }])).values()];
  const resourceChecks = events.filter(event => event.type === RESOURCE_CHECK_EVENT).map(event => sanitizeResourceCheck(event.data)).filter(Boolean);
  return { sessionId, runId, ...identity, output, tokenUsage, latencyMs: Date.now() - startedAt, toolCalls, resourceChecks };
}
