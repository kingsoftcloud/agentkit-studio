/** Management is scoped to the Host's current account. It is independent of Agent bindings. */
import { createHash } from 'node:crypto';
import { createCloudEndpointPolicy } from './cloud-endpoints.mjs';
import { inspectKcmem } from './kcmem-client.mjs';

const contracts = {
  'knowledge-base': { id: 'DatasetId', detail: 'DescribeKnowledgeBase', create: 'CreateKnowledgeBase',
    update: 'ModifyKnowledgeBase', delete: 'DeleteKnowledgeBase', apiVersion: '2025-11-14' },
  'memory-instance': { id: 'MemoryCollectionId', detail: 'GetMemoryCollection', create: 'CreateMemoryCollection',
    update: 'UpdateMemoryCollection', delete: 'DeleteMemoryCollection', apiVersion: '2025-11-14' },
  'skill-space': { id: 'SkillSpaceId', detail: 'GetSkillSpace', create: 'CreateSkillSpace',
    update: 'UpdateSkillSpace', delete: 'DeleteSkillSpace' },
  mcp: { id: 'Id', detail: 'GetMCP', create: 'CreateMCP', update: 'UpdateMCP', delete: 'DeleteMCP' },
  // The Mem0 instance API and the AICP memory-collection API use different identities.
  kcmem: { id: 'Mem0InstanceId', list: 'ListMemZeroInstances', detail: 'GetMemZeroInstance', update: true, delete: true },
};

export const managementActions = new Set(Object.values(contracts).flatMap(entry =>
  [entry.list, entry.detail, entry.create, entry.update, entry.delete].filter(name => typeof name === 'string')));

const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const invalid = message => fail('CLOUD_RESOURCE_INVALID', message);
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const text = value => typeof value === 'string' ? value.trim() : '';
const requireId = (kind, value) => {
  const id = text(value);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,199}$/.test(id) ||
      (kind === 'mcp' && (!/^mcp-[a-zA-Z0-9-]+$/.test(id) || id.startsWith('mcp-local-')))) invalid('云端资源 ID 无效');
  return id;
};

function scopeOf(values, endpoint) {
  return hash([values.cloudServerUrl || endpoint, values.cloudRegion, values.cloudCustomSource,
    values.cloudAccountId, values.cloudAccessKey]);
}

export function cloudMcpCredential(values, endpoint, id) {
  return 'AGENTKIT_MCP_' + hash([scopeOf(values, endpoint), id]).slice(0, 32).toUpperCase();
}

