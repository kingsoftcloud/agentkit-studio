import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createTerminalAccount, createTerminalRelease, terminalHome } from '../src/host/services/ksxc-terminal.mjs';
import { createKsxcAccounts } from '../src/host/services/ksxc-accounts.mjs';
import { createKsxcReleases } from '../src/host/services/ksxc-releases.mjs';
import { createKsxcRoute } from '../src/host/routes/ksxc.mjs';
import { KSXC_DESKTOP_USER } from '../src/host/services/ksxc.mjs';
import companyConfig from '../src/host/services/ksxc-company.json' with { type: 'json' };
import trusted from '../src/host/services/ksxc-terminal-integrity.json' with { type: 'json' };

const digest = data => createHash('sha256').update(data).digest('hex');
const version = '1.10.1';
const gateway = new URL(companyConfig.baseUrl);
const user = { userId: KSXC_DESKTOP_USER };
async function temp(t) {
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'ksxc-terminal-')));
  t.after(() => rm(parent, { recursive: true, force: true }));
  return parent;
}
async function file(path, data) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, data, { mode: 0o600 });
}
async function fixture(t, target = 'darwin-arm64') {
  const home = await temp(t);
  const store = join(home, 'studio');
  const root = join(home, 'packages', 'standalone');
  const directory = join(root, 'releases', 'current-payload');
  const windows = target === 'win32-x64';
  const entrypoint = windows ? 'bin/codex.exe' : 'bin/codex';
  const metadata = JSON.stringify({ version, target: windows ? 'x86_64-pc-windows-msvc' : 'aarch64-apple-darwin',
    variant: 'codex', layoutVersion: 1, entrypoint });
  const files = {};
  for (const name of Object.keys(trusted[target][version])) {
    const data = name === 'codex-package.json' ? metadata : 'fixture-' + name;
    await file(join(directory, name), data);
    files[name] = digest(data);
  }
  const executable = join(directory, entrypoint);
  await chmod(executable, 0o700);
  await symlink(directory, join(root, 'current'), 'junction');
  const integrity = { [target]: { [version]: files } };
  let probes = 0;
  const probe = async opts => {
    probes++;
    assert.equal(opts.executable, executable);
    assert.equal(opts.expectedSha256, files[entrypoint]);
    return { version: { detected: version }, initialize: { accepted: true } };
  };
  const config = join(home, 'config.json');
  await file(config, JSON.stringify(companyConfig));
  const options = { home, target, integrity, store, probe };
  const terminal = createTerminalRelease(options);
  const releases = createKsxcReleases({ root: store, companyConfigPath: config, target, terminal, fetchImpl: assert.fail });
  return { releases, root, terminal, probes: () => probes, directory, executable, store, options };
}

test('discovery requires an explicit matching profile and ignores PATH', () => {
  assert.equal(terminalHome({ PATH: '/tmp/fake' }), undefined);
  const home = tmpdir();
  const env = { HOME: home, USERPROFILE: home };
  assert.equal(terminalHome(env), join(home, '.ksxc'));
  assert.equal(terminalHome({ ...env, AGENTKIT_HOME: join(home, 'sandbox') }), undefined);
});

for (const target of ['darwin-arm64', 'win32-x64']) {
  test(target + ' reuses a verified standalone release without copying it or probing each turn', async t => {
    const { releases, probes, executable, store } = await fixture(t, target);
    const status = await releases.status();
    assert.equal(status.ready, true);
    assert.equal(status.terminalVersion, version);
    assert.equal((await releases.command()).executable, executable);
    assert.equal(probes(), 1);
    await assert.rejects(realpath(store), { code: 'ENOENT' });
    assert.equal((await releases.enable(false)).enabled, false);
    await assert.rejects(releases.command(), { code: 'KSXC_NOT_INSTALLED' });
    assert.equal((await releases.activate(version)).ready, true);
    await assert.rejects(realpath(join(store, 'versions', version)), { code: 'ENOENT' });
  });
}

test('a modified helper or redirected current link is rejected before running anything', async t => {
  const { terminal, probes, directory, root } = await fixture(t);
  const helper = join(directory, 'bin', 'codex-code-mode-host');
  const original = await readFile(helper);
  await file(helper, 'tampered');
  assert.equal(await terminal(), undefined);
  await file(helper, original);
  await rm(join(root, 'current'));
  await symlink(dirname(root), join(root, 'current'), 'junction');
  assert.equal(await terminal(), undefined);
  assert.equal(probes(), 0);
});

test('new versions can be verified from a reviewed install and reused after restart', async t => {
  const { options, directory, probes } = await fixture(t);
  const unknown = { ...options, integrity: {} };
  const external = createTerminalRelease(unknown);
  assert.equal(await external(), undefined);
  assert.equal(probes(), 0);
  assert.equal(await external.learn(version, directory), true);
  assert.equal((await createTerminalRelease(unknown)()).version, version);
  await file(join(directory, 'bin/codex'), 'replacement');
  assert.equal(await external(), undefined);
});

