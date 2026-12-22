export const mobilePairingCodePattern = /^[A-Za-z0-9_-]{43}$/;
export const mobileConfirmationPattern = /^[0-9]{6}$/;
export const mobileRecordIdPattern = /^[a-f0-9]{64}$/;
export const desktopHostPattern = /^pc-[a-f0-9]{48}$/;

// The portal, desktop and Gateway agree on a dedicated, per-device origin.
// Never follow a different target returned in a dynamic desktop listing.
export function desktopHostOrigin(hostId, portalOrigin) {
  const url = new URL(portalOrigin);
  if (!desktopHostPattern.test(hostId) || url.protocol !== 'https:' || url.origin !== portalOrigin
    || !/^[a-z0-9-]+(?:\.[a-z0-9-]+){2,}$/.test(url.hostname)) return null;
  return 'https://' + hostId + '.studio.' + url.host.slice(url.host.indexOf('.') + 1);
}

function timestamp(value) {
  return Number.isSafeInteger(value) && value > 0 && value <= 8_640_000_000_000;
}

function boundedRecord(value) {
  return value && typeof value.id === 'string' && mobileRecordIdPattern.test(value.id) && timestamp(value.expiresAt);
}

export function readMobilePairingReply(result, expectedOrigin) {
  const link = new URL(result.url);
  if (link.protocol !== 'https:' || (expectedOrigin && link.origin !== expectedOrigin)
    || link.pathname !== '/' || link.search || link.username || link.password
    || !link.hash.startsWith('#pair=') || !mobilePairingCodePattern.test(link.hash.slice(6))
    || typeof result.confirmationCode !== 'string' || !mobileConfirmationPattern.test(result.confirmationCode)
    || !Number.isInteger(result.expiresIn) || result.expiresIn < 1 || result.expiresIn > 120
    || (result.pairingId !== undefined && (typeof result.pairingId !== 'string' || !mobileRecordIdPattern.test(result.pairingId)))) {
    throw new Error('Invalid mobile pairing reply');
  }
  return { url: link.href, expiresIn: result.expiresIn, confirmationCode: result.confirmationCode,
    ...(result.pairingId ? { pairingId: result.pairingId } : {}) };
}

export function readMobilePairingRecords(value) {
  if (!value || !Array.isArray(value.devices) || (value.pending !== null && !boundedRecord(value.pending))
    || !value.devices.every(device => boundedRecord(device) && ['ios', 'android', 'browser'].includes(device.platform)
      && (device.pairedAt === null || timestamp(device.pairedAt)))) {
    throw new Error('Invalid mobile pairing records');
  }
  const devices = value.devices.map(({ id, platform, pairedAt, expiresAt }) => ({ id, platform, pairedAt, expiresAt }));
  const pending = value.pending ? { id: value.pending.id, expiresAt: value.pending.expiresAt } : null;
  return { devices, pending };
}
