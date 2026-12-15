import { request, STATUS_CODES } from 'node:http';
import { NATIVE_DSH_MUX_PATH } from './managed-dsh-remote.mjs';

const clientHeaders = ['sec-websocket-key', 'sec-websocket-version', 'sec-websocket-protocol', 'sec-websocket-extensions'];
const serverHeaders = ['sec-websocket-accept', 'sec-websocket-protocol', 'sec-websocket-extensions'];
const maxSockets = 32;

function reject(socket, status = 502) {
  if (socket.destroyed) return;
  const code = [400, 401, 404, 409, 429, 503].includes(status) ? status : 502;
  socket.end(`HTTP/1.1 ${code} ${STATUS_CODES[code]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`, () => socket.destroy());
}

/** The outer listener admits the platform connection. The native loopback
 * listener owns the Mux framing, flow control, rights checks, and heartbeat. */
export function registerManagedDshMux(server, authorize) {
  const sockets = new Set();
  server.on('upgrade', async (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    if (req.method !== 'GET' || req.url !== NATIVE_DSH_MUX_PATH) { reject(socket, 404); return; }
    if (String(req.headers.upgrade).toLowerCase() !== 'websocket' || req.headers['sec-websocket-version'] !== '13'
      || typeof req.headers['sec-websocket-key'] !== 'string' || !/^[A-Za-z0-9+/]{22}==$/.test(req.headers['sec-websocket-key'])) {
      reject(socket, 400); return;
    }
    if (sockets.size >= maxSockets) { reject(socket, 429); return; }
    sockets.add(socket);
    const disconnected = new AbortController();
    const handshake = setTimeout(() => socket.destroy(), 8_000).unref();
    let grant, pending, upstream;
    const end = () => socket.destroy();
    socket.once('close', () => {
      sockets.delete(socket);
      disconnected.abort();
      clearTimeout(handshake);
      pending?.destroy();
      upstream?.destroy();
      grant?.signal.removeEventListener('abort', end);
      grant?.close().catch(() => {});
    });
    try {
      grant = await authorize(req, disconnected.signal);
      if (socket.destroyed || grant.signal.aborted) { await grant.close(); socket.destroy(); return; }
      grant.signal.addEventListener('abort', end, { once: true });
      const headers = Object.fromEntries(clientHeaders.flatMap(name => typeof req.headers[name] === 'string' ? [[name, req.headers[name]]] : []));
      pending = request(grant.url, { headers: { ...headers, ...grant.headers, connection: 'Upgrade', upgrade: 'websocket' } });
      pending.once('error', () => reject(socket));
      pending.once('response', response => { response.resume(); reject(socket); });
      pending.once('upgrade', (response, backend, buffered) => {
        clearTimeout(handshake);
        upstream = backend;
        backend.once('error', end);
        backend.once('close', end);
        if (socket.destroyed || typeof response.headers['sec-websocket-accept'] !== 'string') {
          backend.destroy(); socket.destroy(); return;
        }
        const selected = serverHeaders.flatMap(name => typeof response.headers[name] === 'string' ? [`${name}: ${response.headers[name]}\r\n`] : []);
        socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' + selected.join('') + '\r\n');
        if (buffered.length) socket.write(buffered);
        if (head.length) backend.write(head);
        socket.pipe(backend).pipe(socket);
      });
      pending.end();
    } catch (error) { reject(socket, error?.status); }
  });
  return () => { for (const socket of sockets) socket.destroy(); };
}
