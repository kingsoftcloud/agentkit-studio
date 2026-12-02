import test from 'node:test';
import assert from 'node:assert/strict';
import { createControlPlaneDispatcher } from '../src/host/routes/dispatcher.mjs';
import { createDeploymentRoutes } from '../src/host/routes/deployments.mjs';
import { createProductClient } from '../src/remote/control-client.mjs';
import { sha256 } from '../src/portable-resources.mjs';

const logical = 'ar-release-stable';
const next = 'ar-release-candidate';
const dep = 'dep_' + 'd'.repeat(32);
const buildId = 'build_' + 'b'.repeat(20);
const verificationId = '11111111-1111-4111-8111-111111111111';
const otherVerification = '22222222-2222-4222-8222-222222222222';
const stability = { AgentId: logical, RuntimeId: 'runtime-stable', VersionId: 'version-stable', ManifestSha256: 'a'.repeat(64) };
const frozen = { AgentId: next, RuntimeId: 'runtime-candidate', VersionId: 'version-candidate', ManifestSha256: 'b'.repeat(64) };
const DefinitionJson = JSON.stringify({ spec: { instructions: { task: 'not part of the renderer response' } } });
const DefinitionSha256 = sha256(DefinitionJson);
const owner = 'owner-uuid';
const env = 'isolated';
const releaseId = 'release-candidate';
const historyContract = 'agentengine.studio-release-history/v1';
const statusContract = 'agentengine.studio-release-route/v1';
const input = { deploymentId: dep, verificationId };

function historyRow(target, id, generation, { status = 'applied', verification = otherVerification, origin = 'studio', expected } = {}) {
  return { ReleaseId: id, Generation: generation, Status: status, CreatedAt: '2026-12-01T02:00:00Z',
    ...(expected === undefined ? {} : { ExpectedGeneration: expected }),
    ...(status === 'failed' ? { FailedAt: '2026-12-01T02:01:00Z', FailureCode: 'RELEASE_ROUTE_FENCED' } : {}),
    AppliedAt: status === 'applied' ? '2026-12-01T02:01:00Z' : null, Candidate: target,
    Targets: [{ ...target, Weight: 100 }], VerificationId: verification, BuildId: buildId, Origin: origin,
    CreatedBy: owner, RollbackToReleaseId: null };
}

