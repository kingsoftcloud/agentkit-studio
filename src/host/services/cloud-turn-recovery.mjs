import { randomUUID } from 'node:crypto';
import { cloudChatError, cloudRouteUnavailable, traceIdentifier } from '../../cloud-chat-contract.mjs';
import { MANAGED_APPROVAL_MODES } from '../../managed-runtime-approval.mjs';
import { cloudInvocationStatus, readCloudTurnHistory } from './cloud-observability.mjs';

const stale = () => cloudChatError('CLOUD_INTERACTION_STALE', '交互已变化或不属于当前会话，请重新核对。', 'routing');
const uncertain = () => cloudChatError('CLOUD_INTERACTION_UNCONFIRMED', '未能核实提交结果，请刷新任务状态，勿重复提交。', 'dispatch');
const text = (value, max) => typeof value === 'string' && value.trim() && value.length <= max ? value : undefined;
const interactive = info => info?.Capabilities?.InteractionV1 === true || info?.Capabilities?.interaction_v1?.enabled === true;

// Opt in only when this caller can both receive and resolve the advertised
// default. A question-only or legacy service keeps its original request.
export function cloudApprovalMode(info) {
  const policy = info?.Capabilities?.ApprovalPolicy;
  if (interactive(info) && info.Capabilities.Approval === true && policy?.RuntimeOverride === true
    && MANAGED_APPROVAL_MODES.includes(policy.DefaultMode) && Array.isArray(policy.Modes)
    && policy.Modes.includes(policy.DefaultMode)) return policy.DefaultMode;
}

function questionsOf(items) {
  if (!Array.isArray(items) || !items.length || items.length > 10) return;
  const questions = [];
  for (const item of items) {
    const id = traceIdentifier(item?.id), question = text(item?.question, 2000);
    const options = item?.options ?? [];
    if (!id || !question || questions.some(row => row.id === id) || !Array.isArray(options) || options.length > 20
      || options.some(option => !text(option, 500)) || new Set(options).size !== options.length) return;
    questions.push({ id, question, options, multiSelect: item.multiSelect === true });
  }
  return questions;
}

function answerFor(card, payload) {
  if (card.kind === 'approval') {
    if (!['approve', 'reject'].includes(payload.action)) throw stale();
    return { decision: payload.action };
  }
  const answers = payload.answers;
  if (payload.action !== 'submit' || !answers || typeof answers !== 'object' || Array.isArray(answers)
    || Object.keys(answers).length !== card.questions.length) throw stale();
  for (const { id, options, multiSelect } of card.questions) {
    if (!Object.hasOwn(answers, id)) throw stale();
    const value = answers[id];
    if (multiSelect && options.length) {
      if (!Array.isArray(value) || !value.length || value.length > options.length || new Set(value).size !== value.length
        || value.some(entry => !options.includes(entry))) throw stale();
    } else if (!text(value, 4000) || options.length && !options.includes(value)) throw stale();
  }
  return { answers };
}

// The stream, not a browser tab, owns each available interaction. Only the
// live Host holds the scope and the write authority. Do not persist card data.
export function createCloudExchange({ sessionId, agentId, invocationId, scope, scopeDigest, approvalMode }) {
  const pending = new Map(), closed = new Set();
  let ended = false, runId, confirmed = false;
  const authorized = info => scope && info?.AuthorizationScopeKey === scope && info.Agent?.AgentId === agentId;
  function observe(event) {
    const type = event.type || event.event, item = event.item;
    if (ended) return;
    if (/^response\.(created|in_progress)$/.test(type)) {
      const response = event.response;
      // Managed Responses handles carry the native run separately from the
      // platform InvocationId. Never use the latter as SubmitInteraction.RunId.
      const match = /^resp_[a-f0-9]{32}_([a-f0-9]{32})_[a-f0-9]{32}$/.exec(response?.id);
      if (match && response.session_id === sessionId && response.metadata?.agentkit?.agentId === agentId) runId = 'run_' + match[1];
    }
    if (/^(response\.(completed|failed|cancelled|canceled))$/.test(type)) confirmed = true;
    if (!runId || event.run_id !== runId) return;
    const question = item?.type === 'mcp_user_question';
    const id = traceIdentifier(type === 'response.question_resolved' ? event.question_id
      : type === 'response.approval_resolved' ? event.approval_request_id : item?.id);
    if (!id) return;
    if (['response.question_resolved', 'response.approval_resolved'].includes(type)
      || type === 'response.output_item.done' && (question || item?.type === 'mcp_approval_request')) {
      // A reconnect can deliver a resolution before the replayed request.
      if (pending.delete(id) || closed.size < 100) closed.add(id);
      return;
    }
    if (type !== 'response.output_item.added' || !question && item?.type !== 'mcp_approval_request'
      || item.run_id !== runId || item.session_id !== sessionId || item.status !== 'in_progress'
      || pending.has(id) || closed.has(id) || pending.size + closed.size >= 100) return;
    const revision = item.revision ?? 1;
    if (!Number.isSafeInteger(revision) || revision < 1) return;
    const card = { id, runId, revision, state: 'pending', kind: question ? 'question' : 'approval' };
    if (question) {
      card.questions = questionsOf(item.questions);
      if (!card.questions) return;
      card.draftId = randomUUID();
    } else {
      card.name = text(item.name, 200);
      if (!card.name || item.reason != null && !text(item.reason, 2000)) return;
      if (item.reason) card.reason = item.reason;
    }
    pending.set(id, card);
  }

  function snapshot(info) {
    if (!authorized(info)) throw cloudRouteUnavailable();
    const cards = [...pending.values()].map(card => ({ ...card, actionable: interactive(info)
      && (card.kind !== 'approval' || info.Capabilities.Approval === true) && card.state === 'pending' }));
    return { invocationId, status: ended ? 'settling' : !cards.length ? 'running'
      : cards[0].kind === 'question' ? 'waiting_for_input' : 'waiting_for_approval', pending: cards };
  }

  async function submit(info, payload, server, signal) {
    const card = pending.get(payload.interactionId);
    if (ended || !card || invocationId !== payload.invocationId || card.revision !== payload.revision || card.runId !== payload.runId
      || !snapshot(info).pending.some(row => row.id === card.id && row.actionable)) throw stale();
    const response = answerFor(card, payload);
    signal?.throwIfAborted();
    // Synchronous claim before the first await covers concurrent windows.
    card.state = 'submitting';
    try {
      const { data } = await server.action('SubmitInteraction', {
        AgentId: agentId, SessionId: sessionId, RunId: runId, InteractionId: card.id,
        ExpectedRevision: card.revision, Action: payload.action, Response: response, IdempotencyKey: randomUUID(),
      }, { signal });
      const decision = { approve: 'approved', reject: 'rejected', submit: 'submitted' }[payload.action];
      if (!['accepted', 'duplicate'].includes(data?.status) || data.session_id !== sessionId || data.run_id !== runId
        || data.interaction_id !== card.id || data.revision !== card.revision + 1 || data.decision !== decision) throw uncertain();
      pending.delete(card.id);
      closed.add(card.id);
      return { accepted: true };
    } catch {
      card.state = 'unconfirmed';
      throw uncertain();
    }
  }

  return { observe, snapshot, submit, approvalMode,
    admissionDenied() { confirmed = true; },
    close() { ended = true; pending.clear(); },
    provenance() { return { cloudSessionId: sessionId, cloudInvocationId: invocationId,
      ...(scopeDigest ? { cloudScopeDigest: scopeDigest } : {}),
      ...(!confirmed ? { cloudOutcome: 'unconfirmed' } : {}) }; },
  };
}

