import test from 'node:test';
import assert from 'node:assert/strict';
import { createDshRuntimeAdapter, bindDshAgentRoute, unbindDshAgentRoutes } from '../src/providers/dsh-runtime.mjs';
import { createLocalConversationHandler } from '../src/local-runtime.mjs';
import { gatewayHistory } from '../src/providers/dsh-messages.mjs';

// Native image admission is covered through the actual whole-turn Host in studio-native-harness.
const image = { type: 'image', attachment: { attachmentId: 'image-receipt', mediaType: 'image/png', bytes: 3, width: 1, height: 1 } };
const wireImage = { type: 'image_url', image_url: { url: 'data:image/png;base64,AQID' } };

for (const runtime of ['dsh-native']) {
  for (const text of ['', '这张图片是什么？']) {
    test(`bound ${runtime} preserves ${text ? 'text and image' : 'image-only'} input through the actual local transport`, async t => {
      const agentId = `${runtime}-image-agent`, sessionId = `${runtime}-${Boolean(text)}`;
      t.after(() => unbindDshAgentRoutes(agentId));
      bindDshAgentRoute(sessionId, { agentId, runtime, local: true, agentRevision: 1, nativeTools: true });
      const reads = [], requests = [];
      const handler = createLocalConversationHandler({
        agentStore: async () => ({ getRevision: async (id, revision) => {
          assert.equal(id, agentId); assert.equal(revision, 1);
          return { spec: { instructions: { system: '财务分析师' }, bindings: {} } };
        } }),
        modelService: { profile: async () => ({ modelName: 'vision', baseUrl: 'https://model.test/v1', apiKey: 'test' }) },
        fetchImpl: async (_url, init) => {
          requests.push(JSON.parse(init.body));
          return new Response('data: {"choices":[{"delta":{"content":"看到了图片"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
        },
      });
      const adapter = createDshRuntimeAdapter({ localHandler: async () => handler,
        attachments: { readImageRequest: async (ref, target, signal) => {
          assert.deepEqual(target, { width: 1, height: 1, maxImageBytes: 2 * 1024 * 1024, imageTargetBytes: 2 * 1024 * 1024 });
          reads.push(ref); assert.equal(signal, undefined);
          return { data: Uint8Array.of(1, 2, 3), mediaType: ref.mediaType };
        } },
      });
      const content = [...(text ? [{ type: 'text', text }] : []), image];
      const frames = [];
      for await (const chunk of adapter.stream({ sessionId, messages: [{ role: 'user', source: { kind: 'user' }, content }] })) frames.push(chunk);
      assert.deepEqual(reads, [image.attachment], 'the official DSH attachment receipt must be read once');
      assert.deepEqual(requests[0].messages.filter(message => message.role === 'user'), [
        { role: 'user', content: [...(text ? [{ type: 'text', text }] : []), wireImage] },
      ], 'the selected model must receive one canonical user turn including actual image bytes');
      assert.ok(frames.some(chunk => chunk.type === 'text-delta' && chunk.text === '看到了图片'));
      assert.equal(frames.at(-1).reason.kind, 'stop');
    });
  }
}

test('DSH continuation preserves prior images, assistant calls and image tool results without rereading receipts', async () => {
  let reads = 0;
  const history = await gatewayHistory([
    { role: 'user', content: [image] },
    { role: 'assistant', content: [{ type: 'tool-call', id: 'call-1', name: 'read_image', arguments: '{}' }] },
    { role: 'tool', toolCallId: 'call-1', content: [image] },
    { role: 'user', source: { kind: 'tool' }, content: [{ type: 'text', text: 'generated context' }] },
  ], { attachments: { readImageRequest: async () => { reads += 1; return { data: Uint8Array.of(1, 2, 3), mediaType: 'image/png' }; } } });
  assert.equal(reads, 1);
  assert.deepEqual(history, [
    { role: 'user', content: [wireImage] },
    { role: 'assistant', content: null, tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'read_image', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'call-1', content: [wireImage] },
  ]);
});

test('gatewayHistory preserves assistant reasoning_content for thinking-mode multi-step tool calls', async () => {
  const history = await gatewayHistory([
    { role: 'user', content: [{ type: 'text', text: 'check workspace' }] },
    {
      role: 'assistant',
      content: [
        { type: 'reasoning', text: 'Let me inspect the workspace first.' },
        { type: 'tool-call', id: 'call-1', name: 'bash', arguments: '{"command":"pwd"}' },
      ],
    },
    { role: 'tool', toolCallId: 'call-1', content: [{ type: 'text', text: '/home/node/workspace' }] },
  ]);
  assert.deepEqual(history, [
    { role: 'user', content: 'check workspace' },
    {
      role: 'assistant',
      content: null,
      reasoning_content: 'Let me inspect the workspace first.',
      tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'bash', arguments: '{"command":"pwd"}' } }],
    },
    { role: 'tool', tool_call_id: 'call-1', content: '/home/node/workspace' },
  ]);
});