// Project only the fields that appear in the management dialog. In particular,
// MCP creation keys, private endpoints and provider configurations stay in Node.
function project(kind, row) {
  if (kind === 'mcp') return {
    id: row.mcp_id, name: row.name, description: row.description, status: row.status, region: row.region,
    toolCount: Array.isArray(row.tools) ? row.tools.length : undefined, authenticated: row.enable_auth,
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
  if (kind === 'kcmem') return {
    id: row.Mem0InstanceId, name: row.Mem0InstanceName, description: row.Description,
    status: row.StatusName || row.Status, region: row.Region, engine: row.Engine, version: row.EngineVersion,
    projectName: row.ProjectName, instanceType: row.Mem0InstanceType,
  };
  const base = { id: row.Id, name: row.Name, description: row.Description, status: row.Status };
  if (kind === 'skill-space') return { ...base, createdAt: row.CreateTimeStamp, updatedAt: row.UpdateTimeStamp };
  if (kind === 'memory-instance') return { ...base, id: row.MemoryCollectionId, region: row.Region,
    createdAt: row.CreateTime, updatedAt: row.LastUpdateTime, memoryType: row.MemoryType };
  return { ...base, documentCount: row.DocumentCount, computeUnit: row.ComputeUnit,
    projectId: row.ProjectId, chargeType: row.ChargeType, method: row.RetrievalModelDict?.SearchMethod,
    createdAt: row.CreatedAt, updatedAt: row.UpdatedAt };
}

function changes(kind, input, current, region) {
  const create = !current;
  const Name = text(input.name);
  const Description = text(input.description);
  if (Description.length > 200) invalid('描述不能超过 200 个字符');
  if (kind === 'mcp') {
    if (!create) {
      if (typeof input.description !== 'string' || Description === (current.description || '')) invalid('请先修改服务描述');
      return { Description };
    }
    if (!/^[a-zA-Z][a-zA-Z0-9-]{1,62}$/.test(Name)) invalid('MCP 名称需以字母开头，包含 2 至 63 个字母、数字或短横线');
    const path = text(input.packageUrl);
    const bucket = path.match(/^ks3:\/\/([a-z0-9][a-z0-9.-]{1,61}[a-z0-9])\/[^?#\\\s]+\.zip$/i)?.[1];
    if (!bucket || path.split('/').includes('..') || path.length > 1024) invalid('请填写有效的 KS3 代码包地址，如 ks3://bucket/path/service.zip');
    return { Name, Description, Region: region, DeploymentType: 'Code',
      CodeConfig: { Path: path, Bucket: bucket, Region: region }, Access: { AuthType: 'ApiKey' } };
  }
  if (kind === 'skill-space') {
    if (!/^[a-zA-Z0-9_-]{4,64}$/.test(Name)) invalid('技能空间名称限 4 至 64 个字母、数字、下划线或短横线');
  } else if (!/^[\p{L}\p{N}_-]{1,40}$/u.test(Name)) invalid('名称限 1 至 40 个文字、数字、下划线或短横线');
  if (!create) {
    const update = {};
    if (Name !== current.name) update[kind === 'kcmem' ? 'MemoryName' : 'Name'] = Name;
    if (kind !== 'knowledge-base' && typeof input.description === 'string' && Description !== (current.description || '')) update.Description = Description;
    if (!Object.keys(update).length) invalid('请先修改资源信息');
    return update;
  }
  if (kind === 'skill-space') return { Name, Description };
  const ProjectId = text(input.projectId);
  if (ProjectId && !/^\d{1,20}$/.test(ProjectId)) invalid('项目 ID 应为数字');
  const plan = { Name, ...(ProjectId && { ProjectId }), ChargeType: 'PrePaidByHourUsage' };
  if (kind === 'knowledge-base') return { ...plan, IndexingTechnique: 'intelligence_fast', ComputeUnit: 1 };
  return { ...plan, Description, MemoryType: '1', LongTermConfiguration: { Strategies: [{ Type: '_sys_general' }] } };
}

async function listKcmem(read) {
  const items = [];
  for (let page = 0; page < 100; page++) {
    const data = await read('ListMemZeroInstances', { Offset: items.length, Limit: 100 });
    if (data.HasPermission === false) fail('CLOUD_ACCESS_DENIED', '当前账号尚无 KCMem 访问权限');
    if (!Array.isArray(data.Mem0Instances)) fail('SERVER_INVALID_RESPONSE', 'KCMem 目录格式不兼容');
    items.push(...data.Mem0Instances.map(row => project('kcmem', row)));
    if (items.length >= data.TotalCount || !data.Mem0Instances.length || data.TotalCount == null) {
      return { items, connectionRef: 'agentengine-server', source: 'agentengine-server' };
    }
  }
  fail('RESOURCE_CATALOG_TOO_LARGE', 'KCMem 目录过大，请在控制台查看');
}

function verifyReceipt(kind, operation, id, data) {
  if (operation === 'delete') {
    const confirmed = kind === 'knowledge-base' ? data?.Result === true
      : kind === 'memory-instance' ? data?.MemoryCollectionId === id : data?.Deleted === true;
    if (confirmed) return id;
  } else {
    const saved = kind === 'mcp' ? data?.mcp_id : kind === 'memory-instance' ? data?.MemoryCollectionId
      : kind === 'skill-space' && operation === 'create' ? data?.SpaceId : data?.Id;
    if (text(saved) && (!id || saved === id)) return saved;
  }
  fail('CLOUD_RESOURCE_UNCONFIRMED', '没有收到匹配的云端回执，请先刷新目录核对，不要重复提交');
}

export function createCloudResourceManager(options, api) {
  const { configuration, serverUrl = '', credentials } = options;
  return async function manageCloudResource(payload, { signal } = {}) {
    const { kind, operation, form = {} } = payload || {};
    if (!Object.hasOwn(contracts, kind)) invalid('不支持的云端资源类型');
    const contract = contracts[kind];
    if (!['list', 'inspect', 'create', 'update', 'delete'].includes(operation) ||
        (operation !== 'inspect' && !contract[operation])) invalid('当前资源不支持此操作');
    const resolved = await configuration.resolve();
    const { values } = resolved;
    const stage = values.cloudRegion?.toLowerCase() === 'pre-online';
    const region = stage ? 'cn-beijing-6' : values.cloudRegion || 'cn-beijing-6';
    const context = { region, environment: stage ? 'pre-online' : 'online' };
    const request = async (action, body) => {
      const run = action === 'GetSkillSpace' ? api.skillAction : api.action;
      const result = await run(action, body, { signal, apiVersion: contract.apiVersion }, resolved);
      return result.data || {};
    };
    if (operation === 'list') return listKcmem(request);
    const id = operation === 'create' || (operation === 'inspect' && payload.resourceId == null)
      ? '' : requireId(kind, payload.resourceId);
    if (!id && !contract.create) invalid('此资源不支持在 Studio 中新建');
    if (!id && (!values.cloudAccessKey || !values.cloudSecretKey)) {
      fail('CLOUD_CREDENTIALS_MISSING', '请先配置云端凭证');
    }
    const key = id ? { [contract.id]: id } : {};
    let record, memory;
    if (id) {
      if (kind === 'kcmem') {
        const policy = createCloudEndpointPolicy({ innerMilvusUrl: options.innerMilvusUrl });
        const base = new URL(values.cloudServerUrl || serverUrl || policy.publicKop);
        if (policy.isKop(base)) {
          memory = await inspectKcmem(options, policy, values, region, id, signal);
          record = memory.record;
        } else {
          // A custom AgentEngine does not authorize sending its data or keys to Milvus.
          if (operation !== 'inspect') invalid('自定义 Server 仅支持查看 KCMem 实例');
          const data = await request(contract.detail, key);
          record = project(kind, data.Mem0Instance || {});
          context.limited = true;
        }
      } else {
        record = project(kind, await request(contract.detail, key));
      }
      if (record.id !== id || !text(record.name)) fail('SERVER_INVALID_RESPONSE', '云端返回的资源与当前选择不一致');
    }
    // Account switches and changes made in the console invalidate an open edit
    // or delete dialog. Do not sign a stale form with the newly selected keys.
    const ref = hash([scopeOf(values, serverUrl), kind, id, record]);
    if (operation === 'inspect') return { ...context, ref, record };
    if (payload.ref !== ref) fail('CLOUD_RESOURCE_CHANGED', '资源或云端账号已变化，请刷新后重新确认');
    if (operation === 'create' && kind !== 'skill-space' && payload.confirmCost !== true) invalid('请确认云端资源的计费方式');
    if (operation === 'create' && kind === 'mcp' && typeof credentials?.set !== 'function') {
      fail('CREDENTIAL_STORE_UNAVAILABLE', '当前 Host 无法保存 MCP 服务凭证，未发起创建');
    }
    if (operation === 'delete' && payload.confirmName !== record.name) invalid('请输入要删除的资源名称');
    const fields = operation === 'delete' ? {} : changes(kind, form, record, region);
    if (memory) {
      if (operation === 'delete' && record.agentCount > 0) invalid('请先解绑正在使用该记忆库的智能体');
      await memory.save(operation, fields);
      return { kind, operation, resourceId: id };
    }
    const data = await request(contract[operation], { ...key, ...fields });
    const resourceId = verifyReceipt(kind, operation, id, data);
    const receipt = { kind, operation, resourceId };
    if (kind === 'mcp' && operation !== 'update') {
      const name = cloudMcpCredential(values, serverUrl, resourceId);
      if (operation === 'create') {
        try {
          if (!text(data.api_key)) throw new Error('missing service credential');
          await credentials.set(name, data.api_key);
        } catch {
          receipt.warning = '服务已创建，但访问凭证未能保存。请在云端检查凭证，不要重复创建服务。';
        }
      } else {
        try { await credentials?.unset?.(name); }
        catch { receipt.warning = '云端服务已删除，本机凭证未能清理。'; }
      }
    }
    return receipt;
  };
}
