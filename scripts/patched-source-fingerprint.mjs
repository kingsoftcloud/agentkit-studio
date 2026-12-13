/** Hash source content and file modes independently of Git diff presentation. */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const execute = promisify(execFile);
// Read the actual Git tree, including files created by patches. A rehearsal
// keeps this tree in a private index, so the checkout can still be pristine.
export async function inspectSourceTree(checkout, tree) {
  if (!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(tree)) throw new Error('invalid source tree');
  const { stdout: entries } = await execute('git', ['ls-tree', '-r', '-z', '--full-tree', tree], {
    cwd: checkout, encoding: null, maxBuffer: 32 * 1024 * 1024,
  });
  const rows = entries.toString().split('\0').filter(Boolean);
  const regularFiles = new Set(rows.filter(row => /^100(?:644|755) blob /.test(row)).map(row => row.slice(row.indexOf('\t') + 1)));
  return { fingerprint: { tree, sha256: createHash('sha256').update(entries).digest('hex'), files: rows.length }, regularFiles };
}

export async function fingerprintPatchedSource(checkout) {
  const temporary = await mkdtemp(join(tmpdir(), 'studio-source-fingerprint-'));
  const invoke = async (args, env = process.env) => (await execute('git', args, { cwd: checkout, env, encoding: null, maxBuffer: 32 * 1024 * 1024 })).stdout;
  try {
    // Resolve relative paths ourselves: older build-worker Git lacks --path-format.
    const index = resolve(checkout, (await invoke(['rev-parse', '--git-path', 'index'])).toString().trim());
    const privateIndex = join(temporary, 'index');
    await copyFile(index, privateIndex);
    const env = { ...process.env, GIT_INDEX_FILE: privateIndex };
    // A copied index has a newer mtime: Git's racy-stat optimization can then
    // mistake a same-size source edit for unchanged content. Recreate only its
    // tracked entries, without cached filesystem stats, before reading bytes.
    const indexedTree = (await invoke(['write-tree'], env)).toString().trim();
    await rm(privateIndex);
    await invoke(['read-tree', indexedTree], env);
    await invoke(['add', '--all', '--', '.'], env);
    const tree = (await invoke(['write-tree'], env)).toString().trim();
    return (await inspectSourceTree(checkout, tree)).fingerprint;
  } finally { await rm(temporary, { recursive: true, force: true }); }
}

export async function assertPatchedSource(checkout, manifest) {
  const actual = await fingerprintPatchedSource(checkout);
  const expected = { tree: manifest.patchedTree, sha256: manifest.patchedSourceSha256 };
  if (actual.tree !== expected.tree || actual.sha256 !== expected.sha256) {
    throw Object.assign(new Error('Patched source differs from the reviewed tree'), { code: 'PATCHED_SOURCE_MISMATCH', expected, actual });
  }
  return actual;
}
