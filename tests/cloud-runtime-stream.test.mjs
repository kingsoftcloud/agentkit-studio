import test from 'node:test';
import assert from 'node:assert/strict';
import { bindDshAgentRoute, cloudFrames, createDshRuntimeAdapter } from '../src/providers/dsh-runtime.mjs';
import { CODEX_TOOL_EVENT } from '../src/providers/codex-tool-events.mjs';
import { createRuntimeResponsesStream } from '../src/runtime-responses-stream.mjs';
import { createAgentEngineClient } from '../src/server-client.mjs';

async function project(events, newline = '\n') {
  const data = events.map(event => `data: ${JSON.stringify(event)}${newline}${newline}`).join('');
  const body = new Response(data).body;
  const adapter = createDshRuntimeAdapter({ cloudClient: { streamAction: async () => ({ body }) } });
  const chunks = [];
  for await (const chunk of adapter.stream({ model: 'cloud:test', messages: [{ role: 'user', content: '检索' }] })) chunks.push(chunk);
  return chunks;
}

test('cloud message completion snapshots preserve interleaved text and reasoning exactly once', async () => {
  const frames = [];
  const stream = createRuntimeResponsesStream({ runId: 'run_interleaved' }, (_type, frame) => frames.push(frame));
  stream.start();
  for (const [index, type, text] of [[0, 'text-delta', '开始。'], [1, 'reasoning-delta', '检查'], [2, 'text-delta', '失败。']]) {
    stream.frame({ kind: 'assistant', value: { type: 'chunk', attemptId: 'one', chunk: { index, type, text } } });
  }
  stream.frame({ kind: 'assistant', value: { type: 'end', attemptId: 'one', outcome: { kind: 'committed', eventType: 'assistant/message' } } });
  stream.complete({ output: '开始。失败。' });
  const chunks = await project(frames);
  assert.equal(chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join(''), '开始。失败。');
  assert.deepEqual(chunks.filter(chunk => chunk.type === 'block-end').map(chunk => chunk.block), [
    { type: 'text', text: '开始。' }, { type: 'reasoning', text: '检查' }, { type: 'text', text: '失败。' },
  ]);
});

test('a detached untyped Responses text delta and its done snapshot display one answer', async () => {
  const text = '同一段云端回复';
  const item = { item_id: 'message-1', output_index: 0, content_index: 0 };
  const stream = [
    'event: response.output_text.delta\n\n',
    'data: ' + JSON.stringify({ ...item, delta: text }) + '\n\n',
    'data: ' + JSON.stringify({ ...item, type: 'response.output_text.done', text }) + '\n\n',
    'data: {"type":"response.completed"}\n\n',
  ].join('');
  const chunks = await Array.fromAsync(cloudFrames(new Response(stream).body));
  assert.equal(chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join(''), text);
  assert.deepEqual(chunks.filter(chunk => chunk.type === 'block-end').map(chunk => chunk.block), [{ type: 'text', text }]);
});

