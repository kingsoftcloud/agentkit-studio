// The Native engine provider drives a REAL engine process through the protocol
// against a local model fixture. Studio code under test imports no engine module.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, existsSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { createNativeEngineRuntime, HARNESS_SERVICE_MODEL_PROVIDER, resolveEngineCommand, routeHarnessCompaction } from '../src/providers/native-engine-runtime.mjs';
import { startStarHarness } from '../src/host/services/star-harness-release.mjs';
import { nativeEngineVerification } from '../src/providers/native-engine-verification.mjs';

const testEngine = process.env.AGENTKIT_STUDIO_TEST_ENGINE_SERVER
  ? pathToFileURL(process.env.AGENTKIT_STUDIO_TEST_ENGINE_SERVER)
  : new URL(import.meta.resolve('@kingsoftcloud/agentkit-harness-node/native/engine-server'));
const engineCommand = process.env.AGENTKIT_ENGINE_COMMAND ?? process.execPath;
const engineArgs = process.env.AGENTKIT_ENGINE_COMMAND ? process.env.AGENTKIT_ENGINE_ARGS : JSON.stringify([fileURLToPath(testEngine)]);
const createTestService = async () => (await import(new URL('engine-service.mjs', testEngine))).createEngineService;

const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
const toolCall = (id, name, args) => [
  { id: 'c', choices: [{ index: 0, delta: { role: 'assistant', content: 'Writing the file now.', tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] },
  { id: 'c', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage }];
const final = text => [{ id: 'c', choices: [{ index: 0, delta: { role: 'assistant', content: text } }] },
  { id: 'c', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage }];
function fixture(script) {
  const requests = [], paths = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', async () => {
      const parsed = JSON.parse(body);
      requests.push(parsed);
      paths.push(req.url);
      if (handle.stream) { await handle.stream(parsed, res); return; }
      const frames = handle.respond ? await handle.respond(parsed) : script[Math.min(requests.length - 1, script.length - 1)];
      if (!Array.isArray(frames)) {
        res.writeHead(frames.status, { 'content-type': 'application/json', ...frames.headers });
        res.end(JSON.stringify(frames.body));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const frame of frames) res.write(`data: ${JSON.stringify(frame)}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  const handle = { requests, paths, respond: null, stream: null, close: () => new Promise(closed => { server.closeAllConnections(); server.close(closed); }) };
  return new Promise(done => server.listen(0, '127.0.0.1', () => done(Object.assign(handle, { url: `http://127.0.0.1:${server.address().port}/v1` }))));
}
async function setup(t, script, extraEnv = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'studio-engine-')), cwd = join(dir, 'workspace');
  mkdirSync(cwd);
  const model = await fixture(script);
  t.after(async () => { await model.close(); rmSync(dir, { recursive: true, force: true }); });
  const runtime = createNativeEngineRuntime({ stateRoot: join(dir, 'state'), env: { PATH: process.env.PATH, HOME: dir, AGENTKIT_ENGINE_COMMAND: engineCommand, AGENTKIT_ENGINE_ARGS: engineArgs, ...extraEnv } });
  return { runtime, model, cwd, options: { input: 'Create out.txt with a greeting.', systemPrompt: 'You are the Studio release agent.', model: 'fixture-model',
    modelProvider: { baseUrl: model.url, apiKey: 'studio-fixture-key' }, cwd, sessionId: 'session-1', turnId: '1' } };
}
const collect = async stream => { const chunks = []; for await (const chunk of stream) chunks.push(chunk); return chunks; };

test('the spawned engine uses the saved Anthropic Messages protocol', async t => {
  const f = await setup(t, [{ status: 400, body: { error: { message: 'fixture stop' } } }]);
  const run = collect(f.runtime.stream({ ...f.options, modelProvider: {
    ...f.options.modelProvider, baseUrl: f.model.url.replace(/\/v1$/, '/anthropic/v1'), protocol: 'anthropic-messages',
  } }));
  await assert.rejects(run);
  assert.deepEqual(f.model.paths, ['/anthropic/v1/messages']);
});

test('a Responses gateway repeating the tool opening prefix still executes the tool once', async t => {
  const f = await setup(t, []);
  const args = JSON.stringify({ path: 'out.txt', content: 'written' });
  const tool = { type: 'function_call', id: 'fc-one', call_id: 'call-one',
    name: 'write_workspace_file', arguments: args };
  f.model.respond = () => {
    const first = f.model.requests.length === 1;
    const identity = { id: first ? 'resp-1' : 'resp-2', model: 'fixture-model' };
    const stream = first ? [
      { type: 'response.output_item.added', output_index: 0, item: { ...tool, arguments: args.slice(0, 2) } },
      { type: 'response.function_call_arguments.delta', output_index: 0, item_id: tool.id, delta: args },
      { type: 'response.function_call_arguments.done', output_index: 0, item_id: tool.id, arguments: args },
      { type: 'response.output_item.done', output_index: 0, item: tool },
    ] : [{ type: 'response.output_text.delta', response_id: identity.id, delta: 'Written.' }];
    return [{ type: 'response.created', response: identity }, ...stream, { type: 'response.completed',
      response: { ...identity, usage: { input_tokens: 10, output_tokens: 5 }, ...(first ? { output: [tool] } : {}) } }];
  };
  const events = await collect(f.runtime.stream({ ...f.options, sandbox: 'workspace-write',
    modelProvider: { ...f.options.modelProvider, protocol: 'openai-responses' } }));
  assert.deepEqual(f.model.paths, ['/v1/responses', '/v1/responses']);
  assert.equal(readFileSync(join(f.cwd, 'out.txt'), 'utf8'), 'written');
  assert.equal(events.filter(chunk => chunk.event?.kind === 'tool.completed' && chunk.event.callId === tool.call_id).length, 1);
  assert.ok(f.model.requests[1].input.some(item => item.type === 'function_call_output' && item.call_id === tool.call_id));
  assert.equal(events.findLast(chunk => chunk.type === 'text')?.text, 'Written.');
});

test('the managed worker receives the normalized DeepSeek Anthropic endpoint', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'studio-managed-deepseek-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const engine = testEngine;
  const release = join(root, 'release');
  const native = join(release, 'src', 'native');
  const workspaceRoot = join(root, 'workspace');
  mkdirSync(native, { recursive: true });
  mkdirSync(workspaceRoot);
  const { version } = JSON.parse(readFileSync(new URL('../../package.json', engine), 'utf8'));
  writeFileSync(join(native, 'engine-server.mjs'), `
    import assert from 'node:assert/strict';
    assert.equal(process.env.AGENTKIT_ENGINE_MODEL_BASE_URL, 'https://api.deepseek.com/anthropic/v1');
    assert.equal(process.env.AGENTKIT_ENGINE_MODEL_PROTOCOL, 'anthropic-messages');
    export { engineStartupFromArgs } from ${JSON.stringify(engine.href)};
  `);
  writeFileSync(join(native, 'engine-service.mjs'),
    `export { createEngineService } from ${JSON.stringify(new URL('engine-service.mjs', engine).href)};`);
  const worker = await startStarHarness({ packageDirectory: release, version, workspaceRoot, stateDir: join(root, 'state'),
    profile: { baseUrl: 'https://api.deepseek.com/anthropic', protocol: 'anthropic-messages', modelName: 'fixture', apiKey: 'fixture-only' },
  });
  try { assert.equal(worker.version, version); } finally { await worker.stop(); }
});

test('only compaction of the committed Harness model uses the bound model-only adapter', async () => {
  const previous = { provider: HARNESS_SERVICE_MODEL_PROVIDER, model: 'wide' };
  const options = { ...previous, purpose: 'compaction', sessionId: 'session-1', messages: [{}], maxTokens: 64 };
  const forwarded = [];
  const dependency = {
    resolveSession: id => id === 'session-1' ? { header: { cwd: '/workspace' }, requestHeader: () => ({ config: previous }) } : undefined,
    resolveProfile: (cwd, model) => cwd === '/workspace' && model === 'wide' ? { id: 'old-profile', connectionId: 'old-profile', modelName: 'wide' } : undefined,
    stream: request => { forwarded.push(request); return 'model-only stream'; },
  };
  const next = () => 'original stream';
  assert.equal(routeHarnessCompaction(options, next, dependency), 'model-only stream');
  assert.equal(routeHarnessCompaction({ ...options, purpose: 'title' }, next, dependency), 'original stream');
  assert.equal(routeHarnessCompaction({ ...options, model: 'unexpected' }, next, dependency), 'original stream');
  await assert.rejects(collect(routeHarnessCompaction(options, next, { ...dependency, resolveProfile: () => undefined })),
    { code: 'NATIVE_ENGINE_SUMMARY_MODEL_UNAVAILABLE' });
  assert.deepEqual(forwarded, [{ ...options, provider: 'agentkit-studio-old-profile' }]);
});

test('a long history summarizes once and then switches to the new model', async () => {
  const previous = { provider: HARNESS_SERVICE_MODEL_PROVIDER, model: 'wide' };
  const options = { ...previous, purpose: 'compaction', sessionId: 'session-1', messages: [{}], maxTokens: 64 };
  let committed = previous;
  const summaries = [];
  const dependency = {
    resolveSession: () => ({ header: { cwd: '/workspace' }, requestHeader: () => ({ config: committed }) }),
    resolveProfile: (cwd, model) => ({ id: `${model}-profile`, connectionId: `${model}-profile`, modelName: model }),
    stream: request => { summaries.push(request); return 'model-only stream'; },
  };
  const next = () => 'original stream';
  // The history overflows on the committed model, so its summary is generated
  // against that model's adapter exactly once.
  assert.equal(routeHarnessCompaction(options, next, dependency), 'model-only stream');
  assert.deepEqual(summaries.map(request => request.provider), ['agentkit-studio-wide-profile']);
  // DSH then switches the session to the smaller model: the next summary is
  // generated against the new model instead of replaying the old one.
  committed = { provider: HARNESS_SERVICE_MODEL_PROVIDER, model: 'small' };
  assert.equal(routeHarnessCompaction({ ...options, model: 'small' }, next, dependency), 'model-only stream');
  assert.deepEqual(summaries.map(request => request.provider),
    ['agentkit-studio-wide-profile', 'agentkit-studio-small-profile']);
  // A compaction for the model the session has left is never summarized again.
  assert.equal(routeHarnessCompaction(options, next, dependency), 'original stream');
  assert.equal(summaries.length, 2);
});

test('compaction consumes one generated summary for the committed model route', async () => {
  const previous = { provider: HARNESS_SERVICE_MODEL_PROVIDER, model: 'wide' };
  const options = { ...previous, purpose: 'compaction', sessionId: 'session-1', messages: [{}], maxTokens: 64 };
  let dispatched = 0;
  let generated = 0;
  const dependency = {
    resolveSession: () => ({ header: { cwd: '/workspace' }, requestHeader: () => ({ config: previous }) }),
    resolveProfile: () => ({ id: 'wide-profile', connectionId: 'wide-profile', modelName: 'wide' }),
    stream: async function* request() {
      dispatched += 1;
      generated += 1;
      yield { type: 'text', text: 'one summary' };
    },
  };
  const chunks = await collect(routeHarnessCompaction(options, () => assert.fail('compaction should use the committed model route'), dependency));
  assert.deepEqual(chunks, [{ type: 'text', text: 'one summary' }]);
  assert.equal(dispatched, 1);
  assert.equal(generated, 1);
});

test('compaction rejects a legacy conflicting summary route without dispatching it', async () => {
  const config = { provider: HARNESS_SERVICE_MODEL_PROVIDER, model: 'wide' };
  const options = { ...config, purpose: 'compaction' };
  const dependencies = {
    resolveSession: () => ({ header: { cwd: '/workspace' }, requestHeader: () => ({ config }) }),
    resolveProfile: () => ({ id: 'Harness_Service', connectionId: 'Harness_Service', modelName: 'wide' }),
    stream: () => assert.fail('summary must not dispatch to the Harness service route'),
  };
  await assert.rejects(collect(routeHarnessCompaction(options, () => assert.fail('conflict must be diagnosed'), dependencies)), {
    code: 'NATIVE_ENGINE_SUMMARY_MODEL_ROUTE_COLLISION',
  });
  for (const session of [{}, { requestHeader: {} }, { requestHeader: () => undefined },
    // A corrupted history throws while the header is read; the raw error must
    // not escape the `llm/stream` waterfall.
    { requestHeader: () => { throw new Error('corrupted history'); } }]) {
    assert.equal(routeHarnessCompaction(options, () => 'downstream', {
      ...dependencies,
      resolveSession: () => session,
      resolveProfile: () => assert.fail('no previous model was recorded'),
    }), 'downstream');
  }
});

test('Studio forwards the configured search binding to its independent engine process', async t => {
  let searches = 0;
  const search = createServer((req, res) => {
    searches++;
    assert.equal(req.headers.authorization, 'Bearer separate-search-fixture');
    assert.equal(new URL(req.url, 'http://localhost').searchParams.get('q'), 'Studio search fixture');
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ results: [{ title: 'Native search result', url: 'https://example.com/studio-search', snippet: 'Verified Studio search.' }] }));
  });
  await new Promise(resolve => search.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { search.closeAllConnections(); search.close(resolve); }));
  const f = await setup(t, [toolCall('search', 'web_search', { query: 'Studio search fixture' }), final('Search complete.')], {
    AGENTKIT_ENGINE_WEB_SEARCH_PROVIDER: 'http', AGENTKIT_ENGINE_WEB_SEARCH_BASE_URL: 'http://127.0.0.1:' + search.address().port,
    AGENTKIT_ENGINE_WEB_SEARCH_API_KEY: 'separate-search-fixture',
  });
  const chunks = await collect(f.runtime.stream({ ...f.options, input: 'Search for Studio search fixture.', sandbox: 'workspace-write' }));
  assert.equal(searches, 1);
  assert.match(JSON.stringify(f.model.requests.at(-1)), /Verified Studio search/);
  assert.doesNotMatch(JSON.stringify({ chunks, requests: f.model.requests }), /separate-search-fixture/);
});

