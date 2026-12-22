import assert from 'node:assert/strict';
import { createPrivateKey, X509Certificate } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createControlPlaneDispatcher } from '../src/host/routes/dispatcher.mjs';
import { createStudioRoutes } from '../src/host/routes/index.mjs';
import { createStudioMobileRemote } from '../src/host/services/mobile-remote.mjs';
import { desktopIdentity } from '../src/host/services/mobile-origin.mjs';
import { installMobileRemoteSettings } from '../src/client/dsh/mobile-remote-settings.mjs';
import { createHostRouteFixture } from './fixtures/host-route-fixture.mjs';

const hostOrigin = 'https://studio-a.agent.example.test';
const portalOrigin = 'https://mobile.agent.example.test';

test('mobile pairing has one owner entry in Desktop and extends the official remote section on Web', () => {
  for (const [window, slot] of [[{}, 'settings.remoteConnection.extensions'], [{ dshDesktop: {} }, 'settings.section']]) {
    const entries = [];
    const slots = {
      inject(name, register) { assert.equal(name, slot); return register(); },
      register(options, render) { entries.push(options); assert.equal(typeof render, 'function'); },
    };
    installMobileRemoteSettings({ slots }, { window, React: {}, hostRemote: {} });
    assert.equal(entries.length, 1);
    assert.equal(entries[0].name, slot);
    assert.equal(entries[0].label, window.dshDesktop ? '远程连接' : undefined);
  }
});
const peer = { principal: { kind: 'owner' } };
const request = { headers: { host: '127.0.0.1:40123' }, socket: { remoteAddress: '127.0.0.1' } };
const desktop = { host: '127.0.0.1', protocol: 'http:', port: 40123 };

test('only the local desktop with a pairing origin keeps the native workspace picker', async () => {
  const selections = [];
  const picker = { async pick() { return '/local/workspace'; } };
  const studio = { mobileRemoteHostOrigin: 'https://pc-' + 'a'.repeat(48) + '.studio.agent.example.test' };
  const React = { useRef: current => ({ current }), useEffect: effect => effect() };
  const renderers = new Map();
  const slots = { inject: (_, register) => register(), register: ({ name }, render) => renderers.set(name, render) };
  const entry = 'sidebar.workspaces.directoryFlow';
  installMobileRemoteSettings({ slots }, { React, window: { __AGENTKIT_STUDIO__: studio, __DSH_DIRECTORY_PICKER__: picker } });
  assert.equal(renderers.has(entry), false);
  installMobileRemoteSettings({ slots }, { React, window: { dshDesktop: {}, __AGENTKIT_STUDIO__: studio,
    __DSH_DIRECTORY_PICKER__: picker } });
  const onPicked = path => selections.push(path);
  renderers.get(entry)({ open: false, onPicked });
  renderers.get(entry)({ open: true, onPicked });
  await Promise.resolve();
  assert.deepEqual(selections, ['/local/workspace']);
});

async function provision(t) {
  const storeDir = await mkdtemp(join(tmpdir(), 'studio-mobile-remote-test-'));
  t.after(() => rm(storeDir, { recursive: true, force: true }));
  const provisionFile = join(storeDir, 'mobile-remote.json');
  const registry = { hostId: 'studio-a', hostOrigin, portalOrigin,
    tokenFile: 'token.private', tlsKeyFile: 'key.private', tlsCertFile: 'cert.pem' };
  await Promise.all(Object.entries({
    'mobile-remote.json': JSON.stringify(registry), 'token.private': 'a'.repeat(43),
    'key.private': 'test private key', 'cert.pem': 'test public certificate',
  }).map(([name, contents]) => writeFile(join(storeDir, name), contents, { mode: 0o600 })));
  return { provisionFile, storeDir, webServer: desktop };
}

