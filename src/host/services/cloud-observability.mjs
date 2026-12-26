import { isDshModelFailureCode } from '../../model-failure.mjs';
import { cloudTraceRunId, isActiveCloudTurn, normalizeFailureStage, traceIdentifier } from '../../cloud-chat-contract.mjs';

const sessionIdentifier = value => typeof value === 'string' && /^[^\s\u0000-\u001f\u007f]{1,256}$/u.test(value);
const terminal = new Set(['completed', 'succeeded', 'success', 'failed', 'error', 'interrupted', 'resume_failed', 'aborted', 'canceled', 'cancelled', 'timeout', 'timed_out']);
const abnormal = new Set(['failed', 'error', 'interrupted', 'resume_failed', 'aborted', 'timeout', 'timed_out']);
const eventTypes = ['run_status', 'tool_call', 'tool_result'];
const historySources = new Set(['runtime', 'control', 'control_fallback']);
const knownErrorCodes = new Set(['CLOUD_RUN_FAILED', 'CLOUD_RUN_CANCELLED', 'DEPLOYMENT_CONNECTION_FAILED', 'DEPLOYMENT_RUN_FAILED']);
const knownTriggers = new Set(['new_run', 'checkpoint_resume', 'approval_resume']);
const historyLimit = 100;

function issue(code, message, status) {
  return Object.assign(new Error(message), { code, status });
}

const invalidResponse = () => issue('CLOUD_OBSERVATION_INVALID_RESPONSE', '云端返回的观测记录格式不兼容', 502);
const scopeMismatch = () => issue('CLOUD_OBSERVATION_SCOPE_MISMATCH', '云端观测记录与所选 Agent 或会话不匹配', 404);

function cloudAgentId(value) {
  if (typeof value !== 'string' || !/^ar-(?!local-)[A-Za-z0-9-]{1,125}$/.test(value)) {
    throw issue('INVALID_AGENT_ID', '云端 Agent ID 无效', 400);
  }
  return value;
}

function boundedInteger(value, fallback, maximum) {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw issue('INVALID_OBSERVATION_PAGE', '云端会话分页参数无效', 400);
  }
  return value;
}

function eventTime(value) {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? new Date(time).toISOString() : undefined;
}

function runStatus(value) {
  const status = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return isActiveCloudTurn(status) || terminal.has(status) ? status : undefined;
}

function latestRun(session) {
  // A present projection supersedes ActiveRun even when its fields cannot be
  // used. Legacy servers omit LatestTurn and retain the existing Active hint.
  const projected = Object.hasOwn(session, 'LatestTurn');
  const runId = projected ? session.LatestTurn?.InvocationId : session.ActiveInvocationId;
  if (!sessionIdentifier(runId)) return null;
  const updatedAt = eventTime(projected ? session.LatestTurn.UpdatedAt : session.ActiveRunUpdatedAt);
  const observedStatus = runStatus(projected ? session.LatestTurn.Status : session.ActiveRunStatus);
  const status = projected && !updatedAt ? 'unknown' : observedStatus || 'unknown';
  const trigger = projected ? undefined : session.ActiveRunTrigger;
  return { runId, status, ...(updatedAt ? { updatedAt } : {}), ...(knownTriggers.has(trigger) ? { trigger } : {}) };
}

