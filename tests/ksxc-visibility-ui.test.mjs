import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentForm } from '../src/client/pages/agent-form.mjs';
import { createRuntimeCatalogPage } from '../src/client/pages/runtime-catalog.mjs';
import { KSXC_CHANGED } from '../src/client/pages/ksxc-settings.mjs';

const h = (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity).filter(item => item !== null && item !== undefined && item !== false) });
const walk = node => node && typeof node === 'object' ? [node, ...(node.children || []).flatMap(walk)] : [];
const flush = async () => { for (let index = 0; index < 20; index++) await Promise.resolve(); };

function hookHarness() {
  const states = [], effects = [], refs = [];
  let stateCursor = 0, effectCursor = 0, refCursor = 0;
  const React = {
    createElement: h,
    Fragment: 'fragment',
    useState(initial) {
      const index = stateCursor++;
      if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial;
      return [states[index], value => { states[index] = typeof value === 'function' ? value(states[index]) : value; }];
    },
    useEffect(fn, deps) {
      const index = effectCursor++;
      const previous = effects[index];
      const changed = !previous || !deps || deps.some((value, position) => !Object.is(value, previous.deps[position]));
      if (changed) {
        previous?.cleanup?.();
        effects[index] = { deps: deps ? [...deps] : undefined, cleanup: fn() };
      }
    },
    useRef(initial) {
      const index = refCursor++;
      if (!(index in refs)) refs[index] = { current: initial };
      return refs[index];
    },
  };
  return { React, begin() { stateCursor = 0; effectCursor = 0; refCursor = 0; } };
}

function formHarness(status, props = {}, platform = {}, models) {
  const hooks = hookHarness();
  const listeners = new Set();
  let currentStatus = status;
  const window = {
    ...platform,
    addEventListener(type, listener) { if (type === KSXC_CHANGED) listeners.add(listener); },
    removeEventListener(type, listener) { listeners.delete(listener); },
  };
  const hostRemote = {
    ksxcStatus: async () => currentStatus,
    ksxcEnvironmentModels: async () => ({ items: [] }),
    ksxcCloudWpsModels: async () => ({ items: [{ resourceId: 'cloud-ksxc' }] }),
    quickAuthorAgent: async ({ spec }) => ({ metadata: { id: 'created-agent' }, spec }),
    ksxcModels: async () => {
      if (!currentStatus.gateway.reachable) throw new Error('gateway offline');
      return models || { items: [{ resourceId: 'model-ksxc', displayName: 'KSXC model' }], defaultModel: 'model-ksxc' };
    },
    resources: async kind => ({ items: kind === 'model' ? [{ resourceId: 'model-native' }] : [] }),
  };
  const Form = createAgentForm({ ui: { React: hooks.React, BRAND: {}, ALLOWED_RUNTIME_TYPES: ['dsh-native', 'ksxc'],
    RUNTIME_LABELS: { ksxc: 'KSXC' }, buttonStyle: () => ({}), inputStyle: () => ({}), SectionHeading: 'heading', PlatformResourcePicker: 'platform' }, hostRemote, window });
  return {
    render() { hooks.begin(); return walk(Form(props)); },
    hostRemote,
    changeGateway(next) { currentStatus = next; assert.ok(listeners.size, 'the form subscribes to reachability changes'); listeners.forEach(listener => listener()); },
    flush,
  };
}

const unavailable = { supported: true, release: { ready: true }, gateway: { reachable: false } };
const available = { supported: true, release: { ready: true }, gateway: { reachable: true } };
const server = { __AGENTKIT_STUDIO__: { controlPlane: 'agentengine-server' } };
const desktop = { ...server, dshDesktop: {} };

test('desktop waits for KSXC access while the Web server can create with environment credentials', async () => {
  const form = formHarness(unavailable, {}, desktop);
  form.render(); await form.flush();
  assert.ok(!form.render().some(node => node.props['data-runtime'] === 'ksxc'));
  form.changeGateway(available); form.render(); await form.flush();
  assert.ok(form.render().some(node => node.props['data-runtime'] === 'ksxc'));
  const web = formHarness(unavailable, { presetRuntime: 'ksxc' }, server);
  web.render(); await web.flush();
  const nodes = web.render();
  assert.equal(nodes.find(node => node.props['data-runtime'] === 'ksxc').props['aria-checked'], true);
  assert.equal(nodes.find(node => node.props['aria-label'] === 'KSXC 认证方式').props.value, 'environment');
});

