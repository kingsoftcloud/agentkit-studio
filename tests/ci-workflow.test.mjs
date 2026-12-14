import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

test('CI produces the required checks for merge-queue entries', () => {
  const workflow = parse(readFileSync('.github/workflows/ci.yml', 'utf8'));
  // The merge queue validates a gh-readonly-queue ref. A pull_request-only CI
  // workflow can never produce the required checks there, so the entry waits forever.
  assert.ok('merge_group' in workflow.on, 'ci.yml must declare the merge_group event');
  assert.equal(workflow.jobs.test.name, 'public-gate');
  assert.equal(workflow.jobs['patched-host'].name, 'patched-dsh-host');
});

for (const [file, job] of [['ci.yml', 'patched-host'], ['release-desktop.yml', 'web-and-host']]) {
  test(file + ' provisions the Linux sandbox before verifying the patched Host', () => {
    const workflow = parse(readFileSync('.github/workflows/' + file, 'utf8'));
    const steps = workflow.jobs[job].steps;
    const verify = steps.findIndex(step => step.run?.includes('verify-patched-dsh-host.mjs'));
    assert.ok(verify > 0);
    const setup = steps.slice(0, verify).find(step => step.run === 'bash ci/prepare-linux-host.sh');
    assert.equal(setup?.if, "runner.os == 'Linux'");
    assert.equal(setup['timeout-minutes'], 8);
    assert.ok(!setup['continue-on-error']);
  });
}

test('Host setup probes Bubblewrap and keeps the global namespace policy intact', () => {
  const script = readFileSync('ci/prepare-linux-host.sh', 'utf8');
  assert.match(script, /^set -euo pipefail$/m);
  assert.match(script, /apt-get .*install .*\bmusl-tools bubblewrap\b/);
  assert.match(script, /^\/usr\/bin\/bwrap .*\{\s+userns,\s+\}/m);
  assert.doesNotMatch(script, /sysctl\s+-w|apparmor_restrict_unprivileged_userns\s*=\s*0/);
  assert.match(script, /^bwrap --ro-bind \/ \/ .*--die-with-parent -- true$/m);
});