test('terminal identity is gateway-verified, rotates and disconnects without editing the CLI grant', async t => {
  const home = await temp(t), records = new Map();
  await file(join(home, 'config.json'), JSON.stringify(companyConfig));
  const auth = join(home, 'auth.json');
  const grant = name => file(auth, JSON.stringify({ authToken: 'fixture-' + name }));
  await grant('one');
  let requests = 0;
  const terminal = createTerminalAccount({ home, companyConfig, gateway, fetchImpl: async (url, request) => {
    assert.equal(url.origin, gateway.origin);
    assert.equal(request.redirect, 'error');
    requests++;
    const name = request.headers.authorization.split('-').at(-1);
    return Response.json({ code: 200, data: { ex_user_id: name, user_name: name } });
  } });
  const credentials = { readRecord: async key => records.get(key), deleteRecord: async key => records.delete(key),
    modifyRecord: async (key, fn) => records.set(key, await fn(records.get(key))) };
  const open = () => createKsxcAccounts({ credentials, companyConfig, gateway, terminal, desktopUser: user.userId });
  const accounts = open();
  assert.equal(await accounts.connection({ userId: 'other' }), null);
  assert.equal((await accounts.status(user)).account, 'one');
  assert.equal((await accounts.connection(user)).token, 'fixture-one');
  assert.equal(requests, 1);
  assert.equal(records.size, 0);
  await grant('two');
  assert.equal((await accounts.status(user)).account, 'two');
  await accounts.disconnect(user);
  assert.equal(await open().connection(user), null);
  assert(!JSON.stringify([...records]).includes('fixture-'));
  const route = createKsxcRoute({ accounts: open(), releases: {} });
  const result = await route('ksxc/login', { source: 'terminal' });
  assert.equal(result.value.account, 'two');
  assert(!JSON.stringify(result).includes('fixture-'));
  assert.equal(JSON.parse(await readFile(auth)).authToken, 'fixture-two');
  await rm(auth);
  assert.equal(await accounts.connection(user), null);
});

test('a foreign company, untrusted route or public auth file never receives a grant', async t => {
  const home = await temp(t);
  const auth = join(home, 'auth.json'), config = join(home, 'config.json');
  await file(auth, '{"authToken":"private"}');
  await file(config, JSON.stringify({ ...companyConfig, code: 'unrelated' }));
  let calls = 0;
  const options = { home, companyConfig, gateway, fetchImpl: async () => { calls++; return Response.json({}, { status: 401 }); } };
  assert.equal(createTerminalAccount({ ...options, gateway: new URL('https://example.test') }), undefined);
  assert.equal(await createTerminalAccount(options).read(), null);
  await file(config, JSON.stringify(companyConfig));
  if (process.getuid) {
    await chmod(auth, 0o644);
    assert.equal(await createTerminalAccount(options).read(), null);
    await chmod(auth, 0o600);
  }
  assert.equal(calls, 0);
  assert.equal(await createTerminalAccount(options).read(), null);
  assert.equal(calls, 1);
});

test('a newer Studio install is retained, a missing terminal rollback is not advertised', async t => {
  const { releases, store, root } = await fixture(t);
  const newer = '1.11.0', local = join(store, 'versions', newer);
  await file(join(local, 'bin/codex'), 'managed');
  await chmod(join(local, 'bin/codex'), 0o700);
  await file(join(local, '.executable.sha256'), digest('managed'));
  await file(join(store, 'active.json'), JSON.stringify({ active: newer, previous: version, enabled: true }));
  assert.equal((await releases.command()).executable, join(local, 'bin/codex'));
  assert.equal((await releases.rollback()).active, version);
  assert.equal((await releases.command()).version, version);
  await rm(join(root, 'current'));
  const status = await releases.status();
  assert.equal(status.active, newer);
  assert.equal(status.ready, true);
  assert.equal(status.previous, null);
});

test('the latest verified terminal version wins unless the user explicitly rolls back', async t => {
  const { releases, store } = await fixture(t);
  const earlier = '1.8.0', local = join(store, 'versions', earlier);
  await file(join(local, 'bin/codex'), 'earlier');
  await chmod(join(local, 'bin/codex'), 0o700);
  await file(join(local, '.executable.sha256'), digest('earlier'));
  await file(join(store, 'active.json'), JSON.stringify({ active: earlier, previous: null, enabled: true }));
  assert.equal((await releases.command()).version, version);
  assert.equal((await releases.status()).previous, earlier);
  assert.equal((await releases.rollback()).active, earlier);
  assert.equal((await releases.command()).version, earlier);
  assert.equal((await releases.activate(version)).active, version);
});

test('an incomplete learned receipt cannot bypass validation of bundled helpers', async t => {
  const { options, probes } = await fixture(t);
  const { store, target, integrity } = options;
  const files = { ...integrity[target][version] };
  delete files['codex-path/rg'];
  await file(join(store, 'verified', target + '-' + version + '.json'), JSON.stringify(files));
  assert.equal(await createTerminalRelease({ ...options, integrity: {} })(), undefined);
  assert.equal(probes(), 0);
});

test('an explicit WPS login wins until the user chooses the terminal account', async () => {
  const grant = { kind: 'grant', payload: { source: 'wps', companyCode: companyConfig.code,
    token: 'wps-fixture', accountId: 'user-1', displayName: 'WPS user' } };
  let saved = grant, calls = 0;
  const terminal = { available: async () => true, read: async () => {
    calls++;
    return { source: 'terminal', companyCode: companyConfig.code, token: 'terminal-fixture',
      accountId: 'terminal:user-2', displayName: 'CLI user' };
  } };
  const credentials = { readRecord: async () => saved, deleteRecord: async () => { saved = undefined; } };
  const accounts = createKsxcAccounts({ credentials, terminal, companyConfig, gateway, desktopUser: user.userId });
  assert.equal((await accounts.status(user)).terminalAvailable, true);
  assert.equal((await accounts.connection(user)).accountId, 'user-1');
  assert.equal(calls, 0);
  await assert.rejects(accounts.useTerminal({ userId: 'cloud-caller' }), { code: 'KSXC_CONNECTION_REQUIRED' });
  assert.equal((await accounts.useTerminal(user)).source, 'terminal');
  assert.equal((await accounts.connection(user)).accountId, 'terminal:user-2');
});
