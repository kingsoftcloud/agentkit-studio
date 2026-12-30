import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentForm } from '../src/client/pages/agent-form.mjs';

// Minimal React double with lazy useState and dependency-tracked useEffect,
// mirroring the harness used by the memory/advanced form tests.
function formHarness(props = {}, options = {}) {
  const states = []; let cursor = 0;
  const useState = initial => {
    const index = cursor++;
    if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial;
    const setter = value => { states[index] = typeof value === 'function' ? value(states[index]) : value; };
    return [states[index], setter];
  };
  const effectState = []; let effectCursor = 0;
  const useEffect = (fn, deps) => {
    const index = effectCursor++;
    const prev = effectState[index]?.deps;
    const changed = !prev || !deps || deps.some((d, i) => !Object.is(d, prev[i]));
    if (changed) { if (effectState[index]?.cleanup) effectState[index].cleanup(); effectState[index] = { deps: deps ? [...deps] : undefined, cleanup: fn() }; }
  };
  const walk = node => node && typeof node === 'object' ? [node, ...node.children.flatMap(walk)] : [];
  const h = (type, p, ...children) => ({ type, props: p || {}, children: children.flat(Infinity).filter(c => c !== null && c !== undefined && c !== false) });
  const ui = { React: { createElement: h, useState, useEffect, Fragment: 'fragment' },
    BRAND: {}, ALLOWED_RUNTIME_TYPES: ['dsh-native', 'harness', 'codex'], RUNTIME_LABELS: {},
    buttonStyle: () => ({}), inputStyle: () => ({}), SectionHeading: 'heading', PlatformResourcePicker: 'platform', Pill: 'pill' };
  const captured = options.captured || {};
  const hostRemote = options.hostRemote || {
    resources: query => Promise.resolve((query.kind ?? query) === 'model' ? { items: [{ resourceId: 'model-1', displayName: 'Model 1' }], defaultModel: 'model-1' } : { items: [] }),
    codexModels: () => Promise.resolve({ items: [{ resourceId: 'model-1', displayName: 'Model 1' }], defaultModel: 'model-1' }),
    updateAgent: async (id, spec, revision, name) => { captured.update = { id, spec, revision, name }; return { metadata: { id, name, revision: (revision || 1) + 1 } }; },
    quickAuthorAgent: async payload => { captured.create = payload; return { metadata: { id: 'ar-local-new', name: payload.name, revision: 1 } }; },
  };
  const Form = createAgentForm({ ui, hostRemote, actions: { confirm: async () => true } });
  const render = () => { cursor = 0; effectCursor = 0; return walk(Form(props)); };
  const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  const find = (tree, predicate) => tree.find(predicate);
  const byText = text => node => node.type === 'button' && node.children.includes(text);
  const promptField = tree => tree.find(node => node.type === 'textarea' && node.props.placeholder === '描述 Agent 的身份、边界和回答方式');
  const descriptionField = tree => tree.find(node => node.type === 'textarea' && node.props.placeholder === '例如：企业知识库问答与资料检索');
  return { render, flush, captured, find, byText, promptField, descriptionField };
}

const localDraft = override => ({
  metadata: { id: 'ar-local-0123456789abcdef', name: '工单助手', revision: 2 },
  source: 'local',
  spec: { runtime: { type: 'codex' }, description: '原有描述',
    instructions: { system: '原有系统提示词' }, bindings: { modelProfileId: 'model-1', plugins: [] } },
  ...override,
});

test('the local workbench edit page requires a non-blank system prompt before saving', async () => {
  const form = formHarness({ layout: 'workbench', initialAgent: localDraft(), onBack: () => {}, onCreated: () => {} });
  let tree = form.render(); await form.flush(); tree = form.render();
  const save = form.find(tree, form.byText('确定'));
  assert.ok(save, 'workbench edit renders a save button');
  // The draft ships with a prompt, so saving starts enabled…
  assert.equal(save.props.disabled, false);
  // …and clearing it must disable the save again.
  form.promptField(tree).props.onChange({ target: { value: '   ' } });
  tree = form.render();
  assert.equal(form.find(tree, form.byText('确定')).props.disabled, true);
  form.promptField(tree).props.onChange({ target: { value: '新的系统提示词' } });
  tree = form.render();
  assert.equal(form.find(tree, form.byText('确定')).props.disabled, false);
  const field = form.promptField(tree);
  assert.equal(field.props.required, true, 'the textarea marks the prompt as required');
});

test('creation keeps requiring the system prompt while cloud editing stays optional', async () => {
  const created = formHarness({ layout: 'workbench', onBack: () => {}, onCreated: () => {} });
  let tree = created.render(); await created.flush(); tree = created.render();
  assert.equal(created.promptField(tree).props.required, true);
  assert.equal(created.find(tree, created.byText('确定')).props.disabled, true);
  const clouded = formHarness({ layout: 'workbench', onBack: () => {}, onCreated: () => {},
    initialAgent: { metadata: { id: 'ar-cloud-1', name: '云端助手', revision: 3 }, source: 'agentengine-managed-runtime',
      spec: { runtime: { type: 'codex' }, description: '', bindings: { plugins: [] } } } });
  let cloudTree = clouded.render(); await clouded.flush(); cloudTree = clouded.render();
  assert.equal(clouded.promptField(cloudTree).props.required, false, 'cloud prompt stays optional');
  assert.equal(clouded.find(cloudTree, clouded.byText('保存云端配置')).props.disabled, false);
});

