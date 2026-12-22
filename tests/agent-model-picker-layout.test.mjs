import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { browserExecutable } from './fixtures/browser-executable.mjs';
import forms from '../src/client/styles/forms.css.mjs';
import agentForm from '../src/client/styles/agent-form.css.mjs';
import agentTheme from '../src/client/styles/agent-theme.css.mjs';

test('model binding stays inside the Agent form beside the conversation sidebar', async t => {
  const bundle = await build({ stdin: { resolveDir: fileURLToPath(new URL('..', import.meta.url)), contents: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { createAgentForm } from './src/client/pages/agent-form.mjs';
    const models = [{ resourceId: 'primary', displayName: 'Primary model' },
      { resourceId: 'second', displayName: 'Alternate qualification model' }];
    const Form = createAgentForm({
      ui: { React, BRAND: {}, ALLOWED_RUNTIME_TYPES: ['dsh-native', 'harness'], RUNTIME_LABELS: { harness: 'StarOrigin Harness' },
        SectionHeading: () => null, PlatformResourcePicker: () => null },
      hostRemote: { resources: async query => (query.kind || query) === 'model'
        ? { items: models, defaultModel: 'primary' } : { items: [] } },
    });
    createRoot(document.querySelector('main')).render(React.createElement(Form, {
      layout: 'workbench', allowHarnessRuntime: true,
    }));
  ` }, bundle: true, format: 'iife', write: false, define: { 'process.env.NODE_ENV': '"production"' } });
  const browser = await chromium.launch({ executablePath: browserExecutable() });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<style>body { margin: 0 } main { margin-inline: 304px 24px; overflow: auto; height: 100vh }</style><main></main>');
  await page.addStyleTag({ content: forms + agentForm + agentTheme });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.getByRole('radio', { name: 'StarOrigin Harness' }).click({ timeout: 5000 });
  const picker = page.locator('.af-binding-picker').filter({ hasText: 'Alternate qualification model' });
  const alternate = picker.getByRole('checkbox', { name: 'Alternate qualification model' });
  for (const width of [1024, 1280, 600]) {
    await page.setViewportSize({ width, height: 720 });
    await picker.locator('summary').click({ timeout: 5000 });
    const form = await page.locator('main').boundingBox();
    const menu = await picker.locator('.af-details-body').boundingBox();
    assert.ok(menu && menu.x >= form.x && menu.x + menu.width <= form.x + form.width,
      'the model menu must fit beside the sidebar at ' + width);
    await alternate.check({ timeout: 3000 });
    await alternate.uncheck({ timeout: 3000 });
    await picker.locator('summary').click();
  }
});
