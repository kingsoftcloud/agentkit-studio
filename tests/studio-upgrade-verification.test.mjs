import assert from 'node:assert/strict';
import test from 'node:test';
import { waitForTeamIdle } from '../scripts/verification/team-idle.mjs';

test('upgrade waits for a child settlement that wakes the idle lead during the tree check', async () => {
  const lead = { status: 'idle', session: { seq: 42 }, async whenIdle() {
    if (this.status === 'running') {
      this.session.seq++;
      this.status = 'idle';
    }
  } };
  let checks = 0;
  const subagents = { async waitForTreeWork(root) {
    assert.equal(root, lead);
    // The child can leave the active set just before the join observes it.
    if (++checks === 1) root.status = 'running';
    return false;
  } };
  await waitForTeamIdle(lead, subagents);
  assert.equal(checks, 2);
  assert.equal(lead.session.seq, 43);
  assert.equal(lead.status, 'idle');
});

test('upgrade rechecks joined work and a complete turn between two idle observations', async () => {
  const lead = { status: 'idle', session: { seq: 5 }, async whenIdle() {} };
  let checks = 0;
  await waitForTeamIdle(lead, { async waitForTreeWork(root) {
    if (++checks === 1) return true;
    if (checks === 2) root.session.seq++;
    return false;
  } });
  assert.equal(checks, 3);
});

test('a failed tree join fails the rehearsal, while a legacy Host can still drain its lead', async () => {
  let calls = 0;
  const lead = { status: 'idle', session: { seq: 3 }, async whenIdle() { calls++; } };
  await waitForTeamIdle(lead, undefined);
  assert.equal(calls, 1);
  await assert.rejects(waitForTeamIdle(lead, { async waitForTreeWork() { throw Error('join failed'); } }), /join failed/);
});
