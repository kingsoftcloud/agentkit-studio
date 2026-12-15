import test from 'node:test';
import assert from 'node:assert/strict';
import { createCodexResourceContext } from '../src/providers/codex-resource-context.mjs';
import { createManagedResourceContext } from '../src/managed-resource-context.mjs';

test('a Codex Agent without resource bindings receives scoped official presentation and no unrelated tools', async () => {
  const record = { metadata: { name: 'Codex' }, spec: { instructions: { system: 'persona' } } };
  const calls = [], owner = { id: 'session' };
  const context = createCodexResourceContext({ agentStore: { get: async () => record }, builds: {}, resources: {} });
  const result = await context({ agentId: 'agent', agent: owner, toolAdapter: {
    listPresentationTools: () => [{ name: 'present', description: 'official', parameters: { type: 'object', properties: { files: { type: 'array' } } } }],
    callPresentationTool: async (...args) => { calls.push(args); return { content: [{ type: 'text', text: 'Presented result.svg' }] }; },
  } });
  assert.deepEqual(result.dynamicTools.map(tool => tool.name), ['dsh_present']);
  assert.match(result.systemPrompt, /dsh_present/);
  const files = [{ path: 'result.svg' }];
  await result.toolHandler({ name: 'dsh_present', arguments: { files }, callId: 'native-call' });
  assert.deepEqual(calls[0].slice(0, 2), ['present', { files }]);
  assert.equal(calls[0][2].agent, owner);
  await assert.rejects(result.toolHandler({ name: 'bash', arguments: {} }), { code: 'BOUND_TOOL_NOT_FOUND' });
});

test('Codex bound MCP cancellation aborts the pending resource call', async () => {
  const controller = new AbortController();
  const context = createCodexResourceContext({ agentStore: { get: async () => ({ spec: { bindings: { mcpServers: ['bound-mcp'] } } }) }, builds: {},
    resources: {
      listMcpTools: async () => [{ name: 'pending_tool', inputSchema: { type: 'object' } }],
      callMcpTool: async (_binding, _name, _args, options) => {
        assert.ok(options?.signal instanceof AbortSignal);
        controller.abort();
        options.signal.throwIfAborted();
      },
    },
  });
  const prepared = await context({ agentId: 'agent' });
  await assert.rejects(prepared.toolHandler({ name: prepared.dynamicTools[0].name, signal: controller.signal }), { name: 'AbortError' });
});

test('public KSXC calls skip personal memory without changing the Agent bindings or verified-user behavior', async () => {
  const memory = { config: { binding: { resource: { kind: 'memory-instance', id: 'mem-test' } } } };
  const bindings = { plugins: [memory], mcpServers: ['bound-mcp'] };
  const record = { spec: { memory: { enabled: true, write: { mode: 'candidate' } }, bindings } };
  const runtime = { identity: { runtimeName: 'ksxc', agentId: 'ar-test', versionId: 'v1', manifestSha256: 'a'.repeat(64) },
    declaration: { resources: { memory: { id: 'mem-test' } } } };
  const context = createManagedResourceContext(runtime);
  const calls = [];
  const resources = {
    searchMemory: async (_id, _query, userId) => {
      calls.push(['recall', userId, context.permit()]);
      return [{ content: 'CONTROLLED_PERSONAL_MEMORY' }];
    },
    writeMemory: async (_id, userId) => {
      calls.push(['write', userId, context.permit()]);
      return { accepted: true };
    },
    listMcpTools: async () => [{ name: 'read_tool', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }],
    callMcpTool: async (_binding, _name, _args, options) => {
      assert.throws(() => context.permit(), { code: 'MANAGED_RESOURCE_PERMIT_REQUIRED' });
      assert.equal(JSON.stringify(options).includes('drp1.'), false);
      return { content: [] };
    },
  };
  const materialize = createCodexResourceContext({ agentStore: { get: async () => record }, builds: {}, resources });
  const makeGrant = (subjectDigest, agentKeyCaller) => {
    const claims = { format: agentKeyCaller ? 'agentengine.ksxc-agent-caller/v1' : 'agentengine.ksxc-caller/v1',
      agent_id: 'ar-test', version_id: 'v1', manifest_sha256: 'a'.repeat(64), subject_digest: subjectDigest,
      memory_id: agentKeyCaller ? null : 'mem-test', credential_generation: 'd'.repeat(32),
      expires_at: Math.floor(Date.now() / 1000) + 60 };
    return `drp1.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${'f'.repeat(64)}`;
  };
  for (const agentKeyCaller of [true, false]) {
    const subjectDigest = (agentKeyCaller ? 'b' : 'c').repeat(64);
    const userId = `aeu_${subjectDigest}`;
    const permit = makeGrant(subjectDigest, agentKeyCaller);
    await context.run({ headers: { 'x-agentengine-resource-permit': permit }, subjectDigest, agentKeyCaller }, async () => {
      const result = await materialize({ agentId: 'ar-test', runtime: 'ksxc', userId, input: 'ask a question' });
      if (agentKeyCaller) {
        assert.equal(result.memory, null);
        assert.equal(result.writeMemory, null);
        assert.doesNotMatch(result.systemPrompt, /CONTROLLED_PERSONAL_MEMORY/);
        await result.toolHandler({ name: 'studio_mcp_read_tool', arguments: {} });
        assert.deepEqual(calls, []);
      } else {
        assert.match(result.systemPrompt, /CONTROLLED_PERSONAL_MEMORY/);
        await result.writeMemory('answer');
        assert.deepEqual(calls, [['recall', userId, permit], ['write', userId, permit]]);
      }
      assert.deepEqual(record.spec.bindings, bindings);
    });
  }
});