function setup({ first = false, attempts = false } = {}) {
  const target = first ? stability : frozen;
  const identity = { accountId: '123', userUuid: owner };
  const current = { id: dep, cloudAgentId: target.AgentId, agentId: 'ar-local-1234567890abcdef', state: 'READY', buildId,
    versionId: 'initial', runtime: 'dsh-native', deploymentType: 'ManagedRuntime', identity, environment: env,
    ...(first ? {} : { formalReleaseLogicalAgentId: logical }) };
  const stableRecord = { ...current, id: 'dep_' + 'e'.repeat(32), cloudAgentId: logical, formalReleaseLogicalAgentId: undefined };
  const prior = historyRow(stability, 'release-stable', 1);
  const state = { receipts: first ? [current] : [current, stableRecord], writes: [], verifyReads: 0,
    configuredScope: 'credential', capability: true, effective: first ? null : prior, pending: null, created: null, uncertain: null, failed: [],
    archiveReads: [] };
  const proof = { id: verificationId, status: 'passed', source: 'cloud', current: true, by: owner, environment: env,
    deploymentId: dep, cloudAgentId: target.AgentId, buildId, deploymentVersion: current.versionId,
    versionId: target.VersionId, runtimeId: target.RuntimeId, manifestSha256: target.ManifestSha256,
    runId: 'response', sessionId: 'verify-' + verificationId };
  state.verification = proof;
  const remote = {
    async listReleases() {
      const releases = [state.pending, state.effective, ...state.failed,
        !first && state.effective && state.effective.ReleaseId !== prior.ReleaseId ? prior : null].filter(Boolean);
      return { data: { Contract: historyContract, AgentId: logical, AccountId: identity.accountId, Environment: env,
        RouteSubmissionEnabled: state.capability, Generation: state.effective?.Generation ?? 0,
        ...(state.archiveSupported ? { FrozenBuildArchiveSupported: true } : {}),
        EffectiveReleaseId: state.effective?.ReleaseId ?? null, PendingReleaseId: state.pending?.ReleaseId ?? null,
        ...(attempts ? { LatestAttemptGeneration: Math.max(0, ...releases.map(row => row.Generation)) } : {}),
        Releases: releases } };
    },
    async createRelease(payload, request) {
      state.writes.push({ payload, request });
      const generation = (payload.ExpectedPreviousAttemptGeneration ?? payload.ExpectedGeneration) + 1;
      const id = attempts ? 'release-attempt-' + generation : releaseId;
      if (state.uncertain !== 'missing') state.pending = historyRow(target, id, generation,
        { status: 'pending', verification: state.uncertain === 'other-verification' ? otherVerification : verificationId,
          origin: state.uncertain === 'web' ? 'web' : 'studio', expected: attempts ? payload.ExpectedGeneration : undefined });
      if (state.pending && payload.ExpectedPromotionRevision !== undefined) {
        state.pending.ExpectedPromotionRevision = payload.ExpectedPromotionRevision;
      }
      if (state.pending && payload.RollbackToReleaseId) state.pending.RollbackToReleaseId = payload.RollbackToReleaseId;
      if (state.uncertain === 'fenced') {
        state.failed.push(historyRow(target, id, generation, { status: 'failed', verification: verificationId, expected: payload.ExpectedGeneration }));
        state.pending = null;
      }
      if (state.uncertain) throw Error('private ambiguous response');
      state.created = { Contract: statusContract, AccountId: identity.accountId, AgentId: logical, Environment: env, ReleaseId: id,
        VerificationId: verificationId, ExpectedGeneration: payload.ExpectedGeneration, Generation: generation,
        ...(payload.ExpectedPromotionRevision === undefined ? {} : { ExpectedPromotionRevision: payload.ExpectedPromotionRevision }),
        ...(payload.RollbackToReleaseId ? { RollbackToReleaseId: payload.RollbackToReleaseId } : {}),
        RouteDigest: 'c'.repeat(64), Status: 'pending', Origin: 'studio', Targets: [{ ...target, Weight: 100 }] };
      return { data: state.created };
    },
  };
  const deploymentClientPromise = Promise.resolve({ forAgent(agentId) { assert.equal(agentId, logical); return remote; } });
  const scope = { ...identity, authorityScope: 'private-authority', credentialScope: 'credential', environment: env,
    matchesConfiguration: values => values.scope === state.configuredScope };
  const deployments = async () => ({
    workbenchReleaseScope: async () => scope, workbenchScope: async () => state.configuredScope,
    workbenchReceipts: async () => state.receipts,
    confirmsRestoredReleaseParent: async request => {
      assert.equal(request.agentId, current.agentId);
      assert.equal(request.logicalAgentId, logical);
      assert.equal(request.scope, scope);
      assert.equal(request.history.effectiveReleaseId, state.effective?.ReleaseId);
      return state.restoredParent === true;
    },
    rollbackSource: async payload => {
      assert.equal(payload.cloudAgentId, logical);
      assert.equal(payload.releaseId, state.rollback?.source.releaseId);
      return state.rollback;
    },
    releaseBuildArchive: async input => { state.archiveReads.push(input); return state.archive; },
    verifications: async () => { state.verifyReads++; return { items: [state.verification], cloudAvailable: true }; },
    releaseDefinition: async () => ({ CandidateAgentId: target.AgentId, VersionId: target.VersionId,
      ManifestSha256: target.ManifestSha256, BuildId: buildId, DefinitionJson, DefinitionSha256 }),
  });
  function studio() {
    const dispatch = createControlPlaneDispatcher({ bridge: { signal: new AbortController().signal },
      routes: new Proxy({ deployments: createDeploymentRoutes({ deployments, deploymentClientPromise }) }, { get: (routes, key) => routes[key] || (() => null) }) });
    return createProductClient({ rpc: { call: (_, action, payload, signal) => dispatch(action, payload, signal) } }, { window: { location: { hash: '' } } });
  }
  return { state, studio, scope };
}

