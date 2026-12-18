/** Exercise the installed Studio editor and native model picker across a real Web Host restart. */
import { openStudioSettings } from '../scripts/verify-studio-settings-menu.mjs';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, expect } from '@playwright/test';
import { parse } from 'yaml';
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher } from 'undici';
import { desktopModelsButton } from '../scripts/verify-studio-onboarding-ui.mjs';
import { DEFAULT_KSYUN_MODEL as model, KSYUN_DEFAULT_ROUTE as provider } from '../src/model-route.mjs';

const { AGENTKIT_DSH_ROOT: root, DSH_HOME: installed, STUDIO_VERIFY_CHROME: executablePath } = process.env;
assert.ok(root && installed && executablePath);
const profile = process.env.STUDIO_VERIFY_PROFILE || 'studio-refactor';
const source = join(installed, 'profiles', profile);
const scratch = await mkdtemp(join(tmpdir(), 'studio-provider-'));
const home = join(scratch, 'dsh');
const folder = join(home, 'profiles', profile);
const patch = join(folder, 'cordis.patch.yml');
const other = { displayName: 'Other Provider', api: 'openai-completions', baseURL: 'http://127.0.0.1:9/v1',
  apiKeyEnv: 'STUDIO_CI_OTHER_KEY', models: [{ id: model, name: 'Other Flash' }] };
const name = '金山云模型服务';
const endpoint = 'https://kspmas.ksyun.com/v1';
const key = 'synthetic-studio-provider-test';
const prompt = 'Reply with the test acknowledgment only.';
let verifiedMax = false;
let probes = 0;
let validations = 0;
// Use the same in-process upstream for both DSH (fetch) and Studio (undici).
// Only the local Host and browser can open sockets through this dispatcher.
const dispatcher = getGlobalDispatcher();
const mock = new MockAgent();
mock.disableNetConnect();
mock.enableNetConnect(/^(127\.0\.0\.1|localhost)(:\d+)?$/);
const fixture = mock.get(new URL(endpoint).origin);
const headers = { authorization: 'Bearer ' + key };
fixture.intercept({ method: 'GET', path: '/v1/models', headers }).reply(() => {
  probes++;
  return { statusCode: 200, data: { data: [{ id: model, object: 'model' }] }, responseOptions: { headers: { 'content-type': 'application/json' } } };
}).persist();
fixture.intercept({ method: 'POST', path: '/v1/chat/completions', headers }).reply(request => {
  const body = JSON.parse(request.body);
  assert.equal(body.model, model);
  if (!body.stream) {
    validations++;
    return { statusCode: 200, data: { choices: [{ message: { role: 'assistant', content: 'ok' } }] },
      responseOptions: { headers: { 'content-type': 'application/json' } } };
  }
  // Title generation also calls the model, using the least demanding effort.
  // Give the chat turn a distinct reply so a sidebar title cannot satisfy this proof.
  const isTurn = body.messages.some(message => message.role === 'user' && (message.content === prompt ||
    (Array.isArray(message.content) && message.content.some(part => part.text === prompt))));
  if (isTurn) verifiedMax = body.reasoning_effort === 'max';
  const message = { role: 'assistant', content: isTurn ? 'CI_MODEL_READY' : 'Auxiliary reply' };
  const frame = (delta, finish_reason) => 'data: ' + JSON.stringify({ id: 'fixture', model, object: 'chat.completion.chunk',
    choices: [{ index: 0, delta, finish_reason }] }) + '\n\n';
  return { statusCode: 200, data: frame(message, null) + frame({}, 'stop') + 'data: [DONE]\n\n',
    responseOptions: { headers: { 'content-type': 'text/event-stream' } } };
}).persist();
setGlobalDispatcher(mock);

