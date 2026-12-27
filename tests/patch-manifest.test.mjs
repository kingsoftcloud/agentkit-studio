import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkPatchManifest, validatePatchManifest } from '../scripts/check-patch-manifest.mjs';
import { packageDesktop } from '../scripts/package-desktop.mjs';
import { dshPin } from '../scripts/dsh-pin.mjs';

const directory = new URL(`../${dshPin.patchDirectory}/`, import.meta.url);
async function inputs() {
  const manifest = JSON.parse(await readFile(new URL('manifest.json', directory), 'utf8'));
  const files = new Map(await Promise.all((await readdir(directory)).filter(name => name.endsWith('.patch')).map(async name => [name, await readFile(new URL(name, directory))])));
  return { manifest, files };
}
const invalid = error => error.code === 'PATCH_MANIFEST_INVALID';

test('all shipped patches have exact content, paths, ordered dependencies and verification ownership', async () => {
  const { manifest, report } = await checkPatchManifest(fileURLToPath(directory));
  const modified = new Set(manifest.patches.flatMap(patch => patch.affectedFiles));
  assert.equal(report.patches, manifest.patches.length);
  assert.equal(report.paths, modified.size);
  for (const path of modified) {
    if (/\.spec\.[cm]?[jt]sx?$/.test(path)) assert.ok(report.hostTests.includes(path), path);
  }
  assert.ok(report.hostTests.includes('packages/computer-use/app-cast/tests/helper.host.spec.ts'));
  assert.ok(report.hostTests.includes('packages/boot/app-boot/tests/profile-resolution.spec.ts'));
  assert.ok(report.hostTests.includes('apps/desktop/tests/preload-app.spec.ts'));
  assert.ok(report.hostTests.includes('packages/boot/app-boot/tests/profile.spec.ts'));
  assert.ok(report.hostTests.includes('apps/desktop/tests/local-macos-package.spec.ts'));
  assert.ok(report.hostTests.includes('apps/desktop/tests/product-branding.spec.ts'));
  assert.ok(report.hostTests.includes('packages/context/agent-instructions/tests/agent-instructions.spec.ts'));
  assert.ok(report.hostTests.includes('packages/core/tool-registry-ptc/tests/ptc-calls.spec.ts'));
  assert.ok(report.hostTests.includes('packages/core/tool-registry-ptc/tests/ptc.spec.ts'));
  assert.ok(report.hostTests.includes('packages/util/values/tests/raw-number.spec.ts'));
  assert.ok(report.hostTests.includes('apps/desktop/tests/studio-telemetry.spec.ts'));
  assert.ok(report.hostTests.includes('packages/client/ui-workspace/tests/apply.client.spec.ts'));
  assert.ok(report.hostTests.includes('apps/desktop/tests/project-manager.spec.ts'));
  assert.ok(report.hostTests.includes('apps/desktop/tests/plugin-alignment-log.spec.ts'));
  assert.ok(report.hostTests.includes('packages/core/session-store/tests/session.spec.ts'));
  assert.ok(report.hostTests.includes('packages/api/settings-controller/tests/models.host.spec.ts'));
  assert.ok(report.hostTests.includes('packages/core/tools/tests/caller-options.spec.ts'));
  assert.ok(report.hostTests.includes('packages/boot/plugin-manager/tests/desktop-package-recovery.spec.ts'));
  assert.ok(report.hostTests.includes('packages/client/ui-chat/tests/chat-view.client.spec.tsx'));
  assert.ok(report.hostTests.includes('packages/client/ui-sidebar-browser/tests/browser-body.client.spec.tsx'));
  assert.ok(report.hostTests.includes('packages/client/ui-sidebar-right/tests/seat.client.spec.tsx'));
  assert.ok(report.hostTests.includes('packages/util/plugin-market-index/tests/plugin-market-index.spec.ts'));
  assert.ok(report.hostTests.includes('apps/desktop-host/tests/plugin-market-default.spec.ts'));
  assert.ok(report.hostTests.includes('packages/llm/llm-pi-ai/tests/adapter.spec.ts'));
  assert.ok(report.hostTests.includes('packages/llm/llm-pi-ai/tests/catalog.spec.ts'));
  assert.ok(report.hostTests.includes('packages/llm/llm/tests/service.spec.ts'));
  assert.ok(report.hostTests.includes('packages/client/ui-model-selection/tests/model-select.client.spec.tsx'));
  assert.ok(report.hostTests.includes('packages/client/ui-approval/tests/ui-approval.client.spec.tsx'));
  assert.ok(report.hostTests.includes('packages/llm/token-meter/tests/token-usage-projection.spec.ts'));
  assert.deepEqual(report.nativeTests, ['native/system/test/flock.test.js']);
});

test('generated catalogs have one final owner after their source changes', async () => {
  const { manifest: { patches } } = await inputs();
  const projection = patches.find(patch => patch.id === '108');
  assert.equal(projection.category, 'generated-docs');
  for (const producer of ['026', '079', '080', '085', '091', '105']) {
    assert.ok(projection.dependsOn.includes(producer), producer);
  }
  for (const path of [
    'packages/extensions/cordis-host-runner/src/api-catalog.ts',
    'packages/extensions/cordis-client-runner/src/client/slot-catalog.ts',
    'docs/persistence-schema.json',
  ]) {
    const owners = patches.filter(patch => patch.affectedFiles.includes(path));
    assert.deepEqual(owners.map(owner => owner.id), [projection.id], path);
  }
  assert.ok(projection.affectedFiles.every(path => path.startsWith('docs/') || path.endsWith('-catalog.ts')));
});

