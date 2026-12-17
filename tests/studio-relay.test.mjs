import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { Agent, createServer, request } from 'node:http';
import { createConnection } from 'node:net';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket, WebSocketServer } from 'ws';
import { connectStudioRelay } from '../src/studio-relay/connector.mjs';
import { startStudioRelay } from '../src/studio-relay/server.mjs';
import { controlPath, dataPrefix, desktopHostId, healthPath, hostHeader } from '../src/studio-relay/transport.mjs';

async function waitForConnector(url, connected) {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    const health = await (await fetch(url + healthPath)).json();
    if (health.connected === connected) return;
    await delay(20);
  }
  assert.fail('Relay connector did not reach the expected state');
}

function rejectedUpgrade(url, authorization, hostId) {
  return new Promise((resolve, reject) => {
    const headers = { authorization, ...(hostId === undefined ? {} : { [hostHeader]: hostId }) };
    const client = new WebSocket(url, { headers });
    client.on('error', reject);
    client.once('open', () => {
      client.terminate();
      reject(new Error('Unexpected upgrade'));
    });
    client.once('unexpected-response', (request, response) => {
      response.resume();
      resolve(response.statusCode);
    });
  });
}

function openGatewayTunnel(relay, authority, token) {
  return new Promise((resolve, reject) => {
    const upstream = request({
      hostname: '127.0.0.1', port: relay.edgePort, method: 'CONNECT', path: authority,
      headers: token ? { authorization: 'Bearer ' + token } : {},
    });
    upstream.on('error', reject);
    upstream.on('connect', (response, socket, head) => {
      if (head.length) socket.unshift(head);
      if (response.statusCode !== 200) socket.destroy();
      resolve({ status: response.statusCode, socket });
    });
    upstream.end();
  });
}

async function readScopedFixture(relay, hostId, gatewayToken) {
  const { status, socket } = await openGatewayTunnel(relay, hostId + ':443', gatewayToken);
  assert.equal(status, 200);
  socket.write('GET /native HTTP/1.1\r\nHost: studio.example.test\r\nConnection: close\r\n\r\n');
  const chunks = [];
  for await (const chunk of socket) chunks.push(chunk);
  const response = Buffer.concat(chunks).toString();
  assert.match(response, /^HTTP\/1\.1 200 OK\r\n/);
  return JSON.parse(response.slice(response.indexOf('\r\n\r\n') + 4));
}

function postFixture(ingress, body) {
  return new Promise((resolve, reject) => {
    const upstream = request(ingress + '/native?fixture=1', {
      method: 'POST', headers: { host: 'studio-relay-dev.example.test', cookie: 'owner=fixture' },
    }, response => {
      const chunks = [];
      response.setEncoding('utf8').on('data', chunk => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => {
        try { resolve(JSON.parse(chunks.join(''))); } catch (error) { reject(error); }
      });
    });
    upstream.on('error', reject);
    upstream.end(body);
  });
}

test('desktop routes require opt-in, possession of the matching secret and an active connector', { timeout: 8000 }, async t => {
  const token = randomBytes(32).toString('base64url');
  const hostId = desktopHostId(token);
  const gatewayToken = randomBytes(32).toString('base64url');
  const registered = randomBytes(32).toString('base64url');
  const common = { gatewayToken, host: '127.0.0.1', controlPort: 0, edgePort: 0 };
  const classic = await startStudioRelay({ ...common, hosts: { registered } });
  t.after(() => classic.close());
  assert.equal(await rejectedUpgrade('ws://127.0.0.1:' + classic.controlPort + controlPath, 'Bearer ' + token, hostId), 401);
  await assert.rejects(startStudioRelay({ ...common, hosts: { [hostId]: registered }, allowDesktopPairing: true }));
  const relay = await startStudioRelay({ ...common, hosts: { registered }, allowDesktopPairing: true });
  t.after(() => relay.close());
  const control = 'ws://127.0.0.1:' + relay.controlPort + controlPath;
  for (const [secret, id] of [[token, 'registered'], [token, desktopHostId('other')],
    [registered, desktopHostId(registered)], [gatewayToken, desktopHostId(gatewayToken)]]) {
    assert.equal(await rejectedUpgrade(control, 'Bearer ' + secret, id), 401);
  }
  const client = new WebSocket(control, { headers: { authorization: 'Bearer ' + token, [hostHeader]: hostId } });
  t.after(() => client.terminate());
  await once(client, 'open');
  assert.equal(await rejectedUpgrade(control, 'Bearer ' + token, hostId), 409);
  assert.equal((await openGatewayTunnel(relay, hostId + ':443', token)).status, 401);
  const closed = once(client, 'close');
  client.close();
  await closed;
  await waitForConnector('http://127.0.0.1:' + relay.controlPort, false);
  assert.equal((await openGatewayTunnel(relay, hostId + ':443', gatewayToken)).status, 404);
});