test('API-created managed agents persist remote tool cards through RunAgent', async () => {
  for (const runtime of ['codex', 'dsh-native']) {
    const frames = [];
    const writer = createRuntimeResponsesStream({ runId: 'run_managed_tools' }, (_type, event) => frames.push(event));
    writer.start();
    for (const [callId, phase] of [['lookup', 'completed'], ['read', 'failed'], ['pending', 'started']]) {
      const call = { callId, name: callId, arguments: JSON.stringify({ key: callId }) };
      const toolEvent = (type, data) => writer.frame({ kind: 'event', value: { type, data } });
      const content = [{ type: 'text', text: `${callId} result` }];
      if (runtime === 'codex') {
        toolEvent(CODEX_TOOL_EVENT, { ...call, phase: 'started' });
        if (phase !== 'started') toolEvent(CODEX_TOOL_EVENT, { ...call, phase, content });
      } else {
        toolEvent('tool/call', call);
        if (phase !== 'started') toolEvent('tool/result', { message: { source: { callId }, content, isError: phase === 'failed' } });
      }
    }
    writer.complete({ output: '云端回答' });
    const sessionId = `managed-tool-session-${runtime}`;
    const facts = [];
    const release = bindDshAgentRoute(sessionId, { agentId: 'ar-managed-tools', source: 'agentengine-managed-runtime', runtime,
      agent: { session: { append: (...args) => facts.push(args) } } });
    try {
      const adapter = createDshRuntimeAdapter({ cloudClient: { async streamAction(action, request) {
        assert.equal(action, 'RunAgent');
        assert.equal(request.SessionId, sessionId);
        return { body: new Response(frames.map(event => `data: ${JSON.stringify(event)}\n\n`).join('')).body };
      } }, cloudRuntime: () => assert.fail('API-managed route must use RunAgent') });
      const chunks = [];
      for await (const chunk of adapter.stream({ sessionId, messages: [{ role: 'user', content: '检索' }] })) chunks.push(chunk);
      assert.ok(facts.every(([type, , options]) => type === CODEX_TOOL_EVENT && options.ignorable === true && !options.surfaceOp));
      assert.deepEqual(facts.map(([, data]) => [data.name, data.phase]), [
        ['lookup', 'started'], ['lookup', 'completed'], ['read', 'started'], ['read', 'failed'], ['pending', 'started'], ['pending', 'failed'],
      ]);
      assert.equal(facts[1][1].callId, facts[0][1].callId);
      assert.equal(facts[1][1].arguments, '{"key":"lookup"}');
      assert.equal(facts[1][1].content[0].text, 'lookup result');
      assert.equal(facts[3][1].content[0].text, 'read result');
      assert.equal(facts[5][1].error.code, 'CLOUD_TOOL_OUTCOME_UNKNOWN');
      assert.equal(chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join(''), '云端回答');
      assert.equal(chunks.some(chunk => chunk.type === 'reasoning-delta' || chunk.blockType === 'tool-call'), false);
      assert.equal(chunks.at(-1).reason.kind, 'stop');
    } finally { release(); }
  }
});

test('managed KSXC distinguishes explicit credential, WPS and model denials from a generic 403', async () => {
  for (const [runtime, status, envelope, expectedCode, expectedMessage] of [
    ['ksxc', 200, { Message: 'KSXC_EXPLICIT_AUTH_REJECTED' }, 'KSXC_EXPLICIT_AUTH_REJECTED', /更新 Agent 的 KSXC 认证/],
    ['ksxc', 403, { ReasonCode: 'KSXC_ENTERPRISE_CONNECTION_REQUIRED' }, 'KSXC_CONNECTION_REQUIRED', /绑定 WPS/],
    ['ksxc', 403, { Error: { Code: 'KSXC_MODEL_FORBIDDEN', Message: 'untrusted upstream text' } }, 'KSXC_MODEL_FORBIDDEN', /无权使用此 KSXC 模型/],
    ['ksxc', 200, { Message: 'KSXC_CALLER_IDENTITY_REQUIRED' }, 'KSXC_CALLER_IDENTITY_REQUIRED', /个人子账号凭证/],
    ['ksxc', 403, { Message: '无权执行该操作' }, null],
    ['ksxc', 200, { Message: 'Bad upstream: KSXC_EXPLICIT_AUTH_REJECTED' }, null],
    ['codex', 403, { Message: '无权执行该操作' }, null],
  ]) {
    const actions = [];
    const client = createAgentEngineClient({
      configuration: { resolve: async () => ({ values: { cloudServerUrl: 'http://127.0.0.1:8789' } }) },
      fetchImpl: async url => {
        const action = url.pathname.split('/').at(-1);
        actions.push(action);
        return Response.json({ Code: 403, RequestId: 'run-req', Data: null, ...envelope }, { status });
      },
    });
    const sessionId = 'managed-rebind-session';
    const release = bindDshAgentRoute(sessionId, { agentId: 'ar-managed-rebind', source: 'agentengine-managed-runtime', runtime,
      agent: { spec: { bindings: { plugins: [] } } } });
    try {
      const adapter = createDshRuntimeAdapter({ cloudClient: client });
      const turn = async () => {
        const chunks = [];
        for await (const chunk of adapter.stream({ sessionId, messages: [{ role: 'user', content: '你好' }] })) chunks.push(chunk);
        return chunks;
      };
      if (expectedCode) {
        const [chunk] = await turn();
        assert.equal(chunk.type, 'finish');
        assert.equal(chunk.reason.kind, 'error');
        assert.equal(chunk.reason.failure.code, expectedCode);
        assert.match(chunk.reason.failure.message, expectedMessage);
      } else {
        await assert.rejects(turn, { code: 'SERVER_ACTION_FAILED', status: 403, requestId: 'run-req' });
      }
      assert.deepEqual(actions, ['RunAgent']);
    } finally { release(); }
  }
});