test('Studio sends an interjection to the original Run before the retry and commits it once', { timeout: 15000 }, async t => {
  const f = await setup(t, []);
  const release = Promise.withResolvers();
  const firstRequest = Promise.withResolvers();
  const guide = { id: 'studio-guidance-1', text: 'Use the Studio browser to verify the page.' };
  let queued = null;
  const committed = [];
  f.model.respond = async () => {
    if (f.model.requests.length !== 1) return final('Verified.');
    firstRequest.resolve();
    await release.promise;
    const repeated = ' — **hmm'.repeat(160);
    return [{ id: 'c', choices: [{ index: 0, delta: { reasoning_content: repeated } }] }];
  };
  t.after(() => release.resolve());
  const stream = f.runtime.stream({ ...f.options, nextGuidance: () => queued, commitGuidance: item => {
    committed.push(item);
    queued = null;
  } });
  const events = [];
  try {
    for await (const chunk of stream) {
      if (chunk.type === 'engine') {
        await firstRequest.promise;
        queued = guide;
      }
      if (chunk.type !== 'engine-event') continue;
      events.push(chunk);
      if (chunk.event.kind === 'effect.prepared' && chunk.event.category === 'model') release.resolve();
    }
  } finally { release.resolve(); }
  assert.deepEqual(committed, [guide]);
  assert.equal(new Set(events.map(event => event.runId)).size, 1);
  assert.equal(f.model.requests.length, 2);
  assert.equal(f.model.requests[1].max_tokens, f.model.requests[0].max_tokens);
  assert.match(JSON.stringify(f.model.requests[1].messages), /Use the Studio browser to verify the page/);
  assert.equal(events.filter(({ event }) => event.kind === 'input.guidance_applied').length, 1);
  assert.equal(events.filter(({ event }) => event.kind === 'effect.prepared' && event.retry === true).length, 1);
});

test('Studio carries a real model retry and a terminal 400 without confusing the two', async t => {
  const requestId = '65cd9c89-0944-4a65-ac03-ec5eff3e17cf';
  const f = await setup(t, [
    toolCall('call_1', 'write_workspace_file', { path: 'out.txt', content: 'saved\n' }),
    { status: 429, headers: { 'retry-after': '0', 'x-request-id': 'Bearer private-id' },
      body: { error: { code: 'private-provider-code' } } },
    { status: 400, headers: { 'x-request-id': requestId },
      body: { code: 'invalid_request_error', type: 'BadRequestError', message: 'Bearer private-gateway-body' } },
  ]);
  const chunks = [];
  let approvals = 0;
  await assert.rejects(async () => {
    for await (const chunk of f.runtime.stream({ ...f.options, requestApproval: async () => { approvals++; return 'allowed-once'; } }))
      chunks.push(chunk);
  }, /HTTP 400.*未自动重试/);
  const events = chunks.filter(chunk => chunk.type === 'engine-event').map(chunk => chunk.event);
  const failures = events.filter(event => event.kind === 'model.failure_observed');
  const retries = events.filter(event => event.kind === 'effect.prepared' && event.retry === true);
  assert.equal(f.model.requests.length, 3);
  assert.equal(approvals, 1);
  assert.equal(readFileSync(join(f.cwd, 'out.txt'), 'utf8'), 'saved\n');
  assert.deepEqual(failures.map(event => event.httpStatus), [429, 400]);
  assert.equal(failures[0].gateway, undefined);
  assert.deepEqual(failures[1].gateway, { code: 'invalid_request_error', type: 'BadRequestError', requestId });
  assert.equal(retries.length, 1);
  assert.ok(failures[0].seq < retries[0].seq && retries[0].seq < failures[1].seq);
  assert.match(events.find(event => event.kind === 'run.terminal').modelError, /HTTP 400.*未自动重试/);
  assert.doesNotMatch(JSON.stringify(chunks), /正在重试|private-id|private-gateway-body|private-provider-code|studio-fixture-key/);
});

test('the engine keeps provider cache hits and reasoning separate from the already-inclusive token totals', async t => {
  const answer = final('Completed.');
  answer.at(-1).usage = { ...usage, prompt_tokens_details: { cached_tokens: 7 },
    completion_tokens_details: { reasoning_tokens: 2 } };
  const f = await setup(t, [answer]);
  const chunks = await collect(f.runtime.stream({ ...f.options, modelProvider: { ...f.options.modelProvider, contextWindow: 64000 } }));
  assert.equal(chunks.find(chunk => chunk.type === 'engine-event' && chunk.event.kind === 'run.started')?.contextWindow, 64000);
  assert.deepEqual(chunks.filter(chunk => chunk.type === 'usage'), [{ type: 'usage', usage: {
    inputTokens: 10, outputTokens: 5, cachedInputTokens: 7, reasoningTokens: 2,
  } }]);
});

test('an invalid executable fails initialization without exiting Studio', async t => {
  const root = mkdtempSync(join(tmpdir(), 'studio-engine-invalid-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const runtime = createNativeEngineRuntime({ stateRoot: join(root, 'state'), env: {
    AGENTKIT_ENGINE_COMMAND: join(root, 'missing-engine'),
  } });
  await assert.rejects(collect(runtime.stream({ input: 'Hello', cwd: root, sessionId: 'fixture', model: 'fixture',
    modelProvider: { baseUrl: 'http://127.0.0.1:1', apiKey: 'fixture' } })), { code: 'NATIVE_ENGINE_UNAVAILABLE' });
});

test('consecutive identical inputs without a turn ID start different Runs', async t => {
  const f = await setup(t, [final('Done.')]);
  const runs = [];
  for (let i = 0; i < 2; i++) {
    const chunks = await collect(f.runtime.stream({ ...f.options, turnId: '' }));
    runs.push(chunks.find(chunk => chunk.type === 'engine-event').runId);
  }
  assert.notEqual(runs[0], runs[1]);
});

test('an approved turn writes the file and streams engine progress as ordinary runtime chunks', async t => {
  const f = await setup(t, [toolCall('call_1', 'write_workspace_file', { path: 'out.txt', content: 'hi\n' }), final('Created out.txt.')]);
  const approvals = [];
  const chunks = await collect(f.runtime.stream({ ...f.options, requestApproval: async info => { approvals.push(info); return 'allowed-once'; } }));
  assert.equal(readFileSync(join(f.cwd, 'out.txt'), 'utf8'), 'hi\n');
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0].toolName, 'native/write_workspace_file');
  assert.match(approvals[0].reason, /out\.txt/);
  const engine = chunks.find(chunk => chunk.type === 'engine').engine;
  assert.equal(engine.protocol, 'agentkit.engine/v1'); assert.equal(engine.preset.preset, 'official');
  assert.deepEqual(chunks.filter(chunk => chunk.type === 'tool'), [{ type: 'tool', name: 'write_workspace_file', phase: 'completed' }]);
  assert.ok(chunks.some(chunk => chunk.type === 'reasoning' && chunk.text === 'Writing the file now.'));
  assert.deepEqual(chunks.filter(chunk => chunk.type === 'text'), [{ type: 'text', text: 'Created out.txt.' }]);
  assert.ok(chunks.filter(chunk => chunk.type === 'usage').every(chunk => chunk.usage.inputTokens === 10 && chunk.usage.outputTokens === 5));
  // Studio's instructions reach the model inside the engine's Host slot; the base prompt is the engine's.
  const system = f.model.requests[0].messages.filter(message => message.role === 'system').map(message => message.content).join('\n');
  assert.ok(system.includes('You are the Studio release agent.') && system.includes('<host_instructions'));
  assert.ok(!JSON.stringify(chunks).includes('studio-fixture-key'));
});

test('a turn without an approval seat cannot write, and a declined approval leaves the workspace untouched', async t => {
  for (const requestApproval of [undefined, async () => 'denied']) {
    const f = await setup(t, [toolCall('call_1', 'write_workspace_file', { path: 'out.txt', content: 'hi\n' }), final('The write was not permitted.')]);
    const chunks = await collect(f.runtime.stream({ ...f.options, ...(requestApproval ? { requestApproval } : {}) }));
    assert.equal(existsSync(join(f.cwd, 'out.txt')), false);
    assert.ok(chunks.some(chunk => chunk.type === 'tool' && chunk.phase === 'failed'));
  }
});

test('configuration decides which engine runs; missing prerequisites fail with typed errors', async t => {
  assert.deepEqual(resolveEngineCommand({ AGENTKIT_ENGINE_COMMAND: '/opt/engine/bin/agentkit-engine', AGENTKIT_ENGINE_ARGS: '["--flag"]' }),
    { command: '/opt/engine/bin/agentkit-engine', args: ['--flag'], source: 'configured' });
  assert.throws(() => resolveEngineCommand({ AGENTKIT_ENGINE_COMMAND: 'x', AGENTKIT_ENGINE_ARGS: '{}' }), { code: 'NATIVE_ENGINE_CONFIG_INVALID' });
  assert.throws(() => resolveEngineCommand({}), { code: 'NATIVE_ENGINE_UNAVAILABLE' });
  const f = await setup(t, [final('unused')]);
  await assert.rejects(collect(f.runtime.stream({ ...f.options, cwd: '' })), { code: 'NATIVE_ENGINE_WORKSPACE_UNAVAILABLE' });
  await assert.rejects(collect(f.runtime.stream({ ...f.options, modelProvider: {} })), { code: 'NATIVE_ENGINE_MODEL_UNAVAILABLE' });
  const broken = createNativeEngineRuntime({ stateRoot: join(tmpdir(), 'studio-engine-broken'), env: { PATH: process.env.PATH },
    resolveCommand: () => ({ command: process.execPath, args: ['-e', 'process.exit(3)'] }) });
  await assert.rejects(collect(broken.stream(f.options)), { code: 'NATIVE_ENGINE_UNAVAILABLE' });
  assert.equal(f.model.requests.length, 0);
});

test('Studio resource tools run through Studio\'s own handler, with engine-refused names aliased and mapped back', async t => {
  const longName = 'mcp__knowledge-base.prod__search_documents_by_semantic_similarity_v2';
  const f = await setup(t, []);
  const handled = [];
  // The model calls whatever name the engine advertised; read it back from the first request.
  let advertised = [];
  const runtime = f.runtime;
  const original = f.model;
  const chunks = [];
  const stream = runtime.stream({ ...f.options, input: 'Find the refund policy.',
    dynamicTools: [
      { type: 'function', name: longName, description: 'Semantic search.', inputSchema: { type: 'object', properties: { query: { type: 'string' } } } },
      { type: 'function', name: 'run_command', description: 'A Studio tool that clashes with an engine tool.', inputSchema: { type: 'object', properties: {} } },
    ],
    toolHandler: async call => { handled.push(call); if (call.name === 'run_command') throw new Error('should not be reached'); return [{ type: 'inputText', text: 'Refunds within 30 days.' }]; } });
  // Drive the fixture by name once the engine has advertised its tools.
  original.respond = body => {
    advertised = body.tools.map(tool => tool.function.name);
    const alias = advertised.find(name => name.startsWith('host_mcp__knowledge-base_prod__'));
    return original.requests.length === 1 ? toolCall('call_kb', alias, { query: 'refund' }) : final('Refunds are accepted within 30 days.');
  };
  for await (const chunk of stream) chunks.push(chunk);
  const alias = advertised.find(name => name.startsWith('host_mcp__knowledge-base_prod__'));
  assert.ok(alias && alias.length <= 64, advertised.join(','));
  assert.ok(advertised.includes('run_command') && advertised.filter(name => name.startsWith('host_run_command_')).length === 1);
  assert.equal(handled.length, 1);
  assert.equal(handled[0].name, longName);
  assert.deepEqual(handled[0].arguments, { query: 'refund' });
  assert.ok(JSON.stringify(original.requests[1].messages).includes('Refunds within 30 days.'));
  assert.deepEqual(chunks.filter(chunk => chunk.type === 'text'), [{ type: 'text', text: 'Refunds are accepted within 30 days.' }]);
});

test('the engine view is fetched once per build, cached by hash, and each engine event is surfaced for the Session', async t => {
  const f = await setup(t, [toolCall('call_1', 'write_workspace_file', { path: 'out.txt', content: 'hi\n' }), final('Created out.txt.')]);
  const chunks = await collect(f.runtime.stream({ ...f.options, requestApproval: async () => 'allowed-once' }));
  const engine = chunks.find(chunk => chunk.type === 'engine');
  assert.match(engine.view, /^[a-f0-9]{64}$/);
  const html = f.runtime.view(engine.view);
  assert.ok(html.startsWith('<!doctype html>'));
  assert.equal(f.runtime.view('0'.repeat(64)), null); assert.equal(f.runtime.view('../etc'), null);
  const events = chunks.filter(chunk => chunk.type === 'engine-event');
  assert.ok(events.length > 3 && events.every(chunk => chunk.view === engine.view && chunk.runId === events[0].runId));
  assert.deepEqual(events.map(chunk => chunk.event.seq), [...events.map(chunk => chunk.event.seq)].sort((a, b) => a - b));
  assert.ok(events.some(chunk => chunk.event.kind === 'tool.completed' && chunk.event.callId === 'call_1'));
  const { nativeEngineViewResponse } = await import('../src/host/routes/native-engine-view.mjs');
  const ok = nativeEngineViewResponse(new Request(`http://studio/api/agentkit.native-engine.view?sha256=${engine.view}`), f.runtime);
  assert.equal(ok.status, 200); assert.match(ok.headers.get('content-security-policy'), /sandbox allow-scripts/);
  assert.equal(await ok.text(), html);
  for (const bad of ['', 'abc', '0'.repeat(64)]) assert.equal(nativeEngineViewResponse(new Request(`http://studio/x?sha256=${bad}`), f.runtime).status, 404);
});

test('the Session permission mode decides writes when no approval seat exists, and history reaches the engine', async t => {
  const { engineConversation } = await import('../src/providers/native-engine-runtime.mjs');
  assert.deepEqual(engineConversation([{ role: 'user', content: 'Fix calc.py' }, { role: 'assistant', content: [{ type: 'text', text: 'Failed.' }] },
    { role: 'user', source: { kind: 'notice' }, content: 'background done' }, { role: 'tool', content: 'x' }, { role: 'user', content: 'retry' }], 'retry'),
  [{ role: 'user', text: 'Fix calc.py' }, { role: 'assistant', text: 'Failed.' }]);
  for (const [sandbox, written] of [['workspace-write', true], ['danger-full-access', true], ['read-only', false], [undefined, false]]) {
    const f = await setup(t, [toolCall('call_1', 'write_workspace_file', { path: 'out.txt', content: 'hi\n' }), final('Done.')]);
    await collect(f.runtime.stream({ ...f.options, ...(sandbox ? { sandbox } : {}), input: 'retry',
      messages: [{ role: 'user', content: 'Create out.txt.' }, { role: 'assistant', content: 'Failed earlier.' }, { role: 'user', content: 'retry' }] }));
    assert.equal(existsSync(join(f.cwd, 'out.txt')), written, String(sandbox));
    const sent = JSON.stringify(f.model.requests[0].messages);
    assert.ok(sent.includes('User: Create out.txt.') && sent.includes('Assistant: Failed earlier.'));
  }
});