test('independent frozen cloud candidate stages one scoped route with restart-safe evidence', async () => {
  const { state, studio, scope } = setup();
  const host = studio();
  const preview = await host.previewDeploymentRelease(input);
  assert.deepEqual(preview, { state: 'ready', logicalAgentId: logical, candidateAgentId: next,
    deploymentId: dep, buildId, versionId: frozen.VersionId, manifestSha256: frozen.ManifestSha256,
    environment: env, verificationId, expectedGeneration: 1, generation: 2, weight: 100, proof: preview.proof });
  assert.match(preview.proof, /^[a-f0-9]{64}$/);
  assert.equal(state.writes.length, 0);

  const confirmation = { ...input, proof: preview.proof };
  const result = await host.submitDeploymentRelease(confirmation);
  assert.equal(result.state, 'pending');
  assert.equal(result.releaseId, releaseId);
  assert.equal(result.proof, undefined);
  assert.doesNotMatch(JSON.stringify(result), /private-authority|not part of the renderer response/);
  assert.equal(state.writes.length, 1);
  const { payload, request } = state.writes[0];
  assert.deepEqual(payload, {
    CandidateAgentId: next, RuntimeId: frozen.RuntimeId, VersionId: frozen.VersionId, ManifestSha256: frozen.ManifestSha256,
    VerificationId: verificationId, BuildId: buildId, DefinitionSha256, DefinitionJson,
    ExpectedGeneration: 1, Weight: 100, Origin: 'studio', ClientToken: payload.ClientToken,
  });
  assert.match(payload.ClientToken, /^studio-release-[a-f0-9]{64}$/);
  assert.equal(request.releaseAuthority, scope);
  assert.deepEqual(await host.submitDeploymentRelease(confirmation), result);
  assert.deepEqual(await studio().previewDeploymentRelease(input), result);
  assert.equal(state.writes.length, 1);

  state.effective = { ...state.pending, Status: 'applied', AppliedAt: '2026-12-01T02:01:00Z' };
  state.pending = null;
  assert.deepEqual(await studio().previewDeploymentRelease(input), { ...result, state: 'applied' });
});

test('capability absence and scope, target, verification or proof changes prevent dispatch', async () => {
  const { state, studio } = setup();
  const host = studio();
  for (const capability of [undefined, 'true', false]) {
    state.capability = capability;
    await assert.rejects(() => host.previewDeploymentRelease(input), { code: 'STUDIO_RELEASE_SUBMISSION_UNAVAILABLE' });
  }
  assert.equal(state.verifyReads, 0);
  state.capability = true;
  await assert.rejects(() => host.previewDeploymentRelease({ ...input, logicalAgentId: next }), { code: 'STUDIO_RELEASE_TARGET_UNAVAILABLE' });
  const original = state.verification;
  state.verification = { ...original, source: 'local' };
  await assert.rejects(() => host.previewDeploymentRelease(input), { code: 'STUDIO_RELEASE_TARGET_UNAVAILABLE' });
  state.verification = original;
  const { proof } = await host.previewDeploymentRelease(input);
  await assert.rejects(() => host.submitDeploymentRelease({ ...input, proof: '0'.repeat(64) }), { code: 'STUDIO_RELEASE_PREVIEW_CHANGED' });
  state.effective = { ...state.effective, Generation: 2 };
  await assert.rejects(() => host.submitDeploymentRelease({ ...input, proof }), { code: 'STUDIO_RELEASE_PREVIEW_CHANGED' });
  assert.equal(state.writes.length, 0);
});

