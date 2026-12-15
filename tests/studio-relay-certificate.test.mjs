import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const script = fileURLToPath(new URL('../scripts/studio-relay/certify-public-mobile.sh', import.meta.url));
const release = 'agentkit-mobile-remote';
const host = 'agentkit-remote.agent.kspmas.ksyun.com';
const secret = release + '-tls';
const supported = process.platform !== 'win32'
  && [['bash', ['--version']], ['jq', ['--version']], ['openssl', ['version']]].every(([cmd, args]) => spawnSync(cmd, args).status === 0);

// Model resourceVersion checks, concurrent writes, and what the ingress serves.
const kubectl = String.raw`
const { readFileSync, writeFileSync, appendFileSync } = require('node:fs');
const [verb, resource, ...args] = process.argv.slice(6);
const work = process.env.AGENTKIT_TEST_CERT_FIXTURE;
const file = name => work + '/' + name;
const read = name => JSON.parse(readFileSync(file(name)));
const write = (name, value) => writeFileSync(file(name), JSON.stringify(value));
const emit = value => process.stdout.write(JSON.stringify(value));
const trace = (...items) => appendFileSync(file('requests'), JSON.stringify(items) + '\n');
const env = process.env;
const current = read('secret.json');
const candidate = read('candidate.json');
const concurrent = () => write('secret.json', {
  ...current, metadata: { ...current.metadata, resourceVersion: '99', annotations: { updated: 'other-maintainer' } },
});
if (verb === 'get' && resource === 'ingress') {
  emit(read('ingress.json'));
} else if (verb === 'get' && resource === 'secret') {
  if (current) emit(current);
} else if (verb === 'create' && resource === 'secret') {
  emit(candidate);
} else if (verb === 'create' && resource === '-f') {
  trace('create');
  if (current) process.exit(1);
  const installed = { ...candidate, metadata: { ...candidate.metadata, uid: 'new-secret', resourceVersion: '1' } };
  write('secret.json', installed);
  emit(installed);
} else if (verb === 'apply') {
  trace('apply');
  write('secret.json', candidate);
} else if (verb === 'patch' && resource === 'secret') {
  const changes = JSON.parse(readFileSync(args[args.indexOf('--patch-file') + 1]));
  const expected = changes.filter(change => change.op === 'test').map(change => [change.path, change.value]);
  trace('patch', expected);
  if ((env.AGENTKIT_TEST_CERT_CONFLICT === 'install' && current.metadata.resourceVersion === '10')
    || (env.AGENTKIT_TEST_CERT_CONFLICT === 'rollback' && current.metadata.resourceVersion === '11')) concurrent();
  const latest = read('secret.json');
  if (expected.some(([path, value]) => latest.metadata[path.split('/').at(-1)] !== value)) process.exit(1);
  for (const change of changes.filter(change => change.op === 'replace')) {
    latest.data[change.path.split('/').at(-1)] = change.value;
  }
  latest.metadata.resourceVersion = String(Number(latest.metadata.resourceVersion) + 1);
  write('secret.json', latest);
  emit(latest);
} else {
  process.exit(1);
}
`;

