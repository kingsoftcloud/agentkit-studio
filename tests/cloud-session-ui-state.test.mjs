import test from 'node:test';
import assert from 'node:assert/strict';
import { cloudSessionCanCancel, cloudSessionCanDecideApproval, cloudSessionCanDismiss, cloudSessionCanRetryApproval,
  cloudSessionCanSend, createCloudSessionState } from '../src/client/state/cloud-session.mjs';
import { createMobileApprovalAttempts, createMobilePendingRuns } from '../src/mobile/cloud-receipts.mjs';

const identity = { agentId: 'ar-cloud', sessionId: 'platform-session' };
const id = 'hh-0123456789abcdef0123456789abcdef';
const cloudStatus = (status, values = {}) => ({ status, invocationId: null, events: [], cursor: null, ...values });
const event = (id, role, text, invocationId) => ({ id, role, text, invocationId });
const cursor = (seq, historyEpoch = 'epoch') => ({ source: 'runtime', historyEpoch, seq });
const approval = { id: 'interaction-approval', runId: 'run-internal', revision: 1, name: 'Bash',
  command: '  printf "%s" "<content>"\nprintf "ok"  ', workdir: 'docs/subdir' };
const toolWaiting = (pendingApproval = approval) => cloudStatus('waiting', { invocationId: id, pendingApproval });
const approvalReceipt = (request, extra = {}) => ({ interactionId: request.interactionId, runId: request.runId,
  decision: request.decision, revision: request.revision + 1, duplicate: false, ...extra });

test('earlier pages preserve in-flight approval and newer messages, without advancing the live cursor', async () => {
  const history = { ...cursor(6), before: 5 };
  const requests = [];
  let finish;
  const controller = createCloudSessionState({ ...identity, pendingRuns: new Map(), hostRemote: {
    async cloudSession(input) {
      requests.push(input);
      if (input.earlierCursor) return new Promise(resolve => { finish = resolve; });
      if (input.cursor) return { ...toolWaiting(), cursor: cursor(8), events: [event('8', 'user', '最新')] };
      return cloudStatus('idle', { cursor: cursor(6), earlierCursor: history, events: [event('5', 'assistant', '保留')] });
    },
  } });
  await controller.refresh();
  const first = controller.loadEarlier();
  assert.equal(controller.getSnapshot().loadingEarlier, true);
  await controller.loadEarlier();
  await controller.refresh();
  finish({ status: 'idle', events: [event('3', 'user', '原文'), event('5', 'assistant', '重复'), event('6', 'tool', '隐藏')] });
  await first;
  const result = controller.getSnapshot();
  assert.equal(result.loadingEarlier, false);
  assert.equal(result.earlierCursor, null);
  assert.equal(result.status, 'waiting');
  assert.equal(result.pendingApproval.id, approval.id);
  assert.deepEqual(result.events.map(row => row.text), ['原文', '保留', '最新']);
  await controller.loadEarlier();
  await controller.refresh();
  assert.deepEqual(requests, [identity, { ...identity, earlierCursor: history }, { ...identity, cursor: cursor(6) },
    { ...identity, cursor: cursor(8) }]);
  controller.dispose();
});

test('late history cannot reappear after a reset, disposal or either direction losing access', async () => {
  for (const operation of ['reset', 'dispose', 'denied', 'older-denied']) {
    let resolveOld, rejectOld, resolveLive;
    const controller = createCloudSessionState({ ...identity, pendingRuns: new Map(), hostRemote: {
      async cloudSession(input) {
        if (input.earlierCursor) return new Promise((resolve, reject) => { resolveOld = resolve; rejectOld = reject; });
        if (!input.cursor) return cloudStatus('idle', { cursor: cursor(9), earlierCursor: { ...cursor(9), before: 7 },
          events: [event('7', 'assistant', '原回复')] });
        if (operation === 'denied') throw Object.assign(Error(), { status: 403 });
        if (operation === 'older-denied') return new Promise(resolve => { resolveLive = resolve; });
        return cloudStatus('idle', { reset: true, cursor: cursor(2, 'new'), events: [event('2', 'user', '替换')] });
      },
    } });
    await controller.refresh();
    const older = controller.loadEarlier();
    if (operation === 'older-denied') {
      const live = controller.refresh();
      await Promise.resolve();
      rejectOld(Object.assign(Error(), { status: 401 }));
      await older;
      resolveLive(cloudStatus('idle', { cursor: cursor(10), events: [event('10', 'assistant', '迟到')] }));
      await live;
    } else {
      if (operation === 'dispose') controller.dispose();
      else await controller.refresh();
      resolveOld({ events: [event('1', 'user', '迟到')] });
      await older;
    }
    const result = controller.getSnapshot();
    assert.deepEqual(result.events.map(e => e.text), operation === 'reset' ? ['替换'] : operation === 'dispose' ? ['原回复'] : []);
    if (operation.endsWith('denied')) assert.match(result.readError, /无法访问/);
    controller.dispose();
  }
});

