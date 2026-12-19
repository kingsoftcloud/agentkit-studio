/** Verify the Studio model editor on an isolated Studio Web. The test creates and removes its own provider. */
import { openStudioSettings } from './verify-studio-settings-menu.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';

const { values } = parseArgs({ options: {
  url: { type: 'string' }, 'url-file': { type: 'string' }, 'base-url': { type: 'string' },
  report: { type: 'string' }, headed: { type: 'boolean' }, help: { type: 'boolean' },
} });
if (values.help) {
  console.log('node scripts/verify-studio-model-settings-web.mjs --url-file <isolated Studio launch URL file> [--report <file>] [--headed]');
  process.exit(0);
}
const url = values.url || (values['url-file'] && (await readFile(values['url-file'], 'utf8')).trim());
assert.ok(url && ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), '请指定隔离的本地 Studio Web');
const modelId = 'studio-verification-model';
const route = 'verify-' + randomUUID().slice(0, 8);
const gateway = createServer((request, response) => {
  const listing = request.url === '/v1/models';
  const chat = request.url === '/v1/chat/completions';
  const authorized = request.headers.authorization === 'Bearer local-studio-test';
  response.writeHead(!authorized ? 401 : listing || chat ? 200 : 404, { 'content-type': 'application/json' });
  response.end(JSON.stringify(listing ? { object: 'list', data: [{ id: modelId, object: 'model' }] }
    : { choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
});
await new Promise(resolve => gateway.listen(0, '127.0.0.1', resolve));
const baseUrl = values['base-url'] || `http://127.0.0.1:${gateway.address().port}/v1`;
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(baseUrl).hostname), '测试模型目录只接受本机地址');
const report = { origin: new URL(url).origin, checks: [] };
function pass(name) { report.checks.push(name); console.log('PASS', name); }
const launch = { headless: !values.headed };
let browser;
try {
  browser = await chromium.launch(launch).catch(() => chromium.launch({ ...launch, channel: 'chrome' }));
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, locale: 'zh-CN' });
  page.setDefaultTimeout(30000);
  await page.addInitScript(() => localStorage.setItem('agentkit-studio:onboarding-done', '1'));
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.locator('.studio-agent-trigger').waitFor();
  await openStudioSettings(page, /^模型$/);
  const settings = page.getByRole('dialog').filter({ has: page.getByRole('button', { name: '通用设置', exact: true }) });
  const button = name => settings.getByRole('button', { name, exact: true });
  const providers = button('提供商');
  await providers.click();
  await button('金山云模型服务').waitFor();
  pass('preinstalled Kingsoft Cloud model service in the provider list');
  await button('添加提供商').click();
  const catalog = settings.getByRole('combobox', { name: '使用提供商模板' });
  assert.match(await catalog.innerText(), /OpenAI/i);
  pass('native third-party provider catalog');
  await settings.getByLabel('提供商名称').fill(route);
  await settings.getByLabel('服务地址').fill(baseUrl);
  await settings.getByLabel('API 协议').selectOption('openai-completions');
  await settings.getByLabel('API Key', { exact: true }).fill('local-studio-test');
  await button('获取模型').click();
  await settings.getByRole('checkbox', { name: modelId }).check();
  await button('验证并保存').click();
  await button(route).waitFor();
  pass('discover, validate and save a custom provider and model through the Host');
  await settings.getByRole('group').getByRole('button', { name: '模型', exact: true }).click();
  const idField = settings.getByLabel('模型 ID', { exact: true });
  const modelName = settings.getByLabel('显示名称', { exact: true });
  const verification = 'Studio verification ' + route;
  await button(modelId).click();
  assert.equal(await idField.inputValue(), modelId);
  await modelName.fill(verification);
  await button('保存').click();
  await button(verification).waitFor();
  await button('云端凭证').click();
  const cloud = settings.locator('[data-onboarding-mode="cloud"]');
  await cloud.getByRole('button', { name: '保存凭证' }).waitFor();
  assert.equal(await cloud.locator('input[type=password]').count(), 2);
  assert.equal(await idField.count(), 0);
  pass('independent cloud credential tab');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.studio-agent-trigger').waitFor();
  await openStudioSettings(page, /^模型$/);
  await button(verification).click();
  assert.equal(await idField.inputValue(), modelId);
  assert.equal(await modelName.inputValue(), verification);
  pass('edited native model survives reload');
  await button('取消').click();
  // A new profile chooses its first model as the default. Release only that
  // test-owned selection, with the Host revision, before removing the fixture.
  if (await button('管理 ' + verification).isVisible() && await settings.getByText('默认', { exact: true }).count()) {
    const reset = await page.evaluate(async ({ route, modelId }) => {
      async function invoke(method, args) {
        const response = await fetch('./api/' + method, { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ type: 'client-request', rpcId: 'model-check', method, payload: { args } }) });
        const { result } = await response.json();
        if (!result.ok) throw new Error(result.error.code);
        return result.value;
      }
      const { namespaces } = await invoke('settings/describe', {});
      const defaults = namespaces.find(n => n.ns === 'agent-default-model');
      const saved = namespaces.find(n => n.ns === 'llm-pi-ai').user?.providers;
      if (defaults.user?.model !== modelId || saved?.[defaults.user.provider]?.displayName !== route) return false;
      await invoke('settings/mutate', { ns: defaults.ns, expectedRevision: defaults.revision,
        ops: ['provider', 'model', 'reasoningEffort'].map(key => ({ op: 'unset', path: [key] })) });
      return true;
    }, { route, modelId });
    if (reset) {
      await page.keyboard.press('Escape');
      await settings.waitFor({ state: 'hidden' });
      await openStudioSettings(page, /^模型$/);
    }
  }
  await providers.click();
  const manage = button('管理 ' + route);
  for (const action of ['清除密钥', '删除提供商']) {
    await manage.click();
    await page.getByRole('menuitem', { name: action, exact: true }).click();
    await button('确认').click();
    await settings.getByRole('alertdialog').waitFor({ state: 'hidden' });
  }
  await manage.waitFor({ state: 'hidden' });
  pass('clear the test credential and remove the test provider through settings');
  report.passed = true;
} catch (error) {
  report.passed = false;
  console.error(String(error.message).replace(/token=[^&\s]+/g, 'token=***'));
  process.exitCode = 1;
} finally {
  await browser?.close();
  gateway.closeAllConnections();
  await new Promise(resolve => gateway.close(resolve));
  if (values.report) {
    await mkdir(dirname(values.report), { recursive: true });
    await writeFile(values.report, JSON.stringify(report, null, 2) + '\n');
  }
}
