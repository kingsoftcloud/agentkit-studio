const invocationIdPattern = /^hh-[a-f0-9]{32}$/;
const approvalKeyPattern = /^approval-[a-f0-9]{32}$/;
const identifier = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const commandDigestPattern = /^[a-f0-9]{64}$/;

function createReceiptStore(window, storageKey, normalize) {
  const receipts = new Map();
  let storage;
  try {
    storage = window?.sessionStorage;
    const entries = JSON.parse(storage?.getItem(storageKey) || '[]');
    if (Array.isArray(entries)) {
      for (const entry of entries) {
        if (!Array.isArray(entry)) continue;
        const [scope, value] = entry;
        if (typeof scope !== 'string') continue;
        const receipt = normalize(scope, value);
        if (receipt) receipts.set(scope, receipt);
      }
    }
  } catch {
    // Keep tracking receipts in memory when browser storage is unavailable.
  }

  function save() {
    if (!storage) return;
    try {
      const entries = [];
      for (const [scope, value] of receipts) {
        const receipt = normalize(scope, value);
        if (receipt) entries.push([scope, receipt]);
      }
      if (entries.length) storage.setItem(storageKey, JSON.stringify(entries));
      else storage.removeItem(storageKey);
    } catch {
      // Keep the live receipt when storage writes fail.
    }
  }

  return {
    get size() { return receipts.size; },
    keys: () => receipts.keys(),
    get: scope => receipts.get(scope),
    has: scope => receipts.has(scope),
    set(scope, receipt) {
      receipts.set(scope, receipt);
      save();
    },
    delete(scope) {
      if (receipts.delete(scope)) save();
    },
    retainAgents(isPaired) {
      const previousSize = receipts.size;
      for (const scope of receipts.keys()) {
        let key;
        try { key = JSON.parse(scope); } catch { /* Drop malformed storage entries below. */ }
        if (!Array.isArray(key) || typeof key[0] !== 'string' || !isPaired(key[0])) receipts.delete(scope);
      }
      if (receipts.size !== previousSize) save();
    },
    clear() {
      receipts.clear();
      save();
    },
  };
}

export function createMobilePendingRuns(window = globalThis.window) {
  return createReceiptStore(window, 'agentkit-mobile-pending-runs', (_scope, pending) => {
    if (typeof pending?.invocationId !== 'string' || !invocationIdPattern.test(pending.invocationId)
      || !['sending', 'accepted', 'unknown'].includes(pending.phase)) return null;
    return { invocationId: pending.invocationId, phase: pending.phase === 'sending' ? 'unknown' : pending.phase };
  });
}

export function createMobileApprovalAttempts(window = globalThis.window) {
  return createReceiptStore(window, 'agentkit-mobile-approval-attempts', (scope, attempt) => {
    if (!attempt?.payload || !['sending', 'submitted', 'unknown', 'stale', 'rejected'].includes(attempt.phase)) return null;
    const { agentId, sessionId, carrier, runId, interactionId, revision, decision, idempotencyKey } = attempt.payload;
    if (carrier !== 'native-mobile' || scope !== JSON.stringify([agentId, sessionId, carrier])
      || ![agentId, sessionId, runId, interactionId].every(value => typeof value === 'string' && identifier.test(value))
      || !interactionId.startsWith('appr_') || !Number.isSafeInteger(revision) || revision < 1
      || !['allow-once', 'reject'].includes(decision) || typeof idempotencyKey !== 'string' || !approvalKeyPattern.test(idempotencyKey)) return null;
    const target = JSON.stringify([runId, interactionId, revision]);
    if (attempt.target !== target) return null;
    const { commandDigest } = attempt;
    return { target, payload: { agentId, sessionId, carrier, runId, interactionId, revision, decision, idempotencyKey },
      phase: attempt.phase === 'sending' ? 'unknown' : attempt.phase,
      ...(decision === 'allow-once' && typeof commandDigest === 'string' && commandDigestPattern.test(commandDigest) ? { commandDigest } : {}) };
  });
}
