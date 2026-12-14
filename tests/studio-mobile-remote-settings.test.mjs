import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createControlPlaneDispatcher } from '../src/host/routes/dispatcher.mjs';
import { createStudioRoutes } from '../src/host/routes/index.mjs';
import { createStudioMobileRemote } from '../src/host/services/mobile-remote.mjs';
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
