import { readFile } from 'node:fs/promises';

/** DSH Connection owns admission; these adapters preserve the HTTP/SSE surface. */
const CONTROL_CHANNEL = '/agentkit';
const CLOUD_SESSION_ACTIONS = new Set(['CreateSession', 'GetSession', 'ListSessions', 'ListSessionMessages',
  'ListSessionEvents', 'RunAgent', 'CancelRun', 'ResumeRun', 'SubmitInteraction', 'SubmitAgentControl']);
const iconPath = '/agentkit/assets/agent-workbench/';
const iconfontPath = '/agentkit/assets/iconfont/';
const iconfontFiles = new Map([
  ['starflow.woff2', 'font/woff2'], ['starflow.woff', 'font/woff'],
  ['starflow-color.woff2', 'font/woff2'], ['starflow-color.woff', 'font/woff'],
  ['kpc.woff2', 'font/woff2'], ['kpc.woff', 'font/woff'],
]);
const kpc2IconPath = '/agentkit/assets/kpc2-icons/font_3978367_inj3qwyca0i/';
const kpc2IconFiles = new Map([
  ['iconfont.css', 'text/css; charset=utf-8'],
  ['iconfont.woff2', 'font/woff2'], ['iconfont.woff', 'font/woff'],
  ['iconfont.ttf', 'font/ttf'], ['iconfont.eot', 'application/vnd.ms-fontobject'], ['iconfont.svg', 'image/svg+xml'],
]);
const icons = new Set(['add', 'add-cross', 'agent-default', 'back', 'chat', 'check', 'chevron', 'copy', 'deepseek', 'edit-box', 'edit-stroke',
  'filter-chevron', 'information', 'loading', 'pager-chevron', 'refresh-top', 'refresh-bottom', 'search', 'sort', 'status-filter']);

async function serveWorkbenchAsset(request, response) {
  const file = request.url?.slice(iconPath.length);
  const name = file?.match(/^([a-z-]+)\.svg$/)?.[1];
  const png = ['welcome-mascot.png', 'empty-states-light.png', 'empty-states-dark.png'].includes(file);
  const webp = ['library-portraits.webp', 'library-symbols.webp'].includes(file);
  if ((!png && !webp && !icons.has(name)) || !['GET', 'HEAD'].includes(request.method)) {
    response.writeHead(404).end();
    return;
  }
  const contents = await readFile(new URL(`../../../assets/agent-workbench/${file}`, import.meta.url)).catch(() => null);
  if (!contents) { response.writeHead(404).end(); return; }
  response.writeHead(200, { 'content-type': webp ? 'image/webp' : png ? 'image/png' : 'image/svg+xml', 'cache-control': 'public, max-age=3600', 'x-content-type-options': 'nosniff' });
  response.end(request.method === 'HEAD' ? undefined : contents);
}

async function serveKpc2IconAsset(request, response) {
  const file = String(request.url || '').slice(kpc2IconPath.length).split('?')[0];
  const contentType = kpc2IconFiles.get(file);
  if (!contentType || !['GET', 'HEAD'].includes(request.method)) {
    response.writeHead(404).end();
    return;
  }
  const contents = await readFile(new URL(`../../../assets/kpc2-icons/font_3978367_inj3qwyca0i/${file}`, import.meta.url)).catch(() => null);
  if (!contents) { response.writeHead(404).end(); return; }
  response.writeHead(200, {
    'content-type': contentType,
    'cache-control': file === 'iconfont.css' ? 'public, max-age=300' : 'public, max-age=31536000, immutable',
    'x-content-type-options': 'nosniff',
  });
  response.end(request.method === 'HEAD' ? undefined : contents);
}

async function serveIconfontAsset(request, response) {
  const file = request.url?.slice(iconfontPath.length);
  const contentType = iconfontFiles.get(file);
  if (!contentType || !['GET', 'HEAD'].includes(request.method)) {
    response.writeHead(404).end();
    return;
  }
  const contents = await readFile(new URL(`../../../assets/iconfont/${file}`, import.meta.url)).catch(() => null);
  if (!contents) { response.writeHead(404).end(); return; }
  response.writeHead(200, {
    'content-type': contentType,
    'cache-control': 'public, max-age=31536000, immutable',
    'x-content-type-options': 'nosniff',
  });
  response.end(request.method === 'HEAD' ? undefined : contents);
}

