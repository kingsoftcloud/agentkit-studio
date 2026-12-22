/** Bounded public history projection over native persistence slices.
 * Public seq = native seq + 1: 0 remains an empty history watermark.
 */
import { runtimeError } from './runtime-responses-contract.mjs';
import { CODEX_TOOL_EVENT } from './providers/codex-tool-events.mjs';
import { hostedHarnessView } from './harness-view-presentation.mjs';
import { NATIVE_ENGINE_EVENT } from './providers/native-engine-runtime.mjs';

const text = parts => (parts || []).filter(part => part.type === 'text').map(part => part.text || '').join('');
const content = value => Array.isArray(value) ? value : [];
const integer = (value, min = 0) => Number.isSafeInteger(value) && value >= min;
const publicEventTypes = new Set(['turn/start', 'turn/end', 'user/message', 'assistant/message', 'tool/call', 'tool/result', 'mcp.authorization.requested', 'mcp.authorization.updated', 'ksxc.oauth.interaction', CODEX_TOOL_EVENT, NATIVE_ENGINE_EVENT]);
const groupRequest = group => group.requestId ?? group.events.find(event => event.type === 'user/message' && event.data?.source?.rpcId)?.data.source.rpcId;

// A KSXC OAuth pause closes the native turn before tools/list returns. Only
// reconcile that exact interrupt, preserving real failures and original cursors.
function projectDiscovery(events) {
  const pending = new Map();
  return events.flatMap(event => {
    const data = event.data;
    if (event.type === 'turn/start') pending.clear();
    if (event.type === 'ksxc.oauth.discovery') {
      if (data.status === 'awaiting_authorization') {
        if (pending.get(data.callId)?.waitId !== data.waitId) pending.set(data.callId, { waitId:data.waitId });
        return [];
      }
      const entry = pending.get(data.callId);
      if (!entry || entry.waitId !== data.waitId) return [];
      pending.delete(data.callId);
      if (!entry.closed) return [];
      const result = data.status === 'resumed'
        ? {callId:entry.closed.callId, name:entry.closed.name, phase:'completed', content:[{type:'text',text:'已获取 MCP 工具目录'}]}
        : entry.closed;
      return [{...event, type:CODEX_TOOL_EVENT, data:result}];
    }
    if (event.type === CODEX_TOOL_EVENT && data?.phase === 'failed' && typeof data.callId === 'string'
        && data.error?.code === 'KSXC_TOOL_OUTCOME_UNKNOWN') {
      const entry = pending.get(data.callId.slice(data.callId.indexOf(':') + 1));
      if (entry) { entry.closed = data; return []; }
    }
    return [event];
  });
}

function groupEvents(events, kind, after = -1) {
  if (events.some(event => event.type === 'ksxc.oauth.discovery')) events = projectDiscovery(events);
  const groups = []; let group;
  for (const event of events) {
    if (event.type === 'turn/start') { group = { start: event.seq + 1, events: [], messages: 0, closed: false }; groups.push(group); }
    if (!group) continue;
    group.events.push(event);
    if (event.type === 'turn/end') group.closed = true;
    if (kind === 'events' ? publicEventTypes.has(event.type) && event.seq + 1 > after : event.type === 'assistant/message' || (event.type === 'user/message' && event.data?.source?.rpcId)) group.messages++;
  }
  // A recovery is an internal continuation of the same public invocation.
  // Keep native events immutable while retaining the original message anchor.
  for (const current of groups) {
    current.oauth = current.events.some(event => event.type.startsWith('mcp.authorization.')
      || (event.type === 'user/message' && event.data?.source?.kind === 'mcp-oauth'));
    if (!current.events.some(event => event.type === 'user/message' && event.data?.source?.kind === 'mcp-oauth')) continue;
    const original = groups.find(candidate => candidate !== current && groupRequest(candidate) === groupRequest(current));
    if (original) { current.start = original.start; original.oauth = true; original.continued = true; }
  }
  return groups;
}

function selectGroups(groups, limit, forward) {
  const chosen = []; let count = 0;
  for (const group of forward ? groups : groups.toReversed()) {
    if (!group.messages) continue;
    if (chosen.length && count + group.messages > limit) break;
    chosen.push(group); count += group.messages;
    if (count >= limit) break;
  }
  return forward ? chosen : chosen.toReversed();
}