test('append follows the cloud cursor, deduplicates, and replaces history on a reset', async () => {
  const requests = [];
  const responses = [
    cloudStatus('idle', { events: [event('1', 'user', 'question')], cursor: cursor(1) }),
    cloudStatus('running', { invocationId: id, events: [event('1', 'user', 'question'), event('2', 'assistant', 'answer')], cursor: cursor(2), hasMore: true }),
    cloudStatus('idle', { events: [event('1', 'assistant', 'new epoch')], cursor: cursor(1, 'next'), reset: true }),
  ];
  const controller = createCloudSessionState({ ...identity, pendingRuns: new Map(), hostRemote: { cloudSession: async request => {
    requests.push(request);
    return responses.shift();
  } } });
  await controller.refresh();
  assert.equal(cloudSessionCanSend(controller.getSnapshot()), true);
  await controller.refresh();
  assert.equal(cloudSessionCanCancel(controller.getSnapshot()), true);
  assert.equal(controller.getSnapshot().hasMore, true);
  assert.deepEqual(controller.getSnapshot().events.map(value => value.text), ['question', 'answer']);
  await controller.refresh();
  assert.deepEqual(controller.getSnapshot().events.map(value => value.text), ['new epoch']);
  assert.deepEqual(requests, [identity, { ...identity, cursor: cursor(1) }, { ...identity, cursor: cursor(2) }]);
  controller.dispose();
});

test('an acknowledged send waits for cloud status and stop uses only the authoritative invocation', async () => {
  const requests = [];
  let snapshot = cloudStatus('idle');
  const controller = createCloudSessionState({ ...identity, pendingRuns: new Map(), newInvocationId: () => id, hostRemote: {
    cloudSession: async () => snapshot,
    sendCloudSession: async request => { requests.push(request); return { invocationId: request.invocationId }; },
    cancelCloudSession: async request => { requests.push(request); return { invocationId: request.invocationId }; },
  } });
  assert.equal(await controller.send('not loaded'), 'blocked');
  await controller.refresh();
  assert.equal(await controller.send('hello'), 'submitted');
  await controller.refresh();
  assert.equal(controller.getSnapshot().pending.phase, 'accepted');
  assert.equal(await controller.send('second'), 'blocked');
  await controller.cancel();
  assert.equal(requests.length, 1);

  snapshot = cloudStatus('running', { invocationId: id });
  await controller.refresh();
  assert.equal(controller.getSnapshot().pending, null);
  await controller.cancel();
  await controller.refresh();
  assert.equal(controller.getSnapshot().cancelRequested, id);
  assert.equal(controller.getSnapshot().status, 'running');
  await controller.cancel();
  assert.deepEqual(requests, [{ ...identity, text: 'hello', invocationId: id }, { ...identity, invocationId: id }]);

  snapshot = cloudStatus('idle', { lastRun: { invocationId: id, status: 'cancelled' } });
  await controller.refresh();
  assert.equal(controller.getSnapshot().cancelRequested, null);
  assert.deepEqual(controller.getSnapshot().lastRun, { invocationId: id, status: 'cancelled' });
  controller.dispose();
});

test('unknown submit stays pending after reopening and a matching cloud history event settles it without resending', async () => {
  const pendingRuns = new Map();
  let snapshot = cloudStatus('idle'), sends = 0;
  const options = { ...identity, pendingRuns, newInvocationId: () => id, hostRemote: {
    cloudSession: async () => snapshot, sendCloudSession: async () => { sends++; throw new Error('lost reply'); },
  } };
  const first = createCloudSessionState(options);
  await first.refresh();
  assert.equal(await first.send('hello'), 'unknown');
  first.dispose();
  const reopened = createCloudSessionState(options);
  await reopened.refresh();
  assert.equal(reopened.getSnapshot().pending.phase, 'unknown');
  assert.equal(await reopened.send('hello'), 'blocked');
  snapshot = cloudStatus('idle', { events: [event('7', 'user', 'hello', id)] });
  await reopened.refresh();
  assert.equal(reopened.getSnapshot().pending, null);
  assert.equal(sends, 1);
  reopened.dispose();
});