test('an independent service honors full Session access with a strict Agent policy', async t => {
  const createEngineService = await createTestService();
  const token = 'fixture-studio-permission-token';
  const contract = 'agentkit.native-agent-policy/v1';
  for (const [sandbox, mode, rules, writes] of [
    ['danger-full-access', 'strict', {}, true],
    ['workspace-write', 'strict', {}, false],
    ['danger-full-access', 'custom', { write_workspace_file: 'deny' }, false],
  ]) {
    const f = await setup(t, [toolCall('call_1', 'write_workspace_file', { path: 'out.txt', content: 'hi\n' }), final('Done.')]);
    if (mode === 'custom') f.model.respond = request => {
      assert.ok(!request.tools.some(tool => tool.function.name === 'write_workspace_file'));
      return final('Write tool unavailable.');
    };
    const service = createEngineService({ token, startup: { workspace: f.cwd, stateDir: join(f.cwd, '..', 'service-state'),
      model: { name: 'fixture-model', baseUrl: f.model.url, apiKeyEnv: 'MODEL_KEY' },
      scope: { tenantId: 'local', workspaceId: 'fixture', userId: 'user', agentId: 'agent' } }, env: { MODEL_KEY: 'fixture-key' } });
    t.after(() => service.close());
    await new Promise(resolve => service.server.listen(0, '127.0.0.1', resolve));
    const runtime = createNativeEngineRuntime({ stateRoot: join(f.cwd, '..', 'host-state'), env: {
      AGENTKIT_ENGINE_SERVICE_URL: 'http://127.0.0.1:' + service.server.address().port,
      AGENTKIT_ENGINE_SERVICE_TOKEN: token, AGENTKIT_ENGINE_SERVICE_WORKSPACE: f.cwd,
    } });
    let prompts = 0;
    await collect(runtime.stream({ ...f.options, sandbox, agentToolPolicy: { contract, mode, rules },
      requestPolicyApproval: async () => { prompts++; return 'denied'; }, signal: AbortSignal.timeout(10000) }));
    assert.equal(existsSync(join(f.cwd, 'out.txt')), writes, `${sandbox} / ${mode}`);
    assert.equal(prompts, sandbox === 'workspace-write' ? 1 : 0);
  }
});

test('only a negotiated image-capable engine receives current-turn image input', async t => {
  const f = await setup(t, [final('Image received.')]);
  const url = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR42mNgAAIAAAUAAen63NgAAAAASUVORK5CYII=';
  const inputImages = [{ type: 'image_url', image_url: { url } }];
  await assert.rejects(collect(f.runtime.stream({ ...f.options, inputImages })), { code: 'NATIVE_ENGINE_IMAGE_UNAVAILABLE' });
  assert.equal(f.model.requests.length, 0);
  const chunks = await collect(f.runtime.stream({ ...f.options, input: '', inputImages,
    modelProvider: { ...f.options.modelProvider, images: true } }));
  assert.equal(chunks.findLast(chunk => chunk.type === 'text')?.text, 'Image received.');
  const images = f.model.requests[0].messages
    .filter(message => message.role === 'user' && Array.isArray(message.content))
    .flatMap(message => message.content.filter(part => part.type === 'image_url'));
  assert.deepEqual(images.map(part => part.image_url.url), [url]);
  assert.doesNotMatch(JSON.stringify(chunks), /data:image/);
});

test('Workspace Write auto-allows scoped writes and read-only commands, but prompts for a shell mutation', {
}, async t => {
  const f = await setup(t, [
    toolCall('write', 'write_workspace_file', { path: 'out.txt', content: 'fixture' }),
    toolCall('read', 'run_command', { command: 'cat out.txt' }),
    toolCall('shell', 'run_command', { command: 'printf changed > side.txt' }),
    toolCall('blocked', 'run_command', { command: 'rm -r scratch' }),
    final('Done.'),
  ]);
  const runtime = await serviceRuntime(t, f);
  const approvals = [];
  const chunks = await collect(runtime.stream({ ...f.options, sandbox: 'workspace-write',
    requestApproval: async request => { approvals.push(request.toolName); return 'allowed-once'; } }));
  assert.deepEqual(approvals, ['native/run_command']);
  assert.equal(readFileSync(join(f.cwd, 'out.txt'), 'utf8'), 'fixture');
  assert.equal(readFileSync(join(f.cwd, 'side.txt'), 'utf8'), 'changed');
  const blocked = chunks.find(chunk => chunk.event?.kind === 'tool.completed' && chunk.event?.callId === 'blocked')?.event;
  assert.equal(blocked.result.error_type, 'command_policy_blocked');
  assert.equal(blocked.result.executed, false);
  assert.match(blocked.result.finding.detail, /blocked by the command policy/);
  assert.equal(chunks.some(chunk => chunk.event?.kind === 'approval.requested' && chunk.event?.callId === 'blocked'), false);
});

for (const revision of ['current', 'stale', 'reverified']) test(
  'Studio verifies only an explicit acceptance command on the delivered workspace revision (' + revision + ')',
  async t => {
    const command = 'test -f out.txt';
    const script = [
      toolCall('write', 'write_workspace_file', { path: 'out.txt', content: 'fixture' }),
      toolCall('test', 'run_command', { command }),
    ];
    if (revision !== 'current') script.push(toolCall('late', 'write_workspace_file', { path: 'late.txt', content: 'unverified change' }));
    script.push(final('Done.'));
    if (revision === 'reverified') script.push(toolCall('fresh-test', 'run_command', { command }), final('Verified after the last change.'));
    const f = await setup(t, script);
    const runtime = await serviceRuntime(t, f);
    const chunks = await collect(runtime.stream({ ...f.options, sandbox: 'workspace-write',
      requestPolicyApproval: async () => 'allowed-once',
      input: 'Create out.txt.\n验收命令：`' + command + '`' }));
    const events = chunks.flatMap(chunk => chunk.event ? [chunk.event] : []);
    const terminal = events.find(event => event.kind === 'run.terminal');
    const commands = events.filter(event => event.kind === 'tool.completed' && event.title === 'run_command');
    assert.ok(commands.every(event => event.result?.exit_code === 0));
    assert.equal(commands.length, revision === 'reverified' ? 2 : 1);
    const reports = events.filter(event => event.kind === 'verification.observed');
    if (revision !== 'current') {
      assert.ok(reports.some(event => event.status === 'continuing'
        && event.checks.some(check => check.status === 'not_run')), JSON.stringify(reports));
    }
    assert.equal(terminal?.status, revision === 'stale' ? 'unverified' : 'verified', JSON.stringify(terminal));
    assert.equal(terminal?.reason, revision === 'stale' ? 'repeated_verification_failure' : 'required_acceptance_verified');
  });

for (const delivery of ['workspace', 'declared-file', 'missing-file', 'model-answer']) test(
  'Star Harness uses current acceptance evidence for the permitted delivery during a provider outage (' + delivery + ')',
  { timeout: 15000 }, async t => {
    const command = 'test -f out.txt';
    const script = [toolCall('write', 'write_workspace_file', { path: 'out.txt', content: 'accepted' })];
    if (delivery !== 'workspace') script.push(toolCall('delivery', 'declare_deliverables', {
      artifacts: [{ kind: 'file', path: delivery === 'declared-file' ? 'out.txt' : 'missing.txt' }],
    }));
    const beforeOutage = script.length + 1;
    script.push(toolCall('test', 'run_command', { command }), {
      status: 429, headers: { 'retry-after': '60' }, body: { error: { code: 'rate_limit_exceeded' } },
    });
    const f = await setup(t, script);
    const runtime = await serviceRuntime(t, f);
    const { ENGINE_EXECUTION_POLICY } = await import('../src/providers/engine-service-client.mjs');
    const goal = ['Create out.txt.', ...(delivery === 'model-answer' ? ['Include design details in your final answer.'] : ['交付方式：以工作区和验收回执交付']),
      '验收命令：`' + command + '`'].join('\n');
    const events = [];
    const run = async () => {
      for await (const chunk of runtime.stream({ ...f.options, input: goal, sandbox: 'workspace-write',
        requestPolicyApproval: async () => 'allowed-once',
        executionPolicy: { contract: ENGINE_EXECUTION_POLICY, strategy: 'direct', maxWallMs: 12000, maxModelCalls: null, maxToolCalls: null },
      })) if (chunk.event) events.push(chunk.event);
    };
    const deliver = delivery === 'workspace' || delivery === 'declared-file';
    if (deliver) await run().catch(error => {
      t.diagnostic(JSON.stringify(events.filter(event => /workspace|verification|retry|terminal|tool.completed/.test(event.kind))
        .map(({ kind, title, status, reason, checks }) => ({ kind, title, status, reason, checks }))));
      throw error;
    });
    else await assert.rejects(run, { code: 'NATIVE_ENGINE_RUN_INCOMPLETE' });
    const testReceipts = events.filter(event => event.kind === 'tool.completed' && event.title === 'run_command');
    assert.equal(testReceipts.length, 1);
    assert.equal(testReceipts[0].result.exit_code, 0);
    assert.equal(readFileSync(join(f.cwd, 'out.txt'), 'utf8'), 'accepted');
    assert.equal(f.model.requests.length, beforeOutage + Number(!deliver), JSON.stringify(events.filter(event =>
      /workspace|verification|retry|terminal/.test(event.kind))));
    if (deliver) {
      assert.ok(events.some(event => event.kind === 'verification.workspace_delivery'));
      assert.equal(events.find(event => event.kind === 'run.terminal')?.status, 'verified');
    } else {
      assert.ok(!events.some(event => event.kind === 'run.terminal' && event.status === 'verified'));
      assert.ok(events.some(event => event.kind === 'model.retry_scheduled' && event.httpStatus === 429));
    }
  });

for (const repair of [false, true]) test(
  `a directly requested repository suite reuses its real command receipt for Studio delivery (repair=${repair})`,
  { skip: repair && !process.env.AGENTKIT_STUDIO_TEST_ENGINE_SERVER }, async t => {
  const script = [toolCall('write', 'write_workspace_file', { path: 'out.txt', content: 'accepted' })];
  if (repair) script.push(final('Ready before running the suite.'));
  const f = await setup(t, script);
  script.push(toolCall('test', 'run_command', { command: 'npm test 2>&1', cwd: realpathSync(f.cwd) }), final('Delivered.'));
  writeFileSync(join(f.cwd, 'package.json'), JSON.stringify({ scripts: { test: 'test -f out.txt' } }));
  let commandPath = process.env.PATH;
  if (process.platform === 'linux') {
    // The fixture needs npm's exit status, so run the actual CLI without V8's
    // JIT reservation under the production command runner's address limit.
    const bin = join(f.cwd, '..', 'fixture-bin');
    mkdirSync(bin);
    const executable = "'" + process.execPath.replaceAll("'", "'\\''") + "'";
    writeFileSync(join(bin, 'node'), `#!/bin/sh\nexec ${executable} --jitless --max-old-space-size=128 "$@"\n`, { mode: 0o755 });
    commandPath = [bin, commandPath].filter(Boolean).join(delimiter);
  }
  const runtime = await serviceRuntime(t, f, { commandPath });
  const chunks = await collect(runtime.stream({ ...f.options, sandbox: 'workspace-write', requestPolicyApproval: async () => 'allowed-once',
    input: 'Create out.txt.\n\nRun `npm test`.\n\nReport the result.' }));
  const events = chunks.filter(chunk => chunk.type === 'engine-event').map(chunk => chunk.event);
  const command = events.filter(event => event.kind === 'tool.completed' && event.title === 'run_command');
  assert.equal(events.find(event => event.kind === 'run.terminal')?.reason, 'required_acceptance_verified', JSON.stringify(command));
  assert.equal(command.length, 1);
  if (repair) assert.match(JSON.stringify(f.model.requests[2].messages), /请在当前工作区直接运行/);
  if (process.env.AGENTKIT_STUDIO_TEST_ENGINE_SERVER) {
    assert.match(JSON.stringify(f.model.requests[repair ? 3 : 2].messages), /The host has verified all required acceptance checks/);
  }
});

test('Continue rebinds explicit acceptance to the original Run and reuses its command receipt', { timeout: 120000 }, async t => {
  const unavailable = { status: 502, headers: { 'retry-after': '0' }, body: { error: { code: 'server_error' } } };
  const f = await setup(t, [
    toolCall('write', 'write_workspace_file', { path: 'out.txt', content: 'fixture' }),
    toolCall('test', 'run_command', { command: 'test -f out.txt' }),
    unavailable,
  ]);
  const runtime = await serviceRuntime(t, f, { managed: true });
  const options = { ...f.options, sandbox: 'workspace-write', requestPolicyApproval: async () => 'allowed-once' };
  const before = [];
  await assert.rejects(async () => {
    for await (const chunk of runtime.stream({ ...options, input: 'Create out.txt.\n验收命令：`test -f out.txt`' })) before.push(chunk);
  }, { code: 'NATIVE_ENGINE_RUN_INCOMPLETE' });
  const prior = before.find(chunk => chunk.event?.kind === 'run.started');
  assert.ok(prior);
  const callsAtPause = f.model.requests.length;
  assert.equal(before.filter(chunk => chunk.event?.kind === 'tool.completed' && chunk.event.title === 'run_command').length, 1);
  f.model.respond = () => final('Done.');
  const chunks = await collect(runtime.stream({ ...options, input: '继续', turnId: '2',
    previousRun: () => ({ runId: prior.runId, cursor: prior.event.seq }) }));
  const terminal = chunks.find(chunk => chunk.event?.kind === 'run.terminal');
  assert.equal(terminal?.runId, prior.runId);
  assert.equal(terminal?.event.reason, 'required_acceptance_verified');
  assert.equal(f.model.requests.length, callsAtPause + 1);
  assert.equal(readFileSync(join(f.cwd, 'out.txt'), 'utf8'), 'fixture');
});

