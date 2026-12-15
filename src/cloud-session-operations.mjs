import { readSse } from './sse.mjs';
import { readExecutionMode } from './execution-policy.mjs';

const eventTypes = ['user_message', 'assistant_message', 'run_status'];
const activeStatuses = new Set(['running', 'waiting', 'idle', 'unknown']);
const terminalStatuses = new Set(['completed', 'cancelled', 'failed']);
const pageSize = 25;
const identifier = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

export function cloudSessionPromptPreview(value) {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, 64) : '';
}

export function cloudSessionListItem(row) {
  const title = typeof row.Title === 'string' ? row.Title : '';
  const preview = cloudSessionPromptPreview(row.FirstPrompt);
  return { sessionId: row.SessionId, title,
    ...(!title.trim() && preview ? { titlePreview: preview } : {}),
    updatedAt: typeof row.UpdatedAt === 'string' ? row.UpdatedAt : '' };
}

function fail(code, message, status = 400) {
  return Object.assign(new Error(message), { code, status });
}

function id(value, code) {
  if (typeof value !== 'string' || !identifier.test(value)) {
    throw fail(code, '会话、Agent 或运行标识无效');
  }
  return value;
}

function liveApproval(history, sessionId, toolEvents = []) {
  if (history?.SessionId !== sessionId || history.CursorSource !== 'runtime' || history.ActiveRunStatus !== 'waiting'
    || typeof history.ActiveInvocationId !== 'string' || !identifier.test(history.ActiveInvocationId)
    || !Array.isArray(history.PendingInteractions)) return null;
  const item = history.PendingInteractions.find(item => item?.type === 'mcp_approval_request' && item.status === 'in_progress'
    && item.session_id === sessionId && typeof item.id === 'string' && item.id.startsWith('appr_') && identifier.test(item.id)
    && typeof item.run_id === 'string' && identifier.test(item.run_id)
    && Number.isSafeInteger(item.revision) && item.revision > 0);
  if (!item) return null;
  let args = item.name === 'bash' && typeof item.call_id === 'string' && item.call_id
    ? toolEvents.find(event => event?.SessionId === sessionId && event.InvocationId === history.ActiveInvocationId
      && event.EventType === 'tool_call' && event.Metadata?.call_id === item.call_id)?.Metadata.tool_args
    : null;
  if (typeof args === 'string' && args.length <= 8192) {
    try { args = JSON.parse(args); } catch { args = null; }
  }
  const command = args?.command;
  const workdir = args?.workdir ?? args?.cwd;
  const inspectable = args?.sandbox_permissions === 'workspace-write' && args.run_in_background !== true
    && typeof command === 'string' && Boolean(command.trim()) && command.length <= 1024
    && !/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(command)
    && (workdir === undefined || (typeof workdir === 'string' && workdir.length <= 160
      && /^[A-Za-z0-9._/-]+$/.test(workdir) && !workdir.startsWith('/') && !workdir.split('/').includes('..')));
  return { id: item.id, runId: item.run_id, revision: item.revision,
    name: typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 120) : '工具',
    ...(inspectable ? { command, ...(workdir ? { workdir } : {}) } : {}) };
}

function staleApproval() {
  return fail('CLOUD_SESSION_APPROVAL_STALE', '这条审批已处理或已失效，请刷新会话', 409);
}

function unconfirmedApproval() {
  return fail('CLOUD_SESSION_APPROVAL_UNCONFIRMED', '云端尚未确认这条审批，请刷新会话核对', 502);
}

async function decideThroughResponses(client, { interactionId, runId, revision, decision }, agentId, sessionId, key, signal) {
  // The legacy Responses item addresses an immutable approval ID and has no
  // ExpectedRevision field. Only use it for the initial revision of the live
  // approval we just verified. The Runtime checks owner and one-time state.
  const { data: history } = await client.action('ListSessionEvents', {
    AgentId: agentId, SessionId: sessionId, Limit: 1, EventTypes: ['run_status'],
  }, { signal });
  const pending = liveApproval(history, sessionId);
  if (revision !== 1 || pending?.id !== interactionId || pending.runId !== runId || pending.revision !== revision) throw staleApproval();
  const approve = decision === 'allow-once';
  const upstream = await client.streamAction('RunAgent', {
    AgentId: agentId, SessionId: sessionId, InvocationId: key, Stream: true, ApiFormat: 'responses',
    ResponsesInput: [{ type: 'mcp_approval_response', approval_request_id: interactionId, approve }],
  }, { signal });
  let scoped = false;
  for await (const frame of readSse(upstream.body)) {
    if (frame?.type === 'response.created') {
      scoped = frame.response?.session_id === sessionId && frame.response?.metadata?.agentkit?.agentId === agentId;
    }
    if (frame?.type === 'response.approval_resolved' && scoped && frame.approval_request_id === interactionId
      && frame.revision === revision + 1 && frame.decision === (approve ? 'approved' : 'rejected')) {
      return { ok: true, value: { interactionId, runId, revision: frame.revision, decision, duplicate: false } };
    }
  }
  throw unconfirmedApproval();
}

