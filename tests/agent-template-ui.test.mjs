import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentForm } from '../src/client/pages/agent-form.mjs';
import { createPlatformResourcePicker } from '../src/client/pages/platform-resource-picker.mjs';
import { seed as exampleCatalog } from '../packages/expert-catalog/test/fixture.mjs';
import { createExpertCatalog } from '../packages/expert-catalog/src/catalog.mjs';
import { createExpertCatalogPage } from '../packages/expert-catalog/src/client.mjs';
const walk = node => node && typeof node === 'object' ? [node, ...node.children.flatMap(walk)] : [];
function mountTemplatePage(create, props, runEffects = false) {
  const states = [], effects = []; let cursor = 0, mounted = false;
  const useState = initial => { const index = cursor++; if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial; return [states[index], value => { states[index] = typeof value === 'function' ? value(states[index]) : value; }]; };
  const h = (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity).filter(item => item !== null && item !== undefined && item !== false) });
  const useEffect = effect => { if (!mounted && runEffects) effects.push(effect); };
  const Form = create({ createElement: h, useState, useEffect, useRef: initial => useState({ current: initial })[0], Fragment: 'fragment' });
  return () => { cursor = 0; const tree = walk(Form(props)); mounted = true; effects.splice(0).forEach(effect => effect()); return tree; };
}
function formHarness(props = {}, hostRemote = {}, actions = {}) {
  const render = mountTemplatePage(React => createAgentForm({ ui: { React, BRAND: {}, ALLOWED_RUNTIME_TYPES: ['dsh-native', 'harness', 'codex'], RUNTIME_LABELS: {}, buttonStyle: () => ({}), inputStyle: () => ({}), SectionHeading: 'heading', PlatformResourcePicker: 'platform', Pill: 'pill' }, hostRemote, actions }), props, hostRemote.resources);
  const chooseResearch = () => render().find(node => node.type === 'button' && JSON.stringify(node.children).includes('研究助手')).props.onClick();
  const prompt = () => render().find(node => node.type === 'textarea' && node.props.placeholder === '描述 Agent 的身份、边界和回答方式');
  return { chooseResearch, prompt, render };
}

test('choosing an expert example preserves model setup and stages only the final example for this chat', async () => {
  const catalog = createExpertCatalog(exampleCatalog).list(), [item] = catalog.items;
  const [first, second] = item.examples, requests = [], opened = [];
  const agent = { metadata: { id: 'saved' } };
  const render = mountTemplatePage(React => createExpertCatalogPage(React, {
    initialCatalog: catalog, artwork: {}, onSummoned: (expert, prompt) => opened.push([expert, prompt]),
    remote: { async summonTemplate(request) {
      requests.push(request);
      return request.bindings.modelId ? { status: 'created', agent } : { status: 'needs-input',
        plan: { models: [{ id: 'selected', name: 'Test' }], catalogs: {}, missing: [{ kind: 'model' }] } };
    } },
  }), { inline: true });
  const button = name => render().find(node => node.type === 'button' && walk(node).some(child => child.children.includes(name))).props;
  render().find(node => node.props['aria-label'] === '查看' + item.name).props.onClick();
  await button(first).onClick();
  assert.equal(button('确认召唤').disabled, true);
  render().find(node => node.type === 'select').props.onChange({ target: { value: 'selected' } });
  await button(second).onClick();
  assert.equal(button('确认召唤').disabled, false);
  await button('确认召唤').onClick();
  assert.equal(requests.length, 2);
  assert.ok(requests.every(request => !request.task));
  assert.deepEqual(opened, [[agent, second]]);
});

test('manual configuration treats templates as an optional collapsed section', () => {
  const nodes = formHarness().render();
  const templates = nodes.find(node => node.type === 'details');
  assert.ok(templates);
  assert.equal(Boolean(templates.props.open), false);
  assert.ok(walk(templates).some(node => node.type === 'summary' && node.children.includes('使用提示词模板（可选）')));
  assert.ok(nodes.some(node => node.type === 'heading' && node.props.title === '手动配置 Agent'));
});

