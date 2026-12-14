import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

export async function readPrivateRelayFile(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    const userId = process.getuid?.();
    if (!info.isFile() || info.size > 32 * 1024
      || (userId !== undefined && (info.uid !== userId || (info.mode & 0o077) !== 0))) {
      throw new Error('A private Studio Relay file owned by the current user is required');
    }
    return await file.readFile('utf8');
  } finally {
    await file.close();
  }
}