async function editor(page, first) {
  if (first) {
    const settings = page.getByRole('button', { name: /^(设置|Settings)$/ }).first();
    await settings.press('Enter');
    await expect(page.getByRole('menuitem', { name: /^(模型|Models)$/ })).toBeFocused();
    await expect(page.getByRole('menuitem', { name: /^(Agent 预设|Agent presets)$/i })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(settings).toBeFocused();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await openStudioSettings(page, /^(关于|About)/);
    const nav = page.getByRole('dialog').getByRole('navigation');
    const presets = nav.getByRole('button', { name: /^(Agent 预设|Agent presets)$/i });
    await expect(presets).toHaveCount(0);
    await page.getByText('高级设置', { exact: true }).click();
    const toggle = page.getByRole('switch', { name: '显示 Agent 预设', exact: true });
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await toggle.click();
    await expect(presets).toBeVisible();
    await presets.click();
    await expect(page.locator('li[data-agent-preset-id="standard"]')).toBeVisible();
    await page.keyboard.press('Escape');
    await openStudioSettings(page);
    await expect(presets).toBeVisible();
    await nav.getByRole('button', { name: /^(关于|About)$/ }).click();
    await page.getByText('高级设置', { exact: true }).click();
    await toggle.click();
    await expect(presets).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
  await openStudioSettings(page, /^(模型|Models)$/);
  await expect(desktopModelsButton(page)).toHaveAttribute('aria-current', 'true');
  const dialog = page.getByRole('dialog').last();
  const button = name => dialog.getByRole('button', { name, exact: true });
  await button('提供商').click();
  await button(name).click();
  await expect(dialog.getByLabel('服务地址')).toHaveValue(endpoint);
  await expect(dialog.getByLabel('提供商名称')).toHaveValue(name);
  await expect(dialog.getByLabel('API 协议')).toHaveValue('OpenAI Chat Completions');
  const secret = dialog.getByLabel('API Key', { exact: true });
  if (first) {
    await secret.fill(key);
    await button('获取模型').click();
    await dialog.getByRole('checkbox', { name: model }).check();
    await button('高级配置').click();
    await dialog.getByLabel('显示名称', { exact: true }).fill('Renamed Flash');
    const toggle = dialog.getByRole('switch', { name: '深度思考' });
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await toggle.click();
    await toggle.click();
    await button('验证并保存').click();
    await expect(button(name)).toBeVisible({ timeout: 30000 });
    assert.ok(probes > 0 && validations > 0, 'a new preset must be discovered and validated');
  } else {
    await expect(secret).toBeEditable();
    await expect(secret).toHaveValue('');
    assert.ok(!(await dialog.innerText()).includes(key), 'key rendered in plaintext');
    await button('取消').click();
  }
  await button('管理 ' + name).click();
  await expect(page.getByRole('menuitem', { name: '清除密钥' })).toBeVisible();
  await page.keyboard.press('Escape');
  await dialog.getByRole('group').getByRole('button', { name: '模型', exact: true }).click();
  await expect(button('Renamed Flash')).toBeVisible();
  // The profile already has a second provider. Adding a key must not
  // silently replace its model selection, so choose the default explicitly.
  if (first) {
    await button('管理 Renamed Flash').click();
    await page.getByRole('menuitem', { name: '设为默认', exact: true }).click();
  }
  await expect(dialog.getByRole('switch', { name: '启用 Renamed Flash' })).toBeDisabled();
  await expect(dialog.getByText('默认', { exact: true })).toBeVisible();
  await button(/^(关闭|Close)$/).first().click();
  await dialog.waitFor({ state: 'hidden' });
  const providers = parse(await readFile(patch, 'utf8')).find(entry => entry.id === 'llm-pi-ai').config.providers;
  const saved = providers[provider];
  assert.equal(saved.displayName, name);
  assert.equal(saved.api, 'openai-completions');
  assert.equal(saved.baseURL, endpoint);
  assert.equal(saved.apiKeyEnv, 'AGENTKIT_KSYUN_MODEL_API_KEY');
  assert.equal(saved.models[0].reasoningEfforts.max, 'max');
  assert.equal(saved.models[0].name, 'Renamed Flash');
  assert.deepEqual(providers.other, other);
}

async function seedAgents(page) {
  const origin = new URL(page.url()).origin;
  const call = async (method, payload) => {
    const response = await page.request.post(origin + '/agentkit', { headers: { origin }, data: { method, payload, rpcId: method } });
    const { result } = await response.json();
    assert.ok(result?.ok, method + ' ' + result?.error?.code);
    return result.value;
  };
  const { modelProfiles } = await call('settings/get', {});
  const ids = [];
  for (const [name, route] of [['Agent Alpha', provider], ['Agent Beta', 'other']]) {
    const bound = modelProfiles.find(profile => profile.dshProvider === route && profile.modelName === model);
    assert.ok(bound, 'missing Studio model profile for ' + route);
    ids.push(bound.id);
    await call('agents/create-local', { name, runtimeType: 'dsh-native', bindings: { modelProfileId: bound.id, modelProfileIds: [bound.id] } });
  }
  await call('agents/create-local', { name: 'Agent Both', runtimeType: 'dsh-native', bindings: { modelProfileId: ids[0], modelProfileIds: ids } });
}

async function checkChoicesAndTurn(page, ctx) {
  const trigger = page.getByRole('button', { name: /^(选择模型|Choose model|Select model)/ }).first();
  const choices = async (visible, hidden) => {
    await trigger.click();
    await page.getByRole('menuitem', { name: /^(模型|Model)/ }).first().click();
    const menu = page.getByRole('menu').last();
    for (const label of visible) await expect(menu.getByText(label, { exact: true })).toBeVisible();
    for (const label of hidden) await expect(menu.getByText(label, { exact: true })).toHaveCount(0);
    if (visible.length === 1) await expect(menu.getByRole('menuitemradio')).toHaveCount(1);
    await page.keyboard.press('Escape');
    if (await page.getByRole('menu').last().isVisible()) await page.keyboard.press('Escape');
  };
  const picker = page.locator('.studio-agent-trigger');
  const selectAgent = async title => {
    await picker.click();
    await page.getByRole('menuitem').filter({ has: page.getByText(title, { exact: true }) }).click();
    await expect(picker).toHaveText(title);
    await expect(picker).toBeEnabled();
  };
  const first = 'Renamed Flash', second = 'Other Flash';
  await choices([first, second, name], ['星流', '云端部署']);
  await selectAgent('Agent Alpha');
  await choices([first], [second]);
  await selectAgent('Agent Beta');
  await choices([second], [first]);
  await selectAgent('Agent Both');
  await choices([first, second], ['云端部署']);
  await page.getByRole('button', { name: '取消绑定智能体' }).click();
  await expect(picker).toBeEnabled();
  await choices([first, second], ['云端部署']);
  await selectAgent('Agent Alpha');
  await trigger.click();
  await page.getByRole('menuitem', { name: /推理等级|Reasoning effort/i }).click();
  const max = page.getByRole('menuitemradio', { name: 'Max', exact: true });
  await max.click();
  await max.waitFor({ state: 'hidden' });
  await expect(trigger).toContainText('Max');
  const sessionId = await picker.getAttribute('data-studio-session-id');
  const composer = page.locator('[data-composer-input][contenteditable="true"]:visible').first();
  await composer.fill(prompt);
  await composer.press('Enter');
  await page.getByText('CI_MODEL_READY', { exact: true }).first().waitFor({ timeout: 30000 });
  assert.ok(verifiedMax, 'the actual request must include reasoning_effort=max');
  const result = await ctx.sessionController.resolveAgent(sessionId);
  if ('error' in result) throw result.error;
  await result.agent.whenIdle();
  const events = result.agent.session.snapshotEvents();
  const selection = events.findLast(event => event.type === 'model/selection')?.data;
  assert.deepEqual({ provider: selection?.provider, model: selection?.model, effort: selection?.reasoningEffort },
    { provider, model, effort: 'max' });
  assert.equal(events.findLast(event => event.type === 'turn/end')?.data.reason.kind, 'completed');
  await choices([first], [second]);
  // The welcome picker is gone. A reloaded conversation still owns its original scope.
  await page.reload();
  await page.locator(`[data-row-key="session:${sessionId}"]`).first().click({ timeout: 60000 });
  await page.getByText('CI_MODEL_READY', { exact: true }).first().waitFor();
  await expect(trigger).toContainText('Max');
  await choices([first], [second]);
}

async function exercise(first) {
  const require = createRequire(join(root, 'apps/cli/package.json'));
  const { loadLayeredEnv } = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-app-boot')));
  const { runProfile } = await import(pathToFileURL(join(root, 'apps/cli/lib/profile-boot.js')));
  const stdout = process.stdout.write;
  let running, launch, browser;
  process.stdout.write = (chunk, ...args) => {
    const match = String(chunk).match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]+)/);
    if (match) launch = match[1];
    args.find(value => typeof value === 'function')?.();
    return true;
  };
  try {
    running = await runProfile({ profile, environment: loadLayeredEnv('dsh', root), patchFiles: [],
      args: ['--no-open', '--port', '0', '--host', '127.0.0.1'] });
    assert.ok(launch, 'missing local Web Host launch URL');
    const errors = [];
    browser = await chromium.launch({ executablePath, headless: true });
    const page = await browser.newPage({ locale: 'zh-CN' });
    page.on('pageerror', error => errors.push(error.name));
    page.setDefaultTimeout(18000);
    await page.goto(launch);
    await page.locator('.studio-agent-trigger').waitFor({ timeout: 60000 });
    await editor(page, first);
    if (first) await seedAgents(page);
    else await checkChoicesAndTurn(page, running.ctx);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await running?.shutdown.shutdown(0);
    process.stdout.write = stdout;
  }
}