test('managed KSXC renders a typed stream rejection without echoing the upstream error', async () => {
  const sessionId = 'managed-explicit-rejection';
  const release = bindDshAgentRoute(sessionId, { agentId: 'ar-ksxc', runtime: 'ksxc', source: 'agentengine-managed-runtime' });
  try {
    const event = { type: 'response.failed', response: { error: { code: 'KSXC_EXPLICIT_AUTH_REJECTED', message: 'untrusted upstream text' } } };
    const adapter = createDshRuntimeAdapter({ cloudClient: { streamAction: async () => ({
      body: new Response(`data: ${JSON.stringify(event)}\n\n`).body,
    }) } });
    const [chunk] = await Array.fromAsync(adapter.stream({ sessionId, messages: [{ role: 'user', content: '你好' }] }));
    assert.equal(chunk.reason.failure.code, 'KSXC_EXPLICIT_AUTH_REJECTED');
    assert.match(chunk.reason.failure.message, /更新 Agent 的 KSXC 认证/);
    assert.doesNotMatch(chunk.reason.failure.message, /untrusted upstream text/);
  } finally { release(); }
});

test('closing a KSXC stream early cancels exactly the invocation Studio sent', async () => {
  for (const abortBeforeClose of [false, true]) {
    const sessionId = `cancel-before-completion-${abortBeforeClose}`;
    const release = bindDshAgentRoute(sessionId, { agentId: 'ar-ksxc', runtime: 'ksxc', source: 'agentengine-managed-runtime' });
    const controller = new AbortController();
    const actions = [];
    let request;
    try {
      const adapter = createDshRuntimeAdapter({ cloudClient: {
        async streamAction(action, body) {
          assert.equal(action, 'RunAgent');
          request = body;
          return { body: new Response('data: {"type":"response.output_text.delta","delta":"partial"}\n\n').body };
        },
        async action(name, body, { signal }) {
          assert.equal(signal.aborted, false);
          actions.push([name, body]);
        },
      } });
      const chunks = adapter.stream({ sessionId, signal: controller.signal, messages: [{ role: 'user', content: '继续' }] });
      await chunks.next();
      if (abortBeforeClose) controller.abort();
      await chunks.return();
      assert.match(request.InvocationId, /^[0-9a-f-]{36}$/);
      assert.deepEqual(actions, [['CancelRun', { AgentId: 'ar-ksxc', SessionId: sessionId, InvocationId: request.InvocationId }]]);
    } finally { release(); }
  }
});

test('closing a KSXC stream after the terminal event does not cancel the completed run', async () => {
  const sessionId = 'settled-ksxc-iteration';
  const release = bindDshAgentRoute(sessionId, { agentId: 'ar-ksxc', runtime: 'ksxc', source: 'agentengine-managed-runtime' });
  let cancellations = 0;
  try {
    const adapter = createDshRuntimeAdapter({ cloudClient: {
      streamAction: async () => ({ body: new Response('data: {"type":"response.completed"}\n\n').body }),
      action: async () => { cancellations += 1; },
    } });
    const chunks = adapter.stream({ sessionId, messages: [{ role: 'user', content: '你好' }] });
    assert.equal((await chunks.next()).value.type, 'finish');
    await chunks.return();
    assert.equal(cancellations, 0);
  } finally { release(); }
});

test('identical text in different cloud content parts is not deduplicated', async () => {
  const chunks = await project([
    { type: 'response.output_text.delta', item_id: 'one', content_index: 0, delta: '相同' },
    { type: 'response.output_text.delta', item_id: 'one', content_index: 1, delta: '相同' },
    { type: 'response.output_text.done', item_id: 'one', content_index: 0, text: '相同' },
    { type: 'response.output_text.done', item_id: 'one', content_index: 1, text: '相同' },
    { type: 'response.output_text.done', item_id: 'one', content_index: 1, text: '相同' },
    { type: 'response.completed' },
  ]);
  assert.equal(chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join(''), '相同相同');
  assert.deepEqual(chunks.filter(chunk => chunk.type === 'block-end').map(chunk => chunk.block.text), ['相同', '相同']);
});

test('cloud completion without text preserves streamed content and late corrections cannot rewrite another item', async () => {
  const chunks = await project([
    { type: 'response.output_text.delta', item_id: 'one', delta: '保留' },
    { type: 'response.output_text.done', item_id: 'one' }, { type: 'response.completed' },
  ]);
  assert.equal(chunks.find(chunk => chunk.type === 'block-end').block.text, '保留');
  for (const text of ['更正', '先前补充']) await assert.rejects(() => project([
    { type: 'response.output_text.delta', item_id: 'one', delta: '先前' },
    { type: 'response.output_text.delta', item_id: 'two', delta: '当前' },
    { type: 'response.output_text.done', item_id: 'one', text },
    { type: 'response.completed' },
  ]), { code: 'CLOUD_STREAM_ITEM_CHANGED' });
});