function runtimePage(data, agentId, sessionId) {
  return data?.DataSource === 'runtime' && data.SessionId === sessionId && (data.AgentId == null || data.AgentId === agentId)
    && data.Degraded !== true && data.PersistenceDegraded !== true && data.CursorCompatibleWithRuntime !== false
    && (data.CursorSource == null || data.CursorSource === 'runtime');
}

// Only a locally incomplete invocation needs remote reconciliation. The
// native transcript owns all committed replies. Never append history into it.
export async function recoverCloudTrace(trace, server, signal, sessionId) {
  if (!trace) return null;
  const { agentId, provenance } = trace;
  if (provenance?.cloudOutcome !== 'unconfirmed') return { status: trace.status, traceId: trace.traceId,
    ...(trace.status === 'failed' && provenance?.failureStage === 'authorization' ? { failureStage: 'authorization' } : {}) };
  const invocationId = traceIdentifier(provenance.cloudInvocationId);
  const unknown = { status: 'unconfirmed', traceId: trace.traceId, invocationId };
  if (!invocationId || provenance.cloudSessionId !== sessionId) return unknown;
  try {
    const report = await readCloudTurnHistory(server, { agentId, sessionId }, signal);
    if (!runtimePage(report.data, agentId, sessionId)) return unknown;
    // Older services may omit both fields. A partial cursor cannot even
    // confirm the terminal event, so do not release the send guard.
    const { HistoryEpoch, SnapshotSeqId } = report.data;
    const pinned = HistoryEpoch != null || SnapshotSeqId != null;
    if (pinned && (!text(HistoryEpoch, 256) || !Number.isSafeInteger(SnapshotSeqId) || SnapshotSeqId < 0)) return unknown;
    const status = cloudInvocationStatus(report.data, invocationId);
    if (!status) return unknown;
    const result = { ...unknown, status, reconciled: true };
    if (!['completed', 'succeeded', 'success'].includes(status)) return result;
    try {
      const { data } = await server.action('ListSessionMessages', { AgentId: agentId, SessionId: sessionId, Limit: 20,
        ...(pinned ? { HistoryEpoch, SnapshotSeqId, CursorSource: 'runtime' } : {}) }, { signal });
      signal?.throwIfAborted();
      if (!runtimePage(data, agentId, sessionId) || !Array.isArray(data.Messages)
        || pinned && (data.HistoryEpoch !== HistoryEpoch || data.SnapshotSeqId !== SnapshotSeqId)
        || data.Messages.some(message => message?.SessionId !== sessionId || message.AgentId != null && message.AgentId !== agentId)) return result;
      // Dropping one invalid later reply would turn an intermediate message
      // into the apparent final answer. Require one owner of the last slot.
      const rows = data.Messages.filter(message => message.InvocationId === invocationId && message.Role === 'assistant');
      if (!rows.length || rows.some(row => !Number.isSafeInteger(row.SeqId) || row.SeqId < 1 || pinned && row.SeqId > SnapshotSeqId)) return result;
      const last = rows.reduce((a, b) => a.SeqId > b.SeqId ? a : b);
      if (data.Messages.filter(row => row.SeqId === last.SeqId).length !== 1) return result;
      const answer = text(last.Content?.text, 32000);
      if (answer) result.answer = answer;
    } catch { signal?.throwIfAborted(); }
    return result;
  } catch {
    signal?.throwIfAborted();
    return unknown;
  }
}
