/** Durable schedules belong to Server, never to the desktop's local timer. */
import { managedDeclaration } from './deployment-versions.mjs';
import { isManagedRuntimeType } from './runtime-types.mjs';
import { cloudScheduleGuidance } from './cloud-schedule-guidance.mjs';
import { isDeepStrictEqual } from 'node:util';

const fail = (code, message) => Object.assign(new Error(message), { code });
const lower = value => Object.fromEntries(Object.entries(value).map(([key, item]) => [key[0].toLowerCase() + key.slice(1), item]));
const taskView = task => ({ ...lower(task), scope: 'cloud', target: { agentId: task.AgentId }, command: { payload: { content: task.Prompt } } });
const taskDefinition = task => [task.displayName, task.command?.payload?.content, task.schedule,
  task.enabled, task.continuity, task.sessionId, task.deliveryTarget];
const specFields = { displayName: 'DisplayName', prompt: 'Prompt', schedule: 'Schedule', continuity: 'Continuity', sessionId: 'SessionId', enabled: 'Enabled', expectedRevision: 'ExpectedRevision' };
const specPayload = spec => Object.fromEntries(Object.entries(specFields)
  .filter(([key]) => spec[key] !== undefined)
  .map(([key, target]) => [target, spec[key]]));

function catalogIssue(reason) {
  if (reason?.code === 'CLOUD_ACCESS_DENIED') return 'permission';
  if (['CLOUD_CREDENTIALS_MISSING', 'CLOUD_CREDENTIALS_INVALID'].includes(reason?.code) || reason?.status === 401) return 'credentials';
  if (reason?.status === 402) return 'billing';
  if (reason?.code === 'SERVER_ACTION_NOT_REGISTERED') return 'unavailable';
  if (reason?.code === 'CLOUD_SCHEDULE_AGENT_UNSUPPORTED' || (reason?.action === 'GetAgent' && reason.status === 404)) return 'agent';
  return 'load';
}

// A scheduled turn has ended by the time a question is inspected. Expose
// only the question the user would have seen, never a tool call or approval.
function stoppedQuestion(events) {
  if (!Array.isArray(events)) return;
  const call = events.findLast(event => event?.Type === 'tool_call' && event.Name === 'ask_user' && event.Status === 'failed');
  if (!call) return;
  let args = call.Args;
  if (typeof args === 'string') {
    try { args = JSON.parse(args); } catch { return; }
  }
  if (typeof args?.question !== 'string' || !args.question.trim()) return;
  return { text: args.question, options: Array.isArray(args.options) ? args.options.filter(item => typeof item === 'string') : [] };
}

// A continued session can span multiple invocations. Follow the Server's
// backwards cursor on a single snapshot, stopping at the first matching turn.
async function occurrenceMessages(api, occurrence, signal) {
  const { AgentId, SessionId, CommandId } = occurrence;
  const query = { IncludeToolEvents: occurrence.ErrorCode === 'interaction_required' };
  for (let page = 0; page < 5; page++) {
    const { data } = await api.messages(SessionId, query, { signal });
    if (data?.SessionId !== SessionId || !Array.isArray(data.Messages) || data.Messages.some(row =>
      row?.SessionId !== SessionId || (row.AgentId != null && row.AgentId !== AgentId))) {
      throw fail('CLOUD_SCHEDULE_SCOPE_MISMATCH', '云端消息与会话不匹配');
    }
    const { CursorSource, HistoryEpoch, SnapshotSeqId, NextCursor } = data;
    if (page && (CursorSource !== query.CursorSource || HistoryEpoch !== query.HistoryEpoch || SnapshotSeqId !== query.SnapshotSeqId)) {
      throw fail('CLOUD_SCHEDULE_SESSION_UNAVAILABLE', '会话历史已变化，请重新查看。');
    }
    const rows = data.Messages.filter(row => row.InvocationId === CommandId);
    if (rows.length || !data.HasMore) return rows;
    if (!['runtime', 'control'].includes(CursorSource) || !HistoryEpoch || !Number.isSafeInteger(SnapshotSeqId)
      || !Number.isSafeInteger(NextCursor) || NextCursor < 1 || NextCursor > SnapshotSeqId
      || (page && NextCursor >= query.BeforeSeqId)) break;
    Object.assign(query, { CursorSource, HistoryEpoch, SnapshotSeqId, BeforeSeqId: NextCursor });
  }
  throw fail('CLOUD_SCHEDULE_SESSION_UNAVAILABLE', '无法定位这次执行的历史消息。');
}

async function readOccurrenceSession(api, occurrence, signal) {
  const { AgentId, SessionId, CommandId, OccurrenceId } = occurrence || {};
  if (!SessionId || !CommandId || !OccurrenceId) throw fail('CLOUD_SCHEDULE_SESSION_UNAVAILABLE', '本次执行没有可读取的会话。');
  const { data: details } = await api.session(SessionId, { signal });
  if (details?.Session?.AgentId !== AgentId || details.Session.SessionId !== SessionId) {
    throw fail('CLOUD_SCHEDULE_SCOPE_MISMATCH', '会话不属于当前 Agent');
  }
  const session = { sessionId: SessionId, occurrenceId: OccurrenceId, messages: [] };
  for (const row of await occurrenceMessages(api, occurrence, signal)) {
    if (!['user', 'assistant'].includes(row.Role)) continue;
    const text = typeof row.Content === 'string' ? row.Content : row.Content?.text;
    if (typeof text === 'string' && text.trim()) session.messages.push({ role: row.Role, text });
    if (occurrence.ErrorCode === 'interaction_required' && row.Role === 'assistant') {
      const question = stoppedQuestion(row.ToolEvents);
      if (question) session.question = question;
    }
  }
  return session;
}

