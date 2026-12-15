import test from 'node:test';
import assert from 'node:assert/strict';
import {
  installStudioTeamTools, STUDIO_TEAM_HOST_TOOLS, studioTeammateRequest,
} from '../src/studio-team-tools.mjs';

function toolFixture() {
  const registered = new Map();
  const sections = [];
  const agent = { id: 'root', ctx: {
    tools: { register: tool => { registered.set(tool.name, tool); return () => registered.delete(tool.name); } },
    systemPrompt: { section: section => { sections.push(section); return () => {}; } },
  } };
  return { agent, registered, sections };
}

test('Studio teammate requests use the exact activation fields and independent role preset', () => {
  const signal = new AbortController().signal;
  const parent = { id: 'root' };
  const run = { roles: [
    { name: 'lead', label: '主理人', agentPreset: 'preset-lead' },
    { name: 'reviewer', label: '审查员', agentPresetId: 'preset-reviewer' },
    { name: 'researcher', label: '研究员', agentPreset: 'preset-researcher' },
  ] };
  const request = studioTeammateRequest({ role: run.roles[1], parent, childId: 'child-review', prompt: '审查当前变更', signal });
  assert.deepEqual(request, {
    parent, provider: 'spawn', label: '审查员', name: 'reviewer', childId: 'child-review',
    prompt: [{ type: 'text', text: '审查当前变更' }], agentPreset: 'preset-reviewer', signal, delivery: 'parent',
  });
  assert.equal(request.agentPreset === run.roles[0].agentPreset, false);
  assert.equal(Object.hasOwn(request, 'allowedMemberNames'), false);
  assert.equal(Object.hasOwn(request, 'context'), false);
});

test('preassigned child ids are retained on the configured role before activation', () => {
  const role = { name: 'reviewer', label: '审查员' };
  const request = studioTeammateRequest({ role, parent: { id: 'root' }, prompt: 'work', signal: new AbortController().signal });
  assert.ok(request.childId);
  assert.equal(role.nativeMemberId, request.childId);
  assert.equal(role.childSessionId, request.childId);
});

test('official Lead mode adds policy without duplicate tool registrations', () => {
  const { agent, registered, sections } = toolFixture();
  installStudioTeamTools(agent, { teams: {}, run: { roles: [{ name: 'reviewer' }] }, useOfficialTools: true });
  assert.equal(registered.size, 0);
  assert.match(sections[0].text, /subagent 或 subagent_fork/);
  assert.match(sections[0].text, /send_message\(\{agent:"lead",message:/);
});

test('fallback installs Studio spawn and tasks while official subagent controls remain external', async () => {
  const { agent, registered, sections } = toolFixture();
  const calls = [];
  const run = { roles: [
    { name: 'lead', label: '主理人' },
    { name: 'reviewer', label: '审查员', instructions: '审查', agentPreset: 'preset-reviewer' },
  ] };
  const teams = {
    async requireLead(caller) { assert.equal(caller, agent); },
    async listMembers() { return []; },
    async spawnTeammate(_root, request) { calls.push(request); return { member: { id: request.childId, name: request.name, status: 'inactive' }, reused: false }; },
  };
  installStudioTeamTools(agent, { teams, run });
  assert.deepEqual([...registered.keys()], ['spawn_teammate', 'team_task_create', 'team_task_list', 'team_task_get', 'team_task_update']);
  for (const control of ['send_message', 'list_agents', 'wait_agent', 'interrupt_agent', 'subagent', 'subagent_fork']) {
    assert.equal(registered.has(control), false);
  }
  const result = await registered.get('spawn_teammate').execute(
    { name: 'reviewer', prompt: '检查变更' }, { agent, signal: new AbortController().signal },
  );
  assert.equal(JSON.parse(result.result).member.name, 'reviewer');
  assert.equal(calls[0].agentPreset, 'preset-reviewer');
  assert.equal(calls[0].parent, agent);
  assert.equal(calls[0].childId, run.roles[1].nativeMemberId);
  assert.match(calls[0].prompt[0].text, /send_message\(\{agent:"lead",message:/);
  assert.match(sections[0].text, /官方 subagent 控制工具/);
  await assert.rejects(registered.get('spawn_teammate').execute(
    { name: 'extra', prompt: '扩展任务' }, { agent, signal: new AbortController().signal },
  ), { code: 'TEAM_ROLE_UNAVAILABLE' });
});

test('fallback reuse is async, lead-only, and never reuses a failed configured name', async () => {
  const { agent, registered } = toolFixture();
  let spawned = 0;
  const run = { roles: [{ name: 'lead' }, { name: 'reviewer', label: '审查', instructions: '审查' }] };
  const teams = {
    async requireLead() {},
    async listMembers() { return [{ id: 'child-review', name: 'reviewer', status: 'inactive' }]; },
    async spawnTeammate() { spawned++; },
  };
  installStudioTeamTools(agent, { teams, run });
  const spawn = registered.get('spawn_teammate');
  const reused = await spawn.execute({ name: 'reviewer', prompt: 'x' }, { agent, signal: new AbortController().signal });
  assert.equal(JSON.parse(reused.result).reused, true);
  assert.equal(spawned, 0);
  teams.listMembers = async () => [{ id: 'child-review', name: 'reviewer', status: 'failed' }];
  await assert.rejects(spawn.execute({ name: 'reviewer', prompt: 'retry' }, { agent, signal: new AbortController().signal }), /不能复用失败成员名/);
  teams.requireLead = async () => { throw Object.assign(new Error('lead only'), { code: 'TEAM_LEAD_REQUIRED' }); };
  await assert.rejects(spawn.execute({ name: 'reviewer', prompt: 'nested' }, { agent, signal: new AbortController().signal }), { code: 'TEAM_LEAD_REQUIRED' });
});

test('Harness host metadata includes delegation only when its actual official Lead schema exists', () => {
  assert.equal(STUDIO_TEAM_HOST_TOOLS.subagent, false);
  assert.equal(STUDIO_TEAM_HOST_TOOLS.subagent_fork, false);
  assert.equal(STUDIO_TEAM_HOST_TOOLS.send_message, false);
  assert.equal(STUDIO_TEAM_HOST_TOOLS.list_agents, true);
});
