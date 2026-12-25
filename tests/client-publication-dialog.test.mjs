import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { resolveNativeBrowserExecutable } from '@kingsoftcloud/agentkit-harness-node/native/browser-availability';
import agentTheme from '../src/client/styles/agent-theme.css.mjs';
import workbench from '../src/client/styles/agent-workbench.css.mjs';
import forms from '../src/client/styles/forms.css.mjs';
import responsive from '../src/client/styles/responsive.css.mjs';

const executablePath = resolveNativeBrowserExecutable();

test('a delayed cloud preview keeps one publication dialog and a stationary confirmation button', {
  skip: executablePath ? false : 'No installed browser executable', timeout: 30000,
}, async t => {
  const bundle = await build({ stdin: { resolveDir: process.cwd(), contents: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { createResourceDialog } from './src/client/components/resource-dialog.mjs';
    import { createAgentPublication } from './src/client/pages/agent-publication.mjs';
    const ui = { React, ResourceDialog: createResourceDialog({ React, buttonStyle: () => ({}) }) };
    const hostRemote = {
      preparePublication: input => new Promise(resolve => {
        window.finishPreview = () => resolve({ ...input, previewId: 'preview', region: 'cn-beijing-6',
          environment: 'pre-online', resources: { cpu: 2, memoryGiB: 4, replicas: 1, storageGiB: 20 },
          comparison: { running: { revision: 1, model: 'old' }, candidate: { revision: 2, model: 'new' } } });
      }),
    };
    const { PublishConfirm } = createAgentPublication({ ui, hostRemote });
    const root = createRoot(document.getElementById('root'));
    window.openPreview = target => root.render(React.createElement(PublishConfirm, {
      key: target || 'new', agentId: 'agent', agentName: '助手', revision: 2, initialTarget: target,
      targets: target ? [{ id: target, cloudAgentId: 'cloud' }] : [], onClose: () => root.render(null),
    }));
  ` }, bundle: true, write: false, define: { 'process.env.NODE_ENV': '"production"' } });
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.setContent('<main id="root" data-studio-page="agents"></main>');
  await page.addStyleTag({ content: forms + workbench + responsive + agentTheme });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const dialog = page.getByRole('dialog');
  const confirm = dialog.getByRole('button', { name: '确认发布' });
  const consent = dialog.getByRole('checkbox');
  const bounds = async () => [await dialog.boundingBox(), await confirm.boundingBox()];
  for (const viewport of [{ width: 1276, height: 816 }, { width: 540, height: 460 }]) {
    await page.setViewportSize(viewport);
    for (const target of [null, 'dep-1']) {
      await page.evaluate(id => window.openPreview(id), target);
      const loading = dialog.getByText('正在核对发布目标…');
      await loading.waitFor();
      assert.ok(await confirm.isDisabled());
      assert.ok(await consent.isDisabled());
      const before = await bounds();
      await dialog.evaluate(el => { window.initialDialog = el; window.finishPreview(); });
      await loading.waitFor({ state: 'hidden' });
      assert.equal(await dialog.count(), 1);
      assert.ok(await dialog.evaluate(el => el === window.initialDialog));
      assert.deepEqual(await bounds(), before);
      assert.ok(await confirm.isDisabled());
      await consent.check();
      assert.ok(await confirm.isEnabled());
      assert.deepEqual(await bounds(), before);
      await dialog.getByRole('button', { name: '取消' }).click();
      await dialog.waitFor({ state: 'detached' });
    }
  }
});