async function projectGroup(group, session, invocationId, options) {
  const request = groupRequest(group);
  if (!request) return [];
  const invocation = await invocationId(session.nativeSessionId, request);
  if (options.kind === 'events') return group.events.filter(event => publicEventTypes.has(event.type)).flatMap(event => {
    const data = event.data || {}, message = event.type === 'user/message' ? data : data.message;
    const value = text(content(message?.content));
    const base = { EventId: `${session.sessionId}:${event.seq + 1}`, SessionId: session.sessionId, SeqId: event.seq + 1,
      InvocationId: invocation, Timestamp: new Date(event.time).toISOString(), Author: event.type === 'user/message' ? 'user' : 'assistant',
      Content: { text: value, parts: value ? [{ text: value }] : [] }, Metadata: {} };
    if (event.type.startsWith('mcp.authorization.')) return {...base,EventType:event.type,Content:{session_event:data}};
    if (event.type === 'ksxc.oauth.interaction') {
      if (data.session_id !== session.sessionId || data.run_id !== invocation || data.family !== 'interaction'
        || !['interaction.requested', 'interaction.resolved', 'interaction.cancelled'].includes(data.event_type)) return [];
      return { ...base, EventType: data.event_type, Content: { session_event: { ...data, seq: base.SeqId } } };
    }
    if (event.type === NATIVE_ENGINE_EVENT) {
      const view = hostedHarnessView(event);
      return view ? { ...base, EventType: 'harness_view', Content: { harness_view: view } } : [];
    }
    if (event.type === 'user/message' && (event.data?.source?.kind === 'mcp-oauth'
      || (group.oauth && !event.data?.source?.rpcId))) return [];
    if (event.type === 'user/message' || event.type === 'assistant/message') return { ...base, EventType: event.type.replace('/', '_') };
    if (event.type === 'turn/start' || event.type === 'turn/end') {
      const reason = data.reason?.kind;
      return { ...base, EventType: 'run_status', Metadata: { run_id: invocation, status: event.type === 'turn/start' || group.continued || options._managedOAuthPending?.includes(invocation) ? 'in_progress'
        : reason === 'completed' ? 'completed' : reason === 'aborted' ? 'cancelled' : 'failed', ...(data.reason?.error?.code ? { error_code: data.reason.error.code } : {}) } };
    }
    const codex = event.type === CODEX_TOOL_EVENT;
    const result = event.type === 'tool/result' || (codex && data.phase !== 'started');
    return { ...base, EventType: result ? 'tool_result' : 'tool_call', Metadata: { call_id: codex || !result ? data.callId : data.message?.source?.callId,
      tool_name: data.name || 'tool', ...(result ? { tool_output: codex ? text(content(data.content)) : value, is_error: codex ? data.phase === 'failed' : data.message?.isError === true }
        : { tool_args: data.arguments }) } };
  }).filter(event => !options.EventTypes?.length || options.EventTypes.includes(event.EventType));
  const tools = new Map();
  const lastAssistant = group.events.findLast(event => event.type === 'assistant/message');
  const call = (event, data, callId) => {
    if (!tools.has(callId)) tools.set(callId, { Type: 'tool_call', SeqId: event.seq + 1, ToolCallId: callId,
      Name: data.name || 'tool', Args: data.arguments, Status: 'running' });
    return tools.get(callId);
  };
  for (const event of group.events) {
    const data = event.data || {};
    if (event.type === 'tool/call') call(event, data, data.callId);
    if (event.type === 'tool/result') Object.assign(call(event, data, data.message?.source?.callId), {
      Result: text(content(data.message?.content)), Status: data.message?.isError ? 'failed' : 'completed', ResultSeqId: event.seq + 1 });
    if (event.type === CODEX_TOOL_EVENT) {
      const tool = call(event, data, data.callId);
      if (data.phase !== 'started') Object.assign(tool, { Result: text(content(data.content)), Status: data.phase === 'failed' ? 'failed' : 'completed', ResultSeqId: event.seq + 1 });
    }
  }
  return group.events.flatMap(event => {
    const role = event.type === 'user/message' && event.data?.source?.rpcId && event.data.source.kind !== 'mcp-oauth' ? 'user' : event.type === 'assistant/message' ? 'assistant' : null;
    if (!role) return [];
    const message = role === 'user' ? event.data : event.data?.message;
    const parts = content(message?.content);
    const result = { MessageId: `${session.sessionId}:${event.seq + 1}`, SessionId: session.sessionId, Role: role,
      Content: { text: text(parts) }, SeqId: event.seq + 1, StartSeqId: group.start, InvocationId: invocation,
      Timestamp: new Date(event.time).toISOString() };
    if (role === 'assistant') {
      if (options.IncludeReasoning) result.Reasoning = parts.filter(part => part.type === 'reasoning').map(part => ({ text: part.text || '', SeqId: event.seq + 1 }));
      if (options.IncludeToolEvents && event === lastAssistant) result.ToolEvents = [...tools.values()];
    }
    return [result];
  });
}