test('dsh-native local handler forwards reasoning_content and backfills empty reasoning_content on thinking-mode 400', async t => {
  const id = 'dsh-thinking-tool-continuation';
  t.after(() => unbindDshAgentRoutes(id));
  bindDshAgentRoute(id, { agentId: id, runtime: 'dsh-native', local: true, agentRevision: 1, nativeTools: true });
  const requests = [];
  const handler = createLocalConversationHandler({
    agentStore: async () => ({ getRevision: async () => ({ spec: { instructions: { system: 'helper' }, bindings: {} } }) }),
    modelService: { profile: async () => ({ modelName: 'deepseek-v4.1-flash-1017', baseUrl: 'https://model.test/v1', apiKey: 'test' }) },
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      requests.push(body);
      const asst = body.messages.find(m => m.role === 'assistant');
      if (asst && typeof asst.reasoning_content !== 'string') {
        return new Response(JSON.stringify({ error: { message: 'The `reasoning_content` in the thinking mode must be passed back to the API.' } }), {
          status: 400, headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('data: {"choices":[{"delta":{"content":"42"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', {
        status: 200, headers: { 'Content-Type': 'text/event-stream' },
      });
    },
  });
  const adapter = createDshRuntimeAdapter({ localHandler: async () => handler });

  // Case 1: assistant step had reasoning block -> forwarded directly on attempt 1
  for await (const _ of adapter.stream({
    sessionId: id, model: `local:${id}`,
    messages: [
      { role: 'user', content: [{ type: 'text', text: '17+25' }] },
      { role: 'assistant', content: [{ type: 'reasoning', text: 'call add' }, { type: 'tool-call', id: 'c1', name: 'add', arguments: '{"a":17,"b":25}' }] },
      { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: '42' }] },
    ],
  })) {}
  assert.equal(requests.length, 1);
  assert.equal(requests[0].messages.find(m => m.role === 'assistant').reasoning_content, 'call add');

  // Case 2: assistant step had empty/missing reasoning block -> 400 triggers single retry with reasoning_content: ""
  requests.length = 0;
  for await (const _ of adapter.stream({
    sessionId: id, model: `local:${id}`,
    messages: [
      { role: 'user', content: [{ type: 'text', text: '17+25' }] },
      { role: 'assistant', content: [{ type: 'tool-call', id: 'c2', name: 'add', arguments: '{"a":17,"b":25}' }] },
      { role: 'tool', toolCallId: 'c2', content: [{ type: 'text', text: '42' }] },
    ],
  })) {}
  assert.equal(requests.length, 2);
  assert.equal(requests[0].messages.find(m => m.role === 'assistant').reasoning_content, undefined);
  assert.equal(requests[1].messages.find(m => m.role === 'assistant').reasoning_content, '');
});

