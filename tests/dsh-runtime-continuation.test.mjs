import test from 'node:test';
import assert from 'node:assert/strict';
import { apply as applyDshRuntimePlugin } from '../src/providers/dsh-runtime-plugin.mjs';
import { createDshRuntimeAdapter, unbindDshAgentRoutes, routeDshRuntime, setDshRuntimeAdapter } from '../src/providers/dsh-runtime.mjs';
import { createNativeEngineRuntime } from '../src/providers/native-engine-runtime.mjs';
import { createRuntimeBridge } from '../src/host/runtime-bridge.mjs';
import { createManagedApprovalRegistry } from '../src/managed-runtime-approval.mjs';
import { HARNESS_SERVICE_MODEL_PROVIDER } from '../src/model-route.mjs';

const event = item => `data: ${JSON.stringify({ conversationItem: item })}\n\n`;
const completed = `data: ${JSON.stringify({ runtimeEvent: { event_type: 'run.completed' } })}\n\n`;
const prompt = { model: 'gateway-model', messages: [{ role: 'user', content: '运行冻结版本' }] };

test('an existing Harness Session records the current workspace model before DSH captures the step', t => {
  const bridge = createRuntimeBridge();
  t.after(() => bridge.close());
  const cwd = process.cwd();
  const first = { provider: HARNESS_SERVICE_MODEL_PROVIDER, model: 'first' };
  const second = { provider: HARNESS_SERVICE_MODEL_PROVIDER, model: 'second' };
  let bound = first;
  const runtime = createNativeEngineRuntime({ externalRoutes: new Map(), stateRoot: cwd,
    starHarness: { route: workspace => workspace === cwd ? { managed: true, modelSelection: bound } : undefined } });
  bridge.setAdapter(createDshRuntimeAdapter({ bridge, nativeEngineRuntime: runtime }));
  const listeners = new Map();
  applyDshRuntimePlugin({ get: () => bridge, tools: {}, on: (event, handler) => listeners.set(event, handler) },
    { agentId: 'harness-agent', runtime: 'native-engine', local: true, agentRevision: 1 });
  let selected = first;
  const writes = [];
  const agent = { session: { header: { cwd }, requestHeader: () => ({ config: first }) },
    model: { current: () => selected, select: value => { writes.push(value); selected = value; } } };
  listeners.get('agent/created')({ agent });
  assert.deepEqual(writes, []);
  bound = second;
  listeners.get('agent/inbox/claimed')({ agent });
  listeners.get('agent/inbox/claimed')({ agent });
  assert.deepEqual(writes, [second]);
  assert.deepEqual(agent.session.requestHeader().config, first);
  selected = first;
  listeners.get('agent/created')({ agent });
  assert.deepEqual(writes, [second, second]);
  listeners.get('agent/inbox/claimed')({ agent: { ...agent, session: { header: { cwd: '/unbound-workspace' } } } });
  assert.deepEqual(writes, [second, second]);
  for (const provider of ['ksxc', 'studio-glm', 'studio-deepseek', 'studio-custom', 'studio-routemind']) {
    const explicit = { provider, model: 'named-model', ...(provider === 'studio-routemind' ? {} : { reasoningEffort: 'high' }) };
    selected = explicit;
    listeners.get('agent/created')({ agent });
    listeners.get('agent/inbox/claimed')({ agent });
    assert.deepEqual(selected, explicit);
  }
  assert.deepEqual(writes, [second, second]);
});