test('a WPS catalog with several models and no server default enables desktop creation (#23920)', async () => {
  const form = formHarness(available, { layout: 'workbench', presetRuntime: 'ksxc',
    creationSeed: { name: '企业助手', spec: { runtime: { type: 'ksxc' }, instructions: { system: '回答问题' } } },
  }, desktop, { items: [{ resourceId: 'model-a' }, { resourceId: 'model-b' }] });
  form.render();
  await form.flush();
  const nodes = form.render();
  assert.equal(nodes.find(node => node.props['aria-label'] === 'KSXC 认证方式').props.value, 'wps');
  assert.equal(nodes.find(node => node.props['aria-label'] === '默认模型').props.value, 'model-a');
  assert.equal(nodes.find(node => node.type === 'button' && node.children.includes('确定')).props.disabled, false);
});

test('switching WPS scope reads the matching directory and persists only the chosen cloud authorization (#23920)', async () => {
  const form = formHarness({ ...available, release: { ready: false } }, {
    layout: 'workbench', presetRuntime: 'ksxc', onCreated() {},
    creationSeed: { name: 'WPS', spec: { instructions: { system: 'prompt' } } },
  }, desktop);
  let saved;
  form.hostRemote.quickAuthorAgent = async payload => {
    saved = payload;
    return { metadata: { id: 'created-agent' } };
  };
  const byLabel = label => form.render().find(node => node.props['aria-label'] === label);
  const submit = () => form.render().find(node => node.type === 'button' && node.children.includes('确定'));
  form.render();
  await form.flush();
  assert.equal(submit().props.disabled, true);
  byLabel('KSXC 认证方式').props.onChange({ target: { value: 'cloud-wps' } });
  assert.equal(submit().props.disabled, true);
  await form.flush();
  assert.equal(byLabel('默认模型').props.value, 'cloud-ksxc');
  assert.equal(submit().props.disabled, false);
  await submit().props.onClick();
  assert.deepEqual(saved.spec.runtime, { type: 'ksxc', authMode: 'cloud-wps' });
  assert.equal(saved.spec.bindings.modelProfileId, 'cloud-ksxc');
  assert.equal(saved.ksxcCredentials, undefined);
  byLabel('KSXC 认证方式').props.onChange({ target: { value: 'wps' } });
  form.render();
  await form.flush();
  assert.equal(byLabel('默认模型').props.value, 'model-ksxc');
  assert.equal(submit().props.disabled, true);
});

test('new Agent creation hides KSXC until the model gateway is reachable', async () => {
  for (const [status, expected] of [[unavailable, false], [available, true]]) {
    const form = formHarness(status);
    assert.equal(form.render().some(node => node.props['data-runtime'] === 'ksxc'), false, 'unknown starts hidden');
    await form.flush();
    const radio = form.render().find(node => node.props['data-runtime'] === 'ksxc');
    assert.equal(Boolean(radio), expected);
    if (radio) assert.equal(radio.props.disabled, false);
  }
});

test('editing an existing KSXC Agent keeps its runtime and explains an unreachable gateway', async () => {
  const form = formHarness(unavailable, { initialAgent: {
    source: 'local-studio', metadata: { id: 'ksxc-agent', name: 'KSXC Agent', revision: 2 },
    spec: { runtime: { type: 'ksxc' }, bindings: { modelProfileId: 'model-ksxc', modelProfileIds: ['model-ksxc'], plugins: [] } },
  } });
  form.render(); await form.flush();
  const nodes = form.render();
  const radio = nodes.find(node => node.props['data-runtime'] === 'ksxc');
  assert.equal(radio.props['aria-checked'], true);
  assert.match(JSON.stringify(nodes), /当前无法连接 KSXC 模型网关/);
  nodes.find(node => node.props.className === 'af-step' && node.children.includes('绑定能力')).props.onClick();
  let model = form.render().find(node => node.type === 'select' && node.props['aria-label'] === '默认模型');
  assert.equal(model.props.value, 'model-ksxc', 'a failed catalog read preserves the existing binding');
  assert.match(JSON.stringify(model.children), /当前绑定，目录暂不可用/);

  form.changeGateway(available); form.render(); await form.flush();
  const recovered = form.render();
  model = recovered.find(node => node.type === 'select' && node.props['aria-label'] === '默认模型');
  assert.equal(model.props.value, 'model-ksxc', 'recovery keeps the original selection');
  assert.doesNotMatch(JSON.stringify(recovered), /当前无法连接 KSXC 模型网关/);
  assert.equal(recovered.find(node => node.type === 'button' && node.children.includes('下一步')).props.disabled, false);
});

test('a KSXC creation seed does not silently switch to another runtime offline', async () => {
  const form = formHarness(unavailable, { creationSeed: {
    name: 'Internal template', spec: { runtime: { type: 'ksxc' }, bindings: { modelProfileId: 'model-ksxc' } },
  } });
  form.render(); await form.flush();
  const nodes = form.render();
  assert.equal(nodes.some(node => node.props['data-runtime'] === 'ksxc'), false);
  assert.equal(nodes.find(node => node.props['data-runtime'] === 'dsh-native').props['aria-checked'], false);
  assert.match(JSON.stringify(nodes), /可以选择模板允许的其他运行时/);
});

