import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parse } from 'yaml';
import { resolveProductInputs, resolveWorkflowDshOutputs, resolveWorkflowProductOutputs, resolveWorkflowSourceOutputs } from '../scripts/product-config.mjs';

test('desktop release and qualification workflows default to development', () => {
  for (const workflow of ['release-desktop', 'release-windows', 'publish-windows', 'qualify-windows-update', 'qualify-macos-onboarding']) {
    const inputs = parse(readFileSync('.github/workflows/' + workflow + '.yml', 'utf8')).on.workflow_dispatch.inputs;
    const channel = inputs.channel ?? inputs.candidate_channel;
    assert.equal(channel.default, 'develop', workflow);
    assert.ok(channel.options.includes('stable'), workflow);
  }
});

test('release inputs default to develop independently of the installed client', () => {
  const defaults = resolveWorkflowProductOutputs({ buildVersion: '', updateOrigin: '', storageOrigin: '', channel: '' });
  const product = resolveProductInputs();
  assert.equal(defaults.name, product.name);
  assert.equal(defaults.app_id, product.appId);
  assert.equal(defaults.update_origin, product.settings.DSH_DESKTOP_UPDATE_ORIGIN);
  assert.equal(product.settings.DSH_DESKTOP_UPDATE_CHANNEL, 'stable');
  assert.equal(defaults.channel, 'develop');
  assert.equal(resolveWorkflowProductOutputs().channel, 'develop');
  assert.equal(resolveWorkflowProductOutputs({ channel: 'stable' }).channel, 'stable');
  assert.equal(defaults.storage_origin, defaults.update_origin);
  const release = resolveWorkflowProductOutputs({ buildVersion: '0.2.0-rc.2.20261015.3', channel: 'develop', updateOrigin: 'https://updates.example.org', storageOrigin: 'https://binaries.example.org' });
  assert.equal(release.channel, 'develop');
  assert.equal(release.build_version, '0.2.0-rc.2.20261015.3');
  assert.equal(release.update_origin, 'https://updates.example.org');
  assert.equal(release.storage_origin, 'https://binaries.example.org');
  assert.throws(() => resolveWorkflowProductOutputs({ channel: 'invalid' }));
});

