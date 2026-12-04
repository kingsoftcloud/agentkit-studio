import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { once } from 'node:events';
import { hostFetch } from '../http-fetch.mjs';

// KSXC 1.8.0 starts threads with the first model in /cli/models. Give each
// invocation its own catalog view and stream requests to the same company gateway.
export async function openKsxcTurnCatalog({ company, model, token }) {
  const upstream = new URL(company.baseUrl);
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, origin);
      const bootstrap = req.method === 'GET' && ['/cli/models', '/cli/userInfo'].includes(url.pathname);
      const companyRoute = ['GET', 'POST'].includes(req.method) && /^\/(?:cli|v1)\//.test(url.pathname);
      if (req.headers.host !== new URL(origin).host || url.origin !== origin ||
        req.headers.authorization !== 'Bearer ' + token || !companyRoute) {
        res.writeHead(403).end();
        return;
      }
      const headers = new Headers();
      for (const name of ['authorization', 'user-agent', 'accept', 'x-ksc-company-code', 'x-ksc-request-id', 'ksyun-code-type', 'ksyun-code-version', 'content-type', 'originator', 'openai-beta', 'session-id', 'thread-id', 'x-client-request-id', 'x-codex-turn-metadata', 'x-codex-window-id', 'x-codex-beta-features', 'ksyun-session-chart-id', 'ksyun-session-id']) {
        if (req.headers[name]) headers.set(name, req.headers[name]);
      }
      const controller = new AbortController();
      res.once('close', () => controller.abort());
      const reply = await hostFetch(new URL(url.pathname + url.search, upstream), {
        headers, method: req.method, redirect: 'error',
        signal: bootstrap ? AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]) : controller.signal,
        ...(req.method === 'POST' ? { body: req, duplex: 'half' } : {}),
      });
      if (!bootstrap || !reply.ok) {
        res.writeHead(reply.status, { 'content-type': reply.headers.get('content-type') || 'application/json', 'cache-control': 'no-store' });
        if (reply.body) await pipeline(Readable.fromWeb(reply.body), res);
        else res.end();
        return;
      }
      const payload = await reply.json();
      if (url.pathname === '/cli/models' && Array.isArray(payload.data)) {
        const index = payload.data.findIndex(entry => !entry?.hidden && entry?.model === model);
        if (index > 0) payload.data.unshift(...payload.data.splice(index, 1));
      } else if (url.pathname === '/cli/userInfo' && payload.data && !payload.data.baseApi) {
        payload.data.baseApi = upstream.origin;
      }
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(payload));
    } catch {
      if (res.headersSent) res.destroy();
      else if (!res.destroyed) res.writeHead(502).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  return { origin, close() { server.close(); server.closeAllConnections(); } };
}