for (const runtime of ['dsh-native', 'harness', 'codex']) {
  test(`${runtime} Host routing never sends same-session auxiliary or copied requests through resource consumers`, async t => {
    const bridge = createRuntimeBridge(); t.after(() => bridge.close());
    bridge.bindRoute('same-session', { agentId: 'agent', runtime, local: true, agentRevision: 1 });
    const owned = new WeakSet();
    let resourceEffects = 0, auxiliaryCalls = 0;
    bridge.setAdapter({ async *stream() { resourceEffects++; yield { type: 'text', text: 'business' }; } });
    const next = async function* () { auxiliaryCalls++; yield { type: 'text', text: 'auxiliary' }; };
    const business = Object.freeze({ ...prompt, sessionId: 'same-session' }); owned.add(business);
    const read = options => Array.fromAsync(routeDshRuntime(options, next, bridge, request => owned.has(request)));
    assert.equal((await read(business))[0].text, 'business');
    assert.equal(resourceEffects, 1);
    for (const options of [
      { ...business, purpose: 'session-title', tools: [] },
      { ...business, purpose: 'compaction' },
      { ...business, metadata: { isAgentLoopRequest: true } },
    ]) {
      assert.equal((await read(options))[0].text, 'auxiliary');
      assert.equal(resourceEffects, 1, 'an auxiliary call must not recall or write bound memory');
    }
    assert.equal(auxiliaryCalls, 3);
  });
}

test('same-session titles bypass actual resource context and memory persistence while marked turns still use them', async t => {
  const bridge = createRuntimeBridge(); t.after(() => bridge.close());
  bridge.bindRoute('managed-cloud-session', { agentId: 'assistant-agent', runtime: 'codex', local: true });
  const owned = new WeakSet(), memory = [], resources = [];
  const adapter = createDshRuntimeAdapter({ bridge,
    codexResourceContext: async request => {
      resources.push(request);
      return { writeMemory: async text => { memory.push(text); return { accepted: true }; } };
    },
    codexRuntime: { async *stream() { yield { type: 'text', text: 'business answer' }; } },
  });
  bridge.setAdapter(adapter);
  const next = async function* () { yield { type: 'text', text: 'title' }; };
  const read = request => Array.fromAsync(routeDshRuntime(request, next, bridge, value => owned.has(value)));
  const turn = Object.freeze({ ...prompt, sessionId: 'managed-cloud-session' }); owned.add(turn);
  const title = { ...turn, messages: [{ role: 'user', content: 'Name this conversation' }], tools: [] };
  assert.equal((await read(title))[0].text, 'title');
  assert.equal(resources.length, 0); assert.deepEqual(memory, []);
  const chunks = await read(turn);
  assert.ok(chunks.some(chunk => chunk.type === 'block-end' && chunk.block.text === 'business answer'));
  assert.equal(resources.length, 1); assert.deepEqual(memory, ['business answer']);
  assert.equal((await read({ ...turn, metadata: { isAgentLoopRequest: true } }))[0].text, 'title');
  assert.equal(resources.length, 1); assert.deepEqual(memory, ['business answer']);
});

async function selectPreset(runtime, sessionId, buildId) {
  const listeners = new Map();
  applyDshRuntimePlugin({
    tools: { schemas: () => [], execute: async () => ({}) },
    on: (name, callback) => { listeners.set(name, callback); return () => {}; },
  }, { agentId: 'frozen-agent', runtime, local: true, buildId, ...(runtime === 'codex' ? {} : { agentRevision: 1 }) });
  await listeners.get('agent/request')({ agent: { id: sessionId, session: { header: { cwd: '/tmp/frozen-session-workspace' } } } }, async () => prompt);
}

test('Host transport routes only the selected Session, never another preset or title generation', async t => {
  t.after(() => unbindDshAgentRoutes('frozen-agent'));
  await selectPreset('dsh-native', 'older-build-session', 'build_11111111111111111111');
  await selectPreset('codex', 'new-codex-session');
  const calls = [];
  const dispose = setDshRuntimeAdapter({ async *stream(options) { calls.push(options); yield { type: 'text', text: 'bound' }; } });
  t.after(dispose);
  const native = async function* () { yield { type: 'text', text: 'native' }; };
  const read = async options => { const chunks = []; for await (const chunk of routeDshRuntime(options, native)) chunks.push(chunk); return chunks; };
  assert.equal((await read({ ...prompt, sessionId: 'new-codex-session' }))[0].text, 'bound');
  assert.equal(calls[0].studioRuntime, 'codex');
  assert.equal(calls[0].buildId, undefined);
  assert.equal((await read({ ...prompt, sessionId: 'older-build-session' }))[0].text, 'bound');
  assert.equal(calls[1].buildId, 'build_11111111111111111111');
  assert.match(calls[1].runId, /^run_[0-9a-f-]{36}$/);
  assert.equal((await read(prompt))[0].text, 'native');
  assert.equal((await read({ ...prompt, sessionId: 'unbound-session' }))[0].text, 'native');
  assert.equal(calls.length, 2);
});

