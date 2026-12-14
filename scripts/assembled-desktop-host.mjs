/** Run the assembled Desktop Host through its production entry and IPC lifecycle. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { finished } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import WebSocket from 'ws';
import { createBuildOutputRedactor } from './build-output-redaction.mjs';

// The browser in the profile proof stands in for Electron's renderer. Keep the
// private credential in the parent process, scoped to this one Host and port.
function desktopAccess(raw, cookie, forwardWebRequest) {
  const host = new URL(raw);
  if (!['http:', 'https:'].includes(host.protocol) || host.hostname !== '127.0.0.1' || !host.port
    || host.username || host.password || host.pathname !== '/' || host.search || host.hash) {
    throw new Error('Expected a loopback Desktop Host origin');
  }
  const fetchHost = (path, init) => {
    const target = new URL(path, host);
    if (target.origin !== host.origin) throw new Error('Request outside the owned Desktop Host');
    return forwardWebRequest(new Request(target, init), host.href, cookie);
  };
  async function attachPage(page) {
    await page.route(url => url.origin === host.origin, async route => {
      const request = route.request();
      const headers = new Headers(await request.allHeaders());
      if (headers.get('sec-fetch-site') === 'cross-site'
        || (headers.has('origin') && headers.get('origin') !== host.origin)) return route.abort('accessdenied');
      headers.delete('origin');
      try {
        const response = await fetchHost(request.url(), {
          method: request.method(), headers, body: request.postDataBuffer(), signal: AbortSignal.timeout(60_000),
        });
        await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers),
          body: Buffer.from(await response.arrayBuffer()) });
      } catch {
        await route.abort('failed').catch(() => {});
      }
    });
    const socketOrigin = (host.protocol === 'https:' ? 'wss://' : 'ws://') + host.host;
    await page.routeWebSocket(url => url.origin === socketOrigin, route => {
      if (new URL(page.url()).origin !== host.origin) return route.close();
      const upstream = new WebSocket(route.url(), { headers: { cookie, origin: host.origin }, handshakeTimeout: 15_000 });
      const stop = () => upstream.terminate();
      page.once('close', stop);
      route.onClose(stop);
      route.onMessage(message => {
        if (upstream.readyState === WebSocket.OPEN) upstream.send(message);
        else if (upstream.readyState === WebSocket.CONNECTING) upstream.once('open', () => upstream.send(message));
      });
      upstream.on('message', (message, binary) => route.send(binary ? message : message.toString()));
      upstream.on('error', stop);
      upstream.on('close', () => {
        page.off('close', stop);
        void route.close().catch(() => {});
      });
    });
  }
  return { url: host.href, fetchHost, attachPage };
}

/** Own the Host process until the callback and acknowledged shutdown complete. */
export async function withAssembledDesktopHost({ source, runtime, node, profile, environment, diagnostics }, use) {
  const desktop = join(source, 'apps/desktop/lib/types');
  const { DesktopParentAuthentication } = await import(pathToFileURL(join(desktop, 'parent-authentication.js')).href);
  const { forwardWebRequest } = await import(pathToFileURL(join(desktop, 'web-document.js')).href);
  const authentication = new DesktopParentAuthentication();
  await mkdir(dirname(diagnostics), { recursive: true });
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/(KEY|SECRET|TOKEN|PASSWORD|CERTUM|APPLE|CSC_)/i.test(name)));
  const child = spawn(resolve(node), ['--expose-internals',
    join(runtime, 'node_modules/@deepseek-ai/dsh-desktop-host/lib/index.js'), runtime, profile,
    join(runtime, '../runtime/primary-runtime')], {
    cwd: profile, env: { ...inherited, ...environment, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  const secrets = Object.entries(process.env).filter(([name, value]) => /(KEY|SECRET|TOKEN|PASSWORD|CERTUM|CSC_)/i.test(name) && value.length >= 4).map(([, value]) => value);
  const streams = [child.stdout, child.stderr].map(stream => {
    const redactor = stream.pipe(createBuildOutputRedactor());
    redactor.setEncoding('utf8');
    redactor.on('data', text => {
      for (const secret of secrets) text = text.split(secret).join('[redacted]');
      appendFileSync(diagnostics, text, { mode: 0o600 });
    });
    return finished(redactor, { cleanup: true });
  });
  let acknowledged = false, forced = false;
  child.on('message', message => { if (message?.type === 'shutdown-complete') acknowledged = true; });
  const stopped = new Promise(accept => child.once('close', (code, signal) => accept({ code, signal })));
  let readyTimer, started = false;
  const ready = new Promise((accept, reject) => {
    readyTimer = setTimeout(() => reject(new Error('Assembled Desktop Host startup timed out')), 60000);
    child.on('message', message => {
      if (message?.type === 'starting' && !started) {
        started = true;
        void authentication.deliver({
          send(payload, done) {
            secrets.push(payload.secret);
            return child.send(payload, done);
          },
        }).catch(reject);
      }
      if (message?.type === 'ready') {
        void authentication.readyCookie().then(cookie => desktopAccess(message.url, cookie, forwardWebRequest)).then(accept, reject);
      }
      if (message?.type === 'fatal') reject(new Error('Assembled Desktop Host reported startup failure; see redacted diagnostics'));
    });
    child.once('error', () => reject(new Error('Assembled Desktop Host could not start')));
    child.once('close', () => reject(new Error('Assembled Desktop Host exited before readiness')));
  });
  try {
    const state = await ready;
    clearTimeout(readyTimer);
    return await use(state);
  } finally {
    clearTimeout(readyTimer);
    if (child.connected) child.send({ type: 'shutdown' }, () => {});
    const timer = setTimeout(() => { forced = true; child.kill('SIGKILL'); }, 10000);
    const exit = await stopped;
    clearTimeout(timer);
    await Promise.all(streams);
    assert.equal(forced, false, 'The Desktop Host must stop without forced termination');
    assert.equal(exit.code, 0, 'The Desktop Host must exit successfully');
    assert.equal(acknowledged, true, 'The Desktop Host must acknowledge completed shutdown');
    const log = await readFile(diagnostics, 'utf8').catch(error => {
      if (error.code === 'ENOENT') return '';
      throw error;
    });
    assert.doesNotMatch(log, /warning: \d+ entries did not activate/, 'Every enabled profile entry must activate');
  }
}