function projectTimelineEvent(event) {
  const kind = event.EventType;
  const eventRunId = event.InvocationId;
  const metadataRunId = event.Metadata?.run_id;
  if (sessionIdentifier(eventRunId) && sessionIdentifier(metadataRunId) && eventRunId !== metadataRunId) return null;
  const runId = eventRunId || metadataRunId;
  if (!sessionIdentifier(runId)) return null;
  const at = eventTime(event.Timestamp);
  const status = kind === 'run_status'
    ? runStatus(event.Metadata?.status) || runStatus(event.Content?.status)
    : kind === 'tool_result' && event.Metadata?.is_error === true ? 'failed' : undefined;
  if (kind === 'run_status' && !status) return null;
  const code = event.Metadata?.error_code || event.Content?.error_code;
  const knownPlatformFailure = (kind === 'run_status' || status === 'failed') && knownErrorCodes.has(code);
  const knownModelFailure = kind === 'run_status' && status === 'failed' && isDshModelFailureCode(code);
  const errorCode = knownPlatformFailure || knownModelFailure ? code : undefined;
  const requestId = traceIdentifier(event.Metadata?.request_id || event.RequestId || event.Content?.request_id);
  const failureStage = abnormal.has(status)
    ? normalizeFailureStage(event.Metadata?.failure_stage || event.Content?.failure_stage)
      || (kind === 'tool_result' ? 'tool' : knownModelFailure ? 'model' : undefined) : undefined;
  return {
    runId, seq: Number.isSafeInteger(event.SeqId) ? event.SeqId : null,
    evidence: { kind, ...(at ? { at } : {}), ...(status ? { status } : {}), ...(errorCode ? { errorCode } : {}),
      ...(requestId ? { requestId } : {}), ...(failureStage ? { failureStage } : {}) },
  };
}

function projectTurns(events) {
  const groups = new Map();
  let incomplete = false;
  for (const event of events) {
    if (!eventTypes.includes(event.EventType)) continue;
    const entry = projectTimelineEvent(event);
    if (!entry) { incomplete = true; continue; }
    if (!groups.has(entry.runId)) groups.set(entry.runId, []);
    groups.get(entry.runId).push(entry);
  }
  const items = [];
  for (const [runId, entries] of groups) {
    if (entries.every(entry => entry.seq !== null)) entries.sort((a, b) => a.seq - b.seq);
    else if (entries.every(entry => entry.evidence.at)) entries.sort((a, b) => a.evidence.at.localeCompare(b.evidence.at));
    const timeline = entries.map(entry => entry.evidence);
    const statuses = timeline.filter(entry => entry.kind === 'run_status');
    const latest = statuses.at(-1);
    if (!latest) { incomplete = true; continue; }
    const startedAt = statuses.find(entry => ['starting', 'started', 'in_progress', 'running'].includes(entry.status) && entry.at)?.at;
    const completedAt = terminal.has(latest.status) ? latest.at : undefined;
    const durationMs = Date.parse(completedAt) - Date.parse(startedAt);
    items.push({
      runId, status: latest.status,
      ...(startedAt ? { startedAt } : {}),
      ...(latest.at ? { updatedAt: latest.at } : {}),
      ...(completedAt ? { completedAt } : {}),
      ...(Number.isFinite(durationMs) && durationMs >= 0 ? { durationMs } : {}),
      timeline,
    });
  }
  return { items: items.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || '')), incomplete };
}

export function runtimePage(data, agentId, sessionId) {
  return data?.DataSource === 'runtime' && data.SessionId === sessionId && (data.AgentId == null || data.AgentId === agentId)
    && data.Degraded !== true && data.PersistenceDegraded !== true && data.CursorCompatibleWithRuntime !== false
    && (data.CursorSource == null || data.CursorSource === 'runtime');
}

// Diagnostics can show a partial timeline. Re-enabling the composer instead
// requires an unambiguous order and identity for this invocation's statuses.
export function cloudInvocationStatus({ agentId, sessionId, data }, invocationId) {
  if (!runtimePage(data, agentId, sessionId)) return;
  const { Events, HistoryEpoch, SnapshotSeqId } = data;
  // Older runtimes omit both fields. A partial cursor is never authoritative.
  if ((HistoryEpoch != null || SnapshotSeqId != null) && (typeof HistoryEpoch !== 'string'
    || !HistoryEpoch.trim() || HistoryEpoch.length > 256 || !Number.isSafeInteger(SnapshotSeqId) || SnapshotSeqId < 0)) return;
  const rows = Events.filter(row => row.EventType === 'run_status'
    && (row.InvocationId === invocationId || row.Metadata?.run_id === invocationId));
  if (!rows.length) return;
  const legacy = SnapshotSeqId == null && rows.every(row => row.SeqId == null);
  const statuses = new Map();
  for (const row of rows) {
    if ([row.InvocationId, row.Metadata?.run_id].some(id => id != null && id !== invocationId)) return;
    const status = runStatus(row.Metadata?.status ?? row.Content?.status);
    if (!status || row.Content?.status != null && runStatus(row.Content.status) !== status) return;
    if (legacy && rows.length === 1) return status;
    if (legacy && typeof row.Timestamp !== 'string') return;
    const position = legacy ? Date.parse(row.Timestamp) : row.SeqId;
    if (!Number.isSafeInteger(position)) return;
    if (!legacy && (position < 1 || SnapshotSeqId != null && position > SnapshotSeqId)) return;
    if (statuses.has(position) && statuses.get(position) !== status) return;
    statuses.set(position, status);
  }
  return statuses.get(Math.max(...statuses.keys()));
}

