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
          comparison: { running: { revision: 1, model: 'old' },
            candidate: { revision: 2, model: 'new', bindings: { skills: input.deploymentId ? ['demo'] : [] } } } });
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
        assert.match(content, /原地更新沿用当前镜像。请确认云端运行镜像支持加载本地技能/);
        assert.match(content, /old/);
        assert.match(content, /new/);
        assert.equal(await dialog.getByLabel('发布前配置对比').count(), 1);
      } else {
        assert.match(content, /服务发布确认：助手/);
        assert.match(content, /部署位置/);
        assert.match(content, /实例资源/);
        assert.match(content, /我已阅读并知晓上述发布影响/);
        assert.doesNotMatch(content, /运行时版本|模型|原地全量更新|加载本地技能/);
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

test('publication IDs open aligned tracks for the selected local log and cloud release (#23959)', {
  skip: executablePath ? false : 'No installed browser executable', timeout: 30000,
}, async t => {
  const bundle = await build({ stdin: { resolveDir: process.cwd(), contents: `
    import React, { createElement as h } from 'react';
    import { createRoot } from 'react-dom/client';
    import { createResourceDialog } from './src/client/components/resource-dialog.mjs';
    import { createAgentPublication } from './src/client/pages/agent-publication.mjs';
    import { createCloudReleaseViews } from './src/client/pages/cloud-release-history.mjs';
    const ui = { React, Pill: 'span', ResourceDialog: createResourceDialog({ React, buttonStyle: () => ({}) }) };
    const record = { id: 'op_earlier', agentId: 'ar-local-test', revision: 2, state: 'succeeded', stage: 'verify',
      createdAt: '2026-12-08T10:00:00Z', confirmedAt: '2026-12-08T10:00:43Z', platformVersionId: 'v2' };
    const release = { AgentId: 'ar-a', ReleaseId: 'pub_earlier', VersionId: 'v2', ReleaseState: 'success' };
    const hostRemote = {
      agentPublications: async () => ({ items: [
        { ...record, id: 'op_latest', revision: 3, confirmedAt: '2026-12-08T10:00:51Z' }, record], total: 2 }),
      cloudReleaseHistory: async (id, page, size) => ({ Page: page, PageSize: size, Total: 1, Items: [release] }),
      cloudReleaseDetail: async () => ({ ...release, Status: 'success', StartedAt: record.createdAt,
        FinishedAt: record.confirmedAt, DurationMs: 43000, Stages: [
          ['构建对象','打包代码为运行镜像'], ['准备资源','分配云端部署资源'],
          ['启动服务','启动容器并注入配置'], ['开通访问','切换流量并对外可用']
        ].map(([Title, Description]) => ({ Title, Description, Status: 'succeeded',
          SubSteps: [{ Title: Title + '子步骤', Status: 'succeeded' }] })) }),
    };
    const { PublicationPanel } = createAgentPublication({ ui, hostRemote });
    const { ReleaseHistory } = createCloudReleaseViews({ ui, hostRemote, window });
    function Cloud() {
      const [selected, onSelect] = React.useState(null);
      return h(ReleaseHistory, { agentId: release.AgentId, selected, onSelect });
    }
    createRoot(document.getElementById('root')).render(h(React.Fragment, null,
      h(PublicationPanel, { agentId: record.agentId }), h(Cloud)));
  ` }, bundle: true, write: false, format: 'iife', define: { 'process.env.NODE_ENV': '"production"' } });
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  await page.setContent('<main data-studio-page="agents" data-studio-shell-main><section id="root" class="ak-workbench" style="container: studio-agent-workbench / inline-size"></section></main>');
  await page.addStyleTag({ content: forms + agentForm + workbench + observability + agentTheme + responsive });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const check = async track => {
    const metrics = await track.locator('.ak-release-stage').evaluateAll(stages => stages.map(stage => {
      const rect = selector => stage.querySelector(selector).getBoundingClientRect();
      const marker = rect('.ak-release-marker'), title = rect('strong'), caption = rect('.ak-release-caption');
      return { top: marker.y, center: marker.y + marker.height / 2 - title.y - title.height / 2,
        gap: title.x - marker.right, indent: title.x - caption.x, caption: caption.width, size: marker.width,
        overflow: stage.scrollWidth - stage.clientWidth };
    }));
    assert.equal(metrics.length, 4);
    assert.ok(await track.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    for (const row of metrics) {
      assert.equal(row.size, 32);
      assert.ok(Math.abs(row.center) <= 1 && row.gap >= 10 && Math.abs(row.indent) <= 1);
      assert.ok(row.caption >= 96 && row.overflow <= 1);
    }
    if (page.viewportSize().width >= 864) assert.equal(new Set(metrics.map(row => row.top)).size, 1);
    else assert.equal(new Set(metrics.map(row => row.top)).size, 4);
  };
  await page.getByRole('button', { name: 'pub_earlier', exact: true }).click();
  const cloud = page.locator('.ak-release-pipeline');
  await cloud.getByText('发布流水线 · 本次已耗时：43s').waitFor();
  await cloud.getByRole('button', { name: /启动服务/ }).click();
  await cloud.getByText('启动服务子步骤').waitFor();
  for (const width of [1280, 864, 520, 375]) {
    await page.setViewportSize({ width, height: 820 });
    await check(cloud.locator('.ak-release-track'));
    await check(page.locator('.ak-publication-flow .ak-release-track'));
    await page.getByText('发布流水线 · 本次已耗时：51s').waitFor();
    await page.getByRole('button', { name: 'op_earlier', exact: true }).click();
    const drawer = page.getByRole('dialog');
    await drawer.getByText('发布流水线 · 本次已耗时：43s').waitFor();
    await check(drawer.locator('.ak-release-track'));
    assert.deepEqual(await drawer.locator('.ak-release-stage strong').allTextContents(),
      await page.locator('.ak-publication-flow .ak-release-stage strong').allTextContents());
    for (const title of ['构建镜像', '准备资源', '启动服务', '开通访问']) {
      await drawer.getByRole('button', { name: new RegExp(title) }).click();
      await drawer.getByRole('heading', { name: title, exact: true }).waitFor();
    }
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'detached' });
  }
});