test('cloud replacement snapshots do not duplicate streamed answers', async () => {
  const chunks = await project([
    { type: 'response.output_text.delta', item_id: 'one', delta: '你好' },
    { type: 'response.output_text.delta', item_id: 'one', delta: '世界' },
    { type: 'response.output_text.delta', item_id: 'one', delta: '你好世界', replace: true },
    { type: 'response.output_text.done', item_id: 'one', text: '你好世界' },
    { type: 'response.completed', output_text: '你好世界' },
  ]);
  assert.equal(chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join(''), '你好世界');
  assert.equal(chunks.find(chunk => chunk.type === 'block-end').block.text, '你好世界');
});

test('cloud CRLF frames preserve text and complete the native turn', async () => {
  const chunks = await project([
    { type: 'response.output_text.delta', delta: '实际回答' },
    { type: 'response.output_text.done', text: '实际回答' },
    { type: 'response.completed' },
  ], '\r\n');
  assert.equal(chunks.at(-1).type, 'finish');
  assert.equal(chunks.find(chunk => chunk.type === 'block-end').block.text, '实际回答');
});

test('cloud SSE event names complete a response when the payload omits type', async () => {
  const data = [
    'event: response.output_text.delta\ndata: {"delta":"事件回答"}',
    'event: response.output_text.done\ndata: {"text":"事件回答"}',
    'event: response.completed\ndata: {"output_text":"事件回答"}',
  ].join('\n\n') + '\n\n';
  const adapter = createDshRuntimeAdapter({ cloudClient: {
    streamAction: async () => ({ body: new Response(data).body }),
  } });
  const chunks = [];
  for await (const chunk of adapter.stream({ model: 'cloud:test', messages: [{ role: 'user', content: '检索' }] })) chunks.push(chunk);
  assert.equal(chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join(''), '事件回答');
  assert.equal(chunks.at(-1).type, 'finish');
});

test('cloud bridge sends the human prompt rather than a trailing DSH runtime context', async () => {
  let sent;
  const adapter = createDshRuntimeAdapter({ cloudClient: {
    streamAction: async (_action, payload) => {
      sent = payload;
      return { body: new Response('data: {"type":"response.completed"}\n\n').body };
    },
  } });
  for await (const _chunk of adapter.stream({ model: 'cloud:test', messages: [
    { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '金山云 AgentEngine' }] },
    { role: 'user', source: { kind: 'runtime-context' }, content: [{ type: 'text', text: 'Current runtime context. 文件沙箱与权限。' }] },
  ] })) {}
  assert.deepEqual(sent.Messages, [{ role: 'user', content: '金山云 AgentEngine' }]);
});

test('managed cloud resources stay remote for the current user turn, even with history', async () => {
  for (const runtime of ['dsh-native', 'codex', 'ksxc']) {
    const sessionId = `managed-${runtime}-resource-session`;
    const agentId = `ar-managed-${runtime}-resources`;
    const plugins = ['knowledge-base', 'memory-instance', 'skill-space'].map(kind => ({
      config: { binding: { resource: { kind, id: kind } } },
    }));
    const agent = { spec: { bindings: { plugins } } };
    const release = bindDshAgentRoute(sessionId, { agentId, agent, source: 'agentengine-managed-runtime', runtime });
    try {
      const adapter = createDshRuntimeAdapter({
        cloudClient: {
          async streamAction(action, payload) {
            assert.equal(action, 'RunAgent');
            assert.deepEqual(payload.Messages, [{ role: 'user', content: '仅回复验收标记。' }]);
            return { body: new Response('data: {"type":"response.completed"}\n\n').body };
          },
        },
      });
      const chunks = await Array.fromAsync(adapter.stream({ sessionId, messages: [
        { role: 'user', content: '上一轮' }, { role: 'assistant', content: '已处理' },
        { role: 'user', content: '仅回复验收标记。' },
      ] }));
      assert.equal(chunks.at(-1).reason.kind, 'stop');
    } finally { release(); }
  }
});