test('an unregistered Desktop creates a private identity on opt-in and restores only its own connection', async t => {
  const storeDir = await mkdtemp(join(tmpdir(), 'studio-mobile-auto-'));
  t.after(() => rm(storeDir, { recursive: true, force: true }));
  const provisionFile = join(storeDir, 'mobile-remote.json');
  const records = new Map();
  const credentials = {
    readRecord: ref => records.get(ref),
    async modifyRecord(ref, change) {
      const next = await change(records.get(ref));
      if (next) records.set(ref, next);
      return records.get(ref);
    },
  };
  const connections = [];
  const config = { storeDir, provisionFile, webServer: desktop, connect: async input => {
    connections.push(input.hostId);
    input.onStatus('connected');
    return { close() {} };
  } };
  assert.equal(await createStudioMobileRemote(config), null);
  const device = await desktopIdentity(credentials, 'first', portalOrigin);
  const remote = await createStudioMobileRemote({ ...config, desktop: device,
    issue: async ({ hostId, certificate, token }) => {
      assert.equal(hostId, device.hostId);
      assert.equal(token, device.current().token);
      assert.equal(certificate, device.current().certificate);
      return { url: portalOrigin + '/#pair=' + 'b'.repeat(43), expiresIn: 120, confirmationCode: '123456' };
    } });
  assert.deepEqual(remote.status(), { configured: true, enabled: false, connected: false });
  assert.deepEqual(await remote.manage('list'), { devices: [], pending: null });
  await remote.restore(remote.pairingRoot);
  assert.deepEqual(connections, []);
  assert.equal(records.size, 0);
  assert.deepEqual(await readdir(storeDir), []);
  await remote.setEnabled(true, remote.pairingRoot);
  assert.equal(records.size, 1);
  const { key, certificate } = device.current();
  const cert = new X509Certificate(Buffer.from(certificate, 'base64url'));
  assert.ok(cert.checkPrivateKey(createPrivateKey(key)));
  assert.equal(cert.ca, false);
  assert.equal(cert.subjectAltName, 'DNS:' + device.hostId);
  assert.equal(remote.pairingRoot, 'https://' + device.hostId + '.studio.agent.example.test/');
  const result = await remote.createPairing(() => ({ url: remote.pairingRoot + '?login=qr#' + 'a'.repeat(43) }));
  assert.deepEqual(Object.keys(result).sort(), ['confirmationCode', 'expiresIn', 'image']);
  await remote.close();
  assert.deepEqual(await readdir(storeDir), ['mobile-remote.state.json']);
  assert.deepEqual(JSON.parse(await readFile(join(storeDir, 'mobile-remote.state.json'), 'utf8')),
    { enabled: true, hostId: device.hostId, hostOrigin: device.hostOrigin, portalOrigin });

  const restored = await desktopIdentity(credentials, 'first', portalOrigin);
  const next = await createStudioMobileRemote({ ...config, desktop: restored });
  await next.restore(next.pairingRoot);
  assert.equal(restored.current().certificate, certificate);
  assert.equal(next.status().connected, true);
  await next.close();
  const other = await createStudioMobileRemote({ ...config, desktop: await desktopIdentity(credentials, 'second', portalOrigin) });
  await other.restore(other.pairingRoot);
  assert.equal(other.status().enabled, false);
  assert.deepEqual(connections, [device.hostId, device.hostId]);
  await other.close();
  await writeFile(provisionFile, '{}', { mode: 0o600 });
  const invalid = await createStudioMobileRemote({ ...config, desktop: restored });
  assert.equal(invalid.status().error, 'STUDIO_MOBILE_CONFIG_INVALID');
});

test('restarts the Host connector only for an enabled registration and stops it when switched off', async t => {
  const options = await provision(t);
  let opens = 0;
  let closes = 0;
  const connect = async ({ hostId, localPort, onStatus }) => {
    assert.equal(hostId, 'studio-a');
    assert.equal(localPort, desktop.port);
    opens += 1;
    onStatus('connected');
    return { async close() { closes += 1; } };
  };
  const first = await createStudioMobileRemote({ ...options, connect });
  assert.deepEqual(first.status(), { configured: true, enabled: false, connected: false });
  await assert.rejects(first.setEnabled(true, 'http://127.0.0.1:40123/'), { code: 'STUDIO_MOBILE_HOST_ORIGIN_REQUIRED' });
  assert.equal(opens, 0);
  assert.equal((await first.setEnabled(true, hostOrigin + '/')).connected, true);
  await first.close();
  assert.equal(closes, 1);

  const next = await createStudioMobileRemote({ ...options, connect });
  await next.restore(hostOrigin + '/');
  assert.equal(next.status().connected, true);
  assert.equal(opens, 2);
  await next.setEnabled(false, hostOrigin + '/');
  assert.equal(next.status().enabled, false);
  assert.equal(closes, 2);
  const saved = JSON.parse(await readFile(join(options.storeDir, 'mobile-remote.state.json'), 'utf8'));
  assert.deepEqual(saved, { hostId: 'studio-a', hostOrigin, portalOrigin, enabled: false });
});

