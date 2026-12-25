import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { resolveNativeBrowserExecutable } from '@kingsoftcloud/agentkit-harness-node/native/browser-availability';
import { createStudioEvaluation } from '../src/studio-evaluation.mjs';
import { createEvaluationRoutes } from '../src/host/routes/evaluations.mjs';
import { evaluationExampleText } from '../src/client/components/evaluation-example.mjs';

const executablePath = resolveNativeBrowserExecutable();
const browserOptions = { skip: executablePath ? false : 'No installed browser executable', timeout: 30000 };

async function uploadYaml(button, content) {
  const picking = button.page().waitForEvent('filechooser');
  await button.click();
  const chooser = await picking;
  assert.equal(await chooser.element().getAttribute('accept'), '.yaml,.yml,.json');
  await chooser.setFiles({ name: 'sample.yaml', mimeType: 'application/yaml', buffer: Buffer.from(content) });
}

async function mount(t) {
  const bundle = await build({ stdin: { resolveDir: fileURLToPath(new URL('..', import.meta.url)), contents: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { createEvaluationPage } from './src/client/pages/evaluation.mjs';
    import { createConfirmation } from './src/client/components/confirmation.mjs';
    import { createHostRemote } from './src/client/remote/host-client.mjs';
    import { createFormStyles } from './src/client/components/form-styles.mjs';
    import { createResourceDialog } from './src/client/components/resource-dialog.mjs';
    import { createNavigation } from './src/client/components/navigation.mjs';
    import { createProductDocumentEffects } from './src/client/dsh/product-document.mjs';
    const ui = { React, ...createFormStyles() };
    ui.ResourceDialog = createResourceDialog(ui);
    Object.assign(ui, createNavigation({ ui }));
    createProductDocumentEffects({}).installStudioFormStyles();
    const hostRemote = createHostRemote({ rpc: { call: (_, endpoint, payload) => window.rpc(endpoint, payload) } });
    const Page = createEvaluationPage({ ui, hostRemote, actions: createConfirmation({ document }) });
    createRoot(document.querySelector('main')).render(React.createElement(Page, { agentId: 'A' }));
  ` }, bundle: true, write: false, define: { 'process.env.NODE_ENV': '"production"' } });
  const storeDir = await mkdtemp(join(tmpdir(), 'studio-eval-dialog-'));
  t.after(() => rm(storeDir, { recursive: true, force: true }));
  const agents = ['A', 'B'].map(id => ({ metadata: { id, name: 'Agent ' + id } }));
  const target = { id: 'build-A', name: 'Agent A · Revision 1', agentId: 'A' };
  const evaluation = createStudioEvaluation({ storeDir, resolveTarget: async () => target });
  const route = createEvaluationRoutes({
    studioEvaluationPromise: Promise.resolve(evaluation), listLocalBuildTargets: async () => [target],
    agentStorePromise: Promise.resolve({ get: id => agents.find(agent => agent.metadata.id === id) }),
  });
  const browser = await chromium.launch({ executablePath });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const submitted = [];
  await page.exposeFunction('rpc', async (endpoint, payload) => {
    if (endpoint === 'agents/list') return { ok: true, value: { items: agents, total: agents.length } };
    const result = await route(endpoint, payload);
    if (endpoint === 'evaluations/create' && result.ok) submitted.push(payload);
    return result;
  });
  await page.setContent('<main data-studio-page="agents"></main>');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  return { page, evaluation, submitted };
}

test('the evaluation dialog retries the same file and submits the selected dataset and Build', browserOptions, async t => {
  const { page, evaluation, submitted } = await mount(t);
  await page.getByRole('button', { name: '新建评测' }).click();
  const dialog = page.getByRole('dialog', { name: '新建评测' });
  const select = dialog.getByRole('combobox', { name: '选择评测集' });
  const choose = dialog.getByRole('button', { name: '导入文件' });
  const submit = dialog.getByRole('button', { name: '开始评测' });
  const picker = dialog.locator('input[type=file]');
  await choose.waitFor();
  assert.equal(await picker.isVisible(), false);
  assert.equal((await choose.boundingBox()).y, (await select.boundingBox()).y);
  assert.ok(await submit.isDisabled());
  await uploadYaml(choose, 'cases: [');
  await dialog.getByRole('alert').waitFor();
  assert.equal(await picker.inputValue(), '');
  await uploadYaml(choose, 'name: example-qa\ncases:\n  - input: hello\n    expectedOutput: hi');
  await select.locator('option:checked').filter({ hasText: 'example-qa' }).waitFor({ state: 'attached' });
  assert.equal(await dialog.getByRole('alert').count(), 0);
  await dialog.getByRole('spinbutton').fill('75');
  await dialog.getByRole('checkbox', { name: '失败时停止' }).check();
  await dialog.getByRole('checkbox', { name: '参考答案匹配' }).check();
  await page.setViewportSize({ width: 390, height: 600 });
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
  await submit.click();
  await dialog.waitFor({ state: 'hidden' });
  const [payload] = submitted;
  assert.equal(payload.evalsetFile, 'example-qa');
  assert.equal(payload.evalsetRevision, (await evaluation.listEvalsets({ agentId: 'A' })).items[0].revision);
  assert.deepEqual(payload.target, { kind: 'studio_build', locator: 'build-A' });
  assert.equal(payload.config.timeoutSeconds, 75);
  assert.equal(payload.config.failFast, true);
  assert.ok(payload.config.evaluators.includes('reference_match@v1'));
});

test('an Agent can import and version a dataset, run an earlier version and delete its own copy', browserOptions, async t => {
  const { page, evaluation, submitted } = await mount(t);
  const button = (name, root = page) => root.getByRole('button', { name, exact: true });
  const dialog = name => page.getByRole('dialog', { name, exact: true });
  const catalog = async () => (await evaluation.listEvalsets({ agentId: 'A' })).items;
  await page.locator('button[aria-label="新建评测"]:enabled').waitFor();
  await button('评测集').click();
  await button('数据示例').waitFor();
  assert.equal(await page.getByText('旧版评测集').count(), 0);
  await uploadYaml(button('导入评测集'), evaluationExampleText('yaml'));
  await button('returns-qa').waitFor();
  const [first] = await catalog();
  const newVersion = 'name: returns-qa\ncases:\n  - id: return-period\n    input: 新品签收后几天内可退货？\n    expectedOutput: 14天\n    assertions: [14天]';
  await uploadYaml(button('导入评测集'), newVersion);
  await button('取消', dialog('保存为新版本')).click();
  assert.deepEqual(await catalog(), [first]);
  await uploadYaml(button('导入评测集'), newVersion);
  await button('保存新版本', dialog('保存为新版本')).click();
  await page.getByText('v2', { exact: true }).waitFor();

  await button('returns-qa').click();
  const detail = dialog('评测集详情');
  await detail.getByText('14天', { exact: true }).waitFor();
  await button('return-period', detail).click();
  await detail.getByText('response.contains', { exact: true }).waitFor();
  await detail.getByRole('combobox', { name: '评测集版本' }).selectOption(first.revision);
  await detail.getByText('7天', { exact: true }).waitFor();
  await button('新建评测', detail).click();
  const create = dialog('新建评测');
  assert.equal(await create.getByRole('combobox', { name: '选择评测集' }).inputValue(), first.revision);
  await button('开始评测', create).click();
  await create.waitFor({ state: 'hidden' });
  assert.equal(submitted[0].evalsetRevision, first.revision);

  await page.locator('button[title^="eval_"]').first().click();
  const report = page.getByRole('dialog', { name: /评测详情/ });
  await report.getByRole('button', { name: '关闭' }).click();
  await button('评测集').click();
  await button('复制').click();
  const copy = dialog('复制评测集');
  await copy.getByRole('combobox').selectOption('B');
  await button('确认复制', copy).click();
  await copy.waitFor({ state: 'hidden' });
  await button('删除').click();
  await button('取消', dialog('删除评测集')).click();
  assert.equal((await catalog()).length, 1);
  await button('删除').click();
  await button('确认删除', dialog('删除评测集')).click();
  await page.getByText('已删除评测集 returns-qa').waitFor();
  await button('returns-qa').waitFor({ state: 'hidden' });
  assert.deepEqual(await catalog(), []);
  assert.equal((await evaluation.getEvalset({ agentId: 'B', evalsetId: first.id })).cases[0].expectedOutput, '14天');
  const [run] = (await evaluation.listRuns({ agentId: 'A' })).items;
  assert.equal((await evaluation.getRun(run.id)).cases[0].sample.expectedOutput, '7天');
});
