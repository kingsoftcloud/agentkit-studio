import { STUDIO_SOURCE_HEADERS } from '../../cloud-headers.mjs';
import { closeSync, constants, fstatSync, readSync } from 'node:fs';
import WebSocket from 'ws';
import { hostFetch } from '../../http-fetch.mjs';
import { createStudioNativeDshClient } from '../../managed-dsh-remote-client.mjs';
import { openPrivate } from '../private-state.mjs';

const identifier = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const validId = value => typeof value === 'string' && identifier.test(value);
const reads = new Set(['GetSession', 'ListSessionEvents', 'ListSessionMessages']);
const controls = new Set(['CancelRun', 'SubmitInteraction']);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value, keys) => object(value) && Object.keys(value).length === keys.length
  && keys.every(key => Object.hasOwn(value, key));
const fail = (code, status = 400) => Object.assign(new Error(code), { code, status });
const safeCode = value => typeof value === 'string' && /^(RUNTIME|HISTORY|RESPONSES)_[A-Z0-9_]{1,80}$/.test(value);
const configLimit = 8 * 1024;

function loadConfig(path) {
  let fd;
  try {
    if (typeof path !== 'string' || !path || !constants.O_NOFOLLOW) throw Error();
    fd = openPrivate(path, constants.O_RDONLY);
    if ((fstatSync(fd).mode & 0o777) !== 0o600) throw Error();
    const bytes = Buffer.alloc(configLimit + 1);
    let offset = 0;
    while (offset <= configLimit) {
      const count = readSync(fd, bytes, offset, bytes.length - offset);
      if (!count) break;
      offset += count;
    }
    if (offset > configLimit) throw Error();
    const value = JSON.parse(bytes.subarray(0, offset).toString('utf8'));
    if (!exact(value, ['origin', 'token', 'agentId', 'agentName', 'sessionId', 'versionId', 'manifestSha256', 'principal'])
      || ![value.agentId, value.sessionId, value.versionId].every(validId)
      || typeof value.origin !== 'string' || typeof value.agentName !== 'string' || !value.agentName.trim()
      || value.agentName.length > 120 || /[\x00-\x1f\x7f]/.test(value.agentName)
      || typeof value.manifestSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.manifestSha256)
      || typeof value.token !== 'string' || !/^[!-~]{24,512}$/.test(value.token)
      || !exact(value.principal, ['identityNamespace', 'businessTenantId', 'subjectType', 'subjectId'])
      || !Object.values(value.principal).every(validId) || value.principal.subjectType !== 'user') throw Error();
    const origin = new URL(value.origin);
    const loopback = ['127.0.0.1', '[::1]', 'localhost'].includes(origin.hostname);
    if (origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash
      || (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && loopback))) throw Error();
    return { ...value, origin };
  } catch {
    throw fail('STUDIO_NATIVE_DSH_CONFIG_INVALID');
  } finally { if (fd !== undefined) closeSync(fd); }
}

/** Continue reading an admitted private Runtime request after the caller takes
 * its admission frame. The Host owns the upstream lifetime and a bounded view
 * of that stream is the only object a subscriber can cancel. */
function detachedResponse(upstream, signal) {
  const reader = upstream.body.getReader();
  let subscriber, finished = false;
  const detach = error => {
    if (subscriber && error) subscriber.error(error);
    subscriber = null;
    signal?.removeEventListener('abort', abandon);
  };
  const abandon = () => detach(signal.reason);
  const body = new ReadableStream({
    start(controller) {
      subscriber = controller;
      if (signal?.aborted) abandon();
      else signal?.addEventListener('abort', abandon, { once: true });
      void (async () => {
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!subscriber) continue;
            if (value.byteLength > subscriber.desiredSize) detach(fail('STUDIO_NATIVE_DSH_STREAM_BACKPRESSURE', 502));
            else subscriber.enqueue(value);
          }
          subscriber?.close();
        } catch {
          detach(fail('STUDIO_NATIVE_DSH_STREAM_INTERRUPTED', 502));
        } finally {
          finished = true;
          detach();
          reader.releaseLock();
        }
      })();
    },
    cancel() { if (!finished) detach(); },
  }, { highWaterMark: 1024 * 1024, size: item => item.byteLength });
  return new Response(body, { status: upstream.status, headers: { 'content-type': 'text/event-stream' } });
}