function browserReceiptStorage() {
  const entries = new Map();
  const window = { sessionStorage: {
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: key => entries.delete(key),
  } };
  return { window, entries };
}

test('revoking one mobile grant keeps the other Agent’s pending run across reloads', () => {
  const { window } = browserReceiptStorage();
  const pending = createMobilePendingRuns(window);
  const scope = agentId => JSON.stringify([agentId, identity.sessionId, 'native-mobile']);
  for (const agentId of ['ar-removed', 'ar-kept']) {
    pending.set(scope(agentId), { invocationId: id, phase: 'accepted' });
  }
  pending.retainAgents(agentId => agentId === 'ar-kept');
  assert(!pending.has(scope('ar-removed')));
  const reloaded = createMobilePendingRuns(window);
  assert.equal(reloaded.size, 1);
  assert.equal(reloaded.get(scope('ar-kept')).invocationId, id);
});

test('a reloaded mobile page reconciles the original in-flight invocation before accepting another send', async () => {
  const { window, entries } = browserReceiptStorage();
  const text = 'Keep this message out of browser storage';
  let snapshot = cloudStatus('idle'), sends = 0;
  const options = { ...identity, carrier: 'native-mobile', newInvocationId: () => id, hostRemote: {
    cloudSession: async () => snapshot,
    sendCloudSession: (_request, signal) => {
      sends++;
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    },
  } };
  const first = createCloudSessionState({ ...options, pendingRuns: createMobilePendingRuns(window) });
  await first.refresh();
  const sending = first.send(text);
  assert.equal(first.getSnapshot().pending.phase, 'sending');
  assert([...entries.values()].every(entry => !entry.includes(text)));

  const pendingRuns = createMobilePendingRuns(window);
  first.dispose();
  assert.equal(await sending, 'unknown');
  const reloaded = createCloudSessionState({ ...options, pendingRuns });
  await reloaded.refresh();
  assert.deepEqual(reloaded.getSnapshot().pending, { invocationId: id, phase: 'unknown' });
  assert.equal(await reloaded.send(text), 'blocked');

  snapshot = cloudStatus('idle', { events: [event('7', 'user', text, id)] });
  await reloaded.refresh();
  assert.equal(reloaded.getSnapshot().pending, null);
  assert.equal(cloudSessionCanSend(reloaded.getSnapshot()), true);
  assert.equal(sends, 1);
  assert.equal(entries.size, 0);
  reloaded.dispose();
});

test('a reloaded mobile page retains its approval decision and only retries the original request', async () => {
  for (const decision of ['allow-once', 'reject']) {
    const { window, entries } = browserReceiptStorage();
    const pending = { ...approval, id: 'appr_mobile' };
    let snapshot = toolWaiting(pending);
    const requests = [];
    const options = { ...identity, carrier: 'native-mobile', pendingRuns: new Map(), hostRemote: {
      cloudSession: async () => snapshot,
      async decideCloudSessionApproval(request) {
        requests.push(request);
        if (requests.length === 1) throw new Error('lost reply');
        snapshot = cloudStatus('idle');
        return approvalReceipt(request);
      },
    } };
    const first = createCloudSessionState({ ...options, approvalAttempts: createMobileApprovalAttempts(window) });
    await first.refresh();
    await first.decideApproval(first.getSnapshot().pendingApproval, decision);
    first.dispose();
    assert.equal(requests.length, 1);
    const serialized = [...entries.values()].join('');
    assert(serialized.includes(requests[0].idempotencyKey));
    assert(!serialized.includes(pending.workdir) && !serialized.includes('printf'));

    const reloaded = createCloudSessionState({ ...options, approvalAttempts: createMobileApprovalAttempts(window) });
    snapshot = decision === 'allow-once' ? toolWaiting({ ...pending, workdir: 'changed/dir' })
      : toolWaiting({ ...pending, command: undefined });
    await reloaded.refresh();
    assert.equal(cloudSessionCanDecideApproval(reloaded.getSnapshot()), false);
    assert.equal(cloudSessionCanRetryApproval(reloaded.getSnapshot()), decision === 'reject');
    if (decision === 'allow-once') {
      await reloaded.retryApproval(reloaded.getSnapshot().pendingApproval);
      assert.equal(requests.length, 1);
      snapshot = toolWaiting(pending);
      await reloaded.refresh();
    }
    assert.equal(cloudSessionCanRetryApproval(reloaded.getSnapshot()), true);
    await reloaded.retryApproval(reloaded.getSnapshot().pendingApproval);
    assert.deepEqual(requests, [requests[0], requests[0]]);
    assert.equal(entries.size, 0);
    assert.equal(reloaded.getSnapshot().pendingApproval, null);
    reloaded.dispose();
  }
});