async function decideApproval(client, payload, agentId, sessionId, signal) {
  const { decision, revision, runId, interactionId, idempotencyKey } = payload;
  if (!['allow-once', 'reject'].includes(decision) || !Number.isSafeInteger(revision) || revision < 1
    || [runId, interactionId, idempotencyKey].some(value => typeof value !== 'string' || !identifier.test(value))
    || !interactionId.startsWith('appr_')) {
    throw fail('CLOUD_SESSION_APPROVAL_INVALID', '工具审批请求无效');
  }
  const action = decision === 'allow-once' ? 'approve' : 'reject';
  // The Runtime atomically checks the active interaction and revision. Let it
  // replay a settled receipt if the client lost the original response.
  const scope = new TextEncoder().encode(JSON.stringify([agentId, sessionId, runId, interactionId, revision, action, idempotencyKey]));
  const digest = await crypto.subtle.digest('SHA-256', scope);
  const key = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  let receipt;
  try {
    ({ data: receipt } = await client.action('SubmitInteraction', {
      AgentId: agentId, SessionId: sessionId, RunId: runId, InteractionId: interactionId,
      ExpectedRevision: revision, InteractionAction: action, Response: {}, IdempotencyKey: key,
    }, { signal }));
  } catch (error) {
    // An unregistered KOP action never reached the Runtime. Reuse the
    // Runtime's Responses decision item, without retrying ambiguous writes.
    if (error?.code === 'SERVER_ACTION_NOT_REGISTERED') {
      try {
        return await decideThroughResponses(client, payload, agentId, sessionId, key, signal);
      } catch (fallbackError) {
        if (fallbackError?.status === 404 || fallbackError?.status === 409) throw staleApproval();
        throw fallbackError;
      }
    }
    if (error?.status === 404 || error?.status === 409) throw staleApproval();
    throw error;
  }
  if (receipt?.session_id !== sessionId || receipt.run_id !== runId || receipt.interaction_id !== interactionId
    || receipt.revision !== revision + 1 || receipt.decision !== (action === 'approve' ? 'approved' : 'rejected')
    || !['accepted', 'duplicate'].includes(receipt.status)) {
    throw unconfirmedApproval();
  }
  return { ok: true, value: { interactionId, runId, revision: receipt.revision, decision, duplicate: receipt.status === 'duplicate' } };
}

function historyCursor(source, historyEpoch, seq) {
  return (source === 'runtime' || source === 'control') && typeof historyEpoch === 'string'
    && historyEpoch.length > 0 && historyEpoch.length <= 128 && Number.isSafeInteger(seq) && seq >= 0
    ? { source, historyEpoch, seq } : null;
}

function projectEvent(event) {
  const role = event.EventType === 'user_message' ? 'user' : event.EventType === 'assistant_message' ? 'assistant' : null;
  const text = event.Content?.text;
  if (!role || !Number.isSafeInteger(event.SeqId) || typeof text !== 'string' || !text.trim()) return [];
  return [{ id: String(event.SeqId), role, text, ...(typeof event.InvocationId === 'string' ? { invocationId: event.InvocationId } : {}) }];
}