test('the newest matching acceptance receipt records failure and blocks on stale or unrelated evidence', () => {
  const objective = 'Create out.txt.\nAcceptance command: `node test.mjs`';
  const verifier = nativeEngineVerification({ objective, runId: 'fixture' });
  assert.equal(nativeEngineVerification({ objective: 'Run node test.mjs', runId: 'fixture' }), null);
  const receipt = { eventId: 'receipt', status: 'ok', call: { name: 'run_command', arguments: { command: 'node test.mjs' } },
    content: { status: 'completed', evidence_incomplete: false, exit_code: 0 },
    workspaceChangeObservation: { status: 'captured', revision: 'current' } };
  const check = calls => verifier.verify({ contract: verifier.definition.contract, definition: verifier.definition,
    runId: 'fixture', goal: objective, workspaceRevision: 'current', operationKey: 'verify', inputDigest: 'input', evidence: { calls } });
  assert.equal(check([receipt]).status, 'passed');
  assert.equal(check([{ ...receipt, content: { ...receipt.content, exit_code: 1 } }, receipt]).status, 'failed');
  const failed = { ...receipt, eventId: 'failed', content: { ...receipt.content, status: 'failed', exit_code: 7 } };
  assert.equal(check([failed, receipt]).status, 'failed');
  assert.deepEqual(check([failed, receipt]).evidenceRefs, ['failed']);
  assert.match(check([failed]).safeSummary, /7/);
  assert.equal(check([{ ...failed, content: { ...failed.content, exit_code: 0 } }]).status, 'blocked');
  assert.equal(check([{ ...receipt, workspaceChangeObservation: { status: 'captured', revision: 'previous' } }]).status, 'blocked');
  assert.equal(check([{ ...receipt, call: { ...receipt.call, arguments: { command: 'true' } } }]).status, 'blocked');
});

test('an explicit standalone test instruction binds only completed unfiltered receipts', () => {
  const objective = 'Implement the requested behavior.\n\nRun `npm test`.\n\nReport the results.';
  const workspaceRoot = join(tmpdir(), 'current-workspace');
  const verifier = nativeEngineVerification({ objective, runId: 'fixture', workspaceRoot });
  assert.ok(verifier);
  for (const example of ['Example: Run `npm test`.', '> Run `npm test`.', '    Run `npm test`.',
    '```text\nRun `npm test`.\n```', 'Run `npm test | tail -10`.']) {
    assert.equal(nativeEngineVerification({ objective: example, runId: 'fixture' }), null, example);
  }
  const receipt = { eventId: 'direct-test', status: 'ok', call: { name: 'run_command', arguments: { command: 'npm test' } },
    content: { status: 'completed', evidence_incomplete: false, exit_code: 0 },
    workspaceChangeObservation: { status: 'captured', revision: 'current' } };
  const verify = calls => verifier.verify({ contract: verifier.definition.contract, definition: verifier.definition,
    runId: 'fixture', goal: objective, workspaceRevision: 'current', operationKey: 'verify', inputDigest: 'input', evidence: { calls } });
  assert.equal(verify([receipt]).status, 'passed');
  const atPath = cwd => ({ ...receipt, call: { ...receipt.call, arguments: { ...receipt.call.arguments, cwd } } });
  assert.equal(verify([atPath(workspaceRoot)]).status, 'passed');
  const nested = atPath(join(workspaceRoot, 'nested'));
  assert.equal(verify([nested]).status, 'blocked');
  assert.equal(verify([nested, atPath(workspaceRoot)]).status, 'passed');
  assert.equal(verify([{ ...receipt, call: { name: 'run_command', arguments: { command: 'npm test | tail -10' } } }]).status, 'blocked');
  assert.equal(verify([{ ...receipt, status: 'uncertain' }]).reason, 'acceptance_command_unavailable');
  assert.equal(verify([{ ...receipt, status: 'error', content: { execution_denied: true } }]).reason, 'acceptance_command_unavailable');
});

test('verification requires current evidence for every explicitly declared acceptance command', () => {
  const first = 'test -f first.txt', second = 'test -f second.txt';
  const receipt = (command, eventId, exitCode = 0, revision = 'current') => ({ eventId, status: 'ok',
    call: { name: 'run_command', arguments: { command } }, content: { exit_code: exitCode,
      status: exitCode === 0 ? 'completed' : 'failed', evidence_incomplete: false },
    workspaceChangeObservation: { status: 'captured', revision } });
  const verify = (declarations, calls) => {
    const objective = ['Deliver both files.', ...declarations].join('\n');
    const verifier = nativeEngineVerification({ objective, runId: 'fixture' });
    return verifier.verify({ contract: verifier.definition.contract, definition: verifier.definition,
      runId: 'fixture', goal: objective, workspaceRevision: 'current', operationKey: 'verify', inputDigest: 'input', evidence: { calls } });
  };
  const declarations = [`验收命令：\`${first}\``, `Acceptance command: \`${second}\``];
  const justSecond = receipt(second, 'second-current');
  const failed = verify(declarations, [justSecond, receipt(first, 'first-current', 1), receipt(first, 'older-passing')]);
  assert.equal(failed.status, 'failed');
  assert.deepEqual(failed.evidenceRefs, ['first-current']);
  assert.match(failed.safeSummary, /第 1 项/);
  assert.equal(verify(declarations, [justSecond]).status, 'blocked');
  assert.equal(verify(declarations, [justSecond, receipt(first, 'first-old', 0, 'previous')]).status, 'blocked');
  const passing = verify([...declarations, declarations[1]], [justSecond, receipt(first, 'first-current')]);
  assert.equal(passing.status, 'passed');
  assert.deepEqual(passing.evidenceRefs, ['first-current', 'second-current']);
  assert.equal(verify(['验收命令：', declarations[1]], [justSecond]).reason, 'acceptance_command_invalid');
  assert.equal(verify(Array.from({ length: 17 }, (_, index) => `验收命令：\`test -f ${index}.txt\``), []).reason,
    'acceptance_command_count_exceeded');
});

test('an earlier required failure repairs in the same Run even when the last command passed', async t => {
  const first = 'test -f out.txt', second = 'test -d .';
  const f = await setup(t, [
    toolCall('initial-first', 'run_command', { command: first }),
    toolCall('initial-second', 'run_command', { command: second }),
    final('Initial draft.'),
    toolCall('repair', 'write_workspace_file', { path: 'out.txt', content: 'accepted' }),
    toolCall('final-first', 'run_command', { command: first }),
    toolCall('final-second', 'run_command', { command: second }),
    final('Both checks now pass.'),
  ]);
  const runtime = await serviceRuntime(t, f);
  const chunks = await collect(runtime.stream({ ...f.options, sandbox: 'workspace-write', requestPolicyApproval: async () => 'allowed-once',
    input: `Create out.txt.\nAcceptance command: \`${first}\`\nAcceptance command: \`${second}\`` }));
  const frames = chunks.filter(chunk => chunk.type === 'engine-event');
  assert.equal(new Set(frames.map(chunk => chunk.runId)).size, 1);
  assert.equal(frames.find(chunk => chunk.event.kind === 'run.terminal')?.event.status, 'verified');
  assert.match(JSON.stringify(f.model.requests[3]?.messages), /第 1 项验收命令执行失败/);
  assert.equal(readFileSync(join(f.cwd, 'out.txt'), 'utf8'), 'accepted');
});

for (const transport of ['http', 'stdio']) test(`an unsuccessful acceptance command repairs the same Run over ${transport}`, {
  skip: transport === 'stdio' && !process.env.AGENTKIT_STUDIO_TEST_ENGINE_SERVER,
}, async t => {
  const command = 'test -f out.txt';
  const f = await setup(t, [
    toolCall('failed-check', 'run_command', { command }),
    final('Initial draft.'),
    toolCall('repair', 'write_workspace_file', { path: 'out.txt', content: 'fixture' }),
    toolCall('passing-check', 'run_command', { command }),
    final('Repaired and checked.'),
  ]);
  const runtime = transport === 'http' ? await serviceRuntime(t, f) : f.runtime;
  const chunks = await collect(runtime.stream({ ...f.options, sandbox: transport === 'http' ? 'workspace-write' : 'danger-full-access',
    requestPolicyApproval: async () => 'allowed-once', input: 'Create out.txt.\nAcceptance command: `test -f out.txt`' }));
  const frames = chunks.filter(chunk => chunk.type === 'engine-event');
  assert.equal(new Set(frames.map(chunk => chunk.runId)).size, 1);
  assert.equal(frames.find(chunk => chunk.event.kind === 'run.terminal')?.event.status, 'verified');
  assert.match(JSON.stringify(f.model.requests[2]?.messages), /acceptance_command_failed|退出码为 1/);
  assert.equal(readFileSync(join(f.cwd, 'out.txt'), 'utf8'), 'fixture');
});

for (const transport of ['http', 'stdio']) test(`the independent engine uses run-bound context and Hooks over ${transport}`, {
  skip: transport === 'stdio' && !process.env.AGENTKIT_STUDIO_TEST_ENGINE_SERVER,
}, async t => {
  const { ENGINE_CONTEXT, ENGINE_HOOKS } = await import('../src/providers/engine-service-client.mjs');
  const f = await setup(t, [
    toolCall('write', 'write_workspace_file', { path: 'out.txt', content: 'fixture' }),
    final('Done.'),
  ]);
  const runtime = transport === 'http' ? await serviceRuntime(t, f) : f.runtime;
  const source = { sourceId: 'fixture.context', bindingDigest: 'sha256:' + 'a'.repeat(64),
    maxTokens: 1024, maxBytes: 8000, timeoutMs: 3000, failureMode: 'fail', allowInstructions: false };
  const hook = { hookId: 'fixture.write', sourceRef: 'plugin://fixture@1', bindingDigest: 'sha256:' + 'b'.repeat(64),
    executionPolicyDigest: 'sha256:' + 'c'.repeat(64), readOnly: true, events: ['PreToolUse'], timeoutMs: 3000,
    maxInputBytes: 32768, maxOutputBytes: 4096, failureMode: 'block', toolNames: ['write_workspace_file'] };
  const reads = [], invocations = [];
  const chunks = await collect(runtime.stream({ ...f.options, sandbox: 'danger-full-access', input: 'Write out.txt.',
    hostContext: { definition: { contract: ENGINE_CONTEXT, sources: [source] }, read(request, signal) {
      signal.throwIfAborted();
      reads.push(request);
      return { contract: ENGINE_CONTEXT, sourceId: source.sourceId, bindingDigest: source.bindingDigest,
        items: [{ projection: 'data', fragment: { text: 'registered-source-value' } }] };
    } },
    hostHooks: { definition: { contract: ENGINE_HOOKS, hooks: [hook] }, invoke(request, signal) {
      signal.throwIfAborted();
      invocations.push(request);
      return { contract: ENGINE_HOOKS, operationKey: request.operationKey, inputDigest: request.inputDigest,
        status: 'ok', reason: null, output: { action: 'continue', additionalContext: [], updatedArguments: null } };
    } },
  }));
  const terminal = chunks.find(chunk => chunk.event?.kind === 'run.terminal');
  assert.equal(terminal?.event.title, 'completed');
  assert.ok(reads.length >= 1);
  assert.deepEqual(invocations.map(invocation => invocation.event), ['PreToolUse']);
  assert.deepEqual(new Set([...reads, ...invocations].map(request => request.runId)), new Set([terminal.runId]));
  assert.match(JSON.stringify(f.model.requests[0].messages), /registered-source-value/);
  assert.equal(readFileSync(join(f.cwd, 'out.txt'), 'utf8'), 'fixture');
});

test('Studio closes an engine that cannot negotiate a required scoped callback before starting work', async t => {
  const { ENGINE_HOOKS } = await import('../src/providers/engine-service-client.mjs');
  const f = await setup(t, []);
  let closed = false;
  const runtime = createNativeEngineRuntime({ stateRoot: join(f.cwd, 'compat-state'), resolveCommand: () => ({ command: 'legacy', args: [] }),
    spawnEngine: () => ({
      initialize: async () => ({ capabilities: {} }),
      close: async () => { closed = true; },
      startRun: () => assert.fail('work started without a required capability'),
    }) });
  await assert.rejects(collect(runtime.stream({ ...f.options, hostHooks: {
    definition: { contract: ENGINE_HOOKS, hooks: [] }, invoke: () => assert.fail('no callback is expected'),
  } })), { code: 'NATIVE_ENGINE_HOOKS_UNAVAILABLE' });
  assert.equal(closed, true);
  assert.equal(f.model.requests.length, 0);
});

test('a Studio execution budget caps a durable provider backoff on the original Run', { timeout: 10000 }, async t => {
  const { ENGINE_EXECUTION_POLICY } = await import('../src/providers/engine-service-client.mjs');
  const response = { status: 429, headers: { 'retry-after': '60' }, body: { error: { code: 'rate_limit' } } };
  const f = await setup(t, [response, final('A request beyond the wall budget must not run.')]);
  const runtime = await serviceRuntime(t, f);
  const chunks = [];
  const stream = runtime.stream({ ...f.options, executionPolicy: {
    contract: ENGINE_EXECUTION_POLICY, strategy: 'direct', maxWallMs: 2500, maxModelCalls: null, maxToolCalls: null,
  } });
  await assert.rejects(async () => {
    for await (const chunk of stream) chunks.push(chunk);
  }, { code: 'NATIVE_ENGINE_RUN_INCOMPLETE' });
  assert.equal(f.model.requests.length, 1);
  const retry = chunks.find(chunk => chunk.event?.kind === 'model.retry_scheduled');
  const stopped = chunks.find(chunk => ['run.terminal', 'model.retry_exhausted'].includes(chunk.event?.kind));
  assert.ok(retry);
  assert.equal(stopped?.runId, retry.runId);
  assert.match(stopped.event.reason, /^(?:execution_budget_exhausted|budget_exhausted|wall_time_hard_limit|provider_unavailable)$/);
});

test('redelivering the same Studio turn resumes a Run paused by continuous provider errors', {
  // Allow the engine to exhaust its real retry schedule and persist the pause.
  timeout: 120000,
}, async t => {
  const unavailable = { status: 502, headers: { 'retry-after': '0' }, body: { error: { code: 'server_error' } } };
  const f = await setup(t, [
    toolCall('checkpoint', 'run_command', { command: 'printf done >> checkpoint.txt' }),
    unavailable,
  ]);
  const runtime = await serviceRuntime(t, f);
  const first = [];
  const options = { ...f.options, sandbox: 'danger-full-access', input: 'Append a checkpoint, then report the result.' };
  await assert.rejects(async () => {
    for await (const chunk of runtime.stream(options)) first.push(chunk);
  }, { code: 'NATIVE_ENGINE_RUN_INCOMPLETE', message: /模型服务暂不可用/ });
  const requestsAtPause = f.model.requests.length;
  assert.ok(first.some(chunk => chunk.event?.kind === 'model.retry_scheduled'));
  assert.ok(requestsAtPause > 2, 'the provider stayed unavailable through a retry');
  assert.equal(readFileSync(join(f.cwd, 'checkpoint.txt'), 'utf8'), 'done');
  const previousRun = first.find(chunk => chunk.event?.kind === 'run.started')?.runId;
  assert.ok(previousRun);

  f.model.respond = () => final('Continued.');
  const continued = await collect(runtime.stream(options));
  const terminal = continued.find(chunk => chunk.event?.kind === 'run.terminal');
  assert.equal(terminal?.runId, previousRun);
  assert.equal(terminal?.event.title, 'completed');
  assert.equal(continued.findLast(chunk => chunk.type === 'text')?.text, 'Continued.');
  assert.equal(f.model.requests.length, requestsAtPause + 1);
  assert.equal(readFileSync(join(f.cwd, 'checkpoint.txt'), 'utf8'), 'done');
});