test('an explicit release rechecks cloud authority and clears an acknowledged reply only when still idle', async () => {
  let snapshot = cloudStatus('idle'), reads = 0, sends = 0;
  const controller = createCloudSessionState({ ...identity, pendingRuns: new Map(), newInvocationId: () => id, hostRemote: {
    cloudSession: async () => { reads++; return snapshot; },
    sendCloudSession: async () => { sends++; return { invocationId: id }; },
  } });
  await controller.refresh();
  await controller.send('first');
  await controller.refresh();
  assert.equal(cloudSessionCanDismiss(controller.getSnapshot()), true);
  snapshot = cloudStatus('running', { invocationId: 'another-run' });
  const previousReads = reads;
  await controller.dismissPending(id);
  assert.equal(reads, previousReads + 1);
  assert.equal(controller.getSnapshot().pending.invocationId, id);
  snapshot = cloudStatus('idle');
  await controller.refresh();
  await controller.dismissPending(id);
  assert.equal(controller.getSnapshot().pending, null);
  assert.equal(sends, 1);
  controller.dispose();
});

test('definitive pre-submission rejection does not retain pending state', async () => {
  const controller = createCloudSessionState({ ...identity, pendingRuns: new Map(), newInvocationId: () => id, hostRemote: {
    cloudSession: async () => cloudStatus('idle'),
    sendCloudSession: async () => { throw Object.assign(Error('Rejected'), { code: 'CLOUD_SESSION_INPUT_INVALID' }); },
  } });
  await controller.refresh();
  assert.equal(await controller.send('hello'), 'rejected');
  assert.equal(controller.getSnapshot().pending, null);
  assert.equal(cloudSessionCanSend(controller.getSnapshot()), true);
  controller.dispose();
});

test('disposing a view aborts its read and blocks late history updates', async () => {
  let signal, resolveRead;
  const controller = createCloudSessionState({ ...identity, pendingRuns: new Map(), hostRemote: {
    cloudSession: (_request, current) => { signal = current; return new Promise(resolve => { resolveRead = resolve; }); },
  } });
  const read = controller.refresh();
  await Promise.resolve();
  controller.dispose();
  assert.equal(signal.aborted, true);
  resolveRead(cloudStatus('idle', { events: [event('1', 'user', 'late history')] }));
  await read;
  assert.deepEqual(controller.getSnapshot().events, []);
});

test('tool approval is sent only for composer opt-in', async () => {
  for (const options of [undefined, { requestToolApproval: false }, { requestToolApproval: true }]) {
    const requests = [];
    const controller = createCloudSessionState({ ...identity, pendingRuns: new Map(), newInvocationId: () => id, hostRemote: {
      cloudSession: async () => cloudStatus('idle'),
      sendCloudSession: async request => { requests.push(request); return { invocationId: request.invocationId }; },
    } });
    await controller.refresh();
    await controller.send('run a tool', options);
    assert.deepEqual(requests[0], { ...identity, invocationId: id, text: 'run a tool',
      ...(options?.requestToolApproval ? { requestToolApproval: true } : {}) });
    controller.dispose();
  }
});

test('an approval stays single-flight and its receipt prevents a duplicate while the cloud view catches up', async () => {
  let snapshot = toolWaiting(), reads = 0, resolveReceipt;
  const requests = [], approvalAttempts = new Map();
  const controller = createCloudSessionState({ ...identity, pendingRuns: new Map(), approvalAttempts, newApprovalKey: () => 'key-one', hostRemote: {
    cloudSession: async () => { reads++; return snapshot; },
    decideCloudSessionApproval: request => { requests.push(request); return new Promise(resolve => { resolveReceipt = resolve; }); },
  } });
  await controller.refresh();
  assert.deepEqual(controller.getSnapshot().pendingApproval, approval);
  assert.equal(cloudSessionCanDecideApproval(controller.getSnapshot()), true);
  const decision = controller.decideApproval(approval, 'allow-once');
  assert.equal(cloudSessionCanCancel(controller.getSnapshot()), false);
  assert.equal(controller.decideApproval(approval, 'reject'), undefined);
  assert.deepEqual(requests, [{ ...identity, runId: approval.runId, interactionId: approval.id, revision: 1,
    idempotencyKey: 'key-one', decision: 'allow-once' }]);
  resolveReceipt(approvalReceipt(requests[0]));
  await decision;
  assert.equal(reads, 2);
  assert.equal(controller.getSnapshot().approvalAttempt.phase, 'submitted');
  assert.equal(controller.decideApproval(approval, 'allow-once'), undefined);
  snapshot = cloudStatus('running', { invocationId: id, pendingApproval: null });
  await controller.refresh();
  assert.equal(controller.getSnapshot().pendingApproval, null);
  assert.equal(controller.getSnapshot().approvalAttempt, null);
  assert.equal(approvalAttempts.size, 0);
  controller.dispose();
});

