import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentStore } from '../src/agent-store.mjs';
import { createStudioTeams, validateTeam } from '../src/studio-teams.mjs';
import { teamBasePlugins } from '../src/studio-team-composition.mjs';

const requestId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const definition = id => ({ name: '研究团队', leadAgentId: id, instructions: '协作验证', members: [{ name: 'reviewer', label: '审查', agentId: id, instructions: '独立审查并汇报' }] });
const roleSpec = label => ({ runtime: { type: 'dsh-native' }, instructions: { system: `${label} blueprint` }, bindings: {} });

function templateDefinition() {
  return {
    name: '模板原生团队', description: '一个 DSH Team 定义', instructions: '由 Lead 组织并汇总',
    lead: {
      name: 'lead', label: '主理人', instructions: '组织与汇总', agentPreset: 'preset:lead',
      source: { kind: 'template', id: 'lead-template', version: '1.0.0', digest: 'sha256:lead' }, spec: roleSpec('lead'),
    },
    members: [{
      name: 'reviewer', label: '审查员', instructions: '审查并向 Lead 汇报', agentPreset: 'preset:reviewer',
      source: { kind: 'template', id: 'reviewer-template', version: '1.0.0', digest: 'sha256:reviewer' }, spec: roleSpec('reviewer'),
    }],
  };
}

test('team composition rejects ambiguous names, counts, and old over-length DSH names', () => {
  assert.throws(() => validateTeam({ ...definition('a'), members: [] }), { code: 'TEAM_INVALID' });
  assert.throws(() => validateTeam({ ...definition('a'), members: [{ name: 'lead', agentId: 'a', instructions: 'x' }] }), { code: 'TEAM_INVALID' });
  assert.throws(() => validateTeam({ ...definition('a'), members: [...definition('a').members, ...definition('a').members] }), { code: 'TEAM_INVALID' });
  assert.throws(() => validateTeam({ ...definition('a'), members: [{ name: 'a'.repeat(33), agentId: 'a', instructions: 'x' }] }), /32 字.*旧团队定义/);
});

test('team roles preserve independent explicit DSH agent presets', () => {
  const value = validateTeam({ ...definition('lead'), lead: { agentId: 'lead', label: '主理人', instructions: '组织', agentPreset: 'preset:lead' }, members: [{ name: 'reviewer', label: '审查', agentId: 'reviewer', instructions: '审查', agentPresetId: 'preset:reviewer' }] });
  assert.equal(value.lead.agentPreset, 'preset:lead');
  assert.equal(value.members[0].agentPreset, 'preset:reviewer');
});