test('Studio Relay authenticates one connector and forwards HTTP and a native WebSocket to fixed loopback', async t => {
  const token = randomBytes(32).toString('base64url');
  const relay = await startStudioRelay({ token, host: '127.0.0.1', controlPort: 0, edgePort: 0 });
  const target = createServer((request, response) => {
    if (request.headers.cookie !== 'owner=fixture') {
      response.writeHead(401).end();
      return;
    }
    const body = [];
    request.on('data', chunk => body.push(chunk));
    request.on('end', () => response.end(JSON.stringify({
      path: request.url,
      host: request.headers.host,
      body: Buffer.concat(body).toString(),
      relayCredentialForwarded: Boolean(request.headers.authorization),
    })));
  });
  const native = new WebSocketServer({ server: target });
  native.on('connection', client => client.on('message', (message, binary) => client.send(message, { binary })));
  target.listen(0, '127.0.0.1');
  await once(target, 'listening');
  let connector;
  let viewer;
  t.after(async () => {
    viewer?.terminate();
    connector?.close();
    for (const client of native.clients) client.terminate();
    target.closeAllConnections();
    await Promise.all([new Promise(resolve => target.close(resolve)), relay.close()]);
  });

  const ingress = 'http://127.0.0.1:' + relay.edgePort;
  const control = 'http://127.0.0.1:' + relay.controlPort;
  const websocketControl = 'ws://127.0.0.1:' + relay.controlPort;
  assert.equal((await fetch(ingress)).status, 503);
  assert.equal(await rejectedUpgrade(websocketControl + controlPath, 'Bearer invalid'), 401);
  assert.equal(await rejectedUpgrade(websocketControl + dataPrefix + 'a'.repeat(48), 'Bearer ' + token), 404);
  connector = connectStudioRelay({ url: control, token, localPort: target.address().port });
  await waitForConnector(control, true);
  assert.equal(await rejectedUpgrade(websocketControl + controlPath, 'Bearer ' + token), 409);
  assert.equal((await fetch(ingress)).status, 401);

  const replies = await Promise.all(['first', 'second'].map(body => postFixture(ingress, body)));
  assert.deepEqual(replies.map(reply => reply.body), ['first', 'second']);
  for (const reply of replies) assert.deepEqual(reply, {
    path: '/native?fixture=1', host: 'studio-relay-dev.example.test', body: reply.body, relayCredentialForwarded: false,
  });

  viewer = new WebSocket('ws://127.0.0.1:' + relay.edgePort + '/api/remote.mux');
  await once(viewer, 'open');
  const echo = once(viewer, 'message');
  viewer.send(Buffer.from([0, 255, 4]));
  assert.deepEqual((await echo)[0], Buffer.from([0, 255, 4]));
  const closed = once(viewer, 'close');
  connector.close();
  await closed;
  await waitForConnector(control, false);
  assert.equal((await fetch(ingress)).status, 503);

  connector = connectStudioRelay({ url: control, token, localPort: target.address().port });
  await waitForConnector(control, true);
  assert.equal((await fetch(ingress)).status, 401);
});

