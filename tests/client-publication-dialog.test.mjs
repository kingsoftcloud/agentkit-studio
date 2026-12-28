import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { resolveNativeBrowserExecutable } from '@kingsoftcloud/agentkit-harness-node/native/browser-availability';
import observability from '../src/client/styles/observability.css.mjs';
import agentForm from '../src/client/styles/agent-form.css.mjs';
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
      const content = await dialog.innerText();
      if (target) {
        assert.match(content, /原地全量更新/);
        assert.match(content, /old/);
        assert.match(content, /new/);
        assert.equal(await dialog.getByLabel('发布前配置对比').count(), 1);
      } else {
        assert.match(content, /服务发布确认：助手/);
        assert.match(content, /部署位置/);
        assert.match(content, /实例资源/);
        assert.match(content, /我已阅读并知晓上述发布影响/);
        assert.doesNotMatch(content, /运行时版本|模型|原地全量更新/);
      }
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

test('the four publication steps fit the panel and drill into the same log on wide and narrow screens (#23959)', {
  skip: executablePath ? false : 'No installed browser executable', timeout: 30000,
}, async t => {
  const bundle = await build({ stdin: { resolveDir: process.cwd(), contents: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { createResourceDialog } from './src/client/components/resource-dialog.mjs';
    import { createAgentPublication } from './src/client/pages/agent-publication.mjs';
    const ui = { React, Pill: 'span', ResourceDialog: createResourceDialog({ React, buttonStyle: () => ({}) }) };
    const record = { id: 'op_release_check', agentId: 'ar-local-test', revision: 2, state: 'running', stage: 'verify',
      deploymentState: 'STARTING', cloudPhase: 'DEPLOYING', createdAt: new Date(Date.now() - 53000).toISOString(),
      stepLabel: '等待实例就绪', checkedAt: new Date().toISOString() };
    const { PublicationPanel } = createAgentPublication({ ui, hostRemote: {
      agentPublications: async () => ({ items: [record], total: 1 })
    } });
    createRoot(document.getElementById('root')).render(React.createElement(PublicationPanel, { agentId: record.agentId }));
  ` }, bundle: true, write: false, format: 'iife', define: { 'process.env.NODE_ENV': '"production"' } });
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.setContent('<main id="root" class="ak-workbench" data-studio-page="agents" style="container: studio-agent-workbench / inline-size"></main>');
  await page.addStyleTag({ content: forms + agentForm + workbench + observability + agentTheme + responsive });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const steps = page.locator('.ak-publication-flow .ak-publication-steps');
  const titles = ['构建镜像', '准备资源', '启动服务', '开通访问'];
  for (const width of [1280, 520, 375]) {
    await page.setViewportSize({ width, height: 800 });
    await steps.getByText('等待实例就绪').waitFor();
    assert.equal(await steps.locator('[data-progress="done"] svg[stroke="currentColor"]').count(), 2);
    const header = page.locator('.ak-publication-flow-card > .af-section-head');
    assert.ok(await header.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    assert.deepEqual(await steps.locator('strong').allTextContents(), titles);
    assert.deepEqual(await steps.locator('li').evaluateAll(nodes => nodes.map(n => n.dataset.progress)),
      ['done', 'done', 'running', 'waiting']);
    assert.ok(await steps.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    const rows = await steps.locator('strong').evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().top));
    if (width > 550) assert.ok(Math.max(...rows) - Math.min(...rows) < 2);
    await page.getByRole('button', { name: '查看日志' }).click();
    const log = page.getByRole('dialog');
    await log.getByRole('heading', { name: '启动服务' }).waitFor();
    assert.deepEqual(await log.locator('.ak-publication-steps strong').allTextContents(), titles);
    const bounds = await log.boundingBox();
    assert.ok(bounds.width >= Math.min(width - 50, 650) && bounds.x + bounds.width <= width + 1);
    assert.ok(await log.locator('.ak-publication-log-grid').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await log.getByRole('button', { name: /开通访问/ }).click();
    await log.getByText('等待本阶段开始').waitFor();
    await page.keyboard.press('Escape');
    await log.waitFor({ state: 'detached' });
  }
});
