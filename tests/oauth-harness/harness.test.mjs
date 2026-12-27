/** Real independent Harness service + Host callbacks. IAM/MCP are fixtures. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { createNativeEngineRuntime } from '../../src/providers/native-engine-runtime.mjs';
import { ManagedOAuth, MCP_AUTHORIZATION, oauthTool } from '../../src/oauth-harness/managed.mjs';
import { createNativeAutomationRunner } from '../../src/native-automation-runner.mjs';

const { createEngineService } = await import(new URL('engine-service.mjs',
  import.meta.resolve('@kingsoftcloud/agentkit-harness-node/native/engine-server')));
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1',
  () => resolve('http://127.0.0.1:' + server.address().port)));

const grantDelay = Number(process.env.OAUTH_WAIT_TEST_DELAY_MS || 6000);
for (const scenario of ['chat', 'key', 'oauth', 'mixed', 'waiting']) test(`independent Harness ${scenario} through the real service and Host callback`,
  { timeout: 30000 + grantDelay }, async t => {
    const root = mkdtempSync(join(tmpdir(), 'harness-oauth-'));
    const workspace = join(root, 'workspace'); mkdirSync(workspace);
    const sessionId = 'harness-oauth-session', runId = 'original-platform-run';
    const binding = { resourceId: 'cloud', description: 'Cloud API definitions' };
    const oauthDefinition = oauthTool(binding), useOAuth = ['oauth', 'mixed', 'waiting'].includes(scenario), useKey = ['key', 'mixed'].includes(scenario);
    let oauth, service, callback, keyCalls = 0, oauthCalls = 0, models = 0, grants = 0, authorized = false;
    const events = [], order = [];
    t.after(async () => {
      await service?.close();
      oauth?.close();
      if (callback?.listening) await new Promise(resolve => callback.close(resolve));
      rmSync(root, { recursive: true, force: true });
    });
    const session = { append(name) { events.push(name); } };
    const context = { get: name => name === 'sessions'
      ? { get: id => id === sessionId ? session : undefined, flush: async () => true } : undefined };
    oauth = new ManagedOAuth({
      runtime: { identity: { runtimeName: 'harness' }, declaration: { resources: {
        mcp_servers: [{ id: 'cloud', auth_mode: 'oauth' }],
      } } }, env: {}, ctx: context, directory: join(root, 'oauth'),
      adapters: {
        async callMcpTool(connection, name, args) {
          assert.equal(connection.headers.Authorization, 'Bearer fixture-access-token');
          assert.equal(name, 'GetApiDefinition'); assert.equal(args.Action, 'DescribeVpcs');
          oauthCalls++; order.push('oauth'); return { Action: 'DescribeVpcs', Version: '2016-03-04' };
        },
      },
    });
    oauth.initializeAuthority = async () => {};
    const wait = () => ({ wait_id: 'original-wait', revision: authorized ? 3 : 2,
      status: authorized ? 'credential_ready' : 'awaiting_authorization' });
    oauth.client.call = async (operation, body) => {
      assert(useOAuth, 'Chat and API Key must not enter the OAuth Broker');
      if (operation === 'AdmitMcpToolCall') return { config_id: 'cloud', session_id: sessionId };
      if (operation === 'RuntimeMcpOAuthIO') return { status: 'ready' };
      if (['EnsureMcpAuthorization', 'ConfirmMcpAuthorizationWait', 'GetMcpAuthorizationWait'].includes(operation)) return wait();
      if (operation === 'ResolveMcpCredential') {
        assert(authorized); return { resource: 'https://fixture.example.test/mcp', access_token: 'fixture-access-token' };
      }
      assert.fail('Unexpected Broker operation: ' + operation);
    };
    // This listener starts outside oauth.run, as a companion process callback
    // does. The saved Session binding must supply authority across that boundary.
    callback = createServer(async (request, response) => {
      try {
        assert.equal(request.headers.authorization, 'Bearer fixture-callback-token');
        let raw = ''; for await (const chunk of request) raw += chunk;
        const call = JSON.parse(raw);
        const result = await oauth.call(binding, call.arguments, {
          invocation: { sessionId, callId: call.callId },
        });
        response.setHeader('content-type', 'application/json'); response.end(JSON.stringify(result));
      } catch (error) { response.writeHead(500); response.end(JSON.stringify({ error: error.code || error.message })); }
    });
    const callbackOrigin = await listen(callback);
    service = createEngineService({ token: 'fixture-independent-harness-token',
      startup: { workspace, stateDir: join(root, 'engine'),
        scope: { tenantId: 'tenant', workspaceId: 'workspace', userId: 'user', agentId: 'agent' },
        model: { name: 'fixture-model', baseUrl: 'https://model.example.test/v1', apiKeyEnv: 'MODEL_KEY' } },
      env: { MODEL_KEY: 'fixture-model-key' },
      fetchImpl: async (_url, request) => {
        const body = JSON.parse(request.body); models++;
        assert.equal(body.tools.some(tool => tool.function.name === oauthDefinition.name), useOAuth);
        assert(!JSON.stringify(body).includes('fixture-access-token'));
        const steps = [ ...(useKey ? [['key_search', {}]] : []), ...(useOAuth ? [[oauthDefinition.name,
          { operation: 'call', tool: 'GetApiDefinition', arguments: { Action: 'DescribeVpcs' } }]] : []) ];
        const next = steps[models - 1];
        if (!next) {
          if (useOAuth) assert(JSON.stringify(body.messages).includes('DescribeVpcs'));
          assert.equal(keyCalls, useKey ? 1 : 0);
        }
        const delta = next ? { tool_calls: [{ index: 0, id: 'call-' + models, type: 'function',
          function: { name: next[0], arguments: JSON.stringify(next[1]) } }] } : { content: 'Verified original task.' };
        return new Response('data: ' + JSON.stringify({ id: 'fixture', choices: [{ index: 0, delta,
          finish_reason: next ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 2 } })
          + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
      },
    });
    const origin = await listen(service.server);
    const runtime = createNativeEngineRuntime({ stateRoot: join(root, 'host'), env: {
      AGENTKIT_ENGINE_SERVICE_URL: origin, AGENTKIT_ENGINE_SERVICE_TOKEN: 'fixture-independent-harness-token',
      AGENTKIT_ENGINE_SERVICE_WORKSPACE: workspace,
    } });
    const input = { runId, sessionId, requestId: 'original-request', platformSession: { sessionId },
      ...(useOAuth ? { [MCP_AUTHORIZATION]: { permit: 'fixture-permit', claims: { task_id: 'original-task' } } } : {}) };
    let turn = 0, nativeAbort, execution, grantTimer, prompts = 0, continuations = 0, canceled = 0;
    const nativeEvents = [];
    const stream = async (prompt, signal) => {
      const chunks = [];
      for await (const chunk of runtime.stream({ input: prompt, cwd: workspace,
        sessionId, turnId: 'turn-' + ++turn, sandbox: 'workspace-write', signal,
        dynamicTools: [...(useOAuth ? [oauthDefinition] : []), ...(useKey ? [{ name: 'key_search', description: 'Key search fixture', readOnly: true,
          inputSchema: { type: 'object', properties: {} } }] : [])],
        toolHandler: async call => {
          if (call.name === 'key_search') { keyCalls++; order.push('key'); return { status: 'ok', content: { evidence: 'Found once' } }; }
          assert.equal(call.name, oauthDefinition.name);
          const response = await fetch(callbackOrigin, { method: 'POST',
            headers: { authorization: 'Bearer fixture-callback-token' }, body: JSON.stringify(call) });
          assert.equal(response.status, 200, await response.clone().text());
          return { status: 'ok', content: await response.json() };
        },
      })) chunks.push(chunk);
      return chunks;
    };
    // Exercise the production runner's suspension boundary with a real remote
    // engine. Only the DSH Session API and external IAM/MCP are fixtures.
    const launch = prompt => {
      nativeAbort = new AbortController();
      execution = stream(prompt, nativeAbort.signal).then(chunks => {
        nativeEvents.push({ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: chunks.findLast(c => c.type === 'text')?.text }] } } },
          { type: 'turn/end', data: { reason: { kind: 'completed' } } });
      }, error => {
        if (!nativeAbort.signal.aborted) throw error;
        nativeEvents.push({ type: 'turn/end', data: { reason: { kind: 'aborted' } } });
      });
    };
    const agent = { session, whenIdle: () => execution,
      cancel() { canceled++; nativeAbort.abort(); },
      followup(message) { continuations++; launch(message.content[0].text); } };
    const services = { sessions: context.get('sessions'), agents: { withoutInitiator: fn => fn() },
      approval: { setPolicy() {} }, permissionPresets: { set() {} },
      sessionController: { create: async () => {}, resolveAgent: async () => ({ agent }),
        projections: async () => ({ asOfSeq: nativeEvents.length }),
        events: async () => ({ records: nativeEvents.map(event => ({ type: 'event', event })) }),
        prompt: async request => { prompts++; launch(request.content[0].text); } } };
    const runner = createNativeAutomationRunner({ getService: name => services[name], timeoutMs: 5000,
      admit: async () => ({ presetId: 'fixture' }) });
    t.after(() => clearTimeout(grantTimer));
    const result = await oauth.run(input, () => scenario === 'waiting'
      ? runner({ sessionId, occurrenceId: runId, input: 'Read the VPC definition.' })
      : stream('Find evidence and read the VPC definition.', AbortSignal.timeout(25000)),
      name => { if (name === 'mcp.authorization.requested') {
        grants++;
        if (scenario === 'waiting') grantTimer = setTimeout(() => { authorized = true; }, grantDelay);
        else authorized = true;
      } }, {});
    assert.equal(grants, useOAuth ? 1 : 0); assert.equal(keyCalls, useKey ? 1 : 0); assert.equal(oauthCalls, useOAuth ? 1 : 0);
    assert.deepEqual(order, [...(useKey ? ['key'] : []), ...(useOAuth ? ['oauth'] : [])]);
    assert.equal(scenario === 'waiting' ? result.output : result.findLast(chunk => chunk.type === 'text')?.text, 'Verified original task.');
    if (scenario === 'waiting') assert.deepEqual({ prompts, continuations, canceled }, { prompts: 1, continuations: 1, canceled: 1 });
    assert.equal(events.includes('mcp.authorization.updated'), useOAuth);
    assert.equal(oauth.listPending().length, 0);
    const saved = oauth.journal.db.prepare('SELECT value FROM managed_oauth_runs WHERE id=?').get(runId)?.value || '';
    assert(!saved.includes('fixture-access-token'));
    assert(!readFileSync(join(root, 'oauth', 'mcp-oauth.sqlite')).includes(Buffer.from('fixture-access-token')));
  });