test('missing or canceled DSH image reads fail before a model call; offloaded images stay offloaded', async () => {
  await assert.rejects(() => gatewayHistory([{ role: 'user', content: [image] }]), { code: 'STUDIO_IMAGE_ATTACHMENT_UNAVAILABLE' });
  const controller = new AbortController(); controller.abort();
  await assert.rejects(() => gatewayHistory([{ role: 'user', content: [image] }], {
    signal: controller.signal,
    attachments: { readImageRequest: async (_ref, _target, signal) => { signal.throwIfAborted(); } },
  }), { name: 'AbortError' });
  const history = await gatewayHistory([{ role: 'user', content: [{ ...image, offloaded: true }] }]);
  assert.match(history[0].content, /omitted/);
});

test('a bound Codex image-only turn receives image bytes while empty turns keep a typed error', async t => {
  const agentId = 'codex-image-agent', sessionId = 'codex-image-session';
  t.after(() => unbindDshAgentRoutes(agentId));
  bindDshAgentRoute(sessionId, { agentId, runtime: 'codex', local: true, agent: { session: { header: { cwd: '/tmp/dsh-session-workspace' } } } });
  let call;
  const adapter = createDshRuntimeAdapter({
    attachments: { readImageRequest: async () => ({ data: Uint8Array.of(1, 2, 3), mediaType: 'image/png' }) },
    codexRuntime: { async *stream(options) { call = options; yield { type: 'text', text: 'image received' }; } },
  });
  for await (const _chunk of adapter.stream({ sessionId, messages: [{ role: 'user', content: [image] }] })) {}
  assert.equal(call.input, ''); assert.deepEqual(call.imageInputs, [wireImage.image_url.url]);
  assert.equal(call.cwd, '/tmp/dsh-session-workspace');
  await assert.rejects(async () => { for await (const _chunk of adapter.stream({ sessionId, messages: [{ role: 'user', content: [] }] })) {} }, { code: 'STUDIO_INPUT_REQUIRED' });
});

test('Codex cannot silently substitute a temporary directory for a DSH session without cwd', async () => {
  const adapter = createDshRuntimeAdapter({ codexRuntime: { async *stream() { assert.fail('native child must not start'); } } });
  await assert.rejects(async () => {
    for await (const _ of adapter.stream({ model: 'local:codex-agent', studioRuntime: 'codex', agent: { session: { header: {} } }, messages: [{ role: 'user', content: 'write file' }] })) {}
  }, { code: 'CODEX_WORKSPACE_UNAVAILABLE' });
});

test('native resource-bearing Agents retain durable Team messages and notices in model history',async()=>{
 const messages=[{role:'user',source:{kind:'user'},content:[{type:'text',text:'委派审查'}]},{role:'user',source:{kind:'agent-message',form:'relay',senderSessionId:'reviewer-session'},content:[{type:'text',text:'Team message report-id from reviewer:'},{type:'text',text:'实际报告：应将 a-b 改为 a+b。'}]},{role:'user',source:{kind:'subagent-settled',form:'notice',summary:'reviewer finished',senderSessionId:'reviewer-session'},content:[{type:'text',text:'reviewer finished.'}]}];
 const native=await gatewayHistory(messages,{includeNotices:true});assert.equal(native.length,3);assert.match(native[1].content,/实际报告/);assert.match(native[2].content,/finished/);
 assert.equal((await gatewayHistory(messages)).length,1);
});

for(const runtime of ['dsh-native'])test(`${runtime} peer-only continuation reaches the model transport with its report`,async t=>{
 const id=`team-peer-${runtime}`;t.after(()=>unbindDshAgentRoutes(id));bindDshAgentRoute(id,{agentId:id,runtime,local:true,agentRevision:1,nativeTools:true});
 const requests=[];const handler=createLocalConversationHandler({agentStore:async()=>({getRevision:async()=>({spec:{instructions:{system:'团队主理人'},bindings:{}}})}),modelService:{profile:async()=>({modelName:'test',baseUrl:'https://model.test/v1',apiKey:'test'})},fetchImpl:async(_url,init)=>{requests.push(JSON.parse(init.body));return new Response('data: {"choices":[{"delta":{"content":"已收报告"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');}});
 const adapter=createDshRuntimeAdapter({localHandler:async()=>handler});
 for await(const _ of adapter.stream({sessionId:id,model:`local:${id}`,messages:[{role:'user',source:{kind:'agent-message',form:'relay',senderSessionId:'reviewer-session'},content:[{type:'text',text:'TEAM-REPORT-CANARY: use a+b'}]}]})){}
 assert.match(JSON.stringify(requests[0].messages),/TEAM-REPORT-CANARY/);
});