test('a platform catalog failure keeps the saved binding visible and retries only that catalog', async () => {
  const bound = { config: { binding: { resource: { kind: 'knowledge-base', id: 'kb-saved', name: '工单知识库' } } } };
  const requests = [], state = [], effects = [];
  let cursor = 0, mounted = false, knowledgeAvailable = false;
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity) }),
    useState(initial) {
      const index = cursor++;
      state[index] ??= initial;
      return [state[index], update => { state[index] = update(state[index]); }];
    },
    useRef: initial => React.useState({ current: initial })[0],
    useEffect: callback => { if (!mounted) effects.push(callback); },
  };
  const Picker = createPlatformResourcePicker({ ui: { React }, window: new EventTarget(), hostRemote: {
    async platformResources(kind) {
      requests.push(kind);
      if (kind === 'knowledge-base' && !knowledgeAvailable) throw new Error('知识库读取失败');
      return { connectionRef: 'agentengine-server', items: kind === 'knowledge-base' ? [{ id: 'kb-saved', name: '工单知识库' }] : [] };
    },
  } });
  const render = () => { cursor = 0; return walk(Picker({ value: [bound], onChange: () => assert.fail('Reading must not modify bindings') })); };
  render();
  mounted = true;
  const cleanup = effects[0]();
  try {
    await Promise.resolve();
    const nodes = render();
    const select = (nodes, label) => nodes.find(node => node.type === 'select' && node.props['aria-label'] === label);
    const knowledge = select(nodes, '知识库');
    assert.equal(knowledge.props.disabled, true);
    assert.equal(knowledge.props.value, 'kb-saved');
    assert.ok(walk(knowledge).some(node => node.type === 'option' && node.children.includes('工单知识库（已绑定）')));
    assert.equal(select(nodes, '记忆库').props.disabled, false);
    assert.equal(select(nodes, 'Skill Center').props.disabled, false);
    knowledgeAvailable = true;
    nodes.find(node => node.props['aria-label'] === '重试读取知识库').props.onClick();
    await Promise.resolve();
    const recovered = select(render(), '知识库');
    assert.equal(recovered.props.disabled, false);
    assert.equal(recovered.props.value, 'kb-saved');
    assert.deepEqual(requests, ['knowledge-base', 'memory-instance', 'skill-space', 'knowledge-base']);
  } finally { cleanup(); }
});

test('editing and saving an Agent can remove an MCP absent from its catalog', async () => {
  const deleted = 'mcp-local-0000000000000001', active = 'mcp-local-0000000000000002';
  const binding = { resourceId: active, region: 'test-region' };
  const initialAgent = { source: 'local-studio', metadata: { id: 'ar-local-agent', name: 'Agent', revision: 3 },
    spec: { runtime: { type: 'dsh-native' }, bindings: { modelProfileId: 'model', mcpServers: [binding, { resourceId: deleted }] } } };
  const saved = [];
  const form = formHarness({ initialAgent, onCreated() {} }, {
    resources: async query => ({ items: (query.kind ?? query) === 'model' ? [{ resourceId: 'model' }] : query.kind === 'mcp' ? [{ resourceId: active }] : [] }),
    updateAgent: async (id, spec, revision) => { saved.push({ id, spec, revision }); return { metadata: { id, revision: revision + 1 } }; },
  });
  const step = label => form.render().find(node => node.props.className === 'af-step' && node.children.includes(label));
  step('绑定能力').props.onClick();
  await new Promise(resolve => setImmediate(resolve));
  const unavailable = form.render().find(node => node.props.title === '当前目录未返回此资源，可取消绑定');
  assert.ok(walk(unavailable).some(node => node.type === 'strong' && node.children.includes(deleted)));
  const checkbox = walk(unavailable).find(node => node.type === 'input');
  assert.equal(checkbox.props.checked, true);
  assert.equal(checkbox.props.disabled, false);
  checkbox.props.onChange({ target: { checked: false } });
  step('策略与确认').props.onClick();
  await form.render().find(node => node.type === 'button' && node.children.includes('保存 Agent')).props.onClick();
  assert.deepEqual(saved[0].spec.bindings.mcpServers, [binding]);
  assert.equal(saved[0].revision, 3);
});

