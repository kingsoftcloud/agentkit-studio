/** Local display preferences, separate from Agent definitions and Builds. */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const MAX_BYTES = 256 * 1024;
const MAX_DIMENSION = 1024;
const MAX_DATA_URL_LENGTH = 4 * Math.ceil(MAX_BYTES / 3) + 32;
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const jpegFrames = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

function pngDimensions(bytes) {
  if (bytes.length < 45 || !bytes.subarray(0, 8).equals(pngSignature)
    || bytes.readUInt32BE(8) !== 13 || bytes.toString('latin1', 12, 16) !== 'IHDR') return null;
  let hasImage = false;
  for (let offset = 33; offset + 12 <= bytes.length;) {
    const size = bytes.readUInt32BE(offset);
    const type = bytes.toString('latin1', offset + 4, offset + 8);
    offset += 12 + size;
    if (offset > bytes.length) return null;
    if (type === 'IDAT' && size > 0) hasImage = true;
    if (type === 'IEND') return hasImage && size === 0 && offset === bytes.length
      ? [bytes.readUInt32BE(16), bytes.readUInt32BE(20)] : null;
  }
  return null;
}

function jpegDimensions(bytes) {
  if (bytes.length < 14 || bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return null;
  let dimensions = null;
  for (let offset = 2; offset + 4 < bytes.length;) {
    if (bytes[offset++] !== 0xff) return null;
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (offset + 2 > bytes.length) return null;
    const size = bytes.readUInt16BE(offset);
    if (size < 2 || offset + size > bytes.length - 2) return null;
    if (jpegFrames.has(marker)) {
      if (dimensions || size < 8) return null;
      dimensions = [bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3)];
    }
    if (marker === 0xda) return size >= 6 && offset + size < bytes.length - 2 ? dimensions : null;
    offset += size;
  }
  return null;
}

function webpDimensions(bytes) {
  if (bytes.length < 25 || bytes.toString('latin1', 0, 4) !== 'RIFF' || bytes.readUInt32LE(4) !== bytes.length - 8
    || bytes.toString('latin1', 8, 12) !== 'WEBP') return null;
  let canvas = null, image = null, offset = 12;
  while (offset + 8 <= bytes.length) {
    const type = bytes.toString('latin1', offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    const data = offset + 8;
    offset = data + size + (size % 2);
    if (offset > bytes.length) return null;
    if (type === 'VP8X' && size === 10) canvas = [1 + bytes.readUIntLE(data + 4, 3), 1 + bytes.readUIntLE(data + 7, 3)];
    if (type === 'VP8 ' && size >= 10 && bytes.readUIntLE(data + 3, 3) === 0x2a019d) {
      image = [bytes.readUInt16LE(data + 6) & 0x3fff, bytes.readUInt16LE(data + 8) & 0x3fff];
    }
    if (type === 'VP8L' && size >= 5 && bytes[data] === 0x2f) {
      const bits = bytes.readUInt32LE(data + 1);
      image = [1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff)];
    }
    if (type === 'ANMF' && size >= 24 && canvas) {
      const right = 2 * bytes.readUIntLE(data, 3) + 1 + bytes.readUIntLE(data + 6, 3);
      const bottom = 2 * bytes.readUIntLE(data + 3, 3) + 1 + bytes.readUIntLE(data + 9, 3);
      if (right > canvas[0] || bottom > canvas[1]) return null;
      image = canvas;
    }
  }
  return offset === bytes.length && image && (!canvas || image.every((value, index) => value === canvas[index])) ? image : null;
}

const dimensionsByType = { 'image/png': pngDimensions, 'image/jpeg': jpegDimensions, 'image/webp': webpDimensions };
const invalid = (code, message) => Object.assign(new Error(message), { code });

function validateAvatar(dataUrl) {
  if (typeof dataUrl !== 'string') throw invalid('AGENT_AVATAR_INVALID', '头像必须是 PNG、JPEG 或 WebP 图片');
  if (dataUrl.length > MAX_DATA_URL_LENGTH) throw invalid('AGENT_AVATAR_TOO_LARGE', '头像图片不能超过 256 KiB');
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if (!match) throw invalid('AGENT_AVATAR_INVALID', '头像必须是 PNG、JPEG 或 WebP 图片');
  const [, type, encoded] = match;
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length > MAX_BYTES) throw invalid('AGENT_AVATAR_TOO_LARGE', '头像图片不能超过 256 KiB');
  const dimensions = bytes.toString('base64') === encoded ? dimensionsByType[type](bytes) : null;
  if (!dimensions || dimensions.some(value => value < 1)) throw invalid('AGENT_AVATAR_INVALID', '头像图片格式无效');
  if (dimensions.some(value => value > MAX_DIMENSION)) throw invalid('AGENT_AVATAR_DIMENSIONS', '头像宽高不能超过 1024 像素');
  return dataUrl;
}

export function createAgentAvatarStore({ storeDir }) {
  const pathFor = (scope, agentId) => join(storeDir, createHash('sha256').update(JSON.stringify([scope, agentId])).digest('hex') + '.txt');
  return {
    async get(scope, agentId) {
      try { return validateAvatar(await readFile(pathFor(scope, agentId), 'utf8')); }
      catch { return null; }
    },
    async set(scope, agentId, dataUrl) {
      const path = pathFor(scope, agentId);
      if (dataUrl === null) {
        await rm(path, { force: true });
        return null;
      }
      const avatarUrl = validateAvatar(dataUrl);
      await mkdir(storeDir, { recursive: true, mode: 0o700 });
      const temporary = path + '.' + randomUUID() + '.tmp';
      try {
        await writeFile(temporary, avatarUrl, { mode: 0o600, flag: 'wx' });
        await rename(temporary, path);
      } finally {
        await rm(temporary, { force: true });
      }
      return avatarUrl;
    },
  };
}