test('lightweight cloud presets respect a managed Codex Skill Space discovered by GetAgent', async () => {
  const sent = [];
  const adapter = createDshRuntimeAdapter({ cloudClient: {
    async getAgent() {
      return { managedRuntime: true, spec: { runtime: { type: 'codex' },
        bindings: { plugins: [{ config: { binding: { resource: { kind: 'skill-space', id: 'space' } } } }] } } };
    },
    async streamAction(action, payload) {
      sent.push(payload.Messages);
      return { body: new Response('data: {"type":"response.completed"}\n\n').body };
    },
  }, resourceAdapter: { loadSkill: async () => ({ name: 'skill', content: 'local instruction' }) } });
  await Array.fromAsync(adapter.stream({ model: 'cloud:managed-codex', messages: [{ role: 'user', content: '你好' }] }));
  assert.deepEqual(sent, [[{ role: 'user', content: '你好' }]]);
});

test('cloud platform memory writes after a completed RunAgent turn', async () => {
  let written;
  const adapter = createDshRuntimeAdapter({
    cloudClient: {
      streamAction: async () => ({ body: new Response([
        'data: {"type":"response.output_text.delta","delta":"云端回答"}',
        'data: {"type":"response.output_text.done","text":"云端回答"}',
        'data: {"type":"response.completed"}',
      ].join('\n\n') + '\n\n').body }),
    },
    resourceAdapter: {
      searchMemory: async () => [],
      writeMemory: async (_id, _userId, messages) => { written = messages; return { accepted: true }; },
    },
  });
  const agent = {
    metadata: { id: 'cloud-memory-agent', local: false },
    spec: {
      memory: { enabled: true, write: { mode: 'candidate' } },
      bindings: { plugins: [{ config: { binding: { resource: { kind: 'memory-instance', id: 'memory-1' } } } }] },
    },
  };
  for await (const _chunk of adapter.stream({
    model: 'cloud:cloud-memory-agent', sessionId: 'cloud-memory-session',
    messages: [{ role: 'user', content: '请记住我喜欢简洁回答' }], agent,
  })) {}
  assert.deepEqual(written?.map(item => item.content), ['请记住我喜欢简洁回答', '云端回答']);
});

test('cloud platform memory binding writes without a local memory projection', async () => {
  let written;
  const adapter = createDshRuntimeAdapter({
    cloudClient: {
      streamAction: async () => ({ body: new Response([
        'data: {"type":"response.output_text.delta","delta":"已记住"}',
        'data: {"type":"response.completed"}',
      ].join('\n\n') + '\n\n').body }),
    },
    resourceAdapter: {
      searchMemory: async () => [],
      writeMemory: async (_id, _userId, messages) => { written = messages; return { accepted: true }; },
    },
  });
  const agent = {
    metadata: { id: 'cloud-memory-agent-no-local-projection', local: false },
    spec: {
      bindings: { plugins: [{ config: { binding: { resource: { kind: 'memory-instance', id: 'memory-2' } } } }] },
    },
  };
  for await (const _chunk of adapter.stream({
    model: 'cloud:cloud-memory-agent-no-local-projection', sessionId: 'cloud-memory-session-2',
    messages: [{ role: 'user', content: '请记住我喜欢简洁回答' }], agent,
  })) {}
  assert.deepEqual(written?.map(item => item.content), ['请记住我喜欢简洁回答', '已记住']);
});

test('a completed cloud turn stops reading immediately and cannot replay trailing frames', async () => {
  const events = [
    { type: 'response.output_text.delta', delta: '最终答复' },
    { type: 'response.completed', response: { id: 'first' } },
    { type: 'response.output_text.delta', delta: '最终答复' },
    { type: 'response.completed', response: { id: 'second' } },
  ];
  const observed = [];
  const body = new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('')).body;
  const frames = await Array.fromAsync(cloudFrames(body, undefined, { onEvent(event) { observed.push(event.type); } }));
  assert.equal(frames.filter(frame => frame.type === 'text-delta').map(frame => frame.text).join(''), '最终答复');
  assert.deepEqual(observed, ['response.output_text.delta', 'response.completed']);
});

test('a replayed numbered delta appears once without collapsing two intentional equal chunks', async () => {
  const text = { type: 'response.output_text.delta', item_id: 'one', content_index: 0, delta: '好' };
  const events = [4, 5, 4, 5].map(sequence_number => ({ ...text, sequence_number }));
  const chunks = await project([...events, { type: 'response.output_text.done', item_id: 'one', text: '好好' },
    { type: 'response.completed' }]);
  assert.equal(chunks.filter(frame => frame.type === 'text-delta').map(frame => frame.text).join(''), '好好');
  await assert.rejects(() => project([events[0], { ...events[0], delta: '变更' }, { type: 'response.completed' }]),
    { code: 'CLOUD_STREAM_ITEM_CHANGED' });
});