test('only the local owner can manage mobile pairings, including while the connector is off', async t => {
  const options = await provision(t);
  const invitation = hostOrigin + '/?login=qr#' + 'b'.repeat(43);
  const pairingId = 'd'.repeat(64);
  const deviceId = 'e'.repeat(64);
  const management = [];
  const mobileRemote = await createStudioMobileRemote({ ...options,
    connect: async ({ onStatus }) => { onStatus('connected'); return { close() {} }; },
    issue: async args => {
      assert.equal(args.invitation, invitation);
      return { url: portalOrigin + '/#pair=' + 'c'.repeat(43), expiresIn: 120, confirmationCode: '004158', pairingId };
    },
    manage: async ({ url, hostId, action, id, signal }) => {
      assert.equal(url, portalOrigin);
      assert.equal(hostId, 'studio-a');
      signal.throwIfAborted();
      management.push({ action, id });
      return action === 'list' ? { devices: [], pending: null } : { ok: true };
    },
  });
  t.after(() => mobileRemote.close());
  let invitations = 0;
  const native = {
    advertisedRoot: () => hostOrigin + '/',
    createInvitation: async admitted => {
      assert.equal(admitted, peer);
      invitations += 1;
      return { url: invitation };
    },
  };
  const fixture = createHostRouteFixture();
  const routes = createStudioRoutes(fixture.ctx, { ...fixture.deps, mobileRemote });
  const signal = new AbortController().signal;
  const dispatch = createControlPlaneDispatcher({
    bridge: { signal }, serverClientPromise: fixture.deps.serverClientPromise, routes,
  });
  const admission = { native, request, peer };
  const external = { ...request, headers: { host: 'studio-a.agent.example.test' } };
  assert.equal((await dispatch('mobile-remote/pair', {}, signal, { ...admission, request: external })).error.code, 'STUDIO_MOBILE_LOCAL_OWNER_REQUIRED');
  assert.equal((await dispatch('mobile-remote/pair', {}, signal, { ...admission, peer: { principal: { kind: 'guest' } } })).ok, false);
  assert.equal((await dispatch('mobile-remote/manage', { action: 'list' }, signal, { ...admission, request: external })).ok, false);
  assert.equal((await dispatch('mobile-remote/manage', { action: 'revoke', id: deviceId }, signal, {
    ...admission, peer: { principal: { kind: 'guest' } },
  })).ok, false);
  assert.equal((await dispatch('mobile-remote/pair', {}, signal, admission)).error.code, 'STUDIO_MOBILE_RELAY_UNAVAILABLE');
  assert.equal(invitations, 0);
  assert.deepEqual((await dispatch('mobile-remote/manage', { action: 'list' }, signal, admission)).value, { devices: [], pending: null });
  assert((await dispatch('mobile-remote/manage', { action: 'revoke', id: deviceId }, signal, admission)).ok);
  await dispatch('mobile-remote/set-enabled', { enabled: true }, signal, admission);
  const result = await dispatch('mobile-remote/pair', {}, signal, admission);
  assert(result.ok);
  assert.deepEqual(Object.keys(result.value).sort(), ['confirmationCode', 'expiresIn', 'image', 'pairingId']);
  assert.match(result.value.image, /^data:image\/gif;base64,/);
  assert.equal(result.value.confirmationCode, '004158');
  assert.equal(result.value.pairingId, pairingId);
  assert((await dispatch('mobile-remote/manage', { action: 'cancel', id: pairingId }, signal, admission)).ok);
  assert.deepEqual(management, [{ action: 'list', id: undefined }, { action: 'revoke', id: deviceId }, { action: 'cancel', id: pairingId }]);
  assert.equal(invitations, 1);
});