// Both managed and signed RunAgent transports can lose the response after
// admission. Before the first verified event, reconcile only this invocation.
// Never submit a second turn or cancel a detached one on transport loss.
export async function cloudDisconnectError(client, { agentId, sessionId, invocationId, accepted }, signal) {
  if (!accepted && client) {
    try {
      const timeout = AbortSignal.timeout(5000);
      const report = await readCloudTurnHistory(Promise.resolve(client), { agentId, sessionId },
        signal ? AbortSignal.any([signal, timeout]) : timeout);
      accepted = Boolean(cloudInvocationStatus(report, invocationId));
    } catch { /* Unavailable history cannot prove admission. */ }
  }
  return accepted
    ? issue('CLOUD_TURN_DISCONNECTED', '云端已受理本轮消息，连接已中断；请稍后刷新查看结果，勿重复发送。')
    : issue('CLOUD_TURN_UNCONFIRMED', '未能确认云端是否已受理本轮消息；请稍后刷新核对结果，勿重复发送。');
}

// Host-only. The recovery reader needs the exact history window to fetch
// messages. Neither raw events nor cursors are part of the diagnostics RPC.
export async function readCloudTurnHistory(serverClientPromise, payload, signal) {
  const agentId = cloudAgentId(payload?.agentId);
  const sessionId = payload?.sessionId;
  if (!sessionIdentifier(sessionId)) throw issue('INVALID_SESSION_ID', '云端 Session ID 无效', 400);
  const server = await serverClientPromise;
  signal?.throwIfAborted();
  const sessionResponse = await server.action('GetSession', { SessionId: sessionId }, { signal });
  signal?.throwIfAborted();
  const session = sessionResponse.data?.Session;
  if (session?.SessionId !== sessionId || session.AgentId !== agentId) throw scopeMismatch();
  const { data } = await server.action('ListSessionEvents', {
    AgentId: agentId, SessionId: sessionId, EventTypes: eventTypes, Limit: historyLimit,
  }, { signal });
  signal?.throwIfAborted();
  if (!Array.isArray(data?.Events) || data.Events.length > historyLimit) throw invalidResponse();
  const mismatched = row => row?.SessionId !== sessionId || row.AgentId != null && row.AgentId !== agentId;
  if (mismatched(data) || data.Events.some(mismatched)) throw scopeMismatch();
  return { agentId, sessionId, data };
}

