import { createHash } from 'node:crypto';
import { createWebSocketStream } from 'ws';

export const controlPath = '/_studio-relay/control';
export const dataPrefix = '/_studio-relay/data/';
export const healthPath = '/_studio-relay/healthz';
export const hostHeader = 'x-studio-relay-host';
export const hostIdPattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
export const ticketPattern = /^[a-f0-9]{48}$/;
export const maxFrameBytes = 256 * 1024;

// Both the Relay and the Gateway verify this binding. A desktop can create a
// route for its own random secret only, never choose another Host's address.
export function desktopHostId(token) {
  return 'pc-' + createHash('sha256').update(token).digest('hex').slice(0, 48);
}

export function credential(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43,128}$/.test(value)) {
    throw new Error('Studio Relay requires a base64url credential of at least 32 bytes');
  }
  return value;
}

export function bridgeSocket(socket, websocket) {
  const stream = createWebSocketStream(websocket);
  socket.on('error', () => stream.destroy());
  stream.on('error', () => socket.destroy());
  socket.once('close', () => stream.destroy());
  stream.once('close', () => socket.destroy());
  socket.pipe(stream).pipe(socket);
}
