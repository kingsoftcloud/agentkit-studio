import assert from 'node:assert/strict';
import test from 'node:test';
import { followDeployments } from '../src/client/state/deployment.mjs';
import { readDeploymentLogs } from '../src/deployment-logs.mjs';
import { agentPublicationStatus, localPublicationStatus } from '../src/agent-workbench-status.mjs';

test('the cloud runtime state, pending target version and newer local edits are independent', () => {
  const receipt = { id: 'dep', deploymentType: 'ManagedRuntime', state: 'STARTING', revision: 2, cloudStatus: 'RUNNING' };
  const draft = { metadata: { revision: 3 } };
  assert.equal(agentPublicationStatus({ deployments: [receipt] }), 'published');
  assert.equal(localPublicationStatus(draft, [receipt]), 'changed');
  receipt.state = 'UPDATING';
  receipt.rollout = { revision: 3, status: 'APPLYING' };
  assert.equal(agentPublicationStatus({ deployments: [receipt] }), 'published');
  assert.equal(localPublicationStatus(draft, [receipt]), 'pending');
  assert.equal(localPublicationStatus({ metadata: { revision: 4 } }, [receipt]), 'changed');
});

test('Pod output reads the latest 200 chronological lines in one time window', async () => {
  const remote = { Basic: { AgentId: 'ar-a' }, QuickAccess: { ApiKey: 'secret-example' } };
  for (const count of [0, 2, 200, 201, 400, 615]) {
    const queries = [];
    const client = { logs: async q => {
      queries.push(q);
      assert.equal(q.Instance, 'ar-a-0');
      const items = Array.from({ length: count }, (_, i) => `line ${i} secret-example`);
      return { data: { AgentId: 'ar-a', Instance: q.Instance, Page: q.Page, Total: count, Logs: items.slice((q.Page - 1) * 200, q.Page * 200) } };
    } };
    const result = await readDeploymentLogs(client, remote, 'ar-a-0');
    assert.equal(new Set(queries.map(q => q.EndTime)).size, 1);
    assert.equal(result.total, count);
    assert.equal(result.lines.length, Math.min(count, 200));
    if (count) {
      assert.equal(result.lines[0], `line ${Math.max(0, count - 200)} [已隐藏凭证]`);
      assert.equal(result.lines.at(-1), `line ${count - 1} [已隐藏凭证]`);
    }
  }
  const other = { logs: async () => ({ data: { AgentId: 'ar-other', Instance: 'ar-a-0', Logs: ['other'], Total: 1 } }) };
  await assert.rejects(readDeploymentLogs(other, remote, 'ar-a-0'), { code: 'DEPLOYMENT_LOGS_INVALID' });
});

test('returning to the list while a submitted build still has a previously ready receipt follows the operation', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const submitted = new Map([['ar-local-a', 'publication-a']]);
  const done = Promise.withResolvers();
  let reads = 0;
  const stop = followDeployments('[]', {
    submittedPublications: submitted, document: { hidden: false }, refresh: () => assert.fail('no pending receipt yet'),
    readPublications: async (id, signal, limit) => {
      assert.equal(id, 'ar-local-a');
      assert.equal(signal.aborted, false);
      assert.equal(limit, 1);
      reads++;
      return { items: [{ id: reads === 1 ? 'previous' : 'publication-a', state: 'succeeded' }] };
    },
    reload: () => {
      if (reads > 1) done.resolve();
    },
  });
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(submitted.size, 1);
    t.mock.timers.tick(5000);
    await done.promise;
    assert.equal(submitted.size, 0);
  } finally { stop(); }
});
