/** Durable schedules belong to Server, never to the desktop's local timer. */
import { managedDeclaration } from './deployment-versions.mjs';
import { isManagedRuntimeType } from './runtime-types.mjs';
import { isDeepStrictEqual } from 'node:util';

const fail = (code, message) => Object.assign(new Error(message), { code });
const lower = value => Object.fromEntries(Object.entries(value).map(([key, item]) => [key[0].toLowerCase() + key.slice(1), item]));
const taskView = task => ({ ...lower(task), scope: 'cloud', target: { agentId: task.AgentId }, command: { payload: { content: task.Prompt } }, deliveryTarget: task.DeliveryTarget ? lower(task.DeliveryTarget) : null });
const taskDefinition = task => [task.displayName, task.command?.payload?.content, task.schedule,
  task.enabled, task.continuity, task.sessionId, task.deliveryTarget];
const specFields = { displayName: 'DisplayName', prompt: 'Prompt', schedule: 'Schedule', continuity: 'Continuity', sessionId: 'SessionId', enabled: 'Enabled', expectedRevision: 'ExpectedRevision' };
const specPayload = spec => {
  const payload = Object.fromEntries(Object.entries(specFields).filter(([key]) => spec[key] !== undefined).map(([key, target]) => [target, spec[key]]));
  if (spec.deliveryTarget !== undefined) payload.DeliveryTarget = spec.deliveryTarget === null ? null
    : { ChannelConfigId: spec.deliveryTarget.channelConfigId, BindingId: spec.deliveryTarget.bindingId };
  return payload;
};

function catalogIssue(reason) {
  if (reason?.code === 'CLOUD_ACCESS_DENIED') return 'permission';
  if (['CLOUD_CREDENTIALS_MISSING', 'CLOUD_CREDENTIALS_INVALID'].includes(reason?.code) || reason?.status === 401) return 'credentials';
  if (reason?.status === 402) return 'billing';
  if (reason?.code === 'SERVER_ACTION_NOT_REGISTERED') return 'unavailable';
  if (reason?.code === 'CLOUD_SCHEDULE_AGENT_UNSUPPORTED' || (reason?.action === 'GetAgent' && reason.status === 404)) return 'agent';
  return 'load';
}