test('the final local edit step can request delivery of the exact saved revision', async () => {
  const initialAgent = { source: 'local-studio', metadata: { id: 'ar-local-agent', name: 'Agent', revision: 3, local: true },
    spec: { runtime: { type: 'dsh-native' }, bindings: { modelProfileId: 'model' } } };
  const delivered = [], updated = [];
  let response = { metadata: { id: initialAgent.metadata.id } };
  const form = formHarness({ initialAgent, onCreated: () => assert.fail('Expected delivery callback'), onReload() {},
    onSavedForDelivery: agent => delivered.push(agent) }, {
    resources: async query => ({ items: (query.kind ?? query) === 'model' ? [{ resourceId: 'model' }] : [] }),
    updateAgent: async (id, spec, revision) => { updated.push({ id, revision }); return response; },
  });
  const button = label => form.render().find(node => node.type === 'button' && node.children.includes(label));
  assert.equal(button('保存并部署'), undefined);
  button('策略与确认').props.onClick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(button('保存并部署').props.disabled, false);
  assert.ok(button('保存 Agent'));
  await button('保存并部署').props.onClick();
  assert.deepEqual(delivered, []);
  assert.ok(button('读取最新版本'));

  response = { metadata: { id: initialAgent.metadata.id, name: 'Saved Agent', revision: 4 } };
  await button('保存并部署').props.onClick();
  assert.deepEqual(updated, Array.from({ length: 2 }, () => ({ id: initialAgent.metadata.id, revision: 3 })));
  assert.deepEqual(delivered, [{ id: initialAgent.metadata.id, name: 'Saved Agent', revision: 4, source: 'local-studio' }]);
});

test('manual form places the back link above the heading without changing navigation', () => {
  let returned = false;
  const nodes = formHarness({ onBack: () => { returned = true; } }).render();
  const header = nodes.find(node => node.props.className === 'af-page-heading');
  const back = nodes.find(node => node.props['aria-label'] === '返回 Agents');
  assert.ok(back.children.includes('‹ 智能体'));
  assert.equal(header.children[0].props.title, '手动配置 Agent');
  assert.ok(nodes.indexOf(back) < nodes.indexOf(header));
  back.props.onClick();
  assert.equal(returned, true);
});

test('both Agent editors confirm discard, preserve refused edits and skip untouched or reverted changes', async () => {
  for (const layout of ['workbench', undefined]) {
    let exits = 0, allow = false;
    const prompts = [];
    const form = formHarness({ layout, onBack: () => exits++ }, {
      resources: async query => ({ items: (query.kind ?? query) === 'model' ? [{ resourceId: 'default' }] : [] }),
    }, { confirm: async request => { prompts.push(request); return allow; } });
    const back = () => form.render().find(node => node.props['aria-label'] === '返回 Agents').props.onClick();
    const cancel = () => form.render().find(node => node.children.includes('取消')).props.onClick();
    form.render();
    await new Promise(resolve => setImmediate(resolve));
    await back();
    assert.equal(exits, 1);
    form.prompt().props.onChange({ target: { value: 'private draft' } });
    await cancel();
    assert.equal(exits, 1);
    assert.equal(form.prompt().props.value, 'private draft');
    assert.equal(prompts.length, 1);
    assert.doesNotMatch(JSON.stringify(prompts), /private draft/);
    form.prompt().props.onChange({ target: { value: '' } });
    await cancel();
    assert.equal(exits, 2);
    assert.equal(prompts.length, 1);
    form.chooseResearch();
    allow = true;
    await back();
    assert.equal(exits, 3);
    assert.equal(prompts.length, 2);
  }
});

