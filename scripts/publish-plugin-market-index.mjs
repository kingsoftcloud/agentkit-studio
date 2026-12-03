#!/usr/bin/env node
/** Publish the reviewed desktop plugin index to its fixed KS3 object. */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import product from '../src/product.json' with { type: 'json' };
import { ks3V2Authorization } from '../src/ks3-release-store.mjs';
import { validateIndex } from './build-plugin-market-index.mjs';

const bucket = 'agentkit';
const objectKey = 'studio/plugin-market/index.json';
const indexUrl = `https://${bucket}.ks3-cn-beijing.ksyuncs.com/${objectKey}`;
const timeoutMs = 30_000;
const staleIndex = 'The KS3 index changed after this candidate was generated. Refresh the candidate and review it again.';

async function matchesBytes(body, candidate) {
  if (!body) return false;
  let offset = 0;
  for await (const chunk of body) {
    const end = offset + chunk.length;
    if (!candidate.subarray(offset, end).equals(chunk)) return false;
    offset = end;
  }
  return offset === candidate.length;
}

async function readPublicIndex(candidate, fetchImpl) {
  const response = await fetchImpl(indexUrl, {
    method: 'GET', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Anonymous KS3 index read failed (HTTP ${response.status})`);
  }
  return { etag: response.headers.get('etag'), matches: await matchesBytes(response.body, candidate) };
}

export async function publishPluginMarketIndex({ candidate, etag, dryRun = false,
  environment = process.env, fetchImpl = fetch, now = () => new Date() }) {
  if (product.desktop.defaultPluginIndexUrl !== indexUrl) throw new Error('The desktop index URL does not match the configured KS3 publication target');
  const expectedETag = etag.trim();
  if (!/^"[^"\s,]+"$/u.test(expectedETag)) throw new Error('index.etag must contain a single quoted ETag');
  const index = JSON.parse(candidate.toString('utf8'));
  const problems = validateIndex(index, { bundled: false, indexUrl });
  if (problems.length) throw new Error(`Invalid plugin index: ${problems[0].path} ${problems[0].reason}`);
  if (index.plugins.length === 0) throw new Error('The plugin index must contain at least one plugin');
  const details = { url: indexUrl, plugins: index.plugins.length, sha256: createHash('sha256').update(candidate).digest('hex') };

  const current = await readPublicIndex(candidate, fetchImpl);
  if (current.matches) return { ...details, status: 'already-published' };
  if (current.etag !== expectedETag) throw new Error(staleIndex);
  if (dryRun) return { ...details, status: 'ready' };

  const accessKey = environment.STUDIO_PLUGIN_MARKET_KS3_ACCESS_KEY;
  const secretKey = environment.STUDIO_PLUGIN_MARKET_KS3_SECRET_KEY;
  if (!accessKey?.trim() || !secretKey?.trim()) throw new Error('Configure STUDIO_PLUGIN_MARKET_KS3_ACCESS_KEY and STUDIO_PLUGIN_MARKET_KS3_SECRET_KEY in the studio-plugin-market environment');
  const headers = {
    Date: now().toUTCString(),
    'Content-Length': String(candidate.length),
    'Content-Type': 'application/json',
    'Content-MD5': createHash('md5').update(candidate).digest('base64'),
    'Cache-Control': 'no-cache',
    'If-Match': expectedETag,
    'x-kss-acl': 'public-read',
  };
  headers.Authorization = ks3V2Authorization({ method: 'PUT', bucket, objectKey, headers, accessKey, secretKey });

  let failure;
  try {
    const response = await fetchImpl(indexUrl, {
      method: 'PUT', body: candidate, headers, redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
    });
    await response.body?.cancel();
    if (!response.ok) failure = response.status === 412 ? staleIndex : `KS3 index upload failed (HTTP ${response.status})`;
  } catch {
    failure = 'The KS3 upload did not return a result';
  }
  // Reconcile the exact public bytes even if KS3 accepted a request whose response was lost.
  const published = await readPublicIndex(candidate, fetchImpl).catch(error => {
    throw new Error(`${failure ?? 'KS3 accepted the upload'}. Public verification failed: ${error.message}`);
  });
  if (!published.matches) throw new Error(failure ?? 'The public KS3 index does not match the reviewed candidate');
  return { ...details, status: failure ? 'verified-after-upload' : 'published' };
}

if (import.meta.main) {
  try {
    const defaultDirectory = fileURLToPath(new URL('../distribution/plugin-market/', import.meta.url));
    const { values } = parseArgs({ options: {
      directory: { type: 'string', default: defaultDirectory }, 'dry-run': { type: 'boolean' },
    } });
    const [candidate, etag] = await Promise.all([
      readFile(join(values.directory, 'index.json')),
      readFile(join(values.directory, 'index.etag'), 'utf8'),
    ]);
    console.log(JSON.stringify(await publishPluginMarketIndex({ candidate, etag, dryRun: values['dry-run'] })));
  } catch (error) {
    console.error(`error: ${error.message}`);
    process.exitCode = 1;
  }
}