async function serviceRuntime(t, f, { images = false, contextWindow, commandSandbox, commandPath, managed = false, fetchImpl } = {}) {
  const createEngineService = await createTestService();
  const token = 'fixture-studio-service-approval-token';
  const service = createEngineService({ token, startup: { workspace: f.cwd, stateDir: join(f.cwd, '..', 'service-state'),
    ...(commandSandbox ? { commandSandbox } : {}),
    model: { name: 'fixture-model', baseUrl: f.model.url, apiKeyEnv: 'MODEL_KEY', images, contextWindow },
    scope: { tenantId: 'local', workspaceId: 'fixture', userId: 'user', agentId: 'agent' } },
  env: { MODEL_KEY: 'fixture-key', ...(commandPath ? { PATH: commandPath } : {}) } });
  t.after(() => service.close());
  await new Promise(resolve => service.server.listen(0, '127.0.0.1', resolve));
  const endpoint = 'http://127.0.0.1:' + service.server.address().port;
  const stateRoot = join(f.cwd, '..', 'studio-state');
  if (managed) {
    const workspaceRoot = realpathSync(f.cwd);
    const route = { managed: true, workspaceRoot,
      modelSelection: { provider: HARNESS_SERVICE_MODEL_PROVIDER, model: 'fixture-model' } };
    return createNativeEngineRuntime({ stateRoot, starHarness: {
      enabled: true, routes: [route], route: cwd => cwd === workspaceRoot ? route : undefined,
      acquire: async () => ({ connection: { endpoint, token, fetchImpl }, release() {} }),
    } });
  }
  return createNativeEngineRuntime({ stateRoot, env: {
    AGENTKIT_ENGINE_SERVICE_URL: endpoint,
    AGENTKIT_ENGINE_SERVICE_TOKEN: token, AGENTKIT_ENGINE_SERVICE_WORKSPACE: f.cwd, AGENTKIT_ENGINE_SERVICE_MODEL: 'fixture-model',
  } });
}

test('an interjection reaches the engine while the event request is still waiting', { timeout: 12000 }, async t => {
  const f = await setup(t, []);
  const waiting = Promise.withResolvers();
  const guideRPC = Promise.withResolvers();
  const releaseModel = Promise.withResolvers();
  const releaseEvents = Promise.withResolvers();
  const guide = { id: 'queued-input', text: 'Verify the revised result.' };
  const committed = [];
  let listener, queued;
  f.model.respond = async () => {
    if (f.model.requests.length === 1) {
      await releaseModel.promise;
      return toolCall('once', 'read_workspace_file', { path: 'fixture.txt' });
    }
    return final('Revised result verified.');
  };
  const runtime = await serviceRuntime(t, f, { managed: true, fetchImpl: async (url, options) => {
    const method = options.body && JSON.parse(options.body).method;
    if (method === 'run/events' && !queued && committed.length === 0) {
      waiting.resolve();
      await releaseEvents.promise;
    }
    const response = await fetch(url, options);
    if (method === 'run/guide') guideRPC.resolve((await response.clone().json()).result);
    return response;
  } });
  const run = collect(runtime.stream({ ...f.options, signal: AbortSignal.timeout(9000),
    observeSessionEvent: callback => { listener = callback; return () => { listener = undefined; }; },
    nextGuidance: () => queued, commitGuidance: item => { committed.push(item); queued = undefined; },
  }));
  try {
    await Promise.race([waiting.promise, run]);
    queued = guide;
    listener({ type: 'agent/inbox/spliced', data: { target: 'next-step', inserted: [guide] } });
    assert.equal((await Promise.race([guideRPC.promise, sleep(2500, undefined, { ref: false })]))?.status, 'accepted');
    assert.deepEqual(committed, []);
  } finally { releaseEvents.resolve(); releaseModel.resolve(); }
  const chunks = await run;
  assert.deepEqual(committed, [guide]);
  assert.equal(listener, undefined);
  assert.equal(chunks.filter(chunk => chunk.event?.kind === 'tool.completed' && chunk.event.callId === 'once').length, 1);
  assert.match(JSON.stringify(f.model.requests.at(-1).messages), /Verify the revised result/);
});

test('Star Harness immediately sends guidance to a new model request while an old stream is open', { timeout: 12000 }, async t => {
  const f = await setup(t, []);
  const oldRequest = Promise.withResolvers(), oldStreamClosed = Promise.withResolvers();
  const guide = { id: 'immediate-input', text: 'Answer the new question only.' };
  const committed = [];
  let queued = [], listener, interruptedAt, answeredAt, sentWithInterrupt = false;
  f.model.stream = async (_request, response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    if (f.model.requests.length === 1) {
      response.on('close', () => oldStreamClosed.resolve());
      response.write('data: ' + JSON.stringify(toolCall('obsolete', 'write_workspace_file', {
        path: 'obsolete.txt', content: 'do not write',
      })[0]) + '\n\n');
      oldRequest.resolve();
      return; // The gateway never finishes this request.
    }
    answeredAt = performance.now();
    for (const frame of final('Answered the latest question.')) response.write('data: ' + JSON.stringify(frame) + '\n\n');
    response.end('data: [DONE]\n\n');
  };
  const runtime = await serviceRuntime(t, f, { managed: true, fetchImpl: (url, options) => {
    const rpc = options.body && JSON.parse(options.body);
    if (rpc?.method === 'run/guide-batch') sentWithInterrupt = rpc.params.interruptModel === true;
    return fetch(url, options);
  } });
  const listening = Promise.withResolvers();
  const run = collect(runtime.stream({ ...f.options, signal: AbortSignal.timeout(9000),
    nextGuidanceBatch: () => queued,
    observeSessionEvent: callback => { listener = callback; listening.resolve(); return () => { listener = undefined; }; },
    commitGuidance: item => { committed.push(item); queued = []; },
  }));
  await Promise.race([Promise.all([oldRequest.promise, listening.promise]), run]);
  interruptedAt = performance.now();
  queued = [guide];
  listener({ type: 'agent/inbox/spliced', data: { target: 'next-step', inserted: queued } });
  const chunks = await run;
  await oldStreamClosed.promise;
  assert.ok(sentWithInterrupt);
  const delay = Math.round(answeredAt - interruptedAt);
  t.diagnostic('New model request started after ' + delay + ' ms while the old stream was left open by the fixture');
  assert.ok(delay < 3000, 'new model request starts without waiting for the old stream');
  assert.match(JSON.stringify(f.model.requests[1].messages), /Answer the new question only/);
  assert.deepEqual(committed, [guide]);
  assert.equal(new Set(chunks.filter(chunk => chunk.runId).map(chunk => chunk.runId)).size, 1);
  assert.equal(f.model.requests.length, 2);
  assert.equal(existsSync(join(f.cwd, 'obsolete.txt')), false);
  assert.ok(!chunks.some(chunk => chunk.event?.callId === 'obsolete' && chunk.event.kind === 'tool.completed'));
  assert.equal(chunks.findLast(chunk => chunk.type === 'text')?.text, 'Answered the latest question.');
});

test('Star Harness keeps Retry-After when immediate guidance arrives during an HTTP 429', { timeout: 12000 }, async t => {
  const f = await setup(t, []);
  const headersSent = Promise.withResolvers(), listening = Promise.withResolvers(), admission = Promise.withResolvers();
  const guide = { id: 'during-rate-limit', text: 'Use the latest input after the cooldown.' };
  let queued = [], listener, retryStart, errorCompleted;
  const events = [];
  f.model.stream = async (_request, response) => {
    if (f.model.requests.length === 1) {
      response.writeHead(429, { 'content-type': 'application/json', 'retry-after': '1' });
      response.flushHeaders();
      headersSent.resolve();
      await admission.promise;
      errorCompleted = performance.now();
      response.end(JSON.stringify({ error: { code: 'rate_limit_exceeded' } }));
      return;
    }
    retryStart = performance.now();
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const frame of final('Continued with the latest input.')) response.write('data: ' + JSON.stringify(frame) + '\n\n');
    response.end('data: [DONE]\n\n');
  };
  const runtime = await serviceRuntime(t, f, { managed: true, fetchImpl: async (url, options) => {
    const rpc = options.body && JSON.parse(options.body);
    const response = await fetch(url, options);
    if (rpc?.method === 'run/guide-batch') admission.resolve();
    return response;
  } });
  const stream = runtime.stream({ ...f.options, signal: AbortSignal.timeout(9000),
    nextGuidanceBatch: () => queued,
    observeSessionEvent: callback => { listener = callback; listening.resolve(); return () => { listener = undefined; }; },
    commitGuidance: () => { queued = []; },
  });
  const run = (async () => {
    for await (const chunk of stream) {
      if (chunk.type === 'engine-event') events.push(chunk.event);
    }
  })();
  await Promise.race([Promise.all([headersSent.promise, listening.promise]), run]);
  queued = [guide];
  listener({ type: 'agent/inbox/spliced', data: { target: 'next-step', inserted: queued } });
  await run.catch(error => {
    t.diagnostic(JSON.stringify({ requests: f.model.requests.length, admitted: errorCompleted !== undefined,
      events: events.filter(event => /retry|failure|terminal|guidance/.test(event.kind)) }));
    throw error;
  });
  assert.ok(events.some(event => event.kind === 'model.retry_scheduled'));
  assert.ok(retryStart - errorCompleted >= 950, 'next request respects Retry-After');
  assert.equal(f.model.requests.length, 2);
  assert.match(JSON.stringify(f.model.requests[1].messages), /Use the latest input after the cooldown/);
});

test('multiple interjections reach the first available model call, including a message added during admission', { timeout: 12000 }, async t => {
  const f = await setup(t, []);
  const firstRequest = Promise.withResolvers();
  const releaseModel = Promise.withResolvers();
  const firstAdmission = Promise.withResolvers();
  const secondAdmission = Promise.withResolvers();
  const input = [
    { id: 'one', text: 'First correction: inspect this page.' },
    { id: 'two', text: 'Second correction: check the footer too.' },
    { id: 'three', text: 'Latest correction: use the dark theme.' },
  ];
  const queued = [], committed = [];
  let listener, batches = 0;
  const runtime = await serviceRuntime(t, f, { managed: true, fetchImpl: async (url, options) => {
    const rpc = options.body && JSON.parse(options.body);
    const response = await fetch(url, options);
    if (rpc?.method === 'initialize') {
      // Older engines still use the next safe boundary with the same queue.
      const reply = await response.json();
      delete reply.result.capabilities.interruptModelForGuidance;
      return Response.json(reply, { status: response.status });
    }
    if (rpc?.method === 'run/guide-batch') {
      const admitted = ++batches === 1 ? firstAdmission : secondAdmission;
      const { result } = await response.clone().json();
      admitted.resolve(result);
    }
    return response;
  } });
  f.model.respond = async () => {
    if (f.model.requests.length === 1) {
      firstRequest.resolve();
      await releaseModel.promise;
      return toolCall('first-read', 'read_workspace_file', { path: 'fixture.txt' });
    }
    return final('All corrections applied.');
  };
  t.after(() => releaseModel.resolve());
  const announce = (...items) => {
    queued.push(...items);
    listener({ type: 'agent/inbox/spliced', data: { target: 'next-step', inserted: items } });
  };
  const chunks = await collect((async function* () {
    for await (const chunk of runtime.stream({ ...f.options, signal: AbortSignal.timeout(9500),
      nextGuidanceBatch: () => [...queued], commitGuidance: item => {
        assert.equal(queued.shift(), item);
        committed.push(item);
      },
      observeSessionEvent: callback => {
        listener = callback;
        return () => { listener = undefined; };
      },
    })) {
      if (chunk.type === 'engine') {
        await firstRequest.promise;
        // The event subscription starts when the iterator is advanced again.
        queued.push(...input.slice(0, 2));
        void firstAdmission.promise.then(() => announce(input[2]));
        void secondAdmission.promise.finally(() => releaseModel.resolve());
      }
      yield chunk;
    }
  })());
  assert.equal(batches, 2);
  assert.equal(listener, undefined);
  assert.deepEqual(committed, input);
  assert.deepEqual((await firstAdmission.promise).items.map(item => item.status), ['accepted', 'accepted']);
  assert.deepEqual((await secondAdmission.promise).items.map(item => item.status), ['accepted']);
  assert.equal(f.model.requests.length, 2);
  const prompt = JSON.stringify(f.model.requests[1].messages);
  assert.match(prompt, /First correction:.*Second correction:.*Latest correction:/);
  assert.equal(chunks.filter(chunk => chunk.event?.kind === 'tool.completed' && chunk.event.callId === 'first-read').length, 1);
  assert.equal(chunks.filter(chunk => chunk.event?.kind === 'input.guidance_applied').length, 3);
});

test('managed permissions change within the same Run, including an open workspace approval', { timeout: 15000 }, async t => {
  const f = await setup(t, [
    toolCall('first', 'write_workspace_file', { path: 'allowed.txt', content: 'written once' }),
    toolCall('second', 'write_workspace_file', { path: 'blocked.txt', content: 'must not write' }),
    final('Done.'),
  ]);
  const runtime = await serviceRuntime(t, f, { managed: true });
  let mode = 'workspace-write';
  let listener;
  let prompts = 0;
  const events = [];
  for await (const chunk of runtime.stream({ ...f.options, sandbox: mode, permissionMode: () => mode,
    agentToolPolicy: { contract: 'agentkit.native-agent-policy/v1', mode: 'strict', rules: {} },
    observeSessionEvent: callback => { listener = callback; return () => { listener = undefined; }; },
    requestApproval: async ({ signal }) => {
      prompts++;
      return new Promise(resolve => {
        signal.addEventListener('abort', () => resolve('cancelled'), { once: true });
        mode = 'danger-full-access';
        listener({ type: 'permission/preset' });
      });
    },
    signal: AbortSignal.timeout(10000),
  })) {
    if (chunk.type === 'engine-event') events.push(chunk.event);
    if (chunk.event?.kind === 'tool.completed' && chunk.event.callId === 'first') mode = 'read-only';
  }
  assert.equal(prompts, 1);
  assert.equal(listener, undefined);
  assert.equal(readFileSync(join(f.cwd, 'allowed.txt'), 'utf8'), 'written once');
  assert.equal(existsSync(join(f.cwd, 'blocked.txt')), false);
  assert.equal(events.filter(event => event.kind === 'tool.completed' && event.callId === 'first').length, 1);
});

