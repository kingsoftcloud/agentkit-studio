import { randomBytes } from 'node:crypto';
import { runtimeError } from './runtime-responses-contract.mjs';

const principalKind = 'studio-managed-dsh-remote';
const sessionRole = Object.freeze({ name: principalKind, resource: 'session',
  actions: Object.freeze(['session/state', 'session/events', 'session/observeState']) });
const socketRole = Object.freeze({ name: principalKind, resource: 'session', actions: Object.freeze(['session/observeState']) });
export const NATIVE_DSH_MUX_PATH = '/api/remote.mux';
const localGrantHeader = 'x-agentkit-internal-dsh-grant';
const inputKinds = new Set(['approval', 'question', 'other']);

function stateView(value) {
  if (!Number.isSafeInteger(value?.cursor) || value.cursor < -1 || typeof value.active !== 'boolean'
    || typeof value.running !== 'boolean' || !Array.isArray(value.pendingInput)
    || !value.pendingInput.every(kind => inputKinds.has(kind)) || !(value.queue === null || Array.isArray(value.queue))) {
    throw runtimeError('RUNTIME_DSH_REMOTE_STATE_INVALID', 502);
  }
  return { cursor: value.cursor, active: value.active, running: value.running,
    queued: value.queue?.length ?? null, pendingInput: [...value.pendingInput] };
}

function historyView(value) {
  if (!Number.isSafeInteger(value?.cursor) || value.cursor < -1 || !Array.isArray(value.records) || typeof value.hasMore !== 'boolean') {
    throw runtimeError('RUNTIME_DSH_REMOTE_HISTORY_INVALID', 502);
  }
  const messages = [];
  let bytes = 0;
  for (const entry of value.records) {
    const record = entry?.type === 'event' ? entry.event : null;
    if (!Number.isSafeInteger(record?.seq) || record.seq < 0 || record.seq > value.cursor) continue;
    const authored = record.type === 'user/message' && record.data?.source?.kind === 'user'
      && typeof record.data.source.rpcId === 'string';
    const role = authored ? 'user' : record.type === 'assistant/message' ? 'assistant' : null;
    const content = authored ? record.data.content : record.data?.message?.content;
    if (!role || !Array.isArray(content)) continue;
    const text = content.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('');
    if (!text.trim()) continue;
    bytes += Buffer.byteLength(text);
    if (bytes > 512 * 1024) throw runtimeError('RUNTIME_DSH_REMOTE_HISTORY_TOO_LARGE', 413);
    messages.push({ seq: record.seq, role, text });
  }
  return { cursor: value.cursor, hasMore: value.hasMore, messages };
}

/** The platform must resolve ownership before calling this adapter. Every call
 * goes through native DSH Remote access as a non-owner for one native Session. */
export function createManagedDshRemote(ctx) {
  const connection = ctx.get('connection'), gateway = ctx.get('typertGateway'), access = ctx.get('remoteAccess');
  if (typeof connection?.createPeer !== 'function' || typeof gateway?.invoke !== 'function'
    || typeof gateway?.stream !== 'function' || typeof access?.registerPolicy !== 'function') {
    throw runtimeError('RUNTIME_DSH_REMOTE_UNAVAILABLE', 503);
  }
  const scopes = new WeakMap();
  access.registerPolicy(principalKind, { bindings(principal) {
    const binding = scopes.get(principal);
    return binding ? [binding] : [];
  } });
  const socketScopes = new Map();
  const grants = new Map();
  const authentication = ctx.get('connection.authentication'), web = ctx.get('webServer');
  if (typeof authentication?.register === 'function') authentication.register({ authenticate(request) {
    const credential = typeof request.headers?.get === 'function' ? request.headers.get(localGrantHeader) : request.headers?.[localGrantHeader];
    if (!credential || request.method !== 'GET' || request.transport !== 'upgrade') return;
    let target;
    try { target = new URL(request.url, 'http://127.0.0.1'); } catch { return; }
    if (target.pathname !== NATIVE_DSH_MUX_PATH || target.search || target.hash) return;
    const peer = grants.get(credential);
    grants.delete(credential);
    if (peer && !peer.signal.aborted) return peer;
  } });

  function open(nativeSessionId, signal, role = sessionRole) {
    signal.throwIfAborted();
    const principal = Object.freeze({ kind: principalKind });
    const peer = connection.createPeer({ principal, interactions: 'none' });
    scopes.set(principal, { role, resource: { kind: 'session', id: nativeSessionId } });
    return { peer, call: (method, request) => ({ namespace: 'session', method, args: { request }, peer, signal }),
      close: () => { scopes.delete(principal); return peer.dispose(); } };
  }

  async function read(method, nativeSessionId, request, signal, project) {
    const scope = open(nativeSessionId, signal);
    try {
      const result = await gateway.invoke(scope.call(method, request));
      signal.throwIfAborted();
      return project(result);
    } finally { await scope.close(); }
  }

  return {
    state: (sessionId, signal) => read('state', sessionId, { sessionId }, signal, stateView),
    history: (sessionId, { throughSeq, beforeSeq, maxMessages }, signal) => read('events', sessionId, {
      address: { kind: 'session', sessionId }, maxMessages,
      ...(throughSeq === undefined ? {} : { throughSeq }), ...(beforeSeq === undefined ? {} : { beforeSeq }),
    }, signal, historyView),
    async *observe(sessionId, signal) {
      const scope = open(sessionId, signal);
      try {
        const frames = await gateway.stream(scope.call('observeState', { sessionId }));
        for await (const frame of frames) {
          signal.throwIfAborted();
          yield stateView(frame);
        }
      } finally { await scope.close(); }
    },
    mux(sessionId, signal) {
      if (typeof authentication?.register !== 'function' || typeof web?.getOrigin !== 'function') {
        throw runtimeError('RUNTIME_DSH_REMOTE_MUX_UNAVAILABLE', 503);
      }
      let url;
      try { url = new URL(NATIVE_DSH_MUX_PATH, web.getOrigin()); }
      catch { throw runtimeError('RUNTIME_DSH_REMOTE_MUX_UNAVAILABLE', 503); }
      if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port) throw runtimeError('RUNTIME_DSH_REMOTE_MUX_UNAVAILABLE', 503);
      const scope = open(sessionId, signal, socketRole);
      const credential = randomBytes(32).toString('hex');
      grants.set(credential, scope.peer);
      const peers = socketScopes.get(sessionId) || new Set();
      socketScopes.set(sessionId, peers);
      const close = () => {
        grants.delete(credential);
        peers.delete(close);
        if (!peers.size && socketScopes.get(sessionId) === peers) socketScopes.delete(sessionId);
        return scope.close();
      };
      peers.add(close);
      return { url, headers: { [localGrantHeader]: credential }, signal: scope.peer.signal, close };
    },
    async revokeMux(sessionId) {
      await Promise.all([...socketScopes.get(sessionId) || []].map(close => close()));
    },
  };
}
