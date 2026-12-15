import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import responsiveCss from '../src/client/styles/responsive.css.mjs';
import { browserExecutable } from './fixtures/browser-executable.mjs';

const origin = 'https://mobile.example.test';
const api = '/agentengine/mobile/v1';
const source = file => new URL('../src/mobile/' + file, import.meta.url);

test('paired DSH composer has touch targets without resizing desktop or attachment controls', { timeout: 20000 }, async t => {
  const browser = await chromium.launch({ executablePath: browserExecutable() });
  t.after(() => browser.close());
  const page = await browser.newPage({ isMobile: true, hasTouch: true, viewport: { width: 375, height: 550 } });
  // DSH measures the two control groups and swaps in its compact model icon on narrow screens.
  await page.setContent(`<meta name="viewport" content="width=device-width, initial-scale=1">
    <style>
      button { box-sizing: border-box; width: 28px; height: 28px; }
      [data-input-scroll] + div, [data-input-scroll] + div > div { display: flex; gap: 8px; }
      [data-input-scroll] + div { justify-content: space-between; }
      [data-model-menu] { box-sizing: border-box; width: 240px; }
      [data-model-menu] button { width: 100%; }
    </style>
    <div data-composer-card>
      <div data-composer-overlay><button>Attachment</button></div>
      <div data-input-scroll><div data-composer-input></div></div>
      <div data-model-compact>
        <div><button>Add</button><span data-slot="conversation.input.permission"><button>Mode</button></span></div>
        <div><button><span data-model-id>Model</span></button><button>Send</button></div>
      </div>
    </div>
    <div data-model-menu><button role="menuitem">Models</button><button role="menuitemradio">Local model</button></div>`);
  await page.addStyleTag({ content: responsiveCss });
  const controls = page.locator('[data-model-compact] button, [data-model-menu] button');
  const heights = () => controls.evaluateAll(items => items.map(item => item.getBoundingClientRect().height));
  assert.deepEqual(await heights(), Array(6).fill(28));
  await page.evaluate(() => document.documentElement.setAttribute('data-agentkit-mobile-remote', ''));
  for (const width of [320, 390, 580]) {
    await page.setViewportSize({ width, height: 460 });
    assert.deepEqual(await heights(), Array(6).fill(44));
    assert.equal(await page.locator('[data-composer-overlay] button').evaluate(el => el.offsetHeight), 28);
    assert.ok(await controls.evaluateAll(items => items.every(item => {
      const rect = item.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= innerWidth && rect.width >= 44
        && item.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    })));
  }
  await page.setViewportSize({ width: 1024, height: 760 });
  assert.deepEqual(await heights(), Array(6).fill(28));
});