test('a receiptless original remains the publishing scope only while its restored association is authoritative', async () => {
  const { state, studio } = setup();
  const [candidate, stable] = state.receipts;
  state.receipts = [candidate];
  await assert.rejects(studio().previewDeploymentRelease(input), { code: 'STUDIO_RELEASE_TARGET_UNAVAILABLE' });
  assert.equal(state.verifyReads, 0);
  state.restoredParent = true;
  await assert.rejects(studio().previewDeploymentRelease({ ...input, logicalAgentId: next }), { code: 'STUDIO_RELEASE_TARGET_UNAVAILABLE' });
  const host = studio();
  const first = await host.previewDeploymentRelease(input);
  assert.equal(first.logicalAgentId, logical);
  state.restoredParent = false;
  await assert.rejects(host.submitDeploymentRelease({ ...input, proof: first.proof }), { code: 'STUDIO_RELEASE_TARGET_UNAVAILABLE' });
  assert.deepEqual(state.writes, []);
  state.restoredParent = true;
  state.receipts.push({ ...stable, agentId: 'ar-local-fedcba0987654321' });
  await assert.rejects(host.previewDeploymentRelease(input), { code: 'STUDIO_RELEASE_TARGET_UNAVAILABLE' });
  state.receipts = [candidate];
  const preview = await host.previewDeploymentRelease(input);
  const pending = await host.submitDeploymentRelease({ ...input, proof: preview.proof });
  assert.equal(pending.logicalAgentId, logical);
  assert.deepEqual(await studio().previewDeploymentRelease(input), pending);
  assert.equal(state.writes.length, 1);
});

test('a first release is full to its own ready deployment and cannot replace a stable scope without a baseline', async () => {
  const first = setup({ first: true });
  const preview = await first.studio().previewDeploymentRelease(input);
  assert.equal(preview.expectedGeneration, 0);
  assert.equal(preview.candidateAgentId, logical);
  const candidate = setup();
  candidate.state.effective = null;
  await assert.rejects(() => candidate.studio().previewDeploymentRelease(input), { code: 'STUDIO_RELEASE_BASELINE_REQUIRED' });
  assert.equal(candidate.state.writes.length, 0);
});

test('an ambiguous write only reconciles the exact Studio verification and planned route', async () => {
  const accepted = setup();
  accepted.state.uncertain = 'accepted';
  const host = accepted.studio();
  const { proof } = await host.previewDeploymentRelease(input);
  assert.equal((await host.submitDeploymentRelease({ ...input, proof })).releaseId, releaseId);
  for (const uncertain of ['missing', 'other-verification', 'web']) {
    const { state, studio } = setup();
    state.uncertain = uncertain;
    const first = studio();
    const { proof } = await first.previewDeploymentRelease(input);
    const request = { ...input, proof };
    await assert.rejects(() => first.submitDeploymentRelease(request), { code: 'STUDIO_RELEASE_UNCONFIRMED' });
    if (uncertain === 'missing') {
      const reopened = studio();
      const { proof: retry } = await reopened.previewDeploymentRelease(input);
      await assert.rejects(() => reopened.submitDeploymentRelease({ ...input, proof: retry }), { code: 'STUDIO_RELEASE_UNCONFIRMED' });
      assert.equal(state.writes[0].payload.ClientToken, state.writes[1].payload.ClientToken);
    }
  }
});

