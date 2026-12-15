/** Node-side Studio client for a platform-authorized managed DSH connection. */
import { randomUUID } from 'node:crypto';
import { on, once } from 'node:events';

const id = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const callError = code => Object.assign(new Error(code), { code });

export function createStudioNativeDshClient({ agentId, sessionId, action, streamAction, openMux }) {
  if (typeof agentId !== 'string' || !id.test(agentId) || typeof sessionId !== 'string' || !id.test(sessionId) || typeof action !== 'function'
    || typeof streamAction !== 'function' || typeof openMux !== 'function') throw callError('STUDIO_NATIVE_DSH_CONFIG_INVALID');

  const identity = { AgentId: agentId, SessionId: sessionId };
  async function read(name, options, signal) {
    const { data } = await action(name, { ...identity, ...options }, { signal });
    if (data?.SessionId !== sessionId) throw callError('STUDIO_NATIVE_DSH_SESSION_MISMATCH');
    return data;
  }

  return {
    state: ({ signal } = {}) => read('GetNativeDshState', {}, signal),
    history: ({ throughSeq, beforeSeq, maxMessages, signal } = {}) => read('ListNativeDshMessages', {
      ...(throughSeq === undefined ? {} : { ThroughSeq: throughSeq }),
      ...(beforeSeq === undefined ? {} : { BeforeSeq: beforeSeq }),
      ...(maxMessages === undefined ? {} : { MaxMessages: maxMessages }),
    }, signal),
    send({ text, invocationId, signal } = {}) {
      if (typeof invocationId !== 'string' || !id.test(invocationId)
        || typeof text !== 'string' || !text.trim() || text.length > 32_000) throw callError('STUDIO_NATIVE_DSH_INPUT_INVALID');
      return streamAction('RunAgent', { ...identity, InvocationId: invocationId,
        Messages: [{ role: 'user', content: text.trim() }], ApiFormat: 'responses', Stream: true, ContinueOnDisconnect: true }, { signal });
    },
    async *observe({ signal } = {}) {
      signal?.throwIfAborted();
      const { Address: address } = await read('GetNativeDshAddress', {}, signal);
      if (address?.kind !== 'session' || typeof address.sessionId !== 'string' || !id.test(address.sessionId)) {
        throw callError('STUDIO_NATIVE_DSH_ADDRESS_INVALID');
      }
      signal?.throwIfAborted();
      const socket = await openMux({ agentId, sessionId, signal });
      if (socket.readyState === 3) throw callError('STUDIO_NATIVE_DSH_CARRIER_CLOSED');
      const closed = new AbortController();
      // The iterator removes its error handler on abort. Keep one on the socket
      // through close: ws reports an interrupted handshake on the next tick.
      const onError = error => closed.abort(error);
      socket.on('error', onError);
      socket.once('close', () => {
        socket.off('error', onError);
        closed.abort(callError('STUDIO_NATIVE_DSH_CARRIER_CLOSED'));
      });
      const observeSignal = signal ? AbortSignal.any([signal, closed.signal]) : closed.signal;
      const streamId = randomUUID();
      let frames, subscribed = false;
      try {
        observeSignal.throwIfAborted();
        if (socket.readyState !== 0 && socket.readyState !== 1) throw callError('STUDIO_NATIVE_DSH_CARRIER_CLOSED');
        frames = on(socket, 'message', { signal: observeSignal, highWaterMark: 16, lowWaterMark: 8 });
        if (socket.readyState !== 1) await once(socket, 'open', { signal: observeSignal });
        observeSignal.throwIfAborted();
        socket.send(JSON.stringify({ type: 'open', streamId, endpoint: 'session/observeState',
          payload: { args: { request: { sessionId: address.sessionId } } } }));
        subscribed = true;
        for await (const [data, binary] of frames) {
          if (binary || data.length > 512 * 1024) throw callError('STUDIO_NATIVE_DSH_FRAME_INVALID');
          let frame;
          try { frame = JSON.parse(data.toString()); } catch { throw callError('STUDIO_NATIVE_DSH_FRAME_INVALID'); }
          if (frame?.streamId !== streamId) throw callError('STUDIO_NATIVE_DSH_FRAME_INVALID');
          if (frame.type === 'end') return;
          if (frame.type === 'error') throw callError('STUDIO_NATIVE_DSH_REMOTE_REJECTED');
          const state = frame.value;
          if (frame.type !== 'item' || !Number.isSafeInteger(state?.cursor) || state.cursor < -1
            || typeof state.active !== 'boolean' || typeof state.running !== 'boolean'
            || !Array.isArray(state.pendingInput) || !(state.queue === null || Array.isArray(state.queue))) {
            throw callError('STUDIO_NATIVE_DSH_FRAME_INVALID');
          }
          yield { cursor: state.cursor, active: state.active, running: state.running, queued: state.queue?.length ?? null,
            pendingInput: state.pendingInput.filter(kind => ['approval', 'question', 'other'].includes(kind)) };
        }
      } catch (error) {
        signal?.throwIfAborted();
        if (error?.name === 'AbortError' && closed.signal.aborted) throw closed.signal.reason;
        throw error;
      } finally {
        try {
          await frames?.return();
          if (subscribed && socket.readyState === 1) socket.send(JSON.stringify({ type: 'cancel', streamId }));
        } finally {
          socket.close();
        }
      }
    },
  };
}
