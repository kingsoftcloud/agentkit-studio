import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTurnWaitStatus } from '../src/client/dsh/turn-wait-status.mjs';

test('only a human follow-up admitted to this running step gets an acknowledgement', () => {
  const Status = createTurnWaitStatus(React);
  const user = { source: { kind: 'user' }, content: 'private follow-up' };
  const render = (inbox, running = true) => renderToStaticMarkup(React.createElement(Status, {
    useSession: select => select({ running, openState: 'open' }),
    useProjection: (key, select) => select({ inbox }[key]),
  }));
  const pending = { 'next-step': [user] };
  assert.match(render(pending), /已收到补充消息/);
  assert.doesNotMatch(render(pending), /private follow-up/);
  assert.equal(render(pending, false), '');
  assert.equal(render({ 'next-turn': [user], 'next-step': [{ source: { kind: 'schedule' } }] }), '');
  assert.equal(render({ 'next-step': [] }), '');
});

test('a running tool suppresses the slow-step notice on the current DSH chat snapshot', () => {
  // Render after the wait timer has elapsed.
  const Status = createTurnWaitStatus({ ...React, useState: () => [true] });
  const step = { status: 'open', start: { seq: 12 }, data: new Map() };
  const turn = { turn: 3, status: 'open', steps: [step] };
  const timeline = { turns: new Map([[3, turn]]), turnOrder: [3] };
  const render = calls => renderToStaticMarkup(React.createElement(Status, {
    useSession: select => select({ running: true, openState: 'open' }),
    useProjection: () => false,
    useChat: select => select({ timeline, nodes: {
      turnDataSource: (id, kind) => ({ getSnapshot: () => id === 3 && kind === 'tool-call' ? calls : [] }),
    } }),
  }));
  assert.match(render([]), /已等待/);
  assert.equal(render([{ root: { phase: 'start' } }]), '');
  assert.match(render([{ root: { kind: 'tool-result' } }]), /已等待/);
  step.data.set('assistant-step', { status: 'running', blocks: [{ kind: 'text' }] });
  assert.equal(render([]), '');
});
