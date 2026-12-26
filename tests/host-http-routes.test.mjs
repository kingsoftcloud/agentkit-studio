import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import { once } from 'node:events';
import { registerControlPlaneRoutes } from '../src/host/routes/http.mjs';

async function harness(t, options = {}) {
  const routes = new Map(), releases = [], calls = [];
  const webCtx = {
    connection: { admit: options.admit || (() => ({ peer: { principal: { kind: 'owner' } } })) },
    webServer: { register: spec => { routes.set(spec.path, spec.handler); return () => routes.delete(spec.path); } },
    effect: setup => releases.push(setup()),
  };
  const ctx = { inject: (_names, mount) => mount(webCtx) };
  await registerControlPlaneRoutes(ctx, {
    models: {},
    dispatch: options.dispatch || (async (...args) => { calls.push(args); return { ok: true, value: 'fixture' }; }),
    serverClientPromise: Promise.resolve(options.serverClient || {}),
    getLegacyLocalConversationHandler: options.getLegacyLocalConversationHandler,
  });
  const server = createServer((request, response) => {
    const path = [...routes.keys()].sort((a, b) => b.length - a.length).find(path => request.url.startsWith(path));
    const handler = routes.get(path);
    if (!handler) { response.writeHead(404); response.end(); return; }
    Promise.resolve(handler(request, response)).catch(error => response.destroy(error));
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    unload();
    assert.equal(routes.size, 0);
  });
  const unload = () => releases.splice(0).reverse().forEach(release => release());
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, calls, unload, request: (path, body, method = 'POST') => fetch(base + path, { method, ...(body !== undefined ? { body } : {}) }) };
}

for (const status of [401, 403]) {
  test(`control RPC rejects ${status} before dispatch or JSON parsing`, async t => {
    const host = await harness(t, { admit: () => ({ rejection: status }) });
    const response = await host.request('/agentkit', '{malformed');
    assert.equal(response.status, status);
    assert.equal(await response.text(), status === 401 ? 'unauthorized' : 'forbidden');
    assert.equal(host.calls.length, 0);
  });
}

test('control RPC retains request identity, envelope and EOF cancellation semantics', async t => {
  const host = await harness(t);
  const payload = { agentId: 'fixture-agent' };
  const response = await host.request('/agentkit', JSON.stringify({ method: 'agents/list', payload, rpcId: 42 }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { type: 'server-response', rpcId: '42', result: { ok: true, value: 'fixture' } });
  assert.deepEqual(host.calls[0].slice(0, 2), ['agents/list', payload]);
  assert.ok(host.calls[0][2] instanceof AbortSignal);
  assert.equal(host.calls[0][2].aborted, false, 'normal request EOF and response completion are not cancellation');
});

test('the Studio route serves packaged workbench icons through the existing HTTP admission', async t => {
  const host = await harness(t);
  const icon = '/agentkit/assets/agent-workbench/search.svg';
  const response = await host.request(icon, undefined, 'GET');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/svg+xml');
  assert.match(await response.text(), /^<svg\b/);
  const head = await host.request(icon, undefined, 'HEAD');
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  const avatar = await host.request(icon.replace('search.svg', 'agent-default.svg'), undefined, 'GET');
  assert.equal(avatar.status, 200);
  assert.equal(avatar.headers.get('content-type'), 'image/svg+xml');
  assert.match(await avatar.text(), /^<svg width="36" height="36"/);
  for (const sheet of ['library-symbols.webp', 'library-portraits.webp']) {
    const asset = await host.request(icon.replace('search.svg', sheet), undefined, 'GET');
    assert.equal(asset.headers.get('content-type'), 'image/webp');
    assert.equal(Buffer.from(await asset.arrayBuffer()).toString('ascii', 8, 12), 'WEBP');
  }
  assert.equal((await host.request(icon.replace('search.svg', 'unknown.webp'), undefined, 'GET')).status, 404);
  assert.equal((await host.request(icon.replace('search.svg', 'unknown.svg'), undefined, 'GET')).status, 404);
  assert.equal(host.calls.length, 0);
});

test('control RPC returns the error message and details object required by DSH Connection', async t => {
  const host = await harness(t, { dispatch: async (_method, error) => ({ ok: false, error }) });
  const unavailable = { code: 'AGENT_RESTORE_SOURCE_UNAVAILABLE', message: '云端未返回运行定义' };
  const existing = { code: 'AGENT_RESTORE_DRAFT_EXISTS', message: '已有草稿', details: { agentId: 'ar-local-fixture' } };
  for (const [error, expected] of [
    [unavailable, { ...unavailable, details: {} }],
    [existing, existing],
    [{ code: 'STUDIO_OPERATION_FAILED' }, { code: 'STUDIO_OPERATION_FAILED', message: 'Studio 操作未完成', details: {} }],
  ]) {
    const response = await host.request('/agentkit/agents/restore-preview', JSON.stringify({
      method: 'agents/restore-preview', payload: error, rpcId: 'draft-check',
    }));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      type: 'server-response', rpcId: 'draft-check', result: { ok: false, error: expected },
    });
  }
});