export function createCloudSchedules({ agents, client, resolveConfiguration, deliveryTargets }) {
  const apiFor = async agentId => {
    if (!agentId) throw fail('CLOUD_SCHEDULE_AGENT_REQUIRED', '请选择云端部署的 Agent');
    const configuration = await resolveConfiguration?.();
    const cloud = (await client()).forAgent(agentId, configuration);
    try {
      await (await agents()).get(agentId);
    } catch (error) {
      if (error?.code !== 'DEPLOYMENT_AGENT_NOT_FOUND') throw error;
      const { data } = await cloud.get({ IncludeApiKey: false });
      const { deployment, runtime } = managedDeclaration(data);
      const framework = runtime.Name || deployment.Framework || data?.Basic?.Framework || deployment.ManagedRuntimeConfig?.RuntimeName;
      if (data?.Basic?.AgentId !== agentId || deployment.DeploymentType !== 'ManagedRuntime' || !isManagedRuntimeType(framework)) {
        throw fail('CLOUD_SCHEDULE_AGENT_UNSUPPORTED', '此云端 Agent 不支持 Studio 自动化');
      }
    }
    return cloud.schedules;
  };
  async function catalog(agentId, api) {
    const { data } = await api.list();
    if (!Array.isArray(data?.Tasks)) throw fail('CLOUD_SCHEDULE_RESPONSE_INVALID', '云端定时任务返回格式不兼容');
    if (data.Tasks.some(task => task.AgentId !== agentId)) throw fail('CLOUD_SCHEDULE_SCOPE_MISMATCH', '云端定时任务的 Agent 身份不一致');
    const availability = data.Availability || {};
    return { items: data.Tasks.map(taskView), enabled: availability.Enabled === true,
      deliverySupported: Array.isArray(availability.DeliveryContracts) && availability.DeliveryContracts.includes('ChannelOutbox/v1'),
      supported: Array.isArray(availability.RuntimeContracts) && availability.RuntimeContracts.includes('agentkit.responses/v1') };
  }
  async function ready(agentId, api, needsDelivery = false) {
    const result = await catalog(agentId, api);
    if (!result.enabled) throw fail('CLOUD_SCHEDULER_DISABLED', '云端调度服务未启用；请启用 Server Cloud Scheduler');
    if (needsDelivery && !result.deliverySupported) throw fail('CLOUD_SCHEDULE_DELIVERY_UNAVAILABLE', '云端渠道投递尚未就绪，请升级并配置云端投递服务');
    if (!result.supported) throw fail('CLOUD_SCHEDULE_RUNTIME_UNSUPPORTED', '云端调度服务尚未支持 Studio 运行时；请升级 Server 的 Responses 调度适配');
  }
  async function ownedTask(agentId, taskId, api) {
    const { data } = await api.get(taskId);
    if (!data?.Task || data.Task.AgentId !== agentId || data.Task.TaskId !== taskId) throw fail('CLOUD_SCHEDULE_SCOPE_MISMATCH', '任务不属于所选云端 Agent');
    return data.Task;
  }
  return {
    async execute(operation, payload = {}) {
      const { agentId, taskId } = payload;
      if (operation === 'list') {
        const catalogResult = agentId ? { items: [{ metadata: { id: agentId } }] } : await (await agents()).list();
        const targets = catalogResult.items;
        const results = await Promise.allSettled(targets.map(async target => catalog(target.metadata.id, await apiFor(target.metadata.id))));
        const warnings = [...(catalogResult.warnings || [])], items = [];
        let active = targets.length > 0, readable = 0;
        const readyAgentIds = [], deliveryReadyAgentIds = [], readIssues = new Set();
        results.forEach((result, index) => {
          if (result.status === 'fulfilled') {
            readable++;
            if (result.value.deliverySupported) deliveryReadyAgentIds.push(targets[index].metadata.id);
            if (result.value.enabled && result.value.supported) readyAgentIds.push(targets[index].metadata.id);
            items.push(...result.value.items);
            if (!result.value.enabled) { active = false; warnings.push('云端调度服务未启用'); }
            if (!result.value.supported) { active = false; warnings.push('云端调度服务尚未声明支持 Studio 运行时'); }
          } else {
            active = false;
            readIssues.add(catalogIssue(result.reason));
          }
        });
        const catalogReadable = readable > 0 || (targets.length === 0 && warnings.length === 0);
        if (!agentId && readIssues.size) warnings.push(readable ? '部分云端任务暂时无法读取，当前仅显示已读取的任务。' : '云端任务暂时无法读取。');
        return { items: items.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt)), nativeItems: [], warnings: [...new Set(warnings)],
          availability: { scope: 'cloud', alwaysOn: true, lifecycleOwner: 'agentengine-server', triggerActive: active, readyAgentIds, deliveryReadyAgentIds, catalogReadable,
            ...(!catalogReadable && { readIssue: readIssues.size === 1 ? [...readIssues][0] : 'load' }),
            ...(agentId && results[0].status === 'fulfilled' && { schedulerEnabled: results[0].value.enabled }) } };
      }
      const api = await apiFor(agentId);
      if (operation === 'delivery-targets') {
        await ready(agentId, api, true);
        if (!deliveryTargets) throw fail('CLOUD_SCHEDULE_DELIVERY_UNAVAILABLE', '渠道连接尚未配置');
        return deliveryTargets(agentId);
      }
      if (operation === 'create') {
        await ready(agentId, api, Boolean(payload.spec?.deliveryTarget));
        const { data } = await api.create(specPayload(payload.spec || {}));
        return taskView(data.Task);
      }
      if (operation === 'update') {
        const spec = payload.patch || {};
        if (spec.enabled !== false || spec.deliveryTarget) await ready(agentId, api, Boolean(spec.deliveryTarget));
        const task = await ownedTask(agentId, taskId, api);
        const base = spec.baseTask;
        let expectedRevision = spec.expectedRevision ?? task.Revision;
        if (base && expectedRevision !== task.Revision) {
          // Claiming a run advances Revision even though the editable fields
          // are unchanged. Keep the CAS check against the newly read revision.
          if (base.taskId !== taskId || base.revision !== expectedRevision
            || !isDeepStrictEqual(taskDefinition(base), taskDefinition(taskView(task)))) {
            throw fail('CLOUD_SCHEDULE_REVISION_CONFLICT', '任务配置已更新，请刷新后重新编辑');
          }
          expectedRevision = task.Revision;
        }
        const { data } = await api.update(taskId, { ...specPayload(spec), ExpectedRevision: expectedRevision });
        return taskView(data.Task);
      }
      const task = await ownedTask(agentId, taskId, api);
      if (operation === 'get') return taskView(task);
      if (operation === 'occurrences') {
        const { data } = await api.occurrences(taskId);
        if (!Array.isArray(data?.Occurrences) || data.Occurrences.some(item => item.TaskId !== taskId || item.AgentId !== agentId)) throw fail('CLOUD_SCHEDULE_SCOPE_MISMATCH', '云端执行记录的任务身份不一致');
        return { items: data.Occurrences.map(lower) };
      }
      if (operation === 'delete') return (await api.remove(taskId)).data;
      if (operation === 'run') { await ready(agentId, api); return (await api.run(taskId)).data; }
      throw fail('CLOUD_SCHEDULE_ACTION_INVALID', '不支持的云端定时任务操作');
    },
  };
}
