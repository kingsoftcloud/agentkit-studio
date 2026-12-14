import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validatePatchFile } from '../scripts/check-patch-format.mjs';

function validatePatchFormat(diff) {
  const root = mkdtempSync(join(tmpdir(), 'studio-patch-'));
  try {
    const file = join(root, '-test patch.patch');
    writeFileSync(file, diff);
    validatePatchFile(file);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
}

const added = 'diff --git a/example.txt b/example.txt\nnew file mode 100644\n--- /dev/null\n+++ b/example.txt\n@@ -0,0 +1 @@\n+example\n';
const deleted = 'diff --git a/example.txt b/example.txt\ndeleted file mode 100644\n--- a/example.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-example\n';

test('Git text diffs can create, modify and delete files without a checkout', () => {
  for (const diff of [added, deleted, '--- a/example.txt\n+++ b/example.txt\n@@ -1 +1 @@\n-before\n+after\n']) {
    assert.doesNotThrow(() => validatePatchFormat(diff));
  }
});

test('apply_patch examples inside valid unified diff content are not wrapper markers', () => {
  const example = added.replace('+example', '+Patch text: start with *** Begin Patch and end with *** End Patch.');
  assert.doesNotThrow(() => validatePatchFormat(example));
});

test('Git reads the full patch from disk and rejects a truncated final hunk', () => {
  const count = 16_384;
  const header = added.slice(0, added.indexOf('@@')) + `@@ -0,0 +1,${count} @@\n`;
  const line = '+a sufficiently long line for a multi-buffer patch\n';
  const full = header + line.repeat(count);
  assert.doesNotThrow(() => validatePatchFormat(full));
  assert.throws(() => validatePatchFormat(full.slice(0, -line.length)), /Git rejected/);
});

test('wrapper markers and malformed hunks cannot pass the format gate', () => {
  assert.throws(() => validatePatchFormat(`*** Begin Patch\n${added}*** End Patch\n`), /wrapper/);
  assert.throws(() => validatePatchFormat(added.replace('@@ -0,0 +1 @@', '@@ -0,zero +1 @@')), /Git rejected/);
  assert.throws(() => validatePatchFormat('diff --git a/example.txt b/example.txt\nold mode 100644\nnew mode 100755\n'), /unified text diff/);
});