export async function createNativeDshCloudCarrier(configPath) {
  const { origin, token, agentId, agentName, sessionId, versionId, manifestSha256, principal } = loadConfig(configPath);
  const lifetime = new AbortController();
  const target = Object.freeze({ id: agentId, name: agentName, sessionId });
  const scope = Object.freeze({ AgentId: agentId, SessionId: sessionId });
  const headers = {
    ...STUDIO_SOURCE_HEADERS, authorization: 'Bearer ' + token, 'content-type': 'application/json',
    'x-auth-agent-id': agentId, 'x-agentkit-dsh-session-id': sessionId,
    'x-agentengine-target-version-id': versionId, 'x-agentengine-manifest-sha256': manifestSha256,
    'x-agentengine-identity-namespace': principal.identityNamespace,
    'x-agentengine-business-tenant-id': principal.businessTenantId,
    'x-agentengine-subject-type': principal.subjectType, 'x-agentengine-subject-id': principal.subjectId,
  };
  const requestSignal = (ms, signal) => AbortSignal.any([lifetime.signal, AbortSignal.timeout(ms), ...(signal ? [signal] : [])]);

  async function request(path, payload, signal, { readOnly = false } = {}) {
    signal.throwIfAborted();
    try {
      return await hostFetch(new URL(path, origin), {
        method: payload === undefined ? 'GET' : 'POST', redirect: 'error', signal,
        headers: readOnly ? { ...headers, 'x-agentkit-permission-mode': 'read-only' } : headers,
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
      });
    } catch {
      signal.throwIfAborted();
      throw fail('STUDIO_NATIVE_DSH_UNREACHABLE', 502);
    }
  }
  async function readJson(response) {
    try { return await response.json(); }
    catch { throw fail('STUDIO_NATIVE_DSH_RESPONSE_INVALID', 502); }
  }
  async function runtimeAction(name, payload, signal) {
    const response = await request('/agentengine/api/v1/' + name, payload, requestSignal(12_000, signal));
    const result = await readJson(response);
    if (!response.ok || result?.Code !== 0) {
      throw fail(safeCode(result?.ReasonCode) ? result.ReasonCode : 'STUDIO_NATIVE_DSH_ACTION_FAILED',
        response.ok ? 502 : response.status);
    }
    if (result.Action !== name || !object(result.Data)) throw fail('STUDIO_NATIVE_DSH_RESPONSE_INVALID', 502);
    return { data: result.Data };
  }
  function requireScope(payload, { list = false, getSession = false } = {}) {
    if (!object(payload) || (payload.AgentId !== agentId && !(getSession && payload.AgentId === undefined))
      || (list ? payload.SessionId !== undefined : payload.SessionId !== sessionId)) throw fail('STUDIO_NATIVE_DSH_SCOPE_NOT_FOUND', 404);
  }
  async function ownedSession(signal) {
    const result = await runtimeAction('GetSession', scope, signal);
    if (result.data.Session?.AgentId !== agentId || result.data.Session.SessionId !== sessionId) throw fail('STUDIO_NATIVE_DSH_SCOPE_NOT_FOUND', 404);
    return result;
  }
  async function attest(signal) {
    const response = await request('/v1/agentkit/runtime', undefined, requestSignal(12_000, signal));
    if (!response.ok) throw fail('STUDIO_NATIVE_DSH_ATTESTATION_FAILED', response.status);
    const value = await readJson(response);
    if (value?.format !== 'agentengine.managed-runtime/v1' || value.status !== 'ready' || value.runtimeName !== 'dsh-native'
      || value.agentId !== agentId || value.versionId !== versionId || value.manifestSha256 !== manifestSha256) {
      throw fail('STUDIO_NATIVE_DSH_ATTESTATION_FAILED', 409);
    }
  }
  async function streamAction(name, payload, { signal } = {}) {
    requireScope(payload);
    if (name !== 'RunAgent' || payload.ApiFormat !== 'responses' || payload.Stream !== true || !validId(payload.InvocationId)
      || Object.keys(payload).some(key => !['AgentId', 'SessionId', 'InvocationId', 'ApiFormat', 'Stream', 'ContinueOnDisconnect', 'Messages', 'ResponsesInput', 'Metadata'].includes(key))) {
      throw fail('STUDIO_NATIVE_DSH_ACTION_UNSUPPORTED');
    }
    // The direct DEV carrier skips Server admission. Runtime reads the sandbox
    // from a trusted header and the approval policy from Metadata. Only narrow
    // the sandbox here. A broader mode needs Server admission.
    const controls = payload.Metadata?.agentengine;
    const mode = controls?.permission_mode;
    if (mode !== undefined && mode !== 'read-only') throw fail('STUDIO_NATIVE_DSH_ACTION_UNSUPPORTED');
    const readOnly = mode === 'read-only' || controls?.tool_approval_mode !== undefined;
    await ownedSession(signal);
    signal?.throwIfAborted();
    const { ContinueOnDisconnect: _, ...body } = payload;
    const response = await request('/agentengine/api/v1/RunAgent', { ...body, ...scope }, requestSignal(180_000), { readOnly });
    if (!response.ok || !response.body || !response.headers.get('content-type')?.toLowerCase().startsWith('text/event-stream')) {
      await response.body?.cancel().catch(() => {});
      throw fail('STUDIO_NATIVE_DSH_STREAM_UNAVAILABLE', response.ok ? 502 : response.status);
    }
    return detachedResponse(response, signal);
  }
  const native = createStudioNativeDshClient({ agentId, sessionId, streamAction,
    action: (name, payload, { signal } = {}) => {
      requireScope(payload);
      if (name !== 'GetNativeDshAddress') throw fail('STUDIO_NATIVE_DSH_ACTION_UNSUPPORTED');
      return runtimeAction(name, scope, signal);
    },
    openMux: ({ agentId: agent, sessionId: session }) => {
      requireScope({ AgentId: agent, SessionId: session });
      const url = new URL('/api/remote.mux', origin);
      url.protocol = origin.protocol === 'https:' ? 'wss:' : 'ws:';
      return new WebSocket(url, { headers, handshakeTimeout: 5_000, maxPayload: 512 * 1024, followRedirects: false });
    },
  });
  await attest();
  await ownedSession();

  return Object.freeze({
    target,
    close() { lifetime.abort(fail('STUDIO_NATIVE_DSH_CLOSED', 503)); },
    async getAgent(id, { signal } = {}) {
      if (id !== agentId) throw fail('STUDIO_NATIVE_DSH_SCOPE_NOT_FOUND', 404);
      await attest(signal);
      return { managedRuntime: true, metadata: { id: agentId, name: agentName }, spec: { runtime: { type: 'dsh-native' } } };
    },
    async action(name, payload, { signal } = {}) {
      requireScope(payload, { list: name === 'ListSessions', getSession: name === 'GetSession' });
      if (name === 'GetSession') return ownedSession(signal);
      if (name === 'ListSessions') {
        const { Page = 1, PageSize = 25 } = payload;
        if (!Number.isSafeInteger(Page) || Page < 1 || !Number.isSafeInteger(PageSize) || PageSize < 1 || PageSize > 1000) {
          throw fail('STUDIO_NATIVE_DSH_PAGE_INVALID');
        }
        const { data: { Session } } = await ownedSession(signal);
        return { data: { Sessions: Page === 1 ? [Session] : [], Total: 1 } };
      }
      if (!reads.has(name) && !controls.has(name)) throw fail('STUDIO_NATIVE_DSH_ACTION_UNSUPPORTED');
      if (controls.has(name)) await ownedSession(signal);
      if (name === 'SubmitInteraction') {
        const { InteractionAction, Action, ...values } = payload;
        if (Action !== undefined || !['approve', 'reject'].includes(InteractionAction)) throw fail('STUDIO_NATIVE_DSH_ACTION_UNSUPPORTED');
        return runtimeAction(name, { ...values, ...scope, Action: InteractionAction }, signal);
      }
      return runtimeAction(name, { ...payload, ...scope }, signal);
    },
    streamAction,
    async observe({ agentId: agent, sessionId: session, after, signal }) {
      requireScope({ AgentId: agent, SessionId: session });
      if (after !== undefined && (!Number.isSafeInteger(after) || after < -1)) throw fail('STUDIO_NATIVE_DSH_CURSOR_INVALID');
      const deadline = AbortSignal.timeout(8_000);
      const combined = AbortSignal.any([lifetime.signal, deadline, ...(signal ? [signal] : [])]);
      await ownedSession(combined);
      let latest;
      try {
        for await (const state of native.observe({ signal: combined })) {
          latest = { available: true, cursor: state.cursor, active: state.active, running: state.running };
          if (after !== state.cursor) return latest;
        }
      } catch {
        signal?.throwIfAborted();
        lifetime.signal.throwIfAborted();
        if (!deadline.aborted || !latest) throw fail('STUDIO_NATIVE_DSH_OBSERVATION_UNAVAILABLE', 502);
      }
      if (!latest) throw fail('STUDIO_NATIVE_DSH_OBSERVATION_UNAVAILABLE', 502);
      return latest;
    },
  });
}
