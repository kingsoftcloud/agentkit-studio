import test from 'node:test';
import assert from 'node:assert/strict';
import { createNativeAuthoring } from '../src/client/state/native-authoring.mjs';
import { createNativeAuthoringButton } from '../src/client/dsh/native-authoring.mjs';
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

test('the native hero authoring entry also requests a fresh session', () => {
  const events = [];
  const h = (type, props) => ({ type, props });
  const authoring = createNativeAuthoring({ events: { dispatchEvent: event => events.push(event.type) }, createEvent: type => ({ type }), writeConversationAgent() {} });
  const Button = createNativeAuthoringButton({ React: { createElement: h }, authoring, MenuItemButton: 'menuitem' });
  const button = Button({ inputActions: {}, onClose: () => events.push('close') });
  assert.equal(button.type, 'menuitem');
  button.props.onSelect();
  assert.deepEqual(events, ['close', 'agentkit-studio:open-authoring']);
});

test('only a blank session mounts the welcome picker and its authoring entry', () => {
  const React = { createElement: (type, props) => ({ type, props }) };
  const Picker = createAgentSelector({ ui: { React } });
  const byId = { blank: { blank: true }, active: { blank: false } };
  const useSessions = select => select({ byId });
  assert.equal(Picker({ useSessions, sessionId: 'blank' }).props.session, byId.blank);
  assert.equal(Picker({ useSessions, sessionId: 'active' }), null);
  assert.equal(Picker({ useSessions, sessionId: 'missing' }), null);
});
