import test from 'node:test';
import assert from 'node:assert/strict';
import { createCloudSchedules } from '../src/cloud-schedules.mjs';

function setup() {
  const writes = [], ids = new Set(['ar-cloud']);
  const task = { TaskId: 'task-1', AgentId: 'ar-cloud', DisplayName: 'Daily', Prompt: '总结今天的任务', Revision: 3, Enabled: true, Schedule: { kind: 'interval', everySeconds: 3600 } };
  const availability = { Enabled: true, RuntimeContracts: ['agentkit.responses/v1'] };
  const reply = data => ({ data });
  const api = { list: async () => reply({ Tasks: [task], Availability: availability }), get: async () => reply({ Task: task }),
    occurrences: async () => reply({ Occurrences: [{ OccurrenceId: 'occ-1', AgentId: task.AgentId, TaskId: task.TaskId, State: 'succeeded' }] }),
    create: async payload => { writes.push(['create', payload]); return reply({ Task: task }); },
    update: async (id, payload) => { writes.push(['update', id, payload]); return reply({ Task: task }); },
    remove: async id => { writes.push(['delete', id]); return reply({}); },
    run: async id => { writes.push(['run', id]); return reply({}); },
  };
  const service = createCloudSchedules({ client: async () => ({ forAgent: () => ({ schedules: api }) }), agents: async () => ({
    list: async () => ({ items: [...ids].map(id => ({ metadata: { id } })) }),
    get: async id => { if (!ids.has(id)) throw new Error('not owned'); return {}; },
  }) });
  return { service, writes, availability, task, api };
}

test('a scheduled session is read on demand and projected only for the recorded invocation', async () => {
  const { service, api, writes } = setup();
  const owner = { agentId: 'ar-cloud', taskId: 'task-1' };
  const occurrence = { AgentId: owner.agentId, TaskId: owner.taskId, OccurrenceId: 'occ-one', SessionId: 'sched-test',
    CommandId: 'command-one', State: 'failed', ErrorCode: 'interaction_required' };
  const message = { SessionId: occurrence.SessionId, InvocationId: occurrence.CommandId, Role: 'user', Content: { text: 'Inspect service' } };
  const ask = { Type: 'tool_call', Name: 'ask_user', Status: 'failed',
    Args: JSON.stringify({ question: 'Which service?', options: ['API', 'Web'], private: 'hidden' }), Result: 'hidden' };
  const reads = [];
  api.occurrences = async () => ({ data: { Occurrences: [occurrence] } });
  api.session = async id => { reads.push(id); return { data: { Session: { SessionId: id, AgentId: owner.agentId } } }; };
  api.messages = async id => {
    reads.push(id);
    return { data: { SessionId: id, Messages: [
      { ...message, InvocationId: 'other', Content: { text: 'other request' } }, message,
      { ...message, Role: 'assistant', Content: { text: 'Report', reasoning: 'hidden' }, ToolEvents: [
        { Name: 'shell', Args: 'hidden' }, ask,
      ] },
    ] } };
  };
  assert.equal((await service.execute('occurrences', owner)).session, undefined);
  assert.deepEqual(reads, []);
  const request = { ...owner, sessionFor: 'occ-one', sessionId: 'forged' };
  const { session } = await service.execute('occurrences', request);
  assert.deepEqual(reads, ['sched-test', 'sched-test']);
  assert.deepEqual(session, { sessionId: 'sched-test', occurrenceId: 'occ-one',
    messages: [{ role: 'user', text: 'Inspect service' }, { role: 'assistant', text: 'Report' }],
    question: { text: 'Which service?', options: ['API', 'Web'] } });
  assert.deepEqual(writes, []);
  ask.Args = 'invalid';
  assert.equal((await service.execute('occurrences', request)).session.question, undefined);
  await assert.rejects(service.execute('occurrences', { ...owner, sessionFor: 'other' }), { code: 'CLOUD_SCHEDULE_SESSION_UNAVAILABLE' });
  api.messages = async id => ({ data: { SessionId: id, Messages: [{ ...message, SessionId: 'other' }] } });
  await assert.rejects(service.execute('occurrences', request), { code: 'CLOUD_SCHEDULE_SCOPE_MISMATCH' });
  api.session = async id => ({ data: { Session: { SessionId: id, AgentId: 'ar-other' } } });
  api.messages = () => assert.fail('session from another Agent must be refused before listing messages');
  await assert.rejects(service.execute('occurrences', request), { code: 'CLOUD_SCHEDULE_SCOPE_MISMATCH' });
});