test('bound Native A2A tools use the existing authorized port and keep uncertain results', async () => {
  const owner = { session: { id: 'a2a-session' } };
  const send = { name: 'call_a2a_agent', readOnly: false, timeoutMs: 90000, parameters: { type: 'object' } };
  const discover = { name: 'list_a2a_agents', readOnly: true, timeoutMs: 30000, parameters: { type: 'object' } };
  const record = { spec: { bindings: { a2a: [{ id: 'binding' }] } } };
  const context = createCodexResourceContext({ agentStore: { get: async () => record }, builds: {}, resources: {} });
  const calls = [];
  const toolAdapter = {
    listNativeA2aTools: () => [send, discover],
    async callNativeA2aTool(...args) {
      calls.push(args);
      return { status: 'uncertain', content: { code: 'remote_reply_unknown' } };
    },
  };
  const prepared = await context({ agentId: 'agent', runtime: 'native-engine', nativeService: true, agent: owner, toolAdapter });
  const [write, read] = prepared.dynamicTools;
  assert.equal(write.effectProtocol, 'agentkit.engine-host-tool-effect/v1');
  assert.equal(read.readOnly, true);
  assert.equal(read.effectProtocol, undefined);
  const signal = new AbortController().signal;
  const call = { name: write.name, runId: 'run1', callId: 'model-call', arguments: { agent: 'research', message: 'test' }, signal };
  assert.equal((await prepared.nativeHostToolHandler(call)).content.code, 'A2A_EFFECT_UNBOUND');
  assert.equal(calls.length, 0);
  const effect = { contract: write.effectProtocol, operationKey: 'tool-1' };
  assert.equal((await prepared.nativeHostToolHandler({ ...call, effect })).status, 'uncertain');
  await prepared.nativeHostToolHandler({ ...call, effect });
  await prepared.nativeHostToolHandler({ ...call, effect, runId: 'run2' });
  assert.deepEqual(calls[0].slice(0, 2), [write.name, call.arguments]);
  assert.equal(calls[0][2].agent, owner);
  assert.equal(calls[0][2].signal, signal);
  assert.equal(calls[0][2].callId, calls[1][2].callId);
  assert.notEqual(calls[0][2].callId, calls[2][2].callId);
  assert.deepEqual((await context({ agentId: 'agent', runtime: 'codex', agent: owner, toolAdapter })).dynamicTools, []);
});

test('independent Team roles use only the frozen role and the actual Session-scoped Team tools', async () => {
  const runtimeRecord = { metadata: { id: 'team-role-0123456789abcdef01234567', revision: 4, teamRole: { name: 'lead' } },
    spec: { instructions: { system: 'frozen role instructions' }, bindings: {} } };
  const owner = { session: { id: 'lead-session' } };
  const calls = [];
  const context = createCodexResourceContext({ agentStore: {
    get: () => assert.fail('Team roles have no AgentStore row'),
    getRevision: () => assert.fail('Team roles have no AgentStore revision'),
  }, builds: {}, resources: {} });
  const toolAdapter = {
    listNativeTeamTools(agent) {
      assert.equal(agent, owner);
      return [{ name: 'list_agents', readOnly: true }, { name: 'send_message', readOnly: false }];
    },
    async callNativeTeamTool(...args) { calls.push(args); return { status: 'ok', content: { accepted: true } }; },
  };
  const input = { agentId: runtimeRecord.metadata.id, agentRevision: 4, runtime: 'native-engine', nativeService: true,
    runtimeRecord, agent: owner, toolAdapter };
  await assert.rejects(context({ ...input, agentRevision: 5 }), { code: 'TEAM_PRESET_CONFLICT' });
  const prepared = await context(input);
  assert.match(prepared.systemPrompt, /frozen role instructions/);
  const [read, write] = prepared.dynamicTools;
  assert.equal(read.readOnly, true);
  assert.ok(write.effectProtocol);
  const call = { name: write.name, runId: 'lead-run', callId: 'call-1', arguments: { target: 'checker', message: 'task' } };
  assert.equal((await prepared.nativeHostToolHandler(call)).content.code, 'TEAM_EFFECT_UNBOUND');
  assert.equal(calls.length, 0);
  const result = await prepared.nativeHostToolHandler({ ...call, effect: { contract: write.effectProtocol, operationKey: 'write-1' } });
  assert.equal(result.content.accepted, true);
  assert.equal(calls[0][2].agent, owner);
});

