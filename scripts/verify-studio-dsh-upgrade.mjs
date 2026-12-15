/** Rehearse a Studio upgrade against two trusted builds with a shared, disposable data directory. */
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dshPin } from './dsh-pin.mjs';

const read = async file => JSON.parse(await readFile(file, 'utf8'));
const pluginName = '@kingsoftcloud/agentkit-studio';
const profile = 'studio-upgrade';

async function identify(cli, studio) {
  const host = await read(join(cli, 'package.json'));
  const plugin = await read(join(studio, 'package.json'));
  const pin = await read(join(studio, 'dsh-pin.json'));
  assert.equal(host.name, '@deepseek-ai/dsh');
  assert.equal(plugin.name, pluginName);
  assert.equal(host.version, pin.version, 'Studio and the supplied Host must match');
  return { cli: resolve(cli), studio: resolve(studio), version: host.version, pin };
}

// Both generations receive the same task. Older Studio tools address members
// by target. Native DSH tools use agent. Follow the actual tool schema.
function respond({ messages, tools = [] }, proof) {
  const content = role => messages.filter(m => m.role === role).map(m => JSON.stringify(m.content)).join('\n');
  const user = content('user');
  const send = tools.find(t => t.function?.name === 'send_message');
  const sent = messages.some(m => m.role === 'tool');
  const call = (name, args) => ({ name, arguments: JSON.stringify(args) });
  const message = (name, text) => {
    const fields = send?.function.parameters?.properties;
    const recipient = fields?.agent ? 'agent' : 'target';
    assert(fields?.[recipient] && fields.message, 'unknown Team message schema');
    proof.recipient = recipient;
    return call('send_message', { [recipient]: name, message: text });
  };

  if (send && (content('system') + content('developer')).includes('UPGRADE_MEMBER')) {
    if (!user.includes('CHECK_SUM')) return 'READY';
    if (sent) return 'MEMBER_DONE';
    proof.memberReplies++;
    return message('lead', 'MEMBER_SUM_42');
  }
  if (user.includes('UPGRADE_TEAM_TASK')) {
    if (user.includes('MEMBER_SUM_42')) return 'TEAM_SUM_42';
    if (!sent) return message('checker', 'CHECK_SUM 17+25');
    return call('wait_agent', { timeout_ms: 10000 });
  }
  if (user.includes('QUESTION_TWO')) {
    if (user.includes('QUESTION_ONE') && content('assistant').includes('ANSWER_ONE')) {
      proof.priorContext = true;
      return 'ANSWER_TWO';
    }
    return 'MISSING_CONTEXT';
  }
  return user.includes('QUESTION_ONE') ? 'ANSWER_ONE' : 'Upgrade check';
}