try {
  // Share only the installed dependencies. Sessions, credentials, patches and
  // workspace files remain private to this test, even if another proof ran first.
  Object.assign(process.env, { DSH_HOME: home, AGENTKIT_HOME: join(scratch, 'agentkit'), AGENTKIT_DSH_HOST_ENTRY: join(root, 'apps/cli/lib/bin.js'),
    AGENTKIT_STUDIO_INHERIT_LEGACY_CONFIG: '0', DSH_TELEMETRY_DISABLED: '1', AGENTKIT_TELEMETRY_DISABLED: '1' });
  delete process.env.AGENTKIT_KSYUN_MODEL_API_KEY;
  await mkdir(folder, { recursive: true });
  for (const file of ['package.json', 'cordis.yml']) await copyFile(join(source, file), join(folder, file));
  await symlink(join(source, 'node_modules'), join(folder, 'node_modules'), 'dir');
  await writeFile(join(home, '.credentials.yaml'), JSON.stringify({ version: 1, refs: { STUDIO_CI_OTHER_KEY: 'synthetic-other' } }), { mode: 0o600 });
  await writeFile(patch, JSON.stringify([
    { id: 'locale', config: { preference: 'zh' } },
    { id: 'workspace-controller', config: { documentsDirectory: scratch } },
    { id: 'llm-pi-ai', config: { providers: { other } } },
  ]));
  await exercise(true);
  await exercise(false);
  const report = { evidence: 'installed-web-host-with-synthetic-credential', provider, model, probes, validations,
    savedAndReopened: true, scopedByAgent: true, verifiedMax, turn: 'completed' };
  await mkdir('.artifacts/public-web', { recursive: true });
  await writeFile('.artifacts/public-web/model-settings.json', JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
} finally {
  setGlobalDispatcher(dispatcher);
  await mock.close();
  await rm(scratch, { recursive: true, force: true });
}
