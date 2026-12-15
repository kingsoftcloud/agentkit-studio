import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { withAssembledDesktopHost } from '../scripts/assembled-desktop-host.mjs';
import { browserExecutable } from './fixtures/browser-executable.mjs';

async function fixture(t, mode = 'normal') {
  const source = await mkdtemp(join(tmpdir(), 'studio-desktop-ipc-'));
  t.after(() => rm(source, { recursive: true, force: true }));
  const runtime = join(source, 'runtime'), profile = join(source, 'profile'), diagnostics = join(source, 'host.log');
  const desktop = join(source, 'apps/desktop/lib/types');
  const host = join(runtime, 'node_modules/@deepseek-ai/dsh-desktop-host/lib');
  for (const dir of [profile, desktop, host]) {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'package.json'), '{"type":"module"}');
  }
  await writeFile(join(desktop, 'parent-authentication.js'), `
    import { randomBytes } from 'node:crypto';
    export class DesktopParentAuthentication {
      async deliver(channel) {
        this.secret = randomBytes(32).toString('base64url');
        await new Promise(resolve => channel.send({ type: 'desktop-auth', secret: this.secret }, resolve));
      }
      async readyCookie() {
        if (!this.secret) throw Error('ready before the authentication handoff');
        return 'dsh-desktop-session=' + this.secret;
      }
    }
  `);
  await writeFile(join(desktop, 'web-document.js'), `
    export async function forwardWebRequest(request, host, cookie) {
      if (new URL(request.url).origin !== new URL(host).origin || request.headers.has('origin')) throw Error('origin mismatch');
      request.headers.set('cookie', cookie);
      const response = await fetch(request);
      const headers = new Headers(response.headers);
      headers.delete('set-cookie');
      return new Response(response.body, { status: response.status, headers });
    }
  `);
  await writeFile(join(host, 'index.js'), `
    import { createServer } from 'node:http';
    import { WebSocketServer } from '${import.meta.resolve('ws')}';
    let server, sockets;
    process.on('message', message => {
      if (message.type === 'shutdown') {
        for (const socket of sockets?.clients || []) socket.terminate();
        server?.close();
        server?.closeAllConnections();
        process.send({ type: 'shutdown-complete' }, () => process.disconnect());
        return;
      }
      if (message.type !== 'desktop-auth' || server || !/^[A-Za-z0-9_-]{43}$/.test(message.secret)) throw Error('bad delivery');
      if (process.env.MODE === 'external') return process.send({ type: 'ready', url: 'https://example.org/' });
      const cookie = 'dsh-desktop-session=' + message.secret;
      console.error('diagnostic=' + message.secret);
      server = createServer((req, res) => {
        if (req.headers.cookie !== cookie) return res.writeHead(401).end();
        res.setHeader('set-cookie', 'dsh-desktop-session=discard; Path=/');
        if (req.url === '/') return res.writeHead(200, { 'content-type': 'text/html' }).end('<body>ready</body>');
        if (req.method !== 'POST' || req.url !== '/agentkit') return res.writeHead(404).end();
        req.pipe(res);
      });
      sockets = new WebSocketServer({ server });
      sockets.on('connection', (socket, req) => {
        if (req.headers.cookie !== cookie || req.headers.origin !== 'http://' + req.headers.host) return socket.close();
        socket.on('message', (data, binary) => socket.send(data, { binary }));
      });
      server.listen(0, '127.0.0.1', () => process.send({ type: 'ready', url: 'http://127.0.0.1:' + server.address().port + '/' }));
    });
    if (process.env.MODE === 'early') process.send({ type: 'ready', url: 'http://127.0.0.1:8000/' });
    else process.send({ type: 'starting' });
  `);
  return { source, runtime, profile, diagnostics, node: process.execPath, environment: { MODE: mode } };
}

test('Desktop verification keeps the private Host handoff out of Chromium and diagnostics', async t => {
  const options = await fixture(t);
  const browser = await chromium.launch({ executablePath: browserExecutable() });
  t.after(() => browser.close());
  await withAssembledDesktopHost(options, async ({ url, fetchHost, attachPage }) => {
    assert.equal((await fetch(url)).status, 401);
    assert.throws(() => fetchHost('https://example.org/'), /outside/);
    const response = await fetchHost('/agentkit', { method: 'POST', body: 'proof' });
    assert.equal(await response.text(), 'proof');
    const page = await browser.newPage({ serviceWorkers: 'block' });
    await attachPage(page);
    await page.goto(url);
    assert.equal(await page.locator('body').textContent(), 'ready');
    assert.equal(await page.evaluate(async () => (await fetch('/agentkit', { method: 'POST', body: 'rpc' })).text()), 'rpc');
    assert.equal(await page.evaluate(() => new Promise((resolve, reject) => {
      const socket = new WebSocket('ws://' + location.host + '/api/remote.mux');
      const timer = setTimeout(() => reject(Error('socket timeout')), 5000);
      socket.onopen = () => socket.send('stream');
      socket.onmessage = event => { clearTimeout(timer); resolve(event.data); socket.close(); };
    })), 'stream');
    assert.deepEqual(await page.context().cookies(), []);
    await page.close();
  });
  const diagnostic = await readFile(options.diagnostics, 'utf8');
  assert.match(diagnostic, /diagnostic=\[redacted\]/);
  assert.doesNotMatch(diagnostic, /diagnostic=[A-Za-z0-9_-]{43}/);
});

test('Desktop verification rejects unowned and prematurely ready Hosts', async t => {
  await assert.rejects(withAssembledDesktopHost(await fixture(t, 'early'), assert.fail), /before the authentication handoff/);
  await assert.rejects(withAssembledDesktopHost(await fixture(t, 'external'), assert.fail), /loopback/);
});
