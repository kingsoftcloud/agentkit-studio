/** One process per boot so no in-memory Session, Team or module state can survive. */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { DEFAULT_KSYUN_MODEL } from '../../src/model-route.mjs';
import { waitForTeamIdle } from './team-idle.mjs';

assert(process.send, 'Run verify-studio-dsh-upgrade.mjs');
const [{ phase, endpoint, profile, version }] = await once(process, 'message');
const stage = name => process.send({ stage: name });
const { AGENTKIT_DSH_HOST_ENTRY, AGENTKIT_HOME, DSH_HOME, HOME, UPGRADE_MODEL_KEY } = process.env;
const cli = resolve(AGENTKIT_DSH_HOST_ENTRY, '../..');
const plugin = join(DSH_HOME, 'profiles', profile, 'node_modules/@kingsoftcloud/agentkit-studio');
const require = createRequire(join(cli, 'package.json'));
const load = path => import(pathToFileURL(path));
const { loadLayeredEnv } = await load(require.resolve('@deepseek-ai/dsh-app-boot'));
const { createUserMessage } = await load(require.resolve('@deepseek-ai/dsh-llm'));
const { runProfile } = await load(join(cli, 'lib/profile-boot.js'));
const { syncPortableModelProfiles } = await load(join(plugin, 'src/portable-model-bridge.mjs'));
const { dshModelRoute } = await load(join(plugin, 'src/model-route.mjs'));
const seed = phase === 'seed';
const receipt = join(HOME, 'expected.json');
const data = seed ? { agents: [], runs: [] } : JSON.parse(await readFile(receipt, 'utf8'));
const overlay = join(HOME, 'workspace.yml');
const model = { id: 'default', provider: 'openai-compatible', modelName: DEFAULT_KSYUN_MODEL,
  baseUrl: endpoint, credentialName: 'UPGRADE_MODEL_KEY', enabled: true, default: true };
if (seed) {
  await writeFile(join(AGENTKIT_HOME, 'config.yaml'), JSON.stringify({
    modelProfiles: [model], modelProfileKeys: { UPGRADE_MODEL_KEY },
  }), { flag: 'wx', mode: 0o600 });
  await writeFile(overlay, JSON.stringify([{ id: 'workspace-controller', config: { documentsDirectory: join(HOME, 'documents') } }]));
}

// Consume the Web Host login in this process only. No launch links, cookies,
// model messages or session IDs enter the report.
let launch, origin, cookie, host, evidence, buffer = '';
const stdout = process.stdout.write;
process.stdout.write = (chunk, ...args) => {
  buffer = (buffer + String(chunk)).slice(-8192);
  launch ||= buffer.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]+)/)?.[1];
  args.find(value => typeof value === 'function')?.();
  return true;
};

async function rpc(method, payload = {}) {
  const reply = await fetch(origin + '/agentkit', {
    method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' },
    body: JSON.stringify({ method, payload, rpcId: randomUUID() }), signal: AbortSignal.timeout(35000),
  });
  const { result } = await reply.json();
  assert(result?.ok, method);
  return result.value;
}

async function createTeam() {
  for (const role of ['LEAD', 'MEMBER', 'CHAT']) {
    const agent = await rpc('agents/create-local', {
      name: 'UPGRADE ' + role, runtimeType: 'dsh-native',
      spec: { instructions: { system: 'UPGRADE_' + role }, bindings: { modelProfileId: model.id } },
    });
    data.agents.push(agent.metadata.id);
  }
  const team = await rpc('teams/save', {
    name: 'Upgrade check', leadAgentId: data.agents[0],
    members: [{ name: 'checker', label: 'Checker', agentId: data.agents[1], instructions: 'Calculate and report to the lead.' }],
  });
  data.team = { id: team.id, revision: team.revision };
}

async function restoreTeam() {
  const { items, agents } = await rpc('teams/list');
  const team = items.find(t => t.id === data.team.id);
  assert.equal(team.revision, data.team.revision);
  assert.equal(team.name, 'Upgrade check');
  assert(data.agents.every(id => agents.some(agent => agent.metadata.id === id && agent.selectable)));
  assert.equal(team.lead.source.agentId, data.agents[0]);
  assert.equal(team.members[0].source.agentId, data.agents[1]);

  const history = await rpc('teams/history', { id: team.id });
  assert.equal(history.items.length, data.runs.length);
  for (const run of data.runs) {
    assert(history.items.some(item => item.id === run.id));
    for (const method of ['teams/status', 'teams/resume']) {
      stage(method);
      const restored = await rpc(method, { runId: run.id });
      stage(method + ' run state');
      assert.equal(restored.status, run.status);
      stage(method + ' lead output');
      assert(restored.output.includes('TEAM_SUM_42'));
      stage(method + ' roster');
      assert.deepEqual(restored.members.map(member => member.id).sort(), run.memberIds);
      assert(restored.members.every(member => !member.lastError && member.status !== 'failed'));
    }
  }
}

