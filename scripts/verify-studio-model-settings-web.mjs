/** Verify the native model editor on an isolated Studio Web. The test creates and removes its own provider. */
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
  response.writeHead(request.url === '/v1/models' ? 200 : 404, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ object: 'list', data: [{ id: modelId, object: 'model' }] }));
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
  await page.getByRole('button', { name: '设置', exact: true }).first().click();
  const settings = page.getByRole('dialog').filter({ has: page.getByRole('button', { name: '通用设置', exact: true }) });
  await settings.getByRole('button', { name: '模型', exact: true }).click();
  await settings.getByRole('button', { name: /^编辑 金山云模型服务/ }).waitFor();
  pass('preinstalled Kingsoft Cloud model service in the native editor');
  await settings.getByRole('button', { name: '添加模型提供商' }).click();
  const catalog = settings.getByRole('combobox', { name: '提供商', exact: true });
  assert.match(await catalog.innerText(), /OpenAI/i);
  pass('native third-party provider catalog');
  await settings.getByRole('tab', { name: '自定义模型 API' }).click();
  const panel = settings.getByRole('tabpanel', { name: '自定义模型 API' });
  await panel.getByLabel('Provider ID').fill(route);
  await panel.getByLabel('显示名称', { exact: true }).fill(route);
  await panel.getByLabel('API 地址').fill(baseUrl);
  await panel.getByLabel('API 协议').selectOption('openai-completions');
  await panel.getByLabel('API 密钥', { exact: true }).fill('local-studio-test');
  await panel.getByRole('button', { name: '获取可用模型' }).click();
  const picker = page.getByRole('dialog', { name: '选择模型' });
  await picker.getByText(modelId, { exact: true }).waitFor();
  await picker.getByRole('button', { name: '更新列表' }).click();
  await panel.getByRole('button', { name: '创建提供商' }).click();
  const edit = settings.getByRole('button', { name: '编辑 ' + route, exact: true });
  const idField = settings.getByLabel('模型 ID 1', { exact: true });
  const modelName = settings.getByLabel('显示名称 1', { exact: true });
  async function openTestModel() {
    await edit.click();
    await settings.getByRole('button', { name: '模型选项 1', exact: true }).click();
    assert.equal(await idField.inputValue(), modelId);
  }
  await openTestModel();
  pass('discover and save a custom provider and model through the Host');
  await modelName.fill('Studio verification');
  await settings.getByRole('button', { name: '保存', exact: true }).click();
  await idField.waitFor({ state: 'detached' });
  await settings.getByRole('button', { name: '云端凭证', exact: true }).click();
  const cloud = settings.locator('[data-onboarding-mode="cloud"]');
  await cloud.getByRole('button', { name: '保存凭证' }).waitFor();
  assert.equal(await cloud.locator('input[type=password]').count(), 2);
  assert.equal(await cloud.getByLabel('模型 ID 1').count(), 0);
  pass('independent cloud credential tab');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.studio-agent-trigger').waitFor();
  await page.getByRole('button', { name: '设置', exact: true }).first().click();
  await settings.getByRole('button', { name: '模型', exact: true }).click();
  await openTestModel();
  assert.equal(await modelName.inputValue(), 'Studio verification');
  pass('edited native model survives reload');
  await settings.getByRole('button', { name: '取消', exact: true }).click();
  await settings.getByRole('button', { name: '删除 ' + route, exact: true }).click();
  await page.getByRole('dialog').last().getByRole('button', { name: '删除 ' + route, exact: true }).click();
  await edit.waitFor({ state: 'hidden' });
  pass('remove the test provider through native settings');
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