// Some gateways buffer the SSE headers until the turn ends, including while it
// needs a decision. Confirm this exact invocation from the live Runtime without
// sending another prompt. Stop the losing request as soon as either path wins.
async function submitCloudTurn(client, request, callerSignal) {
  const { AgentId, SessionId, InvocationId } = request;
  const pending = new AbortController();
  const signal = callerSignal ? AbortSignal.any([callerSignal, pending.signal]) : pending.signal;
  const receipt = { ok: true, value: { invocationId: InvocationId } };

  async function stream() {
    const upstream = await client.streamAction('RunAgent', request, { signal });
    for await (const frame of readSse(upstream.body)) {
      const type = frame?.type || frame?.event;
      if (type === 'response.created' || type === 'response.in_progress' || type === 'response.completed') {
        if (frame.response?.session_id !== SessionId || frame.response?.metadata?.agentkit?.agentId !== AgentId) break;
        return receipt;
      }
      if (type === 'response.failed' || type === 'response.canceled' || type === 'error') break;
    }
    throw fail('CLOUD_SESSION_SUBMISSION_UNCONFIRMED', '云端尚未确认本次提交，请先刷新会话状态', 502);
  }

  async function history() {
    for (let delay = 1000; ; delay = Math.min(4000, delay * 2)) {
      signal.throwIfAborted();
      await new Promise(resolve => {
        const timer = setTimeout(done, delay);
        function done() {
          clearTimeout(timer);
          signal.removeEventListener('abort', done);
          resolve();
        }
        signal.addEventListener('abort', done, { once: true });
      });
      signal.throwIfAborted();
      const query = { AgentId, SessionId, Limit: 1, EventTypes: ['run_status'] };
      let current;
      try {
        ({ data: current } = await client.action('ListSessionEvents', query, { signal }));
      } catch {
        // Failure of the optional read must not interrupt an admitted stream.
        continue;
      }
      signal.throwIfAborted();
      if (current?.CursorSource === 'runtime' && !current.Degraded && !current.PersistenceDegraded
        && current.SessionId === SessionId && (current.AgentId === undefined || current.AgentId === AgentId)
        && current.ActiveInvocationId === InvocationId && ['running', 'waiting'].includes(current.ActiveRunStatus)) {
        return receipt;
      }
    }
  }

  try {
    signal.throwIfAborted();
    // ContinueOnDisconnect keeps the accepted turn alive after this response.
    return await Promise.race([stream(), history()]);
  } finally {
    pending.abort();
  }
}

