import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createCloudReleaseHistory } from '../src/client/pages/cloud-release-history.mjs';
import { createAgentRoutes } from '../src/host/routes/agents.mjs';

const base = { AgentId: 'ar-release-base', RuntimeId: 'runtime-base', VersionId: 'version-base', ManifestSha256: 'a'.repeat(64) };
const candidate = { AgentId: 'ar-release-next', RuntimeId: 'runtime-next', VersionId: 'version-next', ManifestSha256: 'b'.repeat(64) };
const applied = { ReleaseId: 'rel-applied', Generation: 1, Status: 'applied', CreatedAt: '2026-12-01T02:00:00Z',
  AppliedAt: '2026-12-01T02:01:00Z', Candidate: base, Targets: [{ ...base, Weight: 100 }],
  CreatedBy: 'studio-owner', BuildId: 'build_' + 'b'.repeat(20), RollbackToReleaseId: null };
const pending = { ReleaseId: 'rel-pending', Generation: 2, Status: 'pending', CreatedAt: '2026-12-01T02:02:00Z',
  AppliedAt: null, Candidate: candidate, Targets: [{ ...candidate, Weight: 30 }, { ...base, Weight: 70 }], RollbackToReleaseId: null };
const history = { Contract: 'agentengine.studio-release-history/v1', AgentId: base.AgentId, AccountId: '123', Environment: 'isolated',
  Generation: 1, EffectiveReleaseId: applied.ReleaseId, PendingReleaseId: pending.ReleaseId, Releases: [applied, pending] };

function route(data, credentialScope = 'scope') {
  const calls = [];
  const handler = createAgentRoutes({
    serverClientPromise: Promise.resolve({}),
    deploymentClientPromise: Promise.resolve({
      forAgent(agentId) {
        return { async listReleases({ signal }) {
          calls.push({ agentId, signal });
          return { data };
        } };
      },
    }),
    deployments: async () => ({
      workbenchReleaseScope: async () => ({ accountId: '123', environment: 'isolated', credentialScope: 'scope' }),
      workbenchScope: async () => credentialScope,
    }),
  });
  return { calls, get: signal => handler('agents/release-history', { cloudAgentId: base.AgentId }, signal) };
}

test('cloud workbench reads authoritative pending and effective releases without local deployment records', async () => {
  const api = route({ ...history, Releases: [applied, { ...pending, DefinitionJson: 'must not reach the UI' }] });
  const { signal } = new AbortController();
  const { ok, value } = await api.get(signal);
  assert.equal(ok, true);
  assert.deepEqual(api.calls, [{ agentId: base.AgentId, signal }]);
  assert.equal(value.effectiveReleaseId, applied.ReleaseId);
  assert.equal(value.pendingReleaseId, pending.ReleaseId);
  assert.deepEqual(value.releases.map(row => row.status), ['pending', 'applied']);
  assert.equal(value.releases[1].createdBy, 'studio-owner');
  assert.equal(value.releases[1].buildId, applied.BuildId);
  assert.deepEqual(value.releases[0].targets.map(target => target.weight), [30, 70]);
  assert.ok(!JSON.stringify(value).includes('must not reach the UI'));
});

test('a verified owner can read an empty release history before publishing', async () => {
  const response = await route({ ...history, Generation: 0, EffectiveReleaseId: null, PendingReleaseId: null, Releases: [] }).get();
  assert.deepEqual(response.value, { agentId: base.AgentId, environment: 'isolated', generation: 0, releases: [],
    effectiveReleaseId: null, pendingReleaseId: null });
});

test('cloud history refuses a stale scope, a foreign response or a mixed pending head', async () => {
  for (const api of [
    route(history, 'changed'),
    route({ ...history, AccountId: 'foreign' }),
    route({ ...history, Environment: 'wrong-env' }),
    route({ ...history, EffectiveReleaseId: pending.ReleaseId }),
    route({ ...history, Releases: [applied, { ...pending, Targets: [{ ...candidate, Weight: 30 }] }] }),
  ]) {
    const result = await api.get();
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'CLOUD_RELEASE_HISTORY_UNAVAILABLE');
  }
});

