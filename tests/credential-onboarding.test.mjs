import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { createCredentialOnboarding } from '../src/client/pages/credential-onboarding.mjs';
import onboardingStyles from '../src/client/styles/credential-onboarding.css.mjs';

const overview = await readFile(new URL('../src/client/pages/overview.mjs', import.meta.url), 'utf8');
const models = await readFile(new URL('../src/client/pages/models.mjs', import.meta.url), 'utf8');
const onboarding = await readFile(new URL('../src/client/pages/credential-onboarding.mjs', import.meta.url), 'utf8');

function onboardingHarness({ statuses, localStorage = {}, props = {} } = {}) {
  const states = [];
  let cursor = 0;
  let dirty = true;
  let effects = [];
  const listeners = new Map();
  const dispatched = [];
  const window = {
    localStorage,
    addEventListener: (name, fn) => { const set = listeners.get(name) || new Set(); set.add(fn); listeners.set(name, set); },
    removeEventListener: (name, fn) => listeners.get(name)?.delete(fn),
    dispatchEvent: event => { dispatched.push(event.type); for (const fn of listeners.get(event.type) || []) fn(event); return true; },
  };
  const h = (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity).filter(value => value !== null && value !== undefined && value !== false) });
  const useState = initial => {
    const index = cursor++;
    if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial;
    return [states[index], next => { const value = typeof next === 'function' ? next(states[index]) : next; if (!Object.is(value, states[index])) { states[index] = value; dirty = true; } }];
  };
  const useRef = initial => useState(() => ({ current: initial }))[0];
  const useEffect = (effect, deps) => {
    const index = cursor++, previous = states[index];
    if (!previous || !deps || deps.some((value, i) => !Object.is(value, previous.deps?.[i]))) {
      states[index] = { deps, cleanup: previous?.cleanup };
      effects.push(() => { states[index].cleanup?.(); states[index].cleanup = effect(); });
    }
  };
  let statusIndex = 0;
  const hostRemote = { modelCredentialStatus: async () => statuses[Math.min(statusIndex++, statuses.length - 1)] };
  class CustomEvent { constructor(type) { this.type = type; } }
  const { CredentialOnboarding: Component } = createCredentialOnboarding({
    ui: { React: { createElement: h, useState, useEffect, useRef }, Modal: 'Modal', buttonStyle: () => ({ type: 'button' }), BRAND: { danger: 'red', ink: 'black', inkMuted: 'gray', surface: 'white', primaryFill: 'teal' }, StudioMark: 'StudioMark', ModelSettingsSection: 'ModelSettingsSection' }, hostRemote, window, document: undefined,
  });
  let tree;
  const render = () => { cursor = 0; dirty = false; tree = Component(props); for (const effect of effects.splice(0)) effect(); return tree; };
  const settle = async () => { render(); for (let i = 0; i < 20; i += 1) { await Promise.resolve(); if (dirty) render(); } return tree; };
  const modal = () => tree?.type === 'Modal' ? tree : null;
  const footerButtons = () => (modal()?.props.footer?.children || []).filter(node => node?.type === 'button');
  return { settle, modal, footerButtons, window, dispatched, get statusCalls() { return statusIndex; }, render };
}
const settings = (await readFile(new URL('../src/client/dsh/mount.mjs', import.meta.url), 'utf8')) + (await readFile(new URL('../src/client/pages/studio-settings.mjs', import.meta.url), 'utf8')) + (await readFile(new URL('../src/client/components/settings-launcher.mjs', import.meta.url), 'utf8'));
const hostEntry = await readFile(new URL('../src/host/bootstrap.mjs', import.meta.url), 'utf8');

