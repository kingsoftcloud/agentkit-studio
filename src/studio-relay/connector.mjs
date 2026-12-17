import { createConnection } from 'node:net';
import { createServer as createTlsServer } from 'node:tls';
import { WebSocket } from 'ws';
import { bridgeSocket, controlPath, credential, dataPrefix, hostHeader, hostIdPattern, maxFrameBytes, ticketPattern } from './transport.mjs';

export function connectStudioRelay({ url, token, hostId, localPort, retryDelayMs = 1000, heartbeatMs = 15000, onStatus = () => {} }) {
  const origin = new URL(url);
  const loopback = ['127.0.0.1', '[::1]', 'localhost'].includes(origin.hostname);
  if (origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash
    || !(origin.protocol === 'https:' || (loopback && origin.protocol === 'http:'))) {
    throw new Error('Studio Relay requires an HTTPS origin');
  }
  if (!Number.isInteger(localPort) || localPort < 1 || localPort > 65535) throw new Error('Invalid local Studio port');
  if (hostId !== undefined && (typeof hostId !== 'string' || !hostIdPattern.test(hostId))) {
    throw new Error('Invalid Studio Relay Host ID');
  }
  origin.protocol = origin.protocol === 'https:' ? 'wss:' : 'ws:';
  const headers = { authorization: 'Bearer ' + credential(token) };
  if (hostId !== undefined) headers[hostHeader] = hostId;
  const options = { headers, handshakeTimeout: 8000,
    maxPayload: maxFrameBytes, perMessageDeflate: false };
  const streams = new Map();
  let control;
  let retry;
  let backoff = retryDelayMs;
  let stopped = false;

  function openStream(ticket) {
    if (streams.size >= 128 || streams.has(ticket)) return;
    const local = createConnection({ host: '127.0.0.1', port: localPort });
    const state = { local };
    streams.set(ticket, state);
    local.setNoDelay(true);
    local.on('error', () => local.destroy());
    local.once('close', () => {
      if (streams.get(ticket) === state) streams.delete(ticket);
      if (state.data?.readyState === WebSocket.CONNECTING) state.data.terminate();
    });
    local.once('connect', () => {
      const data = new WebSocket(new URL(dataPrefix + ticket, origin), options);
      state.data = data;
      data.on('error', () => local.destroy());
      data.once('close', () => local.destroy());
      data.once('open', () => {
        if (local.destroyed) data.terminate();
        else bridgeSocket(local, data);
      });
    });
  }

  function clearStreams() {
    for (const { local, data } of streams.values()) {
      local.destroy();
      data?.terminate();
    }
    streams.clear();
  }

  function dial() {
    const socket = new WebSocket(new URL(controlPath, origin), options);
    control = socket;
    let heartbeat;
    let awaitingPong = false;
    socket.on('error', () => {});
    socket.once('open', () => {
      backoff = retryDelayMs;
      // A sleeping laptop can lose the route without receiving a TCP close.
      // Probe from this side too, so a stale socket reuses the normal reconnect path.
      heartbeat = setInterval(() => {
        if (socket.readyState !== WebSocket.OPEN) return;
        if (awaitingPong) return socket.terminate();
        awaitingPong = true;
        socket.ping();
      }, heartbeatMs);
      heartbeat.unref();
      onStatus('connected');
    });
    socket.on('pong', () => { awaitingPong = false; });
    socket.on('message', (message, binary) => {
      if (binary || message.length > 160) return;
      let instruction;
      try { instruction = JSON.parse(message.toString()); } catch { return; }
      if (instruction?.type === 'open' && typeof instruction.ticket === 'string' && ticketPattern.test(instruction.ticket)) {
        openStream(instruction.ticket);
      }
    });
    socket.once('close', () => {
      clearInterval(heartbeat);
      clearStreams();
      if (stopped) return;
      onStatus('disconnected');
      retry = setTimeout(dial, backoff);
      backoff = Math.min(backoff * 2, 30000);
    });
  }

  dial();
  return { close() {
    stopped = true;
    clearTimeout(retry);
    clearStreams();
    control.terminate();
  } };
}

export async function connectStudioRelayTls({ key, cert, localPort, hostId, ...options }) {
  if (typeof hostId !== 'string' || !hostIdPattern.test(hostId)) throw new Error('TLS requires a Studio Relay Host ID');
  if (!Number.isInteger(localPort) || localPort < 1 || localPort > 65535) throw new Error('Invalid local Studio port');
  const sockets = new Set();
  function track(socket) {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  }
  const listener = createTlsServer({ key, cert, minVersion: 'TLSv1.2', handshakeTimeout: 8000 }, incoming => {
    const studio = createConnection({ host: '127.0.0.1', port: localPort });
    track(studio);
    incoming.on('error', () => studio.destroy());
    studio.on('error', () => incoming.destroy());
    incoming.once('close', () => studio.destroy());
    studio.once('close', () => incoming.destroy());
    incoming.pipe(studio).pipe(incoming);
  });
  listener.on('connection', track);
  await new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', () => {
      listener.removeListener('error', reject);
      resolve();
    });
  });
  const closeListener = () => {
    for (const socket of sockets) socket.destroy();
    return new Promise(resolve => listener.close(resolve));
  };
  try {
    const connector = connectStudioRelay({ ...options, hostId, localPort: listener.address().port });
    return { async close() { connector.close(); await closeListener(); } };
  } catch (error) {
    await closeListener();
    throw error;
  }
}
