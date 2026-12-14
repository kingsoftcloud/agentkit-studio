const activeStatuses = new Set(['running', 'waiting']);
const sessionStatuses = new Set(['idle', 'unknown', ...activeStatuses]);
const terminalStatuses = new Set(['completed', 'cancelled', 'failed']);
const rejectedBeforeSend = new Set(['CLOUD_SESSION_INPUT_INVALID', 'CLOUD_SESSION_NOT_FOUND', 'CLOUD_SESSION_UNSUPPORTED',
  'HOST_CONNECTION_MISSING', 'CLOUD_SESSION_PERMISSION_INVALID', 'RUNTIME_PERMISSION_MODE_DENIED']);
const approvalDecisions = new Set(['allow-once', 'reject']);
const MAX_UNRECONCILED_APPROVALS = 128;
const MAX_APPROVAL_COMMAND_LENGTH = 1024;

function randomIdentifier(prefix) {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return prefix + Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

export function cloudSessionCanSend(state) {
  return state.status === 'idle' && !state.invocationId && !state.pending && !state.readError && !state.canceling;
}

export function cloudSessionCanCancel(state) {
  return activeStatuses.has(state.status) && Boolean(state.invocationId) && !state.readError
    && !state.canceling && state.cancelRequested !== state.invocationId && state.approvalAttempt?.phase !== 'sending';
}

export function cloudSessionCanDismiss(state) {
  return state.status === 'idle' && !state.invocationId && !state.readError
    && Boolean(state.pending) && state.pending.phase !== 'sending';
}

function approvalAvailable(state) {
  return Boolean(state.pendingApproval) && !state.readError && !state.canceling && !state.cancelRequested;
}

export function cloudSessionCanDecideApproval(state) {
  return approvalAvailable(state) && !state.approvalAttempt;
}

export function cloudSessionHasRetryableApproval(state) {
  const { pendingApproval, approvalAttempt } = state;
  if (approvalAttempt?.phase !== 'unknown' || !pendingApproval) return false;
  if (approvalAttempt.payload.decision === 'reject') return true;
  return Boolean(pendingApproval.command && (approvalAttempt.payload.carrier !== 'native-mobile'
    || approvalAttempt.commandDigest && approvalAttempt.commandDigest === pendingApproval.commandDigest));
}

export function cloudSessionCanRetryApproval(state) {
  return approvalAvailable(state) && !state.loading && cloudSessionHasRetryableApproval(state);
}

function projectApproval(snapshot) {
  const approval = snapshot.pendingApproval;
  if (snapshot.status !== 'waiting' || !snapshot.invocationId || typeof approval?.id !== 'string' || !approval.id
    || typeof approval.runId !== 'string' || !approval.runId || typeof approval.name !== 'string' || !approval.name.trim()
    || !Number.isSafeInteger(approval.revision) || approval.revision < 1) return null;
  const projected = { id: approval.id, runId: approval.runId, revision: approval.revision, name: approval.name };
  const { command, workdir } = approval;
  const validWorkdir = workdir === undefined || (typeof workdir === 'string' && workdir.length > 0
    && !/^(?:\/|[A-Za-z]:)|[\\\x00-\x1f\x7f]/.test(workdir) && !workdir.split('/').includes('..'));
  if (typeof command === 'string' && command.length <= MAX_APPROVAL_COMMAND_LENGTH && command.trim() && validWorkdir
    && !/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(command)) {
    return { ...projected, command, ...(workdir === undefined ? {} : { workdir }) };
  }
  return projected;
}

function isSameApproval(a, b, decision) {
  return a && b && a.id === b.id && a.runId === b.runId && a.revision === b.revision
    && (decision !== 'allow-once' || (a.name === b.name && a.command && a.command === b.command && a.workdir === b.workdir));
}

async function approvalCommandDigest({ name, command, workdir }) {
  try {
    const input = new TextEncoder().encode(JSON.stringify([name, command, workdir ?? null]));
    const digest = await globalThis.crypto.subtle.digest('SHA-256', input);
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    return null;
  }
}

// Keep in-flight identifiers and decisions across view changes so returning to
// a view never resends a write with a new key while its result is unknown.
export function createCloudSessionState({ hostRemote, agentId, sessionId, carrier, pendingRuns, approvalAttempts = new Map(),
  newInvocationId = () => randomIdentifier('hh-'), newApprovalKey = () => randomIdentifier('approval-') }) {
  const identity = { agentId, sessionId, ...(carrier ? { carrier } : {}) };
  const key = JSON.stringify(carrier ? [agentId, sessionId, carrier] : [agentId, sessionId]);
  const lifetime = new AbortController(), listeners = new Set();
  let read, readController, cursor = null, historyGeneration = 0;
  let state = { status: null, invocationId: null, lastRun: null, events: [], hasMore: false,
    earlierCursor: null, loadingEarlier: false, earlierError: '',
    pending: pendingRuns.get(key) ?? null, pendingApproval: null, approvalAttempt: null, loading: false, readError: '',
    actionNotice: '', canceling: false, cancelRequested: null };
  function set(change) {
    if (lifetime.signal.aborted) return;
    state = { ...state, ...change };
    for (const listener of listeners) listener(state);
  }
  function updatePending(id, next) {
    if (pendingRuns.get(key)?.invocationId !== id) return;
    if (next) pendingRuns.set(key, next);
    else pendingRuns.delete(key);
    set({ pending: next });
  }
  const approvalKey = approval => JSON.stringify([approval.runId, approval.id, approval.revision]);
  function trackApproval(approval, attempt) {
    if (!approvalAttempts.has(key) && approvalAttempts.size >= MAX_UNRECONCILED_APPROVALS) {
      approvalAttempts.delete(approvalAttempts.keys().next().value);
    }
    approvalAttempts.set(key, attempt);
    if (isSameApproval(approval, state.pendingApproval)) set({ approvalAttempt: attempt });
  }
  const visibleMessage = event => typeof event?.id === 'string' && typeof event.text === 'string'
    && (event.role === 'user' || event.role === 'assistant');
  function clearIfDenied(error) {
    if (!['CLOUD_SESSION_NOT_FOUND', 'CLOUD_SESSION_UNSUPPORTED'].includes(error?.code)
      && error?.status !== 401 && error?.status !== 403) return false;
    historyGeneration++;
    cursor = null;
    set({ events: [], lastRun: null, status: 'unknown', invocationId: null, hasMore: false, cancelRequested: null,
      earlierCursor: null, loadingEarlier: false, earlierError: '',
      pendingApproval: null, approvalAttempt: null, readError: '当前连接无法访问此云端会话。' });
    return true;
  }
  async function loadEarlier() {
    const { earlierCursor } = state;
    if (lifetime.signal.aborted || !earlierCursor || state.loadingEarlier) return;
    const generation = historyGeneration;
    set({ loadingEarlier: true, earlierError: '' });
    try {
      const page = await hostRemote.cloudSession({ ...identity, earlierCursor }, lifetime.signal);
      if (lifetime.signal.aborted || generation !== historyGeneration) return;
      // A live refresh may have appended messages while this page was loading.
      // Preserve that live state, including any newly raised approval.
      const previous = new Map(page.events.filter(visibleMessage).map(event => [event.id, event]));
      for (const event of state.events) previous.set(event.id, event);
      set({ events: [...previous.values()], earlierCursor: page.earlierCursor ?? null, loadingEarlier: false });
    } catch (error) {
      if (lifetime.signal.aborted || generation !== historyGeneration || clearIfDenied(error)) return;
      set({ loadingEarlier: false, earlierError: '更早的消息加载失败，请重试。' });
    }
  }
  async function load(signal) {
    if (signal.aborted) return;
    const generation = historyGeneration;
    const firstPage = !cursor;
    try {
      const snapshot = await hostRemote.cloudSession({ ...identity, ...(cursor ? { cursor } : {}) }, signal);
      if (signal.aborted || generation !== historyGeneration) return;
      if (!sessionStatuses.has(snapshot?.status) || !Array.isArray(snapshot.events)
        || !(snapshot.invocationId === null || typeof snapshot.invocationId === 'string')) throw new TypeError('Invalid cloud session snapshot');
      const pendingApproval = projectApproval(snapshot);
      if (carrier === 'native-mobile' && pendingApproval?.command) {
        pendingApproval.commandDigest = await approvalCommandDigest(pendingApproval);
        if (signal.aborted || generation !== historyGeneration) return;
      }
      const incoming = snapshot.events.filter(visibleMessage);
      let events = state.events;
      if (incoming.length || snapshot.reset) {
        const merged = new Map((snapshot.reset ? [] : events).map(event => [event.id, event]));
        for (const event of incoming) merged.set(event.id, event);
        events = [...merged.values()];
      }
      cursor = snapshot.cursor ?? null;
      const lastRun = terminalStatuses.has(snapshot.lastRun?.status) && typeof snapshot.lastRun.invocationId === 'string'
        ? snapshot.lastRun : snapshot.reset ? null : state.lastRun;
      let pending = pendingRuns.get(key) ?? null;
      if (pending && (snapshot.invocationId === pending.invocationId || lastRun?.invocationId === pending.invocationId
        || incoming.some(event => event.invocationId === pending.invocationId))) {
        pendingRuns.delete(key);
        pending = null;
      }
      const rememberedApproval = approvalAttempts.get(key);
      let approvalAttempt = pendingApproval && rememberedApproval?.target === approvalKey(pendingApproval) ? rememberedApproval : null;
      // The Server can return 409 before forwarding to the Host. Only an
      // authoritative read of the same pending revision may offer an explicit
      // retry. Keep the original decision, idempotency key and command digest.
      if (carrier === 'native-mobile' && approvalAttempt?.phase === 'stale') {
        const retry = { ...approvalAttempt, phase: 'unknown' };
        if (cloudSessionHasRetryableApproval({ pendingApproval, approvalAttempt: retry })) {
          approvalAttempt = retry;
          approvalAttempts.set(key, retry);
        }
      }
      if (rememberedApproval && !approvalAttempt && snapshot.status !== 'unknown') approvalAttempts.delete(key);
      if (snapshot.reset) historyGeneration++;
      set({
        status: snapshot.status, invocationId: snapshot.invocationId, lastRun, events,
        ...(firstPage || snapshot.reset ? { earlierCursor: snapshot.earlierCursor ?? null, loadingEarlier: false, earlierError: '' } : {}),
        pendingApproval, approvalAttempt,
        hasMore: snapshot.hasMore === true && Boolean(cursor), pending, readError: '',
        cancelRequested: state.cancelRequested === snapshot.invocationId ? state.cancelRequested : null,
      });
    } catch (error) {
      if (signal.aborted || generation !== historyGeneration || clearIfDenied(error)) return;
      set({ readError: '云端会话状态读取失败。' });
    }
  }
  function refresh() {
    if (lifetime.signal.aborted) return;
    if (!read) {
      const controller = new AbortController();
      readController = controller;
      const signal = AbortSignal.any([lifetime.signal, controller.signal]);
      read = Promise.resolve().then(() => load(signal)).finally(() => {
        if (controller !== readController) return;
        read = readController = null;
        set({ loading: false });
      });
      set({ loading: true });
    }
    return read;
  }
  async function refreshAfterCurrent() {
    if (read) await read;
    return refresh();
  }
  async function submitApproval(approval, payload) {
    const attempt = { target: approvalKey(approval), payload, phase: 'sending',
      ...(payload.decision === 'allow-once' && approval.commandDigest ? { commandDigest: approval.commandDigest } : {}) };
    trackApproval(approval, attempt);
    let phase = 'submitted';
    try {
      const receipt = await hostRemote.decideCloudSessionApproval(payload, lifetime.signal);
      if (receipt?.interactionId !== payload.interactionId || receipt.runId !== payload.runId
        || receipt.revision !== payload.revision + 1 || receipt.decision !== payload.decision
        || typeof receipt.duplicate !== 'boolean') throw new TypeError('Invalid approval receipt');
    } catch (error) {
      if (error?.code === 'CLOUD_SESSION_APPROVAL_STALE' || error?.status === 409) phase = 'stale';
      else if (error?.code === 'CLOUD_SESSION_APPROVAL_INVALID') phase = 'rejected';
      else phase = 'unknown';
    }
    if (approvalAttempts.get(key) === attempt) trackApproval(approval, { ...attempt, phase });
    await refreshAfterCurrent();
  }
  return {
    getSnapshot: () => state,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    refresh, loadEarlier,
    interruptRefresh() {
      // An offline read may never settle. Release only the snapshot, never an in-flight decision.
      if (!readController) return;
      readController.abort();
      read = readController = null;
      set({ loading: false });
    },
    async send(text, { requestToolApproval = false, permissionMode } = {}) {
      if (lifetime.signal.aborted || !text.trim() || !cloudSessionCanSend(state) || pendingRuns.has(key)) return 'blocked';
      const id = newInvocationId();
      const pending = { invocationId: id, phase: 'sending' };
      pendingRuns.set(key, pending);
      set({ pending, actionNotice: '' });
      try {
        const reply = await hostRemote.sendCloudSession({ ...identity, invocationId: id, text,
          ...(requestToolApproval === true ? { requestToolApproval } : {}),
          ...(permissionMode ? { permissionMode } : {}) }, lifetime.signal);
        if (reply?.invocationId !== id) throw new TypeError('Invalid cloud send receipt');
        updatePending(id, { invocationId: id, phase: 'accepted' });
      } catch (error) {
        if (rejectedBeforeSend.has(error?.code)) {
          updatePending(id, null);
          set({ actionNotice: error.code === 'RUNTIME_PERMISSION_MODE_DENIED'
            ? '当前 Agent 不允许所选沙箱权限，请切换后重试。' : '云端拒绝了这次发送，请刷新会话后重试。' });
          return 'rejected';
        }
        updatePending(id, { invocationId: id, phase: 'unknown' });
        if (!lifetime.signal.aborted) void refresh();
        return 'unknown';
      }
      if (!lifetime.signal.aborted) void refresh();
      return 'submitted';
    },
    async cancel() {
      if (lifetime.signal.aborted || !cloudSessionCanCancel(state)) return;
      const id = state.invocationId;
      set({ canceling: true, actionNotice: '' });
      try {
        const reply = await hostRemote.cancelCloudSession({ ...identity, invocationId: id }, lifetime.signal);
        if (reply?.invocationId !== id) throw new TypeError('Invalid cloud cancel receipt');
        if (state.invocationId === id) set({ cancelRequested: id });
      } catch {
        set({ actionNotice: '停止请求尚未确认。请刷新运行状态。' });
      } finally {
        set({ canceling: false });
        if (!lifetime.signal.aborted) void refresh();
      }
    },
    async dismissPending(id) {
      if (lifetime.signal.aborted || !cloudSessionCanDismiss(state) || state.pending.invocationId !== id) return;
      await refreshAfterCurrent();
      if (!lifetime.signal.aborted && cloudSessionCanDismiss(state) && state.pending.invocationId === id) updatePending(id, null);
    },
    decideApproval(approval, decision) {
      if (lifetime.signal.aborted || !isSameApproval(approval, state.pendingApproval, decision) || !approvalDecisions.has(decision)
        || !cloudSessionCanDecideApproval(state) || approvalAttempts.has(key)) return;
      return submitApproval(state.pendingApproval, { ...identity, runId: approval.runId, interactionId: approval.id,
        revision: approval.revision, decision, idempotencyKey: newApprovalKey() });
    },
    async retryApproval(approval) {
      if (lifetime.signal.aborted || !cloudSessionCanRetryApproval(state)) return;
      const previous = state.approvalAttempt;
      const { decision } = previous.payload;
      if (!isSameApproval(approval, state.pendingApproval, decision)) return;
      await refreshAfterCurrent();
      if (lifetime.signal.aborted || !isSameApproval(approval, state.pendingApproval, decision) || !cloudSessionCanRetryApproval(state)
        || approvalAttempts.get(key) !== previous) return;
      return submitApproval(state.pendingApproval, previous.payload);
    },
    dispose() { lifetime.abort(); listeners.clear(); },
  };
}
