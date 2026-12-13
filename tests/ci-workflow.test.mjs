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

test('Linux Host CI provisions and exercises the sandbox before running the workflow tests', () => {
  const workflow = parse(readFileSync('.github/workflows/ci.yml', 'utf8'));
  const steps = workflow.jobs['patched-host'].steps;
  const verify = steps.findIndex(step => step.run?.includes('verify-patched-dsh-host.mjs'));
  assert.ok(verify > 0);
  const setup = steps.slice(0, verify).find(step => step.run?.includes('bubblewrap'));
  assert.equal(setup?.if, "runner.os == 'Linux'");
  assert.match(setup.run, /apt-get .*install .*\bbubblewrap\b/);
  assert.match(setup.run, /^\/usr\/bin\/bwrap .*\{\s+userns,\s+\}/m);
  assert.doesNotMatch(setup.run, /sysctl\s+-w|apparmor_restrict_unprivileged_userns\s*=\s*0/);
  assert.match(setup.run, /^bwrap --ro-bind \/ \/ .*--die-with-parent -- true$/m);
});
