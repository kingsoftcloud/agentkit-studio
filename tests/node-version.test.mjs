import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { NODE_VERSION_GUIDANCE, nodeVersionSupported, parseNodeVersion } from '../scripts/node-version.mjs';

const repositoryRoot = fileURLToPath(new URL('..', import.meta.url));

for (const version of ['24.22.3', '24.22.4', '24.25.0', 'v24.30.1', '26.13.1', '26.13.2', '27.0.0']) {
  test(`accepts supported Node.js ${version}`, () => assert.equal(nodeVersionSupported(version), true));
}

for (const version of ['20.19.0', '22.23.4', '22.30.0', '24.0.0', '24.21.0', '24.22.2', '25.9.0', '26.3.0', '26.13.0']) {
  test(`rejects unsupported Node.js ${version}`, () => assert.equal(nodeVersionSupported(version), false));
}

test('parses v-prefixed release versions', () => assert.deepEqual(parseNodeVersion('v22.23.4'), [22, 23, 4]));
test('rejects unparseable versions', () => assert.throws(() => parseNodeVersion('twenty-two'), /无法解析/));
test('documents the supported release lines', () => assert.match(NODE_VERSION_GUIDANCE, /24\.22\.3.*26\.13\.1/u));

test('the CLI accepts the DSH baseline', () => {
  const output = execFileSync(process.execPath, ['scripts/check-node-version.mjs', '24.22.3'], { cwd: repositoryRoot, encoding: 'utf8' });
  assert.match(output, /24\.22\.3/u);
});

test('the CLI fails on an unsupported runtime', () => {
  assert.throws(
    () => execFileSync(process.execPath, ['scripts/check-node-version.mjs', '22.23.4'], { cwd: repositoryRoot, stdio: 'pipe' }),
    error => error.status === 1,
  );
});
