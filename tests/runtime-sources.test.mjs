import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { stageRuntimeSources } from '../scripts/stage-runtime-sources.mjs';

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
async function repo(path, files) {
  await mkdir(path); git(path, 'init'); git(path, 'config', 'user.name', 'Fixture'); git(path, 'config', 'user.email', 'fixture@example.invalid');
  for (const [name, value] of Object.entries(files)) { await mkdir(join(path, name, '..'), { recursive: true }); await writeFile(join(path, name), value); }
  git(path, 'add', '.');
  execFileSync('git', ['commit', '--date=2020-01-01T00:00:00Z', '-m', 'fixture'], {
    cwd: path, env: { ...process.env, GIT_COMMITTER_DATE: '2020-01-01T00:00:00Z' }, stdio: 'ignore',
  });
  return git(path, 'rev-parse', 'HEAD');
}

test('Linux source inputs exclude working copies, profiles and ignored files while applying committed patches', async t => {
  const root = await mkdtemp(join(tmpdir(), 'runtime-sources-')); t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, 'dsh'), studio = join(root, 'studio'), output = join(root, 'result');
  const commit = await repo(source, { 'package.json': '{"version":"0.2.0"}', 'code.txt': 'old\n', '.gitignore': '.env\nnode_modules/\n' });
  await writeFile(join(source, 'code.txt'), 'patched\n'); const patch = git(source, 'diff') + '\n';
  const studioCommit = await repo(studio, { 'package.json': '{"version":"0.0.1"}', 'studio.plugin.json': '{"requiredDsh":"0.2.0"}',
    'patches/dsh-v0.2.0/001-proof.patch': patch, '.gitignore': '.env\n' });
  await writeFile(join(source, '.env'), 'DO_NOT_EXPORT_SECRET'); await writeFile(join(studio, '.env'), 'DO_NOT_EXPORT_SECRET');
  await writeFile(join(source, 'untracked-profile'), 'DO_NOT_EXPORT_PROFILE');
  await writeFile(join(source, 'code.txt'), 'live-unreviewed-change\n');
  const manifest = await stageRuntimeSources({ studio, source, output, commit, dshVersion: '0.2.0' });
  assert.equal(manifest.studio.commit, studioCommit); assert.equal(manifest.dsh.commit, commit);
  for (const file of ['dsh-source.tar', 'studio-source.tar']) {
    const bytes = await readFile(join(output, file));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), manifest.inputs[file].sha256);
    for (const secret of ['DO_NOT_EXPORT_SECRET', 'DO_NOT_EXPORT_PROFILE', 'live-unreviewed-change']) assert.equal(bytes.includes(Buffer.from(secret)), false);
  }
  assert.equal(execFileSync('tar', ['-xOf', join(output, 'dsh-source.tar'), 'code.txt'], { encoding: 'utf8' }), 'patched\n');
  const timestamp = Number(git(source, 'show', '-s', '--format=%ct', commit));
  assert.equal(Number.parseInt((await readFile(join(output, 'dsh-source.tar'))).subarray(136, 148).toString(), 8), timestamp);
  git(source, 'config', 'tar.umask', '0077'); git(studio, 'config', 'tar.umask', '0077');
  const repeated = await stageRuntimeSources({ studio, source, output: join(root, 'repeated'), commit, dshVersion: '0.2.0' });
  assert.deepEqual(repeated, manifest, 'same committed inputs must not depend on archive time or local tar permissions');
  assert.equal(await readFile(join(source, 'code.txt'), 'utf8'), 'live-unreviewed-change\n');
  await assert.rejects(stageRuntimeSources({ studio, source, output, commit, dshVersion: '0.2.0' }), { code: 'EEXIST' });
  await writeFile(join(studio, 'package.json'), '{"version":"uncommitted"}');
  await assert.rejects(stageRuntimeSources({ studio, source, output: join(root, 'rejected'), commit, dshVersion: '0.2.0' }), /commit tracked Studio changes/);
});

test('Linux source staging can timestamp a shallow DSH merge without its parent objects', async t => {
  const root = await mkdtemp(join(tmpdir(), 'runtime-shallow-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const original = join(root, 'original'), source = join(root, 'dsh'), studio = join(root, 'studio'), output = join(root, 'result');
  const left = await repo(original, { 'package.json': '{"version":"0.3.0-alpha.1"}', 'code.txt': 'original\n' });
  const right = git(original, 'commit-tree', 'HEAD^{tree}', '-m', 'other parent');
  const commit = git(original, 'commit-tree', 'HEAD^{tree}', '-p', left, '-p', right, '-m', 'release merge');
  git(original, 'update-ref', 'HEAD', commit);
  git(root, 'clone', '--depth=1', '--no-local', original, source);
  assert.equal(git(source, 'rev-parse', '--is-shallow-repository'), 'true');
  // A shared clone of a linked worktree can borrow the objects without the
  // main repository's shallow boundary. Reproduce that layout in the fixture.
  await rm(join(source, '.git', 'shallow'));
  assert.throws(() => git(source, 'cat-file', '-e', left));
  await writeFile(join(source, 'code.txt'), 'patched\n');
  await repo(studio, { 'package.json': '{"version":"0.0.1"}', 'studio.plugin.json': '{"requiredDsh":"0.3.0-alpha.1"}',
    'patches/dsh-v0.3.0-alpha.1/001-proof.patch': git(source, 'diff') + '\n' });
  const result = await stageRuntimeSources({ studio, source, output, commit, dshVersion: '0.3.0-alpha.1' });
  assert.equal(result.dsh.commit, commit);
  const archive = await readFile(join(output, 'dsh-source.tar'));
  assert.equal(Number.parseInt(archive.subarray(136, 148).toString(), 8), Number(git(original, 'show', '-s', '--format=%ct', commit)));
});
