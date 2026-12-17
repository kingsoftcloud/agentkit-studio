import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentForm } from '../src/client/pages/agent-form.mjs';
import { nativeChildRoles } from './fixtures/retired-native/providers/native-subagents.mjs';

const walk = node => node && typeof node === 'object' ? [node, ...(node.children ?? []).flatMap(walk)] : [];
function form(initialAgent, { toolResources, modelPage, allowHarnessRuntime = false } = {}) {
  const state = [], effects = []; let cursor = 0, effectCursor = 0, updated;
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity).filter(value => value != null && value !== false) }),
    Fragment: 'fragment',
    useState: initial => { const at = cursor++; if (!(at in state)) state[at] = typeof initial === 'function' ? initial() : initial;
      return [state[at], value => { state[at] = typeof value === 'function' ? value(state[at]) : value; }]; },
    useEffect: (effect, deps) => { const at = effectCursor++; if (!effects[at] || deps.some((value, index) => value !== effects[at][index])) {
      effects[at] = deps; effect(); } },
  };
  const Form = createAgentForm({ ui: { React, BRAND: {}, ALLOWED_RUNTIME_TYPES: ['harness', 'codex', 'dsh-native'],
    RUNTIME_LABELS: {}, buttonStyle: () => ({}), inputStyle: () => ({}), SectionHeading: 'heading', PlatformResourcePicker: 'platform', Pill: 'pill' },
    hostRemote: { resources: async value => (typeof value === 'string' ? value : value.kind) === 'model'
      ? modelPage?.(value) ?? { items: [{ resourceId: 'fixture', displayName: 'Fixture' }], defaultModel: 'fixture' }
      : { items: toolResources ?? [{ resourceId: 'read_workspace_file', displayName: 'read_workspace_file', contract: { sideEffect: 'none' } },
        { resourceId: 'write_workspace_file', displayName: 'write_workspace_file', contract: { sideEffect: 'workspace' } }] },
    quickAuthorAgent: async payload => { updated = payload; return { metadata: { id: payload.slug, revision: 1 } }; },
    updateAgent: async (id, spec, revision) => { updated = { id, spec, revision }; return { metadata: { id, revision: revision + 1 } }; } } });
  let nodes;
  const render = () => { cursor = 0; effectCursor = 0; nodes = walk(Form({ initialAgent, allowHarnessRuntime, onCreated() {}, onBack() {} })); };
  const button = text => nodes.find(node => node.type === 'button' && node.children.includes(text));
  const aria = text => nodes.find(node => node.props['aria-label'] === text);
  render();
  return { render, button, aria, nodes: () => nodes, result: () => updated,
    flush: async () => { for (let index = 0; index < 12; index++) await Promise.resolve(); render(); },
    next: () => { button('下一步').props.onClick(); render(); } };
}
const existing = roles => ({ source: 'local', metadata: { id: 'role-agent', name: 'Role Agent', revision: 7 }, spec: {
  runtime: { type: 'harness' }, instructions: { system: 'Parent instructions' }, security: { allowedPermissions: ['process:host-user'] },
  bindings: { modelProfileId: 'fixture', modelProfileIds: ['fixture'], tools: [{ resourceId: 'read_workspace_file' }] }, sub_agents: roles,
} });