test('agent editor protects a changed binding when reloading a conflicting revision', async () => {
  const initialAgent = { source: 'local-studio', metadata: { id: 'ar-local-agent', name: 'Agent', revision: 1 },
    spec: { instructions: { system: '请回答用户的问题' }, runtime: { type: 'dsh-native' }, bindings: { modelProfileId: 'one' } } };
  let allow = false, reloads = 0, saves = 0;
  const form = formHarness({ layout: 'workbench', initialAgent, onReload() { reloads++; } }, {
    resources: async query => ({ items: (query.kind ?? query) === 'model' ? ['one', 'two', 'three'].map(id => ({
      resourceId: id, name: '同名模型', contract: { connectionName: id === 'one' ? '连接 A' : '连接 B' },
    })) : [] }),
    updateAgent: async (_id, spec) => {
      saves++;
      assert.equal(spec.bindings.modelProfileId, 'two');
      throw Object.assign(new Error('conflict'), { code: 'AGENT_EXPECTED_REVISION_CONFLICT' });
    },
  }, { confirm: async () => allow });
  const picker = () => form.render().find(node => node.props['aria-label'] === '默认模型');
  const button = label => form.render().find(node => node.children.includes(label));
  form.render();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(walk(picker()).filter(item => item.type === 'option' && item.props.value).map(item => item.children[0]),
    ['同名模型 · 连接 A']);
  form.render().find(node => node.props['aria-label'] === '模型来源').props.onChange({ target: { value: '连接 B' } });
  assert.deepEqual(walk(picker()).filter(item => item.type === 'option' && item.props.value).map(item => item.children[0]),
    ['同名模型 · 连接 B · two', '同名模型 · 连接 B · three']);
  picker().props.onChange({ target: { value: 'two' } });
  await button('确定').props.onClick();
  assert.equal(saves, 1);
  await button('读取最新版本').props.onClick();
  assert.equal(reloads, 0);
  assert.equal(picker().props.value, 'two');
  allow = true;
  await button('读取最新版本').props.onClick();
  assert.equal(reloads, 1);
});

test('template form rejects reserved local and cloud IDs before advancing and permits a blank ID', () => {
  const form = formHarness({ creationSeed: { name: '我的模板' } });
  const id = () => form.render().find(node => node.props.placeholder === '留空自动生成');
  const canContinue = () => !form.render().find(node => node.children.includes('下一步')).props.disabled;
  for (const value of [' ar-local-0123456789ABCDEF ', 'ar-20250101000000-1234abcd', 'bad\u0001id']) {
    id().props.onChange({ target: { value } });
    assert.equal(id().props['aria-invalid'], true);
    assert.equal(canContinue(), false);
  }
  for (const value of ['my-first-agent', '']) {
    id().props.onChange({ target: { value } });
    assert.equal(canContinue(), true);
  }
});

test('research template fills an actual research Prompt', () => {
  const form = formHarness(); form.chooseResearch();
  assert.match(form.prompt().props.value, /研究助手/);
  assert.match(form.prompt().props.value, /来源/);
});

test('runtime radios skip the unavailable StarOrigin Harness with arrow keys and cannot select it', () => {
  const form = formHarness();
  const radios = form.render().filter(node => node.props.role === 'radio');
  const native = radios.find(node => node.props['data-runtime'] === 'dsh-native');
  const harness = radios.find(node => node.props['data-runtime'] === 'harness');
  assert.equal(harness.props.disabled, true);
  assert.equal(harness.props.title, '在插件页安装并启用 StarOrigin Harness');
  assert.match(JSON.stringify(harness.children), /未启用/);
  harness.props.onClick();
  assert.equal(form.render().find(node => node.props['data-runtime'] === 'dsh-native').props['aria-checked'], true);
  let focused = false;
  native.props.onKeyDown({ key: 'ArrowRight', preventDefault() {}, currentTarget: { parentElement: { querySelectorAll: () => [{ disabled: false, focus() {} }, { disabled: true }, { disabled: false, focus() { focused = true; } }] } } });
  assert.equal(form.render().find(node => node.props['data-runtime'] === 'codex').props['aria-checked'], true);
  assert.equal(focused, true);
});