test('Studio keeps an output-limited Run paused until the user continues it', { timeout: 15000 }, async t => {
  const f = await setup(t, []);
  const cutoff = [
    { id: 'cutoff', choices: [{ index: 0, delta: { reasoning_content: 'Planning the next step.' } }] },
    { id: 'cutoff', choices: [{ index: 0, delta: {}, finish_reason: 'length' }],
      usage: { prompt_tokens: 10, completion_tokens: 32000, total_tokens: 32010,
        completion_tokens_details: { reasoning_tokens: 32000 } } },
  ];
  f.model.respond = () => f.model.requests.length === 1
    ? toolCall('written-before-limit', 'write_workspace_file', { path: 'out.txt', content: 'Written once.\n' }) : cutoff;
  const runtime = await serviceRuntime(t, f, { managed: true }), chunks = [];
  const options = { ...f.options, sandbox: 'danger-full-access', signal: AbortSignal.timeout(12000) };
  await assert.rejects(async () => {
    for await (const chunk of runtime.stream(options)) chunks.push(chunk);
  }, { code: 'NATIVE_ENGINE_RUN_INCOMPLETE', message: /任务已暂停.*已完成的结果已保存/ });
  const events = chunks.filter(chunk => chunk.type === 'engine-event');
  assert.equal(new Set(events.map(chunk => chunk.runId)).size, 1);
  const runId = events.find(chunk => chunk.event.kind === 'run.started').runId;
  assert.equal(events.filter(chunk => chunk.event.kind === 'tool.completed').length, 1);
  assert.equal(readFileSync(join(f.cwd, 'out.txt'), 'utf8'), 'Written once.\n');
  const requestsBeforeContinue = f.model.requests.length;
  assert.ok(requestsBeforeContinue >= 2 && requestsBeforeContinue <= 4,
    'the output recovery budget caps truncated attempts while waiting for explicit input');

  f.model.respond = () => final('Continued the original task.');
  const continued = await collect(runtime.stream({ ...options, input: '继续', turnId: 'continue-after-limit',
    previousRun: () => ({ runId, cursor: events.at(-1).event.seq }) }));
  const terminal = continued.find(chunk => chunk.event?.kind === 'run.terminal');
  assert.equal(terminal?.runId, runId);
  assert.equal(continued.findLast(chunk => chunk.type === 'text')?.text, 'Continued the original task.');
  assert.equal(f.model.requests.length, requestsBeforeContinue + 1);
  assert.ok(f.model.requests.at(-1).messages.some(message => message.role === 'tool'));
  assert.equal(readFileSync(join(f.cwd, 'out.txt'), 'utf8'), 'Written once.\n');
});

for (const previous of ['interrupted', 'running', 'completed', 'missing', 'resume race', 'new instruction']) {
  test(`managed Harness dispatches Continue according to the previous Run status (${previous})`, async () => {
    const runId = 'studio-' + 'a'.repeat(32);
    const cwd = realpathSync(tmpdir());
    const staged = [];
    let inspectedPrevious = false;
    const binding = { endpoint: 'http://127.0.0.1:8787', token: 'fixture-engine-service-token',
      async fetchImpl(_url, init) {
        const frame = JSON.parse(init.body);
        staged.push({ method: frame.method, params: frame.params });
        const reply = result => Response.json({ jsonrpc: '2.0', id: frame.id, result });
        const reject = (code, message) => Response.json({ jsonrpc: '2.0', id: frame.id, error: { code, message } });
        if (frame.method === 'initialize') return reply({ capabilities: { methods: ['run/resume'] } });
        if (frame.method === 'run/status') {
          if (frame.params.runId !== runId || inspectedPrevious)
            return reply({ terminal: true, running: false, finalText: 'continued', phase: 'completed' });
          inspectedPrevious = true;
          if (previous === 'missing') return reject(-32011, 'run not found');
          return reply({ runId, running: previous === 'running', terminal: previous === 'completed', cursor: 9 });
        }
        if (frame.method === 'run/resume') return previous === 'resume race' ? reject(-32012, 'run is already running') : reply({ runId });
        if (frame.method === 'run/start') return reply({ runId: frame.params.runId });
        if (frame.method === 'run/events') return reply({ events: [], cursor: frame.params.cursor, running: false });
        assert.fail(`unexpected RPC ${frame.method}`);
      },
    };
    const starHarness = { enabled: true, route: () => ({ managed: true, workspaceRoot: cwd }),
      acquire: async () => ({ connection: binding, release() {} }) };
    const runtime = createNativeEngineRuntime({ stateRoot: cwd, env: {}, starHarness });
    const result = collect(runtime.stream({ cwd, input: previous === 'new instruction' ? '继续，先检查其他文件' : '继续',
      sessionId: 'same-session', turnId: 'new-turn', previousRun: () => ({ runId, cursor: 7 }) }));
    if (previous === 'running' || previous === 'resume race') {
      await assert.rejects(result, { code: 'NATIVE_ENGINE_RUN_BUSY' });
      assert.equal(staged.some(call => ['run/start', 'run/events', 'run/cancel'].includes(call.method)), false);
      assert.equal(staged.some(call => call.method === 'run/resume'), previous === 'resume race');
      return;
    }
    assert.equal((await result).findLast(chunk => chunk.type === 'text').text, 'continued');
    const resuming = previous === 'interrupted';
    const start = staged.find(call => call.method === 'run/start');
    const resume = staged.find(call => call.method === 'run/resume');
    assert.equal(resume?.params.runId, resuming ? runId : undefined);
    if (resuming) assert.equal(start, undefined);
    else assert.notEqual(start.params.runId, runId);
    assert.equal(staged.find(call => call.method === 'run/events').params.cursor, resuming ? 7 : 0);
  });
}

test('reconnecting an active Run refuses a replacement service that lacks its tool policy', async () => {
  const { connectEngineService } = await import('../src/providers/engine-service-client.mjs');
  const contract = 'agentkit.native-agent-policy/v1';
  const calls = [];
  let replaced = false;
  const engine = connectEngineService({
    endpoint: 'http://127.0.0.1:8787', token: 'fixture-engine-service-token', sessionId: 'fixture',
    requiredToolPolicy: contract, onApproveTool: async () => 'allow',
    fetchImpl: async (_url, request) => {
      const frame = JSON.parse(request.body);
      calls.push(frame.method);
      if (frame.method === 'run/events') return Response.json({ error: 'session_not_found' }, { status: 404 });
      return Response.json({ jsonrpc: '2.0', id: frame.id, result: { capabilities: replaced
        ? { approvals: 'durable' } : { approvals: 'durable', toolPolicy: contract } } });
    },
  });
  try {
    await engine.initialize();
    replaced = true;
    await assert.rejects(engine.events('active-run'), { code: 'NATIVE_ENGINE_TOOL_POLICY_UNAVAILABLE' });
    assert.deepEqual(calls, ['initialize', 'run/events', 'initialize']);
  } finally { await engine.close(); }
});

test('an attached event cursor survives repeated transport failures and reinitializes the same session', async t => {
  const { connectEngineService } = await import('../src/providers/engine-service-client.mjs');
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const calls = [];
  const engine = connectEngineService({
    endpoint: 'http://127.0.0.1:8787', token: 'fixture-engine-service-token', sessionId: 'fixture', runId: 'active-run',
    fetchImpl: async (url, request) => {
      assert.match(url, /\/v1\/sessions\/fixture\/rpc$/);
      const frame = JSON.parse(request.body);
      calls.push({ method: frame.method, params: frame.params });
      if (calls.length <= 2) {
        now += 35000;
        throw new DOMException('request deadline elapsed', 'TimeoutError');
      }
      if (calls.length === 3) return { ok: true, async json() {
        throw new TypeError('terminated', { cause: { code: 'UND_ERR_SOCKET' } });
      } };
      if (calls.length === 4) return Response.json({ error: 'session_not_found' }, { status: 404 });
      if (frame.method === 'initialize') return Response.json({ jsonrpc: '2.0', id: frame.id, result: {} });
      return Response.json({ jsonrpc: '2.0', id: frame.id, result: { events: [], cursor: 73, running: true } });
    },
  });
  try {
    assert.equal((await engine.events('active-run', 73, 5000, 'original-thinking', 'original-tool')).cursor, 73);
    assert.deepEqual(calls.map(call => call.method), [
      'run/events', 'run/events', 'run/events', 'run/events', 'initialize', 'run/events',
    ]);
    for (const call of calls.filter(call => call.method === 'run/events')) assert.deepEqual(call, calls[0]);
  } finally { await engine.close(); }
});

test('a duplicate Host frame resends only the cached reply after a lost acknowledgement', async () => {
  const { connectEngineService } = await import('../src/providers/engine-service-client.mjs');
  const received = Promise.withResolvers();
  let dispatches = 0, deliveries = 0;
  const replies = [];
  const frame = { id: 'engine-fixture', method: 'host/callTool', expiresAt: Date.now() + 10000, params: { runId: 'original' } };
  const engine = connectEngineService({
    endpoint: 'http://127.0.0.1:8787', token: 'fixture-engine-service-token', sessionId: 'fixture', runId: 'original',
    onCallTool: async () => { dispatches++; await sleep(200); return { status: 'ok', content: 'saved once' }; },
    fetchImpl: async (url, options) => {
      const address = new URL(url);
      if (address.pathname.endsWith('/host-requests')) {
        assert.equal(address.searchParams.get('runId'), 'original');
        assert.match(address.searchParams.get('receiver'), /^[a-f0-9-]{36}$/);
        deliveries++;
        return Response.json({ requests: [frame] });
      }
      const request = JSON.parse(options.body);
      if (address.pathname.endsWith('/host-reply')) {
        replies.push(request);
        if (replies.length === 1) throw new TypeError('terminated', { cause: { code: 'UND_ERR_SOCKET' } });
        received.resolve();
        return Response.json({ accepted: true });
      }
      return Response.json({ jsonrpc: '2.0', id: request.id, result: { capabilities: {} } });
    },
  });
  try {
    await engine.initialize();
    await Promise.race([received.promise, sleep(5000, null, { ref: false }).then(() => assert.fail('Host reply did not recover'))]);
    assert.ok(deliveries >= 2);
    assert.equal(dispatches, 1);
    assert.equal(replies.length, 2);
    assert.deepEqual(replies[0], replies[1]);
  } finally { await engine.close(); }
});

test('turn cancellation stops reconnecting and authorization failures are not retried', async () => {
  const { connectEngineService } = await import('../src/providers/engine-service-client.mjs');
  const run = new AbortController(), sent = Promise.withResolvers();
  let attempts = 0;
  const options = { endpoint: 'http://127.0.0.1:8787', token: 'fixture-engine-service-token', sessionId: 'fixture', runId: 'active-run' };
  const engine = connectEngineService({ ...options, runSignal: run.signal, fetchImpl: async () => {
    attempts++;
    sent.resolve();
    throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
  } });
  const forbidden = connectEngineService({ ...options, fetchImpl: async () => {
    attempts++;
    return new Response(null, { status: 403 });
  } });
  try {
    const pending = engine.events('active-run');
    await sent.promise;
    run.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    await assert.rejects(forbidden.events('active-run'), /engine_service_http_403/);
    assert.equal(attempts, 2);
  } finally { await engine.close(); await forbidden.close(); }
});

test('Studio follows the same Run after service replacement without rerunning a committed tool', { timeout: 15000 }, async t => {
  const f = await setup(t, []);
  const createEngineService = await createTestService();
  const reached = Promise.withResolvers(), release = Promise.withResolvers();
  t.after(() => release.resolve());
  f.model.respond = async () => {
    const n = f.model.requests.length;
    if (n === 1) return toolCall('first-write', 'write_workspace_file', { path: 'out.txt', content: 'settled before disconnect\n' });
    if (n === 2) { reached.resolve(); await release.promise; }
    return final('Continued after reconnect.');
  };
  const token = 'fixture-studio-replacement-token';
  let port = 0, service;
  async function start() {
    service = createEngineService({ startup: { workspace: f.cwd, stateDir: join(f.cwd, '..', 'restart-state'),
      model: { name: 'fixture-model', baseUrl: f.model.url, apiKeyEnv: 'MODEL_KEY' },
      scope: { tenantId: 'local', workspaceId: 'fixture', userId: 'user', agentId: 'agent' } }, token, env: { MODEL_KEY: 'fixture-key' } });
    await new Promise(resolve => service.server.listen(port, '127.0.0.1', resolve));
    port = service.server.address().port;
  }
  await start();
  t.after(() => service?.close());
  const runtime = createNativeEngineRuntime({ stateRoot: join(f.cwd, '..', 'studio-state'), env: {
    AGENTKIT_ENGINE_SERVICE_URL: 'http://127.0.0.1:' + port,
    AGENTKIT_ENGINE_SERVICE_TOKEN: token, AGENTKIT_ENGINE_SERVICE_WORKSPACE: f.cwd,
  } });
  const signal = AbortSignal.timeout(12000);
  const chunks = [];
  const observedWrite = Promise.withResolvers();
  const consuming = (async () => {
    for await (const chunk of runtime.stream({ ...f.options, sandbox: 'danger-full-access', signal })) {
      chunks.push(chunk);
      if (chunk.event?.kind === 'tool.completed') observedWrite.resolve();
    }
  })();
  consuming.catch(() => {});
  await Promise.race([Promise.all([reached.promise, observedWrite.promise]), consuming.then(() => assert.fail('Run ended before disconnect'))]);
  const path = join(f.cwd, 'out.txt'), before = statSync(path, { bigint: true });
  await service.close();
  service = null;
  release.resolve();
  await sleep(650);
  await start();
  await consuming;
  const after = statSync(path, { bigint: true });
  assert.equal(after.mtimeNs, before.mtimeNs);
  assert.equal(after.ino, before.ino);
  const events = chunks.filter(chunk => chunk.type === 'engine-event');
  assert.equal(new Set(events.map(chunk => chunk.runId)).size, 1);
  assert.equal(events.filter(chunk => chunk.event.kind === 'run.started').length, 1);
  assert.equal(events.filter(chunk => chunk.event.kind === 'tool.completed').length, 1);
  assert.equal(events.filter(chunk => chunk.event.kind === 'run.terminal').length, 1);
  assert.match(chunks.findLast(chunk => chunk.type === 'text').text, /Continued after reconnect/);
  assert.equal(f.model.requests.length, 3);
  assert.ok(f.model.requests.at(-1).messages.some(message => message.role === 'tool'));
});

