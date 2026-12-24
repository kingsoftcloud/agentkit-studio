import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { resolveNativeBrowserExecutable } from '@kingsoftcloud/agentkit-harness-node/native/browser-availability';
import { configureUpgradeOnboarding, openOnboardingConnection, verifyDesktopGeneralSettings } from '../scripts/verify-studio-onboarding-ui.mjs';

const executablePath = resolveNativeBrowserExecutable();

test('desktop qualification follows localized Host settings and reads the build alongside the plugin version',
  { skip: executablePath ? false : 'No installed browser executable', timeout: 30000 }, async t => {
    const browser = await chromium.launch({ executablePath, headless: true });
    t.after(() => browser.close());
    const version = '0.3.0-rc.2.20260101.1';
    for (const en of [true, false]) for (const legacy of [true, false]) {
      const page = await browser.newPage();
      page.setDefaultTimeout(3000);
      await page.setContent(`
        <button>Models</button>
        <div role="dialog" aria-label="${en ? 'Settings' : '设置'}">
          <nav>
            <button onclick="general.hidden=false; models.hidden=true">${en ? 'General' : '通用设置'}</button>
            <button onclick="models.hidden=false; general.hidden=true">${en ? 'Models' : '模型'}</button>
            <button onclick="about.hidden=false; general.hidden=true">关于</button>
          </nav>
          <div id="models" hidden>
            ${legacy ? `<button>${en ? 'Edit' : '编辑'} 金山云模型服务</button>` : `
              <button onclick="providers.hidden=false">提供商</button>
              <div id="providers" hidden>
                <button>金山云模型服务</button>
                <button onclick="actions.hidden=false">管理 金山云模型服务</button>
                <div id="actions" hidden><button role="menuitem">编辑提供商</button></div>
              </div>`}
          </div>
          <div id="general" hidden>
            <span>隐私与数据</span>
            <button role="switch" aria-checked="true">下一句提示</button>
            <button role="switch" aria-checked="false">${en ? 'Upload session log when using the official model API' : '在使用官方模型 API 时上传 Session Log'}</button>
            <button role="switch" aria-checked="true">${en ? 'Enable new file preview' : '启用新版文件预览'}</button>
            <div>${en ? 'Current version: ' : '当前版本：'}AgentKit Studio 0.0.36 (${version})</div>
          </div>
          <div class="studio-about" id="about" hidden>
            <header><span>${version}</span></header>
            <section class="studio-version-details"><h3>组件与连接信息</h3><span>${version}</span><span>已连接</span></section>
          </div>
        </div>`);
      await verifyDesktopGeneralSettings(page, version);
      assert.equal(await page.locator('#about').isVisible(), true);
      await page.close();
    }
  });

test('upgrade setup waits for saved settings before choosing the provider form',
  { skip: executablePath ? false : 'No installed browser executable', timeout: 30000 }, async t => {
    const bundle = await build({
      stdin: { resolveDir: fileURLToPath(new URL('..', import.meta.url)), contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { createStudioPrimitives } from './src/client/components/primitives.mjs';
        import { createModelSettingsSection } from './src/client/pages/model-settings.mjs';

        const settings = new Promise(resolve => { window.finishLoading = () => resolve({}); });
        const Model = createModelSettingsSection({
          ui: { React, ...createStudioPrimitives({ React }) },
          hostRemote: { settings: () => settings, modelCatalog: async () => ({items: []}) },
          window, CustomEvent,
        });
        window.mount = preset => {
          const dshModel = { credentialStatus: async () => ({configured: false}) };
          if (preset) dshModel.connectKingsoftPreset = () => {};
          createRoot(document.querySelector('main')).render(
            React.createElement(Model, {mode:'model', simple:true, dshModel}));
        };
      ` },
      bundle: true, format: 'iife', write: false, define: { 'process.env.NODE_ENV': '"production"' },
    });
    const browser = await chromium.launch({ executablePath, headless: true });
    t.after(() => browser.close());
    for (const preset of [true, false]) {
      const page = await browser.newPage();
      page.setDefaultTimeout(5000);
      await page.setContent('<main></main>');
      await page.addScriptTag({ content: bundle.outputFiles[0].text });
      await page.evaluate(preset => window.mount(preset), preset);
      const model = page.locator('[data-onboarding-mode=model]');
      const summary = model.locator('summary', {hasText: '连接'}).first();
      await summary.waitFor();
      await summary.evaluate(el => el.addEventListener('click', () => {
        if (el.closest('fieldset')?.disabled) window.clickedBeforeLoad = true;
      }));
      // Leave the disabled provider card on screen during a slow Host read.
      await page.evaluate(() => { setTimeout(window.finishLoading, 250); });
      await openOnboardingConnection(model);
      assert.equal(await page.evaluate(() => Boolean(window.clickedBeforeLoad)), false);
      const provider = model.getByRole('combobox', {name: '提供商', exact: true});
      await provider.selectOption('custom');
      assert.equal(await provider.inputValue(), 'custom');
      assert.equal(await model.getByLabel('API 地址', {exact: true}).isVisible(), true);
      await page.reload();
      await page.setContent('<main></main>');
      await page.addScriptTag({ content: bundle.outputFiles[0].text });
      await page.evaluate(preset => {
        window.mount(preset);
        window.finishLoading();
      }, preset);
      const guide = page.locator('main');
      await model.getByRole('button', {name: '保存并继续', exact: true}).evaluate(el => {
        el.addEventListener('click', event => {
          event.preventDefault();
          event.stopPropagation();
          document.querySelector('main').hidden = true;
        }, {capture: true});
      });
      assert.equal(await configureUpgradeOnboarding(guide, 'http://127.0.0.1:1234/v1'), true);
      assert.equal(await model.getByLabel('模型名称', {exact: true}).inputValue(), 'upgrade-proof');
      await page.close();
    }
  });