test('ordinary Native creation needs no manual tool binding and does not admit unavailable or external resources', async () => {
  const editor = form(null, { allowHarnessRuntime: true, toolResources: [
    { resourceId: 'read_workspace_file', source: 'studio-native', status: 'available' },
    { resourceId: 'run_command', source: 'studio-native', status: 'available' },
    { resourceId: 'web_fetch', source: 'studio-native', status: 'available' },
    { resourceId: 'web_search', source: 'studio-native', status: 'not-configured', disabled: true,
      unavailableReason: '尚未配置网页搜索服务；公开网页读取仍可用。' },
    { resourceId: 'enterprise-payments', source: 'external', status: 'available' },
  ] });
  await editor.flush();
  // StarOrigin Harness is paused for new Agents; select it explicitly for this harness path.
  editor.nodes().find(node => node.props.role === 'radio' && node.props['data-runtime'] === 'harness')
    .props.onClick();
  // The runtime change re-runs the resource-catalog effect; render once more so
  // its async resolution is reflected before the test asserts the harness UI.
  await editor.flush(); await editor.flush(); editor.next();
  assert.ok(editor.nodes().some(node => node.type === 'summary' && node.children.includes('高级：调整工具范围')));
  assert.ok(editor.nodes().some(node => node.props.role === 'status' && node.children.some(text => String(text).includes('尚未配置网页搜索服务'))));
  editor.next(); await editor.button('创建 Agent').props.onClick();
  assert.deepEqual(editor.result().spec.bindings.tools.map(item => item.resourceId), ['read_workspace_file', 'web_fetch', 'run_command']);
  assert.equal(editor.result().spec.security.toolPolicy, 'deny-by-default');
});

test('Native capability presets require an explicit click and preserve the Agent permission boundary', async () => {
  const original = existing([]); original.spec.bindings.tools = [];
  const editor = form(original); await editor.flush(); editor.next();
  assert.ok(editor.nodes().some(node => node.type === 'p' && node.children.some(text => typeof text === 'string' && text.includes('纯对话 Agent'))));
  editor.next(); await editor.button('保存 Agent').props.onClick();
  assert.deepEqual(editor.result().spec.bindings.tools, []);
  assert.deepEqual(editor.result().spec.security, original.spec.security);
  const selected = form(original); await selected.flush(); selected.next();
  selected.button('添加本地文件读取').props.onClick(); selected.render(); selected.next();
  await selected.button('保存 Agent').props.onClick();
  assert.deepEqual(selected.result().spec.bindings.tools, [{ resourceId: 'read_workspace_file' }]);
  assert.deepEqual(selected.result().spec.security, original.spec.security);
});

test('editing a Native role preserves advanced legacy options and publishes with the loaded revision', async () => {
  const original = existing([{ name: 'reader', instructions: 'Read evidence', tools: ['read_workspace_file'],
    max_turns: 5, max_tool_calls: 2, timeout_seconds: 90, inherit_skills: false, model_profile_id: 'fixture',
    output_schema: { type: 'object', properties: { evidence: { type: 'string' } } }, concurrent_safe: false }]);
  const editor = form(original); await editor.flush(); editor.next(); editor.next();
  editor.aria('角色 1 任务说明').props.onChange({ target: { value: 'Read the original evidence' } }); editor.render();
  await editor.button('保存 Agent').props.onClick();
  const { spec, revision } = editor.result(); assert.equal(revision, 7); assert.equal(spec.sub_agents, undefined);
  const roles = nativeChildRoles(spec); assert.equal(roles[0].instructions, 'Read the original evidence');
  assert.equal(roles[0].maxTurns, 5); assert.equal(roles[0].maxToolCalls, 2); assert.equal(roles[0].timeoutSeconds, 90);
  assert.equal(roles[0].inheritSkills, false); assert.deepEqual(roles[0].outputSchema, original.spec.sub_agents[0].output_schema);
  assert.deepEqual(spec.security, original.spec.security); assert.deepEqual(original.spec.sub_agents[0].instructions, 'Read evidence');
});

test('editing a Harness Agent retains a default model from a later catalog page', async () => {
  const editor = form(existing([]), { modelPage: ({ cursor, runtimeType }) => {
    assert.equal(runtimeType, 'harness');
    return cursor ? { items: [{ resourceId: 'fixture', displayName: 'On the next page' }] }
      : { items: [{ resourceId: 'other' }], nextCursor: 'more', defaultModel: 'fixture' };
  } });
  await editor.flush(); editor.next();
  assert.ok(walk(editor.aria('默认模型')).some(row => row.props.value === 'fixture' && row.children.includes('On the next page')));
});