test('native sidebar selection stays upstream and its lifecycle is covered by the global panel gates', async () => {
  const { manifest } = await inputs();
  const { patches, retired } = manifest;
  const sidebar = 'packages/client/ui-sidebar/';
  assert.ok(retired.some(entry => entry.id === '004' && entry.equivalence?.baseCommit === manifest.baseCommit));
  assert.ok(!patches.some(entry => entry.affectedFiles.includes(sidebar + 'src/client/SidebarRoot.tsx')));
  const tests = patches.find(entry => entry.id === '085').verification.hostTests;
  for (const file of ['panel-list', 'sidebar-root']) {
    assert.ok(tests.includes(sidebar + 'tests/' + file + '.client.spec.tsx'));
  }
});

test('consolidation records identify live owners and retain their historical tree', async () => {
  const { manifest, files } = await inputs();
  const moved = manifest.retired.filter(entry => entry.equivalence?.replacements);
  assert.equal(moved.length, 26);
  const record = moved[0].equivalence;
  const owners = record.replacements;
  for (const invalidOwners of [[], [moved[0].id], ['999'], [...owners, ...owners]]) {
    record.replacements = invalidOwners;
    assert.throws(() => validatePatchManifest(manifest, files), /invalid consolidated patch references/);
  }
  record.replacements = owners;
  record.patchedTree = 'unknown';
  assert.throws(() => validatePatchManifest(manifest, files), /invalid consolidated patch references/);
});

test('unregistered patch files and modified content cannot enter a build', async () => {
  const { manifest, files } = await inputs();
  files.set('099-unreviewed.patch', Buffer.from('unreviewed'));
  assert.throws(() => validatePatchManifest(manifest, files), invalid);
  files.delete('099-unreviewed.patch'); files.set(manifest.patches[0].file, Buffer.from('changed'));
  assert.throws(() => validatePatchManifest(manifest, files), invalid);
});

test('mixed baselines and undeclared modified paths fail admission', async () => {
  const { manifest, files } = await inputs();
  assert.throws(() => validatePatchManifest(manifest, files, { baseCommit: '0'.repeat(40) }), invalid);
  manifest.patches[0].affectedFiles = ['unregistered.ts'];
  assert.throws(() => validatePatchManifest(manifest, files), invalid);
});

test('cyclic and forward dependencies are rejected before application', async () => {
  const { manifest, files } = await inputs();
  manifest.patches[0].dependsOn = [manifest.patches[1].id];
  assert.throws(() => validatePatchManifest(manifest, files), /appears later/);
  manifest.patches[1].dependsOn = [manifest.patches[0].id];
  assert.throws(() => validatePatchManifest(manifest, files), /cyclic/);
});

test('shared modified files require explicit dependency ancestry', async () => {
  const { manifest, files } = await inputs();
  manifest.patches.find(entry => entry.id === '035').dependsOn = [];
  assert.throws(() => validatePatchManifest(manifest, files), /undeclared file-order/);
});

test('host test paths cannot inject runner options or escape the checkout', async () => {
  const { manifest, files } = await inputs();
  for (const path of ['--config=other.spec.ts', '../outside.spec.ts', 'C:/outside.spec.ts', 'apps\\outside.spec.ts']) {
    manifest.patches[0].verification.hostTests = [path];
    assert.throws(() => validatePatchManifest(manifest, files), invalid);
  }
});

test('native owner tests are explicit and confined to the native system test directory', async () => {
  const { manifest, files } = await inputs();
  const checks = manifest.patches[0].verification;
  checks.nativeTests = ['native/system/test/flock.test.js'];
  assert.deepEqual(validatePatchManifest(manifest, files).nativeTests, checks.nativeTests);
  for (const path of ['--eval=run()', '../outside.test.js', 'native/system/test/../flock.test.js', 'scripts/other.test.js', 'native/system/test/fixture.js']) {
    checks.nativeTests = [path];
    assert.throws(() => validatePatchManifest(manifest, files), invalid);
  }
  checks.nativeTests = 'native/system/test/flock.test.js';
  assert.throws(() => validatePatchManifest(manifest, files), invalid);
});

test('missing exit conditions and unknown verification cannot be admitted', async () => {
  const { manifest, files } = await inputs();
  manifest.patches[0].removeWhen = '';
  assert.throws(() => validatePatchManifest(manifest, files), invalid);
  manifest.patches[0].removeWhen = 'Equivalent behavior verified upstream';
  manifest.patches[0].verification.integrations = ['does-not-exist'];
  assert.throws(() => validatePatchManifest(manifest, files), /unknown verification/);
  manifest.patches[0].verification.integrations = ['toString'];
  assert.throws(() => validatePatchManifest(manifest, files), /unknown verification/);
});

test('desktop packaging refuses invalid compatibility inputs before cloning or launching tools', async t => {
  const patches = await mkdtemp(join(tmpdir(), 'studio-manifest-admission-'));
  t.after(() => rm(patches, { recursive: true, force: true }));
  await writeFile(join(patches, 'manifest.json'), '{"schemaVersion":1,"baseCommit":"wrong"}');
  await assert.rejects(packageDesktop({ patches, source: 'must-not-be-cloned', output: 'must-not-be-created', target: 'win-x64', unsigned: true, commit: '0'.repeat(40) }), invalid);
});
