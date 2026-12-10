import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createCloudVersionRollback } from '../src/cloud-version-rollback.mjs';
import { createAgentRoutes } from '../src/host/routes/agents.mjs';

const input = { agentId: 'ar-managed', expectedVersionId: 'v1', targetVersionId: 'v3', page: 2 };

function fixture() {
  const f = { scope: 'account-a', allowed: true, checks: [], writes: [], pages: [],
    detail: { Basic: { AgentId: input.agentId, Status: 'RUNNING' }, Deployment: { DeploymentType: 'ManagedRuntime', RuntimeConfig: { Name: 'codex' } },
      DeploymentState: { Ready: true, ObservedVersionId: 'v1', DesiredVersionId: 'v1' } },
    target: { VersionId: 'v3', VersionName: 'Release 3', Status: 'historical', CanRollback: true },
    response: { AgentId: input.agentId, TargetVersionId: 'v3' },
  };
  const configuration = { resolve: async () => ({ values: { scope: f.scope } }) };
  const service = createCloudVersionRollback({ configuration, scopeFor: async fixed => (fixed || await configuration.resolve()).values.scope,
    sign: value => createHmac('sha256', 'test-key').update(JSON.stringify(value)).digest('hex'),
    client: {
      checkDeploymentPermission: async (action, id, { configuration: fixed }) => {
        f.checks.push([action, id, fixed.values.scope]);
        if (!f.allowed) throw Object.assign(new Error('denied'), { code: 'DEPLOYMENT_PERMISSION_DENIED' });
      },
      forAgent: (id, fixed) => ({
        get: async () => ({ data: f.detail }),
        versions: async ({ Page, PageSize }) => {
          f.pages.push(Page);
          return { data: { Page, PageSize, Versions: Page === 2 ? [f.target] : [], TotalCount: 16 } };
        },
        rollbackVersion: async (body, options) => {
          f.writes.push({ id, scope: fixed.values.scope, body, requestId: options.requestId });
          return { data: f.response };
        },
      }),
    },
  });
  const route = createAgentRoutes({ deployments: async () => service });
  f.preview = async (request = input) => (await route('agents/rollback-preview', request)).value;
  f.apply = async preview => (await route('agents/rollback-version', preview)).value;
  return f;
}

test('cloud-only rollback previews and submits the exact eligible version with a stable token and a serving-version precondition', async () => {
  const f = fixture();
  const preview = await f.preview();
  assert.equal(preview.label, 'Release 3');
  assert.equal(f.writes.length, 0);
  assert.deepEqual(await f.apply(preview), { agentId: input.agentId, targetVersionId: 'v3' });
  await f.apply(preview);
  assert.deepEqual(f.pages, [2, 2, 2]);
  assert.deepEqual(f.checks, Array.from({ length: 3 }, () => ['rollback', input.agentId, f.scope]));
  assert.deepEqual(f.writes[0], { id: input.agentId, scope: f.scope, requestId: preview.requestId,
    body: { TargetVersionId: 'v3', ExpectedVersionId: 'v1', ClientToken: preview.requestId } });
  assert.deepEqual(f.writes[1], f.writes[0]);
});

test('rollback confirmation fails closed on IAM loss, stale scope, runtime or version changes and tampered previews', async () => {
  for (const [modify, code] of [
    [f => { f.allowed = false; }, 'DEPLOYMENT_PERMISSION_DENIED'],
    [f => { f.scope = 'account-b'; }],
    [f => { f.detail.Basic.AgentId = 'ar-other'; }],
    [f => { f.detail.Deployment.DeploymentType = 'Container'; }],
    [f => { f.detail.DeploymentState.DesiredVersionId = 'v2'; }],
    [f => { f.detail.DeploymentState.ObservedVersionId = 'v2'; }],
    [f => { f.detail.DeploymentState.Ready = false; }],
    [f => { f.detail.Basic.Status = 'UPDATING'; }],
    [f => { f.target.CanRollback = false; }],
    [f => { f.target.Status = 'current'; }],
    [f => { f.target.VersionId = 'v4'; }],
    [(_, preview) => { preview.page = 1; }],
    [(_, preview) => { preview.previewId = 'untrusted'; }],
    [(_, preview) => { preview.targetVersionId = preview.expectedVersionId; }],
  ]) {
    const f = fixture(), preview = await f.preview();
    modify(f, preview);
    await assert.rejects(f.apply(preview), { code: code || 'DEPLOYMENT_PREVIEW_STALE' });
    assert.equal(f.writes.length, 0);
  }
});

test('a mismatched platform acknowledgement remains unconfirmed', async () => {
  const f = fixture(), preview = await f.preview();
  f.response.TargetVersionId = 'v2';
  await assert.rejects(f.apply(preview), { code: 'DEPLOYMENT_UPDATE_UNCONFIRMED' });
  assert.equal(f.writes.length, 1);
});