test('cloud editing retains the selected server runtime and disables every runtime card', () => {
  const form = formHarness({ initialAgent: { metadata: { id: 'cloud-a' }, source: 'agentengine-server', spec: { runtime: { type: 'langgraph' } } }, onSavedForDelivery: () => assert.fail('Cloud edit cannot request delivery') });
  const nodes = form.render();
  assert.equal(nodes.find(node => node.props['data-runtime'] === 'langgraph').props['aria-checked'], true);
  assert.ok(nodes.filter(node => node.props.role === 'radio').every(node => node.props.disabled));
  nodes.find(node => node.type === 'button' && node.children.includes('策略与确认')).props.onClick();
  const final = form.render();
  assert.ok(final.some(node => node.type === 'button' && node.children.includes('保存 Agent')));
  assert.ok(!final.some(node => node.type === 'button' && node.children.includes('保存并部署')));
});

test('switching a template preserves a user-written Prompt', () => {
  const form = formHarness(); form.prompt().props.onChange({ target: { value: 'CUSTOM-PERSONA' } });
  form.chooseResearch(); assert.equal(form.prompt().props.value, 'CUSTOM-PERSONA');
});

test('catalog creation seeds the ordinary create form without turning it into an edit', () => {
  const draft = createExpertCatalog(exampleCatalog).prepare('knowledge-assistant');
  draft.spec.instructions.task = 'Reusable task method';
  const form = formHarness({ creationSeed: draft }), nodes = form.render();
  assert.ok(nodes.some(node => node.type === 'heading' && node.props.title === '配置你的专家'));
  assert.ok(nodes.some(node => node.type === 'input' && node.props.value === draft.name));
  assert.ok(nodes.some(node => ['input', 'textarea'].includes(node.type) && node.props.value === draft.description));
  assert.ok(nodes.some(node => node.type === 'textarea' && node.props.value === 'Reusable task method'));
  assert.equal(form.prompt().props.value, draft.spec.instructions.system);
  assert.ok(!nodes.some(node => node.type === 'details'));
  form.prompt().props.onChange({ target: { value: 'My custom role' } });
  assert.equal(form.prompt().props.value, 'My custom role');
  assert.notEqual(draft.spec.instructions.system, 'My custom role');
});

test('the workbench cloud editor saves the same Agent without inventing a prompt or creating a local draft', async () => {
  const id = 'ar-cloud-edit', writes = [];
  const form = formHarness({ layout: 'workbench', initialAgent: {
    metadata: { id, name: '托管实例', local: false, revision: 2 }, source: 'agentengine-managed-runtime',
    spec: { runtime: { type: 'dsh-native' }, description: '云端描述', instructions: { system: '' } },
  } }, {
    updateAgent: async (cloudId, spec) => { writes.push([cloudId, spec.instructions.system]); return { metadata: { id, revision: 3 } }; },
    quickAuthorAgent: () => assert.fail('editing an existing cloud Agent must not create a draft'),
  });
  const nodes = form.render();
  assert.ok(nodes.some(node => node.props.className?.includes('ak-agent-form-workbench')));
  assert.ok(!nodes.some(node => node.type === 'button' && node.children.includes('保存并发布')));
  const save = nodes.find(node => node.type === 'button' && node.children.includes('保存云端配置'));
  assert.ok(save);
  assert.equal(Boolean(save.props.disabled), false);
  await save.props.onClick();
  assert.deepEqual(writes, [[id, '']]);
});