test('workflow tooling reads the qualified source product instead of its own defaults', t => {
  const directory = mkdtempSync(join(tmpdir(), 'studio-workflow-source-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  mkdirSync(join(directory, 'src'));
  const configuration = JSON.parse(readFileSync('src/product.json', 'utf8'));
  configuration.brand.name = 'Qualified Product'; configuration.desktop.appId = 'org.example.qualified';
  writeFileSync(join(directory, 'src/product.json'), JSON.stringify(configuration));
  writeFileSync(join(directory, 'package.json'), JSON.stringify({ name: '@kingsoftcloud/agentkit-studio', version: '1.2.3' }));
  writeFileSync(join(directory, 'studio.plugin.json'), JSON.stringify({ requiredDsh: '2.3.4' }));
  const values = resolveWorkflowSourceOutputs(directory);
  assert.equal(values.name, 'Qualified Product'); assert.equal(values.app_id, 'org.example.qualified');
  assert.equal(values.plugin_version, '1.2.3'); assert.equal(values.build_version, '2.3.4');
  assert.equal(values.product_definition, 'source');
  delete configuration.copy;
  writeFileSync(join(directory, 'src/product.json'), JSON.stringify(configuration));
  assert.equal(resolveWorkflowSourceOutputs(directory).name, 'Qualified Product', 'schema 1 product definitions before copy overrides remain readable');
});

test('historical signed sources keep their frozen identity and require explicit release parameters', t => {
  const directory = mkdtempSync(join(tmpdir(), 'studio-workflow-legacy-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const metadata = { name: '@kingsoftcloud/agentkit-studio', version: '0.0.1' };
  writeFileSync(join(directory, 'package.json'), JSON.stringify(metadata));
  const inputs = { buildVersion: '0.2.0-rc.2.20261015.3', channel: 'preview', updateOrigin: 'https://historical.example.org' };
  for (const key of ['buildVersion', 'channel', 'updateOrigin']) assert.throws(() => resolveWorkflowSourceOutputs(directory, { ...inputs, [key]: '' }), /explicit/);
  const values = resolveWorkflowSourceOutputs(directory, inputs);
  assert.equal(values.name, 'AgentKit Studio'); assert.equal(values.app_id, 'com.kingsoftcloud.agentkit-studio');
  assert.equal(values.plugin_version, metadata.version); assert.equal(values.update_origin, inputs.updateOrigin);
  assert.equal(values.product_definition, 'legacy-workflow-v1');
  mkdirSync(join(directory, 'src'));
  writeFileSync(join(directory, 'src/product.json'), 'null');
  assert.throws(() => resolveWorkflowSourceOutputs(directory, inputs), /invalid public/);
  rmSync(join(directory, 'src/product.json'));
  metadata.version = '9.0.0'; writeFileSync(join(directory, 'package.json'), JSON.stringify(metadata));
  assert.throws(() => resolveWorkflowSourceOutputs(directory, inputs), /supported/);
});

test('desktop workflows read the DSH version, commit and patches from the selected Studio source', t => {
  const directory = mkdtempSync(join(tmpdir(), 'studio-workflow-dsh-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const ref = 'dsh-v0.2.4-rc.1', version = '0.2.4-rc.1', commit = 'b'.repeat(40);
  const patchDirectory = `patches/${ref}`;
  writeFileSync(join(directory, 'studio.plugin.json'), JSON.stringify({ requiredDsh: version }));
  const pin = { schemaVersion: 1, version, ref, commit, baseCommit: commit, patchDirectory };
  writeFileSync(join(directory, 'dsh-pin.json'), JSON.stringify(pin));
  const outputs = { dsh_ref: ref, dsh_commit: commit, dsh_version: version, dsh_patches: patchDirectory };
  assert.deepEqual(resolveWorkflowDshOutputs(directory), outputs);
  assert.deepEqual(resolveWorkflowDshOutputs(directory, { expectedRef: commit, expectedCommit: commit }), outputs);
  assert.throws(() => resolveWorkflowDshOutputs(directory, { expectedRef: 'dsh-v0.2.2-rc.1' }), /disagrees/);
  assert.throws(() => resolveWorkflowDshOutputs(directory, { expectedCommit: 'a'.repeat(40) }), /disagrees/);
  writeFileSync(join(directory, 'dsh-pin.json'), JSON.stringify({ ...pin, patchDirectory: '../wrong-patches' }));
  assert.throws(() => resolveWorkflowDshOutputs(directory), /invalid DSH pin/);
  rmSync(join(directory, 'dsh-pin.json'));
  assert.throws(() => resolveWorkflowDshOutputs(directory), /ENOENT/);
  assert.deepEqual(resolveWorkflowDshOutputs(directory, { reuseCandidate: true }), {});
  assert.deepEqual(resolveWorkflowDshOutputs(directory, { expectedRef: ref, expectedCommit: commit, reuseCandidate: true }),
    { dsh_ref: ref, dsh_commit: commit });
});

test('workflow output CLI emits only normalized public values and its consumers declare the gate dependency', () => {
  const output = execFileSync(process.execPath, ['scripts/product-config.mjs', 'github-outputs'], { encoding: 'utf8', env: { ...process.env,
    STUDIO_PRODUCT_BUILD_VERSION: '0.2.0-rc.2.20261015.3', STUDIO_PRODUCT_CHANNEL: 'develop',
    STUDIO_PRODUCT_UPDATE_ORIGIN: 'https://updates.example.org', STUDIO_PRODUCT_STORAGE_ORIGIN: '', PRIVATE_TEST_SIGNING_VALUE: 'synthetic-private-marker',
  } });
  const values = Object.fromEntries(output.trim().split('\n').map(line => { const at = line.indexOf('='); return [line.slice(0, at), line.slice(at + 1)]; }));
  assert.equal(values.channel, 'develop');
  assert.equal(values.storage_origin, 'https://updates.example.org');
  assert.ok(!output.includes('synthetic-private-marker'));
  const workflow = parse(readFileSync('.github/workflows/release-desktop.yml', 'utf8'));
  for (const job of Object.values(workflow.jobs)) {
    if (JSON.stringify(job).includes('needs.source-gate.outputs')) assert.ok(job.needs.includes('source-gate'));
  }
  assert.ok(workflow.jobs['source-gate'].steps.find(step => step.id === 'product'));
  assert.equal(workflow.on.workflow_dispatch.inputs.publish_feed.default, false);
});

test('release workflow separates the candidate builds from hosted publication', () => {
  const workflow = parse(readFileSync('.github/workflows/release-desktop.yml', 'utf8'));
  const inputs = workflow.on.workflow_dispatch.inputs;
  // The hosted runner cannot reach KS3, so runner publication is an explicit
  // emergency escape and the candidate build no longer implies it.
  assert.equal(inputs.publish_feed.default, false);
  assert.equal(inputs.publish_from_runner.default, false);
  assert.equal(inputs.queue_windows.default, false);
  assert.equal(inputs.create_github_release.default, false);
  // The Windows candidate is dispatched from source admission, not from the
  // signed macOS result, so one fully serialized build leaves the batch.
  assert.deepEqual(workflow.jobs['queue-windows'].needs, ['source-gate']);
  assert.match(workflow.jobs['queue-windows'].if, /inputs\.publish_feed \|\| inputs\.queue_windows/);
  // A reused candidate accepted its exact source in the build run.
  assert.match(workflow.jobs['web-and-host'].if, /inputs\.candidate_run_id == ''/);
  // Duplicate dispatches for one source serialize instead of racing.
  assert.equal(workflow.concurrency.group, 'agentkit-studio-${{ inputs.studio_ref }}');
  assert.match(workflow.jobs['publish-mac-arm64'].if, /inputs\.publish_feed \|\| inputs\.publish_from_runner/);
  assert.match(workflow.jobs['github-release'].if, /inputs\.create_github_release/);
  // Publication follow-ups may reuse the signed candidate instead of rebuilding.
  assert.match(workflow.jobs['qualify-installed-update'].if, /needs\.macos-arm64\.result == 'skipped' && inputs\.candidate_run_id != ''/);
});

test('desktop qualification and signing use the DSH inputs accepted for the immutable Studio source', () => {
  const workflow = parse(readFileSync('.github/workflows/release-desktop.yml', 'utf8'));
  const { steps, outputs } = workflow.jobs['source-gate'];
  const pin = steps.find(step => step.id === 'product');
  assert.match(pin.run, /github-dsh-outputs/);
  const dshOutput = name => '${{ needs.source-gate.outputs.' + name + ' }}';
  for (const name of ['dsh_ref', 'dsh_commit', 'dsh_version', 'dsh_patches']) {
    assert.equal(outputs[name], '${{ steps.product.outputs.' + name + ' }}');
  }
  const macos = workflow.jobs['macos-arm64'].steps;
  assert.equal(macos.find(step => step.name === 'Checkout pinned DSH').with.ref, dshOutput('dsh_ref'));
  const signed = macos.find(step => step.name === 'Build, sign and notarize Studio');
  assert.equal(signed.env.DSH_COMMIT, dshOutput('dsh_commit'));
  assert.equal(signed.env.DSH_VERSION, dshOutput('dsh_version'));
  assert.ok(signed.env.PATCH_ROOT.endsWith(dshOutput('dsh_patches')));
  const host = workflow.jobs['web-and-host'].steps;
  assert.equal(host.find(step => step.name === 'Checkout pinned DSH').with.ref, dshOutput('dsh_ref'));
  assert.equal(host.find(step => step.name === 'Build and verify the maintained Host').env.DSH_PATCHES, dshOutput('dsh_patches'));
});

test('candidate archive extraction expands the configured product name in Bash', { skip: process.platform === 'win32' && 'The owning macOS publication step runs Bash.' }, t => {
  const directory = mkdtempSync(join(tmpdir(), 'studio-workflow-archive-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const workflow = parse(readFileSync('.github/workflows/release-desktop.yml', 'utf8'));
  const lines = Object.values(workflow.jobs).flatMap(job => (job.steps || []).flatMap(step => (step.run || '').split('\n')))
    .filter(line => line.includes('unzip -p') && line.includes('studio-candidate.asar'));
  assert.equal(lines.length, 1);
  const script = `unzip() {
    test "$1" = '-p' && test "$2" = 'candidate.zip' && test "$3" = "$EXPECTED_ARCHIVE_ENTRY" || return 64
    printf '%s' 'qualified archive bytes'
  }
  zip=candidate.zip
  ${lines[0]}`;
  execFileSync('bash', ['-eu', '-c', script], { env: { ...process.env, RUNNER_TEMP: directory,
    STUDIO_PRODUCT_NAME: 'Configured Product', EXPECTED_ARCHIVE_ENTRY: 'Configured Product.app/Contents/Resources/app.asar' } });
  assert.equal(readFileSync(join(directory, 'studio-candidate.asar'), 'utf8'), 'qualified archive bytes');
});

test('Windows normalizes source-owned product inputs before signing and propagates them to packaging', () => {
  const workflow = parse(readFileSync('.github/workflows/release-windows.yml', 'utf8'));
  const steps = workflow.jobs['windows-x64'].steps;
  const normalizer = steps.findIndex(step => step.id === 'product');
  assert.ok(normalizer >= 0 && normalizer < steps.findIndex(step => step.id === 'certum'));
  const resolver = steps.find(step => step.with?.path === '.product-tools');
  assert.equal(resolver.with.ref, '${{ github.workflow_sha }}');
  const dsh = steps.find(step => step.with?.path === 'dsh-source');
  assert.equal(dsh.with.ref, '${{ steps.product.outputs.dsh_ref }}');
  assert.ok(normalizer < steps.indexOf(dsh));
  const packaging = steps.find(step => step.name === 'Package the official DSH Windows target');
  for (const [name, output] of Object.entries({ BUILD_VERSION: 'build_version', DSH_COMMIT: 'dsh_commit', DSH_VERSION: 'dsh_version', DSH_PATCHES: 'dsh_patches',
    DSH_CLIENT_TITLE: 'name', DSH_DESKTOP_PLUGIN_ROOTS: 'plugin_roots', DSH_DESKTOP_PLUGIN_BUNDLES: 'plugin_bundles', STUDIO_PRODUCT_ICON: 'windows_icon', STUDIO_PRODUCT_TRAY_ICON: 'windows_tray_icon' })) {
    assert.equal(packaging.env[name], '${{ steps.product.outputs.' + output + ' }}');
  }
  const signing = steps.find(step => step.name === 'Configure verified certificate-store signing');
  assert.equal(signing.env.STUDIO_PRODUCT_APP_ID, '${{ steps.product.outputs.app_id }}');
  assert.match(signing.run, /\.product-tools\/scripts\/prepare-windows-signing\.ps1/);
  assert.match(signing.run, /-AppId \$env:STUDIO_PRODUCT_APP_ID/);
});
