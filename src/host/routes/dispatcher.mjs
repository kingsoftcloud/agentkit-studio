import { STUDIO_OPERATIONS } from '../../contracts/definitions.mjs';

/** Preserve the existing unknown-operation, cancellation and error envelopes. */
export function createControlPlaneDispatcher({ bridge, serverClientPromise, routes }) {
  const allowed = new Set(Object.keys(STUDIO_OPERATIONS));
  const independent = new Set(['host', 'deployments', 'models', 'settings', 'star-harness', 'ksxc', 'traces', 'mobile-remote']);
  for (const endpoint of allowed) {
    if (typeof routes[endpoint.split('/')[0]] !== 'function') {
      throw Object.assign(new Error(`Missing Studio domain route: ${endpoint}`), { code: 'STUDIO_ROUTE_MISSING' });
    }
  }
  return async (endpoint, payload, signal, admission) => {
    signal = AbortSignal.any([bridge.signal, signal].filter(Boolean));
    if (!allowed.has(endpoint)) {
      return { ok: false, error: { code: 'agentkit/not-found', message: 'Unknown AgentKit control endpoint', details: { endpoint } } };
    }
    try {
      signal.throwIfAborted();
      const operation = STUDIO_OPERATIONS[endpoint];
      operation.input(endpoint, payload);
      const domain = endpoint.split('/')[0];
      if (!independent.has(domain) && endpoint !== 'builds/definition') await serverClientPromise;
      signal.throwIfAborted();
      const result = await routes[domain](endpoint, payload, signal, admission);
      operation.output(endpoint, result);
      return result;
    } catch (error) {
      if (signal?.aborted) return { ok: false, error: { code: 'gateway/cancelled', message: 'AgentKit request cancelled', details: {} } };
      return { ok: false, error: { code: error?.code || 'agentkit/server-unavailable', message: error instanceof Error ? error.message : String(error), details: { status: error?.status || 0 } } };
    }
  };
}
