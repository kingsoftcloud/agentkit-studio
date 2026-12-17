import { credential, hostIdPattern } from './transport.mjs';
import { mobilePairingCodePattern, mobileRecordIdPattern, readMobilePairingRecords, readMobilePairingReply } from './pairing-contract.mjs';

function studioPairingEndpoint(url, hostId, operation) {
  const portal = new URL(url);
  if (portal.protocol !== 'https:' || portal.pathname !== '/' || portal.search || portal.hash || portal.username || portal.password) {
    throw new Error('Studio mobile pairing requires its HTTPS origin');
  }
  if (!hostIdPattern.test(hostId ?? '')) throw new Error('Invalid Studio Relay Host ID');
  return new URL(`/agentengine/mobile/v1/studios/${hostId}/${operation}`, portal);
}

function requestStudioPairingEndpoint({ endpoint, token, certificate, body, signal, send }) {
  const deadline = AbortSignal.timeout(15000);
  return send(endpoint, {
    method: 'POST', redirect: 'error', signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    headers: { authorization: `Bearer ${credential(token)}`, 'content-type': 'application/json',
      ...(certificate ? { 'x-studio-certificate': certificate } : {}) },
    body: JSON.stringify(body),
  });
}

export async function requestMobileStudioPairing({ url, hostId, token, certificate, invitation, signal, fetch: send = globalThis.fetch }) {
  const endpoint = studioPairingEndpoint(url, hostId, 'pair');
  const native = new URL(invitation);
  const code = native.hash.slice(1);
  if (native.protocol !== 'https:' || native.pathname !== '/' || native.search !== '?login=qr'
    || native.username || native.password || !mobilePairingCodePattern.test(code)) {
    throw new Error('A native Studio QR invitation is required');
  }
  const reply = await requestStudioPairingEndpoint({ endpoint, token, certificate, body: { code }, signal, send });
  if (!reply.ok) throw new Error('Studio mobile pairing request failed', { cause: reply.status });
  return readMobilePairingReply(await reply.json(), endpoint.origin);
}

export async function requestMobileStudioManagement({ url, hostId, token, certificate, action, id, signal, fetch: send = globalThis.fetch }) {
  if (action !== 'list' && (!['revoke', 'cancel'].includes(action) || typeof id !== 'string' || !mobileRecordIdPattern.test(id))) {
    throw new Error('Invalid mobile pairing management request');
  }
  const endpoint = studioPairingEndpoint(url, hostId, 'devices');
  const body = action === 'list' ? { action } : { action, id };
  const reply = await requestStudioPairingEndpoint({ endpoint, token, certificate, body, signal, send });
  if (action === 'list' && reply.ok) return readMobilePairingRecords(await reply.json());
  if (action !== 'list' && reply.status === 204) return { ok: true };
  throw new Error('Studio mobile pairing management failed', { cause: reply.status });
}
