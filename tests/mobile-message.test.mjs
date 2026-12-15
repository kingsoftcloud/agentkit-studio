import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { browserExecutable } from './fixtures/browser-executable.mjs';

test('paired replies lay out tables, keep external content inert and copy the original source', { timeout: 25000 }, async t => {
  const { outputFiles: [app] } = await build({
    stdin: { resolveDir: fileURLToPath(new URL('../src/mobile/', import.meta.url)), contents: `
      import { createElement as h } from 'react';
      import { createRoot } from 'react-dom/client';
      import { flushSync } from 'react-dom';
      import { MobileMessage } from './message.mjs';
      const root = createRoot(document.querySelector('main'));
      window.show = event => flushSync(() => root.render(h(MobileMessage, { event })));
    ` },
    bundle: true, platform: 'browser', write: false, define: { 'process.env.NODE_ENV': '"production"' },
  });
  const browser = await chromium.launch({ executablePath: browserExecutable() });
  t.after(() => browser.close());
  const page = await browser.newPage({ isMobile: true, hasTouch: true, viewport: { width: 320, height: 640 } });
  const requests = [];
  await page.route('**/*', route => { requests.push(route.request().url()); return route.abort(); });
  await page.setContent('<meta name="viewport" content="width=device-width,initial-scale=1"><main class="remote-cloud"></main>');
  for (const name of ['app.css', 'conversation.css']) {
    await page.addStyleTag({ content: await readFile(new URL('../src/mobile/' + name, import.meta.url), 'utf8') });
  }
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: async text => { window.copied = text; } },
  }));
  await page.addScriptTag({ content: app.text });
  const show = (text, role = 'assistant') => page.evaluate(event => window.show(event), { text, role });
  const source = [
    '### 审批进展', '', '- [x] **已同步**', '  3. 继续', '',
    '| 主机 | 状态 | 耗时 | 操作 | 标识 |', '|---|---|---:|:---:|---|',
    '| A | *完成* | 46 秒 | 拒绝 | `' + 'x'.repeat(70) + '` |', '',
    '> [说明](https://example.invalid/read) ![图](https://example.invalid/pixel.png)', '',
    '<img src="https://example.invalid/photo.png">', '', '```txt', '<b>原样</b>', '```',
  ].join('\n');
  await show(source);
  const article = page.locator('article');
  assert.equal(await article.locator('h4').textContent(), '审批进展');
  assert.equal(await article.locator('li strong').textContent(), '已同步');
  assert.equal(await article.locator('ol').getAttribute('start'), '3');
  const region = page.getByRole('region', { name: '回复表格' });
  assert.equal(await region.getByRole('columnheader').count(), 5);
  assert.equal(await region.locator('td em').textContent(), '完成');
  assert.equal(await region.locator('td code').textContent(), 'x'.repeat(70));
  assert(await region.evaluate(el => el.scrollWidth > el.clientWidth && el.tabIndex === 0));
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.equal(await article.locator('pre code').textContent(), '<b>原样</b>');
  assert.match(await article.locator('blockquote').textContent(), /pixel\.png/);
  assert.match(await article.textContent(), /<img src=/);
  assert.equal(await article.locator('a, img, iframe, form, input, b, script, [href], [src]').count(), 0);
  await page.getByRole('button', { name: '复制回复' }).tap();
  await page.getByText('已复制', { exact: true }).waitFor({ timeout: 5000 });
  assert.equal(await page.evaluate(() => window.copied), source);
  await show(source, 'user');
  assert.equal(await article.locator('p').textContent(), source);
  assert.equal(await article.locator('table, pre, button').count(), 0);
  for (const large of ['**正文**' + '原'.repeat(33000), '|'.repeat(80) + '\n**原文**', '**保留**\n'.repeat(520),
    '条目 **A** '.repeat(1200)]) {
    await show(large);
    assert.equal(await article.locator('p').textContent(), large);
  }
  assert.deepEqual(requests, []);
});