test('frozen DSH routes reject a missing Agent revision before they can run', async t => {
  t.after(() => unbindDshAgentRoutes('missing-revision-agent'));
  const listeners = new Map();
  applyDshRuntimePlugin({
    tools: { schemas: () => [], execute: async () => ({}) },
    on: (name, callback) => { listeners.set(name, callback); return () => {}; },
  }, { agentId: 'missing-revision-agent', runtime: 'dsh-native', local: true, buildId: 'build_33333333333333333333' });
  await assert.rejects(() => listeners.get('agent/request')({ agent: { id: 'missing-revision-session' } }, async () => prompt), { code: 'RUN_IDENTITY_INVALID' });
});

test('frozen Build selection survives the scoped request to root DSH transport', async t => {
  t.after(() => unbindDshAgentRoutes('frozen-agent'));
  const buildId = 'build_11111111111111111111';
  await selectPreset('dsh-native', 'frozen-harness-session', buildId);
  let body;
  const adapter = createDshRuntimeAdapter({
    localHandler: async () => async (request, response) => {
      let raw = '';
      for await (const chunk of request) raw += chunk;
      body = JSON.parse(raw);
      response.writeHead(200);
      response.write(completed);
      response.end('data: [DONE]\n\n');
    },
  });
  for await (const _chunk of adapter.stream({ ...prompt, provider: 'agentkit-studio-second', model: 'second-model', sessionId: 'frozen-harness-session' })) {}
  assert.equal(body.buildId, buildId, 'native Session must execute its selected Build, not the latest Agent');
  assert.deepEqual(body.modelSelection, { provider: 'agentkit-studio-second', model: 'second-model' });
});

test('frozen Build selection reaches Codex resource materialization', async t => {
  t.after(() => unbindDshAgentRoutes('frozen-agent'));
  const buildId = 'build_22222222222222222222';
  await selectPreset('codex', 'frozen-codex-session', buildId);
  let context;
  const adapter = createDshRuntimeAdapter({
    codexResourceContext: async options => { context = options; return {}; },
    codexRuntime: { async *stream() { yield { type: 'text', text: 'frozen answer' }; } },
  });
  for await (const _chunk of adapter.stream({ ...prompt, sessionId: 'frozen-codex-session' })) {}
  assert.equal(context.buildId, buildId);
});

function assertContinuousBlocks(chunks, expected) {
  const starts = chunks.filter(chunk => chunk.type === 'block-start');
  const ends = chunks.filter(chunk => chunk.type === 'block-end');
  assert.deepEqual(starts.map(chunk => chunk.index), expected.map(item => item[0]));
  assert.deepEqual(ends.map(chunk => [chunk.index, chunk.block.type, chunk.block.text]), expected);
  const active = new Set();
  for (const chunk of chunks) {
    if (chunk.type === 'block-start') active.add(chunk.index);
    if (chunk.type.endsWith('-delta')) assert.ok(active.has(chunk.index), 'delta cannot target a closed block');
    if (chunk.type === 'block-end') { assert.ok(active.has(chunk.index)); active.delete(chunk.index); }
  }
  assert.equal(active.size, 0);
}

