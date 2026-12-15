import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { browserExecutable } from './fixtures/browser-executable.mjs';

test('a mobile session link opens only an existing session on a paired Agent', { timeout: 30000 }, async t => {
  const { outputFiles: [app] } = await build({
    entryPoints: [fileURLToPath(new URL('../src/mobile/app.mjs', import.meta.url))],
    bundle: true, format: 'esm', platform: 'browser', write: false,
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const browser = await chromium.launch({ executablePath: browserExecutable() });
  t.after(() => browser.close());
  const page = await browser.newPage({ isMobile: true, hasTouch: true, viewport: { width: 320, height: 620 } });
  const css = (await Promise.all(['app.css', 'conversation.css'].map(name =>
    readFile(new URL('../src/mobile/' + name, import.meta.url), 'utf8')))).join('\n');
  const origin = 'https://mobile.example.test';
  const api = '/agentengine/mobile/v1';
  const agentId = 'ar-authorized';
  const cloud = { id: agentId, kind: 'cloud', name: '验收 Agent' };
  const studio = { id: 'studio-a', kind: 'studio', origin: 'https://a.example.test', name: 'A 电脑' };
  const session = { AgentId: agentId, SessionId: 'saved-session', Title: '验收会话标题' };
  const reply = '这是原来的云端回复';
  const earlier = '会话第一条消息';
  const message = (SeqId, text) => ({ SessionId: session.SessionId, EventType: 'assistant_message', SeqId, Content: { text } });
  const reads = [];
  let targets = null;

  await page.route(origin + '/**', async route => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname === '/') {
      return route.fulfill({ contentType: 'text/html', body: '<meta name="viewport" content="width=device-width,initial-scale=1">'
        + '<style>' + css + '</style><div id="root"></div><script type="module" src="/app.js"></script>' });
    }
    if (pathname === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: app.text });
    if (pathname === api + '/targets') {
      if (targets === null) return route.fulfill({ status: 401, json: {} });
      if (targets === 'offline') return route.fulfill({ status: 503 });
      return route.fulfill({ json: { targets } });
    }
    if (!pathname.startsWith(api + '/agents/')) return route.fulfill({ status: 404 });
    const body = request.postDataJSON();
    const action = pathname.split('/').at(-1);
    reads.push({ action, agentId: body.AgentId, sessionId: body.SessionId, before: body.BeforeSeqId });
    const ok = Data => route.fulfill({ json: { Code: 0, Data } });
    if (action === 'GetSession') return ok({ Session: session });
    if (action === 'ListSessions') return ok({ Sessions: [session], Total: 1 });
    if (action === 'ListSessionEvents') return ok({
      SessionId: session.SessionId, ActiveRunStatus: 'idle', CursorSource: 'runtime', HistoryEpoch: 'fixture', SnapshotSeqId: 42,
      HasMore: !body.BeforeSeqId, NextCursor: body.BeforeSeqId ? null : 30,
      Events: body.BeforeSeqId ? [message(1, earlier), message(2, '第一轮'.repeat(48))]
        : [message(30, reply), ...Array.from({ length: 12 }, (_, i) => message(i + 31, '后续消息 ' + i))],
    });
    return route.fulfill({ status: 404, json: {} });
  });

  const link = (target, sessionId) => origin + '/#' + new URLSearchParams({ cloud: target, session: sessionId });
  const visibleText = text => page.getByText(text, { exact: true }).waitFor({ timeout: 8000 });
  await page.clock.install();
  await page.goto(link(agentId, session.SessionId));
  await visibleText('请用已配对的浏览器打开这条会话。');
  assert.deepEqual(reads, []);

  targets = [cloud, studio];
  await page.reload();
  await visibleText(session.Title);
  await visibleText(reply);
  assert.equal(new URL(page.url()).hash, '');
  assert(reads.some(read => read.action === 'GetSession' && read.sessionId === session.SessionId));
  const log = page.getByRole('log', { name: '会话消息' });
  const loadEarlier = page.getByRole('button', { name: '加载更早消息' });
  assert.equal(await page.getByText(earlier).count(), 0);
  await log.evaluate(el => { el.scrollTop = 0; });
  const top = () => page.getByText(reply, { exact: true }).evaluate(el => el.getBoundingClientRect().top);
  const before = await top();
  await loadEarlier.tap();
  await visibleText(earlier);
  assert(Math.abs(await top() - before) < 2);
  assert.equal(await loadEarlier.count(), 0);
  assert.deepEqual(reads.filter(row => row.before).map(row => row.before), [30]);

  // A failed refresh cannot end a grant. A confirmed owner revocation must
  // retire the open conversation without requiring a tap or a page reload.
  targets = 'offline';
  await page.clock.fastForward(16000);
  await visibleText('连接暂不可用，请检查网络后重试。');
  await visibleText(reply);
  targets = [studio];
  await page.clock.fastForward(16000);
  await page.getByRole('heading', { name: '我的连接' }).waitFor();
  await page.getByRole('button', { name: /A 电脑/ }).waitFor();
  assert.equal(await log.count(), 0);
  assert.equal(await page.getByRole('button', { name: '发送', exact: true }).count(), 0);
  const saved = await page.evaluate(() => localStorage.getItem('agentkit-mobile-selection'));
  assert(!saved?.includes(agentId) && !saved?.includes(session.SessionId));

  targets = [cloud, studio];
  await page.goto(link('ar-unpaired', session.SessionId));
  await visibleText('此设备没有该云端会话的访问授权。');
  await page.goto(link(agentId, 'missing-session'));
  await visibleText('暂时无法打开这条会话，请从会话列表继续。');
  await page.getByRole('heading', { name: '会话列表' }).waitFor({ timeout: 8000 });
  assert(reads.every(read => read.agentId === agentId));
  assert(reads.some(read => read.action === 'GetSession' && read.sessionId === 'missing-session'));
  assert(reads.filter(read => read.action === 'ListSessionEvents').every(read => read.sessionId === session.SessionId));
  assert(!reads.some(read => ['RunAgent', 'CreateSession', 'SubmitInteraction'].includes(read.action)));
});