test('an uncertain bound A2A Send pauses the independent Run without a model retry', async t => {
  const f = await setup(t, [toolCall('reused-model-id', 'call_a2a_agent', { agent: 'research', message: 'check' })]);
  const createEngineService = await createTestService();
  const token = 'fixture-studio-engine-effects-token';
  const service = createEngineService({ startup: { workspace: f.cwd, stateDir: join(f.cwd, '..', 'service-state'),
    model: { name: 'fixture-model', baseUrl: f.model.url, apiKeyEnv: 'MODEL_KEY' },
    scope: { tenantId: 'local', workspaceId: 'fixture', userId: 'user', agentId: 'agent' } }, token, env: { MODEL_KEY: 'fixture-key' } });
  await new Promise(resolve => service.server.listen(0, '127.0.0.1', resolve));
  t.after(() => service.close());
  const runtime = createNativeEngineRuntime({ stateRoot: join(f.cwd, '..', 'host-state'), env: {
    AGENTKIT_ENGINE_SERVICE_URL: 'http://127.0.0.1:' + service.server.address().port,
    AGENTKIT_ENGINE_SERVICE_TOKEN: token, AGENTKIT_ENGINE_SERVICE_WORKSPACE: f.cwd,
  } });
  const effectProtocol = 'agentkit.engine-host-tool-effect/v1';
  const requests = [];
  const chunks = await collect(runtime.stream({ ...f.options, sandbox: 'workspace-write', signal: AbortSignal.timeout(10000),
    dynamicTools: [{ name: 'call_a2a_agent', inputSchema: { type: 'object' }, effectProtocol }],
    toolHandler: async () => assert.fail('bound A2A must use its owned handler'),
    nativeHostToolHandler: async request => {
      requests.push(request);
      assert.equal(request.effect.contract, effectProtocol);
      return { status: 'uncertain', content: { code: 'remote_reply_unknown' } };
    },
  }));
  assert.equal(requests.length, 1);
  assert.equal(f.model.requests.length, 1);
  assert.ok(chunks.some(chunk => chunk.type === 'engine-event' && chunk.event?.status === 'uncertain')
    || chunks.some(chunk => chunk.type === 'text' && /effect_outcome_unknown|任务已暂停/.test(chunk.text)));
});

test('an unconfirmed terminal effect is visible and the same session can send a new turn', { timeout: 15000,
  skip: process.platform === 'win32',
}, async t => {
  const f = await setup(t, [
    toolCall('one-command', 'run_command', { command: 'printf x >> once.txt && sleep 2' }),
    final('Continued in the same session.'),
  ]);
  const runtime = await serviceRuntime(t, f);
  const stateDir = join(f.cwd, '..', 'service-state');
  const output = join(f.cwd, 'once.txt');
  let interrupted = false;
  // The command has already appended its marker. Break only its owned stdout
  // receipt so the next turn can prove that the command was never repeated.
  const inject = setInterval(() => {
    if (interrupted || !existsSync(output)) return;
    const stdout = readdirSync(stateDir, { recursive: true }).find(path => String(path).endsWith('/stdout'));
    if (!stdout) return;
    chmodSync(join(stateDir, stdout), 0o644);
    interrupted = true;
  }, 10);
  t.after(() => clearInterval(inject));

  const turn = { ...f.options, sandbox: 'danger-full-access', signal: AbortSignal.timeout(10000),
    requestPolicyApproval: () => assert.fail('full-access workspace command should not prompt') };
  const first = await collect(runtime.stream(turn));
  clearInterval(inject);
  assert.equal(interrupted, true);
  assert.equal(first.findLast(chunk => chunk.event?.kind === 'run.terminal')?.event.reason, 'effect_outcome_unknown');
  assert.match(first.findLast(chunk => chunk.type === 'text')?.text ?? '', /工具执行结果未确认/);
  assert.equal(f.model.requests.length, 1);
  const next = await collect(runtime.stream({ ...turn, input: 'Continue now.', turnId: '2' }));
  assert.equal(next.findLast(chunk => chunk.type === 'text')?.text, 'Continued in the same session.');
  assert.equal(f.model.requests.length, 2);
  assert.equal(readFileSync(output, 'utf8'), 'x');
});

test('two workspace bindings isolate writes, model traffic and Run history even with identical Session and Run IDs', async t => {
  const createEngineService = await createTestService();
  const projects = await Promise.all(['Alpha', 'Beta'].map(async (label, i) => {
    const project = await setup(t, [
      toolCall('same-call', 'write_workspace_file', { path: 'out.txt', content: label + '\n' }),
      final(label + ' complete.'),
      final(label + ' resumed.'),
    ]);
    const tokenEnv = 'TEST_ENGINE_TOKEN_' + i, token = 'test-isolated-harness-token-' + i;
    const service = createEngineService({ token, startup: {
      workspace: project.cwd, stateDir: join(project.cwd, '..', 'isolated-engine'),
      model: { name: label, baseUrl: project.model.url, apiKeyEnv: 'TEST_MODEL_KEY' },
      scope: { tenantId: 'local', workspaceId: label, userId: 'user', agentId: 'agent' },
    }, env: { TEST_MODEL_KEY: 'fixture-key' } });
    t.after(() => service.close());
    await new Promise(resolve => service.server.listen(0, '127.0.0.1', resolve));
    return { ...project, label, token, binding: { workspace: project.cwd, tokenEnv, model: label,
      endpoint: 'http://127.0.0.1:' + service.server.address().port } };
  }));
  const [alpha, beta] = projects, stateRoot = join(alpha.cwd, '..', 'studio-shared-state');
  const env = { AGENTKIT_ENGINE_SERVICE_WORKSPACES: JSON.stringify(projects.map(project => project.binding)),
    ...Object.fromEntries(projects.map(project => [project.binding.tokenEnv, project.token])) };
  const open = () => createNativeEngineRuntime({ stateRoot, env, resolveCommand: () => assert.fail('HTTP must never fall back to a process') });
  const runtime = open();
  assert.deepEqual(runtime.serviceModels, ['Alpha', 'Beta']);
  assert.equal(runtime.serviceWorkspace(undefined), undefined);
  const turn = (runtime, project, turnId, input = 'Write out.txt') =>
    collect(runtime.stream({ cwd: project.cwd, input, sessionId: 'same-session', turnId, sandbox: 'danger-full-access' }));
  const first = await turn(runtime, alpha, '1');
  assert.equal(beta.model.requests.length, 0);
  assert.equal(existsSync(join(beta.cwd, 'out.txt')), false);
  const second = await turn(runtime, beta, '1');
  const terminal = chunks => chunks.findLast(chunk => chunk.event?.kind === 'run.terminal');
  assert.equal(terminal(first).runId, terminal(second).runId);
  assert.equal(first.findLast(chunk => chunk.type === 'text').text, 'Alpha complete.');
  assert.equal(second.findLast(chunk => chunk.type === 'text').text, 'Beta complete.');
  const restartedStudio = open();
  const result = await turn(restartedStudio, alpha, '2', 'Continue the original session.');
  assert.equal(result.findLast(chunk => chunk.type === 'text').text, 'Alpha resumed.');
  assert.match(JSON.stringify(alpha.model.requests[2].messages), /Alpha complete/);
  assert.doesNotMatch(JSON.stringify(alpha.model.requests[2].messages), /Beta complete/);
  assert.equal(beta.model.requests.length, 2);
  for (const project of projects) {
    assert.equal(runtime.serviceWorkspace(project.cwd).modelSelection.model, project.label);
    assert.ok(project.model.requests.every(request => request.model === project.label));
    assert.equal(readFileSync(join(project.cwd, 'out.txt'), 'utf8'), project.label + '\n');
    assert.ok(await restartedStudio.readDeliveryEvidence({ cwd: project.cwd, sessionId: 'same-session', runId: terminal(first).runId }));
  }
  await assert.rejects(turn(runtime, { cwd: stateRoot }, '1'), { code: 'NATIVE_ENGINE_WORKSPACE_UNAVAILABLE' });
  for (const duplicate of [
    { ...beta.binding, workspace: alpha.cwd },
    { ...beta.binding, endpoint: alpha.binding.endpoint + '/' },
    { ...beta.binding, tokenEnv: alpha.binding.tokenEnv },
  ]) {
    assert.throws(() => createNativeEngineRuntime({ stateRoot, env: { ...env,
      AGENTKIT_ENGINE_SERVICE_WORKSPACES: JSON.stringify([alpha.binding, duplicate]) } }), { code: 'NATIVE_ENGINE_CONFIG_INVALID' });
  }
});


test('Native body previews reach Studio before completion and preserve exactly one final answer', { timeout: 15000,
}, async t => {
  const f = await setup(t, []);
  const next = Promise.withResolvers(), finish = Promise.withResolvers();
  t.after(() => { next.resolve(); finish.resolve(); });
  let finished = false;
  f.model.stream = async (request, response) => {
    assert.equal(request.stream, true);
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = delta => response.write(`data: ${JSON.stringify({ id: 'live-text', choices: [{ index: 0, delta }] })}\n\n`);
    send({ role: 'assistant', content: 'First part. ' });
    await next.promise;
    send({ content: 'Second part.' });
    await finish.promise;
    finished = true;
    response.end(`data: ${JSON.stringify({ id: 'live-text', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage })}\n\ndata: [DONE]\n\n`);
  };
  const runtime = await serviceRuntime(t, f), previews = [], finals = [];
  for await (const chunk of runtime.stream({ ...f.options, signal: AbortSignal.timeout(12000) })) {
    if (chunk.type === 'engine-text') {
      assert.equal(finished, false, 'a terminal-only implementation would deadlock here');
      previews.push(chunk);
      if (chunk.delta === 'First part. ') next.resolve();
      if (chunk.delta === 'Second part.') finish.resolve();
    }
    if (chunk.type === 'text') finals.push(chunk.text);
  }
  assert.deepEqual(previews.map(p => p.delta), ['First part. ', 'Second part.']);
  assert.equal(previews[0].requestId, previews[1].requestId);
  assert.notEqual(previews[0].cursor, previews[1].cursor);
  assert.deepEqual(finals, ['First part. Second part.']);
});


test('Studio model capabilities come from the bound service and image inputs reach that exact model', async t => {
  const { createHarnessServiceModelAdapter } = await import('../src/providers/native-engine-runtime.mjs');
  const url = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR42mNgAAIAAAUAAen63NgAAAAASUVORK5CYII=';
  for (const images of [false, true]) {
    const f = await setup(t, [final('Image received.')]);
    const contextWindow = images ? 1_048_576 : 128_000;
    const runtime = await serviceRuntime(t, f, { images, ...(images ? { contextWindow } : {}) });
    const adapter = createHarnessServiceModelAdapter(class {}, ['fixture-model'], model => runtime.serviceModelInfo(model));
    const resolved = await adapter.resolveModel('Harness', 'fixture-model');
    assert.deepEqual(resolved.modalities, images ? ['text', 'image'] : ['text']);
    assert.deepEqual(resolved.context, { contextWindow });
    const run = collect(runtime.stream({ ...f.options, inputImages: [{ type: 'image_url', image_url: { url } }] }));
    if (!images) {
      await assert.rejects(run, { code: 'NATIVE_ENGINE_IMAGE_UNAVAILABLE' });
      assert.equal(f.model.requests.length, 0);
    } else {
      assert.equal((await run).findLast(chunk => chunk.type === 'text').text, 'Image received.');
      assert.ok(f.model.requests.some(request => request.messages.some(message => Array.isArray(message.content)
        && message.content.some(part => part.type === 'image_url' && part.image_url.url === url))));
    }
  }
});

test('a committed provider backoff explains the wait before any retry actually starts', { timeout: 15000,
}, async t => {
  const f = await setup(t, [{ status: 429, headers: { 'retry-after': '1' }, body: { error: { code: 'rate_limit' } } }, final('Recovered without resending.')]);
  const runtime = await serviceRuntime(t, f), events = [], started = Date.now();
  for await (const chunk of runtime.stream({ ...f.options, signal: AbortSignal.timeout(12000) })) {
    if (chunk.type !== 'engine-event') continue;
    events.push(chunk.event);
    if (chunk.event.kind === 'model.retry_scheduled') {
      assert.equal(f.model.requests.length, 1);
      assert.equal(chunk.event.httpStatus, 429);
      assert.ok(chunk.event.retryAt >= started + 900);
      assert.equal(events.some(event => event.kind === 'effect.prepared' && event.retry === true), false);
    }
  }
  const scheduled = events.findIndex(event => event.kind === 'model.retry_scheduled');
  const retry = events.findIndex(event => event.kind === 'effect.prepared' && event.retry === true);
  assert.ok(scheduled >= 0 && retry > scheduled);
  assert.equal(f.model.requests.length, 2);
});