test('a confirmed failure is read back by a fresh Host and retried only after reviewing a new attempt', async () => {
  const { state, studio } = setup({ first: true, attempts: true });
  state.uncertain = 'fenced';
  const first = studio();
  const preview = await first.previewDeploymentRelease(input);
  const initial = { ...input, proof: preview.proof };
  const failed = await first.submitDeploymentRelease(initial);
  assert.equal(failed.state, 'failed');
  assert.equal(failed.failureCode, 'RELEASE_ROUTE_FENCED');
  assert.equal(failed.generation, 1);
  assert.equal(failed.expectedGeneration, 0);
  assert.equal(state.failed.length, 1);
  assert.equal(state.effective, null);
  assert.deepEqual(await first.submitDeploymentRelease(initial), failed);
  const reopened = studio();
  assert.deepEqual(await reopened.previewDeploymentRelease(input), failed);
  assert.equal(state.writes.length, 1);
  await assert.rejects(reopened.previewDeploymentRelease({ ...input, retryAfterReleaseId: 'unrelated' }),
    { code: 'STUDIO_RELEASE_PREVIEW_CHANGED' });
  const retry = { ...input, retryAfterReleaseId: failed.releaseId };
  const confirmed = await reopened.previewDeploymentRelease(retry);
  assert.equal(confirmed.state, 'ready');
  assert.equal(confirmed.generation, 2);
  assert.equal(confirmed.expectedGeneration, 0);
  await assert.rejects(reopened.submitDeploymentRelease({ ...input, proof: confirmed.proof }),
    { code: 'STUDIO_RELEASE_PREVIEW_CHANGED' });
  const request = { ...retry, proof: confirmed.proof };
  state.uncertain = null;
  const pending = await reopened.submitDeploymentRelease(request);
  assert.equal(pending.state, 'pending');
  assert.equal(pending.generation, 2);
  assert.equal(state.writes.length, 2);
  assert.deepEqual(state.writes.map(({ payload }) => payload.ExpectedPreviousAttemptGeneration), [0, 1]);
  assert.notEqual(state.writes[0].payload.ClientToken, state.writes[1].payload.ClientToken);
  assert.deepEqual(await reopened.submitDeploymentRelease(request), pending);
  assert.equal(state.writes.length, 2);
});

test('an observed canary pause blocks promotion and a fresh preview binds the resumed control revision', async () => {
  const { state, studio } = setup({ attempts: true });
  state.effective = { ...historyRow(frozen, 'release-canary', 2, { origin: 'web', expected: 1 }),
    PromotionRevision: 0, PausedAt: null, Targets: [{ ...frozen, Weight: 10 }, { ...stability, Weight: 90 }] };
  const host = studio();
  const before = await host.previewDeploymentRelease(input);
  assert.equal(before.expectedPromotionRevision, 0);
  state.effective = { ...state.effective, PromotionRevision: 1, PausedAt: '2026-12-02T02:00:00Z' };
  await assert.rejects(host.previewDeploymentRelease(input), { code: 'STUDIO_RELEASE_PROMOTION_PAUSED' });
  await assert.rejects(host.submitDeploymentRelease({ ...input, proof: before.proof }), { code: 'STUDIO_RELEASE_PREVIEW_CHANGED' });
  state.effective = { ...state.effective, PromotionRevision: 2, PausedAt: null };
  await assert.rejects(host.submitDeploymentRelease({ ...input, proof: before.proof }), { code: 'STUDIO_RELEASE_PREVIEW_CHANGED' });
  assert.deepEqual(state.writes, []);
  const resumed = await host.previewDeploymentRelease(input);
  assert.equal(resumed.expectedGeneration, 2);
  assert.equal(resumed.expectedPromotionRevision, 2);
  const confirmation = { ...input, proof: resumed.proof };
  const pending = await host.submitDeploymentRelease(confirmation);
  assert.equal(state.writes[0].payload.ExpectedPromotionRevision, 2);
  assert.deepEqual(await host.submitDeploymentRelease(confirmation), pending);
  assert.deepEqual(await studio().previewDeploymentRelease(input), pending);
  assert.equal(state.writes.length, 1);
});

