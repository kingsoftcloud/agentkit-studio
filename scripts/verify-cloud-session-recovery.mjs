/**
 * Run after building both Studio clients and the pinned, patched DSH Web Host.
 * AGENTKIT_DSH_ROOT=/path/to/dsh node scripts/verify-cloud-session-recovery.mjs [--headed] [--completion]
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
const reportPath = join(evidence, 'result.json');
await writeFile(reportPath, JSON.stringify({ passed: false, stage: 'started' }) + '\n');
const prompt = '请整理这份文档', draft = '这条是尚未发送的补充要求', answer = '已按要求整理好文档摘要。';
const followup = '请核对文档标题', recoveredAnswer = '标题已核对，未发现遗漏。';
const last = '请检查目录中的引用', lastAnswer = '目录与正文的引用一致。';
const completionCases = process.argv.includes('--completion') ? [
  'partial-flat', 'structured-only', 'flat-only', 'matching-delta', 'explicit-done', 'multiple-parts',
  'legacy-item', 'content-part', 'corrected', 'conflict',
].map((shape, index) => ({ shape, prompt: '请核对清单 ' + (index + 1), prefix: '已核对第 ' + (index + 1) + ' 份，',
  suffix: '清单共 ' + (index + 12) + ' 项。' })) : [];
const consistentAnswer = '已通过同轮历史核对最后一份清单。';

function sendCompletion(res, sample, responseId) {
  const { shape, prefix, suffix } = sample, text = prefix + suffix;
  const emit = value => res.write('data: ' + JSON.stringify(value) + '\n\n');
  const part = { item_id: 'm1', output_index: 0, content_index: 0, response_id: responseId };
  const message = (id, ...parts) => ({ id, type: 'message', role: 'assistant', status: 'completed',
    content: parts.map(value => ({ type: 'output_text', text: value })) });
  if (!shape.endsWith('-only')) {
    const delta = { type: 'response.output_text.delta', ...(shape === 'legacy-item' ? {} : part),
      delta: shape === 'matching-delta' ? text : shape === 'corrected' ? '尚未核对清单' : prefix,
      sequence_number: 2 };
    emit(delta);
    if (shape === 'multiple-parts') emit(delta);
    if (shape === 'corrected') emit({ ...delta, sequence_number: 3, replace: true, delta: text });
  }
  if (shape === 'explicit-done') emit({ type: 'response.output_text.done', ...part, text });
  if (shape === 'legacy-item') emit({ type: 'response.output_item.done', output_index: 0, item: message('m1', text) });
  if (shape === 'content-part') emit({ type: 'response.content_part.done', ...part, part: { type: 'output_text', text } });
  const snapshot = shape === 'structured-only' ? { output: [message('m1', text)] }
    : ['legacy-item', 'content-part'].includes(shape) ? {}
    : shape === 'multiple-parts' ? { output: [message('m1', prefix, '清单'), message('m2', suffix.slice(2))], output_text: text }
    : { output_text: shape === 'conflict' ? '不属于本次清单的答复' : text };
  emit({ type: 'response.completed', response: { id: responseId, ...snapshot } });
  res.end();
}
const scratch = await mkdtemp(join(tmpdir(), 'studio-recovery-'));
const home = join(scratch, 'dsh'), agentHome = join(scratch, 'agentkit'), workspace = join(scratch, 'recovery-demo');
const modules = join(home, 'profiles/web/node_modules/@kingsoftcloud');
await mkdir(modules, { recursive: true });
await mkdir(agentHome);
await mkdir(workspace);
await symlink(studio, join(modules, 'agentkit-studio'), 'junction');
const agentId = 'ar-cloud-example', name = '文档助手';
const agent = { AgentId: agentId, Name: name, Description: '整理文档，核对格式', Framework: 'dsh-native',
  DeploymentType: 'ManagedRuntime', Status: 'RUNNING', Revision: 1, Region: 'test', UpdatedAt: new Date().toISOString() };
const requests = [], decisions = [], cancellations = [];
const answerRelease = Promise.withResolvers();
const cursor = { CursorSource: 'runtime', HistoryEpoch: 'demo-epoch', SnapshotSeqId: 10 };
let interrupted, historyStatus, permit = true, delayCheck, conflicts = 0, prematureReads = 0;
const registry = createManagedApprovalRegistry();
const fixture = createServer(async (req, res) => {
  let input = '';
  for await (const part of req) input += part;
  const action = req.url.split('/').at(-1);

  const data = input ? JSON.parse(input) : {};
  const reply = value => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ Code: 0, Data: value })); };
  if (action === 'GetAgentUiBootstrap' && delayCheck) {
    const check = delayCheck;
    delayCheck = undefined;
    check.started.resolve();
    await check.release.promise;
    res.writeHead(403); res.end('{}');
    return;
  }
  if (action === 'GetAgentUiBootstrap' && !permit) { res.writeHead(403); res.end('{}'); return; }
  if (action === 'GetSession' && data.SessionId === interrupted?.SessionId) return reply({ Session: { SessionId: data.SessionId, AgentId: agentId } });
  if (action === 'ListSessionEvents' && interrupted) {
    const statuses = historyStatus === 'conflict' ? ['running', 'completed'] : historyStatus ? [historyStatus] : [];
    if (historyStatus === 'conflict') conflicts++;
    return reply({ ...cursor, SessionId: data.SessionId, DataSource: 'runtime',
      Events: statuses.map(status => ({ EventType: 'run_status', SeqId: 4, SessionId: interrupted.SessionId,
        InvocationId: interrupted.InvocationId, Metadata: { status } })) });
  }
  if (action === 'ListSessionMessages' && interrupted) {
    if (historyStatus !== 'completed') prematureReads++;
    if (Object.entries(cursor).some(([key, value]) => data[key] !== value)) { res.writeHead(409); res.end('{}'); return; }
    const promptText = interrupted.Messages[0].content;
    const text = promptText === last ? lastAnswer : promptText === followup ? recoveredAnswer : consistentAnswer;
    return reply({ ...cursor, SessionId: data.SessionId, DataSource: 'runtime',
      Messages: [{ SeqId: 3, SessionId: interrupted.SessionId, InvocationId: interrupted.InvocationId,
        Role: 'assistant', Content: { text } },
      { SeqId: 7, SessionId: interrupted.SessionId, InvocationId: 'other', Role: 'assistant', Content: { text: '另一轮回复' } }] });
  }
  if (action === 'CancelRun') { cancellations.push(data.InvocationId); return reply({ Cancelled: true }); }
  if (action === 'ListAgents') return reply({ Agents: [agent], Total: 1 });
  if (action === 'GetAgent') return reply(agent);
  if (action === 'GetAgentUiBootstrap') return reply({ Agent: agent, AuthorizationScopeKey: 'demo', Stream: true,
    Modules: ['Chat'], ApiFormats: ['responses'], Capabilities: { Approval: true, InteractionV1: true,
      ApprovalPolicy: { Modes: ['ask', 'risk'], DefaultMode: 'risk', RuntimeOverride: true } } });
  if (action === 'RunAgent') {
    requests.push(data);
    const sessionId = data.SessionId;
    const id = randomUUID().replaceAll('-', ''), runId = 'run_' + id;
    const responseId = 'resp_' + ['1'.repeat(32), id, '3'.repeat(32)].join('_');
    const writer = createRuntimeResponsesStream({ runId, publicSessionId: sessionId,
      metadata: { agentkit: { agentId }, agentengine: { invocation_id: data.InvocationId } },
      responseId }, (type, frame) => res.write('event: ' + type + '\ndata: ' + JSON.stringify(frame) + '\n\n'));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    writer.start();
    const sample = completionCases.find(entry => entry.prompt === data.Messages?.[0]?.content);
    if (sample) {
      if (sample.shape === 'conflict') {
        interrupted = data;
        historyStatus = undefined;
      }
      return sendCompletion(res, sample, responseId);
    }
    if (data.Messages?.[0]?.content === last) {
      interrupted = data;
      historyStatus = undefined;
      return; // keep the stream open until the temporary Host exits
    }
    if (data.Messages?.[0]?.content === followup) {
      interrupted = data;
      historyStatus = 'conflict';
      res.end(); // loss after acceptance, before the terminal response
      return;
    }
    const mode = data.Metadata?.agentengine?.tool_approval_mode ?? 'question-only';
    if (mode !== 'risk') {
      writer.fail('RUNTIME_APPROVAL_UNAVAILABLE', 'No verified default approval mode on RunAgent');
      res.end();
      return;
    }
    const run = registry.begin({ runId, sessionId, nativeSessionId: sessionId, mode,
      publish: item => item.type === 'mcp_user_question' ? writer.question(item) : writer.approval(item),
      publishDone: (key, decision, revision, detail) => detail.kind === 'question'
        ? answerRelease.promise.then(() => writer.questionSettled(key, detail.answers, revision))
        : writer.approvalSettled(key, decision, revision) });
    res.on('close', () => run?.close());
    const decision = await registry.request({ sessionId, toolName: 'read_document', reason: '读取本次任务所选文档，以便生成摘要。' });
    if (decision === 'allowed-once') {
      await registry.request({ sessionId, kind: 'question',
        questions: [{ id: 'answer', question: '摘要需要哪种格式？', options: ['要点列表', '简短段落'] }] });
      await answerRelease.promise;
    }
    writer.complete({ output: decision === 'allowed-once' ? answer : '已停止读取文档。' });
    res.end();
    return;
  }
  if (action === 'SubmitInteraction') {
    decisions.push(data);
    const receipt = registry.resolve({ nativeSessionId: data.SessionId, sessionId: data.SessionId,
      interactionId: data.InteractionId, runId: data.RunId, action: data.Action, expectedRevision: data.ExpectedRevision,
      idempotencyKey: data.IdempotencyKey, response: data.Response });
    if (data.Action === 'submit') return res.destroy(); // accepted, but the receipt is lost
    return reply(receipt);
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
  AGENTKIT_STUDIO_WORKSPACE: workspace, OPENAI_BASE_URL: endpoint + '/v1', AGENTKIT_MODEL_API_KEY: randomUUID() };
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
    headless: !process.argv.includes('--headed'), slowMo: process.argv.includes('--headed') ? 300 : 0 });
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
  const local = page.getByRole('treeitem').filter({ has: text('默认工作区') });
  const newChat = async () => {
    await local.hover();
    await button('在“默认工作区”中新建会话', local).click();
    await editor.waitFor();
  };
  const send = async message => {
    await editor.fill(message);
    await editor.press('Enter');
  };
  await page.goto(url);
  // Wait for Studio to create the default workspace in the isolated profile
  // before opening the agent. The global new-session shortcut may be unbound.
  await local.waitFor({ timeout: 30000 });
  await editor.waitFor();
  await text('智能体').first().click();
  await text(name).first().click();
  await button('对话 · 云端 Agent').click();
  await text('托管 Runtime 默认模型').first().waitFor();
  await send(prompt);
  await button('云端 · 等待审批').click();
  const late = { started: Promise.withResolvers(), release: Promise.withResolvers() };
  delayCheck = late;
  await button('刷新任务').click();
  await Promise.race([late.started.promise, new Promise((_, reject) => {
    setTimeout(() => reject(Error('No delayed readiness request')), 12000).unref();
  })]);
  await button('关闭').click();
  await newChat();
  await text('今天需要').first().waitFor();
  late.release.resolve();
  await editor.fill('本地窗口中的独立草稿');
  assert.equal(await button('云端不可用').count(), 0);
  assert.equal(await button('云端 · 等待审批').count(), 0);
  await text(prompt).first().click();
  await button('云端 · 等待审批').waitFor();
  await page.reload();
  await button('云端 · 等待审批').click();
  assert.equal(await text('本地窗口中的独立草稿').count(), 0);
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
  await page.evaluate(() => window.dispatchEvent(new Event('agentkit-studio:connection-reset')));
  await button('云端 · 等待回答').click();
  assert.equal(await selected.isChecked(), true, 'rechecking the same live card must preserve the unsent response');
  await page.reload();
  await button('云端 · 等待回答').click();
  assert.equal(await selected.isChecked(), true, 'reopening the tab must keep the unsent response');
  assert.equal(decisions.length, 1);
  await shot('02-question');
  await button('提交回答').click();
  await button('云端 · 结果待核对').waitFor();
  await page.reload();
  await button('云端 · 结果待核对').click();
  await text('提交结果待核对，请勿重复操作。').waitFor();
  assert.equal(await button('提交回答').count(), 0);
  assert.equal(await button('我已核对，允许发送新消息').count(), 0);
  assert.equal(decisions.length, 2);
  await shot('02b-lost-receipt');
  answerRelease.resolve();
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
  assert.ok(conflicts > 0);
  // A deliberate override permits a new message only in this view. It does
  // not replay the old one or record a fabricated completion after reload.
  await button('我已核对，允许发送新消息').click();
  await editor.waitFor();
  assert.equal(requests.length, 2);
  await page.reload();
  await button('云端 · 结果待核对').click();
  assert.equal(await editor.count(), 0);
  assert.equal(requests.length, 2);
  historyStatus = 'running';
  await button('刷新任务').click();
  await button('云端 · 运行中').waitFor();
  assert.equal(await editor.count(), 0);
  await shot('04b-cloud-running');
  historyStatus = 'completed';
  await button('刷新任务').click();
  await text(recoveredAnswer).waitFor();
  assert.equal(await text('另一轮回复').count(), 0);
  await shot('05-reconciled');
  await button('关闭').click();
  await editor.fill(draft);
  permit = false;
  await page.reload();
  await button('云端不可用').click();
  await button('重新检查').waitFor();
  assert.equal(await text('查看会话绑定与执行凭据').count(), 0);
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
  historyStatus = 'completed';
  await button('刷新任务').click();
  await text(lastAnswer).waitFor();
  await shot('08-restored-result');
  assert.equal(await text(last).count(), 1);
  assert.deepEqual(cancellations, []);
  assert.deepEqual(requests.map(row => row.Messages.map(message => message.content)), [[prompt], [followup], [last]]);
  assert.equal(new Set(requests.map(row => row.SessionId)).size, 1);
  assert.equal(new Set(requests.map(row => row.InvocationId)).size, 3);
  if (completionCases.length) await button('关闭').click();
  for (const [index, sample] of completionCases.entries()) {
    await send(sample.prompt);
    if (sample.shape === 'conflict') {
      await button('云端 · 结果待核对').waitFor();
      await page.reload();
      await button('云端 · 结果待核对').click();
      assert.equal(await editor.count(), 0);
      assert.equal(await text('不属于本次清单的答复').count(), 0);
      await shot('completion-conflict');
      historyStatus = 'completed';
      await button('刷新任务').click();
      await text(consistentAnswer).waitFor();
      assert.equal(await text(consistentAnswer).count(), 1);
      assert.equal(await text('另一轮回复').count(), 0);
      await shot('completion-reconciled');
    } else {
      const answer = sample.prefix + sample.suffix;
      for (const view of ['live', 'reopened']) {
        if (view === 'reopened') await page.reload();
        await button('云端 · 已完成').waitFor();
        await text(answer).first().waitFor();
        assert.equal(await text(answer).count(), 1, sample.shape + ' ' + view);
        assert.equal(await text(sample.prefix).count(), 0);
        assert.equal(await text(sample.suffix).count(), 0);
        assert.equal(await text('尚未核对清单').count(), 0);
      }
      await shot('completion-' + sample.shape);
    }
    assert.equal(requests.length, 4 + index);
    assert.equal(requests.at(-1).Messages[0].content, sample.prompt);
    assert.equal(requests.at(-1).SessionId, requests[0].SessionId);
  }
  assert.equal(new Set(requests.map(row => row.InvocationId)).size, requests.length);
  assert.deepEqual(cancellations, []);
  assert.equal(decisions.length, 2);
  assert.equal(prematureReads, 0);
  assert.deepEqual(failures, []);
  const report = { host: 'real DSH Web', cloud: 'loopback managed fixture', passed: true,
    cloudTurns: requests.length, interactions: decisions.map(row => row.Action), cancellations: cancellations.length, checks: [
      'open-from-workbench', 'service-default-approval-mode', 'switch-away-and-reload', 'two-tabs-one-approval',
      'late-denial-after-local-switch', 'connection-reset', 'unsent-answer-after-reload', 'answer-question', 'lost-interaction-receipt',
      'one-reply', 'unsent-draft-after-switch-and-reload', 'disconnect-after-acceptance',
      'conflicting-status-held', 'manual-unlock-without-replay', 'remote-still-running',
      'snapshot-bound-reconciliation', 'denied-and-rechecked', 'host-kill-and-cold-reopen',
      'same-session-distinct-invocations',
      ...completionCases.map(sample => 'completion-' + sample.shape),
    ] };
  await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
} catch (error) {
  await writeFile(reportPath, JSON.stringify({ passed: false, stage: 'verification', error: error.name }) + '\n');
  if (page) {
    await page.screenshot({ path: join(evidence, 'failure.png') }).catch(() => {});
    console.error((await page.locator('body').innerText().catch(() => '')).slice(-760));
  }
  throw Error(String(error?.stack || error).replace(/([?&]token=)[^&\s'"]+/g, '$1[redacted]'));
} finally {
  answerRelease.resolve();
  registry.dispose();
  await browser?.close();
  if (child?.exitCode === null && child.signalCode === null) {
    child.kill();
    setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }, 10000).unref();
  }
  await stopped;
  fixture.closeAllConnections();
  fixture.close();
  await rm(scratch, { recursive: true });
}
