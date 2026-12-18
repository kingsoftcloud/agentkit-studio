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