test('Harness reasoning and final answer survive two tool continuations', async () => {
  const adapter = createDshRuntimeAdapter({
    localHandler: async () => async (_request, response) => {
      response.writeHead(200);
      for (const item of [
        { kind: 'assistant_reasoning', payload: { operation: 'append', text: '先搜索' } },
        { kind: 'assistant_text', payload: { operation: 'append', text: '正在搜索。' } },
        { kind: 'tool_call', payload: { callId: 'search', name: 'search' } },
        { kind: 'tool_result', payload: { callId: 'search', name: 'search' } },
        { kind: 'assistant_text', payload: { operation: 'append', text: '继续读取。' } },
        { kind: 'tool_call', payload: { callId: 'read', name: 'read' } },
        { kind: 'tool_result', payload: { callId: 'read', name: 'read' } },
        { kind: 'assistant_reasoning', payload: { operation: 'append', text: '已核验来源' } },
      ]) response.write(event(item));
      response.write(event({ kind: 'assistant_text', payload: { operation: 'append', text: '最终答案' } }));
      response.write(completed);
      response.end('data: [DONE]\n\n');
    },
  });
  const chunks = [];
  for await (const chunk of adapter.stream({ ...prompt, model: 'local:stream-agent' })) chunks.push(chunk);
  assertContinuousBlocks(chunks, [
    [0, 'reasoning', '先搜索'],
    [1, 'text', '正在搜索。'],
    [2, 'reasoning', '工具 search 正在调用。工具 search 已完成。'],
    [3, 'text', '继续读取。'],
    [4, 'reasoning', '工具 read 正在调用。工具 read 已完成。已核验来源'],
    [5, 'text', '最终答案'],
  ]);
});

test('Codex intermediate text does not suppress later tools, reasoning or final text', async () => {
  const adapter = createDshRuntimeAdapter({
    codexRuntime: { async *stream() {
      yield { type: 'reasoning', text: '计划' };
      yield { type: 'text', text: '处理中' };
      yield { type: 'tool', phase: 'started', name: 'search' };
      yield { type: 'tool', phase: 'completed', name: 'search' };
      yield { type: 'reasoning', text: '已核验' };
      yield { type: 'text', text: '最终回答' };
      yield { type: 'reasoning', text: '补充说明' };
    } },
  });
  const chunks = [];
  for await (const chunk of adapter.stream({ ...prompt, model: 'local:codex-agent', studioRuntime: 'codex' })) chunks.push(chunk);
  assertContinuousBlocks(chunks, [
    [0, 'reasoning', '计划'], [1, 'text', '处理中'],
    [2, 'reasoning', '工具 search 正在调用。工具 search 已完成。已核验'],
    [3, 'text', '最终回答'], [4, 'reasoning', '补充说明'],
  ]);
});

test('Codex Session tool cards do not become synthetic reasoning text', async () => {
  let sequence = 0;
  const surface = { nodes: [] };
  const events = [];
  const session = {
    id: '',
    header: { cwd: '/tmp/codex-session' },
    surface,
    append(type, data, options = {}) {
      const event = { type, data: structuredClone(data), seq: ++sequence, time: sequence, ...options };
      events.push(event);
      if (options.surfaceOp === 'append') surface.nodes.push(event.seq);
      else if (options.surfaceOp?.op === 'replace') {
        const index = surface.nodes.indexOf(options.surfaceOp.startSeq);
        if (index >= 0) surface.nodes.splice(index, 1, event.seq);
      }
      return event;
    },
  };
  const adapter = createDshRuntimeAdapter({
    codexRuntime: { async *stream() {
      yield { type: 'reasoning', text: '先检查工作区' };
      yield { type: 'text', text: '我开始执行命令。' };
      yield { type: 'tool', phase: 'started', id: 'cmd-1', name: 'codex/command', arguments: { command: 'printf hello', cwd: '/tmp/codex-session' } };
      yield { type: 'tool', phase: 'completed', id: 'cmd-1', name: 'codex/command', arguments: { command: 'printf hello', cwd: '/tmp/codex-session' }, result: { content: [{ type: 'text', text: 'hello' }], structuredContent: { status: 'completed', exitCode: 0 } } };
      yield { type: 'reasoning', text: '已核对输出' };
      yield { type: 'text', text: '命令执行完成。' };
    } },
  });
  const chunks = [];
  for await (const chunk of adapter.stream({ ...prompt, model: 'local:codex-session-agent', studioRuntime: 'codex', agent: { session } })) chunks.push(chunk);
  assertContinuousBlocks(chunks, [
    [0, 'reasoning', '先检查工作区'],
    [1, 'text', '我开始执行命令。'],
    [2, 'reasoning', '已核对输出'],
    [3, 'text', '命令执行完成。'],
  ]);
  const cards = events.filter(event => event.type === 'agentkit/codex-tool');
  assert.deepEqual(cards.map(event => event.data.phase), ['started', 'completed']);
  assert.equal(chunks.some(chunk => chunk.type === 'block-end' && /工具 codex\/command/.test(chunk.block.text)), false);
});

