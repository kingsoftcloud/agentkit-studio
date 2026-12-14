import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import WebSocket from 'ws';
import { createStudioNativeDshClient } from '../src/managed-dsh-remote-client.mjs';

const sessionId = 'public-session';
const address = { data: { SessionId: sessionId, Address: { kind: 'session', sessionId: 'native-session' } } };
const client = (openMux, action = async () => address) => createStudioNativeDshClient({
  sessionId, agentId: 'test-agent', action, openMux, streamAction: () => assert.fail('unexpected write'),
});

async function handshake(t, onUpgrade) {
  const server = createServer();
  const peers = new Set();
  server.on('upgrade', (_request, peer) => {
    peers.add(peer);
    peer.once('close', () => peers.delete(peer));
    peer.resume();
    onUpgrade(peer);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const closed = Promise.withResolvers();
  let socket;
  t.after(() => {
    if (socket && socket.readyState !== WebSocket.CLOSED) {
      socket.once('error', () => {});
      socket.terminate();
    }
    for (const peer of peers) peer.destroy();
    server.close();
  });
  return {
    open() {
      socket = new WebSocket('ws://127.0.0.1:' + server.address().port + '/api/remote.mux');
      socket.once('close', closed.resolve);
      return socket;
    },
    async checkReleased() {
      await closed.promise;
      assert.equal(socket.readyState, WebSocket.CLOSED);
      for (const event of ['open', 'message', 'error', 'close']) assert.equal(socket.listenerCount(event), 0, event);
    },
  };
}

test('closing a Studio view mid-upgrade cancels observation without an uncaught WebSocket error', { timeout: 3000 }, async t => {
  const controller = new AbortController();
  const mux = await handshake(t, () => controller.abort());
  const view = client(mux.open).observe({ signal: controller.signal });
  await assert.rejects(view.next(), error => error === controller.signal.reason);
  // ws emits error on the next tick when close() interrupts a handshake.
  await mux.checkReleased();
});

test('cancellation while resolving the native address skips the socket entirely', async () => {
  const controller = new AbortController();
  let attempts = 0;
  const studio = client(() => { attempts++; throw new Error('unexpected handshake'); }, async () => {
    controller.abort();
    return address;
  });
  await assert.rejects(studio.observe({ signal: controller.signal }).next(), error => error === controller.signal.reason);
  assert.equal(attempts, 0);
});

test('a socket handed back after cancellation is still closed by Studio', { timeout: 3000 }, async t => {
  const controller = new AbortController();
  const mux = await handshake(t, () => {});
  const studio = client(() => {
    const socket = mux.open();
    controller.abort();
    return socket;
  });
  await assert.rejects(studio.observe({ signal: controller.signal }).next(), error => error === controller.signal.reason);
  await mux.checkReleased();
});

test('a real WebSocket upgrade rejection is still reported to the observer', { timeout: 3000 }, async t => {
  const mux = await handshake(t, peer => peer.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n'));
  await assert.rejects(client(mux.open).observe().next(), /Unexpected server response: 403/);
  await mux.checkReleased();
});
