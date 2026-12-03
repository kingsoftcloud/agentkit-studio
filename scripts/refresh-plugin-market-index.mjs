#!/usr/bin/env node
/** Prepare a reviewable update to the desktop's KS3 plugin index. */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import product from '../src/product.json' with { type: 'json' };
import {
  buildVersions, compareSemver, fetchJson, mapWithConcurrency, parseSources, registryUrl, validateIndex,
} from './build-plugin-market-index.mjs';
import { auditText } from './public-surface-audit.mjs';

const communityUrl = 'https://dshopen.org/index.json';
const communityRepository = 'https://github.com/polang233/dsh-plugin-index';
const publishedUrl = product.desktop.defaultPluginIndexUrl;
const outputDirectory = new URL('../distribution/plugin-market/', import.meta.url);
const communitySources = new URL('../assets/plugin-market/sources.txt', import.meta.url);
const personalAssistant = '@kingsoftcloud/agentkit-personal-assistant';

function assertIndex(document, label, indexUrl) {
  const problems = validateIndex(document, { bundled: false, indexUrl });
  if (problems.length) {
    throw new Error(`${label}: ${problems.map(({ path, reason }) => `${path} ${reason}`).join('\n')}`);
  }
  if (document.plugins.length === 0) throw new Error(`${label} contains no plugins`);
}

function installSourceKey({ type, registry, url, path }) {
  if (type === 'npm') return `npm:${new URL(registry ?? registryUrl).href}`;
  if (type === 'git') return `git:${url}#${path ?? ''}`;
  return undefined;
}

export function mergePluginMarketIndex(published, community, npmVersions = new Map()) {
  assertIndex(published, 'Published plugin index', publishedUrl);
  assertIndex(community, 'DSHOpen plugin index', communityUrl);
  const communityPlugins = new Map(community.plugins.map(plugin => [plugin.name, plugin]));
  let communityChanged = false;
  let addedVersions = 0;
  const plugins = published.plugins.map(plugin => {
    const upstream = communityPlugins.get(plugin.name);
    communityPlugins.delete(plugin.name);
    const knownVersions = new Set(plugin.versions.map(({ version }) => version));
    const newestBySource = new Map();
    for (const { version, source } of plugin.versions) {
      const key = installSourceKey(source);
      if (key === undefined) continue;
      const newest = newestBySource.get(key);
      if (newest === undefined || compareSemver(version, newest) > 0) newestBySource.set(key, version);
    }
    const additions = [];
    for (const candidates of [npmVersions.get(plugin.name) ?? [], upstream?.versions ?? []]) {
      for (const version of candidates) {
        const newest = newestBySource.get(installSourceKey(version.source));
        if (newest === undefined || knownVersions.has(version.version) || compareSemver(version.version, newest) <= 0) continue;
        knownVersions.add(version.version);
        additions.push(version);
        if (candidates === upstream?.versions) communityChanged = true;
      }
    }
    if (!additions.length) return plugin;
    addedVersions += additions.length;
    return {
      ...plugin,
      versions: [...plugin.versions, ...additions].sort((left, right) => compareSemver(right.version, left.version)),
    };
  });

  // Tarballs are maintained in the product index. Only bring npm and pinned
  // Git releases in from the community feed.
  const newPlugins = [];
  for (const plugin of communityPlugins.values()) {
    const versions = plugin.versions.filter(({ source }) => installSourceKey(source) !== undefined);
    if (versions.length === 0) continue;
    const icon = plugin.icon ? new URL(plugin.icon, communityUrl).href : undefined;
    newPlugins.push({ ...plugin, ...(icon ? { icon } : {}), versions });
  }
  if (newPlugins.length) communityChanged = true;
  if (newPlugins.length === 0 && addedVersions === 0) {
    return { index: published, addedPlugins: 0, addedVersions: 0, communityChanged: false };
  }
  const metadata = { ...published.metadata };
  if (newPlugins.length) {
    for (const key of ['categories', 'labels', 'sortKeys']) {
      const existing = published.metadata?.[key] ?? {};
      const incoming = Object.entries(community.metadata?.[key] ?? {}).filter(([id]) => !Object.hasOwn(existing, id));
      if (incoming.length) metadata[key] = { ...existing, ...Object.fromEntries(incoming) };
    }
  }
  const index = { ...published, metadata, plugins: [...plugins, ...newPlugins] };
  assertIndex(index, 'Candidate plugin index', publishedUrl);
  return { index, addedPlugins: newPlugins.length, addedVersions, communityChanged };
}

async function readIndex(url) {
  const response = await fetch(url, {
    cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(30_000),
    headers: { accept: 'application/json' },
  });
  if (!response.ok) throw new Error(`GET ${url} failed with HTTP ${response.status}`);
  const text = await response.text();
  return { document: JSON.parse(text), digest: createHash('sha256').update(text).digest('hex'), etag: response.headers.get('etag') };
}

async function readCuratedNpmVersions(document) {
  const curated = new Set(parseSources(await readFile(communitySources, 'utf8')));
  curated.add(personalAssistant);
  const registrySource = installSourceKey({ type: 'npm' });
  const names = document.plugins.filter(plugin => curated.has(plugin.name)
    && plugin.versions.some(({ source }) => installSourceKey(source) === registrySource)).map(({ name }) => name);
  const results = await mapWithConcurrency(names, 6, async name => {
    try {
      const packument = await fetchJson(`${registryUrl}/${encodeURIComponent(name)}`);
      if (packument.name !== name) throw new Error('npm returned a different package');
      return [name, buildVersions(packument)];
    } catch (error) {
      console.warn(`warning: ${name}: ${error.message}`);
      return [name, []];
    }
  });
  return new Map(results);
}

async function refresh(output) {
  if (!publishedUrl) {
    console.log('Studio has no configured default desktop plugin index');
    return;
  }
  const [published, community] = await Promise.all([
    readIndex(publishedUrl), readIndex(communityUrl),
  ]);
  if (!/^"[^"\s,]+"$/u.test(published.etag ?? '')) throw new Error('KS3 did not return a usable ETag');
  assertIndex(published.document, 'Published plugin index', publishedUrl);
  const npmVersions = await readCuratedNpmVersions(published.document);
  const { index, addedPlugins, addedVersions, communityChanged } = mergePluginMarketIndex(published.document, community.document, npmVersions);
  if (addedPlugins === 0 && addedVersions === 0) {
    console.log('The published plugin index has no new plugins or versions');
    return;
  }
  if (communityChanged) {
    index.provenance = {
      ...index.provenance,
      dshopen: {
        indexUrl: communityUrl,
        sourceRepository: communityRepository,
        repositoryLicense: 'GPL-3.0',
        licenseUrl: `${communityRepository}/blob/main/LICENSE`,
        indexSha256: community.digest,
      },
    };
  }
  const contents = `${JSON.stringify(index, null, 2)}\n`;
  const violations = auditText('distribution/plugin-market/index.json', Buffer.from(contents));
  if (violations.length) throw new Error(`Plugin index failed the public surface audit: ${violations.map(({ kind }) => kind).join(', ')}`);
  await mkdir(output, { recursive: true });
  await writeFile(join(output, 'index.json'), contents);
  await writeFile(join(output, 'index.etag'), `${published.etag}\n`);
  console.log(`Prepared ${index.plugins.length} plugins (${addedPlugins} new, ${addedVersions} new versions for existing plugins)`);
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { output: { type: 'string', default: fileURLToPath(outputDirectory) } } });
    await refresh(values.output);
  } catch (error) {
    console.error(`error: ${error.message}`);
    process.exitCode = 1;
  }
}