test('Codex completed text is persisted through the bound memory adapter', async () => {
  let written;
  const adapter = createDshRuntimeAdapter({
    codexResourceContext: async () => ({
      writeMemory: async text => { written = text; return { accepted: true }; },
    }),
    codexRuntime: { async *stream() { yield { type: 'text', text: '已记住你的偏好' }; } },
  });
  for await (const _chunk of adapter.stream({ ...prompt, model: 'local:codex-memory-agent', studioRuntime: 'codex', sessionId: 'memory-session' })) {}
  assert.equal(written, '已记住你的偏好');
});

test('managed approval runs lift the Codex thread policy and route App Server asks into the bridge', async t => {
  const bridge = createRuntimeBridge(); t.after(() => bridge.close());
  bridge.bindRoute('approval-session', { agentId: 'approval-agent', runtime: 'codex', local: true });
  bridge.bindRoute('plain-session', { agentId: 'approval-agent', runtime: 'codex', local: true });
  const published = [];
  const registry = createManagedApprovalRegistry({ ctx: { on: () => () => {} } });
  t.after(() => registry.dispose());
  const run = registry.begin({ runId: 'run-codex-1', sessionId: 'public-approval', nativeSessionId: 'approval-session',
    mode: 'ask', publish: item => published.push(item), publishDone: () => {} });
  assert.equal(run.policy, 'ask');
  const seen = [], outcomes = [];
  const codexRuntime = {
    async *stream(options) {
      seen.push(options);
      if (typeof options.requestApproval === 'function') {
        const pending = options.requestApproval({ toolName: 'codex/command', callId: 'item-cmd', reason: 'write file' });
        const item = published.at(-1);
        registry.resolve({ sessionId: 'public-approval', nativeSessionId: 'approval-session', runId: 'run-codex-1',
          interactionId: item.id, expectedRevision: 1, action: 'approve' });
        outcomes.push(await pending);
      }
      yield { type: 'text', text: '业务答复' };
    },
  };
  const adapter = createDshRuntimeAdapter({ bridge,
    codexResourceContext: async () => ({ systemPrompt: '', dynamicTools: [], toolHandler: async () => ({}) }),
    codexRuntime,
  });
  bridge.setAdapter(adapter);
  const owned = new WeakSet();
  const next = async function* () { yield { type: 'text', text: 'next' }; };
  const read = options => Array.fromAsync(routeDshRuntime(options, next, bridge, value => owned.has(value)));
  const turn = Object.freeze({ ...prompt, sessionId: 'approval-session' }); owned.add(turn);
  const chunks = await read(turn);
  assert.ok(chunks.some(chunk => chunk.type === 'block-end' && chunk.block.text === '业务答复'));
  assert.equal(seen[0].approvalPolicy, 'on-request');
  assert.equal(typeof seen[0].requestApproval, 'function');
  assert.deepEqual(outcomes, ['allowed-once']);
  assert.deepEqual(published.map(item => [item.type, item.name, item.call_id]),
    [['mcp_approval_request', 'codex/command', 'item-cmd']]);
  const plain = Object.freeze({ ...prompt, sessionId: 'plain-session' }); owned.add(plain);
  await read(plain);
  assert.equal(seen[1].approvalPolicy, undefined);
  assert.equal(seen[1].requestApproval, undefined);
});

