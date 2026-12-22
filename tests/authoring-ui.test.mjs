import test from 'node:test';
import assert from 'node:assert/strict';
import { createNativeAuthoring } from '../src/client/state/native-authoring.mjs';
import { createAgentSelector } from '../src/client/dsh/agent-selector.mjs';

function harness() {
  const events = [], bindings = [];
  const window = { dispatchEvent: event => events.push(event.type) };
  const api = createNativeAuthoring({ events: window, createEvent: type => ({ type }), writeConversationAgent: (agent, session) => bindings.push({ agent, session }) });
  return { ...api, events, bindings };
}

test('conversation creation opens a fresh ungrouped native session before seeding', async () => {
  const ui = harness();
  const binding = {};
  let prompt;
  await ui.openAgentAuthoring({
    uiWorkspace: { async openWorkspace(directory, beforeOpen) {
      assert.equal(directory, null);
      assert.equal(prompt, undefined);
      beforeOpen('new-native-session');
      assert.ok(prompt.endsWith('我的需求是：'));
      assert.deepEqual(ui.bindings, [{ agent: '', session: 'new-native-session' }]);
    } },
    sessions: { binding(sessionId) {
      assert.equal(sessionId, 'new-native-session');
      return binding;
    } },
    conversation: { input: { requestDraftInitialization(target, options) {
      assert.equal(target, binding);
      assert.equal(options.whenDraftExists, 'keep');
      prompt = options.prompt;
      return 'applied';
    } } },
  });
  assert.deepEqual(ui.events, []);
  assert.match(prompt, /信息不足时逐步澄清/);
  assert.match(prompt, /持续更新草稿/);
  assert.match(prompt, /明确确认草稿后再创建/);
});

test('cancelled native navigation cannot seed or unbind the previous conversation', async () => {
  const ui = harness();
  await ui.openAgentAuthoring({ uiWorkspace: { openWorkspace: async () => {} } });
  assert.deepEqual(ui.events, []);
  assert.deepEqual(ui.bindings, []);
});

test('failed native navigation cannot seed the previous conversation', async () => {
  const ui = harness();
  await assert.rejects(ui.openAgentAuthoring({ uiWorkspace: { openWorkspace: async () => { throw new Error('navigation failed'); } } }), /navigation failed/);
  assert.deepEqual(ui.events, []);
  assert.deepEqual(ui.bindings, []);
});

test('a busy native composer rejects opening before changing the Agent binding', async () => {
  const ui = harness();
  await assert.rejects(ui.openAgentAuthoring({
    uiWorkspace: { openWorkspace: async (_directory, beforeOpen) => beforeOpen('busy-session') },
    sessions: { binding: () => ({}) },
    conversation: { input: { requestDraftInitialization: () => 'blocked' } },
  }), /无法预填/);
  assert.deepEqual(ui.bindings, []);
});

test('the Agent picker keeps creation separate from search results and only offers clearing a binding when bound', () => {
  const { request, events } = harness();
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
    useEffect() {}, useLayoutEffect() {}, useRef: current => ({ current }),
  };
  const render = selected => {
    const Picker = createAgentSelector({ ui: { React, Menu: 'menu' }, authoring: { request }, readConversationAgent: () => selected });
    const picker = Picker({ sessionId: 'new', inputActions: {}, useSessions: select => select({ byId: { new: { blank: true } } }) });
    const elements = picker.type(picker.props).children.filter(Boolean);
    return {
      menu: elements.find(element => element.type === 'menu'),
      clear: elements.find(element => element.props['aria-label'] === '取消绑定智能体'),
    };
  };
  const { menu, clear } = render(null);
  assert.equal(clear, undefined);
  assert.deepEqual(menu.props.items, []);
  assert.deepEqual(menu.props.footer.map(item => item.label), ['创建 Agent']);
  menu.props.onSelect(menu.props.footer[0].id);
  assert.deepEqual(events, ['agentkit-studio:open-authoring']);
  assert.ok(render('ar-local-0123456789abcdef').clear);
});

test('only a blank session mounts the welcome picker and its authoring entry', () => {
  const React = { createElement: (type, props) => ({ type, props }), useLayoutEffect() {} };
  const Picker = createAgentSelector({ ui: { React } });
  const byId = { blank: { blank: true }, active: { blank: false } };
  const useSessions = select => select({ byId });
  assert.equal(Picker({ useSessions, sessionId: 'blank' }).props.session, byId.blank);
  assert.equal(Picker({ useSessions, sessionId: 'active' }), null);
  assert.equal(Picker({ useSessions, sessionId: 'missing' }), null);
});