async function runHost(home, build, phase, endpoint, model) {
  const entry = fileURLToPath(new URL('./verification/studio-upgrade-host.mjs', import.meta.url));
  const child = fork(entry, [], {
    cwd: home,
    // Never inherit a user's model credentials, home, or optional startup hooks.
    env: {
      PATH: process.env.PATH, ...(process.env.SystemRoot && { SystemRoot: process.env.SystemRoot }),
      HOME: home, USERPROFILE: home, TMPDIR: join(home, 'tmp'), TEMP: join(home, 'tmp'), TMP: join(home, 'tmp'),
      AGENTKIT_HOME: join(home, 'studio'), CODEX_HOME: join(home, 'codex'), DSH_HOME: join(home, 'dsh'),
      DSH_AGENTS_HOME: join(home, 'agents'), AGENTKIT_STUDIO_WORKSPACE: join(home, 'workspace'),
      AGENTKIT_DSH_HOST_ENTRY: join(build.cli, 'lib/bin.js'), AGENTKIT_STUDIO_INHERIT_LEGACY_CONFIG: '0',
      // Only the two supplied builds should change the rehearsal profile.
      AGENTKIT_STUDIO_DEFAULT_BUNDLES: '0', DSH_TELEMETRY_DISABLED: '1', UPGRADE_MODEL_KEY: 'local-fixture',
    },
    execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  let stage = 'load', evidence, timeout = false;
  child.on('message', value => { stage = value.stage; if (value.evidence) evidence = value.evidence; });
  const exited = once(child, 'exit');
  const timer = setTimeout(() => { timeout = true; child.kill('SIGKILL'); }, 150000);
  try {
    child.send({ phase, endpoint, profile, version: build.version });
    const [code] = await exited;
    assert(!timeout, phase + ' timed out during ' + stage);
    assert(code === 0 && evidence?.passed, phase + ' failed during ' + stage);
    assert.equal(model.errors, 0, 'fixture rejected an unexpected model request');
    assert.equal(model.memberReplies, phase === 'reopen' ? 0 : 1);
    if (phase === 'resume') assert(model.priorContext, 'previous user and assistant messages missing at model');
    if (phase === 'reopen') assert.equal(model.requests, 0, 'reading history started a new model request');
    return { phase, version: build.version, ...evidence, model };
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
}

async function rehearse(previous, candidate) {
  assert.deepEqual(candidate.pin, dshPin, 'candidate plugin must carry this checkout’s DSH pin');
  let model;
  const server = createServer(async (request, response) => {
    try {
      assert.equal(request.method, 'POST');
      assert.equal(request.url, '/v1/chat/completions');
      assert(++model.requests <= 40, 'unexpected model loop');
      let raw = '';
      for await (const chunk of request) raw += chunk;
      const input = JSON.parse(raw);
      const answer = respond(input, model);
      const id = 'check_' + model.requests;
      const tool = typeof answer !== 'string';
      const delta = tool ? { tool_calls: [{ index: 0, id, type: 'function', function: answer }] } : { content: answer };
      const stream = { id, model: input.model, choices: [{ index: 0, delta, finish_reason: tool ? 'tool_calls' : 'stop' }] };
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end('data: ' + JSON.stringify(stream) + '\n\ndata: [DONE]\n\n');
    } catch {
      model.errors++;
      response.writeHead(400);
      response.end('{}');
    }
  });

  const home = await mkdtemp(join(tmpdir(), 'studio-upgrade-'));
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const endpoint = 'http://127.0.0.1:' + server.address().port + '/v1';
    const folder = join(home, 'dsh', 'profiles', profile);
    const link = join(folder, 'node_modules', pluginName);
    for (const name of ['studio', 'codex', 'tmp', 'agents', 'workspace', 'documents']) await mkdir(join(home, name));
    await mkdir(join(folder, 'node_modules/@kingsoftcloud'), { recursive: true });
    await writeFile(join(folder, 'package.json'), JSON.stringify({
      name: 'dsh-profile-' + profile, private: true,
      dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', pluginName] } },
    }));
    const results = [];
    for (const phase of ['seed', 'resume', 'reopen']) {
      const build = phase === 'seed' ? previous : candidate;
      if (phase === 'resume') await unlink(link);
      if (phase !== 'reopen') await symlink(build.studio, link, process.platform === 'win32' ? 'junction' : 'dir');
      model = { requests: 0, memberReplies: 0, errors: 0 };
      results.push(await runHost(home, build, phase, endpoint, model));
    }
    return { passed: true, model: 'loopback', installedUpdate: false, results };
  } finally {
    server.close();
    server.closeAllConnections();
    await rm(home, { recursive: true, force: true, maxRetries: 3 });
  }
}

const [oldCli, oldPlugin, ...extra] = process.argv.slice(2);
const { AGENTKIT_DSH_ROOT, DSH_HOME, STUDIO_VERIFY_PROFILE } = process.env;
if (!oldCli || !oldPlugin || extra.length || !AGENTKIT_DSH_ROOT || !DSH_HOME || !STUDIO_VERIFY_PROFILE) {
  throw Error('Set AGENTKIT_DSH_ROOT, DSH_HOME and STUDIO_VERIFY_PROFILE for the candidate, then run node scripts/verify-studio-dsh-upgrade.mjs <previous-cli-directory> <previous-studio-plugin-directory>');
}
const previous = await identify(oldCli, oldPlugin);
const candidate = await identify(join(AGENTKIT_DSH_ROOT, 'apps/cli'), join(DSH_HOME, 'profiles', STUDIO_VERIFY_PROFILE, 'node_modules', pluginName));
console.log(JSON.stringify(await rehearse(previous, candidate), null, 2));