test('team editing uses optimistic revision and existing runtime Agents; snapshots stay outside ordinary list', async () => {
  const root = await mkdtemp(join(tmpdir(), 'studio-team-'));
  try {
    const agents = createAgentStore({ storeDir: join(root, 'agents') });
    const local = await agents.create({ name: '专家', spec: { instructions: { system: '原始指令' }, bindings: { knowledgeBases: ['kb'], memoryInstances: ['memory'] } } });
    const codex = await agents.create({ name: 'Codex', runtimeType: 'codex' });
    const ctx = { get: () => undefined, on: () => {}, effect: () => {} };
    const api = createStudioTeams({ ctx, directory: join(root, 'teams'), agents, getAdmission: () => ({}) });
    await assert.rejects(api.save(definition(codex.metadata.id)), { code: 'TEAM_AGENT_UNSUPPORTED' });
    const team = await api.save(definition(local.metadata.id)); assert.equal(team.revision, 1);
    const updates = await Promise.allSettled([api.save({ ...team, name: '更新一' }), api.save({ ...team, name: '更新二' })]);
    assert.equal(updates.filter(x => x.status === 'fulfilled').length, 1);
    assert.equal(updates.find(x => x.status === 'rejected').reason.code, 'TEAM_REVISION_CONFLICT');
    const snapshot = await agents.create({ name: '运行快照', spec: local.spec, teamRole: { runId: 'test', sourceAgentId: local.metadata.id } });
    await agents.update(local.metadata.id, { spec: { instructions: { system: '新指令' } } });
    assert.equal((await agents.get(snapshot.metadata.id)).spec.instructions.system, '原始指令');
    assert.deepEqual((await agents.get(snapshot.metadata.id)).spec.bindings, local.spec.bindings);
    assert.equal((await agents.list()).length, 2);
    assert.equal((await agents.list({ includeTeamRoles: true })).length, 3);
    assert.equal((await api.list()).agents.find(x => x.metadata.id === codex.metadata.id).selectable, false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('four Team compositions keep controls and expose delegation only to an official Lead', () => {
  const source = [{ name: 'group', group: true, config: [
    { id: 'tool-subagent-control', name: '@deepseek-ai/dsh-tool-subagent-control', config: { interrupt: false } },
    { id: 'tool-subagent', name: '@deepseek-ai/dsh-tool-subagent', config: { toolName: 'subagent' } },
    { id: 'tool-subagent-fork', name: '@deepseek-ai/dsh-tool-subagent', config: { toolName: 'subagent_fork' } },
    { id: 'workflow-ptc', name: '@deepseek-ai/dsh-workflow-ptc' },
    { name: '@deepseek-ai/dsh-persona' },
  ] }, { name: '@deepseek-ai/dsh-tool-bash' }];
  const names = rows => rows[0].config.map(row => row.id || row.name);
  const officialLead = teamBasePlugins(source, { lead: true, officialLead: true });
  assert.deepEqual(names(officialLead), ['tool-subagent-control', 'tool-subagent', 'tool-subagent-fork', 'workflow-ptc', '@deepseek-ai/dsh-persona']);
  assert.equal(officialLead[0].config[0].config.interrupt, true);
  for (const options of [
    { lead: true, officialLead: false }, { lead: false, officialLead: true }, { lead: false, officialLead: false },
  ]) {
    const rows = teamBasePlugins(source, options);
    assert.deepEqual(names(rows), ['tool-subagent-control', '@deepseek-ai/dsh-persona']);
    assert.equal(rows[0].config.filter(row => row.id === 'tool-subagent-control').length, 1);
    assert.equal(rows[0].config[0].config.interrupt, true);
  }
  assert.equal(source[0].config.length, 5);
  assert.equal(source[0].config[0].config.interrupt, false);
});

async function nativeFixture(rootDir, { failActivation = false, failCreate = false } = {}) {
  const sourceAgents = createAgentStore({ storeDir: join(rootDir, 'agents') });
  const liveAgents = new Map();
  const catalogs = new Map();
  const catalogErrors = new Map();
  const createdListeners = [];
  const preSteps = new Map();
  const sections = new Map();
  const sessionEvents = new Map();
  const admissions = [];
  const activations = [];
  const prompts = [];
  const order = [];
  const readinessDecisions = [];
  const resolveCalls = [];
  const sendCalls = [];
  const interrupts = [];
  const nativeUpdates = [];
  const recomposed = [];
  const enabled = new Set();
  const tasks = [];
  const pendingActivationResults = [];

  function fakeAgent(id, parentSession) {
    const tools = new Map();
    const agent = {
      id, status: 'inactive', tools, session: {
        header: { id, parentSession }, inheritedEventCount: 0,
        snapshotEvents: (from = 0) => (sessionEvents.get(id) || []).slice(from),
      },
      cancel: () => { agent.cancelled = true; },
      model: { select: () => {} },
      ctx: {
        on: (event, listener) => { if (event === 'agent/pre-step') preSteps.set(id, listener); },
        systemPrompt: { section: section => { const rows = sections.get(id) || []; rows.push(section); sections.set(id, rows); return () => {}; } },
        tools: {
          register: tool => { tools.set(tool.name, tool); return () => tools.delete(tool.name); },
          restrict: filter => { agent.restrictions ||= []; agent.restrictions.push(filter); return () => {}; },
        },
      },
    };
    liveAgents.set(id, agent);
    return agent;
  }
  function rootOf(caller) {
    let root = caller;
    const seen = new Set();
    while (root?.session?.header?.parentSession && !seen.has(root.id)) {
      seen.add(root.id);
      root = liveAgents.get(root.session.header.parentSession);
    }
    return root;
  }
  const presets = {
    composedPreset: agentCtx => agentCtx.presetId,
    recompose: async (agentCtx, presetId) => { agentCtx.presetId = presetId; recomposed.push(presetId); },
    select: async (agent, presetId) => { agent.ctx.presetId = presetId; },
  };
  const controller = {
    async create({ sessionId, agentPreset }) {
      order.push(`create:${agentPreset}`);
      if (failCreate) throw Object.assign(new Error('synthetic root creation failure'), { code: 'ROOT_CREATE_FAILED' });
      catalogs.set(sessionId, []);
      const agent = fakeAgent(sessionId);
      for (const listener of createdListeners) await listener({ agent });
    },
    async rename() {}, async selectModel() {},
    async resolveAgent(sessionId) {
      const agent = liveAgents.get(sessionId);
      return agent ? { agent } : { error: Object.assign(new Error('missing'), { code: 'session/not-found' }) };
    },
    async prompt(payload) { prompts.push(payload); },
    async projections({ sessionId }) {
      const team = { enabled: enabled.has(sessionId), tasks: structuredClone(tasks) };
      Object.defineProperty(team, 'members', { enumerable: true, get() { throw new Error('agentTeam.members must not be read'); } });
      return { asOfSeq: 1, values: { agentTeam: team } };
    },
    async events({ address }) {
      const id = address.kind === 'subagent' ? address.childSessionId : address.sessionId;
      if (address.kind === 'subagent' && !catalogs.get(address.parentSessionId)?.some(row => row.id === id))
        throw new Error('unknown direct child');
      if (address.kind === 'session' && !catalogs.has(id)) throw new Error('subagent Sessions require their durable parent address');
      return { records: (sessionEvents.get(id) || []).map(event => ({ type: 'event', event })) };
    },
  };
  const nativeTeams = {
    async setEnabled(root, value) {
      order.push(`setEnabled:${root.id}:${value}`);
      if (value === enabled.has(root.id)) return;
      const events = sessionEvents.get(root.id) || [];
      events.push({ type: 'team/mode', data: { enabled: value } });
      sessionEvents.set(root.id, events);
      if (value) enabled.add(root.id);
      else enabled.delete(root.id);
    },
    isEnabled(root) { return enabled.has(root.id); },
    async createTask(caller, request) {
      order.push('createTask');
      if (!enabled.has(rootOf(caller).id)) throw new Error('TEAM_DISABLED');
      const task = { id: `task-${tasks.length + 1}`, revision: 1, status: 'pending', ...request,
        blockedBy: request.blockedBy || [], writeScopes: request.writeScopes || [] };
      tasks.push(task); return structuredClone(task);
    },
    listTasks(caller) { if (!enabled.has(rootOf(caller).id)) throw new Error('TEAM_DISABLED'); return structuredClone(tasks); },
    getTask(caller, id) { const task = tasks.find(row => row.id === id); if (!task) throw new Error('missing'); return structuredClone(task); },
    async updateTask(_caller, request) {
      nativeUpdates.push(request);
      const index = tasks.findIndex(row => row.id === request.taskId);
      const next = { ...tasks[index], revision: tasks[index].revision + 1, status: request.owner ? 'in_progress' : tasks[index].status,
        ...(request.owner ? { ownerId: request.owner } : {}) };
      delete next.ownerName;
      tasks[index] = next; return structuredClone(next);
    },
  };
  const spawnProvider = {
    name: 'spawn', inheritsParentContext: false, capabilities: { agentPreset: true },
    continuable: true,
  };
  const subagents = {
    rootOf,
    getProvider: name => name === 'spawn' ? spawnProvider : undefined,
    async listDescendants(rootSessionId) {
      order.push(`list:${rootSessionId}`);
      if (catalogErrors.has(rootSessionId)) throw catalogErrors.get(rootSessionId);
      if (!catalogs.has(rootSessionId)) throw Object.assign(new Error('missing'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' });
      return structuredClone(catalogs.get(rootSessionId));
    },
    async startActivation(spec) {
      activations.push(spec);
      order.push(`activation:${spec.name}`);
      if (failActivation) throw Object.assign(new Error('synthetic activation failure'), { code: 'ACTIVATION_FAILED' });
      const child = fakeAgent(spec.childId, spec.parent.id);
      order.push(`created:${spec.childId}:catalog=${catalogs.get(spec.parent.id).length}`);
      // The creation hook can run before the parent catalog row is visible.
      for (const listener of createdListeners) await listener({ agent: child });
      catalogs.get(spec.parent.id).push({
        kind: 'child', id: spec.childId, parentId: spec.parent.id, depth: 1, path: spec.name,
        mode: 'continuable', label: spec.label, activity: 'running', hasChildren: false,
      });
      const prepare = preSteps.get(spec.parent.id);
      if (prepare) {
        const source = { kind: 'subagent-settled', senderSessionId: spec.childId };
        const readiness = { id: `ready:${spec.childId}`, source };
        const later = { id: `real:${spec.childId}`, source };
        for (const message of [readiness, later]) readinessDecisions.push(await prepare({ messages: [message], step: 1 }, async () => ({ kind: 'enter', messages: [message] })));
      }
      const result = new Promise(() => {});
      pendingActivationResults.push(result);
      return { childId: spec.childId, name: spec.name, result, dispose: async () => {} };
    },
    async resolveName(caller, name, signal) {
      resolveCalls.push({ caller, name, signal });
      if (name === 'lead') return rootOf(caller).id;
      for (const rows of catalogs.values()) {
        const match = rows.find(row => row.id === name || row.path === name || row.name === name);
        if (match) return match.id;
      }
      return name;
    },
    async sendMessage(caller, targetId, content, options) { sendCalls.push({ caller, targetId, content, options }); return 'message-1'; },
    interrupt(targetId, authority) { interrupts.push({ targetId, authority }); },
  };
  const ctx = {
    loader: { entries: () => [] },
    get(name) {
      if (name === 'agentTeams') return nativeTeams;
      if (name === 'sessionController') return controller;
      if (name === 'agentPresets') return presets;
      if (name === 'commands') return { execute: async () => {} };
      if (name === 'agents') return liveAgents;
      if (name === 'subagents') return subagents;
      return undefined;
    },
    on(event, listener) { if (event === 'agent/created') createdListeners.push(listener); },
    effect() {},
  };
  const api = createStudioTeams({
    ctx, directory: join(rootDir, 'teams'),
    agents: { get: id => sourceAgents.get(id), list: options => sourceAgents.list(options), create: () => { throw new Error('Team must not create ordinary Agents'); } },
    getAdmission: () => ({ ensure: async (id, options) => {
      admissions.push({ id, role: options.agent.metadata.teamRole?.name, requestedPresetId: options.requestedPresetId, spec: structuredClone(options.agent.spec) });
      return { presetId: options.requestedPresetId || `preset:${id}` };
    } }),
  });
  return { api, sourceAgents, liveAgents, catalogs, catalogErrors, activations, prompts, order, readinessDecisions, admissions,
    sections, tasks, nativeUpdates, resolveCalls, sendCalls, interrupts, recomposed, enabled, nativeTeams, sessionEvents, pendingActivationResults };
}

async function startTemplateRun(fixture, id = requestId) {
  const team = await fixture.api.save(templateDefinition());
  const run = await fixture.api.start({ id: team.id, revision: team.revision, task: '检查当前变更', requestId: id });
  return { team, run };
}

test('removing a saved team checks its revision and preserves the independent run and its history', async t => {
  const root = await mkdtemp(join(tmpdir(), 'studio-team-remove-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await nativeFixture(root);
  const { team, run } = await startTemplateRun(fixture);
  const current = await fixture.api.save({ ...team, name: '修改过的专家团' });
  await assert.rejects(fixture.api.remove(team), { code: 'TEAM_REVISION_CONFLICT' });
  assert.equal((await fixture.api.list()).items.length, 1);
  assert.deepEqual(await fixture.api.remove(current), { removed: true });
  await assert.rejects(fixture.api.save(current), { code: 'TEAM_REVISION_CONFLICT' });
  assert.deepEqual((await fixture.api.list()).items, []);
  assert.equal((await fixture.api.history({ id: team.id })).items[0].id, run.id);
  assert.equal((await fixture.api.resume({ runId: run.id })).id, run.id);
});

test('TeamRun enables mode, maps preassigned creation, and reads cold catalogs without agentTeam.members', async () => {
  const rootDir = await mkdtemp(join(tmpdir(), 'studio-alpha3-team-'));
  try {
    const fixture = await nativeFixture(rootDir);
    const { team, run } = await Promise.race([
      startTemplateRun(fixture),
      new Promise((_, reject) => setTimeout(() => reject(new Error('startup awaited activation.result')), 2000)),
    ]);
    assert.equal(fixture.activations.length, 1);
    const activation = fixture.activations[0];
    assert.equal(activation.parent.id, run.id);
    assert.equal(activation.provider, 'spawn');
    assert.equal(activation.name, 'reviewer');
    assert.equal(activation.label, '审查员');
    assert.equal(activation.agentPreset, 'preset:reviewer');
    assert.equal(activation.delivery, 'parent');
    assert.equal(activation.childId, run.roles[1].nativeMemberId);
    assert.equal(run.roles[1].childSessionId, activation.childId);
    assert.equal(fixture.order.indexOf(`setEnabled:${run.id}:true`) < fixture.order.indexOf('activation:reviewer'), true);
    assert.match(fixture.order.find(row => row.startsWith(`created:${activation.childId}:`)), /catalog=0/);
    assert.equal(fixture.admissions.some(row => row.role === 'reviewer' && row.requestedPresetId === 'preset:reviewer'), true);
    assert.notEqual(activation.agentPreset, 'preset:lead');
    assert.equal(fixture.pendingActivationResults.length, 1);
    assert.deepEqual(fixture.readinessDecisions[0], { kind: 'enter', messages: [] });
    assert.equal(fixture.readinessDecisions[1].messages[0].id, `real:${activation.childId}`);
    assert.equal(fixture.prompts[0].content[0].text, '检查当前变更');
    assert.equal(run.members.find(row => row.id === activation.childId).status, 'inactive', 'catalog residency is not turn activity');
    assert.deepEqual(fixture.liveAgents.get(activation.childId).restrictions[0], { deny: ['subagent', 'subagent_fork', 'workflow'] });
    assert.equal((await fixture.sourceAgents.list()).length, 0);
    assert.equal(run.roles.some(role => Object.hasOwn(role, 'agentId')), false);

    const createTask = fixture.liveAgents.get(run.id).tools.get('team_task_create');
    await createTask.execute({ subject: '审查', description: '审查当前变更' },
      { agent: fixture.liveAgents.get(run.id), signal: new AbortController().signal });
    assert.equal(fixture.order.indexOf(`setEnabled:${run.id}:true`) < fixture.order.indexOf('createTask'), true);
    const updateTool = fixture.liveAgents.get(run.id).tools.get('team_task_update');
    const updated = await updateTool.execute({ task_id: 'task-1', expected_revision: 1, action: 'reassign', owner: 'reviewer' },
      { agent: fixture.liveAgents.get(run.id), signal: new AbortController().signal });
    assert.equal(fixture.nativeUpdates[0].owner, activation.childId);
    assert.equal(JSON.parse(updated.result).ownerName, 'reviewer');
    assert.equal(Object.hasOwn(fixture.tasks[0], 'ownerName'), false, 'ownerName is reconstructed only in views');

    const persisted = JSON.parse(await readFile(join(rootDir, 'teams', 'runs', `${run.id}.json`), 'utf8'));
    assert.equal(persisted.roles[1].nativeMemberId, activation.childId);
    const liveRoot = fixture.liveAgents.get(run.id);
    const liveChild = fixture.liveAgents.get(activation.childId);
    fixture.liveAgents.delete(run.id); fixture.liveAgents.delete(activation.childId);
    fixture.sessionEvents.set(activation.childId, [{ type: 'turn/end', data: { reason: { kind: 'error', error: { code: 'MODEL_UNAVAILABLE' } } } }]);
    const cold = await fixture.api.status({ runId: run.id });
    assert.equal(cold.members.find(row => row.id === activation.childId).lastError?.code, 'MODEL_UNAVAILABLE');
    assert.deepEqual(cold.members.map(({ id, role, status }) => ({ id, role, status })), [
      { id: run.id, role: 'lead', status: 'inactive' }, { id: activation.childId, role: 'teammate', status: 'inactive' },
    ]);
    assert.equal(cold.tasks[0].ownerName, 'reviewer');
    fixture.liveAgents.set(run.id, liveRoot); fixture.liveAgents.set(activation.childId, liveChild);

    // Historical catalogs can omit every name. Reconciliation uses the stored
    // child id and coordination guidance exposes that configured-id mapping.
    fixture.catalogs.get(run.id)[0].path = undefined;
    delete fixture.catalogs.get(run.id)[0].name;
    const resumed = await fixture.api.resume({ runId: run.id });
    assert.equal(resumed.roles[1].nativeMemberId, activation.childId);
    assert.equal(resumed.members.find(row => row.id === activation.childId).name, 'reviewer');
    const coordination = fixture.sections.get(run.id).find(section => section.name === 'studio:team-coordination');
    assert.match(coordination.text(), new RegExp(`${activation.childId}.*历史目录若未命名`));
    assert.match(coordination.text(), /send_message\(\{agent:/);

    await fixture.nativeTeams.setEnabled(liveRoot, false);
    const enableCalls = fixture.order.filter(row => row.startsWith('setEnabled:')).length;
    await fixture.api.status({ runId: run.id });
    await fixture.api.resume({ runId: run.id });
    assert.equal(fixture.order.filter(row => row.startsWith('setEnabled:')).length, enableCalls,
      'status and resume preserve a user-disabled Team selection');

    fixture.liveAgents.get(activation.childId).status = 'running';
    await fixture.api.stop({ runId: run.id });
    assert.equal(fixture.interrupts[0].targetId, activation.childId);
    assert.equal(fixture.interrupts[0].authority.kind, 'ancestor');
    assert.equal(fixture.interrupts[0].authority.agent.id, run.id);
    assert.equal((await fixture.api.history({ id: team.id })).items.length, 1);
  } finally { await rm(rootDir, { recursive: true, force: true }); }
});

test('resuming an RC1 run initializes Team mode only when the lead has no owned mode event', async t => {
  const rootDir = await mkdtemp(join(tmpdir(), 'studio-alpha3-legacy-team-'));
  t.after(() => rm(rootDir, { recursive: true, force: true }));
  const fixture = await nativeFixture(rootDir);
  const { run } = await startTemplateRun(fixture);
  const root = fixture.liveAgents.get(run.id);
  const taskTool = root.tools.get('team_task_create');
  const createTask = subject => taskTool.execute({ subject, description: '审查当前变更' },
    { agent: root, signal: new AbortController().signal });
  await createTask('历史任务');

  // The old lead never recorded a mode, even if a fork prefix contains one.
  fixture.enabled.delete(run.id);
  fixture.sessionEvents.set(run.id, [{ type: 'team/mode', data: { enabled: false } }]);
  root.session.inheritedEventCount = 1;

  const before = await fixture.api.status({ runId: run.id });
  assert.equal(before.tasks[0].subject, '历史任务');
  assert.equal(fixture.enabled.has(run.id), false);
  await assert.rejects(createTask('恢复前的任务'), /TEAM_DISABLED/);

  const resumed = await fixture.api.resume({ runId: run.id });
  assert.equal(resumed.tasks[0].subject, '历史任务');
  assert.deepEqual(root.session.snapshotEvents(1), [{ type: 'team/mode', data: { enabled: true } }]);
  await createTask('恢复后的任务');
  const enableCalls = fixture.order.filter(row => row.startsWith('setEnabled:')).length;
  await fixture.api.resume({ runId: run.id });
  assert.equal(fixture.order.filter(row => row.startsWith('setEnabled:')).length, enableCalls);
});

test('missing root after startup failure returns the persisted failure on status, retry, and resume', async t => {
  const rootDir = await mkdtemp(join(tmpdir(), 'studio-alpha3-missing-root-'));
  t.after(() => rm(rootDir, { recursive: true, force: true }));
  const fixture = await nativeFixture(rootDir, { failCreate: true });
  const team = await fixture.api.save(templateDefinition());
  const request = { id: team.id, revision: team.revision, task: '检查', requestId };
  await assert.rejects(fixture.api.start(request), { code: 'ROOT_CREATE_FAILED' });
  const { items: [failed] } = await fixture.api.history({ id: team.id });

  const status = await fixture.api.status({ runId: failed.id });
  assert.equal(status.status, 'failed');
  assert.deepEqual(status.error, failed.error);
  assert.deepEqual(status.members, []);
  assert.deepEqual(await fixture.api.start(request), status);
  assert.deepEqual(await fixture.api.resume({ runId: failed.id }), status);
  assert.equal(fixture.order.filter(row => row.startsWith('create:')).length, 1);

  fixture.catalogErrors.set(failed.id, Object.assign(new Error('corrupt catalog'), { code: 'SESSION_QUERY_CORRUPT_SESSION' }));
  await assert.rejects(fixture.api.status({ runId: failed.id }), { code: 'SESSION_QUERY_CORRUPT_SESSION' });
});

test('stop cancels a live lead even when catalog observation fails', async t => {
  const rootDir = await mkdtemp(join(tmpdir(), 'studio-alpha3-stop-team-'));
  t.after(() => rm(rootDir, { recursive: true, force: true }));
  const fixture = await nativeFixture(rootDir);
  const { run } = await startTemplateRun(fixture);
  const root = fixture.liveAgents.get(run.id);
  fixture.catalogErrors.set(run.id, Object.assign(new Error('corrupt catalog'), { code: 'SESSION_QUERY_CORRUPT_SESSION' }));

  await assert.rejects(fixture.api.stop({ runId: run.id }), { code: 'SESSION_QUERY_CORRUPT_SESSION' });
  assert.equal(root.cancelled, true);
});

test('activation rejection persists a failed role, synthesizes its roster row, and forbids name reuse', async () => {
  const rootDir = await mkdtemp(join(tmpdir(), 'studio-alpha3-failed-team-'));
  try {
    const fixture = await nativeFixture(rootDir, { failActivation: true });
    const team = await fixture.api.save(templateDefinition());
    await assert.rejects(fixture.api.start({ id: team.id, revision: team.revision, task: '检查', requestId }), { code: 'ACTIVATION_FAILED' });
    const runId = [...fixture.catalogs.keys()][0];
    const persisted = JSON.parse(await readFile(join(rootDir, 'teams', 'runs', `${runId}.json`), 'utf8'));
    assert.equal(persisted.roles[1].status, 'failed');
    assert.equal(persisted.roles[1].error.code, 'ACTIVATION_FAILED');
    assert.ok(persisted.roles[1].nativeMemberId);
    const status = await fixture.api.status({ runId });
    const failed = status.members.find(row => row.role === 'teammate');
    assert.equal(failed.name, 'reviewer');
    assert.equal(failed.status, 'failed');
    assert.equal(failed.id, persisted.roles[1].nativeMemberId);
    assert.equal(fixture.catalogs.get(runId).length, 0, 'failed activation has no catalog row');
    const spawn = fixture.liveAgents.get(runId).tools.get('spawn_teammate');
    await assert.rejects(spawn.execute({ name: 'reviewer', prompt: 'retry' },
      { agent: fixture.liveAgents.get(runId), signal: new AbortController().signal }), /不能复用失败成员名/);
    assert.equal(fixture.activations.length, 1);
  } finally { await rm(rootDir, { recursive: true, force: true }); }
});