test('losing the gateway after a manual KSXC selection preserves the choice and shows a warning', async () => {
  const form = formHarness(available);
  form.render(); await form.flush();
  form.render().find(node => node.props['data-runtime'] === 'ksxc').props.onClick();
  assert.equal(form.render().find(node => node.props['data-runtime'] === 'ksxc').props['aria-checked'], true);
  form.changeGateway(unavailable); form.render(); await form.flush();
  const nodes = form.render();
  assert.equal(nodes.some(node => node.props['data-runtime'] === 'ksxc'), false);
  assert.equal(nodes.find(node => node.props['data-runtime'] === 'dsh-native').props['aria-checked'], false);
  assert.match(JSON.stringify(nodes), /已保留你的 KSXC 选择/);
});

test('a KSXC-only creation seed explains why it cannot be created offline', async () => {
  const form = formHarness(unavailable, { creationSeed: {
    name: 'KSXC only', runtimes: ['ksxc'],
    spec: { runtime: { type: 'ksxc' }, bindings: { modelProfileId: 'model-ksxc' } },
  } });
  form.render(); await form.flush();
  const nodes = form.render();
  assert.equal(nodes.some(node => node.props.role === 'radio'), false);
  assert.match(JSON.stringify(nodes), /当前无法连接 KSXC 模型网关/);
  assert.equal(nodes.find(node => node.type === 'button' && node.children.includes('下一步')).props.disabled, true);
});

async function runtimeRows(status, platform, { starReady = false, onCreate } = {}) {
  const hooks = hookHarness();
  const window = { ...platform, addEventListener() {}, removeEventListener() {} };
  const Page = createRuntimeCatalogPage({ ui: { React: hooks.React, EmptyState: 'empty' }, window,
    hostRemote: {
      runtimes: async () => platform ? { source: 'dsh', items: [{ runtimeType: 'dsh-native' }] } : { items: [] },
      starHarnessStatus: async () => ({ canCreate: starReady }),
      ksxcEnvironmentModels: async () => ({}),
      ksxcStatus: async () => status,
    } });
  hooks.begin(); Page({});
  await flush();
  hooks.begin();
  return walk(Page({ onCreate })).filter(node => node.type === 'article');
}

test('only StarOrigin needs a plugin before creation, DSH and Codex are built in', async () => {
  for (const starReady of [false, true]) {
    const actions = [];
    const rows = await runtimeRows(unavailable, { ...desktop, dispatchEvent: event => actions.push(event.type) }, {
      starReady, onCreate: type => actions.push(type),
    });
    for (const type of ['dsh-native', 'codex', 'harness']) {
      const nodes = walk(rows.find(row => row.props['data-runtime'] === type));
      const ready = type !== 'harness' || starReady;
      assert.ok(nodes.some(node => node.children.includes(ready ? '可选' : '未启用')));
      const button = nodes.find(node => node.type === 'button');
      assert.equal(button.children[0], ready ? '新建智能体' : '打开插件中心');
      button.props.onClick();
    }
    assert.deepEqual(actions, ['dsh-native', 'codex', starReady ? 'harness' : 'agentkit-studio:open-plugin-center']);
  }
});

test('runtime catalog follows the same gateway visibility rule', async () => {
  assert.equal((await runtimeRows(unavailable)).length, 0);
  const rows = await runtimeRows(available);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].props['data-runtime'], 'ksxc');
});

test('DSH desktop offers Studio authoring targets without treating a cloud API as a working KSXC gateway', async () => {
  const rows = await runtimeRows(unavailable, desktop);
  assert.deepEqual(rows.map(row => row.props['data-runtime']), ['dsh-native', 'harness', 'codex']);
  const action = row => walk(row).find(node => node.type === 'button').children[0];
  const pending = await runtimeRows({ ...available, connection: { connected: false } }, desktop);
  assert.equal(action(pending.find(row => row.props['data-runtime'] === 'ksxc')), '模型设置');
  const connected = await runtimeRows({ ...available, connection: { connected: true } }, desktop);
  assert.equal(action(connected.find(row => row.props['data-runtime'] === 'ksxc')), '新建智能体');
  const web = await runtimeRows(unavailable, server);
  assert.equal(action(web.find(row => row.props['data-runtime'] === 'ksxc')), '新建智能体');
});