async function runTeam() {
  const run = await rpc('teams/start', { ...data.team, task: 'UPGRADE_TEAM_TASK Calculate 17+25 with checker.', requestId: randomUUID() });
  const deadline = Date.now() + 75000;
  while (Date.now() < deadline) {
    const status = await rpc('teams/status', { runId: run.id });
    assert(!['failed', 'stopped'].includes(status.status));
    if (status.output.includes('TEAM_SUM_42') && status.status !== 'running' && status.members.every(m => m.status !== 'running')) {
      stage('team settlement');
      const lead = host.ctx.get('agents').get(run.id);
      const subagents = host.ctx.get('subagents');
      if (!seed) assert.equal(typeof subagents?.waitForTreeWork, 'function');
      await waitForTeamIdle(lead, subagents);
      stage('settled team state');
      const settled = await rpc('teams/status', { runId: run.id });
      assert.equal(settled.status, 'inactive');
      assert(settled.output.includes('TEAM_SUM_42'));
      assert.equal(settled.members.length, 2);
      assert(settled.members.every(m => m.status === 'inactive' && !m.lastError));
      assert(lead.session.snapshotEvents().some(event =>
        event.type === 'agent/inbox/spliced' && JSON.stringify(event.data).includes('MEMBER_SUM_42')));
      data.runs.push({ id: run.id, memberIds: settled.members.map(member => member.id).sort(), status: settled.status });
      return;
    }
    await delay(250);
  }
  throw Error('Team did not finish');
}

async function chat(provider) {
  const sessions = host.ctx.sessionController;
  if (seed) {
    const preset = await rpc('agents/ensure-preset', { agentId: data.agents[2] });
    const created = await sessions.create({ cwd: join(HOME, 'workspace'), agentPreset: preset.presetId });
    data.sessionId = created.sessionId;
    data.title = 'Upgrade ' + randomUUID().slice(-6);
    await sessions.selectModel({ sessionId: data.sessionId, provider, model: model.modelName, saveDefault: false });
  } else {
    const list = await sessions.list({}, AbortSignal.timeout(15000));
    const row = list.items.find(item => item.sessionId === data.sessionId);
    assert(row && row.blank === false);
    const title = row.projections?.values?.title
      ?? (await sessions.projections({ sessionId: data.sessionId }, AbortSignal.timeout(10000))).values.title;
    assert.equal(title, data.title);
  }
  const { agent, error } = await sessions.resolveAgent(data.sessionId);
  if (error) throw error;
  const events = () => agent.session.snapshotEvents();
  const exactlyOne = (type, text) => assert.equal(events().filter(e => e.type === type && JSON.stringify(e.data).includes(text)).length, 1);
  if (phase !== 'reopen') {
    stage('chat turn');
    const text = seed ? 'QUESTION_ONE' : 'QUESTION_TWO';
    agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }));
    await agent.whenIdle();
    assert.equal(events().findLast(e => e.type === 'turn/end')?.data.reason.kind, 'completed');
    if (seed) await sessions.rename({ sessionId: data.sessionId, title: data.title });
  }
  for (const id of seed ? ['ONE'] : ['ONE', 'TWO']) {
    exactlyOne('user/message', 'QUESTION_' + id);
    exactlyOne('assistant/message', 'ANSWER_' + id);
  }
}

try {
  stage('Host startup and preset restoration');
  host = await runProfile({ profile, environment: loadLayeredEnv('dsh', cli), patchFiles: [overlay],
    args: ['--no-open', '--port', '0', '--host', '127.0.0.1'] });
  stage('Host identity');
  origin = new URL(launch).origin;
  const login = await fetch(launch, { redirect: 'manual' });
  cookie = login.headers.getSetCookie().map(x => x.split(';')[0]).join('; ');
  const compat = await rpc('host/compatibility');
  assert.equal(compat.baseline.actual, version);
  assert(compat.features['agent-presets'].available);
  stage('model route');
  if (seed) {
    await syncPortableModelProfiles({ settings: host.ctx.get('settings'), profiles: [model] });
    await host.ctx.loader.await();
  }
  const provider = dshModelRoute(model);
  assert(await host.ctx.get('llm').resolveModelInfo(provider, model.modelName));
  stage('team definitions');
  if (seed) await createTeam();
  else await restoreTeam();
  const restoredRuns = data.runs.length;
  stage('session and title');
  await chat(provider);
  if (phase !== 'reopen') {
    stage('team task');
    await runTeam();
    await writeFile(receipt, JSON.stringify(data));
  }
  evidence = { passed: true, agents: data.agents.length, restoredRuns, chatTurns: seed ? 1 : 2 };
  stage('shutdown');
} catch {
  process.exitCode = 1;
} finally {
  process.stdout.write = stdout;
  await host?.shutdown.shutdown(process.exitCode || 0);
}
// A forced exit at the DSH shutdown deadline can also carry code zero.
if (evidence) await new Promise(resolve => process.send({ stage: 'closed', evidence }, resolve));
