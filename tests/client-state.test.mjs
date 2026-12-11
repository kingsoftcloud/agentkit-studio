import test from 'node:test';
import assert from 'node:assert/strict';
import { createConnectionOwner } from '../src/client/state/connection.mjs';
import { createConversationAgentState } from '../src/client/state/conversation-agent.mjs';
import { createNativeAuthoring } from '../src/client/state/native-authoring.mjs';

test('late cleanup cannot disconnect a remounted renderer or another renderer', () => {
  const a = createConnectionOwner(), b = createConnectionOwner();
  const old = a.bind({ rpc: 'old' }), current = a.bind({ rpc: 'current' });
  const other = b.bind({ rpc: 'other' });
  old(); old();
  assert.equal(a.connection.rpc, 'current');
  current(); current();
  assert.equal(a.connection.rpc, undefined);
  assert.equal(b.connection.rpc, 'other');
  other();
});

test('display storage keeps session identities separate and emits without a window global', () => {
  const values = new Map(), emitted = [];
  const state = createConversationAgentState({
    storage: () => ({ getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) }),
    events: { dispatchEvent: event => emitted.push(event) },
    createEvent: (type, detail) => ({ type, detail }), now: () => 7,
  });
  state.writeConversationAgent('A', 'same-id', 'Agent A');
  state.writeConversationAgent('B', 'other-id');
  assert.equal(state.readConversationAgent('same-id'), 'A');
  assert.equal(state.readConversationAgent('other-id'), 'B');
  assert.equal(state.readConversationAgent(), null);
  assert.deepEqual(emitted[0], { type: 'agentkit-studio:conversation-context-change', detail: { agentId: 'A', name: 'Agent A', sessionId: 'same-id', updatedAt: 7 } });
  assert.equal(state.readConversationAgentName('same-id'), 'Agent A');
  assert.equal(state.readConversationAgentName('other-id'), '');
  state.writeConversationAgent(null, 'same-id');
  assert.equal(state.readConversationAgentName('same-id'), '');
  values.set('agentkit-studio:conversation-agent:malformed', 'broken');
  assert.equal(state.readConversationAgent('malformed'), null);
});

test('unavailable private-mode storage still emits the current display change', () => {
  const emitted = [];
  const state = createConversationAgentState({ storage: () => { throw new Error('blocked'); }, events: { dispatchEvent: event => emitted.push(event) }, createEvent: (type, detail) => ({ type, detail }) });
  state.writeConversationAgent(null, 'session');
  assert.equal(state.readConversationAgent('session'), null);
  assert.equal(emitted[0].detail.agentId, null);
});

function authoringHarness() {
  const events = new EventTarget(), bindings = [], prepared = [];
  const state = createNativeAuthoring({ events, createEvent: type => new Event(type), writeConversationAgent: (...value) => bindings.push(value) });
  const open = openWorkspace => state.openAgentAuthoring({
    uiWorkspace: { openWorkspace },
    sessions: { binding: sessionId => ({ sessionId }) },
    conversation: { input: { requestDraftInitialization(binding) { prepared.push(binding.sessionId); return 'applied'; } } },
  });
  return { state, bindings, prepared, open };
}

test('late native navigation after disposal cannot prepare a draft or publish a binding', async () => {
  const { state, bindings, prepared, open } = authoringHarness();
  const ready = Promise.withResolvers();
  let beforeOpen;
  const dispose = state.mount();
  const opening = open((_directory, prepare) => { beforeOpen = prepare; return ready.promise; });
  dispose(); beforeOpen('late'); ready.resolve(); await opening;
  assert.deepEqual(bindings, []);
  assert.deepEqual(prepared, []);
});

test('superseded navigation only prepares the current native draft', async () => {
  const { bindings, prepared, open } = authoringHarness();
  let late;
  const ready = Promise.withResolvers();
  const first = open((_dir, prepare) => { late = prepare; return ready.promise; });
  await open(async (_dir, prepare) => prepare('current'));
  late('old'); ready.resolve(); await first;
  assert.deepEqual(bindings, [['', 'current']]);
  assert.deepEqual(prepared, ['current']);
});

test('an old disposer cannot close a remounted authoring scope', async () => {
  const { state, open, prepared } = authoringHarness();
  const old = state.mount();
  const current = state.mount(); old();
  await open(async (_dir, prepare) => prepare('current'));
  current();
  await open(async (_dir, prepare) => prepare('disposed'));
  assert.deepEqual(prepared, ['current']);
});
