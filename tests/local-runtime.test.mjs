import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createModelService } from '../src/model-service.mjs';
import { createLocalConversationHandler, prepareLocalResourceContext, writeBoundMemory } from '../src/local-runtime.mjs';

test('memory context explains Host persistence and does not promise writes in read-only mode', async () => {
  const memory = { config: { binding: { resource: { kind: 'memory-instance', id: 'memory-1' } } } };
  const resourceAdapter = { searchMemory: async () => [{ content: 'known fact' }] };
  const prepare = mode => prepareLocalResourceContext({ record: { spec: { memory: { enabled: true, write: { mode } }, bindings: { plugins: [memory] } } }, input: '请记住验收标记', resourceAdapter, resourceMode: 'context-only' });
  const writable = await prepare('candidate');
  assert.match(writable.resourceContext, /Host.*完成后.*记忆库/);
  assert.match(writable.resourceContext, /不能.*仅.*当前会话/);
  assert.match(writable.resourceContext, /不能.*已保存/);
  const readOnly = await prepare('off');
  assert.equal(readOnly.memoryWrite, false);
  assert.match(readOnly.resourceContext, /本轮不会写入/);
});

function responseSink() {
  return { headersSent: false, writableEnded: false, chunks: [], writeHead(status, headers) { this.status = status; this.headers = headers; this.headersSent = true; }, write(chunk) { this.chunks.push(String(chunk)); }, end(chunk = '') { if (chunk) this.chunks.push(String(chunk)); this.writableEnded = true; } };
}

