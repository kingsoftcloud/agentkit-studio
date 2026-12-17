import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import qrcode from 'qrcode-generator';
import { hostFetch } from '../../http-fetch.mjs';
import { connectStudioRelayTls } from '../../studio-relay/connector.mjs';
import { requestMobileStudioManagement, requestMobileStudioPairing } from '../../studio-relay/pairing.mjs';
import { readPrivateRelayFile } from '../../studio-relay/provisioning.mjs';
import { credential, hostIdPattern } from '../../studio-relay/transport.mjs';

export const mobileRemoteUnavailable = Object.freeze({ configured: false, enabled: false, connected: false });

function studioError(code, message) {
  return Object.assign(new Error(message), { code });
}

function rootOrigin(value, localRelay = false) {
  if (typeof value !== 'string' || !value) throw new Error('Missing Studio Relay origin');
  const url = new URL(value);
  const loopback = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(localRelay && url.protocol === 'http:' && loopback))
    || url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    throw new Error('Invalid Studio Relay origin');
  }
  return url.origin;
}

export async function createStudioMobileRemote({ provisionFile, storeDir, webServer, desktop,
  connect = connectStudioRelayTls, issue = requestMobileStudioPairing, manage = requestMobileStudioManagement }) {
  const invalidConfig = () => ({ status: () => ({
    ...mobileRemoteUnavailable, configured: true, error: 'STUDIO_MOBILE_CONFIG_INVALID',
  }) });
  let source;
  try { source = await readPrivateRelayFile(provisionFile); }
  catch (failure) {
    if (failure?.code !== 'ENOENT') return invalidConfig();
    if (!desktop) return null;
  }
  let config;
  if (source === undefined) config = desktop;
  else try {
    const value = JSON.parse(source);
    if (!hostIdPattern.test(value.hostId ?? '')
      || !['tokenFile', 'tlsKeyFile', 'tlsCertFile'].every(field => typeof value[field] === 'string' && value[field].length > 0)) {
      throw new Error('Invalid Studio Relay registration');
    }
    const path = name => resolve(dirname(provisionFile), value[name]);
    config = {
      hostId: value.hostId, hostOrigin: rootOrigin(value.hostOrigin), portalOrigin: rootOrigin(value.portalOrigin),
      relayOrigin: rootOrigin(value.relayOrigin ?? value.portalOrigin, true),
      token: credential((await readPrivateRelayFile(path('tokenFile'))).trim()),
      key: await readPrivateRelayFile(path('tlsKeyFile')), cert: await readFile(path('tlsCertFile'), 'utf8'),
    };
  } catch {
    return invalidConfig();
  }
  const registration = { hostId: config.hostId, hostOrigin: config.hostOrigin, portalOrigin: config.portalOrigin };
  const automatic = config === desktop;
  const identity = () => automatic ? desktop.current() : config;
  const stateFile = join(storeDir, 'mobile-remote.state.json');
  const saved = await readPrivateRelayFile(stateFile).then(JSON.parse, () => null).catch(() => null);
  let enabled = saved?.enabled === true && Object.keys(registration).every(key => saved[key] === registration[key]);
  let connected = false;
  let connector;
  let error;
  let queue = Promise.resolve();
  const lifetime = new AbortController();

  function status() {
    return { configured: true, enabled, connected: enabled && connected, ...(error ? { error } : {}) };
  }

  async function save(value) {
    await mkdir(storeDir, { recursive: true, mode: 0o700 });
    const temporary = stateFile + '.' + randomUUID();
    try {
      await writeFile(temporary, JSON.stringify({ ...registration, enabled: value }) + '\n', { mode: 0o600, flag: 'wx' });
      await rename(temporary, stateFile);
    } finally {
      await unlink(temporary).catch(() => {});
    }
  }

  function serialize(action) {
    const pending = queue.then(action);
    queue = pending.catch(() => {});
    return pending;
  }

  async function start(advertisedRoot) {
    if (connector) return;
    lifetime.signal.throwIfAborted();
    if (advertisedRoot !== config.hostOrigin + '/' || webServer.host !== '127.0.0.1' || webServer.protocol !== 'http:'
      || !Number.isInteger(webServer.port) || webServer.port < 1) {
      throw studioError('STUDIO_MOBILE_HOST_ORIGIN_REQUIRED', '本机 Studio 的远控地址不可用。');
    }
    const { key, cert, token } = automatic ? await desktop.activate() : config;
    lifetime.signal.throwIfAborted();
    connector = await connect({
      key, cert, localPort: webServer.port, hostId: config.hostId,
      url: config.relayOrigin, token,
      onStatus: value => {
        connected = value === 'connected';
        error = connected ? undefined : 'STUDIO_MOBILE_RELAY_UNAVAILABLE';
      },
    });
    error = undefined;
  }

  async function stop() {
    const active = connector;
    connector = undefined;
    connected = false;
    await active?.close();
  }

  return {
    hostOrigin: config.hostOrigin,
    pairingRoot: automatic ? config.hostOrigin + '/' : undefined,
    status,
    restore(advertisedRoot) {
      if (enabled) return serialize(async () => {
        try { await start(advertisedRoot); }
        catch (failure) { error = failure?.code || 'STUDIO_MOBILE_RELAY_UNAVAILABLE'; }
      });
    },
    setEnabled(value, advertisedRoot, signal) {
      return serialize(async () => {
        lifetime.signal.throwIfAborted();
        signal?.throwIfAborted();
        if (value) {
          try {
            await start(advertisedRoot);
            signal?.throwIfAborted();
            await save(true);
          } catch (failure) {
            if (!enabled) await stop();
            throw failure?.code === 'STUDIO_MOBILE_HOST_ORIGIN_REQUIRED' ? failure
              : studioError('STUDIO_MOBILE_RELAY_UNAVAILABLE', '暂时无法开启手机远控。');
          }
        } else {
          await save(false);
          enabled = false;
          await stop();
        }
        enabled = value;
        error = undefined;
        return status();
      });
    },
    createPairing(createNativeInvitation, signal) {
      return serialize(async () => {
        const bounded = AbortSignal.any([lifetime.signal, AbortSignal.timeout(15000), ...(signal ? [signal] : [])]);
        bounded.throwIfAborted();
        if (!enabled || !connected) throw studioError('STUDIO_MOBILE_RELAY_UNAVAILABLE', '请连接远控服务后再生成二维码。');
        let invitation;
        try {
          invitation = await createNativeInvitation(bounded);
          if (new URL(invitation.url).origin !== config.hostOrigin) throw new Error('Studio Host changed');
        } catch {
          throw studioError('STUDIO_MOBILE_NATIVE_INVITATION_FAILED', '无法生成原生远控邀请，请检查 Studio 的远程连接设置。');
        }
        const { url, expiresIn, confirmationCode, pairingId } = await issue({
          url: config.portalOrigin, hostId: config.hostId, token: identity().token,
          certificate: identity().certificate, invitation: invitation.url,
          fetch: hostFetch, signal: bounded,
        }).catch(() => { throw studioError('STUDIO_MOBILE_PAIRING_SERVICE_UNAVAILABLE', '手机配对服务暂不可用，请重试。'); });
        const code = qrcode(0, 'M');
        code.addData(url);
        code.make();
        return { image: code.createDataURL(5, 20), expiresIn, confirmationCode, ...(pairingId ? { pairingId } : {}) };
      });
    },
    async manage(action, id, signal) {
      const bounded = signal ? AbortSignal.any([lifetime.signal, signal]) : lifetime.signal;
      bounded.throwIfAborted();
      if (!identity()) {
        if (action === 'list') return { devices: [], pending: null };
        throw studioError('STUDIO_MOBILE_RECORD_UNAVAILABLE', '此配对记录已失效，请刷新列表。');
      }
      try {
        return await manage({ url: config.portalOrigin, hostId: config.hostId, token: identity().token,
          certificate: identity().certificate,
          action, id, fetch: hostFetch, signal: bounded });
      } catch (failure) {
        bounded.throwIfAborted();
        if (action !== 'list' && failure?.cause === 404) {
          throw studioError('STUDIO_MOBILE_RECORD_UNAVAILABLE', '此配对记录已失效，请刷新列表。');
        }
        throw studioError('STUDIO_MOBILE_MANAGEMENT_FAILED', '暂时无法管理手机配对，请重试。');
      }
    },
    close() {
      lifetime.abort();
      return serialize(stop);
    },
    pause: () => serialize(stop),
  };
}