export async function registerControlPlaneRoutes(ctx, { models, dispatch, serverClientPromise, mobileRemote }) {
  // HostConnectionService's dedicated-RPC helper owns its registration fiber;
  // the plugin uses the same public Connection admission and WebServer route
  // boundary directly so this optional control plane can coexist with DSH's
  // single shared /api Typert interceptor.
  const { createModelProxyHandler } = await import('../../model-proxy-handler.mjs');
  ctx.inject(['connection', 'connection.authentication', 'webServer'], (webCtx) => {
    const lifetime = new AbortController();
    webCtx.effect(() => () => lifetime.abort(), 'agentkit-studio: HTTP request lifetime');
    let mobileNative;
    if (mobileRemote?.restore) {
      webCtx.inject(['webApp', 'typertGateway'], nativeCtx => {
        nativeCtx.effect(() => {
          mobileNative = {
            advertisedRoot: () => {
              try { return mobileRemote.pairingRoot ?? nativeCtx.webApp.getAdvertisedUrl(); }
              catch { return undefined; }
            },
            createInvitation: (peer, signal) => nativeCtx.typertGateway.invoke({
              peer, namespace: 'remoteConnection', method: 'create', args: {}, signal,
            }),
          };
          void mobileRemote.restore(mobileNative.advertisedRoot());
          return () => { mobileNative = undefined; return mobileRemote.pause(); };
        }, 'agentkit-studio: mobile remote native owner');
      });
      webCtx.effect(() => () => mobileRemote.close(), 'agentkit-studio: mobile remote service');
    }
    const modelRoute = webCtx.webServer.register({ kind: 'prefix', path: '/agentkit/models/', handler: createModelProxyHandler({ models, admit: request => webCtx.connection.admit(request) }) });
    webCtx.effect(() => modelRoute, 'agentkit-studio: model compatibility route');
    const controlHandler = async (request, response) => {
        const admission = webCtx.connection.admit(request);
        if ('rejection' in admission) {
          response.writeHead(admission.rejection);
          response.end(admission.rejection === 401 ? 'unauthorized' : 'forbidden');
          return;
        }
        if (request.url?.startsWith(iconPath)) return serveWorkbenchAsset(request, response);
        if (request.url?.startsWith(iconfontPath)) return serveIconfontAsset(request, response);
        if (request.url?.startsWith(kpc2IconPath)) return serveKpc2IconAsset(request, response);
        // Retired URLs must not fall through this prefix into the control RPC.
        if (String(request.url || '').startsWith('/agentkit/local-conversation')) {
          response.writeHead(410, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ error: { code: 'LOCAL_HARNESS_RETIRED', message: '请使用 Native Harness 会话。' } }));
          return;
        }
        if (request.method !== 'POST') {
          response.writeHead(404);
          response.end('not found');
          return;
        }
        const controller = new AbortController();
        const signal = AbortSignal.any([lifetime.signal, controller.signal]);
        // IncomingMessage EOF only completes the upload. The response remains
        // owned until its consumer disconnects or the registration is disposed.
        const disconnect = () => { if (!response.writableEnded) controller.abort(); };
        response.on?.('close', disconnect);
        const chunks = [];
        let size = 0;
        try {
          // DSH RPC posts to channel/endpoint. Keep a bounded request body for
          // all generic control operations.
          const limit = 1024 * 1024;
          const declared = Number(request.headers?.['content-length']);
          if (Number.isFinite(declared) && declared > limit) {
            response.writeHead(413); response.end('request too large'); return;
          }
          const stream = request.iterator?.({ destroyOnReturn: false }) || request;
          for await (const chunk of stream) {
            size += chunk.length;
            if (size > limit) {
              response.writeHead(413);
              response.end('request too large');
              return;
            }
            chunks.push(chunk);
          }
          const message = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          const endpoint = String(message?.method || '');
          signal.throwIfAborted();
          let result;
          const cloudSession = endpoint.startsWith('agents/cloud-session') || endpoint === 'agents/conversation-surface'
            || (endpoint === 'server/action' && CLOUD_SESSION_ACTIONS.has(message?.payload?.action));
          if (cloudSession && admission.peer?.principal?.kind !== 'owner') {
            result = { ok: false, error: { code: 'CLOUD_SESSION_OWNER_REQUIRED', message: '云端会话需要 Studio 宿主所有者权限。', details: { status: 403 } } };
          } else if (endpoint === 'platform/manage' && admission.peer?.principal?.kind !== 'owner') {
            result = { ok: false, error: { code: 'CLOUD_RESOURCE_OWNER_REQUIRED', message: '管理云端资源需要 Studio 宿主所有者权限。', details: { status: 403 } } };
          } else if (endpoint.startsWith('star-harness/') && admission.peer?.principal?.kind !== 'owner') {
            result = endpoint === 'star-harness/status'
              ? { ok: true, value: { supported: false, canCreate: false } }
              : { ok: false, error: { code: 'STAR_HARNESS_OWNER_REQUIRED', message: '此操作需要 Studio 宿主所有者权限。', details: { status: 403 } } };
          } else {
            result = await dispatch(endpoint, message?.payload, signal, { request, peer: admission.peer, native: mobileNative });
          }
          // DSH Connection requires these fields even when the Studio operation omits them.
          if (result.ok === false) {
            const { message, details } = result.error;
            result = { ...result, error: { ...result.error, message: message ?? 'Studio 操作未完成', details: details ?? {} } };
          }
          if (response.destroyed) return;
          response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
          response.end(JSON.stringify({ type: 'server-response', rpcId: String(message?.rpcId || ''), result }));
        } catch (error) {
          if (response.destroyed) return;
          response.writeHead(400, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ type: 'server-response', rpcId: '', result: {
            ok: false,
            error: { code: 'agentkit/bad-request', message: error instanceof Error ? error.message : String(error), details: {} },
          } }));
        } finally {
          response.off?.('close', disconnect);
        }
      };
    const registration = webCtx.webServer.register({ kind: 'prefix', path: CONTROL_CHANNEL, handler: controlHandler });
    const cloudConversationRoute = webCtx.webServer.register({
      kind: 'prefix',
      path: '/agentkit/cloud-conversation',
      handler: async (request, response) => {
        const admission = webCtx.connection.admit(request);
        if ('rejection' in admission) { response.writeHead(admission.rejection); response.end(admission.rejection === 401 ? 'unauthorized' : 'forbidden'); return; }
        if (admission.peer?.principal?.kind !== 'owner') { response.writeHead(403); response.end('forbidden'); return; }
        if (request.method !== 'POST') { response.writeHead(404); response.end('not found'); return; }
        const controller = new AbortController();
        const signal = AbortSignal.any([lifetime.signal, controller.signal]);
        const disconnect = () => { if (!response.writableEnded) controller.abort(); };
        response.on?.('close', disconnect);
        const chunks = []; let size = 0;
        try {
          for await (const chunk of request) {
            size += chunk.length;
            if (size > 1024 * 1024) { response.writeHead(413); response.end('request too large'); return; }
            chunks.push(chunk);
          }
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          const agentId = String(body?.agentId || '').trim();
          const sessionId = String(body?.sessionId || '').trim();
          const input = body?.input;
          const text = Array.isArray(input?.parts) ? input.parts.filter(part => part?.kind === 'text').map(part => part.text || '').join('') : String(input?.input || input || '');
          if (!agentId || !sessionId || !text.trim()) throw Object.assign(new Error('AgentId、SessionId 和文本输入不能为空'), { code: 'INVALID_CONVERSATION_INPUT' });
          const client = await serverClientPromise;
          signal.throwIfAborted();
          const upstream = await client.streamAction('RunAgent', {
            AgentId: agentId, SessionId: sessionId, Messages: [{ role: 'user', content: text }],
            Stream: true, ApiFormat: 'responses', InvocationId: String(input?.inputId || body?.idempotencyKey || ''),
          }, { signal });
          response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' });
          for await (const chunk of upstream.body) response.write(chunk);
          response.end();
        } catch (error) {
          if (response.destroyed) return;
          if (!response.headersSent) response.writeHead(error?.status || 502, { 'content-type': 'application/json' });
          if (!response.writableEnded) response.end(JSON.stringify({ error: { code: error?.code || 'CLOUD_CONVERSATION_FAILED', message: error instanceof Error ? error.message : String(error) } }));
        } finally {
          response.off?.('close', disconnect);
        }
      },
    });
    webCtx.effect(() => cloudConversationRoute, 'agentkit-studio: cloud conversation route');
    webCtx.effect(() => registration, 'agentkit-studio: control-plane route');
  });
}
