import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { exportReleaseDefinition } from '../src/agent-draft-recovery.mjs';
import { createCloudReleaseHistory } from '../src/client/pages/cloud-release-history.mjs';
import { createAgentRoutes } from '../src/host/routes/agents.mjs';
import { createControlPlaneDispatcher } from '../src/host/routes/dispatcher.mjs';
import { sha256 } from '../src/portable-resources.mjs';
import { createProductClient } from '../src/remote/control-client.mjs';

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
        return {
          async listReleases({ signal }) {
            calls.push({ agentId, signal });
            if (data instanceof Error) throw data;
            return { data };
          },
          async getReleaseComparison(releaseId, { signal }) { calls.push({ agentId, releaseId, signal }); return { data }; },
        };
      },
    }),
    deployments: async () => ({
      workbenchReleaseScope: async () => ({ accountId: '123', environment: 'isolated', credentialScope: 'scope' }),
      workbenchScope: async () => credentialScope,
    }),
  });
  return { calls, handler, get: signal => handler('agents/release-history', { cloudAgentId: base.AgentId }, signal),
    compare: signal => handler('agents/release-comparison', { cloudAgentId: base.AgentId, releaseId: 'rel-pending' }, signal) };
}

test('cloud workbench reads authoritative pending and effective releases without local deployment records', async () => {
  const api = route({ ...history, ComparisonSupported: true, Releases: [applied, { ...pending, DefinitionJson: 'must not reach the UI' }] });
  const { signal } = new AbortController();
  const { ok, value } = await api.get(signal);
  assert.equal(ok, true);
  assert.deepEqual(api.calls, [{ agentId: base.AgentId, signal }]);
  assert.equal(value.effectiveReleaseId, applied.ReleaseId);
  assert.equal(value.pendingReleaseId, pending.ReleaseId);
  assert.equal(value.comparisonSupported, true);
  assert.deepEqual(value.releases.map(row => row.status), ['pending', 'applied']);
  assert.equal(value.releases[1].createdBy, 'studio-owner');
  assert.equal(value.releases[1].buildId, applied.BuildId);
  assert.deepEqual(value.releases[0].targets.map(target => target.weight), [30, 70]);
  assert.ok(!JSON.stringify(value).includes('must not reach the UI'));
});

function frozenSide(target, releaseId, generation, prompt, model, resources) {
  const snapshot = exportReleaseDefinition({ metadata: { id: 'ar-local-1234567890abcdef', name: 'Agent', local: true, revision: generation },
    spec: { runtime: { type: 'dsh-native' }, instructions: { system: prompt }, bindings: { modelProfileId: model },
      context: { notes: 'outside the comparison projection' } } }, 'build_' + String(generation).repeat(20));
  return { ...target, ReleaseId: releaseId, Generation: generation, ...snapshot, Resources: resources };
}

const comparison = { Contract: 'agentengine.studio-release-comparison/v1', AgentId: base.AgentId, AccountId: '123', Environment: 'isolated',
  ReleaseId: 'rel-pending', Generation: 3, BaselineReleaseId: 'rel-applied', BaselineGeneration: 1,
  Before: frozenSide(base, 'rel-applied', 1, 'old prompt', 'profile-a', { Cpu: 0.5, MemoryMiB: 512, NetworkMode: 'vpc' }),
  After: frozenSide(candidate, 'rel-pending', 3, 'new prompt', 'profile-b', { Cpu: 1, NetworkMode: 'public', Address: 'ignored-host.example.test' }) };

