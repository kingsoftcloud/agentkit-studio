/** Lazy Server definitions plus an identity-scoped cache. Template content is distributed separately. */
import { createHash, randomUUID } from 'node:crypto';
import { readFile, mkdir, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { isStudioTemplate, resourcePage, selectCollection } from './template-listing.mjs';
import { loadExpertCatalog } from '../packages/expert-catalog/src/release.mjs';
import { createTemplateCatalogClient, templateDigest } from './template-catalog-client.mjs';
import { createTemplatePackageCache } from './template-package-cache.mjs';
import { createPublicTemplateCatalogClient } from './public-template-catalog.mjs';
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
export async function createTemplateCatalogSource({ studioStoreDir, env = process.env, configuration, serverClient, fetchImpl = fetch }) {
  let settings;
  try {
    settings = JSON.parse(await readFile(join(studioStoreDir, 'template-source.json'), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const origin = env.AGENTKIT_TEMPLATE_SERVER_URL || settings?.origin;
  if (!origin && (env.AGENTKIT_TEMPLATE_CATALOG_FILE || settings?.source === 'local')) {
    const file = env.AGENTKIT_TEMPLATE_CATALOG_FILE;
    const local = await loadExpertCatalog(file || join(studioStoreDir, 'template-catalog', 'catalog.json'),
      { optional: !file, personalLocal: true });
    return {
      ...local,
      list(query = {}) {
        return selectCollection(local.list(), query.collection);
      },
      listResources(query = {}, include) {
        const items = local.resources().filter(item => item.kind === query.kind);
        const listing = selectCollection({ source: 'personal-catalog', items }, query.collection);
        return resourcePage(include ? listing.items.filter(include) : listing.items, query, listing);
      },
    };
  }
  const environment = env.AGENTKIT_TEMPLATE_ENVIRONMENT || settings?.environment || 'online';
  const direct = createTemplateCatalogClient({ origin, environment, configuration, serverClient, fetchImpl });
  const mirror = createPublicTemplateCatalogClient({ environment, fetchImpl });
  const client = {
    async action(name, payload = {}, options = {}) {
      if (origin) return direct.action(name, payload, options);
      const { values } = await (await configuration()).resolve();
      if (values.cloudAccessKey && values.cloudSecretKey) {
        const current = await state(values);
        if (Date.now() >= current.retryServerAt) {
          try {
            return await direct.action(name, payload, options);
          } catch (error) {
            if (options.signal?.aborted) throw error;
            current.retryServerAt = Date.now() + 60_000;
          }
        }
      }
      return mirror.action(name, payload, options);
    },
  };
  let active;
  async function state(values) {
    values ||= (await (await configuration()).resolve()).values;
    const identity = createHash('sha256')
      .update(JSON.stringify([origin || 'public-ks3', environment, values.cloudAccessKey || 'anonymous'])).digest('hex');
    if (active?.identity === identity) return active;
    const root = join(studioStoreDir, 'template-cache', identity);
    active = {
      identity, root, records: new Map(), index: new Map(), directories: new Map(), retryServerAt: 0,
      packages: createTemplatePackageCache({ directory: join(root, 'downloads'), client, fetchImpl }),
    };
    return active;
  }
  const key = ref => JSON.stringify([ref.catalogId, ref.id, ref.digest]);
  const canReadCache = error => error.code === 'TEMPLATE_SERVER_UNAVAILABLE' && ![401, 403].includes(error.status);
  async function save(path, value) {
    await mkdir(join(path, '..'), { recursive: true, mode: 0o700 });
    const temporary = path + '.' + randomUUID() + '.next';
    await writeFile(temporary, JSON.stringify(value), { mode: 0o600 });
    await rename(temporary, path);
  }
  // Filter the complete snapshot before counting or paging. In-flight reads
  // are shared by searches in the same account and expire after 30 seconds.
  function directory(current, kind) {
    if (!['agent', 'team', 'skill', 'mcp'].includes(kind)) fail('TEMPLATE_KIND_INVALID', '模板类型不可用');
    const previous = current.directories.get(kind);
    if (previous && Date.now() < previous.expires) return previous.pending;
    const entry = { expires: Infinity };
    entry.pending = loadDirectory(current, kind).then(listing => {
      if (listing.offline) current.directories.delete(kind);
      else entry.expires = Date.now() + 30_000;
      return listing;
    }, error => {
      current.directories.delete(kind);
      throw error;
    });
    current.directories.set(kind, entry);
    return entry.pending;
  }
  async function loadDirectory(current, kind) {
    const path = join(current.root, kind === 'agent' ? 'catalog.json' : kind + '.json');
    let result;
    try {
      result = await fetchDirectory(kind);
      await save(path, result);
    } catch (error) {
      if (!canReadCache(error)) throw error;
      try {
        const cached = JSON.parse(await readFile(path, 'utf8'));
        const items = cached.items.filter(isStudioTemplate);
        result = { ...cached, items, total: items.length, offline: true,
          notice: '当前显示上次加载的目录。网络恢复后可重试，未下载的资源需要联网。' };
      } catch { throw error; }
    }
    for (const item of result.items) current.index.set(item.id, { ...item, catalogId: result.catalogId });
    return result;
  }
  async function fetchDirectory(kind) {
    const first = await client.action('ListStudioTemplates', { Kind: kind, PageSize: 1000 });
    if (!first.catalogId || !Array.isArray(first.items)) fail('TEMPLATE_CATALOG_INVALID', '模板目录格式无效');
    const items = [...first.items];
    let part = first;
    for (let page = 2; part.hasMore; page++) {
      part = await client.action('ListStudioTemplates', { Kind: kind, CatalogId: first.catalogId, Page: page, PageSize: 1000 });
      if (part.catalogId !== first.catalogId || !part.items?.length || !Number.isSafeInteger(first.total) || items.length + part.items.length > first.total) fail('TEMPLATE_DEFINITION_CHANGED', '模板目录已更新，请刷新后重试');
      items.push(...part.items);
    }
    if (first.total != null && items.length !== first.total) fail('TEMPLATE_CATALOG_INVALID', '目录未完整加载，请重试');
    const visible = items.filter(isStudioTemplate);
    return { ...first, items: visible, total: visible.length, hasMore: false };
  }
  async function ensure(ref, kind = 'agent', options = {}) {
    const current = await state();
    const catalogId = ref.catalogId || current.index.get(ref.id)?.catalogId;
    const known = current.records.get(key(ref));
    if (known && known.item.kind === kind && known.catalogId === catalogId && ref.digest) return known.item;
    const cacheKey = createHash('sha256').update(key(ref)).digest('hex');
    const path = join(current.root, 'definitions', cacheKey + '.json');
    let result;
    try {
      result = await client.action('GetStudioTemplate', {
        CatalogId: catalogId, Id: ref.id, Kind: kind, Digest: ref.digest || '',
      }, options);
    } catch (error) {
      if (!canReadCache(error)) throw error;
      try { result = JSON.parse(await readFile(path, 'utf8')); } catch { throw error; }
    }
    if (result.item?.kind !== kind || result.item.id !== ref.id || (catalogId && catalogId !== result.catalogId)
      || templateDigest(result.item) !== result.digest || (ref.digest && result.digest !== ref.digest)) {
      fail('TEMPLATE_DEFINITION_CHANGED', '模板定义与锁定版本不一致，请刷新后重试');
    }
    const record = { ...result, item: { ...result.item, digest: result.digest, catalogId: result.catalogId } };
    current.records.set(key(record.item), record);
    current.records.set(key(ref), record);
    await save(path, result);
    return record.item;
  }
  function definition(ref) {
    const record = active?.records.get(key(ref));
    if (!record) fail('TEMPLATE_DEFINITION_CHANGED', '请重新加载模板详情');
    return record;
  }
  function get(ref) {
    return structuredClone(definition(ref).item);
  }
  function assets(ref) {
    const record = definition(ref);
    function expand(group) {
      const result = { ...group, additional: (group.additional || []).map(expand) };
      if (group.package) {
        const bundle = record.packages[group.package.digest];
        result.package = { ...bundle, ...group.package,
          archive: { ...record.archives[bundle.archiveId], catalogId: record.catalogId } };
      }
      return result;
    }
    return { root: undefined, dependencies: expand(record.item.dependencies || { skills: [], mcp: [] }) };
  }
  return {
    isRemote: true, client, ensure, get, assets, resource: get,
    async list(query = {}) {
      return selectCollection(await directory(await state(), 'agent'), query.collection);
    },
    prepare(ref) {
      const { name, description, spec, requirements, runtimes, examples, catalogId, id, version, digest } = get(ref);
      return { name, description, spec, requirements, runtimes, examples,
        templateSource: { catalog: 'studio-builtin', catalogId, id, version, digest } };
    },
    async listResources(query = {}, include) {
      const listing = selectCollection(await directory(await state(), query.kind), query.collection);
      return resourcePage(include ? listing.items.filter(include) : listing.items, query, listing);
    },
    async packageCache() { return (await state()).packages; },
    async avatar(ref) {
      const current = await state(), item = current.index.get(ref.id);
      if (!item?.artwork?.asset || (ref.digest && ref.digest !== item.digest)) return null;
      const file = await current.packages.download({ ...item.artwork.asset, catalogId: item.catalogId });
      const bytes = await readFile(file);
      if (bytes.length > 4 * 1024 * 1024) fail('TEMPLATE_ARTWORK_INVALID', '专家图片超过大小限制');
      const mime = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? 'image/png'
        : bytes[0] === 255 && bytes[1] === 216 ? 'image/jpeg'
        : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP' ? 'image/webp' : null;
      return mime ? `data:${mime};base64,${bytes.toString('base64')}` : null;
    },
  };
}
