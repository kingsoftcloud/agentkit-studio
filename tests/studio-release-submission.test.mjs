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

function historyRow(target, id, generation, { status = 'applied', verification = otherVerification, origin = 'studio' } = {}) {
  return { ReleaseId: id, Generation: generation, Status: status, CreatedAt: '2026-12-01T02:00:00Z',
    AppliedAt: status === 'applied' ? '2026-12-01T02:01:00Z' : null, Candidate: target,
    Targets: [{ ...target, Weight: 100 }], VerificationId: verification, BuildId: buildId, Origin: origin,
    CreatedBy: owner, RollbackToReleaseId: null };
}

function setup({ first = false } = {}) {
  const target = first ? stability : frozen;
  const identity = { accountId: '123', userUuid: owner };
  const current = { id: dep, cloudAgentId: target.AgentId, agentId: 'ar-local-1234567890abcdef', state: 'READY', buildId,
    versionId: 'initial', runtime: 'dsh-native', deploymentType: 'ManagedRuntime', identity, environment: env,
    ...(first ? {} : { formalReleaseLogicalAgentId: logical }) };
  const stableRecord = { ...current, id: 'dep_' + 'e'.repeat(32), cloudAgentId: logical, formalReleaseLogicalAgentId: undefined };
  const prior = historyRow(stability, 'release-stable', 1);
  const state = { receipts: first ? [current] : [current, stableRecord], writes: [], verifyReads: 0,
    configuredScope: 'credential', capability: true, effective: first ? null : prior, pending: null, created: null, uncertain: null };
  const proof = { id: verificationId, status: 'passed', source: 'cloud', current: true, by: owner, environment: env,
    deploymentId: dep, cloudAgentId: target.AgentId, buildId, deploymentVersion: current.versionId,
    versionId: target.VersionId, runtimeId: target.RuntimeId, manifestSha256: target.ManifestSha256,
    runId: 'response', sessionId: 'verify-' + verificationId };
  state.verification = proof;
  const remote = {
    async listReleases() {
      return { data: { Contract: historyContract, AgentId: logical, AccountId: identity.accountId, Environment: env,
        RouteSubmissionEnabled: state.capability, Generation: state.effective?.Generation ?? 0,
        EffectiveReleaseId: state.effective?.ReleaseId ?? null, PendingReleaseId: state.pending?.ReleaseId ?? null,
        Releases: [state.pending, state.effective, !first && state.effective && state.effective.ReleaseId !== prior.ReleaseId ? prior : null]
          .filter(Boolean) } };
    },
    async createRelease(payload, request) {
      state.writes.push({ payload, request });
      if (state.uncertain !== 'missing') state.pending = historyRow(target, releaseId, payload.ExpectedGeneration + 1,
        { status: 'pending', verification: state.uncertain === 'other-verification' ? otherVerification : verificationId,
          origin: state.uncertain === 'web' ? 'web' : 'studio' });
      if (state.uncertain) throw Error('private ambiguous response');
      state.created = { Contract: statusContract, AccountId: identity.accountId, AgentId: logical, Environment: env, ReleaseId: releaseId,
        VerificationId: verificationId, ExpectedGeneration: payload.ExpectedGeneration, Generation: payload.ExpectedGeneration + 1,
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
    environment: env, verificationId, expectedGeneration: 1, weight: 100, proof: preview.proof });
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
