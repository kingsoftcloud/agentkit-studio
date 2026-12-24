import test from 'node:test';
import assert from 'node:assert/strict';
import { createOnboardingModelForm, placementForCustomError, placementForKsyunError } from '../src/client/pages/onboarding-model-form.mjs';

const walk = node => node && typeof node === 'object' ? [node, ...(node.children || []).flatMap(walk)] : [];
const byText = (view, type, text) => view.nodes().find(node => node.type === type && node.children.includes(text));

function formHarness(dshModel) {
  const states = [];
  const refs = [];
  const effects = [];
  let stateCursor = 0, refCursor = 0, effectCursor = 0, dirty = true, tree;
  const h = (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity).filter(value => value !== null && value !== undefined && value !== false) });
  const useState = initial => {
    const index = stateCursor++;
    if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial;
    return [states[index], next => { const value = typeof next === 'function' ? next(states[index]) : next; if (!Object.is(value, states[index])) { states[index] = value; dirty = true; } }];
  };
  const useRef = initial => {
    const index = refCursor++;
    if (!(index in refs)) refs[index] = { current: initial };
    return refs[index];
  };
  const useEffect = (effect, deps) => {
    const index = effectCursor++, previous = effects[index];
    if (!previous || !deps || deps.some((value, i) => !Object.is(value, previous.deps?.[i]))) {
      effects[index] = { deps, effect, cleanup: previous?.cleanup, pending: true };
    }
  };
  class CustomEvent { constructor(type) { this.type = type; } }
  const dispatched = [];
  const window = { CustomEvent, dispatchEvent: event => { dispatched.push(event.type); return true; } };
  const React = { createElement: h, useState, useEffect, useRef };
  const Component = createOnboardingModelForm({ React, SecretInput: 'SecretInput', window });
  const saved = []; const skipped = []; const opened = [];
  const props = { dshModel, onSaved: () => saved.push(true), onSkip: () => skipped.push(true), onOpenFullSettings: () => opened.push(true) };
  const render = () => {
    stateCursor = 0; refCursor = 0; effectCursor = 0; dirty = false;
    tree = Component(props);
    for (const item of effects) if (item.pending) { item.pending = false; item.cleanup?.(); item.cleanup = item.effect?.(); }
    return tree;
  };
  const settle = async (rounds = 30) => {
    if (!tree || dirty) render();
    for (let i = 0; i < rounds; i += 1) { await Promise.resolve(); if (dirty) render(); }
    if (dirty) render();
    return tree;
  };
  return { settle, nodes: () => walk(tree), saved, skipped, opened, dispatched };
}

test('default tab fetches models, lets the user pick one, and saves the checked selection', async () => {
  const calls = [];
  const dshModel = {
    listKingsoftModels: async key => { calls.push(['list', key]); return { models: [{ id: 'm1', name: 'Model One' }, { id: 'm2', name: 'Model Two' }], preferredId: 'm1' }; },
    connectKingsoftPreset: async (key, modelId) => { calls.push(['connect', key, modelId]); },
    connectOnboardingCustomProvider: async () => { throw new Error('not used'); },
  };
  const view = formHarness(dshModel);
  await view.settle();
  const key = view.nodes().find(node => node.type === 'SecretInput' && node.props.id === 'ako-ksyun-key');
  assert.equal(key?.props.label, '星流 API-Key');
  key.props.onChange({ target: { value: 'sk-test' } });
  await view.settle();
  await byText(view, 'button', '获取可用模型').props.onClick();
  await view.settle();
  assert.deepEqual(calls[0], ['list', 'sk-test']);
  const select = view.nodes().find(node => node.type === 'select' && node.props['aria-label'] === '选择模型');
  assert.equal(select.props.value, 'm1', 'the preferred model is selected by default');
  assert.deepEqual(select.children.map(option => option.props.value), ['', 'm1', 'm2']);
  select.props.onChange({ target: { value: 'm2' } });
  await view.settle();
  const form = view.nodes().find(node => node.type === 'form');
  form.props.onSubmit({ preventDefault() {} });
  await view.settle();
  assert.deepEqual(calls[1], ['connect', 'sk-test', 'm2']);
  assert.deepEqual(view.saved, [true]);
  assert.deepEqual(view.dispatched, ['agentkit-studio:model-credential-changed']);
  assert.equal(view.nodes().find(node => node.type === 'button' && node.props.type === 'submit').props['data-variant'], 'primary');
});

