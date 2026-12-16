import test from 'node:test';
import assert from 'node:assert/strict';
import { createStudioSettingsRows } from '../src/client/pages/studio-settings.mjs';
import { readProductVersions } from '../src/client/state/product-versions.mjs';
function settingsHarness(remote, updates, versions = {}, telemetry) {
  const states = [], effects = [], cleanups = [];
  let cursor = 0, dirty = true, tree;
  const h = (type, props, ...children) => ({ type, props: props || {}, children: children.flat() });
  const useState = initial => {
    const index = cursor++;
    if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial;
    return [states[index], next => { states[index] = typeof next === 'function' ? next(states[index]) : next; dirty = true; }];
  };
  const useRef = initial => useState({ current: initial })[0];
  const useEffect = (callback, deps) => {
    const index = cursor++;
    if (!(index in states) || deps.some((value, i) => value !== states[index][i])) { states[index] = deps; effects.push(callback); }
  };
  const events = [], storage = new Map();
  const window = { dshDesktop: updates || telemetry ? { protocolVersion: 1, updates, telemetry } : undefined,
    localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    dispatchEvent: event => events.push(event) };
  const rows = createStudioSettingsRows({ ui: { React: { createElement: h, useState, useEffect, useRef }, SettingsRow: 'row', buttonStyle: () => ({}) },
    window, hostRemote: remote, versions: readProductVersions(versions), Switch: 'switch' });
  const render = () => {
    cursor = 0;
    dirty = false;
    tree = h('main', {}, rows.StudioPromptPrediction(), rows.StudioVersionDetails(), telemetry && rows.StudioPrivacySettings());
    for (const callback of effects.splice(0)) cleanups.push(callback());
  };
  const settle = async () => { render(); for (let i = 0; i < 12; i++) { await Promise.resolve(); if (dirty) render(); } return tree; };
  const walk = node => node && typeof node === 'object' ? [node, ...(node.children || []).flatMap(walk)] : [];
  return { settle, events, storage, text: () => JSON.stringify(tree), find: predicate => walk(tree).find(predicate),
    updateButton: () => walk(tree).find(node => node.type === 'button' && node.props.onClick?.name === 'checkDesktopUpdate'), dispose: () => cleanups.forEach(cleanup => cleanup?.()) };
}
test('settings show installed desktop identity separately from the plugin and available update', async () => {
  const ui = settingsHarness({ settings: async () => ({}) }, {
    status: async () => ({ phase: 'available', version: '0.2.0-rc.2.20261013.17' }), subscribe: () => () => {},
  }, { version: '0.2.0-rc.2.20261013.16', pluginVersion: '0.0.2', dshVersion: '0.2.0-rc.2' });
  await ui.settle();
  assert.match(ui.text(), /0\.2\.0-rc\.2\.20261013\.16/);
  assert.match(ui.text(), /Studio 插件版本/);
  assert.match(ui.text(), /0\.0\.2/);
  assert.match(ui.text(), /发现 0\.2\.0-rc\.2\.20261013\.17/);
  assert.doesNotMatch(ui.text(), /0\.0\.1/);
});
test('web settings without desktop identity do not guess a desktop build number', async () => {
  const ui = settingsHarness({ settings: async () => ({}) }, undefined, { version: null, pluginVersion: '0.0.2' });
  await ui.settle();
  assert.match(ui.text(), /Web 模式/);
  assert.doesNotMatch(ui.text(), /0\.0\.1/);
});
async function renderSettings(remote) {
  const ui = settingsHarness(remote);
  await ui.settle();
  const details = { open: true };
  ui.find(node => node.type === 'details').props.onToggle({ target: details, currentTarget: details });
  await ui.settle();
  return ui.text();
}
test('general settings preserve prediction preference and do not repeat native version or inactive defaults', async () => {
  let reads = 0;
  const ui = settingsHarness({ settings: async () => { reads++; } },
    { status: async () => ({}), subscribe: () => {}, channels: {} }, { version: 'example-desktop-version' });
  await ui.settle();
  assert.equal(reads, 0);
  assert.doesNotMatch(ui.text(), /example-desktop-version|会话绑定策略|默认执行目标/);
  const prediction = () => ui.find(node => node.type === 'switch' && node.props.label === '下一句提示');
  assert.equal(prediction().props.checked, true);
  prediction().props.onChange(false);
  await ui.settle();
  assert.equal(prediction().props.checked, false);
  assert.equal(ui.storage.get('agentkit-studio.prompt-prediction.enabled'), '0');
  assert.equal(ui.events[0].type, 'agentkit-studio:prompt-prediction-setting');
  assert.deepEqual(ui.events[0].detail, { enabled: false });
});
test('Studio settings report a successful Host RPC as connected', async () => {
  const output = await renderSettings({ settings: async () => ({ defaultProfileId: 'profile-a' }) });
  assert.match(output,/已连接/); assert.doesNotMatch(output,/尚未连接|尚未接入|保持只读|开启结构化/);
});
test('Studio settings show an actual Host error without claiming readiness', async () => {
  const output = await renderSettings({ settings: async () => { throw new Error('E2E Host unreachable'); } });
  assert.match(output,/E2E Host unreachable/); assert.doesNotMatch(output,/已连接/);
});