test('a reused session reads an older result on the same snapshot and rejects changed history', async () => {
  const { service, api } = setup();
  const owner = { agentId: 'ar-cloud', taskId: 'task-1', sessionFor: 'occ-1' };
  const SessionId = 'continued';
  const snapshot = { CursorSource: 'runtime', SnapshotSeqId: 303, HistoryEpoch: 'a', SessionId };
  const previous = { SessionId, InvocationId: 'old', Role: 'assistant', Content: 'Report' };
  api.occurrences = async () => ({ data: { Occurrences: [{ AgentId: owner.agentId, TaskId: owner.taskId,
    OccurrenceId: 'occ-1', SessionId, CommandId: 'old', State: 'succeeded' }] } });
  api.session = async () => ({ data: { Session: { SessionId, AgentId: owner.agentId } } });
  let epoch = 'a';
  api.messages = async (id, query) => {
    assert.equal(id, SessionId);
    assert.equal(query.IncludeToolEvents, false);
    if (!query.BeforeSeqId) return { data: { ...snapshot, HasMore: true, NextCursor: 103,
      Messages: [{ ...previous, InvocationId: 'new', Content: 'Unrelated' }] } };
    assert.deepEqual({ SessionId, ...query }, { ...snapshot, IncludeToolEvents: false, BeforeSeqId: 103 });
    return { data: { ...snapshot, HistoryEpoch: epoch, Messages: [previous] } };
  };
  const { session } = await service.execute('occurrences', owner);
  assert.deepEqual(session.messages, [{ role: 'assistant', text: 'Report' }]);
  epoch = 'b';
  await assert.rejects(service.execute('occurrences', owner), { code: 'CLOUD_SCHEDULE_SESSION_UNAVAILABLE' });
});

test('cloud lifecycle projects Server tasks, scope and revision without using a local timer', async () => {
  const { service, writes } = setup();
  const catalog = await service.execute('list');
  assert.equal(catalog.availability.alwaysOn, true);
  assert.equal(catalog.availability.triggerActive, true);
  assert.deepEqual(catalog.items[0].target, { agentId: 'ar-cloud' });
  assert.equal(catalog.items[0].command.payload.content, '总结今天的任务');
  await service.execute('create', { agentId: 'ar-cloud', spec: { prompt: '新的计划', displayName: 'New', enabled: true, AgentId: 'untrusted' } });
  assert.deepEqual(writes[0], ['create', { DisplayName: 'New', Prompt: '新的计划', Enabled: true }]);
  await service.execute('update', { agentId: 'ar-cloud', taskId: 'task-1', patch: { enabled: false, expectedRevision: 2 } });
  assert.deepEqual(writes[1], ['update', 'task-1', { Enabled: false, ExpectedRevision: 2 }]);
  await service.execute('run', { agentId: 'ar-cloud', taskId: 'task-1' });
  const rows = await service.execute('occurrences', { agentId: 'ar-cloud', taskId: 'task-1' });
  assert.equal(rows.items[0].state, 'succeeded');
});