test('first Studio overview checks the redacted Host credential status and offers one guided action', () => {
  assert.match(overview, /modelCredentialStatus\(signal\)/);
  assert.match(overview, /!credential\.configured/);
  assert.match(overview, /配置模型/);
  assert.match(overview, /agentkit-studio:open-settings/);
  assert.doesNotMatch(overview, /localStorage\.setItem\([^\n]*apiKey/i);
});

test('credential guide and model shortcuts open the Studio-owned model settings surface', () => {
  assert.match(settings, /agentkit-studio:open-settings/);
  assert.match(settings, /openSettings\?\.\(\)/);
  assert.match(settings, /settings\.section/);
  assert.match(settings, /id: 'models'/);
  assert.match(settings, /createModelsPage/);
  assert.match(models, /className: 'ak-models'/);
});

test('credential guide is a DSH settings onboarding step with retry and deferred entry', () => {
  assert.match(settings, /openOnboarding\?\.\('agentkit-studio-credential'\)/);
  assert.match(onboarding, /稍后设置/);
  assert.match(onboarding, /重试/);
  assert.match(models, /agentkit-studio:credential-onboarding/);
  assert.match(settings, /settings\.onboarding/);
  assert.match(onboarding, /localStorage/); // 用户确认后记 localStorage 标记，避免重复弹
  assert.match(onboardingStyles, /agentkitCredentialOnboardingIn/);
  assert.match(onboardingStyles, /prefers-reduced-motion/);
});

test('Studio settings exposes the DSH desktop update action', () => {
  assert.match(settings, /dshDesktop\?\.updates/);
  assert.match(settings, /检查更新/);
  assert.match(settings, /bridge\.open\(\)/);
});

test('credential filesystem inspection stays in the Host-only dynamic graph', () => {
  assert.doesNotMatch(hostEntry, /^import .*model-credential-sync/m);
  assert.match(hostEntry, /await import\('\.\.\/model-credential-sync\.mjs'\)/);
});

test('first missing credential opens the guide, existing readiness stays quiet, saved readiness closes it', async () => {
  const missing = onboardingHarness({ statuses: [{ configured: false, source: 'missing' }, { configured: true, source: 'env' }] });
  await missing.settle();
  assert.ok(missing.modal(), 'first missing status should open the guide');
  missing.window.dispatchEvent({ type: 'agentkit-studio:model-credential-changed' });
  await missing.settle();
  assert.equal(missing.modal(), null, 'a save/recheck with a configured credential closes the guide');

  // 本机已有凭证：不自动弹（已配置就能用，不打扰）。
  const ready = onboardingHarness({ statuses: [{ configured: true, source: 'dsh' }] });
  await ready.settle();
  assert.equal(ready.modal(), null, 'an existing credential does not auto-show the guide');

  // 未配置但用户之前已跳过：也不再自动弹。
  const acked = onboardingHarness({ statuses: [{ configured: false }], localStorage: { getItem: () => '1', setItem: () => {} } });
  await acked.settle();
  assert.equal(acked.modal(), null, 'dismissed first-run stays quiet');
});

test('explicit credential deletion clears the deferred-onboarding marker', async () => {
  let marker = '1';
  const storage = { getItem: () => marker, setItem: value => { marker = value; }, removeItem: () => { marker = null; } };
  const ui = onboardingHarness({ statuses: [{ configured: false }], localStorage: storage });
  await ui.settle();
  assert.equal(ui.modal(), null);
  ui.window.dispatchEvent({ type: 'agentkit-studio:model-credential-changed', detail: { configured: false } });
  await ui.settle();
  assert.equal(marker, null);
  assert.ok(ui.modal(), 'the guide reopens after the key was explicitly removed');
});

test('the DSH onboarding coordinator owns completion and model settings navigation', () => {
  assert.match(onboarding, /complete\(\)/);
  assert.match(onboarding, /openSection\('models'\)/);
  assert.match(settings, /id: 'agentkit-studio-credential'/);
});

test('first run shows a simple model form, saves, closes, and can reopen', async () => {
  const actions = [];
  const props = { explicit: true, complete: () => actions.push('complete'), openSection: id => actions.push(id) };
  const ui = onboardingHarness({ statuses: [{ configured: false }], props });
  await ui.settle();
  assert.ok(ui.modal(), 'first run opens the guide');
  const walk = node => node && typeof node === 'object' ? [node, ...(node.children || []).flatMap(walk)] : [];
  // 首屏就是可填的简洁表单（simple），不是先欢迎页再跳复杂表单。
  const model = walk(ui.modal()).find(node => node.type === 'ModelSettingsSection');
  assert.ok(model, 'the simple model form is shown directly');
  assert.equal(model.props.mode, 'model');
  assert.equal(model.props.simple, true);
  assert.deepEqual(actions, [], 'model setup must not prematurely complete onboarding');
  model.props.onSaved();
  await ui.settle();
  assert.equal(ui.modal(), null, 'saving closes the guide');
  assert.deepEqual(actions, ['complete']);

  // DSH unmounts completed steps. The launcher requests a new mounted step.
  const reopened = onboardingHarness({ statuses: [{ configured: true }], props });
  await reopened.settle();
  assert.equal(reopened.modal().props.title, '模型凭证已就绪');
  reopened.footerButtons().find(button => button.children.includes('开始对话')).props.onClick();
  await reopened.settle();
  assert.equal(reopened.modal(), null);
  assert.equal(actions.filter(action => action === 'complete').length, 2);
});

test('explicit onboarding shows a retryable Host error', async () => {
  const ui = onboardingHarness({ statuses: [Promise.reject(new Error('offline'))], props: { explicit: true } });
  await ui.settle();
  assert.ok(ui.modal());
  assert.ok(ui.footerButtons().some(button => button.children.includes('重试')));
  const walk = node => node && typeof node === 'object' ? [node, ...(node.children || []).flatMap(walk)] : [];
  const model = walk(ui.modal()).find(node => node.type === 'ModelSettingsSection');
  assert.equal(model?.props.simple, false, 'Host startup failure keeps the full model card visible');
  assert.match(JSON.stringify(ui.modal()), /正在启动本地服务，请稍候再试（本地服务仍在启动）/);
});

test('a Host reconnect rechecks readiness; transport failure shows a connecting state', async () => {
  const ui = onboardingHarness({ statuses: [Promise.reject(new Error('offline')), { configured: false, source: 'missing' }] });
  await ui.settle();
  assert.ok(ui.modal(), 'transport error opens the guide in the connecting state');
  ui.window.dispatchEvent({ type: 'agentkit-studio:credential-recheck' });
  await ui.settle();
  assert.ok(ui.modal(), 'reconnect recheck can then show the actual missing state');
});

test('the first-run dialog carries its own macOS title-band drag strip', () => {
  // The welcome dialog fills the window below the traffic lights and shows
  // before any Studio chrome page is mounted, so neither DSH's chrome drag rows
  // nor product-document's shell strip exist yet. The dialog must supply the
  // blank band itself, gated to the macOS desktop document.
  assert.match(onboarding, /data-studio-onboarding-drag/);
  assert.match(onboarding, /-webkit-app-region:drag/);
  assert.match(onboarding, /dataset\?\.platform !== 'darwin'/);
  assert.match(onboarding, /left:80px/, 'the strip must clear the traffic lights');
  assert.match(onboarding, /pointer-events:none/, 'the strip must not swallow content clicks');
});
