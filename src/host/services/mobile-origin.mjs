import { createHash, createPrivateKey, randomBytes, X509Certificate } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { desktopHostOrigin } from '../../studio-relay/pairing-contract.mjs';
import { desktopHostId } from '../../studio-relay/transport.mjs';

export const name = 'agentkit-mobile-origin';
export const inject = ['webStartup', 'webApp', 'webServer', 'credentials'];
const defaultPortal = 'https://agentkit-remote.agent.kspmas.ksyun.com';

async function createCertificate(hostId) {
  const { generate } = await import('selfsigned');
  const pair = await generate([{ name: 'commonName', value: hostId }], {
    keyType: 'ec', curve: 'P-256', algorithm: 'sha256',
    notBeforeDate: new Date(Date.now() - 300_000),
    notAfterDate: new Date(Date.now() + 365 * 86400_000),
    extensions: [
      { name: 'basicConstraints', cA: false },
      { name: 'keyUsage', digitalSignature: true },
      { name: 'extKeyUsage', serverAuth: true },
      { name: 'subjectAltName', altNames: [{ type: 2, value: hostId }] },
    ],
  });
  return { key: pair.private, cert: pair.cert };
}

// The ID is public. Its preimage and private TLS key live only in DSH's
// credential store and are never placed in the profile, QR or browser.
export async function desktopIdentity(credentials, profile, portalOrigin) {
  const scope = createHash('sha256').update(JSON.stringify([profile, portalOrigin])).digest('hex');
  const ref = 'agentkit-studio/mobile-' + scope;
  const saved = await credentials.readRecord(ref);
  const token = saved === undefined ? randomBytes(32).toString('base64url')
    : saved.kind === 'grant' && saved.payload?.token;
  if (typeof token !== 'string' || !/^[a-zA-Z0-9_-]{43}$/.test(token)) throw new Error('Invalid mobile identity');
  const hostId = desktopHostId(token);
  const hostOrigin = desktopHostOrigin(hostId, portalOrigin);
  if (!hostOrigin) throw new Error('Invalid mobile origin');
  let identity;
  function read(record) {
    const { key, cert } = record.payload;
    const x509 = new X509Certificate(cert);
    if (record.payload.token !== token || !x509.checkPrivateKey(createPrivateKey(key)) || x509.checkHost(hostId) !== hostId
      || !x509.verify(x509.publicKey) || x509.ca) throw new Error('Invalid mobile identity');
    return { key, cert, token, certificate: x509.raw.toString('base64url'), expires: Date.parse(x509.validTo) };
  }
  if (saved) identity = read(saved);
  return {
    hostId, hostOrigin, portalOrigin, relayOrigin: portalOrigin,
    current: () => identity,
    async activate() {
      if (identity?.expires > Date.now()) return identity;
      const payload = { token, ...await createCertificate(hostId) };
      const result = await credentials.modifyRecord(ref, async record => {
        if (record && read(record).expires > Date.now()) return undefined;
        return { kind: 'grant', payload };
      });
      identity = read(result);
      return identity;
    },
  };
}

async function resolveDesktop(ctx, env) {
  const profile = ctx.get('profileContext');
  if (!profile?.startedBundles?.includes('@deepseek-ai/dsh-desktop-host')
    || env.AGENTKIT_STUDIO_MOBILE_REMOTE_CONFIG_FILE || env.AGENTENGINE_MANIFEST_PATH
    // A development Host may inject a local-only session token in its index.
    || env.AGENTKIT_STUDIO_HOST_SESSION_TOKEN
    || env.AGENTKIT_RUNTIME_AGENT_ID || env.AGENTKIT_RUNTIME_BUILD_ID || ctx.webStartup.publicUrl
    || ctx.webServer.host !== '127.0.0.1' || ctx.webServer.protocol !== 'http:') return null;
  // An operator-managed registration always wins, even if it is malformed.
  const file = join(env.AGENTKIT_HOME || join(homedir(), '.agentkit'), 'studio', 'mobile-remote.json');
  try { await lstat(file); return null; }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  return desktopIdentity(ctx.credentials, profile.dir, env.AGENTKIT_STUDIO_MOBILE_ORIGIN || defaultPortal);
}

export async function apply(ctx) {
  // A broken identity must not prevent local Studio from starting.
  const desktop = await resolveDesktop(ctx, process.env).catch(() => null);
  ctx.provide('studioMobileOrigin', { desktop, startup: ctx.webStartup, web: ctx.webApp });
}