test('a mobile conflict can only retry the original decision after re-reading the same live approval', async () => {
  for (const decision of ['allow-once', 'reject']) {
    const { window } = browserReceiptStorage();
    const pending = { ...approval, id: 'appr_mobile' };
    const requests = [];
    let snapshot = toolWaiting(pending);
    const controller = createCloudSessionState({ ...identity, carrier: 'native-mobile', pendingRuns: new Map(),
      approvalAttempts: createMobileApprovalAttempts(window), hostRemote: {
        cloudSession: async () => snapshot,
        async decideCloudSessionApproval(request) {
          requests.push(request);
          if (requests.length === 1) throw Object.assign(Error('Conflict'), { code: 'CLOUD_SESSION_APPROVAL_STALE', status: 409 });
          snapshot = cloudStatus('idle');
          return approvalReceipt(request);
        },
      } });
    await controller.refresh();
    await controller.decideApproval(controller.getSnapshot().pendingApproval, decision);
    assert.equal(requests.length, 1);
    assert.equal(cloudSessionCanDecideApproval(controller.getSnapshot()), false);
    assert.equal(cloudSessionCanRetryApproval(controller.getSnapshot()), true);
    if (decision === 'allow-once') {
      snapshot = toolWaiting({ ...pending, command: 'different command' });
      await controller.retryApproval(controller.getSnapshot().pendingApproval);
      assert.equal(requests.length, 1);
      assert.equal(cloudSessionCanRetryApproval(controller.getSnapshot()), false);
      snapshot = toolWaiting(pending);
      await controller.refresh();
    }
    await controller.retryApproval(controller.getSnapshot().pendingApproval);
    assert.deepEqual(requests, [requests[0], requests[0]]);
    assert.equal(controller.getSnapshot().pendingApproval, null);
    controller.dispose();
  }
});

test('a stale decision refreshes the card and old handlers cannot act on its replacement', async () => {
  const replacement = { ...approval, revision: 2 };
  let snapshot = toolWaiting();
  const requests = [];
  const controller = createCloudSessionState({ ...identity, pendingRuns: new Map(), hostRemote: {
    cloudSession: async () => snapshot,
    decideCloudSessionApproval: async request => {
      requests.push(request);
      if (request.revision === 1) {
        snapshot = toolWaiting(replacement);
        throw Object.assign(Error('Stale approval'), { code: 'CLOUD_SESSION_APPROVAL_STALE' });
      }
      snapshot = cloudStatus('idle');
      return approvalReceipt(request);
    },
  } });
  await controller.refresh();
  await controller.decideApproval(approval, 'allow-once');
  assert.deepEqual(controller.getSnapshot().pendingApproval, replacement);
  assert.equal(controller.decideApproval(approval, 'reject'), undefined);
  await controller.decideApproval(replacement, 'reject');
  assert.deepEqual(requests.map(({ revision, decision }) => [revision, decision]), [[1, 'allow-once'], [2, 'reject']]);
  assert.equal(controller.getSnapshot().pendingApproval, null);
  controller.dispose();
});