function fixture(t, { existing = 'old', candidate = 'new' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'studio-mobile-certificate-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = (...paths) => join(root, ...paths);
  const metadata = { name: secret, namespace: 'agentengine' };
  const lineage = dir('config', 'live', release);
  const bins = dir('bin');
  mkdirSync(lineage, { recursive: true });
  mkdirSync(bins);

  const material = {};
  for (const [name, days] of [['old', 7], ['new', 21]]) {
    const cert = dir(name + '.crt'), key = dir(name + '.key');
    const result = spawnSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
      '-subj', '/CN=' + host, '-days', String(days), '-out', cert, '-keyout', key]);
    assert.equal(result.status, 0, result.stderr.toString());
    material[name] = { 'tls.crt': readFileSync(cert).toString('base64'), 'tls.key': readFileSync(key).toString('base64') };
  }
  writeFileSync(join(lineage, 'fullchain.pem'), Buffer.from(material[candidate]['tls.crt'], 'base64'));
  writeFileSync(join(lineage, 'privkey.pem'), Buffer.from(material[candidate]['tls.key'], 'base64'));
  writeFileSync(dir('candidate.json'), JSON.stringify({ apiVersion: 'v1', kind: 'Secret', metadata, type: 'kubernetes.io/tls', data: material[candidate] }));
  writeFileSync(dir('secret.json'), JSON.stringify(existing && {
    apiVersion: 'v1', kind: 'Secret', type: 'kubernetes.io/tls', data: material[existing],
    metadata: { ...metadata, uid: 'live-secret', resourceVersion: '10', annotations: { keep: 'operator' } },
  }));
  writeFileSync(dir('ingress.json'), JSON.stringify({ spec: {
    rules: [{ host, http: { paths: [{ path: '/', backend: { service: { name: release } } }] } }],
    tls: [{ hosts: [host], secretName: existing ? secret : 'bootstrap-tls' }],
  } }));
  writeFileSync(dir('requests'), '');
  writeFileSync(dir('mock-kube.cjs'), kubectl);
  writeFileSync(dir('bin', 'kubectl'), '#!/bin/sh\nexec node "$AGENTKIT_TEST_CERT_FIXTURE/mock-kube.cjs" "$@"\n', { mode: 0o700 });
  writeFileSync(dir('bin', 'uvx'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  writeFileSync(dir('bin', 'sleep'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  writeFileSync(dir('bin', 'openssl'), `#!/bin/sh
if [ "$1" != s_client ]; then
  PATH="$AGENTKIT_TEST_CERT_REAL_PATH" exec openssl "$@"
fi
if [ "$AGENTKIT_TEST_CERT_STALE_INGRESS" = 1 ]; then
  cat "$AGENTKIT_TEST_CERT_FIXTURE/old.crt"
else
  jq -r '.data["tls.crt"]' "$AGENTKIT_TEST_CERT_FIXTURE/secret.json" | PATH="$AGENTKIT_TEST_CERT_REAL_PATH" openssl base64 -d -A
fi
`, { mode: 0o700 });

  function run(mode = 'issue', overrides = {}) {
    return spawnSync('bash', [script, mode], { encoding: 'utf8', timeout: 15000, env: {
      ...process.env, AGENTKIT_TEST_CERT_FIXTURE: root, AGENTKIT_TEST_CERT_REAL_PATH: process.env.PATH,
      PATH: bins + delimiter + process.env.PATH, AGENTKIT_MOBILE_CERT_KUBECONFIG: dir('mock'),
      AGENTKIT_MOBILE_CERT_STATE_DIR: root, ...overrides,
    } });
  }
  const current = () => JSON.parse(readFileSync(dir('secret.json')));
  const requests = () => readFileSync(dir('requests'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
  return { run, current, requests, material };
}

const guarded = version => ['patch', [['/metadata/uid', 'live-secret'], ['/metadata/resourceVersion', version]]];

test('mobile certificate issue leaves the active Secret alone when the leaf is unchanged', { skip: !supported }, t => {
  const f = fixture(t, { candidate: 'old' });
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(f.requests(), []);
  assert.equal(f.current().metadata.resourceVersion, '10');
});

test('mobile certificate issue refuses an older local lineage', { skip: !supported }, t => {
  const f = fixture(t, { existing: 'new', candidate: 'old' });
  const result = f.run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /newer certificate|older certificate/);
  assert.deepEqual(f.requests(), []);
  assert.deepEqual(f.current().data, f.material.new);
});

test('mobile certificate publication changes only TLS data and creates a missing Secret once', { skip: !supported }, async t => {
  await t.test('conditioned rotation preserves metadata', t => {
    const f = fixture(t);
    const result = f.run('renew-now');
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(f.requests(), [guarded('10')]);
    assert.deepEqual(f.current().data, f.material.new);
    assert.deepEqual(f.current().metadata.annotations, { keep: 'operator' });
  });
  await t.test('first publication creates the dedicated Secret', t => {
    const f = fixture(t, { existing: null });
    const result = f.run();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(f.requests(), [['create']]);
    assert.deepEqual(f.current().data, f.material.new);
  });
});

test('mobile certificate script keeps another operator’s update during publish or rollback', { skip: !supported }, async t => {
  for (const phase of ['install', 'rollback', 'no-conflict']) await t.test(phase, t => {
    const f = fixture(t);
    const result = f.run('renew-now', { AGENTKIT_TEST_CERT_CONFLICT: phase, AGENTKIT_TEST_CERT_STALE_INGRESS: '1' });
    assert.equal(result.status, 1, result.stderr);
    assert.deepEqual(f.requests(), phase === 'install' ? [guarded('10')] : [guarded('10'), guarded('11')]);
    const expected = phase === 'rollback' ? f.material.new : f.material.old;
    assert.deepEqual(f.current().data, expected);
    if (phase !== 'no-conflict') assert.equal(f.current().metadata.annotations.updated, 'other-maintainer');
  });
});
