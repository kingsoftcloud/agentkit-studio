import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { resolveNativeBrowserExecutable } from '@kingsoftcloud/agentkit-harness-node/native/browser-availability';
import { evaluationExampleText } from '../src/client/components/evaluation-example.mjs';
import { createStudioEvaluation } from '../src/studio-evaluation.mjs';

test('the YAML and JSON templates import the same native case, reference answer and default assertion', async t => {
  const storeDir = await mkdtemp(join(tmpdir(), 'studio-eval-example-'));
  t.after(() => rm(storeDir, { recursive: true, force: true }));
  const evaluation = createStudioEvaluation({ storeDir });
  const examples = [];
  for (const format of ['yaml', 'json']) {
    const set = await evaluation.importEvalset({ fileName: `returns-qa.${format}`, content: evaluationExampleText(format) });
    assert.equal(set.id, 'returns-qa');
    assert.equal(set.caseCount, 1);
    assert.equal(set.cases[0].expectedOutput, '7天');
    assert.equal(set.cases[0].assertions[0].type, 'response.contains');
    assert.equal(set.cases[0].assertions[0].value, set.cases[0].expectedOutput);
    examples.push(set.cases);
  }
  assert.deepEqual(examples[0], examples[1]);
});

const executablePath = resolveNativeBrowserExecutable();

test('the evaluation example drawer downloads the previewed file and supports keyboard dismissal', {
  skip: executablePath ? false : 'No installed browser executable', timeout: 30000,
}, async t => {
  const bundle = await build({ stdin: { resolveDir: fileURLToPath(new URL('..', import.meta.url)), contents: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { createEvaluationExample } from './src/client/components/evaluation-example.mjs';
    import { createFormStyles } from './src/client/components/form-styles.mjs';
    import { createResourceDialog } from './src/client/components/resource-dialog.mjs';
    import { createNavigation } from './src/client/components/navigation.mjs';
    import { createProductDocumentEffects } from './src/client/dsh/product-document.mjs';
    const ui = { React, ...createFormStyles() };
    ui.ResourceDialog = createResourceDialog(ui);
    Object.assign(ui, createNavigation({ ui }));
    createProductDocumentEffects({}).installStudioFormStyles();
    const root = createRoot(document.querySelector('main'));
    root.render(React.createElement(createEvaluationExample(ui), { onClose: () => root.unmount() }));
  ` }, bundle: true, write: false, define: { 'process.env.NODE_ENV': '"production"' } });
  const browser = await chromium.launch({ executablePath });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.setContent('<main data-studio-page="agents" class="ak-local-evaluation ak-observe-workbench"></main>');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const dialog = page.getByRole('dialog', { name: '评测集数据示例' });
  await dialog.getByRole('table', { name: '评测集字段说明' }).waitFor();
  assert.equal(await dialog.getAttribute('data-studio-dialog-placement'), 'right');
  const bounds = await dialog.boundingBox();
  const viewport = page.viewportSize();
  assert.equal(bounds.x + bounds.width, viewport.width);
  assert.equal(bounds.height, viewport.height);
  for (const format of ['YAML', 'JSON']) {
    await dialog.getByRole('button', { name: format, exact: true }).click();
    const preview = await dialog.getByRole('textbox', { name: '文件预览' }).inputValue();
    const downloading = page.waitForEvent('download');
    await dialog.getByRole('button', { name: `下载 ${format} 示例` }).click();
    const file = await downloading;
    assert.equal(file.suggestedFilename(), `returns-qa.${format.toLowerCase()}`);
    assert.equal(await readFile(await file.path(), 'utf8'), preview);
  }
  await page.evaluate(() => {
    window.dshDesktop = { fileActions: { save: async ({ url, name, mediaType, mode }) => {
      window.saved = { name, mediaType, mode, text: await (await fetch(url)).text() };
      return { status: 'cancelled' };
    } } };
  });
  await dialog.getByRole('button', { name: '下载 JSON 示例' }).click();
  await page.waitForFunction(() => Boolean(window.saved));
  assert.deepEqual(await page.evaluate(() => window.saved), {
    name: 'returns-qa.json', mediaType: 'application/json', mode: 'saveAs',
    text: await dialog.getByRole('textbox', { name: '文件预览' }).inputValue(),
  });
  assert.equal(await dialog.getByRole('alert').count(), 0);
  await page.setViewportSize({ width: 390, height: 600 });
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
  const body = dialog.locator('.ak-observe-drawer-body');
  assert.ok(await body.evaluate(el => el.scrollHeight > el.clientHeight));
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
});