test('compares exact persisted releases across a skipped generation and projects only reviewed fields', async () => {
  const api = route({ ...comparison, FrozenBuild: { IdentityJson: 'never shown in comparison' } });
  const { signal } = new AbortController();
  const { ok, value } = await api.compare(signal);
  assert.equal(ok, true);
  assert.deepEqual(api.calls, [{ agentId: base.AgentId, releaseId: 'rel-pending', signal }]);
  assert.deepEqual(value.before, { releaseId: 'rel-applied', generation: 1, versionId: 'version-base', buildId: 'build_' + '1'.repeat(20), revision: 1 });
  assert.equal(value.after.versionId, 'version-next');
  assert.equal(value.deploymentDetailsIncomplete, true);
  assert.deepEqual(value.changes, [
    { group: '基本信息', label: '模型配置', before: 'profile-a', after: 'profile-b' },
    { group: '基本信息', label: '系统提示词', before: 'old prompt', after: 'new prompt' },
    { group: '实例规格', label: 'CPU（核）', before: '0.5', after: '1' },
    { group: '实例规格', label: '网络', before: 'VPC', after: '公网' },
  ]);
  assert.doesNotMatch(JSON.stringify(value), /outside the comparison|never shown|ignored-host/);
});

test('the typed Product comparison uses the authenticated Host operation', async () => {
  const api = route(comparison);
  const dispatch = createControlPlaneDispatcher({ bridge: { signal: new AbortController().signal },
    routes: new Proxy({ agents: api.handler }, { get: (routes, key) => routes[key] || (() => null) }) });
  const studio = createProductClient({ rpc: { call: (_, action, data, signal) => dispatch(action, data, signal) } },
    { window: { location: { hash: '' } } });
  const value = await studio.cloudReleaseComparison(base.AgentId, comparison.ReleaseId);
  assert.equal(value.before.releaseId, applied.ReleaseId);
  assert.equal(value.after.releaseId, comparison.ReleaseId);
  assert.equal(api.calls.length, 1);
  assert.equal(api.calls[0].signal.aborted, false);
});

test('distinguishes a first release or an unrecorded definition from no observed changes', async () => {
  const first = await route({ ...comparison, BaselineReleaseId: null, BaselineGeneration: 0, Before: null }).compare();
  assert.deepEqual([first.value.before, first.value.changes], [null, null]);
  const noDefinition = Object.fromEntries(['BuildId', 'Revision', 'DefinitionFormat', 'DefinitionSha256', 'DefinitionJson'].map(key => [key, null]));
  const missing = await route({ ...comparison, Before: { ...comparison.Before, ...noDefinition } }).compare();
  assert.equal(missing.value.before.releaseId, 'rel-applied');
  assert.equal(missing.value.before.revision, null);
  assert.equal(missing.value.changes, null);
  const unchanged = await route({ ...comparison, After: { ...comparison.Before, ReleaseId: comparison.ReleaseId, Generation: comparison.Generation } }).compare();
  assert.deepEqual(unchanged.value.changes, []);
});

test('rejects comparisons with a changed scope, invalid baseline, or unusable or unsafe frozen definition', async () => {
  const unsafe = JSON.parse(comparison.After.DefinitionJson);
  unsafe.spec.bindings.environment = { DEMO: 'unsafe test fixture' };
  const DefinitionJson = JSON.stringify(unsafe);
  for (const api of [route(comparison, 'changed'), route({ ...comparison, AccountId: 'other' }),
    route({ ...comparison, ReleaseId: 'wrong-release' }), route({ ...comparison, BaselineGeneration: 2 }),
    route({ ...comparison, Before: null }), route({ ...comparison, After: { ...comparison.After, DefinitionSha256: 'c'.repeat(64) } }),
    route({ ...comparison, After: { ...comparison.After, DefinitionJson, DefinitionSha256: sha256(DefinitionJson) } }),
  ]) {
    assert.deepEqual(await api.compare(), { ok: false, error: { code: 'CLOUD_RELEASE_COMPARISON_UNAVAILABLE', message: '云端发布变更暂不可读取' } });
  }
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

test('the Host distinguishes a missing release Action from an unavailable preflight', async () => {
  const missing = Object.assign(new Error('invalid action'), { code: 'SERVER_ACTION_NOT_REGISTERED' });
  assert.equal((await route(missing).get()).error.code, 'CLOUD_RELEASE_HISTORY_UNSUPPORTED');
  assert.equal((await route(new Error('temporary outage')).get()).error.code, 'CLOUD_RELEASE_HISTORY_UNAVAILABLE');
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