test('Studio reconnects when the control socket stops returning pongs without closing', { timeout: 6000 }, async t => {
  const relay = new WebSocketServer({ host: '127.0.0.1', port: 0, autoPong: false });
  await once(relay, 'listening');
  const events = [];
  const peer = once(relay, 'connection');
  const connector = connectStudioRelay({
    url: 'http://127.0.0.1:' + relay.address().port,
    token: randomBytes(32).toString('base64url'), localPort: 1,
    heartbeatMs: 250, retryDelayMs: 10, onStatus: status => events.push(status),
  });
  t.after(async () => {
    connector.close();
    for (const socket of relay.clients) socket.terminate();
    await new Promise(resolve => relay.close(resolve));
  });
  const [stalled] = await peer;
  const replacement = once(relay, 'connection');
  const [first] = await once(stalled, 'ping', { signal: AbortSignal.timeout(2000) });
  // A healthy idle connection must survive multiple probes. Then simulate a
  // Wi-Fi handoff where neither the close frame nor a TCP reset arrives.
  stalled.pong(first);
  await once(stalled, 'ping');
  assert.deepEqual(events, ['connected']);
  const [resumed] = await replacement;
  resumed.on('ping', data => resumed.pong(data));
  await once(resumed, 'ping');
  await once(resumed, 'ping');
  assert.deepEqual(events, ['connected', 'disconnected', 'connected']);
  assert.equal(stalled.readyState, WebSocket.CLOSED);
});

test('Studio Relay connector accepts only HTTPS outside loopback and no embedded credentials', () => {
  const token = randomBytes(32).toString('base64url');
  for (const url of ['http://external.example/', 'https://key@external.example/', 'https://external.example/relay/']) {
    assert.throws(() => connectStudioRelay({ url, token, localPort: 8788 }), /HTTPS origin/);
  }
});