test('a pinned Harness child must match the default model or follow its parent', async () => {
  const original = existing([{ name: 'reader', instructions: 'Read evidence', tools: [], model_profile_id: 'alternate' }]);
  original.spec.bindings.modelProfileIds.push('alternate');
  const editor = form(original); await editor.flush(); editor.next(); editor.next();
  await editor.button('保存 Agent').props.onClick(); editor.render();
  assert.equal(editor.result(), undefined);
  assert.ok(editor.nodes().some(node => node.props.role === 'alert' && node.children.some(value => String(value).includes('沿用父任务模型'))));
  editor.aria('角色 1 模型').props.onChange({ target: { value: '' } }); editor.render();
  await editor.button('保存 Agent').props.onClick();
  assert.equal(nativeChildRoles(editor.result().spec)[0].modelProfileId, null);
});

test('removing a parent tool blocks saving its dependent child rather than silently broadening or dropping the role', async () => {
  const editor = form(existing([{ name: 'reader', instructions: 'Read evidence', tools: ['read_workspace_file'] }]));
  await editor.flush(); editor.next();
  const toolLabel = editor.nodes().find(node => node.type === 'label' && walk(node).some(child => child.type === 'strong' && child.children.includes('read_workspace_file')));
  walk(toolLabel).find(node => node.type === 'input').props.onChange({ target: { checked: false } }); editor.render();
  editor.next(); await editor.button('保存 Agent').props.onClick(); editor.render();
  assert.equal(editor.result(), undefined);
  assert.ok(editor.nodes().some(node => node.props.role === 'alert' && node.children.some(value => typeof value === 'string' && value.includes('未绑定'))));
});

test('editing another Harness preserves its original role metadata and offers no Native role controls', async () => {
  const original = existing({ planner: 'vendor-owned-role-configuration' }); original.spec.runtime.type = 'dsh-native';
  const editor = form(original); await editor.flush(); editor.next(); editor.next();
  assert.equal(editor.button('添加子任务角色'), undefined);
  await editor.button('保存 Agent').props.onClick();
  assert.deepEqual(editor.result().spec.sub_agents, original.spec.sub_agents); assert.equal(editor.result().spec.subAgents, undefined);
});

test('an inherited concurrent-safe role can be repaired explicitly before adding a write tool', async () => {
  const original = existing([{ name: 'writer', instructions: 'Write an isolated file', tools: ['write_workspace_file'], concurrent_safe: true }]);
  original.spec.bindings.tools.push({ resourceId: 'write_workspace_file' });
  const editor = form(original); await editor.flush(); editor.next(); editor.next();
  await editor.button('保存 Agent').props.onClick(); editor.render(); assert.equal(editor.result(), undefined);
  assert.ok(editor.nodes().some(node => node.props.role === 'alert' && node.children.some(value => typeof value === 'string' && value.includes('并发安全'))));
  editor.aria('角色 1 要求并发安全').props.onChange({ target: { checked: false } }); editor.render();
  await editor.button('保存 Agent').props.onClick();
  assert.equal(nativeChildRoles(editor.result().spec)[0].concurrentSafe, false);
});

test('a newly authored role inherits no additional tool permission and passes the production role parser', async () => {
  const editor = form(existing([])); await editor.flush(); editor.next(); editor.next();
  editor.button('添加子任务角色').props.onClick(); editor.render();
  for (const [label, value] of [['角色 1 标识', 'reader'], ['角色 1 任务说明', 'Read the provided evidence']]) {
    editor.aria(label).props.onChange({ target: { value } }); editor.render();
  }
  editor.aria('角色 1 工具 read_workspace_file').props.onChange({ target: { checked: true } }); editor.render();
  await editor.button('保存 Agent').props.onClick();
  const roles = nativeChildRoles(editor.result().spec);
  assert.deepEqual(roles[0].tools, ['read_workspace_file']); assert.equal(roles[0].modelProfileId, null);
  assert.equal(roles[0].inheritMcp, false); assert.equal(roles[0].maxTurns, 4);
  assert.equal(Object.hasOwn(editor.result().spec.subAgents[0], 'maxTurns'), false);
  assert.equal(Object.hasOwn(editor.result().spec.subAgents[0], 'timeoutSeconds'), false);
});