export async function handleStudioMobileRemote({ mobileRemote, native, request, peer, endpoint, payload, signal }) {
  const host = request?.headers?.host ?? '';
  const isLocalOwner = peer?.principal?.kind === 'owner'
    && /^(?:127\.0\.0\.1|localhost|\[::1\])(?::[1-9][0-9]{0,4})?$/i.test(host)
    && ['127.0.0.1', '::ffff:127.0.0.1', '::1'].includes(request?.socket?.remoteAddress);
  if (endpoint === 'mobile-remote/status') {
    return { ok: true, value: (isLocalOwner && mobileRemote?.status()) || mobileRemoteUnavailable };
  }
  if (!isLocalOwner || !native || !mobileRemote?.setEnabled) {
    return { ok: false, error: { code: 'STUDIO_MOBILE_LOCAL_OWNER_REQUIRED',
      message: '请在已配置远控的电脑 Studio 上操作。', details: {} } };
  }
  try {
    if (endpoint === 'mobile-remote/set-enabled' && typeof payload?.enabled === 'boolean') {
      return { ok: true, value: await mobileRemote.setEnabled(payload.enabled, native.advertisedRoot(), signal) };
    }
    if (endpoint === 'mobile-remote/pair') {
      const value = await mobileRemote.createPairing(bounded => native.createInvitation(peer, bounded), signal);
      return { ok: true, value };
    }
    if (endpoint === 'mobile-remote/manage' && ['list', 'revoke', 'cancel'].includes(payload?.action)) {
      return { ok: true, value: await mobileRemote.manage(payload.action, payload.id, signal) };
    }
    throw studioError('STUDIO_MOBILE_INVALID_REQUEST', '手机远控请求无效。');
  } catch (error) {
    return { ok: false, error: {
      code: typeof error?.code === 'string' && error.code.startsWith('STUDIO_MOBILE_') ? error.code : 'STUDIO_MOBILE_UNAVAILABLE',
      message: typeof error?.code === 'string' && error.code.startsWith('STUDIO_MOBILE_') ? error.message : '手机远控暂不可用。', details: {},
    } };
  }
}