test('StarOrigin Harness management dispatches for owners only and hides workspace status from other peers', async t => {
  const host = await harness(t, { admit: () => ({ peer: { principal: { kind: 'member' } } }) });
  const send = async (target, method, payload) =>
    (await (await target.request('/agentkit', JSON.stringify({ method, payload, rpcId: 'star' }))).json()).result;
  assert.deepEqual(await send(host, 'star-harness/status', {}), { ok: true, value: { supported: false, canCreate: false } });
  for (const operation of ['install', 'enable', 'bind', 'unbind'])
    assert.equal((await send(host, 'star-harness/' + operation, {})).error.code, 'STAR_HARNESS_OWNER_REQUIRED');
  assert.equal(host.calls.length, 0);
  const owner = await harness(t, { admit: () => ({ peer: { principal: { kind: 'owner' } } }) });
  for (const operation of ['status', 'install', 'enable', 'bind', 'unbind'])
    assert.equal((await send(owner, 'star-harness/' + operation, {})).ok, true);
  assert.equal(owner.calls.length, 5);
});

test('cloud session controls do not lend the Studio owner credential to a non-owner peer', async t => {
  const member = await harness(t, { admit: () => ({ peer: { principal: { kind: 'member' } } }) });
  const owner = await harness(t, { admit: () => ({ peer: { principal: { kind: 'owner' } } }) });
  const send = async (host, method, payload = {}) =>
    (await (await host.request('/agentkit', JSON.stringify({ method, payload, rpcId: 'cloud' }))).json()).result;
  for (const method of ['agents/cloud-sessions', 'agents/cloud-session', 'agents/cloud-session-send', 'agents/cloud-session-cancel', 'agents/cloud-session-approval', 'agents/conversation-surface']) {
    assert.equal((await send(member, method)).error.code, 'CLOUD_SESSION_OWNER_REQUIRED');
    assert.equal((await send(owner, method)).ok, true);
  }
  assert.equal((await send(member, 'server/action', { action: 'RunAgent' })).error.code, 'CLOUD_SESSION_OWNER_REQUIRED');
  assert.equal((await member.request('/agentkit/cloud-conversation', '{}')).status, 403);
  assert.equal(member.calls.length, 0);
  assert.equal(owner.calls.length, 6);
  assert.equal((await send(member, 'platform/manage', { kind: 'mcp', operation: 'delete' })).error.code, 'CLOUD_RESOURCE_OWNER_REQUIRED');
  assert.equal(member.calls.length, 0);
  assert.equal((await send(owner, 'platform/manage', { kind: 'mcp', operation: 'inspect' })).ok, true);
});

for (const reason of ['disconnect', 'scope-unload']) {
  test(`pending control RPC cancels on ${reason} after request EOF`, { timeout: 5000 }, async t => {
    const { promise: started, resolve: start } = Promise.withResolvers();
    const { promise: aborted, resolve: abort } = Promise.withResolvers();
    const host = await harness(t, { dispatch: async (_endpoint, _payload, signal) => {
      start();
      await new Promise(resolve => signal?.addEventListener('abort', () => { abort(true); resolve(); }, { once: true }));
      return { ok: false, error: { code: 'gateway/cancelled' } };
    } });
    const request = httpRequest(host.base + '/agentkit', { method: 'POST' });
    request.on('error', () => {});
    request.end(JSON.stringify({ method: 'agents/list', rpcId: 'pending' }));
    await started;
    if (reason === 'disconnect') request.destroy(); else host.unload();
    assert.equal(await Promise.race([aborted, new Promise(resolve => setTimeout(() => resolve(false), 100))]), true);
    request.destroy();
  });
}