test('output index and item id can identify the same part across a reconnect', async () => {
  for (const first of [{ output_index: 0 }, { item_id: 'one' }]) {
    const chunks = await project([
      { type: 'response.output_text.delta', ...first, delta: '第一段' },
      { type: 'response.output_text.done', output_index: 0, item_id: 'one', text: '第一段' },
      { type: 'response.output_text.done', output_index: 0, text: '第一段' },
      { type: 'response.output_text.done', item_id: 'one', text: '第一段' },
      { type: 'response.completed' },
    ]);
    assert.deepEqual(chunks.filter(chunk => chunk.type === 'block-end').map(chunk => chunk.block.text), ['第一段']);
  }
});

test('a snapshot-only legacy completion restores one answer without echoing prior deltas', async () => {
  const terminal = { type: 'response.completed', response: { output_text: '最终内容' } };
  for (const events of [[terminal], [{ type: 'response.output_text.delta', delta: '最终内容' }, terminal]]) {
    const chunks = await project(events);
    assert.equal(chunks.filter(frame => frame.type === 'text-delta').map(frame => frame.text).join(''), '最终内容');
  }
});

test('managed cloud stream enforces explicit ownership even without a trace observer', async () => {
  const sessionId = 'session-a', agentId = 'ar-managed-a';
  const release = bindDshAgentRoute(sessionId, { agentId, runtime: 'ksxc', source: 'agentengine-managed-runtime' });
  try {
    for (const conflicting of [
      { type: 'response.created', response: { session_id: 'session-b' } },
      { type: 'response.created', response: { session_id: sessionId, metadata: { agentengine: { invocation_id: 'previous' } } } },
      { type: 'response.output_text.delta', metadata: { agentengine: { invocation_id: 'previous' } }, delta: 'other' },
      { type: 'response.in_progress', response: { id: 'resp-b', session_id: sessionId } },
      { type: 'response.output_text.delta', response_id: 'resp-b', delta: 'other' },
      { type: 'response.output_text.delta', session_id: 'session-b', delta: 'other' },
      { type: 'response.completed', response: { id: 'resp-a', metadata: { agentkit: { agentId: 'ar-managed-b' } } } },
    ]) {
      const events = [{ type: 'response.created', response: { id: 'resp-a', session_id: sessionId } },
        conflicting, { type: 'response.completed' }];
      const adapter = createDshRuntimeAdapter({ cloudClient: { streamAction: async () =>
        new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('')) } });
      const seen = [];
      await assert.rejects(async () => {
        for await (const chunk of adapter.stream({ sessionId, messages: [{ role: 'user', content: '继续' }] })) seen.push(chunk);
      }, { code: 'CLOUD_CHAT_ROUTE_UNAVAILABLE' });
      assert.deepEqual(seen, []);
    }
  } finally { release(); }
});

test('cloudFrames emits a text delta before a delayed response.completed arrives', async () => {
  let releaseCompletion;
  const gate = new Promise(resolve => { releaseCompletion = resolve; });
  let notifyFirstText;
  const firstText = new Promise(resolve => { notifyFirstText = resolve; });
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    async start(controller) {
      controller.enqueue(encoder.encode('data: ' + JSON.stringify({ type: 'response.output_text.delta', item_id: 'msg-1', output_index: 0, content_index: 0, delta: '第一段' }) + '\n\n'));
      await gate;
      controller.enqueue(encoder.encode('data: ' + JSON.stringify({ type: 'response.completed' }) + '\n\n'));
      controller.close();
    },
  });
  const frames = [];
  const consuming = (async () => {
    for await (const frame of cloudFrames(body)) {
      frames.push(frame);
      if (frame.type === 'text-delta' && frame.text === '第一段') notifyFirstText(frame.text);
    }
  })();
  let timer;
  try {
    const first = await Promise.race([
      firstText,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('text-delta waited for response.completed')), 1000); }),
    ]);
    assert.equal(first, '第一段');
    assert.equal(frames.some(frame => frame.type === 'finish'), false);
  } finally {
    clearTimeout(timer);
    releaseCompletion();
    await consuming;
  }
  assert.equal(frames.filter(frame => frame.type === 'text-delta').map(frame => frame.text).join(''), '第一段');
});
