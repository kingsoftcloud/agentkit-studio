import test from 'node:test';
import assert from 'node:assert/strict';
import { installAgentShortcuts } from '../src/client/dsh/agent-shortcuts.mjs';

function fixture() {
  const pack = (id, fields = {}) => ({ id, displayTitle: id, ...fields });
  const byId = {
    parent: pack('parent'),
    sibling: pack('sibling', { parentId: 'parent', retainedBy: { mainView: 1 } }),
    blank: pack('blank', { blank: true }),
    child: pack('child', { origin: 'subagent', parentId: 'parent' }),
    archived: pack('archived'),
    unrelated: pack('unrelated'),
  };
  const commands = new Map(), opened = [], selections = [], timers = new Map();
  const workspace = { archivedSessionIds: ['archived'] };
  const state = {
    current: { provider: 'local', model: 'same', reasoningEffort: 'high' },
    groups: ['local', 'external'].map(id => ({ id, name: id, models: [{
      id: 'same', name: 'Same', reasoning: { defaultEffort: 'low', efforts: [
        { id: 'low', name: 'Low' }, { id: 'high', name: 'High' },
      ] },
    }] })),
  };
  let dispose;
  const directory = {
    load: async () => state,
    store: { getSnapshot: () => state },
    select: async selection => { selections.push(selection); return { ok: true }; },
  };
  const ctx = {
    inject: (_, callback) => callback(ctx),
    effect: callback => { dispose = callback(); },
    commandUi: { register(command) {
      assert.ok(!commands.has(command.name));
      commands.set(command.name, command);
      return () => commands.delete(command.name);
    } },
    sessions: {
      list: { getSnapshot: () => ({ ids: Object.keys(byId), byId }) },
      subagentAddress: id => id === 'child' ? { id } : undefined,
    },
    uiWorkspace: { openSession: id => opened.push(id) },
    workspaces: { list: { getSnapshot: () => workspace } },
    modelDirectories: { directoryFor: () => directory },
    remoteAccess: { whenAccess(endpoint) {
      assert.equal(endpoint, 'session/create');
      return () => {};
    } },
  };
  let nextTimerId = 0;
  const window = {
    setTimeout(callback) { timers.set(++nextTimerId, callback); return nextTimerId; },
    clearTimeout(id) { timers.delete(id); },
  };
  installAgentShortcuts(ctx, { window });
  return { commands, opened, workspace, state, selections, timers, dispose };
}

test('resume shows a Chinese label and only opens the selected unarchived session', async () => {
  const f = fixture(), session = { sessionId: 'sibling' }, signal = new AbortController().signal;
  assert.equal(f.commands.get('resume').label(), '恢复会话');
  const resume = f.commands.get('resume').ui;
  const choices = await resume.options(session, signal);
  assert.deepEqual(choices.map(row => row.id), ['parent', 'sibling', 'unrelated']);
  resume.onSelect(choices[0], session);
  assert.deepEqual(f.opened, [], 'the composer gets a chance to consume the slash token before navigation');
  f.timers.get(1)();
  assert.deepEqual(f.opened, ['parent']);
  f.workspace.archivedSessionIds.push('parent');
  assert.throws(() => resume.onSelect(choices[0], session), /会话已不可用/);
  assert.equal(f.commands.has('new'), false);
  f.dispose();
  assert.equal(f.commands.size, 0);
});

test('thinking honors the provider route and rejects a stale effort choice', async () => {
  const f = fixture(), session = { sessionId: 'parent' }, signal = new AbortController().signal;
  assert.ok(!f.commands.has('model'), 'the Host owns the existing model picker');
  const thinking = f.commands.get('thinking');
  assert.equal(thinking.available({ sessionId: 'child' }), false);
  const levels = await thinking.ui.options(session, signal);
  assert.equal(levels[1].active, true);
  await thinking.ui.onSelect(levels[0], session);
  assert.equal(f.selections.at(-1).reasoningEffort, 'low');
  f.state.current = { provider: 'external', model: 'same' };
  await assert.rejects(() => thinking.ui.onSelect(levels[0], session), /思考等级已变更/);
});