test('a DSH Team template role runs from its frozen runtime record without an AgentStore row', async () => {
  const requests = [];
  const handler = createLocalConversationHandler({
    agentStore: async () => ({ get: async () => assert.fail('template Team roles must not read AgentStore') }),
    modelService: { profile: async id => ({ id, modelName: 'team-model', baseUrl: 'https://model.test/v1', apiKey: 'test' }) },
    fetchImpl: async (_url, init) => {
      requests.push(JSON.parse(init.body));
      return new Response('data: {"choices":[{"delta":{"content":"team reply"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    },
  });
  const response = responseSink();
  await handler(Readable.from([JSON.stringify({
    agentId: 'team-role-0123456789abcdef01234567',
    input: 'run the Team role',
  })]), response, {
    runtimeRecord: {
      metadata: { id: 'team-role-0123456789abcdef01234567', name: 'Team reviewer', local: true },
      spec: { instructions: { system: 'review blueprint' }, bindings: { modelProfileId: 'team-model' } },
    },
  });
  assert.equal(response.status, 200);
  assert.equal(requests[0].model, 'team-model');
  assert.match(response.chunks.join(''), /team reply/);
});

test('a DeepSeek Anthropic profile uses the versioned Messages endpoint', async () => {
  const requests = [];
  const handler = createLocalConversationHandler({
    agentStore: async () => ({ get: async () => ({ spec: { instructions: {} } }) }),
    modelService: { profile: async () => ({ modelName: 'deepseek-chat', baseUrl: 'https://api.deepseek.com/anthropic', protocol: 'anthropic-messages', apiKey: 'secret' }) },
    fetchImpl: async (url, init) => {
      requests.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      return new Response([
        'data: {"type":"message_start","message":{"usage":{"input_tokens":1}}}',
        'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}',
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}',
        'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1}}',
        'data: {"type":"message_stop"}',
        'data: [DONE]', '',
      ].join('\n\n'), { headers: { 'content-type': 'text/event-stream' } });
    },
  });
  const response = responseSink();
  await handler(Readable.from([JSON.stringify({ agentId: 'anthropic', input: 'hello' })]), response);
  assert.equal(response.status, 200);
  assert.equal(requests[0].url, 'https://api.deepseek.com/anthropic/v1/messages');
  assert.equal(requests[0].headers['x-api-key'], 'secret');
  assert.equal(requests[0].headers['anthropic-version'], '2023-06-01');
  assert.equal(requests[0].body.messages[0].content[0].text, 'hello');
  assert.match(response.chunks.join(''), /ok/);
});

test('single-model Host bridge retains DSH tool-mode and deliverable guidance in the assembled system prompt', async () => {
  let messages;
  const handler = createLocalConversationHandler({
    agentStore: async () => ({ get: async () => ({ spec: { instructions: { system: 'archived persona' } } }) }),
    modelService: { profile: async () => ({ baseUrl: 'http://model.test/v1', apiKey: 'test' }) },
    fetchImpl: async (_url, init) => {
      messages = JSON.parse(init.body).messages;
      return new Response('data: {"choices":[{"delta":{"content":"done"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    },
  });
  const assembled = 'Official DSH persona. Only run_code is directly callable. Use tools.present to deliver existing files.';
  const history = [{ role: 'user', content: 'earlier turn' }];
  for (let i = 0; i < 12; i++) history.push({ role: 'assistant', content: null, tool_calls: [{ id: `call-${i}`, type: 'function', function: { name: 'run_code', arguments: '{}' } }] }, { role: 'tool', tool_call_id: `call-${i}`, content: i === 0 ? 'x'.repeat(17000) : 'result' });
  await handler(Readable.from([JSON.stringify({ agentId: 'test', input: 'deliver', nativeTools: true, systemPrompt: assembled, history })]), responseSink());
  assert.equal(messages[0].content, assembled);
  assert.equal(messages[1].content, 'earlier turn');
  assert.equal(messages[3].content.length, 17000);
  assert.equal(messages.length, history.length + 2);
});

test('a local draft follows a catalog model selected on its bound gateway; frozen builds and other gateways remain restricted', async () => {
  const requests = [];
  const record = { metadata: { local: true }, spec: { bindings: { modelProfileId: 'legacy-text-model' } } };
  const profile = { id: 'default', connectionId: 'default', modelName: 'legacy-text-model', baseUrl: 'https://model.test/v1', apiKey: 'test' };
  const handler = createLocalConversationHandler({
    agentStore: async () => ({ getRevision: async () => record }), buildStore: { resolve: async () => record },
    modelService: { profile: async () => profile, catalog: async () => ({ items: [{ id: 'vision-model', input: ['text', 'image'] }] }) },
    fetchImpl: async (_url, init) => { requests.push(JSON.parse(init.body)); return new Response('data: {"choices":[{"delta":{"content":"image answer"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'); },
  });
  const payload = { agentId: 'draft', agentRevision: 1, nativeTools: true, input: '',
    content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AQID' } }],
    modelSelection: { provider: 'agentkit-studio-default', model: 'vision-model' } };
  const accepted = responseSink(); await handler(Readable.from([JSON.stringify(payload)]), accepted);
  assert.equal(accepted.status, 200); assert.equal(requests[0].model, 'vision-model');
  for (const deniedPayload of [
    { ...payload, buildId: 'build_11111111111111111111' },
    { ...payload, modelSelection: { provider: 'unbound-provider', model: 'vision-model' } },
    { ...payload, modelSelection: { provider: 'agentkit-studio-default', model: 'not-in-catalog' } },
  ]) {
    const denied = responseSink(); await handler(Readable.from([JSON.stringify(deniedPayload)]), denied);
    assert.equal(denied.status, 409);
  }
  assert.equal(requests.length, 1);
});

test('a draft can explicitly select a remaining bound route without substituting an unavailable one', async () => {
  const requests = [], lookups = [];
  const record = { metadata: { id: 'draft', local: true },
    spec: { bindings: { modelProfileId: 'removed', modelProfileIds: ['removed', 'kept'] } } };
  let code = 'MODEL_NOT_FOUND';
  const handler = createLocalConversationHandler({
    agentStore: async () => ({ getRevision: async () => record }), buildStore: { resolve: async () => record },
    modelService: {
      profile: async id => {
        if (id !== 'kept') throw Object.assign(new Error('missing'), { code });
        return { id, connectionId: id, modelName: 'primary', baseUrl: 'https://kept.test/v1', apiKey: 'test' };
      },
      catalog: async id => { lookups.push(id); return { items: [{ id: 'alternate' }] }; },
    },
    fetchImpl: async (url, init) => {
      requests.push([new URL(url).hostname, JSON.parse(init.body).model]);
      return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    },
  });
  const selection = { provider: 'agentkit-studio-kept', model: 'primary' };
  async function check(changes = {}, options) {
    const body = { agentId: 'draft', agentRevision: 2, nativeTools: true, modelSelection: selection, input: 'hello', ...changes };
    const response = responseSink();
    await handler(Readable.from([JSON.stringify(body)]), response, options);
    return response.status;
  }
  assert.equal(await check(), 200);
  assert.equal(await check({ modelSelection: { ...selection, model: 'alternate' } }), 200);
  assert.equal(await check({ modelSelection: undefined }), 409);
  assert.equal(await check({ modelSelection: { ...selection, provider: 'agentkit-studio-other' } }), 409);
  assert.equal(await check({ buildId: 'build_11111111111111111111' }), 409);
  assert.equal(await check({}, { runtimeRecord: record }), 409);
  code = 'MODEL_CREDENTIAL_MISSING';
  assert.equal(await check(), 409);
  assert.deepEqual(lookups, ['kept']);
  assert.deepEqual(requests, [['kept.test', 'primary'], ['kept.test', 'alternate']]);
});

test('a DSH draft accepts two bindings for the same profile but rejects ambiguous routes', async () => {
  const profile = { id: 'default', provider: 'ksyun', connectionId: 'primary', modelName: 'model-a',
    baseUrl: 'https://model.test/v1', apiKey: 'first', default: true };
  const requests = [];
  const profiles = [profile, { ...profile, id: 'another', default: false, apiKey: 'other' }];
  const modelService = createModelService({ configuration: { resolve: async () => ({ values: { modelProfiles: profiles } }) },
    credentials: { resolve: async () => null } });
  const ask = async (second, buildId) => {
    const record = { metadata: { local: true }, spec: { bindings: { modelProfileId: 'default', modelProfileIds: ['default', second] } } };
    const handler = createLocalConversationHandler({
      agentStore: async () => ({ getRevision: async () => record }), buildStore: { resolve: async () => record }, modelService,
      fetchImpl: async (_url, init) => {
        requests.push({ model: JSON.parse(init.body).model, auth: init.headers.Authorization });
        return new Response('data: {"choices":[{"delta":{"content":"answer"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
      },
    });
    const response = responseSink();
    const payload = { agentId: 'draft', agentRevision: 1, buildId, nativeTools: true, input: 'hello',
      modelSelection: { provider: 'agentkit-studio-primary', model: profile.modelName } };
    await handler(Readable.from([JSON.stringify(payload)]), response);
    return response;
  };
  const alias = await ask('model-a');
  assert.equal(alias.status, 200, alias.chunks.join(''));
  assert.deepEqual(requests, [{ model: 'model-a', auth: 'Bearer first' }]);
  for (const denied of [await ask('another'), await ask('model-a', 'build_11111111111111111111')]) {
    assert.equal(denied.status, 409);
    assert.match(denied.chunks.join(''), /BOUND_MODEL_SELECTION_UNAVAILABLE/);
  }
  assert.equal(requests.length, 1);
});

test('native model selection reaches the actual frozen gateway and rejects an unbound route', async () => {
  const profiles = [
    { id: 'first', provider: 'openai-compatible', modelName: 'model-a', baseUrl: 'http://first.test/v1', apiKey: 'key-a' },
    { id: 'second', connectionId: 'second', provider: 'openai-compatible', modelName: 'model-b', baseUrl: 'http://second.test/v1', apiKey: 'key-b' },
  ];
  const record = { metadata: { local: true }, spec: { bindings: { modelProfileId: 'first', modelProfileIds: ['first', 'second'] } } };
  const requests = [];
  const handler = createLocalConversationHandler({ buildStore: { resolve: async () => record },
    modelService: { profile: async id => profiles.find(p => p.id === id) },
    fetchImpl: async (url, init) => { requests.push({ url, model: JSON.parse(init.body).model, auth: init.headers.Authorization });
      return new Response('data: {"choices":[{"delta":{"content":"answer"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'); },
  });
  const payload = { agentId: 'frozen', buildId: 'build_11111111111111111111', input: 'question', nativeTools: true,
    modelSelection: { provider: 'agentkit-studio-second', model: 'model-b' } };
  const response = responseSink(); await handler(Readable.from([JSON.stringify(payload)]), response);
  assert.equal(response.status, 200);
  assert.equal(requests[0].url, 'http://second.test/v1/chat/completions');
  assert.equal(requests[0].model, 'model-b');
  assert.equal(requests[0].auth, 'Bearer key-b');
  const denied = responseSink(); await handler(Readable.from([JSON.stringify({ ...payload, modelSelection: { provider: 'unbound', model: 'model-b' } })]), denied);
  assert.equal(denied.status, 409); assert.equal(requests.length, 1);
});

test('a revision-bound request uses the archived prompt and model instead of the edited Agent', async () => {
  const response=responseSink();
  const handler=createLocalConversationHandler({
    agentStore:async()=>({get:async()=>{throw new Error('latest Agent must not be read');},getRevision:async(_id,revision)=>{assert.equal(revision,1);return {metadata:{name:'Original'},spec:{instructions:{system:'original persona'},bindings:{modelProfileId:'old-model'}}};}}),
    modelService:{profile:async id=>{assert.equal(id,'old-model');return {baseUrl:'http://model.test/v1',apiKey:'test',modelName:id};}},
    fetchImpl:async(_url,init)=>{assert.equal(JSON.parse(init.body).messages[0].content,'original persona');return new Response('data: {"choices":[{"delta":{"content":"original"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');},
  });
  await handler(Readable.from([JSON.stringify({agentId:'ar-local-aaaaaaaaaaaaaaaa',agentRevision:1,input:'身份'})]),response);
  assert.equal(response.status,200);
});

for (const kind of ['mcp', 'builtin']) test(`single-model Host bridge refuses ${kind} execution without running a private loop`, async () => {
  const response = responseSink(), traces = [];
  let requests = 0, effects = 0;
  const name = kind === 'mcp' ? 'search' : 'component_status';
  const handler = createLocalConversationHandler({
    agentStore: async () => ({ get: async () => ({ spec: { bindings: kind === 'mcp' ? { mcpServers: ['mcp-1'] } : { tools: [name] } } }) }),
    modelService: { profile: async () => ({ baseUrl: 'http://model.test/v1', apiKey: 'synthetic', modelName: 'fixture' }) },
    resourceAdapter: { listMcpTools: async () => kind === 'mcp' ? [{ name }] : [], callMcpTool: async () => { effects++; } },
    observability: { syncTrace: async trace => traces.push(trace) },
    fetchImpl: async () => { requests++; return new Response('data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'one', function: { name, arguments: '{}' } }] }, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n'); },
  });
  await handler(Readable.from([JSON.stringify({ agentId: 'agent', input: 'check' })]), response, {
    toolAdapter: { listTools: async () => [{ name, parameters: { type: 'object' } }], callTool: async () => { effects++; } },
  });
  assert.equal(requests, 1); assert.equal(effects, 0);
  assert.equal(traces[0].status, 'failed');
  assert.match(response.chunks.join(''), /LOCAL_HARNESS_RETIRED|Native Harness session/);
  assert.doesNotMatch(response.chunks.join(''), /run.completed/);
});

test('local runtime hands native DSH MCP calls back to the loop without executing them', async () => {
  const response = responseSink();
  let requestBody;
  let calls = 0;
  const handler = createLocalConversationHandler({
    agentStore: async () => ({ get: async () => ({ spec: { bindings: { mcpServers: [{ resourceId: 'mcp-1' }] } } }) }),
    modelService: { profile: async () => ({ baseUrl: 'http://model.test/v1', apiKey: 'secret', modelName: 'model-1' }) },
    resourceAdapter: {
      listMcpTools: async () => { throw new Error('native DSH path must not rediscover MCP tools'); },
      callMcpTool: async () => { calls += 1; return []; },
    },
    fetchImpl: async (_url, init) => {
      requestBody = JSON.parse(init.body);
      return new Response('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call-native","function":{"name":"search","arguments":"{\\"query\\":\\"hello\\"}"}}]},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n');
    },
  });
  await handler(Readable.from([JSON.stringify({
    agentId: 'ar-local-aaaaaaaaaaaaaaaa', input: '搜索', nativeTools: true,
    tools: [{ name: 'search', description: 'Search', parameters: { type: 'object', properties: { query: { type: 'string' } } } }],
  })]), response);
  assert.equal(response.status, 200);
  assert.equal(requestBody.tools[0].function.name, 'search');
  assert.equal(calls, 0);
  assert.match(response.chunks.join(''), /"protocol":"dsh"/);
  assert.match(response.chunks.join(''), /"status":"tool_calls"/);
});

test('native DSH continuation does not duplicate the current user message', async () => {
  const requests = [];
  const handler = createLocalConversationHandler({
    agentStore: async () => ({ get: async () => ({ metadata: { name: 'native' }, spec: { instructions: {}, bindings: { modelProfileId: 'p' } } }) }),
    modelService: { profile: async () => ({ id: 'p', modelName: 'm', baseUrl: 'https://model.invalid', apiKey: 'k' }) },
    fetchImpl: async (_url, init) => {
      requests.push(JSON.parse(init.body));
      return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
    },
  });
  const chunks = [];
  const request = { async *[Symbol.asyncIterator]() { yield JSON.stringify({ agentId: 'a', input: '继续', history: [{ role: 'user', content: '继续' }] }); } };
  const response = { writableEnded: false, writeHead() {}, write(chunk) { chunks.push(String(chunk)); }, end() { this.writableEnded = true; } };
  await handler(request, response, {});
  assert.equal(requests[0].messages.filter(item => item.role === 'user').length, 1);
  assert.match(chunks.join(''), /ok/);
});

test('local runtime rejects bound DSH tools without the session adapter', async () => {
  const response = responseSink();
  const handler = createLocalConversationHandler({
    agentStore: async () => ({ get: async () => ({ spec: { bindings: { tools: ['component_status'] } } }) }),
    modelService: { profile: async () => ({}) },
    resourceAdapter: { listMcpTools: async () => [] },
  });
  await handler(Readable.from([JSON.stringify({ agentId: 'ar-local-aaaaaaaaaaaaaaaa', input: 'run' })]), response);
  assert.equal(response.status, 409);
  assert.match(response.chunks.join(''), /TOOL_ADAPTER_MISSING/);
});

test('local runtime rejects resource-bound agents when the adapter is unavailable', async () => {
  const response = responseSink();
  const handler = createLocalConversationHandler({
    agentStore: async () => ({ get: async () => ({ spec: { bindings: { skills: ['skill-x'] } } }) }),
    modelService: { profile: async () => ({}) },
  });
  await handler(Readable.from([JSON.stringify({ agentId: 'ar-local-aaaaaaaaaaaaaaaa', input: 'run' })]), response);
  assert.equal(response.status, 409);
  assert.match(response.chunks.join(''), /RESOURCE_ADAPTER_MISSING/);
});

test('local runtime injects cloud Skill Space and memory recall into the model turn', async () => {
  const response = responseSink();
  let requestBody;
  const handler = createLocalConversationHandler({
    agentStore: async () => ({ get: async () => ({ spec: {
      instructions: { system: '你是营销助手' },
      bindings: { plugins: [
        { config: { binding: { resource: { kind: 'skill-space', id: 'space-1' } } } },
        { config: { binding: { resource: { kind: 'memory-instance', id: 'memory-1' } } } },
      ] },
    } }) }),
    modelService: { profile: async () => ({ baseUrl: 'http://model.test/v1', apiKey: 'secret', modelName: 'model-1' }) },
    resourceAdapter: {
      loadSkill: async id => { assert.equal(id, 'space-1'); return { name: '云端技能', content: '标题要短，语气友好' }; },
      searchMemory: async (id, query, userId, options) => { assert.deepEqual([id, query, userId, options], ['memory-1', '写一篇', 'studio-anonymous', { agentId: 'ar-local-aaaaaaaaaaaaaaaa' }]); return [{ content: '用户偏好轻松口吻' }]; },
      listMcpTools: async () => [],
    },
    observability: { syncTrace: async () => {} },
    fetchImpl: async (_url, init) => {
      requestBody = JSON.parse(init.body);
      return new Response('data: {"choices":[{"delta":{"content":"已结合绑定资源"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    },
  });
  await handler(Readable.from([JSON.stringify({ agentId: 'ar-local-aaaaaaaaaaaaaaaa', sessionId: 'session-1', input: '写一篇' })]), response);
  assert.equal(response.status, 200);
  const system = requestBody.messages[0].content;
  assert.match(system, /标题要短，语气友好/);
  assert.match(system, /用户偏好轻松口吻/);
  assert.match(response.chunks.join(''), /已结合绑定资源/);
});

test('local runtime renders AICP memory Content arrays as text', async () => {
  const response = responseSink();
  let requestBody;
  const handler = createLocalConversationHandler({
    agentStore: async () => ({ get: async () => ({ spec: {
      bindings: { plugins: [{ config: { binding: { resource: { kind: 'memory-instance', id: 'memory-1' } } } }] },
    } }) }),
    modelService: { profile: async () => ({ baseUrl: 'http://model.test/v1', apiKey: 'secret', modelName: 'model-1' }) },
    resourceAdapter: {
      searchMemory: async () => [{ Content: [{ Type: 'input_text', Text: '用户之前选择了轻松口吻。' }] }],
      listMcpTools: async () => [],
    },
    observability: { syncTrace: async () => {} },
    fetchImpl: async (_url, init) => {
      requestBody = JSON.parse(init.body);
      return new Response('data: {"choices":[{"delta":{"content":"已读取"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    },
  });
  await handler(Readable.from([JSON.stringify({ agentId: 'ar-local-aaaaaaaaaaaaaaaa', sessionId: 'session-memory-content', input: '你还记得什么？' })]), response);
  assert.match(requestBody.messages[0].content, /用户之前选择了轻松口吻/);
  assert.doesNotMatch(requestBody.messages[0].content, /\[object Object\]/);
});

test('local runtime writes a bound memory conversation after a completed turn', async () => {
  const response = responseSink();
  let write;
  const handler = createLocalConversationHandler({
    agentStore: async () => ({ get: async () => ({ metadata: { id: 'ar-local-aaaaaaaaaaaaaaaa', name: 'Memory Agent' }, spec: {
      memory: { enabled: true, write: { mode: 'candidate' } },
      bindings: { plugins: [{ config: { binding: { resource: { kind: 'memory-instance', id: 'memory-1' } } } }] },
    } }) }),
    modelService: { profile: async () => ({ baseUrl: 'http://model.test/v1', apiKey: 'secret', modelName: 'model-1' }) },
    resourceAdapter: {
      listMcpTools: async () => [],
      searchMemory: async () => [],
      writeMemory: async (...args) => { write = args; return { accepted: true }; },
    },
    observability: { syncTrace: async () => {} },
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      assert.match(body.messages.at(-1).content, /记住/);
      return new Response('data: {"choices":[{"delta":{"content":"已记录"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    },
  });
  await handler(Readable.from([JSON.stringify({ agentId: 'ar-local-aaaaaaaaaaaaaaaa', sessionId: 'session-1', userId: 'user-1', input: '记住我喜欢轻松口吻' })]), response);
  assert.equal(response.status, 200);
  assert.equal(write[0], 'memory-1');
  assert.equal(write[1], 'user-1');
  assert.deepEqual(write[2], [{ role: 'user', content: '记住我喜欢轻松口吻' }, { role: 'assistant', content: '已记录' }]);
  assert.deepEqual(write[3], { sessionId: 'session-1', agentId: 'ar-local-aaaaaaaaaaaaaaaa', flush: true });
  assert.match(response.chunks.join(''), /已记录/);
});

test('local runtime keeps explicit-only memory off for ordinary turns', async () => {
  const response = responseSink();
  let writes = 0;
  const handler = createLocalConversationHandler({
    agentStore: async () => ({ get: async () => ({ spec: {
      memory: { enabled: true, write: { mode: 'explicit_only' } },
      bindings: { plugins: [{ config: { binding: { resource: { kind: 'memory-instance', id: 'memory-1' } } } }] },
    } }) }),
    modelService: { profile: async () => ({ baseUrl: 'http://model.test/v1', apiKey: 'secret', modelName: 'model-1' }) },
    resourceAdapter: { listMcpTools: async () => [], searchMemory: async () => [], writeMemory: async () => { writes += 1; return { accepted: true }; } },
    observability: { syncTrace: async () => {} },
    fetchImpl: async () => new Response('data: {"choices":[{"delta":{"content":"普通回答"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'),
  });
  await handler(Readable.from([JSON.stringify({ agentId: 'ar-local-aaaaaaaaaaaaaaaa', sessionId: 'session-1', input: '你好' })]), response);
  assert.equal(response.status, 200);
  assert.equal(writes, 0);
  assert.match(response.chunks.join(''), /普通回答/);
});

test('explicit-only memory distinguishes save commands from recall questions and negations', async () => {
  const binding = { config: { binding: { resource: { kind: 'memory-instance', id: 'memory-1' } } } };
  const record = { spec: { memory: { enabled: true, write: { mode: 'explicit_only' } }, bindings: { plugins: [binding] } } };
  const resourceAdapter = { searchMemory: async () => [] };
  for (const [input, expected] of [
    ['请记住验收标记', true], ['这是验收数据：请记住我的项目代号是 RIVER。', true],
    ['记住我喜欢轻松口吻', true], ['Please remember that I prefer brief answers.', true],
    ['请明确保存到长期记忆：本次测试代号是 FIR。', true], ['请保存这条信息到记忆库：喜欢简洁回答。', true],
    ['请不要保存到长期记忆：测试内容。', false], ['保存到长期记忆了吗？', false], ['如何保存到长期记忆？', false],
    ['我之前要求记住的代号是什么？', false], ['你记住了吗？', false], ['不要记住这次消息。', false],
    ['请不要记住这次消息。', false], ['Do you remember my preference?', false], ['I remember that example.', false],
  ]) {
    const prepared = await prepareLocalResourceContext({ record, input, resourceAdapter, resourceMode: 'context-only' });
    assert.equal(prepared.memoryWrite, expected, input);
  }
});

test('object-first memory save requests flush the completed turn without flushing questions', async () => {
  const binding = { config: { binding: { resource: { kind: 'memory-instance', id: 'memory-1' } } } };
  const record = { spec: { memory: { enabled: true, write: { mode: 'explicit_only' } }, bindings: { plugins: [binding] } } };
  for (const [input, explicit] of [
    ['请把以下我的长期偏好保存到已绑定记忆库：我的数字员工验收项目的偏好代号是 DE-MEMORY-test。', true],
    ['把我的偏好写入长期记忆库：使用简短回答。', true],
    ['请帮我把这条信息存入已绑定的记忆库：项目代号是 FIR。', true],
    ['请不要把我的偏好保存到记忆库。', false],
    ['请把我的偏好不要保存到记忆库。', false],
    ['请把这条信息如果用户同意再保存到记忆库。', false],
    ['把我的偏好保存到记忆库了吗？', false],
    ['能否把我的偏好保存到记忆库？', false],
    ['如何把这条信息保存到记忆库？', false],
    ['我之前让你把我的偏好保存到记忆库，现在是什么？', false],
    ['请把“保存到记忆库”这句话翻译成英文。', false],
    ['请把我的偏好保存到文件里。', false],
  ]) {
    let written;
    const resourceAdapter = { searchMemory: async () => [], writeMemory: async (...args) => {
      written = args; return { accepted: true };
    } };
    const prepared = await prepareLocalResourceContext({ record, input, resourceAdapter, resourceMode: 'context-only' });
    assert.equal(prepared.memoryWrite, explicit, input);
    await writeBoundMemory({ binding, resourceAdapter, input, assistantText: '本轮结束后按配置提交。',
      userId: 'employee-1', sessionId: 'session-1', agentId: 'agent-1' });
    assert.equal(written[3].flush, explicit, input);
    assert.equal(written[2][0].content, input, 'the complete user fact must remain unchanged');
  }
});

test('local runtime keeps a text-only turn alive when MCP discovery is temporarily unavailable', async () => {
  const response = responseSink();
  let requestBody;
  const handler = createLocalConversationHandler({
    agentStore: async () => ({ get: async () => ({ spec: { bindings: { mcpServers: ['mcp-unavailable'] } } }) }),
    modelService: { profile: async () => ({ baseUrl: 'http://model.test/v1', apiKey: 'secret', modelName: 'model-1' }) },
    resourceAdapter: {
      listMcpTools: async () => { throw Object.assign(new Error('Endpoint TLS 无法验证'), { code: 'MCP_CONNECT_FAILED' }); },
    },
    observability: { syncTrace: async () => {} },
    fetchImpl: async (_url, init) => {
      requestBody = JSON.parse(init.body);
      return new Response('data: {"choices":[{"delta":{"content":"普通文本对话可继续"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    },
  });
  await handler(Readable.from([JSON.stringify({ agentId: 'ar-local-aaaaaaaaaaaaaaaa', sessionId: 's-mcp', input: '你是谁' })]), response);
  assert.equal(response.status, 200);
  assert.match(requestBody.messages[0].content, /MCP mcp-unavailable 当前不可用/);
  assert.match(response.chunks.join(''), /普通文本对话可继续/);
});

test('local runtime executes the frozen Build instead of the mutable Agent record', async () => {
  const response = responseSink();
  let requestBody;
  const handler = createLocalConversationHandler({
    agentStore: async () => ({ get: async () => ({ spec: { instructions: { system: 'new prompt' } } }) }),
    buildStore: { resolve: async () => ({ metadata: { local: true }, spec: { instructions: { system: 'frozen prompt' }, bindings: {} }, bindings: {} }) },
    modelService: { profile: async () => ({ baseUrl: 'http://model.test/v1', apiKey: 'secret', modelName: 'model-1' }) },
    resourceAdapter: { listMcpTools: async () => [] },
    observability: { syncTrace: async () => {} },
    fetchImpl: async (_url, init) => {
      requestBody = JSON.parse(init.body);
      return new Response('data: {"choices":[{"delta":{"content":"冻结版本"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    },
  });
  await handler(Readable.from([JSON.stringify({ agentId: 'ar-local-aaaaaaaaaaaaaaaa', buildId: 'build_11111111111111111111', input: '运行' })]), response);
  assert.equal(response.status, 200);
  assert.match(requestBody.messages[0].content, /frozen prompt/);
  assert.doesNotMatch(requestBody.messages[0].content, /new prompt/);
});

test('local runtime aborts the model stream and records a canceled trace', async () => {
  const response = responseSink();
  const controller = new AbortController();
  const traces = [];
  let upstreamAborted = false;
  const handler = createLocalConversationHandler({
    agentStore: async () => ({ get: async () => ({ spec: { bindings: {} } }) }),
    modelService: { profile: async () => ({ baseUrl: 'http://model.test/v1', apiKey: 'secret', modelName: 'model-1' }) },
    resourceAdapter: { listMcpTools: async () => [] },
    observability: { syncTrace: async record => traces.push(record) },
    fetchImpl: async (_url, init) => {
      await new Promise((resolve, reject) => {
        if (init.signal.aborted) { upstreamAborted = true; reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); return; }
        init.signal.addEventListener('abort', () => { upstreamAborted = true; reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); }, { once: true });
      });
      return new Response('');
    },
  });
  const pending = handler(Readable.from([JSON.stringify({ agentId: 'ar-local-aaaaaaaaaaaaaaaa', sessionId: 's-cancel', input: '运行' })]), response, { signal: controller.signal });
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  await pending;
  assert.equal(upstreamAborted, true);
  assert.equal(traces[0].status, 'canceled');
  assert.equal(traces[0].events.at(-1).event_type, 'run.canceled');
  assert.doesNotMatch(response.chunks.join(''), /run\.failed/);
});

test('transport activity extends the idle deadline, including SSE keepalives', async () => {
  const response = responseSink();
  let ended = false;
  const handler = createLocalConversationHandler({
    agentStore: async () => ({ get: async () => ({ spec: {} }) }),
    modelService: { profile: async () => ({ baseUrl: 'http://model.test/v1', apiKey: 'test' }) },
    modelIdleTimeoutMs: 100,
    fetchImpl: async (_url, { signal }) => new Response(new ReadableStream({
      start(controller) {
        const interval = setInterval(() => controller.enqueue(new TextEncoder().encode(': keepalive\n\n')), 30);
        const finish = setTimeout(() => {
          clearInterval(interval); ended = true;
          controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"long answer"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'));
          controller.close();
        }, 240);
        signal.addEventListener('abort', () => { clearInterval(interval); clearTimeout(finish); controller.error(signal.reason); }, { once: true });
      },
    })),
  });
  await handler(Readable.from([JSON.stringify({ agentId: 'test', input: 'long turn' })]), response);
  assert.equal(ended, true);
  assert.match(response.chunks.join(''), /long answer/);
  assert.doesNotMatch(response.chunks.join(''), /MODEL_TIMEOUT/);
});

test('a stalled response aborts upstream and reports a model timeout', async () => {
  const response = responseSink();
  let upstreamAborted = false;
  const handler = createLocalConversationHandler({
    agentStore: async () => ({ get: async () => ({ spec: {} }) }),
    modelService: { profile: async () => ({ baseUrl: 'http://model.test/v1', apiKey: 'test' }) },
    modelIdleTimeoutMs: 30,
    fetchImpl: async (_url, { signal }) => new Response(new ReadableStream({
      start(controller) {
        const active = setTimeout(() => controller.close(), 2000);
        signal.addEventListener('abort', () => { upstreamAborted = true; clearTimeout(active); controller.error(signal.reason); }, { once: true });
      },
    })),
  });
  await handler(Readable.from([JSON.stringify({ agentId: 'test', input: 'stalled turn' })]), response);
  assert.equal(upstreamAborted, true);
  assert.match(response.chunks.join(''), /MODEL_TIMEOUT/);
});

test('an explicitly disabled memory binding does not recall or write cloud data', async () => {
  const binding = { config: { binding: { resource: { kind: 'memory-instance', id: 'memory-off' } } } };
  const knowledge = { config: { binding: { resource: { kind: 'knowledge-base', id: 'kb' } } } };
  const result = await prepareLocalResourceContext({ record: { spec: { memory: { enabled: false }, bindings: { plugins: [binding, knowledge] } } }, input: '记忆验收', resourceAdapter: { searchMemory: async () => { throw new Error('disabled memory must not be called'); }, searchKnowledge: async () => [{content:'KB-CANARY'}] }, resourceMode: 'context-only' });
  assert.match(result.resourceContext, /长期记忆已关闭/);
  assert.match(result.resourceContext, /Knowledge: KB-CANARY/);
  assert.doesNotMatch(result.resourceContext, /Memory:/);
  assert.equal(result.memoryWrite, false);
});

test('only a declared reasoning level reaches the gateway body', async () => {
  const bodies = [];
  const profile = { id: 'p', modelName: 'deepseek-v4.1-flash', baseUrl: 'https://model.test/v1', apiKey: 'k',
    reasoningEfforts: { low: 'low', high: 'high', max: 'max' }, defaultReasoningEffort: 'high' };
  const handler = createLocalConversationHandler({
    agentStore: async () => ({ get: async () => ({ metadata: { name: 'reasoner' }, spec: { instructions: {}, bindings: { modelProfileId: 'p' } } }) }),
    modelService: { profile: async () => profile },
    fetchImpl: async (_url, init) => {
      bodies.push(JSON.parse(init.body));
      return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
    },
  });
  const run = effort => handler(Readable.from([JSON.stringify({ agentId: 'reasoner', input: 'hi', ...(effort ? { reasoningEffort: effort } : {}) })]), responseSink());
  await run('max');
  await run('off');
  await run();
  assert.equal(bodies[0].reasoning_effort, 'max');
  // `off` is not offered, but a stale DSH session could still ask for it: an
  // undeclared level must drop rather than turn thinking off implicitly.
  assert.equal(bodies[1].reasoning_effort, undefined);
  assert.equal(bodies[2].reasoning_effort, undefined);
});