export function createCloudObservability({ serverClientPromise, diagnoseTurn, studioObservabilityPromise }) {
  async function sessions(payload, signal) {
    const agentId = cloudAgentId(payload?.agentId);
    const page = boundedInteger(payload?.page, 1, 1000);
    const pageSize = boundedInteger(payload?.pageSize, 20, 50);
    const server = await serverClientPromise;
    signal?.throwIfAborted();
    const { data } = await server.action('ListSessions', { AgentId: agentId, Page: page, PageSize: pageSize, IncludeLatestTurn: true }, { signal });
    signal?.throwIfAborted();
    if (!Array.isArray(data?.Sessions) || data.Sessions.length > pageSize
      || !Number.isSafeInteger(data.Total) || data.Total < data.Sessions.length) throw invalidResponse();
    if (data.Sessions.some(row => row?.AgentId !== agentId || !sessionIdentifier(row.SessionId))) throw scopeMismatch();
    const items = data.Sessions.map(row => {
      const updatedAt = eventTime(row.UpdatedAt);
      return { sessionId: row.SessionId, ...(updatedAt ? { updatedAt } : {}), latest: latestRun(row) };
    });
    return { agentId, page, pageSize, total: data.Total, hasMore: page * pageSize < data.Total, source: 'agentengine-session-directory', items };
  }

  async function turns(payload, signal, includeLocal = true) {
    const { agentId, sessionId, data } = await readCloudTurnHistory(serverClientPromise, payload, signal);
    const { items, incomplete } = projectTurns(data.Events);
    const source = historySources.has(data.DataSource) ? data.DataSource : 'unknown';
    const observability = includeLocal && items.length && await studioObservabilityPromise;
    if (observability) {
      const recent = (await observability.list({ range: '30d', agentId, cloudSessionId: sessionId, executionLocation: 'cloud' }).catch(() => null))?.items || [];
      signal?.throwIfAborted();
      const byRun = new Map();
      for (const row of recent) {
        const id = cloudTraceRunId(row, agentId, sessionId);
        if (id) byRun.set(id, byRun.has(id) ? null : row);
      }
      for (const item of items) {
        const match = byRun.get(item.runId);
        if (!match) continue;
        const traceId = traceIdentifier(match.traceId);
        if (traceId) item.localTrace = { traceId,
          ...(Number.isSafeInteger(match.spanCount) && match.spanCount >= 0 ? { spanCount: match.spanCount } : {}),
          ...(Number.isSafeInteger(match.totalTokens) && match.totalTokens >= 0 ? { totalTokens: match.totalTokens } : {}) };
        if (!abnormal.has(item.status)) continue;
        const local = match.provenance;
        const lastFailure = item.timeline.findLast(event => abnormal.has(event.status));
        item.requestId = lastFailure?.requestId || traceIdentifier(local?.requestId);
        item.failureStage = lastFailure?.failureStage || normalizeFailureStage(local?.failureStage);
        if (!item.requestId) delete item.requestId;
        if (!item.failureStage) delete item.failureStage;
      }
    }
    const partial = incomplete || source === 'unknown' || source === 'control_fallback' || data.Degraded === true || data.PersistenceDegraded === true
      || (typeof data.HasMore === 'boolean' ? data.HasMore : Number.isSafeInteger(data.Total) ? data.Total > data.Events.length : data.Events.length >= historyLimit);
    return { agentId, sessionId, source, partial, items };
  }

  async function diagnosis(payload, signal) {
    const runId = payload?.runId;
    if (!sessionIdentifier(runId)) throw issue('INVALID_RUN_ID', '云端 Turn ID 无效', 400);
    const report = await turns(payload, signal, false);
    const turn = report.items.find(item => item.runId === runId);
    if (!turn) throw issue('CLOUD_TURN_DIAGNOSIS_NOT_FOUND', '所选 Turn 当前不可读取。', 404);
    if (!abnormal.has(turn.status)) throw issue('CLOUD_TURN_DIAGNOSIS_NOT_ABNORMAL', '仅支持诊断已确认异常的 Turn。', 422);
    signal?.throwIfAborted();
    // The timeline already contains only fixed event types, status, timestamps
    // and known platform error codes. The model receives no identity fields.
    const { status, startedAt, completedAt } = turn;
    const timeline = turn.timeline.slice(-24).map(({ kind, at, status, errorCode }) => ({ kind, at, status, errorCode }));
    const omittedEvents = turn.timeline.length - timeline.length;
    const limits = report.partial || omittedEvents ? { partial: true, omittedEvents } : {};
    const result = await diagnoseTurn({ status, startedAt, completedAt, timeline, ...limits }, signal);
    return { ...result, ...limits };
  }

  return { sessions, turns, diagnosis };
}
