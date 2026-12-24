import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createModelSettingsSection } from '../src/client/pages/model-settings.mjs';
import { KSYUN_API_KEY_URL } from '../src/client/components/external-link.mjs';
import { createStudioPrimitives } from '../src/client/components/primitives.mjs';

const settings = await readFile(new URL('../src/client/pages/model-settings.mjs', import.meta.url), 'utf8');
const verification = await readFile(new URL('../scripts/verify-studio-onboarding-ui.mjs', import.meta.url), 'utf8');
const onboardingForm = await readFile(new URL('../src/client/pages/onboarding-model-form.mjs', import.meta.url), 'utf8');
const walk = node => node && typeof node === 'object' ? [node, ...(node.children || []).flatMap(walk)] : [];

function modelSettingsHarness() {
  const states = [], effects = [];
  let cursor = 0, dirty = true, tree;
  const h = (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity).filter(value => value !== null && value !== undefined && value !== false) });
  const useState = initial => {
    const index = cursor++;
    if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial;
    return [states[index], next => { const value = typeof next === 'function' ? next(states[index]) : next; if (!Object.is(value, states[index])) { states[index] = value; dirty = true; } }];
  };
  const useEffect = (effect, deps) => {
    const index = cursor++, previous = states[index];
    if (!previous || !deps || deps.some((value, i) => !Object.is(value, previous.deps?.[i]))) {
      states[index] = { deps, cleanup: previous?.cleanup };
      effects.push(() => { states[index].cleanup?.(); states[index].cleanup = effect(); });
    }
  };
  const useRef = initial => useState(() => ({ current: initial }))[0];
  const React = { createElement: h, useState, useEffect, useRef };
  const { SecretInput } = createStudioPrimitives({ React });
  let probed = null;
  const hostRemote = {
    settings: async () => ({ modelProfiles: [], cloudAccountConfigured: false, configurationSources: {} }),
    updateSettings: async () => {},
    syncModelCredential: async () => {},
    modelCatalog: async () => ({ items: [] }),
    probeModelEndpoint: async payload => {
      probed = payload;
      return { items: [{ id: 'onboarding-proof', name: 'Onboarding proof', input: ['text'] },
        { id: 'onboarding-proof-secondary', name: 'Onboarding secondary', input: ['text'] }] };
    },
  };
  const dshModel = { describe: async () => ({ namespaces: [] }), credentialStatus: async () => ({ configured: false }), applyProfiles: async () => {} };
  const Component = createModelSettingsSection({
    ui: { React, Pill: 'Pill', SecretInput, buttonStyle: () => ({}), inputStyle: () => ({}), BRAND: {} },
    hostRemote, window: {}, CustomEvent: class {},
  });
  const render = () => { cursor = 0; dirty = false; tree = Component({ dshModel, mode: 'model' }); for (const effect of effects.splice(0)) effect(); };
  const settle = async () => { render(); for (let i = 0; i < 120; i += 1) { await Promise.resolve(); if (dirty) render(); } return tree; };
  return { settle, nodes: () => walk(tree), probe: () => probed, SecretInput };
}

const field = (view, name) => view.nodes().find(node => node?.props?.['aria-label'] === name);