test('the panel distinguishes planned canary weight from effective full traffic', async () => {
  const { value } = await route(history).get();
  const state = [{ cloudAgentId: base.AgentId, attempt: 0, value }, 0];
  const Panel = createCloudReleaseHistory({
    ui: { React: { createElement, useEffect() {}, useState: () => [state.shift()] }, EmptyState: 'div' },
    hostRemote: {},
  });
  const markup = renderToStaticMarkup(Panel({ cloudAgentId: base.AgentId }));
  assert.match(markup, /待切流[^]*计划流量分配[^]*30%[^]*70%/);
  assert.match(markup, /已全量[^]*该次发布的流量分配[^]*100%/);
  assert.doesNotMatch(markup, /灰度中/);
});

test('a fenced failure stays in history while a new generation waits and the original is still effective', async () => {
  const failed = { ...pending, ReleaseId: 'rel-failed', Status: 'failed', ExpectedGeneration: 1,
    FailureCode: 'RELEASE_ROUTE_FENCED', FailedAt: '2026-12-01T02:03:00Z' };
  const newer = { ...pending, Generation: 3, ExpectedGeneration: 1 };
  const data = { ...history, LatestAttemptGeneration: 3, Releases: [newer, failed], HeadReleases: [applied] };
  const { ok, value } = await route(data).get();
  assert.equal(ok, true);
  assert.equal(value.effectiveReleaseId, applied.ReleaseId);
  assert.equal(value.pendingReleaseId, pending.ReleaseId);
  assert.equal(value.generation, 1);
  assert.equal(value.latestAttemptGeneration, 3);
  assert.deepEqual(value.releases.map(row => [row.status, row.generation, row.expectedGeneration]),
    [['pending', 3, 1], ['failed', 2, 1], ['applied', 1, 0]]);
  const invalid = await route({ ...data, Releases: [newer, { ...failed, FailureCode: 'TIMEOUT' }] }).get();
  assert.equal(invalid.ok, false);
  const state = [{ cloudAgentId: base.AgentId, attempt: 0, value }, 0];
  const Panel = createCloudReleaseHistory({
    ui: { React: { createElement, useEffect() {}, useState: () => [state.shift()] }, EmptyState: 'div' },
    hostRemote: {},
  });
  const markup = renderToStaticMarkup(Panel({ cloudAgentId: base.AgentId }));
  assert.match(markup, /发布失败[^]*失败时间[^]*计划流量分配/);
  assert.match(markup, /已全量/);
});

test('paused canary history retains the observed split and labels it without projecting a restore definition', async () => {
  const paused = { ...pending, Status: 'applied', ExpectedGeneration: 1, AppliedAt: '2026-12-01T02:01:00Z',
    PromotionRevision: 1, PausedAt: '2026-12-01T02:05:00Z', ExpectedPromotionRevision: 0 };
  const data = { ...history, Generation: 2, LatestAttemptGeneration: 2, EffectiveReleaseId: paused.ReleaseId, PendingReleaseId: null,
    Releases: [paused, applied] };
  const { ok, value } = await route(data).get();
  assert.equal(ok, true);
  assert.equal(value.effectiveReleaseId, paused.ReleaseId);
  assert.equal(value.promotionPaused, true);
  assert.equal(value.releases[0].promotionRevision, 1);
  assert.equal(value.releases[0].expectedPromotionRevision, 0);
  const state = [{ cloudAgentId: base.AgentId, attempt: 0, value }, 0];
  const Panel = createCloudReleaseHistory({
    ui: { React: { createElement, useEffect() {}, useState: () => [state.shift()] }, EmptyState: 'div' },
    hostRemote: {},
  });
  const markup = renderToStaticMarkup(Panel({ cloudAgentId: base.AgentId }));
  assert.match(markup, /线上流量保持原分配[^]*已暂停放量[^]*30%[^]*70%/);
  const badMetadata = await route({ ...data, Releases: [{ ...paused, PromotionRevision: 0 }, applied] }).get();
  assert.equal(badMetadata.ok, false);
});