test('the independent Harness receives only the current DSH image receipts', async t => {
  const agentId = 'independent-image-agent', sessionId = 'independent-image-session';
  t.after(() => unbindDshAgentRoutes(agentId));
  bindDshAgentRoute(sessionId, { agentId, runtime: 'native-engine', local: true, agent: { session: { header: { cwd: '/tmp/dsh-session-workspace' } } } });
  let call;
  const reads = [];
  const adapter = createDshRuntimeAdapter({
    attachments: { readImageRequest: async ref => {
      reads.push(ref.attachmentId);
      return { data: Uint8Array.of(1, 2, 3), mediaType: 'image/png' };
    } },
    nativeEngineRuntime: { usesService: true, async *stream(options) { call = options; yield { type: 'text', text: 'image received' }; } },
  });
  const oldImage = { ...image, attachment: { ...image.attachment, attachmentId: 'historical-image' } };
  for await (const _ of adapter.stream({ sessionId, messages: [{ role: 'user', content: [oldImage] },
    { role: 'assistant', content: 'I saw the first image.' }, { role: 'user', content: [image] }] })) {}
  assert.deepEqual(reads, ['image-receipt']);
  assert.equal(call.input, '');
  assert.deepEqual(call.inputImages, [wireImage]);
});

test('cloud KSXC sends only this turn’s DSH image receipts to RunAgent without leaking them into text or history', async t => {
  const { MANAGED_KSXC_MODEL } = await import('../src/cloud-chat-contract.mjs');
  const { CLOUD_PROVIDER } = await import('../src/deployment-agents.mjs');
  const calls = [], reads = [];
  const adapter = createDshRuntimeAdapter({
    attachments: { async readImageRequest(ref) { reads.push(ref.attachmentId); return { data: Uint8Array.of(1, 2, 3), mediaType: 'image/png' }; } },
    cloudClient: { async streamAction(action, payload) {
      assert.equal(action, 'RunAgent');
      calls.push(payload);
      return new Response('data: {"type":"response.completed","response":{"status":"completed","output_text":"OK"}}\n\n');
    } },
  });
  for (const [source, model] of [['studio-deployment', 'kscc'], ['agentengine-managed-runtime', MANAGED_KSXC_MODEL]]) {
    const sessionId = 'image-' + source;
    t.after(bindDshAgentRoute(sessionId, { local: false, source, runtime: 'ksxc', agentId: 'ar-example' }));
    const text = model === 'kscc' ? [{ type: 'text', text: 'Read this' }] : [];
    await Array.fromAsync(adapter.stream({ sessionId, provider: CLOUD_PROVIDER, studioSelectedModel: model,
      messages: [{ role: 'user', content: [{ ...image, attachment: { ...image.attachment, attachmentId: 'old' } }] },
        { role: 'assistant', content: 'old answer' }, { role: 'user', content: [...text, image] }] }));
    assert.equal(calls.at(-1).Messages, undefined);
    assert.equal(calls.at(-1).Model, model === 'kscc' ? model : undefined);
    assert.deepEqual(calls.at(-1).ResponsesInput, [{ role: 'user', content: [
      ...text.map(part => ({ type: 'input_text', text: part.text })), { type: 'input_image', image_url: wireImage.image_url.url },
    ] }]);
  }
  assert.deepEqual(reads, ['image-receipt', 'image-receipt']);
  const sessionId = 'unrelated-cloud';
  t.after(bindDshAgentRoute(sessionId, { runtime: 'dsh-native', local: false, agentId: 'ar-text' }));
  await assert.rejects(Array.fromAsync(adapter.stream({ sessionId, messages: [{ role: 'user', content: [image] }] })),
    { code: 'CLOUD_IMAGE_INPUT_UNAVAILABLE' });
  assert.equal(calls.length, 2);
});