test('control RPC rejects non-POST, malformed JSON and requests over one MiB', async t => {
  const host = await harness(t);
  assert.equal((await host.request('/agentkit', undefined, 'GET')).status, 404);
  const malformed = await host.request('/agentkit', '{');
  assert.equal(malformed.status, 400);
  const envelope = await malformed.json();
  assert.equal(envelope.type, 'server-response'); assert.equal(envelope.rpcId, '');
  assert.equal(envelope.result.error.code, 'agentkit/bad-request');
  const oversized = await host.request('/agentkit', 'x'.repeat(1024 * 1024 + 1));
  assert.equal(oversized.status, 413);
  assert.equal(await oversized.text(), 'request too large');
  assert.equal(host.calls.length, 0);
});

test('cloud SSE keeps action input, incremental bytes and cancellation signal', async t => {
  let received;
  const host = await harness(t, { serverClient: { streamAction: async (...args) => {
    received = args;
    return { body: (async function* () { yield 'data: one\n\n'; yield 'data: two\n\n'; })() };
  } } });
  const response = await host.request('/agentkit/cloud-conversation', JSON.stringify({
    agentId: ' agent-fixture ', sessionId: ' session-fixture ',
    input: { inputId: 'input-fixture', parts: [{ kind: 'text', text: 'one' }, { kind: 'text', text: 'two' }] },
  }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/event-stream');
  assert.equal(await response.text(), 'data: one\n\ndata: two\n\n');
  assert.deepEqual(received.slice(0, 2), ['RunAgent', {
    AgentId: 'agent-fixture', SessionId: 'session-fixture', Messages: [{ role: 'user', content: 'onetwo' }],
    Stream: true, ApiFormat: 'responses', InvocationId: 'input-fixture',
  }]);
  assert.equal(received[2].signal.aborted, false);
});

test('cloud SSE retains invalid-input and method responses', async t => {
  const host = await harness(t);
  assert.equal((await host.request('/agentkit/cloud-conversation', undefined, 'GET')).status, 404);
  const invalid = await host.request('/agentkit/cloud-conversation', '{}');
  assert.equal(invalid.status, 502);
  assert.equal((await invalid.json()).error.code, 'INVALID_CONVERSATION_INPUT');
});

for (const path of ['/agentkit/cloud-conversation']) {
  test(`${path} cancels upstream work when the HTTP consumer disconnects`, { timeout: 5000 }, async t => {
    let resolveAbort;
    const aborted = new Promise(resolve => { resolveAbort = resolve; });
    async function* stream(signal) {
      yield 'data: started\n\n';
      await new Promise((resolve, reject) => signal.addEventListener('abort', () => {
        resolveAbort(); reject(Object.assign(new Error('fixture abort'), { name: 'AbortError' }));
      }, { once: true }));
    }
    const host = await harness(t, {
      serverClient: { streamAction: async (_action, _body, { signal }) => ({ body: stream(signal) }) },
      getLegacyLocalConversationHandler: async () => async (_request, response, { signal }) => {
        for await (const part of stream(signal)) response.write(part);
        response.end();
      },
    });
    // The controlled legacy handler rejects when cancelled; the real adapter
    // intentionally suppresses that diagnostic after the response is destroyed.
    t.mock.method(console, 'error', () => {});
    const request = httpRequest(host.base + path, { method: 'POST' });
    request.on('error', () => {});
    request.end(JSON.stringify({ agentId: 'fixture', sessionId: 'fixture', input: 'fixture' }));
    const [response] = await once(request, 'response');
    await once(response, 'data'); response.destroy();
    await aborted;
  });
}

test('retired local Harness URLs cannot execute a handler or fall through to a control RPC', async t => {
  let constructions = 0;
  const host = await harness(t, { getLegacyLocalConversationHandler: async () => { constructions++; throw Error('retired'); } });
  for (const suffix of ['', '/run', '?retry=true']) {
    const response = await host.request('/agentkit/local-conversation' + suffix, JSON.stringify({ method: 'agents/delete', payload: {} }));
    assert.equal(response.status, 410); assert.equal((await response.json()).error.code, 'LOCAL_HARNESS_RETIRED');
  }
  assert.equal(constructions, 0); assert.equal(host.calls.length, 0);
});

for (const path of ['/agentkit/cloud-conversation']) {
  test(`${path} cancels owned upstream work when its registration scope unloads`, async t => {
    let resolveAbort;
    const aborted = new Promise(resolve => { resolveAbort = resolve; });
    async function* stream(signal) {
      yield 'data: started\n\n';
      await new Promise((resolve, reject) => signal.addEventListener('abort', () => {
        resolveAbort(true); reject(new Error('fixture abort'));
      }, { once: true }));
    }
    const host = await harness(t, {
      serverClient: { streamAction: async (_action, _body, { signal }) => ({ body: stream(signal) }) },
      getLegacyLocalConversationHandler: async () => async (_request, response, { signal }) => {
        for await (const part of stream(signal)) response.write(part);
        response.end();
      },
    });
    t.mock.method(console, 'error', () => {});
    const request = httpRequest(host.base + path, { method: 'POST' }); request.on('error', () => {});
    request.end(JSON.stringify({ agentId: 'fixture', sessionId: 'fixture', input: 'fixture' }));
    const [response] = await once(request, 'response'); await once(response, 'data');
    host.unload();
    assert.equal(await Promise.race([aborted, new Promise(resolve => setTimeout(() => resolve(false), 80))]), true, 'scope teardown must cancel work while the client is still connected');
    response.destroy();
  });
}

test('Connection Fetch download keeps GET/HEAD registration and late portable ownership', async () => {
  const { registerBuildDownload } = await import('../src/host/routes/download.mjs');
  let registered, portableReads = 0;
  const calls = [];
  const artifact = { filename: 'fixture.zip', base64: Buffer.from('zip-fixture').toString('base64'), bytes: 11, contentType: 'application/zip' };
  const ctx = { connection: { fetch: { register: spec => { registered = spec; } } } };
  await registerBuildDownload(ctx, {
    studioBuildPromise: Promise.resolve({ build: { download: async (...args) => { calls.push(['build', ...args]); return artifact; } } }),
    getPortableBundles: () => { portableReads++; return { download: async (...args) => { calls.push(['portable', ...args]); return artifact; } }; },
  });
  assert.equal(registered.path, '/api/agentkit.build.download');
  assert.deepEqual(registered.methods, ['GET', 'HEAD']); assert.equal(registered.requestBody, 'buffered');
  assert.equal(portableReads, 0);
  const url = 'http://localhost/api/agentkit.build.download?agentId=fixture&buildId=build_aaaaaaaaaaaaaaaaaaaa';
  const get = await registered.fetch(new Request(url));
  assert.equal(await get.text(), 'zip-fixture');
  const head = await registered.fetch(new Request(url + '&bundleId=portable-fixture', { method: 'HEAD' }));
  assert.equal(await head.text(), ''); assert.equal(head.headers.get('content-length'), '11');
  assert.equal(portableReads, 1);
  assert.deepEqual(calls, [['build', 'fixture', 'build_aaaaaaaaaaaaaaaaaaaa'], ['portable', 'fixture', 'build_aaaaaaaaaaaaaaaaaaaa', 'portable-fixture']]);
});

test('the Studio route serves the packaged KPC2.0 stylesheet and its relative fonts', async t => {
  const host = await harness(t);
  const base = '/agentkit/assets/kpc2-icons/font_3978367_inj3qwyca0i/';
  const css = await host.request(base + 'iconfont.css', undefined, 'GET');
  assert.equal(css.status, 200);
  assert.equal(css.headers.get('content-type'), 'text/css; charset=utf-8');
  const text = await css.text();
  assert.match(text, /\.kpc-font \{/);
  assert.match(text, /\.k-icon-visible:before \{[^}]*content: "\\e986"/s);
  assert.match(text, /\.k-icon-hidden:before \{[^}]*content: "\\e985"/s);
  assert.match(text, /\.k-icon-delete:before \{[^}]*content: "\\e990"/s);
  const font = await host.request(base + 'iconfont.woff2?t=1798021727169', undefined, 'GET');
  assert.equal(font.status, 200);
  assert.equal(font.headers.get('content-type'), 'font/woff2');
  assert.equal(Buffer.from(await font.arrayBuffer()).toString('ascii', 0, 4), 'wOF2');
  assert.equal((await host.request(base + 'demo_index.html', undefined, 'GET')).status, 404);
  assert.equal((await host.request(base + 'not-a-font.woff2', undefined, 'GET')).status, 404);
  assert.equal(host.calls.length, 0);
});