test('manual update opens native confirmation once and returns from checking after closing it', async () => {
  let listener, opens = 0, off = 0;
  const prompt = Promise.withResolvers();
  const ui = settingsHarness({ settings: async () => ({}) }, {
    status: async () => ({ phase: 'idle' }),
    subscribe: callback => { listener = callback; return () => { off++; }; },
    open: () => { opens++; return prompt.promise; },
  });
  await ui.settle();
  const click = ui.updateButton().props.onClick;
  const pending = click();
  await click();
  await ui.settle();
  assert.equal(opens, 1);
  assert.equal(ui.updateButton().props.disabled, true);
  prompt.resolve();
  await pending;
  await ui.settle();
  assert.equal(ui.updateButton().children[0], '检查更新');
  assert.equal(ui.updateButton().props.disabled, false);
  listener({ phase: 'ready', version: '1.0.1' });
  await ui.settle();
  assert.equal(ui.updateButton().children[0], '安装 1.0.1');
  ui.dispose();
  assert.equal(off, 1);
});

test('live updater state wins over a late initial status response', async () => {
  const initial = Promise.withResolvers();
  let listener;
  const ui = settingsHarness({ settings: async () => ({}) }, {
    status: () => initial.promise, open: async () => {},
    subscribe: callback => { listener = callback; return () => {}; },
  });
  await ui.settle();
  listener({ phase: 'available', version: '1.0.2' });
  initial.resolve({ phase: 'idle' });
  await ui.settle();
  assert.equal(ui.updateButton().children[0], '发现 1.0.2');
  ui.dispose();
});

test('unavailable desktop and failed update remain actionable without exposing native diagnostics', async () => {
  const web = settingsHarness({ settings: async () => ({}) });
  await web.settle();
  assert.equal(web.updateButton(), undefined);
  const ui = settingsHarness({ settings: async () => ({}) }, {
    status: async () => ({ phase: 'idle' }), subscribe: () => () => {},
    open: async () => { throw Error('private native diagnostic'); },
  });
  await ui.settle();
  await ui.updateButton().props.onClick();
  await ui.settle();
  assert.equal(ui.updateButton().children[0], '重试检查更新');
  assert.doesNotMatch(ui.text(), /private native diagnostic/);
  ui.dispose();
});

test('an unconfigured receiver is shown in a collapsed privacy panel with a local sample', async () => {
  const requests = [];
  const ui = settingsHarness({ settings: async () => ({}) }, undefined, {}, {
    status: async () => ({ available: false, endpoint: '', enabled: { basic: false, crash: false, run: false }, queued: 0 }),
    preview: async mode => { requests.push(mode); return 'synthetic sample'; },
  });
  await ui.settle();
  const panel = ui.find(node => node.props['data-studio-privacy']);
  assert.equal(panel?.type, 'details');
  assert.equal(panel.props.open, undefined);
  assert.match(JSON.stringify(panel.children[0]), /接收地址未配置/);
  assert.equal(ui.find(node => node.props['aria-label'] === '基础运营统计' || node.props.label === '基础运营统计'), undefined);
  await ui.find(node => node.type === 'button' && node.children.includes('查看固定样例')).props.onClick();
  await ui.settle();
  assert.deepEqual(requests, ['example']);
  assert.match(ui.text(), /synthetic sample/);
  ui.dispose();
});

test('a fresh profile sees an inline disclosure and can enable a category directly', async () => {
  const updates = [];
  const state = { available: true, endpoint: 'https://example.test/v1/logs', noticePending: true,
    enabled: { basic: false, crash: false, run: false } };
  const ui = settingsHarness({ settings: async () => ({}) }, undefined, {}, {
    status: async () => state,
    set: async (category, enabled) => {
      updates.push([category, enabled]);
      return { ...state, noticePending: false, enabled: { ...state.enabled, [category]: enabled } };
    },
  });
  await ui.settle();
  assert.match(ui.text(), /数据与隐私说明/);
  assert.match(ui.text(), /接收方 https:\/\/example\.test\/v1\/logs/);
  assert.deepEqual(updates, []);
  const basic = () => ui.find(node => node.type === 'switch' && node.props.label === '基础运营统计');
  assert.equal(basic().props.checked, false);
  basic().props.onChange(true);
  await ui.settle();
  assert.deepEqual(updates, [['basic', true]]);
  assert.equal(basic().props.checked, true);
  assert.equal(ui.find(node => node.type === 'switch' && node.props.label === '崩溃统计').props.checked, false);
  ui.dispose();
});