test('custom tab collects both API fields and multiple model IDs', async () => {
  const calls = [];
  const dshModel = {
    listKingsoftModels: async () => ({ models: [], preferredId: '' }),
    connectKingsoftPreset: async () => { throw new Error('not used'); },
    connectOnboardingCustomProvider: async payload => { calls.push(payload); },
  };
  const view = formHarness(dshModel);
  await view.settle();
  const customTab = view.nodes().find(node => node.props?.role === 'tab' && node.children.includes('自定义'));
  customTab.props.onClick();
  await view.settle();
  const protocolSelect = view.nodes().find(node => node.type === 'select' && node.props['aria-label'] === 'API 协议');
  assert.equal(protocolSelect.props.value, 'openai-chat', 'OpenAI Chat Completions is the default protocol');
  assert.deepEqual(protocolSelect.children.map(option => option.children[0]), ['OpenAI Chat Completions', 'OpenAI Responses', 'Anthropic Messages', 'Gemini API']);
  assert.equal(view.nodes().filter(node => node.props?.['aria-label']?.startsWith('移除模型 ID')).length, 0, 'the only model row has no remove icon');
  const change = (label, value) => {
    const field = view.nodes().find(node => (node.props?.['aria-label'] === label || node.props?.label === label) && typeof node.props.onChange === 'function');
    assert.ok(field, `missing field ${label}`);
    field.props.onChange({ target: { value } });
  };
  change('供应商名称', 'My Gateway');
  change('API 协议', 'openai-chat');
  change('API 地址', 'https://api.example.com/v1');
  change('API Key', 'sk-custom');
  change('模型 ID', 'model-a');
  await view.settle();
  byText(view, 'button', '+ 添加模型').props.onClick();
  await view.settle();
  change('模型 ID 2', 'model-b');
  await view.settle();
  const removeFirst = view.nodes().find(node => node.props?.['aria-label'] === '移除模型 ID 1');
  const removeSecond = view.nodes().find(node => node.props?.['aria-label'] === '移除模型 ID 2');
  assert.deepEqual([removeFirst?.type, removeSecond?.type], ['button', 'button'], 'every row has a delete icon while more than one model ID exists');
  for (const remove of [removeFirst, removeSecond]) {
    assert.equal(remove.children.length, 1, 'the remove control is the KPC2.0 delete glyph, not text');
    assert.equal(remove.children[0].type, 'i');
    assert.match(remove.children[0].props.className, /\bkpc-font\b/);
    assert.match(remove.children[0].props.className, /\bk-icon-delete\b/);
    assert.equal(remove.children[0].props['aria-hidden'], true);
    assert.ok(!remove.children.includes('移除'));
  }
  removeFirst.props.onClick();
  await view.settle();
  const remainingRows = view.nodes().filter(node => node.type === 'input' && node.props?.id?.startsWith('ako-custom-model-'));
  assert.deepEqual(remainingRows.map(node => node.props.value), ['model-b'], 'removing the first row keeps the second value');
  assert.equal(view.nodes().filter(node => node.props?.['aria-label']?.startsWith('移除模型 ID')).length, 0, 'the last remaining row loses its delete icon');
  byText(view, 'button', '+ 添加模型').props.onClick();
  await view.settle();
  change('模型 ID 2', 'model-a');
  await view.settle();
  const labels = view.nodes().filter(node => node.props?.className === 'ako-label').map(node => node.children.join(''));
  assert.deepEqual(labels, ['供应商名称', 'API 协议', 'API 地址', 'API Key', '模型 ID']);
  view.nodes().find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  await view.settle();
  assert.deepEqual(calls, [{ connectionName: 'My Gateway', protocol: 'openai-chat', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-custom', modelIds: ['model-b', 'model-a'] }]);
  assert.deepEqual(view.saved, [true]);
});

test('save shows errors under each invalid field and clears them as the user edits', async () => {
  let connectCalls = 0;
  const dshModel = {
    listKingsoftModels: async () => ({ models: [], preferredId: '' }),
    connectKingsoftPreset: async () => { connectCalls += 1; throw new Error('这个 Key 暂无可用的对话模型'); },
    connectOnboardingCustomProvider: async () => { throw new Error('not used'); },
  };
  const view = formHarness(dshModel);
  await view.settle();
  view.nodes().find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  await view.settle();
  assert.equal(view.nodes().find(node => node.props?.id === 'ako-error-ksyunKey')?.children[0], '请填写星流 API-Key');
  assert.equal(view.nodes().find(node => node.props?.id === 'ako-ksyun-key')?.props['aria-invalid'], 'true');
  assert.equal(connectCalls, 0);
  const customTab = view.nodes().find(node => node.props?.role === 'tab' && node.children.includes('自定义'));
  customTab.props.onClick();
  await view.settle();
  view.nodes().find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  await view.settle();
  const errorForKey = key => view.nodes().find(node => node.props?.id === `ako-error-${key}`);
  const expected = { supplier: '请填写供应商名称', baseUrl: '请填写 API 地址', apiKey: '请填写 API Key', 'models-0': '请填写模型 ID' };
  for (const [key, message] of Object.entries(expected)) {
    assert.equal(errorForKey(key)?.children[0], message, `${key} error is rendered under its field`);
    const wrapper = view.nodes().find(node => node.props?.['data-error-key'] === key);
    assert.ok(walk(wrapper).includes(errorForKey(key)), `${key} error belongs to its field wrapper`);
  }
  assert.equal(view.nodes().find(node => node.props?.id === 'ako-custom-supplier')?.props['aria-invalid'], 'true');
  assert.equal(view.nodes().find(node => node.type === 'SecretInput' && node.props.id === 'ako-custom-key')?.props['aria-invalid'], 'true');
  assert.equal(view.nodes().find(node => node.props?.id === 'ako-custom-model-0')?.props['aria-invalid'], 'true');
  const change = (label, value) => {
    const field = view.nodes().find(node => (node.props?.['aria-label'] === label || node.props?.label === label) && typeof node.props.onChange === 'function');
    field.props.onChange({ target: { value } });
  };
  change('供应商名称', 'ACME');
  await view.settle();
  assert.equal(errorForKey('supplier'), undefined, 'editing a field clears its own error');
  assert.ok(errorForKey('baseUrl'), 'the other field errors remain');
  const key = view.nodes().find(node => node.type === 'SecretInput' && node.props.id === 'ako-ksyun-key');
  assert.equal(key, undefined, 'the inactive key field is not kept in the tree');
});

test('backend errors are mapped to the field that owns them', () => {
  assert.deepEqual(placementForKsyunError('所选模型已不可用，请重新获取可用模型'), { field: 'ksyunModel' });
  assert.deepEqual(placementForKsyunError('这个 Key 暂无可用的对话模型'), { field: 'ksyunKey' });
  assert.deepEqual(placementForCustomError('请填写 API Key'), { field: 'apiKey' });
  assert.deepEqual(placementForCustomError('没有读取到可用模型，请检查 API 地址或账号权限'), { field: 'baseUrl' });
  assert.deepEqual(placementForCustomError('模型设置已变化，请重新打开完整模型设置'), { general: '模型设置已变化，请重新打开完整模型设置' });
});

test('a failed save keeps the form open with the bridge error', async () => {
  const dshModel = {
    listKingsoftModels: async () => ({ models: [], preferredId: '' }),
    connectKingsoftPreset: async () => { throw new Error('所选模型已不可用，请重新获取可用模型'); },
    connectOnboardingCustomProvider: async () => { throw new Error('not used'); },
  };
  const view = formHarness(dshModel);
  await view.settle();
  const key = view.nodes().find(node => node.type === 'SecretInput' && node.props.id === 'ako-ksyun-key');
  key.props.onChange({ target: { value: 'sk-test' } });
  await view.settle();
  view.nodes().find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  await view.settle();
  assert.equal(view.nodes().find(node => node.props?.id === 'ako-error-ksyunModel')?.children[0], '所选模型已不可用，请重新获取可用模型');
  assert.equal(view.nodes().find(node => node.props?.id === 'ako-ksyun-model')?.props['aria-invalid'], 'true');
  assert.deepEqual(view.saved, []);
  assert.deepEqual(view.dispatched, []);
});
