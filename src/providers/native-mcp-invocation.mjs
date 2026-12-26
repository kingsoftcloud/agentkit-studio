/** Compose the MCP identity for one tool dispatch.
 *
 * Native DSH, Harness and Codex share this composition so the runtimes cannot
 * drift apart: correlation ids are unconditional, business attribution is not.
 */
import { currentBusinessInvocation } from './business-invocation-context.mjs';

// Both Harness and the experimental engine use the native-engine transport.
// Use the Host-bound definition, including the managed service projection.
export function nativeMcpSource(record, fallback) {
  const type = record?.spec?.runtime?.type;
  if (type === 'harness' || (type === 'native-engine' && record.source === 'managed-runtime'
    && record.managedRuntime?.runtimeName === 'harness')) return 'harness';
  return fallback;
}

/** @param {object} input
 * @param {string} [input.source] runtime label used when no RunAgent bound a
 *   business identity (`dsh-native`, `harness` or `codex`).
 */
export function nativeMcpInvocation({ scope, agent, agentId, runId, callId, source = 'dsh-native',
  business = currentBusinessInvocation() } = {}) {
  const nativeSessionId = String(agent?.session?.id || ''), nativeUserId = String(scope?.userId || '');
  if (!business) return { source, sessionId: nativeSessionId, userId: nativeUserId,
    tenantId: scope?.tenantId, workspaceId: scope?.workspaceId, agentId, runId, callId };
  return { source: 'run-agent', sessionId: nativeSessionId, userId: nativeUserId,
    ...(business.userId ? { businessUserId: business.userId } : {}),
    ...(business.sessionId ? { businessSessionId: business.sessionId } : {}),
    nativeSessionId: business.nativeSessionId || nativeSessionId, invocationId: business.requestId,
    businessInvocationId: business.requestId, tenantId: scope?.tenantId, workspaceId: scope?.workspaceId,
    agentId, runId, callId };
}
