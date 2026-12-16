import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { resolveNativeBrowserExecutable } from '@kingsoftcloud/agentkit-harness-node/native/browser-availability';
import { openOnboardingConnection } from '../scripts/verify-studio-onboarding-ui.mjs';

const executablePath = resolveNativeBrowserExecutable();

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
      await page.close();
    }
  });