test('small-screen pairing, host switching and native logout keep credentials and labels isolated', { timeout: 40000 }, async t => {
  const { outputFiles: [app] } = await build({
    entryPoints: [fileURLToPath(source('app.mjs'))], bundle: true, format: 'esm', platform: 'browser', write: false,
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const [html, css, conversation] = await Promise.all(['index.html', 'app.css', 'conversation.css'].map(file => readFile(source(file), 'utf8')));
  const browser = await chromium.launch({ executablePath: browserExecutable() });
  t.after(() => browser.close());
  const page = await browser.newPage({ isMobile: true, hasTouch: true, colorScheme: 'dark', viewport: { width: 320, height: 568 } });
  page.setDefaultTimeout(6000);
  const pin = '012345', code = 'p'.repeat(43), launch = 'x'.repeat(43);
  const a = { id: 'studio-a', kind: 'studio', origin: 'https://a.example.test', name: 'A 电脑' };
  const b = { id: 'studio-b', kind: 'studio', origin: 'https://b.example.test', name: 'B 电脑' };
  const cloud = { id: 'ar-20261212125731-a401b609', kind: 'cloud' };
  const launched = [], errors = [];
  let targets = null;
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) {
      assert([a.origin, b.origin].includes(url.origin));
      assert.equal(request.headers().referer, undefined);
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><p>配对电脑</p>' });
    }
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
    if (url.pathname === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: app.text });
    if (url.pathname === '/app.css') return route.fulfill({ contentType: 'text/css', body: css + '\n' + conversation });
    if (url.pathname === api + '/pair') {
      const body = request.postDataJSON();
      assert.equal(body.code, code);
      if (body.confirmationCode !== pin) return route.fulfill({ status: 403 });
      targets = [a, b, cloud];
      return route.fulfill({ status: 204 });
    }
    if (url.pathname === api + '/targets') return targets ? route.fulfill({ json: { targets } }) : route.fulfill({ status: 401 });
    if (url.pathname === api + '/revoke') {
      targets = null;
      return route.fulfill({ status: 204 });
    }
    for (const host of [a, b]) {
      if (url.pathname === api + '/studios/' + host.id + '/launch') {
        launched.push(host.id);
        return route.fulfill({ json: { url: host.origin + '/_studio/launch#' + launch } });
      }
    }
    return route.fulfill({ status: 404 });
  });

  const button = (name, scope = page) => scope.getByRole('button', { name, exact: typeof name === 'string' });
  const heading = name => page.getByRole('heading', { name, exact: true }).first().waitFor();
  const storage = () => page.evaluate(() => localStorage.getItem('agentkit-mobile-selection'));
  const fits = async () => assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.clock.install();
  await page.goto(origin + '/#pair=' + code);
  await heading('确认配对');
  assert.equal(new URL(page.url()).hash, '');
  const input = page.getByLabel('电脑确认码');
  await input.fill('01a23');
  assert(await button('配对这台手机').isDisabled());
  await input.fill('011111');
  await button('配对这台手机').click();
  await page.getByRole('alert').waitFor();
  await input.fill(pin);
  await button('配对这台手机').click();
  await heading('我的连接');
  await fits();
  await button('云端').click();
  assert.equal(await button(/A 电脑/).count(), 0);
  await button('远控设置').click();
  await button('修改连接名称').click();
  const dialog = page.getByRole('dialog');
  await button(/A401B609/, dialog).click();
  await page.getByLabel('备注名称').fill('项目云端');
  await button('保存').click();
  await page.reload();
  await button(/项目云端/).waitFor();
  await button(/A 电脑/).click();
  await page.locator('iframe').waitFor();
  const studio = page.frameLocator('iframe').locator('body');
  await studio.getByText('配对电脑').waitFor();
  await page.evaluate(host => {
    const data = 'agentkit-studio:unavailable';
    window.dispatchEvent(new MessageEvent('message', { origin: host, source: window, data }));
    window.dispatchEvent(new MessageEvent('message', {
      origin: 'https://untrusted.example.test', source: document.querySelector('iframe').contentWindow, data,
    }));
  }, a.origin);
  await studio.evaluate((body, portal) => body.ownerDocument.defaultView.parent.postMessage('agentkit-studio:unavailable', portal), origin);
  await page.getByText('暂时连不上 Studio', { exact: true }).waitFor();
  assert.equal(await page.locator('iframe').count(), 0);
  await fits();
  await button('再试一次').click();
  await studio.getByText('配对电脑').waitFor();
  await studio.evaluate((body, portal) => body.ownerDocument.defaultView.parent.postMessage('agentkit-studio:unavailable', portal), origin);
  await button('选择其他连接').click();
  await button(/B 电脑/, dialog).click();
  await heading('B 电脑');
  await page.locator('iframe').waitFor();
  assert.deepEqual(launched, ['studio-a', 'studio-a', 'studio-b']);
  // The owner logs out B while this browser is in the session.
  targets = [a, cloud];
  await page.clock.fastForward(16000);
  await heading('我的连接');
  assert.equal(await page.locator('iframe').count(), 0);
  await page.getByText(/电脑已结束这次远控/).waitFor();
  await button(/B 电脑/).waitFor({ state: 'detached' });
  await button(/A 电脑/).waitFor();
  assert.equal(await button('打开 Studio').count(), 0);
  const saved = await storage();
  for (const value of [pin, code, launch, 'studio-b', 'https://']) assert(!saved.includes(value));
  await fits();
  await button('远控设置').click();
  await button('解除配对').click();
  assert(targets);
  await button('确认解除配对').click();
  await heading('配对设备');
  assert.equal(await storage(), null);
  assert.deepEqual(errors, []);
});