test('a slow gateway does not block native creation or restore KSXC after an offline refresh', async () => {
  const hooks = hookHarness(), listeners = new Set();
  let resolveFirst, statusCalls = 0;
  const window = {
    addEventListener(type, listener) { if (type === KSXC_CHANGED) listeners.add(listener); },
    removeEventListener(type, listener) { listeners.delete(listener); },
  };
  const Page = createRuntimeCatalogPage({ ui: { React: hooks.React, BRAND: {}, buttonStyle: () => ({}),
    ALLOWED_RUNTIME_TYPES: ['dsh-native', 'ksxc'], RUNTIME_LABELS: {}, SectionHeading: 'heading', EmptyState: 'empty' },
  hostRemote: {
    runtimes: async () => ({ items: [{ runtimeType: 'dsh-native' }] }),
    ksxcStatus: () => ++statusCalls === 1 ? new Promise(resolve => { resolveFirst = resolve; }) : Promise.resolve(unavailable),
  }, window });
  hooks.begin(); Page({});
  await flush();
  hooks.begin();
  const created = [];
  const native = walk(Page({ onCreate: type => created.push(type) })).find(node => node.props['data-runtime'] === 'dsh-native');
  walk(native).find(node => node.type === 'button').props.onClick();
  assert.deepEqual(created, ['dsh-native']);
  listeners.forEach(listener => listener());
  await flush();
  hooks.begin();
  assert.equal(walk(Page({})).some(node => node.props['data-runtime'] === 'ksxc'), false);
  resolveFirst(available);
  await flush();
  hooks.begin();
  assert.equal(walk(Page({})).some(node => node.props['data-runtime'] === 'ksxc'), false, 'the stale response cannot restore KSXC');
});

test('the model refresh action reads the latest manual KSXC credentials and drops them on WPS switch (#23920)', async () => {
  const form = formHarness(available, {
    layout: 'workbench', presetRuntime: 'ksxc', onCreated() {},
    creationSeed: { name: 'KSXC', spec: { instructions: { system: 'prompt' } } },
  }, desktop);
  const calls = [], saved = [];
  form.hostRemote.ksxcEnvironmentModels = async request => {
    calls.push(request);
    return { items: [{ resourceId: 'env-a' }, { resourceId: 'env-b' }] };
  };
  form.hostRemote.quickAuthorAgent = async payload => {
    saved.push(payload);
    return { metadata: { id: 'created-agent' } };
  };
  const byLabel = label => form.render().find(node => node.props['aria-label'] === label);
  const change = (label, value) => byLabel(label).props.onChange({ target: { value } });
  const submit = () => form.render().find(node => node.type === 'button' && node.children.includes('确定'));
  const flushCatalog = async () => { form.render(); await form.flush(); };
  await flushCatalog();
  change('KSXC 认证方式', 'environment');
  await flushCatalog();
  change('KSXC_AUTH_TOKEN', 'test-only-token');
  byLabel('刷新模型').props.onClick();
  await flushCatalog();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].credentials.token, 'test-only-token');
  change('默认模型', 'env-b');
  assert.equal(submit().props.disabled, false);
  await submit().props.onClick();
  assert.deepEqual(saved[0].spec.runtime, { type: 'ksxc', authMode: 'environment' });
  assert.deepEqual(saved[0].spec.bindings.modelProfileIds, ['env-b']);
  assert.equal(saved[0].ksxcCredentials.token, 'test-only-token');
  assert.doesNotMatch(JSON.stringify(saved[0].spec), /test-only-token/);
  change('KSXC 认证方式', 'wps');
  await flushCatalog();
  await submit().props.onClick();
  assert.deepEqual(saved[1].spec.runtime, { type: 'ksxc' });
  assert.deepEqual(saved[1].spec.bindings.modelProfileIds, ['model-ksxc']);
  assert.equal(saved[1].ksxcCredentials, undefined);
});

test('a slow WPS switch cannot offer another account’s models while loading (#23920)', async () => {
  const form = formHarness(available, { layout: 'workbench', presetRuntime: 'ksxc' }, desktop);
  let finish;
  form.hostRemote.ksxcCloudWpsModels = () => new Promise(resolve => { finish = resolve; });
  const byLabel = label => form.render().find(node => node.props['aria-label'] === label);
  const modelIds = () => byLabel('默认模型').children.map(node => node.props.value).filter(Boolean);
  form.render(); await form.flush();
  assert.deepEqual(modelIds(), ['model-ksxc']);
  byLabel('KSXC 认证方式').props.onChange({ target: { value: 'cloud-wps' } });
  form.render(); await form.flush();
  assert.deepEqual(modelIds(), []);
  finish({ items: [{ resourceId: 'cloud-ksxc' }] });
  await form.flush();
  assert.deepEqual(modelIds(), ['cloud-ksxc']);
});