test('a prepared replacement rolls back a paused release only for the exact historical definition', async () => {
  const { state, studio } = setup({ attempts: true });
  const old = 'release-old-history';
  const canary = { ...frozen, AgentId: 'ar-active-canary', RuntimeId: 'runtime-active-canary' };
  state.effective = { ...historyRow(canary, 'release-paused', 2, { origin: 'web', expected: 1 }),
    PromotionRevision: 1, PausedAt: '2026-12-02T02:00:00Z', Targets: [{ ...canary, Weight: 10 }, { ...stability, Weight: 90 }] };
  const [receipt] = state.receipts;
  receipt.rollbackToReleaseId = old;
  state.rollback = { definition: { metadata: { id: receipt.agentId } },
    source: { releaseId: old, buildId, manifestSha256: frozen.ManifestSha256, definitionSha256: DefinitionSha256 },
    effectiveReleaseId: state.effective.ReleaseId, effectiveGeneration: 2 };
  const host = studio();
  await assert.rejects(host.previewDeploymentRelease(input), { code: 'STUDIO_RELEASE_TARGET_UNAVAILABLE' });
  const intent = { ...input, rollbackToReleaseId: old };
  state.rollback.source.definitionSha256 = 'c'.repeat(64);
  await assert.rejects(host.previewDeploymentRelease(intent), { code: 'STUDIO_RELEASE_PREVIEW_CHANGED' });
  state.rollback.source.definitionSha256 = DefinitionSha256;
  const preview = await host.previewDeploymentRelease(intent);
  assert.equal(preview.rollbackToReleaseId, old);
  assert.deepEqual(state.writes, []);
  const request = { ...intent, proof: preview.proof };
  const pending = await host.submitDeploymentRelease(request);
  assert.equal(pending.state, 'pending');
  assert.equal(pending.rollbackToReleaseId, old);
  assert.equal(state.writes[0].payload.RollbackToReleaseId, old);
  assert.equal(state.writes[0].payload.ExpectedPromotionRevision, 1);
  assert.deepEqual(await studio().previewDeploymentRelease(intent), pending);
  assert.equal(state.writes.length, 1);
});

test('the rollback source read uses the typed product operation and the matching Host route', async () => {
  const payload = { cloudAgentId: logical, releaseId: 'historical-release' };
  const preflight = { ...payload, agentId: 'ar-local-1234567890abcdef', buildId, revision: 2,
    cloudVersionId: 'old-version', manifestSha256: frozen.ManifestSha256 };
  const deployments = async () => ({ async previewRollbackSource(value, signal) {
    assert.deepEqual(value, payload);
    assert.equal(signal.aborted, false);
    return preflight;
  } });
  const routes = { deployments: createDeploymentRoutes({ deployments }) };
  const dispatch = createControlPlaneDispatcher({ bridge: { signal: new AbortController().signal },
    routes: new Proxy(routes, { get: (all, key) => all[key] || (() => null) }) });
  const studio = createProductClient({ rpc: { call: (_, action, data, signal) => dispatch(action, data, signal) } },
    { window: { location: { hash: '' } } });
  assert.deepEqual(await studio.previewRollbackSource(payload), preflight);
});

test('only a confirmed publication to a capable Server sends the original frozen archive', async () => {
  const { state, studio } = setup({ first: true });
  const archive = { IdentityJson: '{}', Sha256: sha256('{}'), CreatedAt: '2026-11-30T02:00:00.000Z' };
  state.archiveSupported = true;
  state.archive = archive;
  const host = studio();
  const preview = await host.previewDeploymentRelease(input);
  assert.deepEqual(state.archiveReads, []);
  assert.equal(preview.FrozenBuild, undefined);
  const outcome = await host.submitDeploymentRelease({ ...input, proof: preview.proof });
  assert.equal(outcome.state, 'pending');
  assert.deepEqual(state.archiveReads, [{ agentId: state.receipts[0].agentId, buildId }]);
  assert.deepEqual(state.writes[0].payload.FrozenBuild, archive);
  assert.equal(outcome.FrozenBuild, undefined);
  await host.submitDeploymentRelease({ ...input, proof: preview.proof });
  assert.equal(state.archiveReads.length, 1);
  assert.equal(state.writes.length, 1);
});