test('the onboarding acceptance script locates controls by their shipped accessible names', async () => {
  const view = modelSettingsHarness();
  await view.settle();
  view.nodes().find(node => node.type === 'select' && node.props['aria-label'] === '提供商').props.onChange({ target: { value: 'custom' } });
  await view.settle();
  const provider = view.nodes().find(node => node.type === 'select' && node.props['aria-label'] === '提供商');
  assert.equal(provider.props.value, 'custom', 'the provider select keeps an explicit 提供商 name');
  assert.equal(field(view, 'API 地址')?.type, 'input', 'the API address input keeps an explicit API 地址 name');
  assert.equal(field(view, '模型名称')?.type, 'input', 'the manual model input keeps the 模型名称 name the old script used');
  const secret = view.nodes().find(node => node.type === view.SecretInput);
  assert.equal(secret.props.label, 'API Key', 'the API Key field carries its label into the secret input');
  secret.props.onChange({ target: { value: 'onboarding-local-fixture' } });
  await view.settle();
  const secretTree = createStudioPrimitives({ React: { createElement: (type, props, ...children) => ({ type, props, children }), useState: initial => [initial, () => {}], useEffect: () => {} } })
    .SecretInput({ label: 'API Key', value: 'fixture' });
  assert.equal(walk(secretTree).find(node => node.type === 'input').props['aria-label'], 'API Key');

  view.nodes().find(node => node.type === 'button' && node.children.includes('读取模型')).props.onClick();
  await view.settle();
  const select = view.nodes().find(node => node.type === 'select' && node.props['aria-label'] === '选择模型');
  assert.ok(select, 'the catalog dropdown must expose the 选择模型 name');
  assert.deepEqual(select.children.map(option => option.props.value), ['onboarding-proof', 'onboarding-proof-secondary', '__custom__']);
  assert.equal(select.props.value, '__custom__', 'an off-catalog model stays on the manual option');
  // Reading the catalog must not rename the manual input: the acceptance
  // script resolves it once through `getByLabel('模型名称', {exact: true})`
  // and reuses that locator after the catalog loads. Keep the accessible name
  // stable and let the placeholder carry the "自定义" wording instead.
  const manualAfterCatalog = field(view, '模型名称');
  assert.equal(manualAfterCatalog?.type, 'input', 'the manual input keeps the 模型名称 name after the catalog is read');
  assert.equal(view.nodes().some(node => node.props?.['aria-label'] === '自定义模型名称'), false, 'the accessible name never switches to 自定义模型名称');
  assert.match(manualAfterCatalog.props.placeholder, /自定义/, 'the custom wording lives in the placeholder');
  assert.ok(view.nodes().some(node => node.props?.className === 'ms-label' && node.children.includes('模型名称')),
    'the compact form keeps the model field visibly labeled');
  assert.equal(view.probe().apiKey, 'onboarding-local-fixture', 'reading the catalog probes the entered endpoint with the unsaved key');
  assert.ok(view.probe().modelName, 'the probe carries the current model name');

  select.props.onChange({ target: { value: 'onboarding-proof' } });
  await view.settle();
  const selected = view.nodes().find(node => node.type === 'select' && node.props['aria-label'] === '选择模型');
  assert.equal(selected.props.value, 'onboarding-proof', 'choosing a catalog model writes the value into the model field');
  assert.equal(field(view, '模型名称'), undefined, 'the manual input is replaced once a catalog model is selected');
  assert.ok(view.nodes().some(node => node.type === 'strong' && node.children.includes('onboarding-proof')), 'the profile card reflects the selected model');
});

test('the acceptance script drives the shipped Figma onboarding card and asserts its real constraints', () => {
  for (const locator of [
    "getByRole('tab',{name:'自定义'",
    "getByLabel('星流 API-Key'",
    "getByRole('button',{name:'获取可用模型'",
    "getByRole('combobox',{name:'选择模型'",
    "getByLabel('供应商名称'",
    "getByLabel('API 协议'",
    "getByLabel('API 地址'",
    "getByLabel('API Key'",
    "getByLabel('模型 ID'",
    "getByRole('button',{name:'+ 添加模型'",
    "getByRole('button',{name:'保存并检查'",
  ]) assert.ok(verification.includes(locator), `the acceptance script must keep using ${locator}`);
  assert.match(verification, /const customTab = model\.getByRole\('tab'/, 'the new guide opens through its custom tab');
  assert.match(verification, /const ready = model\.getByRole\('button'/, 'the helper keeps its legacy upgrade-form fallback');
  assert.match(verification, /请填写星流 API-Key/, 'empty-key validation is asserted');
  assert.ok(verification.includes("toHaveAttribute('href','" + KSYUN_API_KEY_URL + "')"),
    'the installed app check must use the same StarFlow API key route as the onboarding form');
  assert.match(verification, /aria-selected/, 'tab selection is asserted');
  assert.match(verification, /data-error-key/, 'per-field error placement is asserted');
  assert.match(verification, /toBeFocused\(\)/, 'focusing the first invalid field is asserted');
  assert.match(verification, /toBeInViewport\(\)/, 'locating a deeper error field is asserted');
  assert.match(verification, /请填写供应商名称/, 'supplier validation is asserted');
  assert.match(verification, /请填写 API 地址/, 'address validation is asserted');
  assert.match(verification, /请填写模型 ID/, 'per-row model validation is asserted');
  assert.match(verification, /onboarding-proof-secondary/, 'multiple model IDs are asserted');
  assert.match(verification, /\/v1\/models/, 'the custom check must reach the model directory before saving');
  assert.doesNotMatch(onboardingForm, /下载|使用其他提供商|保存并继续/, 'the rendered form keeps only the new Figma controls');
  for (const label of ['星流 API-Key', '选择模型', '供应商名称', 'API 协议', 'API 地址', 'API Key', '模型 ID']) {
    assert.ok(onboardingForm.includes(label), `the new onboarding form must render ${label}`);
  }
  assert.match(onboardingForm, /保存并检查/);
  assert.match(onboardingForm, /OpenAI Chat Completions/);
  assert.match(onboardingForm, /Gemini API/);
  assert.match(onboardingForm, /kpc-font k-icon-delete/);
  assert.match(onboardingForm, /protocol: 'openai-chat'/);
  assert.match(verification, /\[data-desktop-onboarding\]/, 'the official first-use surface stays excluded');
});
