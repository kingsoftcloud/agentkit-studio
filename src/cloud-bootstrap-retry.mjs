import { setTimeout as delay } from 'node:timers/promises';

// Admission is read-only. Never apply this policy to a turn, a tool or a write.
const transientBootstrapTransport = new Set([
  'ECONNRESET', 'EPIPE', 'EAI_AGAIN', 'ETIMEDOUT', 'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT',
]);

export function bootstrapStatus(code) {
  return (typeof code === 'number' || typeof code === 'string') && /^(0|[1-5][0-9]{2})$/.test(code) ? Number(code) : null;
}

function bootstrapBackoff(response, envelope) {
  const status = response.ok ? bootstrapStatus(envelope?.Code) : response.status;
  if (![429, 502, 503, 504].includes(status)) return null;
  const retryAfter = response.headers.get('retry-after');
  if (retryAfter === null) return status === 429 ? null : 250;
  // Never shorten the server's cooldown to fit an interactive request.
  if (!/^\d+$/.test(retryAfter)) return null;
  const seconds = Number(retryAfter);
  return seconds <= 2 ? Math.max(250, seconds * 1000) : null;
}

// One retry total, including a gateway handoff. The caller owns the timer.
export function createBootstrapRetry(signal, timeoutMs) {
  const expiresAt = Date.now() + timeoutMs;
  const expired = () => signal.aborted || Date.now() >= expiresAt;
  let retried = false;
  async function wait(ms) {
    if (ms === null || retried || signal.aborted || Date.now() + ms >= expiresAt) return false;
    retried = true;
    try { await delay(ms, undefined, { signal }); }
    catch { return false; }
    return !expired();
  }
  return {
    expired,
    afterTransportError: code => transientBootstrapTransport.has(code) && wait(250),
    afterResponse: (response, envelope) => wait(bootstrapBackoff(response, envelope)),
  };
}
