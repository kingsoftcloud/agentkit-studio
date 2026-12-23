import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { resolveNativeBrowserExecutable } from '@kingsoftcloud/agentkit-harness-node/native/browser-availability';

const executablePath = resolveNativeBrowserExecutable();
const browserTest = { skip: executablePath ? false : 'No installed browser executable', timeout: 30000 };

async function openTimeline(t) {
  const result = await build({ entryPoints: ['tests/fixtures/native-timeline-hydration-browser.mjs'],
    bundle: true, platform: 'browser', format: 'iife', write: false,
    define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'silent' });
  const js = result.outputFiles.find(f => f.path.endsWith('.js'))?.text ?? result.outputFiles[0].text;
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', req.url === '/fixture.js' ? 'text/javascript' : 'text/html');
    res.end(req.url === '/fixture.js' ? js : '<!doctype html><meta charset="utf-8"><div id="root"></div><script src="/fixture.js"></script>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections();return new Promise(resolve => server.close(resolve)); });
  const browser = await chromium.launch({ executablePath, headless: true });t.after(() => browser.close());
  const page = await browser.newPage(), errors = [];
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => errors.push(error.message));
  const origin = 'http://127.0.0.1:' + server.address().port;
  await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort());
  return { page, origin, errors };
}

test('real mounted React never paints the transport footer before Native hydration or after polling/session changes',
  browserTest, async t => {
    const { page, origin, errors } = await openTimeline(t);
    await page.goto(origin);await page.locator('[data-testid="task-observation-loading"]').waitFor();
    assert.equal(await page.locator('[data-testid="studio-task-timeline"]').count(), 0);
    await page.getByRole('button', { name: '释放运行状态', exact: true }).click();
    await page.waitForTimeout(100);
    assert.equal(await page.locator('[data-testid="studio-task-timeline"]').count(), 0, 'status alone cannot paint a partial frame');
    await page.getByRole('button', { name: '释放子任务目录', exact: true }).click();
    const history = page.locator('[data-testid="work-history"]');
    const toggle = page.locator('[data-testid="work-history-toggle"]');
    const alpha = page.getByText('本轮内容 alpha', { exact: true });
    await toggle.waitFor();
    assert.equal(await history.getAttribute('open'), null, 'a failed turn starts with its process collapsed');
    assert.equal(await alpha.isVisible(), false);
    await toggle.click();
    await alpha.waitFor();
    assert.equal(await page.locator('#legacy-paints').textContent(), '0');
    await page.getByRole('button', { name: '模拟同步失败', exact: true }).click();
    await page.getByText('任务过程同步失败，请重试。', { exact: true }).waitFor();
    assert.match(await page.locator('#presentation').textContent(), /本轮内容 alpha/);
    assert.equal(await page.locator('[data-testid="task-observation-loading"]').count(), 0);
    await page.getByRole('button', { name: '恢复同步', exact: true }).click();
    await page.getByText('任务过程同步失败，请重试。', { exact: true }).waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: '切换会话', exact: true }).click();
    await page.locator('[data-testid="task-observation-loading"]').waitFor();
    assert.doesNotMatch(await page.locator('#presentation').textContent(), /alpha/);
    await page.getByRole('button', { name: '释放旧会话', exact: true }).click();
    await page.waitForTimeout(100);assert.equal(await page.locator('[data-testid="studio-task-timeline"]').count(), 0);
    await page.getByRole('button', { name: '释放运行状态', exact: true }).click();
    await page.getByRole('button', { name: '释放子任务目录', exact: true }).click();
    const beta = page.getByText('本轮内容 beta', { exact: true });
    await toggle.waitFor();
    assert.equal(await history.getAttribute('open'), null, 'an expanded history does not carry into a different session');
    assert.equal(await beta.isVisible(), false);
    await toggle.click();
    await beta.waitFor();
    assert.equal(await page.locator('#legacy-paints').textContent(), '0');assert.deepEqual(errors, []);
  });

test('standard chat waits for confirmation and checks the catalog again after switching to an unknown Agent', browserTest, async t => {
  const { page, origin, errors } = await openTimeline(t);
  await page.goto(`${origin}?preset=standard&projection=loading&offline`);
  const fallback = page.getByText('FOREIGN_RENDERER', { exact: true });
  await page.getByTestId('task-runtime-loading').waitFor();
  assert.equal(await fallback.isVisible(), false);

  await page.getByText('确认会话配置').click();
  await fallback.waitFor();
  assert.equal(await page.evaluate(() => window.catalogReads), 0);

  await page.getByText('选择本地智能体').click();
  await page.getByTestId('task-runtime-error').waitFor();
  assert.equal(await fallback.isVisible(), false);
  assert.deepEqual(errors, []);
});

test('only the admitted session and preset can reuse the Host transcript for a non-Harness Agent', browserTest, async t => {
  const { page, origin, errors } = await openTimeline(t);
  const fallback = page.getByText('FOREIGN_RENDERER', { exact: true });
  const error = page.getByTestId('task-runtime-error');
  const cloud = 'agentkit-studio-agent-ar-20261118155600-e5f60708-r1';
  for (const [runtime, preset] of [['dsh-native'], ['codex'], ['ksxc'], ['codex', cloud], ['ksxc', cloud]]) {
    const query = new URLSearchParams({ runtime, offline: '1' });
    if (preset) query.set('preset', preset);
    await page.goto(`${origin}?${query}`);
    await fallback.waitFor();
    assert.equal(await page.evaluate(() => window.catalogReads), 0);
    await page.getByText(preset ? '切换会话' : '切换版本').click();
    await error.waitFor();
    assert.equal(await fallback.isVisible(), false);
  }
  for (const runtime of ['harness', 'native-engine', 'unknown']) {
    await page.goto(`${origin}?runtime=${runtime}&offline`);
    await error.waitFor();
    assert.equal(await fallback.isVisible(), false);
  }
  assert.deepEqual(errors, []);
});

test('Studio displays cloud and team role history without hiding missing local presets', browserTest, async t => {
  const { page, origin, errors } = await openTimeline(t);
  const fallback = page.getByText('FOREIGN_RENDERER', { exact: true });
  const routeError = page.getByTestId('task-runtime-error');
  for (const preset of ['agentkit-studio-agent-ar-20261118155600-e5f60708-r1',
    'agentkit-studio-agent-ar-20261118155600-e5f60708-r2-ver_123',
    'agentkit-studio-agent-team-role-0123456789abcdef01234567-r3']) {
    await page.goto(`${origin}?${new URLSearchParams({ preset })}`);
    await fallback.or(routeError).waitFor();
    assert.equal(await fallback.isVisible(), true, await page.locator('#presentation').innerText());
  }
  await page.goto(`${origin}?preset=agentkit-studio-agent-ar-local-missing-r1`);
  await routeError.waitFor();
  assert.match(await routeError.textContent(), /当前会话的智能体配置暂不可用/);
  assert.deepEqual(errors, []);
});