export function createCloudSchedules({ agents, client, resolveConfiguration }) {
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
    const policy = availability.ExecutionPolicy;
    return { items: data.Tasks.map(taskView), enabled: availability.Enabled === true,
      reason: cloudScheduleGuidance(availability.UnavailableReason) ? availability.UnavailableReason : undefined,
      readOnly: policy?.PermissionMode === 'read-only' && policy.OnInteraction === 'stop',
      supported: !availability.UnavailableReason && Array.isArray(availability.RuntimeContracts) && availability.RuntimeContracts.includes('agentkit.responses/v1') };
  }
  async function ready(agentId, api) {
    const result = await catalog(agentId, api);
    if (!result.enabled) throw fail('CLOUD_SCHEDULER_DISABLED', '当前 Agent 尚未开放云端调度，请联系管理员确认。');
    if (!result.supported) throw fail('CLOUD_SCHEDULE_RUNTIME_UNSUPPORTED', cloudScheduleGuidance(result.reason)?.detail || '当前 Agent 暂不支持云端自动化，请确认运行时和部署状态。');
  }
  async function ownedTask(agentId, taskId, api, signal) {
    const { data } = await api.get(taskId, { signal });
    if (!data?.Task || data.Task.AgentId !== agentId || data.Task.TaskId !== taskId) throw fail('CLOUD_SCHEDULE_SCOPE_MISMATCH', '任务不属于所选云端 Agent');
    return data.Task;
  }
  return {
    async execute(operation, payload = {}, signal) {
      const { agentId, taskId } = payload;
      if (operation === 'list') {
        const catalogResult = agentId ? { items: [{ metadata: { id: agentId } }] } : await (await agents()).list();
        const targets = catalogResult.items;
        const results = await Promise.allSettled(targets.map(async target => catalog(target.metadata.id, await apiFor(target.metadata.id))));
        const warnings = [...(catalogResult.warnings || [])], items = [];
        let active = targets.length > 0, readable = 0;
        const readyAgentIds = [], readOnlyAgentIds = [], readIssues = new Set();
        results.forEach((result, index) => {
          if (result.status === 'fulfilled') {
            readable++;
            if (result.value.enabled && result.value.supported) {
              readyAgentIds.push(targets[index].metadata.id);
              if (result.value.readOnly) readOnlyAgentIds.push(targets[index].metadata.id);
            }
            items.push(...result.value.items);
            if (!result.value.enabled) { active = false; warnings.push('当前账号或 Agent 尚未开放云端调度。'); }
            else if (!result.value.supported) { active = false; warnings.push(cloudScheduleGuidance(result.value.reason)?.detail || '当前运行时暂不支持创建自动化任务。'); }
          } else {
            active = false;
            readIssues.add(catalogIssue(result.reason));
          }
        });
        const catalogReadable = readable > 0 || (targets.length === 0 && warnings.length === 0);
        if (!agentId && readIssues.size) warnings.push(readable ? '部分云端任务暂时无法读取，当前仅显示已读取的任务。' : '云端任务暂时无法读取。');
        return { items: items.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt)), nativeItems: [], warnings: [...new Set(warnings)],
          availability: { scope: 'cloud', alwaysOn: true, lifecycleOwner: 'agentengine-server', triggerActive: active, readyAgentIds, catalogReadable,
            ...(!catalogReadable && { readIssue: readIssues.size === 1 ? [...readIssues][0] : 'load' }),
            readOnlyAgentIds,
            ...(agentId && results[0].status === 'fulfilled' && { schedulerEnabled: results[0].value.enabled, unavailableReason: results[0].value.reason }) } };
      }
      const api = await apiFor(agentId);
      if (operation === 'create') {
        await ready(agentId, api);
        const { data } = await api.create(specPayload(payload.spec || {}));
        return taskView(data.Task);
      }
      if (operation === 'update') {
        const spec = payload.patch || {};
        if (spec.enabled !== false) await ready(agentId, api);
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
      const task = await ownedTask(agentId, taskId, api, signal);
      if (operation === 'get') return taskView(task);
      if (operation === 'occurrences') {
        const { data } = await api.occurrences(taskId, { signal });
        if (!Array.isArray(data?.Occurrences) || data.Occurrences.some(item => item.TaskId !== taskId || item.AgentId !== agentId)) throw fail('CLOUD_SCHEDULE_SCOPE_MISMATCH', '云端执行记录的任务身份不一致');
        const result = { items: data.Occurrences.map(lower) };
        if (payload.sessionFor !== undefined) {
          const occurrence = data.Occurrences.find(item => item.OccurrenceId === payload.sessionFor);
          result.session = await readOccurrenceSession(api, occurrence, signal);
        }
        return result;
      }
      if (operation === 'delete') return (await api.remove(taskId)).data;
      if (operation === 'run') { await ready(agentId, api); return (await api.run(taskId)).data; }
      throw fail('CLOUD_SCHEDULE_ACTION_INVALID', '不支持的云端定时任务操作');
    },
  };
}