test('an independent browser call keeps the structured screenshot and the original effect identity', async () => {
  const name = 'browser_inspect_workspace';
  const owner = { session: { id: 'browser-session' } };
  const definition = { name, readOnly: false, timeoutMs: 110000, parameters: { type: 'object' } };
  const record = { spec: { bindings: { tools: [{ resourceId: name }] } } };
  const context = createCodexResourceContext({ agentStore: { get: async () => record }, builds: {}, resources: {} });
  const calls = [];
  const content = { ok: true, screenshot_path: '.artifacts/browser.png' };
  const prepared = await context({ agentId: 'agent', runtime: 'native-engine', nativeService: true, agent: owner, toolAdapter: {
    nativeBrowserTool: definition,
    listTools: () => [{ ...definition, resourceId: name }],
    callNativeBrowserTool: async (args, options) => { calls.push({ args, ...options }); return { status: 'ok', content }; },
  } });
  assert.equal(prepared.dynamicTools.length, 1);
  const [tool] = prepared.dynamicTools;
  assert.equal(tool.name, name);
  assert.equal(tool.timeoutMs, 110000);
  assert.equal(tool.readOnly, false);
  const signal = new AbortController().signal;
  const input = { name, arguments: { path: 'starark/index.html' }, signal, runId: 'run', callId: 'model-call' };
  assert.equal((await prepared.nativeHostToolHandler(input)).content.code, 'BROWSER_EFFECT_UNBOUND');
  assert.equal(calls.length, 0);
  const admitted = { ...input, effect: { contract: 'agentkit.engine-host-tool-effect/v1', operationKey: 'browser-effect' } };
  assert.equal(tool.effectProtocol, admitted.effect.contract);
  assert.deepEqual(await prepared.nativeHostToolHandler(admitted), { status: 'ok', content });
  await prepared.nativeHostToolHandler({ ...admitted, callId: 'another-model-call' });
  assert.equal(calls[0].callId, calls[1].callId);
  assert.equal(calls[0].agent, owner);
  assert.equal(calls[0].signal, signal);
  assert.deepEqual(calls[0].args, input.arguments);
});

test('Native Harness receives the selected Agent revision’s child roles', async () => {
  const roles = [{ name: 'reviewer', instructions: 'Review the implementation.', tools: ['read_workspace_file'] }];
  const store = {
    get: async () => assert.fail('A revision-scoped turn must not read the current Agent.'),
    getRevision: async (id, revision) => {
      assert.equal(id, 'demo');
      assert.equal(revision, 5);
      return { spec: { subAgents: roles } };
    },
  };
  const context = createCodexResourceContext({ agentStore: store, builds: {}, resources: {} });
  const result = await context({ agentId: 'demo', agentRevision: 5, runtime: 'native-engine', nativeService: true });
  assert.deepEqual(result.nativeChildRoles, roles);
  assert.notEqual(result.nativeChildRoles[0], roles[0]);
  const codex = await context({ agentId: 'demo', agentRevision: 5, runtime: 'codex' });
  assert.equal(codex.nativeChildRoles, undefined);
});

test('KSXC only exempts a declared OAuth directory lookup from business tool approval', async () => {
  const bindings = { mcpServers: [{ resourceId:'cloud' }, { resourceId:'static' }] };
  const calls = [], approvals = [];
  const context = createCodexResourceContext({
    agentStore: { get: async () => ({ spec:{ bindings } }) }, builds:{},
    resources: {
      oauth: { bindings: new Map([['cloud', {}]]) },
      listMcpTools: async ref => [{ name: ref.resourceId, inputSchema: {type:'object'} }],
      callMcpTool: async ref => calls.push(ref.resourceId),
    },
  });
  const prepared = await context({ agentId:'agent', runtime:'ksxc',
    authorizeTool: async request => { approvals.push(request); return 'rejected'; } });
  const call = (index,operation,tool) => prepared.toolHandler({name:prepared.dynamicTools[index].name,
    arguments:{operation,tool,arguments:{password:'must-not-be-displayed'}}});
  await call(0,'list');
  await assert.rejects(call(0,'call','get_vpc'),{code:'KSXC_TOOL_NOT_APPROVED'});
  await assert.rejects(call(0,'call','unsafe\nname'),{code:'KSXC_TOOL_NOT_APPROVED'});
  await assert.rejects(call(1,'list'),{code:'KSXC_TOOL_NOT_APPROVED'});
  assert.deepEqual(calls,['cloud']);
  assert.equal(approvals.length,3);
  assert.equal(approvals[0].reason, '调用 MCP cloud 的工具 get_vpc');
  assert.doesNotMatch(approvals[1].reason, /unsafe|password/);
  assert.equal(approvals[2].reason, '执行已绑定的 KSXC 业务工具');
});
