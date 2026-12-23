// Caller has checked the current job, source, version, signing and artifact
// selection. Never cache those decisions, extracted files or credentials.
import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream, createWriteStream } from 'node:fs';
import { copyFile, lstat, mkdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

async function verifiedCopy(input, archive, artifact) {
  const hash = createHash('sha256');
  let bytes = 0;
  const output = createWriteStream(archive, { flags: 'wx', mode: 0o600 });
  let created = false;
  output.once('open', () => { created = true; });
  try {
    await pipeline(input, new Transform({
      transform(chunk, encoding, done) {
        bytes += chunk.length;
        if (bytes > artifact.size_in_bytes) return done(Error('Candidate exceeds GitHub artifact size'));
        hash.update(chunk);
        done(null, chunk);
      },
    }), output);
    const sha256 = hash.digest('hex');
    if (artifact.digest !== 'sha256:' + sha256 || bytes !== artifact.size_in_bytes) {
      throw Error('Candidate transport digest or size differs from GitHub');
    }
    return { bytes, sha256 };
  } catch (error) {
    if (created) await rm(archive, { force: true });
    throw error;
  }
}

export async function candidateArchive({ artifact, root, cache, request = fetch }) {
  if (artifact.expired || !/^sha256:[a-f0-9]{64}$/.test(artifact.digest) ||
      !Number.isSafeInteger(artifact.size_in_bytes) || artifact.size_in_bytes <= 0 ||
      !Number.isSafeInteger(artifact.id) || artifact.id <= 0) throw Error('Invalid GitHub artifact metadata');
  const archive = join(root, 'candidate.zip');
  const saved = cache && join(cache, artifact.id + '-' + artifact.digest.slice(7) + '.zip');
  if (saved) {
    const stat = await lstat(saved).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (stat?.isFile() && stat.size === artifact.size_in_bytes) {
      try {
        return { ...await verifiedCopy(createReadStream(saved), archive, artifact), cacheHit: true };
      } catch (error) {
        if (error.code === 'EEXIST') throw error;
        console.warn('Candidate cache failed verification. Fetching the original archive.');
      }
    }
  }
  const response = await request(artifact.archive_download_url, {
    headers: { Authorization: 'Bearer ' + process.env.GH_TOKEN }, signal: AbortSignal.timeout(900000),
  });
  if (!response.ok || !response.body) throw Error('Candidate download failed: HTTP ' + response.status);
  const verified = await verifiedCopy(response.body, archive, artifact);
  if (saved) {
    const temp = saved + '.' + randomUUID();
    try {
      await mkdir(cache, { recursive: true, mode: 0o700 });
      await copyFile(archive, temp, constants.COPYFILE_EXCL);
      await rename(temp, saved);
    } catch {
      console.warn('Cannot retain the verified candidate. The next invocation may download it again.');
    } finally {
      await rm(temp, { force: true }).catch(() => {});
    }
  }
  return { ...verified, cacheHit: false };
}