test('a Native engine service owns model selection at the Studio entry point', async () => {
  const expectedModels = [];
  const adapter = createDshRuntimeAdapter({
    resolveCodexModel: () => assert.fail('the host must not resolve service model credentials'),
    nativeEngineRuntime: {
      usesService: true,
      async *stream(options) {
        assert.equal(options.modelProvider, undefined);
        assert.equal(options.sessionId, 'native-service-session');
        expectedModels.push(options.expectedServiceModel);
        yield { type: 'text', text: 'Harness service response' };
      },
    },
  });
  for (const provider of ['studio-gateway', HARNESS_SERVICE_MODEL_PROVIDER]) {
    const chunks = await Array.fromAsync(adapter.stream({ ...prompt, provider,
      model: 'local:native-agent', studioSelectedModel: 'wide', studioRuntime: 'native-engine', sessionId: 'native-service-session' }));
    assertContinuousBlocks(chunks, [[0, 'text', 'Harness service response']]);
  }
  assert.deepEqual(expectedModels, [undefined, 'wide']);
});

test('a managed Harness dispatches the explicit model and refuses unavailable selections', async () => {
  const seen = [];
  const model = 'selected-model';
  const adapter = createDshRuntimeAdapter({
    resolveHarnessModel: async (selection, effort) => selection.model === model ? {
      id: selection.provider, modelName: model, selectedReasoningEffort: effort === 'high' ? 'high' : undefined,
    } : undefined,
    nativeEngineRuntime: {
      usesService: true, managesWorkspace: () => true,
      async *stream(options) {
        seen.push(options.workspaceModelProfile);
        yield { type: 'text', text: 'Harness service response' };
      },
    },
  });
  const request = { ...prompt, provider: 'studio-custom', model: 'local:native-agent',
    studioSelectedModel: model, studioRuntime: 'native-engine', sessionId: 'native-managed-session' };
  const chunks = await Array.fromAsync(adapter.stream({ ...request, reasoningEffort: 'high' }));
  assertContinuousBlocks(chunks, [[0, 'text', 'Harness service response']]);
  await assert.rejects(Array.fromAsync(adapter.stream({ ...request, studioSelectedModel: 'removed-model' })),
    { code: 'STAR_HARNESS_MODEL_UNAVAILABLE' });
  await assert.rejects(Array.fromAsync(adapter.stream({ ...request, reasoningEffort: 'unknown' })),
    { code: 'STAR_HARNESS_REASONING_EFFORT_UNAVAILABLE' });
  assert.deepEqual(seen, [{ id: 'studio-custom', modelName: model, selectedReasoningEffort: 'high' }]);
});

test('an unbound workspace uses its own model even while a managed Harness is enabled', async t => {
  const bridge = createRuntimeBridge();
  t.after(() => bridge.close());
  const cwd = '/tmp/native-unbound-fixture';
  const sessionId = 'native-unbound-session';
  bridge.bindRoute(sessionId, { agentId: 'native-local', runtime: 'native-engine', local: true,
    agent: { session: { id: sessionId, header: { cwd } } } });
  const modelProvider = { baseUrl: 'http://127.0.0.1:1/v1' };
  const adapter = createDshRuntimeAdapter({ bridge,
    resolveCodexModel: async () => ({ model: 'local-model', modelProvider }),
    nativeEngineRuntime: { usesService: true, requiresServiceWorkspace: false,
      usesServiceFor: workspace => { assert.equal(workspace, cwd); return false; },
      async *stream(options) {
        assert.equal(options.model, 'local-model');
        assert.deepEqual(options.modelProvider, modelProvider);
        yield { type: 'text', text: 'Local Native response' };
      },
    },
  });
  const chunks = await Array.fromAsync(adapter.stream({ ...prompt, provider: 'studio-gateway', sessionId }));
  assertContinuousBlocks(chunks, [[0, 'text', 'Local Native response']]);
});

