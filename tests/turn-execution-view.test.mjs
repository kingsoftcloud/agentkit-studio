import assert from 'node:assert/strict';
import test from 'node:test';
import { TURN_EXECUTION_EVENT } from '../src/cloud-chat-contract.mjs';
import { turnExecutionDefinition } from '../src/client/dsh/turn-execution-view.mjs';

test('completed and canceled receipts do not add a chat footer, while failures retain their diagnosis', () => {
  const event = { type: TURN_EXECUTION_EVENT, ignorable: true, seq: 7 };
  const data = { traceId: 'trace-test', runId: 'run-test', executionLocation: 'local' };
  for (const status of ['completed', 'canceled']) {
    assert.equal(turnExecutionDefinition.match({ ...event, data: { ...data, status } }), null);
  }
  assert.ok(turnExecutionDefinition.match({ ...event, data: { ...data, status: 'failed', requestId: 'req-test' } }));
});
