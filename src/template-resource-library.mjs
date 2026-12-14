/** Available presets are separate from installed/selectable Agent resources. */
import { paginateResources } from './resource-catalog.mjs';
import { catalogSkillId } from './catalog-dependencies.mjs';
import { normalizeMcpCatalogPreset, needsMcpOAuth } from './mcp-catalog-auth.mjs';
export function createTemplateResourceLibrary({ catalog, dependencies, skills, mcps, credentials }) {
  const refOf = value => ({ id: value.id, digest: value.digest, catalogId: value.catalogId });
  const matches = (row, item) => row.name === item.preset?.key && row.server?.transport === item.preset?.server?.transport
    && (row.server?.transport === 'stdio' ? row.server.command === item.preset.server.command
      && JSON.stringify(row.server.args || []) === JSON.stringify(item.preset.server.args || []) : row.server?.endpointUrl === item.preset?.server?.endpointUrl);
  async function installed(item) {
    if (item.kind === 'skill') {
      const assets = catalog.resource(refOf(item)).dependencies;
      const id = catalogSkillId(assets.package, assets.skills[0]);
      return (await skills.listInstalled()).items.find(row => row.resourceId === id);
    }
    return (await mcps.list({ limit: Infinity })).find(row => matches(row, item));
  }
  return {
    async list(query = {}) {
      const localSkills = query.kind === 'skill' ? new Set((await skills.listInstalled()).items.map(row => row.resourceId)) : null;
      const localMcps = query.kind === 'mcp' ? await mcps.list({ limit: Infinity }) : [];
      const localMcp = item => localMcps.find(row => matches(row, item));
      const configurable = (item, local) => Boolean(item.preset?.server?.endpointUrl || item.preset?.server?.command)
        && (Boolean(local) || !needsMcpOAuth(item.preset));
      const include = item => item.kind === query.kind
        && (item.kind !== 'mcp' || !query.configurableOnly || configurable(item, localMcp(item)));
      const remote = catalog.listResources ? await catalog.listResources(query, include) : null;
      const rows = (remote?.items || catalog.resources().filter(include)).map(item => {
        let local;
        if (item.kind === 'skill') { const assets = item.dependencySummary ? {package:{digest:item.dependencySummary.packageDigest},skills:[item.dependencySummary.skill]} : catalog.resource(refOf(item)).dependencies; const id = catalogSkillId(assets.package, assets.skills[0]); if (localSkills.has(id)) local = { resourceId: id, status: 'ready' }; }
        else local = localMcp(item);
        const { preset: rawPreset, ...metadata } = item;
        const preset = normalizeMcpCatalogPreset(rawPreset, { hasLocalConnection: Boolean(local) });
        return { ...metadata, resourceId: item.id, installed: Boolean(local), installedResourceId: local?.resourceId, installedStatus: local?.status,
          requiresConfiguration: item.kind === 'mcp' && (preset.setupReasons?.length > 0 || preset.requiredCredentials?.length > 0 || preset.authorizationRequired === true),
          installable: item.kind === 'skill' || configurable(item, local),
          setupReasons: preset?.setupReasons || [], authType: preset?.authType, endpointUrl: preset?.server?.endpointUrl };
      });
      return remote ? {...remote,items:rows} : paginateResources(rows, query, { source: 'personal-catalog' });
    },
    async install(ref, options = {}) {
      await catalog.ensure?.(ref,'skill',options);
      const item = catalog.resource(ref);
      if (item.kind !== 'skill') throw Object.assign(new Error('MCP 需要确认当前连接配置后再探测'), { code: 'MCP_CONFIGURATION_REQUIRED' });
      return { items: await dependencies.materialize(item,options), fileCount: item.fileCount };
    },
    async prepare(ref) {
      // Resolve an Agent's exact pinned dependency, not a similarly named search result.
      const dependency = ref.dependencyKey;
      await catalog.ensure?.(ref, dependency ? 'agent' : 'mcp');
      const presetDependency = dependency && catalog.get(ref).dependencies?.mcp?.find(row => row.key === dependency);
      if (dependency && !presetDependency) throw new Error('专家的连接器依赖已变化，请重新选择模板');
      const item = dependency ? { ...presetDependency, kind: 'mcp', preset: presetDependency, version: presetDependency.server?.version }
        : catalog.resource(ref);
      if (item.kind !== 'mcp') throw new Error('请选择 MCP 连接器');
      const current = await installed(item);
      const preset = normalizeMcpCatalogPreset(item.preset, { hasLocalConnection: Boolean(current) });
      if (!current && needsMcpOAuth(preset)) throw Object.assign(new Error('此 MCP 需要 OAuth 授权，当前 Studio 尚未提供该授权流程；请等待 OAuth 接入支持。'), { code: 'MCP_OAUTH_UNSUPPORTED' });
      if (!preset?.server?.endpointUrl && !preset?.server?.command) throw new Error('此模板缺少可用的服务地址或启动命令');
      const requiredCredentials = await Promise.all((preset.requiredCredentials || []).map(async row => ({ ...row, configured: Boolean((await credentials.describe(row.name))?.configured) })));
      return { ...(current || {}), name: preset.key, displayName: item.name, description: item.description, version: item.version, server: current?.server || preset.server,
        ...(!dependency && { catalogRef: refOf(item), logo: item.logo }), requiredCredentials, setupReasons: preset.setupReasons || [], authorizationRequired: preset.authorizationRequired === true };
    },
  };
}