test('an unknown approval reuses the original decision key after a fresh read, including across view changes', async () => {
  const requests = [], sharedAttempts = new Map();
  let snapshot = toolWaiting(), keys = 0;
  const options = { ...identity, pendingRuns: new Map(), approvalAttempts: sharedAttempts, newApprovalKey: () => String(++keys),
    hostRemote: {
      cloudSession: async () => snapshot,
      decideCloudSessionApproval: async request => {
        requests.push(request);
        if (requests.length === 1) throw Error('reply lost');
        snapshot = cloudStatus('idle');
        return approvalReceipt(request, { duplicate: true });
      },
    },
  };
  const first = createCloudSessionState(options);
  await first.refresh();
  await first.decideApproval(approval, 'reject');
  assert.equal(cloudSessionCanRetryApproval(first.getSnapshot()), true);
  first.dispose();
  const reopened = createCloudSessionState(options);
  assert.equal(reopened.getSnapshot().pendingApproval, null);
  await reopened.refresh();
  assert.equal(reopened.getSnapshot().approvalAttempt.phase, 'unknown');
  assert.equal(reopened.decideApproval(approval, 'allow-once'), undefined);
  await reopened.retryApproval(approval);
  assert.deepEqual(requests[0], requests[1]);
  assert.equal(keys, 1);
  assert.equal(reopened.getSnapshot().pendingApproval, null);
  reopened.dispose();
});

test('retry rechecks the live approval and hides it after another client closes it', async () => {
  let snapshot = toolWaiting(), sent = 0;
  const controller = createCloudSessionState({ ...identity, pendingRuns: new Map(), hostRemote: {
    cloudSession: async () => snapshot,
    decideCloudSessionApproval: async () => { sent++; throw Error('reply lost'); },
  } });
  await controller.refresh();
  await controller.decideApproval(approval, 'reject');
  snapshot = cloudStatus('running', { invocationId: id, pendingApproval: approval });
  await controller.retryApproval(approval);
  assert.equal(sent, 1);
  assert.equal(controller.getSnapshot().pendingApproval, null);
  controller.dispose();
});

test('failed or unknown reads preserve the pending key without offering stale decisions', async () => {
  const approvalAttempts = new Map();
  let snapshot = toolWaiting(), readFailed = false;
  const controller = createCloudSessionState({ ...identity, pendingRuns: new Map(), approvalAttempts, hostRemote: {
    cloudSession: async () => { if (readFailed) throw Error('unavailable'); return snapshot; },
    decideCloudSessionApproval: async () => { throw Error('reply lost'); },
  } });
  await controller.refresh();
  await controller.decideApproval(approval, 'reject');
  readFailed = true;
  await controller.refresh();
  assert.equal(cloudSessionCanRetryApproval(controller.getSnapshot()), false);
  assert.equal(approvalAttempts.size, 1);
  readFailed = false;
  snapshot = cloudStatus('unknown');
  await controller.refresh();
  assert.equal(controller.getSnapshot().pendingApproval, null);
  assert.equal(approvalAttempts.size, 1);
  snapshot = toolWaiting();
  await controller.refresh();
  assert.equal(cloudSessionCanRetryApproval(controller.getSnapshot()), true);
  assert.equal(approvalAttempts.size, 1);
  controller.dispose();
});

test('an approval without complete command details is reject-only even through the controller', async () => {
  for (const details of [{ command: undefined }, { command: 'x'.repeat(1025) }, { workdir: '../outside' }]) {
    const displayed = { ...approval, ...details };
    const requests = [];
    const controller = createCloudSessionState({ ...identity, pendingRuns: new Map(), hostRemote: {
      cloudSession: async () => toolWaiting(displayed),
      decideCloudSessionApproval: async request => { requests.push(request); return approvalReceipt(request); },
    } });
    await controller.refresh();
    assert.equal(controller.getSnapshot().pendingApproval.command, undefined);
    assert.equal(controller.decideApproval(approval, 'allow-once'), undefined);
    assert.equal(controller.decideApproval(controller.getSnapshot().pendingApproval, 'allow-once'), undefined);
    await controller.decideApproval(controller.getSnapshot().pendingApproval, 'reject');
    assert.deepEqual(requests.map(request => request.decision), ['reject']);
    controller.dispose();
  }
});

test('an unknown allow cannot be retried if the exact command disappears during reconciliation', async () => {
  let snapshot = toolWaiting(), decisions = 0;
  const controller = createCloudSessionState({ ...identity, pendingRuns: new Map(), hostRemote: {
    cloudSession: async () => snapshot,
    decideCloudSessionApproval: async () => { decisions++; throw Error('reply lost'); },
  } });
  await controller.refresh();
  await controller.decideApproval(approval, 'allow-once');
  assert.equal(cloudSessionCanRetryApproval(controller.getSnapshot()), true);
  snapshot = toolWaiting({ ...approval, command: undefined });
  await controller.retryApproval(approval);
  assert.equal(decisions, 1);
  assert.equal(cloudSessionCanRetryApproval(controller.getSnapshot()), false);
  controller.dispose();
});