test('Studio Relay routes two authenticated Hosts independently through the private gateway listener', { timeout: 8000 }, async t => {
  const hosts = { 'host-a': randomBytes(32).toString('base64url'), 'host-b': randomBytes(32).toString('base64url') };
  const gatewayToken = randomBytes(32).toString('base64url');
  const relay = await startStudioRelay({ hosts, gatewayToken, host: '127.0.0.1', controlPort: 0, edgePort: 0 });
  const targets = [];
  const connectors = [];
  const viewers = [];
  const gateway = new Agent();
  let pipelined;
  t.after(async () => {
    pipelined?.destroy();
    gateway.destroy();
    for (const viewer of viewers) viewer.terminate();
    for (const connector of connectors) connector.close();
    await Promise.all([relay.close(), ...targets.map(({ server, ws }) => {
      for (const client of ws.clients) client.terminate();
      server.closeAllConnections();
      return new Promise(resolve => server.close(resolve));
    })]);
  });
  const control = 'http://127.0.0.1:' + relay.controlPort;
  const websocketControl = 'ws://127.0.0.1:' + relay.controlPort;
  assert.equal((await openGatewayTunnel(relay, 'host-a:443')).status, 401);
  assert.equal((await openGatewayTunnel(relay, 'host-a:443', hosts['host-a'])).status, 401);
  assert.equal((await openGatewayTunnel(relay, 'missing:443', gatewayToken)).status, 404);
  assert.equal((await openGatewayTunnel(relay, 'host-a:80', gatewayToken)).status, 400);
  assert.equal((await openGatewayTunnel(relay, 'host-a:443', gatewayToken)).status, 503);
  assert.equal((await fetch('http://127.0.0.1:' + relay.edgePort)).status, 405);
  assert.equal(await rejectedUpgrade(websocketControl + controlPath, 'Bearer ' + hosts['host-a'], 'host-b'), 401);
  assert.equal(await rejectedUpgrade(websocketControl + controlPath, 'Bearer ' + gatewayToken, 'host-a'), 401);

  for (const [hostId, token] of Object.entries(hosts)) {
    const server = createServer((request, response) => {
      const body = JSON.stringify({
        hostId, host: request.headers.host, relayCredentialForwarded: Boolean(request.headers.authorization),
      });
      response.writeHead(200, { 'content-length': Buffer.byteLength(body) }).end(body);
    });
    const ws = new WebSocketServer({ server });
    ws.on('connection', client => client.on('message', message => client.send(hostId + ':' + message.toString())));
    server.listen(0, '127.0.0.1');
    targets.push({ server, ws });
    await once(server, 'listening');
    await new Promise(resolve => {
      connectors.push(connectStudioRelay({ url: control, token, hostId, localPort: server.address().port,
        onStatus: state => { if (state === 'connected') resolve(); },
      }));
    });
  }
  const expected = hostId => ({ hostId, host: 'studio.example.test', relayCredentialForwarded: false });
  assert.deepEqual(await Promise.all(['host-a', 'host-b'].map(hostId => readScopedFixture(relay, hostId, gatewayToken))),
    ['host-a', 'host-b'].map(expected));
  pipelined = createConnection({ host: '127.0.0.1', port: relay.edgePort });
  pipelined.write('CONNECT host-b:443 HTTP/1.1\r\nHost: host-b:443\r\nAuthorization: Bearer ' + gatewayToken
    + '\r\n\r\nGET /native HTTP/1.1\r\nHost: studio.example.test\r\nConnection: close\r\n\r\n');
  const earlyResponse = [];
  for await (const chunk of pipelined) earlyResponse.push(chunk);
  const raw = Buffer.concat(earlyResponse).toString();
  assert.match(raw, /^HTTP\/1\.1 200 Connection Established\r\n\r\nHTTP\/1\.1 200 OK\r\n/);
  assert.deepEqual(JSON.parse(raw.slice(raw.lastIndexOf('\r\n\r\n') + 4)), expected('host-b'));

  gateway.createConnection = (_options, callback) => {
    void openGatewayTunnel(relay, 'host-a:443', gatewayToken).then(({ status, socket }) => {
      if (status === 200) callback(null, socket);
      else callback(new Error('Gateway tunnel rejected'));
    }, callback);
  };
  const viewer = new WebSocket('ws://studio.example.test/api/remote.mux', { agent: gateway });
  viewers.push(viewer);
  await once(viewer, 'open');
  const message = once(viewer, 'message');
  viewer.send('native');
  assert.equal((await message)[0].toString(), 'host-a:native');

  const disconnected = once(viewer, 'close');
  connectors[0].close();
  await disconnected;
  assert.equal((await openGatewayTunnel(relay, 'host-a:443', gatewayToken)).status, 503);
  assert.deepEqual(await readScopedFixture(relay, 'host-b', gatewayToken), expected('host-b'));
});

test('Studio Relay tickets can only be attached once by the Host selected by the gateway', { timeout: 8000 }, async t => {
  const hosts = { one: randomBytes(32).toString('base64url'), two: randomBytes(32).toString('base64url') };
  const gatewayToken = randomBytes(32).toString('base64url');
  const relay = await startStudioRelay({ hosts, gatewayToken, host: '127.0.0.1', controlPort: 0, edgePort: 0 });
  const origin = 'ws://127.0.0.1:' + relay.controlPort;
  const hostHeaders = hostId => ({ authorization: 'Bearer ' + hosts[hostId], [hostHeader]: hostId });
  const control = new WebSocket(origin + controlPath, { headers: hostHeaders('one') });
  let attached;
  let socket;
  t.after(async () => {
    socket?.destroy();
    attached?.terminate();
    control.terminate();
    await relay.close();
  });
  await once(control, 'open');
  const instruction = once(control, 'message');
  const waiting = openGatewayTunnel(relay, 'one:443', gatewayToken);
  const { ticket } = JSON.parse((await instruction)[0].toString());
  const path = origin + dataPrefix + ticket;
  assert.equal(await rejectedUpgrade(path, 'Bearer ' + hosts.two, 'two'), 404);
  attached = new WebSocket(path, { headers: hostHeaders('one') });
  await once(attached, 'open');
  const tunnel = await waiting;
  assert.equal(tunnel.status, 200);
  socket = tunnel.socket;
  assert.equal(await rejectedUpgrade(path, 'Bearer ' + hosts.one, 'one'), 404);
});