export function createCloudSessionRoutes({ serverClientPromise, getNativeDshCarrier }) {
  return async (endpoint, payload, signal) => {
    if (endpoint === 'agents/cloud-session-native-target') {
      const native = await getNativeDshCarrier?.();
      const target = native?.target;
      return { ok: true, value: { target: target ? { id: target.id, name: target.name, sessionId: target.sessionId } : null } };
    }
    const agentId = id(payload?.agentId, 'INVALID_AGENT_ID');
    const usesNative = payload?.carrier === 'native-dev';
    if (payload?.carrier !== undefined && !usesNative) {
      throw fail('CLOUD_SESSION_UNSUPPORTED', '云端会话连接类型无效');
    }
    const client = usesNative ? await getNativeDshCarrier?.() : await serverClientPromise;
    if (usesNative && (client?.target?.id !== agentId
      || (endpoint !== 'agents/cloud-sessions' && client.target.sessionId !== payload?.sessionId))) {
      throw fail('CLOUD_SESSION_NOT_FOUND', '当前连接找不到该 DEV 原生会话', 404);
    }
    if (endpoint === 'agents/cloud-session-native-observe' && !usesNative) {
      throw fail('CLOUD_SESSION_UNSUPPORTED', '当前会话未启用 DEV 原生连接', 404);
    }
    const agent = await client.getAgent(agentId, { signal });
    if (agent?.managedRuntime !== true || agent?.spec?.runtime?.type !== 'dsh-native') {
      throw fail('CLOUD_SESSION_UNSUPPORTED', '当前入口仅支持 AgentEngine 托管的 DSH Native Agent', 404);
    }
    if (endpoint === 'agents/cloud-sessions') {
      const page = payload?.page ?? 1;
      if (!Number.isSafeInteger(page) || page < 1) throw fail('INVALID_SESSION_PAGE', '会话页码无效');
      const { data } = await client.action('ListSessions', { AgentId: agentId, Page: page, PageSize: pageSize }, { signal });
      const sessions = (data?.Sessions ?? []).filter(row => row?.AgentId === agentId && typeof row.SessionId === 'string')
        .map(cloudSessionListItem);
      return { ok: true, value: { sessions, hasMore: Number(data?.Total) > page * pageSize } };
    }

    const sessionId = id(payload?.sessionId, 'INVALID_SESSION_ID');
    // GetSession uses the platform directory and authenticates the owner. Check
    // its returned Agent ID before every read or write through this entry point.
    const { data: details } = await client.action('GetSession', { SessionId: sessionId }, { signal });
    if (details?.Session?.AgentId !== agentId || details.Session.SessionId !== sessionId) {
      throw fail('CLOUD_SESSION_NOT_FOUND', '当前 Agent 中找不到该会话', 404);
    }

    if (endpoint === 'agents/cloud-session-native-observe') {
      const after = payload?.after;
      if (after !== undefined && (!Number.isSafeInteger(after) || after < -1)) {
        throw fail('CLOUD_SESSION_NATIVE_CURSOR_INVALID', 'DEV 原生游标无效');
      }
      const observed = await client.observe({ agentId, sessionId, after, signal });
      return { ok: true, value: { available: true, cursor: observed.cursor,
        active: observed.active, running: observed.running } };
    }

    if (endpoint === 'agents/cloud-session') {
      const query = { AgentId: agentId, SessionId: sessionId, Limit: 100, EventTypes: eventTypes };
      // History pages belong to a fixed snapshot. They must not advance the
      // live cursor or supply run status and approvals from an older page.
      const earlier = payload.earlierCursor;
      if (earlier !== undefined) {
        const pinned = historyCursor(earlier?.source, earlier?.historyEpoch, earlier?.seq);
        if (!pinned || payload.cursor !== undefined || !Number.isSafeInteger(earlier.before)
          || earlier.before < 1 || earlier.before > pinned.seq) {
          throw fail('CLOUD_SESSION_HISTORY_INVALID', '历史消息游标无效', 400);
        }
        Object.assign(query, { BeforeSeqId: earlier.before, CursorSource: pinned.source,
          HistoryEpoch: pinned.historyEpoch, SnapshotSeqId: pinned.seq });
      }
      const previous = historyCursor(payload?.cursor?.source, payload?.cursor?.historyEpoch, payload?.cursor?.seq);
      const { data: tail } = await client.action('ListSessionEvents', query, { signal });
      if (!Array.isArray(tail?.Events) || tail.SessionId !== sessionId) {
        throw fail('CLOUD_SESSION_HISTORY_INVALID', '云端会话历史暂不可用', 502);
      }
      let cursor = historyCursor(tail.CursorSource, tail.HistoryEpoch, tail.SnapshotSeqId);
      if (earlier && (!cursor || earlier.source !== cursor.source || earlier.historyEpoch !== cursor.historyEpoch
        || earlier.seq !== cursor.seq || tail.Events.some(event => event?.SessionId !== sessionId
          || !Number.isSafeInteger(event.SeqId) || event.SeqId < 0 || event.SeqId >= earlier.before))) {
        throw fail('CLOUD_SESSION_HISTORY_INVALID', '历史消息已变化，请重新打开会话', 409);
      }
      let reset = !cursor || Boolean(previous && (previous.source !== cursor.source
        || previous.historyEpoch !== cursor.historyEpoch || previous.seq > cursor.seq));
      let events = tail.Events;
      let hasMore = false;
      if (previous && cursor && !reset) {
        const first = Math.min(...events.filter(event => Number.isSafeInteger(event?.SeqId)).map(event => event.SeqId));
        if (previous.seq < cursor.seq && tail.HasMore && first > previous.seq) {
          if (cursor.source === 'runtime') {
            const { data: forward } = await client.action('ListSessionEvents', {
              ...query, AfterSeqId: previous.seq, HistoryEpoch: cursor.historyEpoch,
              SnapshotSeqId: cursor.seq, CursorSource: cursor.source, EventOrder: 'session_seq',
            }, { signal });
            if (forward?.SessionId !== sessionId || forward.EventOrder !== 'session_seq' || forward.CursorSource !== cursor.source
              || forward.HistoryEpoch !== cursor.historyEpoch || forward.SnapshotSeqId !== cursor.seq || !Array.isArray(forward.Events)
              || !Number.isSafeInteger(forward.NextCursor) || forward.NextCursor < previous.seq || forward.NextCursor > cursor.seq
              || (forward.HasMore && forward.NextCursor === previous.seq)) {
              throw fail('CLOUD_SESSION_HISTORY_INVALID', '云端会话历史游标不可用，请重新打开会话', 502);
            }
            events = forward.Events;
            hasMore = forward.HasMore === true;
            if (hasMore) cursor = { ...cursor, seq: forward.NextCursor };
          } else {
            reset = true;
          }
        }
        if (!reset) events = events.filter(event => event?.SeqId > previous.seq);
      }
      let rows = events.filter(event => event?.SessionId === sessionId);
      const userEvents = rows.filter(event => event.EventType === 'user_message' && Number.isSafeInteger(event.SeqId));
      if (userEvents.length) {
        // The raw DSH journal also labels injected context as user_message.
        // Only render inputs that the platform's authored-message view confirms.
        const before = Math.max(...userEvents.map(event => event.SeqId)) + 1;
        const snapshot = historyCursor(tail.CursorSource, tail.HistoryEpoch, tail.SnapshotSeqId);
        const { data: transcript } = await client.action('ListSessionMessages', {
          AgentId: agentId, SessionId: sessionId, Limit: 200, BeforeSeqId: before,
          IncludeReasoning: false, IncludeToolEvents: false, IncludeAttachments: false,
          ...(snapshot ? { HistoryEpoch: snapshot.historyEpoch, SnapshotSeqId: snapshot.seq, CursorSource: snapshot.source } : {}),
        }, { signal });
        if (!Array.isArray(transcript?.Messages) || (snapshot && (transcript.HistoryEpoch !== snapshot.historyEpoch
          || transcript.SnapshotSeqId !== snapshot.seq || transcript.CursorSource !== snapshot.source))) {
          throw fail('CLOUD_SESSION_HISTORY_INVALID', '云端对话消息与运行记录暂不同步', 502);
        }
        const authored = new Map(transcript.Messages.filter(message => message?.SessionId === sessionId && message.Role === 'user')
          .map(message => [message.SeqId, message]));
        rows = rows.flatMap(event => {
          if (event.EventType !== 'user_message') return [event];
          const message = authored.get(event.SeqId);
          return message && message.InvocationId === event.InvocationId ? [{ ...event, Content: message.Content }] : [];
        });
      }
      const page = {};
      if ((!previous || reset) && cursor && tail.HasMore === true && Number.isSafeInteger(tail.NextCursor)
        && tail.NextCursor > 0 && tail.NextCursor <= cursor.seq && (!earlier || tail.NextCursor < earlier.before)) {
        page.earlierCursor = { ...cursor, before: tail.NextCursor };
      }
      const visible = rows.toSorted((a, b) => a.SeqId - b.SeqId).flatMap(projectEvent);
      if (earlier) return { ok: true, value: { ...page, events: visible } };
      const last = tail.Events.filter(event => event?.SessionId === sessionId && event.EventType === 'run_status'
        && typeof event.InvocationId === 'string' && terminalStatuses.has(event.Metadata?.status))
        .sort((a, b) => b.SeqId - a.SeqId)[0];
      const status = tail.CursorSource === 'runtime' && activeStatuses.has(tail.ActiveRunStatus) ? tail.ActiveRunStatus : 'unknown';
      const invocationId = (status === 'running' || status === 'waiting') && typeof tail.ActiveInvocationId === 'string'
        ? tail.ActiveInvocationId : null;
      let pendingApproval = liveApproval(tail, sessionId);
      if (pendingApproval?.name === 'bash') {
        try {
          const { data: tools } = await client.action('ListSessionEvents', { ...query, EventTypes: ['tool_call'] }, { signal });
          const current = liveApproval(tools, sessionId, Array.isArray(tools?.Events) ? tools.Events : []);
          if (current?.id === pendingApproval.id && current.runId === pendingApproval.runId && current.revision === pendingApproval.revision) {
            pendingApproval = current;
          }
        } catch {
          signal?.throwIfAborted();
        }
      }
      return { ok: true, value: { status, invocationId, cursor, reset, hasMore,
        ...page, events: visible,
        ...(pendingApproval ? { pendingApproval } : {}),
        ...(last ? { lastRun: { invocationId: last.InvocationId, status: last.Metadata.status } } : {}),
      } };
    }

    if (endpoint === 'agents/cloud-session-approval') return decideApproval(client, payload, agentId, sessionId, signal);
    const invocationId = id(payload?.invocationId, 'INVALID_INVOCATION_ID');
    if (endpoint === 'agents/cloud-session-cancel') {
      await client.action('CancelRun', { AgentId: agentId, SessionId: sessionId, InvocationId: invocationId }, { signal });
      return { ok: true, value: { invocationId } };
    }
    const text = typeof payload?.text === 'string' ? payload.text.trim() : '';
    if (!text || text.length > 32_000) throw fail('CLOUD_SESSION_INPUT_INVALID', '请输入消息，最多 32000 个字符');
    const permissionMode = readExecutionMode(payload.permissionMode);
    if (payload.permissionMode !== undefined && !permissionMode) {
      throw fail('CLOUD_SESSION_PERMISSION_INVALID', '沙箱权限无效');
    }
    const ask = payload.requestToolApproval === true && permissionMode !== 'danger-full-access';
    // With no explicit sandbox choice, retain the approval-first behavior.
    const requestedMode = permissionMode || (ask ? 'read-only' : null);
    return submitCloudTurn(client, {
      AgentId: agentId, SessionId: sessionId, InvocationId: invocationId, Messages: [{ role: 'user', content: text }],
      Stream: true, ApiFormat: 'responses', ContinueOnDisconnect: true,
      ...(requestedMode ? { Metadata: { agentengine: { permission_mode: requestedMode, ...(ask ? { tool_approval_mode: 'ask' } : {}) } } } : {}),
    }, signal);
  };
}