test('scheduled execution can advance the revision without overwriting concurrent configuration changes', async () => {
  const { service, task, writes } = setup();
  const owner = { agentId: 'ar-cloud', taskId: 'task-1' };
  const baseTask = (await service.execute('get', owner));
  task.Revision++;
  await service.execute('update', { ...owner, patch: { prompt: '新的提示词', expectedRevision: baseTask.revision, baseTask } });
  assert.deepEqual(writes.at(-1), ['update', 'task-1', { Prompt: '新的提示词', ExpectedRevision: task.Revision }]);
  task.Prompt = '另一个窗口修改的提示词';
  await assert.rejects(service.execute('update', { ...owner, patch: { enabled: false, expectedRevision: baseTask.revision, baseTask } }),
    { code: 'CLOUD_SCHEDULE_REVISION_CONFLICT' });
  assert.equal(writes.length, 1);
});

test('legacy scheduler and disabled cloud service cannot silently create or run Studio tasks', async () => {
  const { service, writes, availability } = setup();
  availability.RuntimeContracts = ['AgentKernel/v1'];
  assert.equal((await service.execute('list')).availability.triggerActive, false);
  await assert.rejects(service.execute('create', { agentId: 'ar-cloud', spec: {} }), { code: 'CLOUD_SCHEDULE_RUNTIME_UNSUPPORTED' });
  delete availability.RuntimeContracts;
  const scoped = await service.execute('list', { agentId: 'ar-cloud' });
  assert.equal(scoped.availability.schedulerEnabled, true);
  assert.deepEqual(scoped.availability.readyAgentIds, []);
  await assert.rejects(service.execute('create', { agentId: 'ar-cloud', spec: {} }), { code: 'CLOUD_SCHEDULE_RUNTIME_UNSUPPORTED' });
  availability.Enabled = false;
  availability.RuntimeContracts = 'agentkit.responses/v1';
  const blocked = await service.execute('list', { agentId: 'ar-cloud' });
  assert.deepEqual(blocked.warnings, ['当前账号或 Agent 尚未开放云端调度。']);
  assert.equal(blocked.availability.catalogReadable, true);
  assert.deepEqual(blocked.availability.readyAgentIds, []);
  await assert.rejects(service.execute('run', { agentId: 'ar-cloud', taskId: 'task-1' }), { code: 'CLOUD_SCHEDULER_DISABLED' });
  await service.execute('delete', { agentId: 'ar-cloud', taskId: 'task-1' });
  assert.deepEqual(writes, [['delete', 'task-1']], 'cleanup is still available when scheduler is down');
});

test('forged, cross-agent, and cross-account schedule references cannot mutate anything', async () => {
  const { service, task, writes } = setup();
  await assert.rejects(service.execute('create', { agentId: 'legacy-cloud', spec: {} }), /not owned/);
  task.AgentId = 'another-cloud';
  for (const operation of ['run', 'delete', 'update', 'occurrences']) await assert.rejects(service.execute(operation, { agentId: 'ar-cloud', taskId: 'task-1' }), { code: 'CLOUD_SCHEDULE_SCOPE_MISMATCH' });
  assert.deepEqual(writes, []);
  assert.ok((await service.execute('list')).warnings.length);
});


test('a failed catalog is not an empty success and does not hide ready targets', async () => {
  const ids = ['ar-ready', 'ar-unregistered'];
  let failAll = false;
  const service = createCloudSchedules({ agents: async () => ({ get: async () => ({}),
    list: async () => ({ items: ids.map(id => ({ metadata: { id } })) }),
  }), client: async () => ({ forAgent: id => ({ schedules: { list: async () => {
    if (failAll || id === 'ar-unregistered') throw new Error('Action not registered');
    return { data: { Tasks: [], Availability: { Enabled: true, RuntimeContracts: ['agentkit.responses/v1'] } } };
  } } }) }) });
  const partial = await service.execute('list');
  assert.deepEqual(partial.availability.readyAgentIds, ['ar-ready']);
  assert.equal(partial.availability.catalogReadable, true);
  assert.equal(partial.warnings.length, 1);
  assert.doesNotMatch(partial.warnings[0], /ar-unregistered|Action not registered/);
  failAll = true;
  const unavailable = await service.execute('list');
  assert.deepEqual(unavailable.availability.readyAgentIds, []);
  assert.equal(unavailable.availability.catalogReadable, false);
  assert.equal(unavailable.availability.readIssue, 'load');
});