async function readManagedHistoryPage({ handle, session, latestSeq, request, invocationId, signal, kind = 'messages' }) {
  const ordered = kind === 'events' && request.EventOrder === 'session_seq';
  const limit = request.Limit ?? 50, before = request.BeforeSeqId, after = request.AfterSeqId ?? (ordered ? 0 : undefined);
  const offset = kind === 'events' && !ordered ? request.Offset : undefined;
  if (!integer(limit, 1) || limit > (kind === 'events' ? 1000 : 200) || (before !== undefined && !integer(before, 1))
    || (after !== undefined && !integer(after)) || (!ordered && before !== undefined && after !== undefined)
    || (offset !== undefined && !integer(offset))) throw runtimeError('RUNTIME_HISTORY_CURSOR_INVALID');
  for (const key of ['IncludeReasoning', 'IncludeToolEvents', 'IncludeAttachments']) {
    if (request[key] !== undefined && typeof request[key] !== 'boolean') throw runtimeError('RUNTIME_HISTORY_INPUT_INVALID');
  }
  if ((request.HistoryEpoch !== undefined && request.HistoryEpoch !== session.epoch) || (request.CursorSource && request.CursorSource !== 'runtime')) throw runtimeError('HISTORY_RELOAD_REQUIRED', 409);
  const snapshot = request.SnapshotSeqId ?? latestSeq;
  if (!integer(snapshot) || snapshot > latestSeq) throw runtimeError('HISTORY_RELOAD_REQUIRED', 409);
  // Stable cursors from this producer are invocation boundaries. Do not mix
  // another snapshot or source with a continuation page.
  if ((before !== undefined || (after ?? 0) > 0 || (offset ?? 0) > 0) && (!request.HistoryEpoch || request.SnapshotSeqId === undefined)) throw runtimeError('HISTORY_RELOAD_REQUIRED', 409);
  const metadata = { SessionId: session.sessionId, DataSource: 'runtime', CursorSource: 'runtime', HistoryEpoch: session.epoch,
    SnapshotSeqId: snapshot, PersistenceDegraded: false, Degraded: false, CursorCompatibleWithRuntime: true, SessionContractVersion: 2 };
  const forward = after !== undefined;
  const upper = Math.min(snapshot, before === undefined ? snapshot : before - 1);
  let position = forward ? Math.min(after, upper) : upper;
  let events = [], bytes = 0, count = 0, groups = [], selected = [];
  const readBatch = async (offset, length) => {
    signal.throwIfAborted();
    const batch = (await handle.read(offset, length, { signal })).events;
    if (batch.length !== length || batch.some((event, index) => event.seq !== offset + index)) throw runtimeError('RUNTIME_HISTORY_PREFIX_UNAVAILABLE', 503);
    count += batch.length; bytes += Buffer.byteLength(JSON.stringify(batch));
    if (count > 8192 || bytes > 16 * 1024 * 1024) throw runtimeError('HISTORY_PROJECTION_BUDGET_EXCEEDED', 429);
    return batch;
  };
  if (offset !== undefined) {
    // Existing Hosted UI pages newest-first by Offset and needs an exact Total.
    // Count/project the same frozen native view under the shared read budget;
    // never report a page-sized total or materialize a second history store.
    for (let start = 0; start < snapshot; start += 256) events.push(...await readBatch(start, Math.min(256, snapshot - start)));
    const projected = (await Promise.all(groupEvents(events, kind).map(group => projectGroup(group, session, invocationId, { ...request, kind })))).flat()
      .filter(event => (before === undefined || event.SeqId < before) && (after === undefined || event.SeqId > after)).toReversed();
    const page = projected.slice(offset, offset + limit), hasMore = offset + page.length < projected.length;
    return { ...metadata, Events: page, Total: projected.length, Offset: offset, Limit: limit, HasMore: hasMore,
      LatestSeqId: snapshot, NextCursor: hasMore ? page.at(-1)?.SeqId ?? null : null };
  }
  if (kind === 'events' && forward && position > 0 && position < upper) {
    // Event pages can end inside a turn. Reconstruct only that turn's prefix
    // to recover its public invocation identity, without exposing it twice.
    let cut = position;
    while (cut > 0) {
      const offset = Math.max(0, cut - 256);
      const batch = await readBatch(offset, cut - offset);
      const start = batch.findLast(event => event.type === 'turn/start');
      if (start) { position = start.seq; break; }
      cut = offset; position = cut;
    }
  }
  while (forward ? position < upper : position > 0) {
    signal.throwIfAborted();
    const offset = forward ? position : Math.max(0, position - 256);
    const length = forward ? Math.min(256, upper - position) : position - offset;
    const batch = await readBatch(offset, length);
    events = forward ? [...events, ...batch] : [...batch, ...events];
    position = forward ? offset + length : offset;
    groups = groupEvents(events, kind, after);
    // A backward page may start inside an earlier invocation; its unknown
    // prefix cannot be projected until another bounded slice reaches its start.
    const candidates = forward && position < upper ? groups.filter(group => group.closed) : groups;
    selected = selectGroups(candidates, limit, forward);
    const messages = selected.reduce((sum, group) => sum + group.messages, 0);
    const hasAdditionalGroup = candidates.some(group => group.messages && !selected.includes(group));
    if (messages >= limit || hasAdditionalGroup) break;
  }
  if (kind === 'events' && before !== undefined) for (const group of selected) {
    // A backwards page can end before this turn's user/request header. Read
    // only enough of its suffix to recover ownership; never project that suffix
    // or cross a turn/snapshot boundary to borrow another request's identity.
    if (groupRequest(group)) continue;
    let offset = group.events.at(-1).seq + 1, done = false;
    while (offset < snapshot && !done) {
      const batch = await readBatch(offset, Math.min(256, snapshot - offset));
      for (const event of batch) {
        if (event.type === 'turn/start' || event.type === 'turn/end') { done = true; break; }
        if (event.type === 'user/message' && event.data?.source?.rpcId) {
          group.requestId = event.data.source.rpcId; done = true; break;
        }
      }
      offset += batch.length;
    }
  }
  const projected = (await Promise.all(selected.map(group => projectGroup(group, session, invocationId, { ...request, kind })))).flat()
    .filter(item => kind !== 'events' || after === undefined || item.SeqId > after);
  const messages = kind === 'events' ? forward ? projected.slice(0, limit) : projected.slice(-limit) : projected;
  const hasUnselected = groups.some(group => group.messages && !selected.includes(group));
  const hasMore = projected.length > messages.length || hasUnselected || (forward ? position < upper : position > 0);
  const latest = kind === 'events' && messages.length ? messages.at(-1).SeqId
    : selected.length ? selected.at(-1).events.at(-1).seq + 1 : forward ? position : Math.min(snapshot, after || 0);
  return { ...metadata, [kind === 'events' ? 'Events' : 'Messages']: messages, LatestSeqId: latest,
    HasMore: hasMore, NextCursor: ordered ? Math.max(after, latest)
      : !forward && hasMore && selected.length ? kind === 'events' ? messages[0]?.SeqId ?? selected[0].start : selected[0].start : null,
    ...(ordered ? { EventOrder: 'session_seq' } : {}) };
}

export const readManagedSessionMessages = options => readManagedHistoryPage(options);
export const readManagedSessionEvents = options => readManagedHistoryPage({ ...options, kind: 'events' });