test('Studio-installed StarOrigin Harness routes registered workspaces to isolated workers and retains Run history after a Host restart', { timeout: 30000 }, async t => {
  const { createStarHarnessManager } = await import('../src/host/services/star-harness.mjs');
  const projects = await Promise.all(['Alpha', 'Beta'].map(async label => {
    const project = await setup(t, [
      toolCall('same-call', 'write_workspace_file', { path: 'out.txt', content: label + '\n' }),
      final(label + ' complete.'),
      final(label + ' continued.'),
    ]);
    return { ...project, label };
  }));
  const [alpha, beta] = projects;
  const unbound = await setup(t, [final('Unbound still works.')]);
  const root = join(alpha.cwd, '..', 'manager');
  const release = fileURLToPath(new URL('../..', testEngine));
  const { version } = JSON.parse(readFileSync(join(release, 'package.json'), 'utf8'));
  const open = () => createStarHarnessManager({
    root, env: { PATH: process.env.PATH }, externalRoutes: new Map(),
    releases: { entry: async () => release, install: async () => release, latest: async () => version },
    modelProfiles: [{ id: 'Beta', modelName: 'Beta', default: true }],
    workspaceRegistry: () => ({ list: () => [{ path: realpathSync(beta.cwd) }] }),
    settings: async () => ({ modelProfiles: projects.map(project => ({ id: project.label })) }),
    profile: async (id = 'Beta') => {
      const project = projects.find(item => item.label === id);
      return { id, modelName: id, baseUrl: project.model.url, apiKey: 'fixture-only' };
    },
  });
  const runtime = starHarness => createNativeEngineRuntime({ stateRoot: join(root, 'studio'),
    env: {}, starHarness, resolveCommand: () => assert.fail('must route to workspace HTTP service') });
  let manager = open();
  try {
    assert.deepEqual(await manager.status({ includeWorkspaces: false }), { canCreate: false });
    assert.equal((await manager.status()).recommendedVersion, null);
    assert.equal((await manager.status({ checkUpdates: true })).recommendedVersion, version);
    await manager.install(version);
    await manager.bind(alpha.cwd, alpha.label);
    assert.deepEqual(await manager.status({ includeWorkspaces: false }), { canCreate: false });
    await manager.setEnabled(true);
    assert.deepEqual(await manager.status({ includeWorkspaces: false }), { canCreate: true });
    assert.deepEqual(runtime(manager).serviceModels, ['Alpha', 'Beta']);
    assert.equal(runtime(manager).requiresServiceWorkspace, true);
    await assert.rejects(collect(runtime(manager).stream(unbound.options)), { code: 'NATIVE_ENGINE_WORKSPACE_UNAVAILABLE' });
    assert.equal(unbound.model.requests.length, 0);
    const mixedRuntime = createNativeEngineRuntime({ stateRoot: join(root, 'mixed'),
      env: { PATH: process.env.PATH, AGENTKIT_ENGINE_COMMAND: engineCommand, AGENTKIT_ENGINE_ARGS: engineArgs }, starHarness: manager });
    assert.equal(mixedRuntime.usesServiceFor(alpha.cwd), true);
    assert.equal(mixedRuntime.usesServiceFor(unbound.cwd), false);
    assert.equal(mixedRuntime.requiresServiceWorkspace, false);
    const local = await collect(mixedRuntime.stream({ ...unbound.options, input: 'Reply with the fixture text.' }));
    assert.equal(local.findLast(chunk => chunk.type === 'text').text, 'Unbound still works.');
    assert.equal(unbound.model.requests.length, 1);
    assert.equal(alpha.model.requests.length + beta.model.requests.length, 0);
    const lease = await manager.acquire(runtime(manager).serviceWorkspace(alpha.cwd).workspaceRoot);
    try {
      assert.throws(() => manager.setEnabled(false), { code: 'STAR_HARNESS_BUSY' });
      assert.equal((await fetch(lease.connection.endpoint + '/v1/sessions/secret/rpc', {
        method: 'POST', body: '{}',
      })).status, 401);
    } finally { lease.release(); }
    const turn = async (project, turnId) => collect(runtime(manager).stream({
      cwd: project.cwd, input: turnId === '1' ? 'Write out.txt.' : 'Continue.',
      sessionId: 'same-session', turnId, sandbox: 'danger-full-access', signal: AbortSignal.timeout(10000),
    }));
    const first = await turn(alpha, '1');
    assert.equal(beta.model.requests.length, 0);
    await turn(beta, '1');
    for (const project of projects) assert.equal(readFileSync(join(project.cwd, 'out.txt'), 'utf8'), project.label + '\n');
    const runId = first.findLast(chunk => chunk.event?.kind === 'run.terminal').runId;
    await manager.close();
    manager = open();
    assert.equal((await manager.status({ includeWorkspaces: false })).canCreate, true);
    assert.ok(await runtime(manager).readDeliveryEvidence({ cwd: alpha.cwd, sessionId: 'same-session', runId }));
    const next = await turn(alpha, '2');
    assert.equal(next.findLast(chunk => chunk.type === 'text').text, 'Alpha continued.');
    assert.match(JSON.stringify(alpha.model.requests.at(-1).messages), /Alpha complete/);
    assert.doesNotMatch(JSON.stringify(alpha.model.requests.at(-1).messages), /Beta complete/);
    const alphaRoot = runtime(manager).serviceWorkspace(alpha.cwd).workspaceRoot;
    const relocated = alpha.cwd + '-relocated';
    renameSync(alpha.cwd, relocated);
    try {
      const status = await manager.status();
      assert.equal(status.workspaces.find(item => item.workspace === alphaRoot).missing, true);
      await assert.rejects(manager.acquire(alphaRoot), { code: 'NATIVE_ENGINE_WORKSPACE_UNAVAILABLE' });
      await manager.setEnabled(false);
    } finally { renameSync(relocated, alpha.cwd); }
    assert.deepEqual(await manager.status({ includeWorkspaces: false }), { canCreate: false });
  } finally { await manager.close(); }
});


test('Harness uses Studio keyword search with the selected provider and continues the same Run', async t => {
  const f = await setup(t, [toolCall('search', 'web_search', { query: 'AgentKit', max_results: 2 }), final('Searched.')]);
  const runtime = await serviceRuntime(t, f), searches = [];
  const chunks = await collect(runtime.stream({ ...f.options, sandbox: 'workspace-write', hostWebSearch: async (query, limit) => {
    searches.push([query, limit]);
    return { sources: [{ title: 'Source', url: 'https://example.com/test', snippet: 'AgentKit fixture' }] };
  } }));
  assert.deepEqual(searches, [['AgentKit', 2]]);
  assert.ok(f.model.requests[0].tools.some(tool => tool.function.name === 'web_search'));
  assert.match(JSON.stringify(f.model.requests[1].messages), /https:\/\/example\.com\/test/);
  assert.equal(chunks.findLast(chunk => chunk.type === 'text')?.text, 'Searched.');
});

test('desktop workspace commands run confined and request approval for explicit escalation', {
  skip: process.platform !== 'darwin' || !process.env.AGENTKIT_STUDIO_TEST_ENGINE_SERVER,
}, async t => {
  for (const mode of ['workspace-write', 'danger-full-access']) {
    const f = await setup(t, [
      toolCall('read', 'run_command', { command: 'ls' }),
      toolCall('workspace', 'run_command', { command: 'printf local > inside.txt' }),
      toolCall('escalate', 'run_command', { command: 'printf escalated > escalated.txt', sandbox_permissions: 'danger-full-access' }),
      final('Done.'),
    ]);
    const runtime = await serviceRuntime(t, f, { commandSandbox: 'seatbelt-workspace/v1', managed: true });
    const approvals = [];
    const events = await collect(runtime.stream({ ...f.options, sandbox: mode, permissionMode: () => mode, requestPolicyApproval: request => {
      approvals.push(request.toolName); return 'declined';
    } }));
    assert.deepEqual(approvals, ['native/run_command']);
    assert.equal(existsSync(join(f.cwd, 'inside.txt')), true, JSON.stringify(events.filter(chunk => chunk.event?.kind === 'tool.completed')));
    assert.equal(readFileSync(join(f.cwd, 'inside.txt'), 'utf8'), 'local');
    assert.equal(existsSync(join(f.cwd, 'escalated.txt')), false);
    assert.equal(events.findLast(chunk => chunk.type === 'text')?.text, 'Done.');
  }
});

test('custom roles are bound to the authenticated engine session and require a compatible worker', async () => {
  const { connectEngineService } = await import('../src/providers/engine-service-client.mjs');
  const roles = [{ name: 'reviewer', instructions: 'Review.', tools: ['read_workspace_file'] }];
  let supported = true;
  const engine = connectEngineService({
    endpoint: 'http://127.0.0.1:8787', token: 'fixture-engine-service-token', sessionId: 'fixture',
    childRoles: roles, fetchImpl: async (_url, request) => {
      const frame = JSON.parse(request.body);
      assert.equal(frame.method, 'initialize');
      assert.deepEqual(frame.params.childRoles, roles);
      return Response.json({ jsonrpc: '2.0', id: frame.id, result: {
        capabilities: supported ? { sessionChildRoles: 'agentkit.session-child-roles/v1' } : {},
      } });
    },
  });
  try {
    await engine.initialize();
    supported = false;
    await assert.rejects(engine.initialize(), { code: 'NATIVE_ENGINE_CHILD_ROLES_UNAVAILABLE' });
  } finally { await engine.close(); }
});

test('RouteMind keeps the selected balanced endpoint for an existing native session', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'studio-routemind-session-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, 'workspace');
  mkdirSync(cwd);
  const profiles = [];
  const route = { managed: true, workspaceRoot: cwd };
  const starHarness = { enabled: true, routes: [route], route: path => path === cwd ? route : undefined,
    async acquire(_workspace, profile) {
      profiles.push(profile);
      throw new Error('fixture observed the binding');
    },
  };
  let active = true;
  const runtime = createNativeEngineRuntime({ stateRoot: join(root, 'studio'), starHarness,
    routeMindActive: () => active });
  const profile = { id: 'routemind-auto:auto', provider: 'routemind-auto', modelName: 'auto',
    baseUrl: 'http://127.0.0.1:12345/agentkit/models/bound/v1', protocol: 'openai-chat' };
  const oldPath = '/agentkit/models/routemind-balanced%3Afirst%7Cep-first/v1';
  const newPath = '/agentkit/models/routemind-balanced%3Asecond%7Cep-second/v1';
  const start = (sessionId, balancedPath, balancedOutputTokens, messages = [], requestOutputTokens) => assert.rejects(collect(runtime.stream({
    input: 'Read the current state.', cwd, sessionId, turnId: 'fixture', messages,
    workspaceModelProfile: { ...profile, balancedPath, balancedOutputTokens, requestOutputTokens },
  })), /fixture observed the binding/);
  await start('existing', oldPath, 8192);
  await start('existing', newPath, 12000, [{ role: 'user', content: 'Earlier turn' }]);
  await start('new', newPath, 12000, [], 6000);
  assert.deepEqual(profiles.map(entry => new URL(entry.baseUrl).pathname), [oldPath, oldPath, newPath]);
  assert.deepEqual(profiles.map(entry => entry.maxOutputTokens), [8192, 8192, 12000]);
  assert.deepEqual(profiles.map(entry => entry.requestOutputTokens), [undefined, undefined, 6000]);
  const studioState = join(root, 'studio');
  const previousBinding = readdirSync(studioState).map(dir => join(studioState, dir, 'routemind-balanced.json'))
    .find(file => JSON.parse(readFileSync(file, 'utf8')).path === oldPath);
  assert.ok(previousBinding);
  writeFileSync(previousBinding, JSON.stringify(oldPath));
  await start('existing', oldPath, 8192, [{ role: 'user', content: 'Earlier turn' }]);
  assert.equal(new URL(profiles.at(-1).baseUrl).pathname, oldPath);
  assert.equal(profiles.at(-1).maxOutputTokens, 8192);
  active = false;
  const sameSession = selected => collect(runtime.stream({ input: 'Continue.', cwd, sessionId: 'existing',
    turnId: 'next', workspaceModelProfile: selected }));
  await assert.rejects(sameSession(profile), { code: 'ROUTEMIND_DISABLED' });
  for (const selected of [{ ...profile, modelName: 'glm-5.4' }, { ...profile, provider: 'custom' }]) {
    await assert.rejects(sameSession(selected), /fixture observed the binding/);
    assert.equal(profiles.at(-1).baseUrl, profile.baseUrl);
  }
});

test('RouteMind takeover needs an explicit Auto selection and never follow a fixed model or the workspace default', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'studio-routemind-matrix-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, 'workspace');
  mkdirSync(cwd);
  const bound = [], services = [];
  const route = { managed: true, workspaceRoot: cwd, modelSelection: { provider: HARNESS_SERVICE_MODEL_PROVIDER, model: 'workspace-default' } };
  const starHarness = { enabled: true, routes: [route], route: path => path === cwd ? route : undefined,
    // The worker handshake shows which host callbacks a Run was given.
    async acquire(_workspace, profile) {
      bound.push(profile);
      return { release() {}, connection: { endpoint: 'http://127.0.0.1:1', token: 'fixture-token-0123456789abcdef',
        fetchImpl: async (_url, options) => {
          const request = JSON.parse(options.body);
          if (request.method === 'initialize') services.push(request.params.services);
          return Response.json({ jsonrpc: '2.0', id: request.id, error: { code: -32000, message: 'fixture stops after initialize' } });
        } } };
    },
  };
  let active = true;
  let takeovers = 0;
  const runtime = createNativeEngineRuntime({ stateRoot: join(root, 'studio'), starHarness, routeMindActive: () => active,
    routingTakeover: () => { takeovers++; return async () => null; } });
  const auto = { id: 'routemind-auto:auto', provider: 'routemind-auto', modelName: 'auto',
    baseUrl: 'http://127.0.0.1:12345/agentkit/models/bound/v1', protocol: 'openai-chat',
    balancedPath: '/agentkit/models/routemind-balanced%3Ap0%7Cep-1/v1', balancedOutputTokens: 8192 };
  const fixed = { id: 'p1', provider: 'ksyun', modelName: 'glm-5.4', baseUrl: 'http://127.0.0.1:12345/agentkit/models/p1/v1',
    apiKey: 'fixture', protocol: 'openai-chat', maxOutputTokens: 16_000 };
  const turn = (sessionId, workspaceModelProfile) => assert.rejects(collect(runtime.stream({
    input: 'Repair the declared file.', cwd, sessionId, turnId: 'fixture', workspaceModelProfile,
  })), /fixture stops after initialize/);

  // A fixed model stays itself whether RouteMind is active or not and whatever
  // model the workspace would use by default.
  for (const [state, workspaceDefault] of [[true, 'auto'], [false, 'auto'], [true, 'workspace-default']]) {
    active = state;
    route.modelSelection = { provider: HARNESS_SERVICE_MODEL_PROVIDER, model: workspaceDefault };
    await turn('fixed-' + bound.length, fixed);
    assert.equal(bound.at(-1).modelName, 'glm-5.4');
    assert.equal(bound.at(-1).baseUrl, fixed.baseUrl);
    assert.equal(bound.at(-1).maxOutputTokens, 16_000);
    assert.equal(services.at(-1).routingAdvisor, undefined);
  }
  assert.equal(takeovers, 0);

  // Auto without an active RouteMind is refused before anything is bound or asked.
  active = false;
  await assert.rejects(collect(runtime.stream({ input: 'Repair the declared file.', cwd, sessionId: 'auto-inactive',
    turnId: 'fixture', workspaceModelProfile: auto })), { code: 'ROUTEMIND_DISABLED' });
  assert.equal(bound.length, 3);
  assert.equal(takeovers, 0);

  // An explicit Auto selection uses the balanced endpoint and binds the takeover callback.
  active = true;
  route.modelSelection = { provider: HARNESS_SERVICE_MODEL_PROVIDER, model: 'workspace-default' };
  await turn('auto-existing', { ...auto, balancedPath: undefined });
  assert.equal(bound.at(-1).baseUrl, auto.baseUrl);
  assert.equal(services.at(-1).routingAdvisor, undefined);
  assert.equal(takeovers, 0);
  await turn('auto', auto);
  assert.equal(new URL(bound.at(-1).baseUrl).pathname, auto.balancedPath);
  assert.equal(bound.at(-1).modelName, 'auto');
  assert.equal(services.at(-1).routingAdvisor, 'agentkit.engine-routing-advisor/v1');
  assert.equal(takeovers, 1);

});