test('editing an existing task only writes user-editable fields and keeps server delivery settings', async () => {
  const { service, writes, task } = setup();
  task.DeliveryTarget = { ChannelConfigId: 'config', BindingId: 'binding' };
  await service.execute('update', { agentId: 'ar-cloud', taskId: 'task-1', patch: { enabled: false, deliveryTarget: null } });
  assert.equal(writes.at(-1)[2].Enabled, false);
  assert.equal('DeliveryTarget' in writes.at(-1)[2], false);
});


test('a receiptless managed Agent uses its current account and one bound Agent for catalog and task reads', async () => {
  const calls = [], configuration = { values: {} };
  let detail = { Basic: { AgentId: 'ar-console' }, Deployment: { DeploymentType: 'ManagedRuntime', Framework: 'codex' } };
  let lookupError = Object.assign(new Error('missing receipt'), { code: 'DEPLOYMENT_AGENT_NOT_FOUND' });
  const service = createCloudSchedules({
    agents: async () => ({ get: async () => { throw lookupError; } }),
    resolveConfiguration: async () => configuration,
    client: async () => ({ forAgent(id, fixed) {
      assert.equal(id, 'ar-console'); assert.equal(fixed, configuration);
      return { get: async payload => { assert.deepEqual(payload, { IncludeApiKey: false }); calls.push('get'); return { data: detail }; },
        schedules: { list: async () => { calls.push('list'); return { data: { Tasks: [], Availability: { Enabled: true } } }; } } };
    } }),
  });
  const payload = { agentId: 'ar-console' };
  const catalog = await service.execute('list', payload);
  assert.deepEqual(catalog.items, []); assert.equal(catalog.availability.catalogReadable, true);
  assert.equal(catalog.availability.schedulerEnabled, true); assert.deepEqual(catalog.availability.readyAgentIds, []);
  assert.deepEqual(calls.splice(0), ['get', 'list']);
  await assert.rejects(service.execute('create', { ...payload, spec: {} }), { code: 'CLOUD_SCHEDULE_RUNTIME_UNSUPPORTED' });
  assert.deepEqual(calls.splice(0), ['get', 'list']);
  for (const [id, type, framework] of [['ar-other', 'ManagedRuntime', 'codex'], ['ar-console', 'Container', 'dsh-native'], ['ar-console', 'ManagedRuntime', 'unknown'], ['ar-console', 'ManagedRuntime', undefined]]) {
    detail = { Basic: { AgentId: id }, Deployment: { DeploymentType: type, Framework: framework } };
    const denied = await service.execute('list', payload);
    assert.equal(denied.availability.catalogReadable, false); assert.equal(denied.availability.readIssue, 'agent');
    assert.deepEqual(calls.splice(0), ['get']);
  }
  lookupError = Object.assign(new Error('internal account details'), { code: 'CLOUD_ACCESS_DENIED', status: 403 });
  const denied = await service.execute('list', payload);
  assert.equal(denied.availability.readIssue, 'permission'); assert.deepEqual(denied.warnings, []);
  assert.deepEqual(calls, []);
});

test('cloud scheduler displays only declared policy, preserves reads and explains a blocked grant', async () => {
  const { service, availability, writes } = setup(), input = { agentId: 'ar-cloud' };
  assert.deepEqual((await service.execute('list', input)).availability.readOnlyAgentIds, []);
  availability.ExecutionPolicy = { PermissionMode: 'read-only', OnInteraction: 'stop' };
  assert.deepEqual((await service.execute('list', input)).availability.readOnlyAgentIds, ['ar-cloud']);
  availability.UnavailableReason = 'ksxc_connection_required';
  const result = await service.execute('list', input);
  assert.equal(result.items.length, 1);
  assert.equal(result.availability.unavailableReason, 'ksxc_connection_required');
  assert.deepEqual(result.availability.readyAgentIds, []);
  await assert.rejects(service.execute('create', input), /KSXC/);
  assert.equal(writes.length, 0);
});
