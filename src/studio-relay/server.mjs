import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import { WebSocket, WebSocketServer } from 'ws';
import { desktopHostPattern } from './pairing-contract.mjs';
import { bridgeSocket, controlPath, credential, dataPrefix, desktopHostId,
  healthPath, hostHeader, hostIdPattern, maxFrameBytes, ticketPattern } from './transport.mjs';

function rejectSocket(socket, status) {
  if (socket) socket.end('HTTP/1.1 ' + status + '\r\nContent-Length: 0\r\nConnection: close\r\n\r\n', () => socket.destroy());
}

function matchesCredential(header, expected) {
  if (!expected || typeof header !== 'string') return false;
  const supplied = Buffer.from(header);
  return supplied.length === expected.length && timingSafeEqual(expected, supplied);
}

function createRoute(token) {
  return { expected: Buffer.from('Bearer ' + credential(token)), connector: null, alive: false };
}

function listen(server, host, port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      resolve(server.address().port);
    });
  });
}

export async function startStudioRelay({ token, hosts, gatewayToken, host = '0.0.0.0', controlPort = 8787, edgePort = 8788,
  attachTimeoutMs = 7000, maxConnections = 128, allowDesktopPairing = false } = {}) {
  const scoped = hosts !== undefined;
  if (typeof allowDesktopPairing !== 'boolean' || (allowDesktopPairing && !scoped)) {
    throw new Error('Studio desktop pairing requires scoped routing');
  }
  const routes = new Map();
  const reserved = new Set([gatewayToken]);
  let gatewayCredential;
  if (scoped) {
    if (token !== undefined || !hosts || typeof hosts !== 'object' || Array.isArray(hosts)) {
      throw new Error('Studio Relay scoped routing requires a Host credential map');
    }
    gatewayCredential = Buffer.from('Bearer ' + credential(gatewayToken));
    for (const [hostId, hostToken] of Object.entries(hosts)) {
      if (!hostIdPattern.test(hostId) || reserved.has(hostToken) || (allowDesktopPairing && desktopHostPattern.test(hostId))) {
        throw new Error('Studio Relay requires valid Host IDs and distinct credentials');
      }
      routes.set(hostId, createRoute(hostToken));
      reserved.add(hostToken);
    }
    if (!routes.size && !allowDesktopPairing) throw new Error('Studio Relay requires at least one Host');
  } else {
    if (gatewayToken !== undefined) throw new Error('Studio Relay gateway credential requires scoped routing');
    routes.set('', createRoute(token));
  }
  const staticCount = routes.size;
  const mux = new WebSocketServer({ noServer: true, maxPayload: maxFrameBytes, perMessageDeflate: false });
  const pending = new Map();
  const clients = new Map();

  const controlServer = createHttpServer({ headersTimeout: 8000, requestTimeout: 12000 }, (request, response) => {
    const health = (request.method === 'GET' || request.method === 'HEAD') && request.url === healthPath;
    response.writeHead(health ? 200 : 404, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    response.end(health ? JSON.stringify({
      ok: true, connected: [...routes.values()].some(route => route.connector?.readyState === WebSocket.OPEN),
    }) : '');
  });

  function removePending(ticket) {
    const entry = pending.get(ticket);
    if (!entry) return;
    pending.delete(ticket);
    clearTimeout(entry.timer);
    return entry;
  }

  function attachClient(route, socket, onAttach) {
    const { connector } = route;
    if (connector?.readyState !== WebSocket.OPEN || clients.size >= maxConnections) {
      rejectSocket(socket, '503 Service Unavailable');
      return;
    }
    clients.set(socket, route);
    socket.setNoDelay(true);
    const ticket = randomBytes(24).toString('hex');
    socket.once('close', () => {
      clients.delete(socket);
      removePending(ticket);
    });
    const fail = () => rejectSocket(removePending(ticket)?.socket, '503 Service Unavailable');
    const timer = setTimeout(fail, attachTimeoutMs);
    pending.set(ticket, { socket, timer, route, onAttach });
    connector.send(JSON.stringify({ type: 'open', ticket }), error => {
      if (error) fail();
    });
  }

  // The authenticated gateway selects a Host over a private listener. CONNECT
  // names a configured route, never a network destination the Relay can dial.
  const edgeServer = scoped
    ? createHttpServer({ headersTimeout: 8000, requestTimeout: 12000 }, (_request, response) => {
      response.writeHead(405, { allow: 'CONNECT', connection: 'close' }).end();
    })
    : createTcpServer({ pauseOnConnect: true }, socket => {
      socket.on('error', () => socket.destroy());
      attachClient(routes.get(''), socket);
    });
  if (scoped) {
    edgeServer.on('connect', (request, socket, head) => {
      socket.on('error', () => socket.destroy());
      socket.pause();
      if (!matchesCredential(request.headers.authorization, gatewayCredential)) {
        rejectSocket(socket, '401 Unauthorized');
        return;
      }
      const authority = request.url ?? '';
      const hostId = authority.endsWith(':443') ? authority.slice(0, -4) : '';
      if (!hostIdPattern.test(hostId)) {
        rejectSocket(socket, '400 Bad Request');
        return;
      }
      const route = routes.get(hostId);
      if (!route) {
        rejectSocket(socket, '404 Not Found');
        return;
      }
      attachClient(route, socket, () => {
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) socket.unshift(head);
      });
    });
  }

  controlServer.on('upgrade', (request, socket, head) => {
    socket.on('error', () => socket.destroy());
    const id = request.headers[hostHeader] ?? '';
    let route = routes.get(id);
    const dynamic = allowDesktopPairing && desktopHostPattern.test(id);
    if (!route && dynamic && request.url === controlPath && request.headers.origin === undefined) {
      const secret = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.authorization)?.[1];
      if (secret && !reserved.has(secret) && desktopHostId(secret) === id) {
        if (routes.size - staticCount >= maxConnections) {
          rejectSocket(socket, '503 Service Unavailable');
          return;
        }
        route = createRoute(secret);
      }
    }
    if (!matchesCredential(request.headers.authorization, route?.expected)) {
      rejectSocket(socket, '401 Unauthorized');
      return;
    }
    if (request.url === controlPath) {
      if (route.connector) {
        rejectSocket(socket, '409 Conflict');
        return;
      }
      mux.handleUpgrade(request, socket, head, websocket => {
        if (dynamic) routes.set(id, route);
        route.connector = websocket;
        route.alive = true;
        websocket.on('error', () => websocket.terminate());
        websocket.on('pong', () => { route.alive = true; });
        websocket.on('message', () => websocket.close(1008));
        websocket.once('close', () => {
          if (route.connector !== websocket) return;
          if (dynamic) routes.delete(id);
          route.connector = null;
          for (const [ticket, entry] of pending) {
            if (entry.route === route) rejectSocket(removePending(ticket).socket, '503 Service Unavailable');
          }
          for (const [client, clientRoute] of clients) {
            if (clientRoute === route) client.destroy();
          }
        });
      });
      return;
    }
    const ticket = request.url?.startsWith(dataPrefix) && request.url.slice(dataPrefix.length);
    if (!ticket || !ticketPattern.test(ticket) || pending.get(ticket)?.route !== route) {
      rejectSocket(socket, '404 Not Found');
      return;
    }
    mux.handleUpgrade(request, socket, head, websocket => {
      const client = removePending(ticket);
      if (client?.socket.destroyed !== false) {
        websocket.terminate();
        return;
      }
      client.onAttach?.();
      bridgeSocket(client.socket, websocket);
    });
  });

  let actualControlPort;
  let actualEdgePort;
  try {
    actualControlPort = await listen(controlServer, host, controlPort);
    actualEdgePort = await listen(edgeServer, host, edgePort);
  } catch (error) {
    controlServer.close();
    throw error;
  }
  const heartbeat = setInterval(() => {
    for (const route of routes.values()) {
      if (route.connector?.readyState !== WebSocket.OPEN) continue;
      if (!route.alive) route.connector.terminate();
      else {
        route.alive = false;
        route.connector.ping();
      }
    }
  }, 15000);

  return { controlPort: actualControlPort, edgePort: actualEdgePort, async close() {
    clearInterval(heartbeat);
    for (const ticket of pending.keys()) removePending(ticket)?.socket.destroy();
    for (const client of clients.keys()) client.destroy();
    for (const websocket of mux.clients) websocket.terminate();
    await Promise.all([controlServer, edgeServer, mux].map(server => new Promise(resolve => server.close(resolve))));
  } };
}
