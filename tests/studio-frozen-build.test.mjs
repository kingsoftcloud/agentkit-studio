import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { createStudioBuild } from '../src/studio-build.mjs';
import { exportReleaseDefinition } from '../src/agent-draft-recovery.mjs';
import { readZipFiles } from '../src/zip.mjs';

const agentId = 'ar-local-0123456789abcdef';
const agentName = '发布 Agent';
const revision = 4;
const now = '2026-12-02T08:00:00.000Z';

function input() {
  const bindings = { modelProfileId: 'studio-model', modelProfileIds: ['studio-model'], skills: [], plugins: [] };
  return { agentId, agentName, revision, bindings,
    metadata: { id: agentId, name: agentName, description: '测试发布', local: true, revision, createdAt: now, updatedAt: now },
    spec: { runtime: { type: 'dsh-native' }, instructions: { system: '固定指令' }, bindings } };
}

async function workspaces(t) {
  const root = await mkdtemp(join(tmpdir(), 'studio-frozen-build-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const original = createStudioBuild({ storeDir: join(root, 'original') });
  const destination = join(root, 'destination');
  const restored = createStudioBuild({ storeDir: destination });
  return { original, restored, destination };
}

async function archive(original, buildInput = input()) {
  const { id: buildId } = await original.build(buildInput);
  const record = await original.resolve(agentId, buildId);
  const { DefinitionSha256: definitionSha256 } = exportReleaseDefinition(record, buildId);
  const FrozenBuild = await original.exportFrozenBuild(agentId, buildId);
  return { record, payload: { agentId, buildId, definitionSha256, FrozenBuild } };
}

test('a second workspace installs the exact Build identity without local draft or Build history', async t => {
  const { original, restored, destination } = await workspaces(t);
  const { record, payload } = await archive(original);
  await assert.rejects(restored.resolve(agentId, payload.buildId), { code: 'BUILD_NOT_FOUND' });
  const [first, repeated] = await Promise.all([restored.importFrozenBuild(payload), restored.importFrozenBuild(payload)]);
  assert.deepEqual(first, record);
  assert.deepEqual(repeated, record);
  assert.deepEqual(await restored.resolve(agentId, payload.buildId), record);
  assert.deepEqual(await restored.exportFrozenBuild(agentId, payload.buildId), payload.FrozenBuild);
  const restoredPath = await restored.artifactPath(agentId, payload.buildId);
  const originalPath = await original.artifactPath(agentId, payload.buildId);
  assert.deepEqual(readZipFiles(await readFile(restoredPath)), readZipFiles(await readFile(originalPath)));
  assert.equal((await stat(restoredPath)).mode & 0o777, 0o600);
  assert.deepEqual(await readdir(destination), ['dist']);
  assert.deepEqual(await readdir(dirname(dirname(restoredPath))), [payload.buildId]);
  assert.deepEqual(await restored.list(agentId), []);
});

test('a restored draft keeps its safe source metadata when the next Build is archived', async t => {
  const { original, restored } = await workspaces(t);
  const buildInput = input();
  buildInput.metadata.restoreSource = { type: 'release', cloudAgentId: 'ar-cloud', candidateAgentId: 'ar-candidate',
    releaseId: 'release-2', releaseGeneration: 2, runtimeId: 'runtime-2', cloudVersionId: 'version-2',
    manifestSha256: 'a'.repeat(64), buildId: `build_${'a'.repeat(20)}`, revision: 3, environment: 'test',
    definitionSha256: 'b'.repeat(64), authorityScope: 'c'.repeat(64) };
  const { payload } = await archive(original, buildInput);
  const record = await restored.importFrozenBuild(payload);
  assert.deepEqual(record.metadata.restoreSource, buildInput.metadata.restoreSource);
});

test('wrong authority, archive bytes or format leave the target workspace untouched', async t => {
  const { original, restored, destination } = await workspaces(t);
  const { payload } = await archive(original);
  const identity = JSON.parse(payload.FrozenBuild.IdentityJson);
  const withRawIdentity = IdentityJson => {
    const Sha256 = createHash('sha256').update(IdentityJson).digest('hex');
    return { ...payload, buildId: `build_${Sha256.slice(0, 20)}`, FrozenBuild: { ...payload.FrozenBuild, IdentityJson, Sha256 } };
  };
  const invalid = [
    { ...payload, agentId: 'ar-local-abcdef0123456789' },
    { ...payload, definitionSha256: '0'.repeat(64) },
    { ...payload, FrozenBuild: { ...payload.FrozenBuild, Sha256: '0'.repeat(64) } },
    { ...payload, FrozenBuild: { ...payload.FrozenBuild, CreatedAt: '../../escape' } },
    withRawIdentity(`${payload.FrozenBuild.IdentityJson}\n`),
    withRawIdentity(`{"format":"duplicate",${payload.FrozenBuild.IdentityJson.slice(1)}`),
    withRawIdentity(JSON.stringify({ ...identity, format: 'agentkit.agent-bundle/v2' })),
    withRawIdentity(JSON.stringify({ ...identity, spec: { ...identity.spec, description: 'x'.repeat(256 * 1024) } })),
  ];
  for (const request of invalid) await assert.rejects(restored.importFrozenBuild(request), { code: 'BUILD_ARCHIVE_INVALID' });
  await assert.rejects(stat(destination), { code: 'ENOENT' });
});

test('unsafe local definitions continue to build but cannot be published as frozen Build archives', async t => {
  const { original } = await workspaces(t);
  const invalid = [
    snapshot => { snapshot.metadata.teamRole = { id: 'team-role' }; },
    snapshot => { snapshot.metadata.restoreSource = { cloudAgentId: 'ar-cloud', token: 'fixture-token' }; },
    snapshot => { snapshot.spec.runtime.password = 'fixture-password'; },
    snapshot => { snapshot.spec.runtime.cwd = '/workspace/private'; },
    snapshot => { snapshot.spec.runtime.service = 'https://example.net/config?token=fixture-token'; },
    snapshot => { snapshot.spec.bindings = { modelProfileId: 'different-model' }; },
  ];
  for (const change of invalid) {
    const snapshot = input();
    change(snapshot);
    const { id: buildId } = await original.build(snapshot);
    await assert.rejects(original.exportFrozenBuild(agentId, buildId), { code: 'BUILD_ARCHIVE_UNSUPPORTED' });
  }
});

test('import refuses a corrupt artifact or a symlinked Build directory without replacing either', async t => {
  const { original, restored, destination } = await workspaces(t);
  const { payload } = await archive(original);
  const path = await restored.artifactPath(agentId, payload.buildId);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, 'corrupt local file');
  await assert.rejects(restored.importFrozenBuild(payload), { code: 'BUILD_ARTIFACT_INVALID' });
  assert.equal(await readFile(path, 'utf8'), 'corrupt local file');
  await rm(dirname(path), { recursive: true });
  const elsewhere = join(destination, 'outside-build-dir');
  await mkdir(elsewhere);
  await symlink(elsewhere, dirname(path), 'dir');
  await assert.rejects(restored.importFrozenBuild(payload), { code: 'BUILD_ARCHIVE_INVALID' });
  assert.deepEqual(await readdir(elsewhere), []);
});
