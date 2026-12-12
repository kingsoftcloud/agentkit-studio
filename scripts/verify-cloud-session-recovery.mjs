/**
 * Run after building both Studio clients and the pinned, patched DSH Web Host.
 * AGENTKIT_DSH_ROOT=/path/to/dsh node scripts/verify-cloud-session-recovery.mjs [--headed]
 * This test kills only its own temporary Host to exercise a cold reopening.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, symlink, writeFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { createManagedApprovalRegistry } from '../src/managed-runtime-approval.mjs';
import { createRuntimeResponsesStream } from '../src/runtime-responses-stream.mjs';

const source = process.env.AGENTKIT_DSH_ROOT;
assert.ok(source, 'Set AGENTKIT_DSH_ROOT to the built Studio-patched DSH checkout');
const studio = resolve(import.meta.dirname, '..');
const evidence = resolve(process.env.STUDIO_RECOVERY_OUTPUT || 'output/playwright/cloud-session-recovery');
await mkdir(evidence, { recursive: true });
const prompt = '请整理这份文档', draft = '这条是尚未发送的补充要求', answer = '已按要求整理好文档摘要。';
const followup = '请核对文档标题', recoveredAnswer = '标题已核对，未发现遗漏。';
const last = '请检查目录中的引用', lastAnswer = '目录与正文的引用一致。';
const scratch = await mkdtemp(join(tmpdir(), 'studio-recovery-'));
const home = join(scratch, 'dsh'), agentHome = join(scratch, 'agentkit');
const modules = join(home, 'profiles/web/node_modules/@kingsoftcloud');
await mkdir(modules, { recursive: true });
await mkdir(agentHome);
await symlink(studio, join(modules, 'agentkit-studio'), 'junction');
const agentId = 'ar-cloud-example', name = '文档助手';
const agent = { AgentId: agentId, Name: name, Description: '整理文档，核对格式', Framework: 'dsh-native',
  DeploymentType: 'ManagedRuntime', Status: 'RUNNING', Revision: 1, Region: 'test', UpdatedAt: new Date().toISOString() };
const requests = [], decisions = [], cancellations = [];
let interrupted, historyVisible = false, permit = true;
const registry = createManagedApprovalRegistry();
const fixture = createServer(async (req, res) => {
  let input = '';
  for await (const part of req) input += part;
  const action = req.url.split('/').at(-1);

  const data = input ? JSON.parse(input) : {};
  const reply = value => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ Code: 0, Data: value })); };
  if (action === 'GetAgentUiBootstrap' && !permit) { res.writeHead(403); res.end('{}'); return; }
  if (action === 'GetSession' && data.SessionId === interrupted?.SessionId) return reply({ Session: { SessionId: data.SessionId, AgentId: agentId } });
  if (action === 'ListSessionEvents' && interrupted) return reply({ SessionId: data.SessionId, DataSource: 'runtime',
    Events: historyVisible ? [{ EventType: 'run_status', SeqId: 4, SessionId: interrupted.SessionId,
      InvocationId: interrupted.InvocationId, Metadata: { status: 'completed' } }] : [] });
  if (action === 'ListSessionMessages' && interrupted) return reply({ SessionId: data.SessionId, DataSource: 'runtime',
    Messages: [{ SeqId: 3, SessionId: interrupted.SessionId, InvocationId: interrupted.InvocationId,
      Role: 'assistant', Content: { text: interrupted.Messages[0].content === last ? lastAnswer : recoveredAnswer } }] });
  if (action === 'CancelRun') { cancellations.push(data.InvocationId); return reply({ Cancelled: true }); }
  if (action === 'ListAgents') return reply({ Agents: [agent], Total: 1 });
  if (action === 'GetAgent') return reply(agent);
  if (action === 'GetAgentUiBootstrap') return reply({ Agent: agent, AuthorizationScopeKey: 'demo', Stream: true,
    Modules: ['Chat'], ApiFormats: ['responses'], Capabilities: { Approval: true, InteractionV1: true } });
  if (action === 'RunAgent') {
    requests.push(data);
    const sessionId = data.SessionId;
    const id = randomUUID().replaceAll('-', ''), runId = 'run_' + id;
    const writer = createRuntimeResponsesStream({ runId, publicSessionId: sessionId, metadata: { agentkit: { agentId } },
      responseId: 'resp_' + ['1'.repeat(32), id, '3'.repeat(32)].join('_') }, (type, frame) => res.write('event: ' + type + '\ndata: ' + JSON.stringify(frame) + '\n\n'));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    writer.start();
    if (data.Messages?.[0]?.content === last) {
      interrupted = data;
      historyVisible = false;
      return; // keep the stream open until the temporary Host exits
    }
    if (data.Messages?.[0]?.content === followup) {
      interrupted = data;
      res.end(); // loss after acceptance, before the terminal response
      return;
    }
    const run = registry.begin({ runId, sessionId, nativeSessionId: sessionId, mode: 'ask',
      publish: item => item.type === 'mcp_user_question' ? writer.question(item) : writer.approval(item),
      publishDone: (key, decision, revision, detail) => detail.kind === 'question'
        ? writer.questionSettled(key, detail.answers, revision) : writer.approvalSettled(key, decision, revision) });
    res.on('close', () => run?.close());
    const decision = await registry.request({ sessionId, toolName: 'read_document', reason: '读取本次任务所选文档，以便生成摘要。' });
    if (decision === 'allowed-once') await registry.request({ sessionId, kind: 'question',
      questions: [{ id: 'answer', question: '摘要需要哪种格式？', options: ['要点列表', '简短段落'] }] });
    writer.complete({ output: decision === 'allowed-once' ? answer : '已停止读取文档。' });
    res.end();
    return;
  }
  if (action === 'SubmitInteraction') {
    decisions.push(data);
    return reply(registry.resolve({ nativeSessionId: data.SessionId, sessionId: data.SessionId,
      interactionId: data.InteractionId, runId: data.RunId, action: data.Action, expectedRevision: data.ExpectedRevision,
      idempotencyKey: data.IdempotencyKey, response: data.Response }));
  }
  if (action === 'ListVersions') return reply({ Versions: [] });
  res.writeHead(404); res.end('{}');
});
fixture.listen(0, '127.0.0.1');
await once(fixture, 'listening');
const endpoint = 'http://127.0.0.1:' + fixture.address().port;
const env = { HOME: scratch, PATH: process.env.PATH, TMPDIR: scratch, DSH_HOME: home, AGENTKIT_HOME: agentHome,
  DSH_TELEMETRY_DISABLED: '1', AGENTKIT_STUDIO_DEFAULT_BUNDLES: '0', AGENTENGINE_SERVER_URL: endpoint,
  AGENTKIT_STUDIO_HOST_URL: endpoint, AGENTKIT_STUDIO_HOST_SESSION_TOKEN: randomUUID(),
  AGENTKIT_STUDIO_WORKSPACE: scratch, OPENAI_BASE_URL: endpoint + '/v1', AGENTKIT_MODEL_API_KEY: randomUUID() };
let browser, page, child, stopped;
async function startHost(port = '0') {
  let output = '';
  child = spawn(process.execPath, [resolve(source, 'apps/cli/lib/bin.js'), '--profile', 'web', '--patch', join(studio, 'cordis.patch.yml'),
    '--host', '127.0.0.1', '--port', port, '--no-open'], { env, cwd: scratch, stdio: ['ignore', 'pipe', 'pipe'] });
  stopped = once(child, 'exit');
  return new Promise((accept, reject) => {
    const timer = setTimeout(() => reject(Error('DSH startup timed out')), 50000);
    const read = data => {
      output = (output + data).slice(-8000);
      const match = output.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]+)/);
      if (match) { clearTimeout(timer); accept(match[1]); }
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.once('exit', () => { clearTimeout(timer); reject(Error('DSH failed to start')); });
  });
}
try {
  const url = await startHost();
  const origin = new URL(url).origin;
  const executablePath = process.env.AGENTKIT_NATIVE_TEST_CHROMIUM;
  browser = await chromium.launch({ ...(executablePath ? { executablePath } : { channel: process.env.CHROME_CHANNEL || 'chrome' }),
    headless: !process.argv.includes('--headed') });
  const context = await browser.newContext({ viewport: { width: 1360, height: 875 }, locale: 'zh-CN' });
  await context.route('**/*', route => [origin, endpoint].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort());
  page = await context.newPage();
  const failures = [];
  page.on('pageerror', error => failures.push(error.name));
  page.setDefaultTimeout(18000);
  const button = (label, tab = page) => tab.getByRole('button', { name: label, exact: true });
  const text = (label, tab = page) => tab.getByText(label, { exact: true });
  const shot = label => page.screenshot({ path: join(evidence, label + '.png'), animations: 'disabled' });
  const editor = page.locator('[contenteditable=true]:visible').last();
  const newChat = () => button('新建会话').first().click();
  const send = async message => {
    await editor.fill(message);
    await editor.press('Enter');
  };
  await page.goto(url);
  await text('智能体').first().click();
  await text(name).first().click();
  await button('对话 · 云端 Agent').click();
  await text('托管 Runtime 默认模型').first().waitFor();
  await send(prompt);
  await button('云端 · 等待审批').waitFor();
  await newChat();
  await text('今天需要').first().waitFor();
  assert.equal(await button('云端 · 等待审批').count(), 0);
  await text(prompt).first().click();
  await button('云端 · 等待审批').waitFor();
  await page.reload();
  await button('云端 · 等待审批').click();
  await text('读取本次任务所选文档，以便生成摘要。').waitFor();
  await shot('01-reopened');
  assert.equal(requests.length, 1);
  assert.equal(decisions.length, 0);
  const other = await context.newPage();
  await other.goto(page.url());
  await button('云端 · 等待审批', other).click();
  await page.bringToFront();
  await Promise.all([page, other].map(tab => button('仅允许这一次', tab).click()));
  await text('摘要需要哪种格式？').waitFor();
  await other.close();
  assert.equal(decisions.length, 1);
  await text('要点列表').click();
  const selected = page.getByRole('radio', { name: '要点列表' });
  await button('刷新任务').click();
  await button('云端 · 等待回答').waitFor();
  await page.keyboard.press('Escape');
  await selected.waitFor({ state: 'detached', timeout: 2500 });
  await button('云端 · 等待回答').click();
  assert.equal(await selected.isChecked(), true, 'closing the dialog must keep the unsent response');
  await page.reload();
  await button('云端 · 等待回答').click();
  assert.equal(await selected.isChecked(), true, 'reopening the tab must keep the unsent response');
  assert.equal(decisions.length, 1);
  await shot('02-question');
  await button('提交回答').click();
  await button('云端 · 已完成').waitFor();
  assert.equal(await page.evaluate(() => sessionStorage.getItem('agentkit-studio:cloud-question-drafts')), null);
  assert.equal(await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]'))), true, 'keep focus in the task');
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'hidden', timeout: 2500 });
  await text(answer).waitFor();
  assert.equal(await text(answer).count(), 1);
  assert.deepEqual(decisions.map(row => row.Action), ['approve', 'submit']);
  assert.deepEqual(decisions[1].Response.answers, { answer: '要点列表' });
  await editor.fill(draft);
  await newChat();
  await text('今天需要').first().waitFor();
  assert.equal(await text(draft).count(), 0);
  await text(prompt).first().click();
  await button('云端 · 已完成').waitFor();
  await page.reload();
  await button('云端 · 已完成').waitFor();
  await text(draft).waitFor();
  assert.equal(await editor.innerText(), draft);
  assert.equal(await text(answer).count(), 1);
  assert.equal(requests.length, 1);
  await shot('03-restored-draft');
  await send(followup);
  await button('云端 · 结果待核对').waitFor();
  await page.reload();
  await button('云端 · 结果待核对').click();
  await shot('04-unconfirmed');
  assert.equal(await editor.count(), 0);
  assert.equal(requests.length, 2);
  historyVisible = true;
  await button('刷新任务').click();
  await text(recoveredAnswer).waitFor();
  await shot('05-reconciled');
  await button('关闭').click();
  await editor.fill(draft);
  permit = false;
  await page.reload();
  await button('云端不可用').click();
  await button('重新检查').waitFor();
  await shot('06-denied');
  permit = true;
  await button('重新检查').click();
  await text(recoveredAnswer).waitFor();
  await button('关闭').click();
  assert.equal(await editor.innerText(), draft);
  await send(last);
  await button('云端 · 运行中').waitFor();
  await text(last).waitFor();
  assert.equal(requests.length, 3);
  const initialPid = child.pid;
  child.kill('SIGKILL');
  await stopped;
  const restarted = await startHost(new URL(url).port);
  assert.notEqual(child.pid, initialPid);
  await page.goto(restarted);
  await text(prompt).first().waitFor();
  if (!await text(last).isVisible()) await text(prompt).first().click();
  await text(last).waitFor();
  await button('云端 · 结果待核对').click();
  assert.equal(await text(recoveredAnswer).count(), 0);
  await shot('07-host-restart');
  historyVisible = true;
  await button('刷新任务').click();
  await text(lastAnswer).waitFor();
  await shot('08-restored-result');
  assert.equal(await text(last).count(), 1);
  assert.deepEqual(cancellations, []);
  assert.deepEqual(requests.map(row => row.Messages.map(message => message.content)), [[prompt], [followup], [last]]);
  assert.equal(new Set(requests.map(row => row.SessionId)).size, 1);
  assert.equal(new Set(requests.map(row => row.InvocationId)).size, 3);
  assert.equal(decisions.length, 2);
  assert.deepEqual(failures, []);
  const report = { host: 'real DSH Web', cloud: 'loopback managed fixture', passed: true,
    cloudTurns: requests.length, interactions: decisions.map(row => row.Action), cancellations: cancellations.length, checks: [
      'open-from-workbench', 'switch-away-and-reload', 'two-tabs-one-approval', 'unsent-answer-after-reload', 'answer-question',
      'one-reply', 'unsent-draft-after-switch-and-reload', 'disconnect-after-acceptance',
      'read-only-reconciliation', 'denied-and-rechecked', 'host-kill-and-cold-reopen', 'same-session-distinct-invocations',
    ] };
  await writeFile(join(evidence, 'result.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
} catch (error) {
  if (page) {
    await page.screenshot({ path: join(evidence, 'failure.png') }).catch(() => {});
    console.error((await page.locator('body').innerText().catch(() => '')).slice(-760));
  }
  throw Error(String(error?.stack || error).replace(/([?&]token=)[^&\s'"]+/g, '$1[redacted]'));
} finally {
  await browser?.close();
  if (child?.exitCode === null && child.signalCode === null) child.kill();
  await stopped;
  registry.dispose();
  fixture.closeAllConnections();
  fixture.close();
  await rm(scratch, { recursive: true });
}