test('clearing the description on the edit page saves an empty description instead of the creation default', async () => {
  const form = formHarness({ layout: 'workbench', initialAgent: localDraft(), onBack: () => {}, onCreated: () => {} });
  let tree = form.render(); await form.flush(); tree = form.render();
  form.descriptionField(tree).props.onChange({ target: { value: '' } });
  tree = form.render();
  form.find(tree, form.byText('确定')).props.onClick();
  await form.flush();
  assert.ok(form.captured.update, 'the edit was saved');
  assert.equal(form.captured.update.spec.description, '');
  assert.equal(form.captured.update.metadata !== undefined, false);
});

test('creating with a blank description still applies the local-creation default', async () => {
  const form = formHarness({ layout: 'workbench', onBack: () => {}, onCreated: () => {} });
  let tree = form.render(); await form.flush(); tree = form.render();
  form.find(tree, node => node.type === 'input' && node.props.placeholder === '请输入名称，最多 128 个字符')
    .props.onChange({ target: { value: '新助手' } });
  form.promptField(tree).props.onChange({ target: { value: '系统提示词' } });
  tree = form.render();
  form.find(tree, form.byText('确定')).props.onClick();
  await form.flush();
  assert.ok(form.captured.create, 'the create went through');
  assert.equal(form.captured.create.description, '由 AgentKit Studio 本地创建');
});

function editModels(bindings, catalog) {
  const initialAgent = localDraft();
  initialAgent.spec.runtime.type = 'dsh-native';
  initialAgent.spec.bindings = bindings;
  const captured = {};
  const hostRemote = {
    resources: async ({ kind }) => kind === 'model' ? catalog || { defaultModel: 'flash', defaultProfileId: 'primary', items:
      ['primary', 'alternate'].map(id => ({ resourceId: id, name: 'Flash', status: 'configured',
        contract: { provider: 'ksyun', model: 'flash', profileId: id, connectionId: 'key-' + id, connectionName: id } })) } : { items: [] },
    updateAgent: async (id, spec) => { captured.spec = spec; return { metadata: { id } }; },
  };
  const form = formHarness({ layout: 'workbench', initialAgent, onCreated() {} }, { captured, hostRemote });
  return { ...form, field: label => form.render().find(node => node.props['aria-label'] === label),
    button: label => form.find(form.render(), form.byText(label)) };
}

test('editing legacy references restores the bound Starflow connection and can remove a retired alternative', async () => {
  const form = editModels({ modelProfileIds: [{ resourceId: 'alternate' }, { id: 'retired' }, 'primary'] });
  form.render(); await form.flush();
  assert.equal(form.field('模型来源').props.value, '通过星流 API-Key 选择');
  assert.equal(form.field('星流 API-Key').props.value, 'key-alternate');
  assert.equal(form.field('默认模型').props.value, 'alternate');
  assert.ok(form.render().some(node => node.children.some(value => typeof value === 'string' && value.includes('备用模型 retired'))));
  form.button('移除绑定').props.onClick();
  await form.button('确定').props.onClick();
  assert.equal(form.captured.spec.bindings.modelProfileId, 'alternate');
  assert.deepEqual(form.captured.spec.bindings.modelProfileIds, ['alternate', 'primary']);
});

test('a missing primary needs an explicit replacement and is not saved as a hidden alternative', async () => {
  const form = editModels({ modelProfileId: 'retired', modelProfileIds: ['retired', 'alternate'] });
  form.render(); await form.flush();
  assert.equal(form.button('确定').props.disabled, true);
  assert.equal(form.field('模型来源').props.value, '');
  form.field('模型来源').props.onChange({ target: { value: '通过星流 API-Key 选择' } });
  assert.equal(form.field('星流 API-Key').props.value, 'key-primary');
  assert.equal(form.button('确定').props.disabled, false);
  await form.button('确定').props.onClick();
  assert.deepEqual(form.captured.spec.bindings.modelProfileIds, ['primary', 'alternate']);
});

test('a legacy model name restores its configured connection before a same-name row on the default gateway', async () => {
  const form = editModels({ modelProfileId: 'flash' }, { defaultProfileId: 'profile-a', items: [
    { resourceId: 'profile-a', contract: { model: 'other', profileId: 'profile-a', provider: 'ksyun', connectionId: 'A' } },
    { resourceId: 'profile-b', contract: { model: 'flash', profileId: 'profile-b', provider: 'ksyun', connectionId: 'B' } },
    { resourceId: 'flash', contract: { model: 'flash', provider: 'ksyun', connectionId: 'A' } },
  ] });
  form.render(); await form.flush();
  assert.equal(form.field('星流 API-Key').props.value, 'B');
  assert.equal(form.field('默认模型').props.value, 'profile-b');
  await form.button('确定').props.onClick();
  assert.deepEqual(form.captured.spec.bindings.modelProfileIds, ['profile-b']);
});
