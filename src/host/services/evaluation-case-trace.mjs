import { matchesLocalAgentPreset, HARNESS_SERVICE_PRESET_SUFFIX } from '../../harness-service-preset.mjs';
import { dshTurnTraceId } from './dsh-turn-observation.mjs';

// The automation run ID contains the terminal event sequence. Older records
// need the matching start sequence from that same Session to derive the Trace ID.
function historicalStart(snapshot, sessionId, endSeq, agentId, targetId) {
  if (snapshot?.session?.id !== sessionId || !Array.isArray(snapshot.events)) return;
  let preset = snapshot.session.agentPreset, start;
  const matchesTarget = () => matchesLocalAgentPreset(preset, agentId) && (!targetId || !preset.includes('-build_')
    || preset.endsWith('-' + targetId) || preset.endsWith('-' + targetId + HARNESS_SERVICE_PRESET_SUFFIX));
  for (const event of snapshot.events) {
    if (!Number.isSafeInteger(event.seq)) continue;
    if (event.seq > endSeq) break;
    if (event.type === 'agent-preset/selected') {
      preset = event.data?.agentPreset;
      if (!matchesTarget()) start = undefined;
    } else if (event.type === 'turn/start') {
      start = event.seq >= (snapshot.inheritedEventCount ?? 0) && Number.isSafeInteger(event.data?.turn) && matchesTarget()
        ? event : undefined;
    } else if (event.type === 'turn/end') {
      if (event.seq === endSeq && start && start.seq < endSeq && start.data.turn === event.data?.turn) return start.seq;
      start = undefined;
    }
  }
}

export async function readEvaluationCaseTrace({ evaluation, observability, listLocalBuildTargets, sessionQuery }, payload, signal) {
  const { runId, agentId, caseIndex } = payload || {};
  if (!Number.isSafeInteger(caseIndex) || caseIndex < 0 || typeof runId !== 'string'
    || typeof agentId !== 'string' || !/^ar-local-[a-f0-9]{16}$/.test(agentId)) return null;
  signal?.throwIfAborted();
  const run = await evaluation.getRun(runId);
  if (!run || (run.id || run.runId) !== runId) return null;
  const targetId = run.targetId || run.target?.id;
  const owner = run.agentId || (targetId && (await listLocalBuildTargets()).find(build => build.id === targetId)?.agentId);
  if (owner !== agentId) return null;
  const item = (run.caseResults || run.cases)?.[caseIndex];
  const sessionId = item?.sessionId;
  if (typeof sessionId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(sessionId)) return null;
  const caseRunId = item.runId, prefix = 'dsh:' + sessionId + ':';
  const endSeq = typeof caseRunId === 'string' && caseRunId.startsWith(prefix) ? Number(caseRunId.slice(prefix.length)) : NaN;
  let start = item.turnStartSeq;
  // Some local replays used the Trace ID as the run ID. Accept only a stored
  // start sequence that reproduces both IDs for this exact session.
  const traceAsRun = typeof caseRunId === 'string' && caseRunId === item.traceId && Number.isSafeInteger(start);
  if (!traceAsRun && (!Number.isSafeInteger(endSeq) || endSeq < 1 || caseRunId !== prefix + endSeq)) return null;
  if (start === undefined) {
    try {
      signal?.throwIfAborted();
      const query = sessionQuery();
      if (!query) throw new Error('Session query is unavailable');
      const snapshot = await query.readSession(sessionId);
      start = historicalStart(snapshot, sessionId, endSeq, agentId, targetId);
    } catch (error) {
      signal?.throwIfAborted();
      if (error?.code === 'SESSION_QUERY_SESSION_NOT_FOUND') return null;
      throw Object.assign(new Error('暂时无法读取用例关联的本地会话'), { code: 'EVALUATION_CASE_TRACE_UNAVAILABLE' });
    }
  }
  if (!Number.isSafeInteger(start) || start < 0 || (!traceAsRun && start >= endSeq)) return null;
  const traceId = dshTurnTraceId(sessionId, start);
  if (item.traceId !== undefined && item.traceId !== traceId) return null;
  signal?.throwIfAborted();
  if (!observability) throw Object.assign(new Error('本地观测模块暂不可用'), { code: 'OBSERVABILITY_UNAVAILABLE' });
  const trace = await observability.get(traceId);
  signal?.throwIfAborted();
  if (trace?.traceId !== traceId || trace.sessionId !== sessionId || trace.agentId !== agentId
    || (trace.executionLocation || 'local') !== 'local' || trace.provenance?.localConversationUnavailable
    || !['none', 'local'].includes(trace.provenance?.actualLocation ?? 'local')
    || (targetId && trace.provenance?.buildId && trace.provenance.buildId !== targetId)) return null;
  return trace;
}