test('the Native adapter offers the last owned Harness event even after an error-only turn', async t => {
  const bridge = createRuntimeBridge(); t.after(() => bridge.close());
  const sessionId = 'interrupted-session', runId = 'studio-' + 'a'.repeat(32);
  const row = (seq, runId, kind, cursor) => ({ seq, type: 'agentkit/native-engine-event', ignorable: true,
    data: { runId, event: { kind, seq: cursor } } });
  const events = [
    row(10, runId, 'effect.prepared', 35),
    { seq: 11, type: 'turn/end', data: { reason: { kind: 'error' } } },
    row(12, 'studio-' + 'b'.repeat(32), 'effect.prepared', 8),
    { seq: 13, type: 'user/message' },
  ];
  const agent = { session: { id: sessionId, header: { cwd: '/tmp/native-resume-fixture' },
    snapshotEvents: () => events, isOwnSeq: seq => seq !== 12 } };
  bridge.bindRoute(sessionId, { agentId: 'native-resume', runtime: 'native-engine', local: true, agent });
  const observed = [];
  const adapter = createDshRuntimeAdapter({ bridge, nativeEngineRuntime: { usesService: true, async *stream(options) {
    observed.push(options.previousRun());
    yield { type: 'text', text: 'resumed' };
  } } });
  await Array.fromAsync(adapter.stream({ ...prompt, sessionId }));
  events.push(row(14, runId, 'run.terminal', 41));
  await Array.fromAsync(adapter.stream({ ...prompt, sessionId }));
  assert.deepEqual(observed, [{ runId, cursor: 35 }, null]);
});

test('Native body fragments enter the live Session presentation without contaminating the final reply', async t => {
  const bridge = createRuntimeBridge(); t.after(() => bridge.close());
  const stored = [], sessionId = 'body-preview-session';
  const requestId = 'a'.repeat(64), cursor = '00000000-0000-0000-0000-000000000000:5';
  const agent = { session: { id: sessionId, header: { cwd: '/tmp/native-body-fixture' },
    append: (type, data, options) => stored.push({ type, data, ...options }) } };
  bridge.bindRoute(sessionId, { agentId: 'native-preview', runtime: 'native-engine', local: true, agent });
  const adapter = createDshRuntimeAdapter({ bridge, nativeEngineRuntime: { usesService: true, async *stream() {
    yield { type: 'engine-event', runId: 'original', view: null, contextWindow: 128000,
      event: { schema: 'agentkit.engine-event/v1', seq: 1, kind: 'run.started', category: 'run' } };
    yield { type: 'engine-event', runId: 'original', view: null,
      event: { schema: 'agentkit.engine-event/v1', seq: 2, kind: 'effect.prepared', category: 'model', title: 'request', requestId } };
    yield { type: 'engine-text', runId: 'original', requestId, cursor, offset: 0, delta: 'draft' };
    yield { type: 'text', text: 'Only committed answer.' };
  } } });
  const chunks = await Array.fromAsync(adapter.stream({ ...prompt, sessionId }));
  assertContinuousBlocks(chunks, [[0, 'text', 'Only committed answer.']]);
  assert.equal(stored.find(entry => entry.data.event?.kind === 'run.started')?.data.contextWindow, 128000);
  assert.deepEqual(stored.find(event => event.type === 'agentkit/native-engine-text'), {
    type: 'agentkit/native-engine-text', ignorable: true,
    data: { runId: 'original', requestId, cursor, offset: 0, delta: 'draft' },
  });
});