test('instance headers stay aligned and keep their widths when filtering to an empty table (#23889)', {
  skip: executablePath ? false : 'No installed browser executable', timeout: 30000,
}, async t => {
  const bundle = await build({ stdin: { resolveDir: process.cwd(), contents: `
    import React, { createElement as h } from 'react';
    import { createRoot } from 'react-dom/client';
    import { createCloudReleaseViews } from './src/client/pages/cloud-release-history.mjs';
    const ui = { React, Pill: 'span' };
    const root = createRoot(document.getElementById('root'));
    window.openRelease = version => {
      const release = { AgentId: 'ar-a', ReleaseId: 'pub-a', VersionId: 'rev-a', Status: 'success' };
      const { ReleaseHistory } = createCloudReleaseViews({ ui, window, hostRemote: {
        cloudReleaseDetail: async () => ({ ...release, Stages: [{ Title: '启动服务', Status: 'succeeded' }] }),
        runtimeInstances: async agentId => ({ agentId, records: [{
          name: 'ar-20261201100000-0123456789abcdef-0', Status: 'running', Version: version, CreatedAt: '2026-12-01T10:00:00Z',
        }] }),
      } });
      root.render(h(ReleaseHistory, { agentId: release.AgentId, selected: release, onLogs() {} }));
    };
  ` }, bundle: true, write: false, define: { 'process.env.NODE_ENV': '"production"' } });
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  await page.setContent('<main data-studio-page="agents" data-studio-shell-main><section id="root" class="ak-workbench"></section></main>');
  await page.addStyleTag({ content: forms + agentForm + workbench + observability + agentTheme + responsive });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const table = page.getByRole('table', { name: '实例记录' });
  const headers = () => table.locator('th').evaluateAll(cells => cells.map(cell => {
    const range = document.createRange();
    range.selectNodeContents(cell.querySelector('.ak-agent-column-heading')?.firstChild || cell.firstChild);
    const text = range.getBoundingClientRect();
    return [cell.offsetLeft, cell.offsetWidth, Math.round(text.top + text.height / 2 - cell.getBoundingClientRect().top)];
  }));
  for (const version of ['v42', null]) {
    await page.evaluate(value => window.openRelease(value), version);
    await table.locator('th').nth(version ? 4 : 3).waitFor();
    if (!version) await table.getByText('版本', { exact: true }).waitFor({ state: 'detached' });
    for (const width of [1280, 864, 520, 375]) {
      await page.setViewportSize({ width, height: 820 });
      await table.getByRole('button', { name: '日志' }).waitFor();
      const before = await headers();
      assert.equal(before.length, version ? 5 : 4);
      assert.ok(before.every(col => Math.abs(col[2] - before[0][2]) <= 1), JSON.stringify(before));
      assert.ok(await table.evaluate(el => el.parentElement.getBoundingClientRect().right <= innerWidth
        && Array.from(el.rows[1].cells).every(cell => cell.scrollWidth <= cell.clientWidth + 1)));
      await table.getByLabel('筛选实例状态').selectOption('stopped');
      const clear = table.getByRole('button', { name: '清空筛选' });
      await clear.waitFor();
      assert.ok(await clear.evaluate(button => {
        const bounds = button.getBoundingClientRect();
        const frame = button.closest('.studio-table-scroll').getBoundingClientRect();
        return bounds.left >= frame.left && bounds.right <= frame.right;
      }));
      assert.deepEqual(await headers(), before);
      await clear.click();
      await table.getByRole('button', { name: '日志' }).waitFor();
      assert.deepEqual(await headers(), before);
    }
  }
});
