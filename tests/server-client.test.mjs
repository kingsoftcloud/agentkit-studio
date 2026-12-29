import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCloudAgentUpdate, createAgentEngineClient, createAgentEngineDeploymentClient, AgentEngineError } from '../src/server-client.mjs';
import { createCloudEndpointPolicy } from '../src/cloud-endpoints.mjs';

function configuration(values) { return { resolve: async () => ({ values, sources: {} }) }; }
const endpointOptions = { innerKopUrl: 'http://kop.test', innerIamUrl: 'http://iam.test' };

test('managed KSXC authorization uses the signed caller and an opaque attempt ID', async () => {
  const calls = [];
  const client = createAgentEngineClient({
    configuration: configuration({ cloudServerUrl: 'https://aicp.api.ksyun.com', cloudAccessKey: 'AKTEST', cloudSecretKey: 'SKTEST', cloudRegion: 'pre-online' }),
    fetchImpl: async (url, init) => {
      assert.equal(url.origin, 'https://aicp.api.ksyun.com');
      assert.match(init.headers.Authorization, /^AWS4-HMAC-SHA256 Credential=AKTEST\//);
      assert.equal(init.headers['X-KSC-CUSTOM-SOURCE'], 'pre');
      const body = JSON.parse(init.body);
      assert.equal(body.UserId, undefined);
      assert.equal(body.CompanyCode, undefined);
      calls.push([body.Action, body.AttemptId]);
      return Response.json({ Code: 0, Data: { Status: 'pending', AttemptId: 'fixture-attempt' } });
    },
  });
  for (const action of ['GetKsxcConnection', 'CreateKsxcConnection', 'GetKsxcConnectionResult', 'DeleteKsxcConnection']) {
    await client.action(action, action === 'GetKsxcConnectionResult' ? { AttemptId: 'fixture-attempt' } : {});
  }
  assert.deepEqual(calls, [['GetKsxcConnection', undefined], ['CreateKsxcConnection', undefined],
    ['GetKsxcConnectionResult', 'fixture-attempt'], ['DeleteKsxcConnection', undefined]]);
});

test('canonical KSXC connection Action names are admitted alongside legacy aliases', async () => {
  const actions = [];
  const client = createAgentEngineClient({
    configuration: configuration({ cloudServerUrl: 'https://aicp.api.ksyun.com', cloudAccessKey: 'AKTEST', cloudSecretKey: 'SKTEST', cloudRegion: 'pre-online' }),
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      actions.push(body.Action);
      return Response.json({ Code: 0, Data: { Status: 'disconnected' } });
    },
  });
  for (const action of ['CreateKsxcConnection', 'GetKsxcConnectionResult', 'DeleteKsxcConnection']) {
    await client.action(action, action === 'GetKsxcConnectionResult' ? { AttemptId: 'attempt' } : {});
  }
  assert.deepEqual(actions, ['CreateKsxcConnection', 'GetKsxcConnectionResult', 'DeleteKsxcConnection']);
});

test('template environment selection keeps ordinary resource calls on the configured environment',async()=>{
 const requests=[],values={cloudAccessKey:'AKTEST',cloudSecretKey:'SKTEST',cloudRegion:'cn-beijing-6'};
 const client=createAgentEngineClient({configuration:configuration(values),fetchImpl:async(url,init)=>{requests.push(init);return Response.json({Code:0,Data:{items:[]}});}});
 await client.action('ListStudioTemplates',{}, {templateEnvironment:'pre-online'});
 assert.equal(requests[0].headers['X-KSC-CUSTOM-SOURCE'],'pre');assert.equal(requests[0].headers['X-Ksc-Region'],'cn-beijing-6');
 await client.action('ListMCPs',{});assert.equal(requests[1].headers['X-KSC-CUSTOM-SOURCE'],undefined);assert.equal(values.cloudRegion,'cn-beijing-6');
 await assert.rejects(client.action('ListMCPs',{}, {templateEnvironment:'pre-online'}),{code:'INVALID_TEMPLATE_ENVIRONMENT'});
});

test('server client sends existing local Action API without requiring KsADK', async () => {
  let request;
  const client = createAgentEngineClient({
    configuration: configuration({ cloudServerUrl: 'http://127.0.0.1:8789', cloudRegion: 'cn-beijing-6', cloudServiceToken: 'local-token' }),
    fetchImpl: async (url, init) => {
      request = { url: String(url), init };
      return new Response(JSON.stringify({ Code: 0, RequestId: 'req-1', Data: { Agents: [{ AgentId: 'a1', Name: 'A', Status: 'READY', CreatedAt: '2026-10-08T00:00:00+00:00Z', UpdatedAt: '2026-10-08T01:00:00+00:00Z' }], Total: 1, Page: 1, PageSize: 20 } }), { status: 200 });
    },
  });
  const result = await client.listAgents({ page: 1, pageSize: 20 });
  assert.equal(result.items[0].id, 'a1');
  assert.equal(result.items[0].metadata.createdAt, '2026-10-08T00:00:00+00:00Z');
  assert.equal(result.items[0].metadata.updatedAt, '2026-10-08T01:00:00+00:00Z');
  assert.match(request.url, /\/agentengine\/api\/v1\/ListAgents$/);
  assert.equal(request.init.headers.Authorization, 'Bearer local-token');
  assert.equal(request.init.redirect, 'error');
});

test('custom remote origins never receive cloud AK/SK signing', async () => {
  const client = createAgentEngineClient({
    configuration: configuration({ cloudServerUrl: 'https://example.invalid', cloudAccessKey: 'AK', cloudSecretKey: 'SK' }),
    fetchImpl: async (_url, init) => {
      assert.equal(init.headers.Authorization, undefined);
      return new Response(JSON.stringify({ Code: 0, Data: { Agents: [], Total: 0 } }), { status: 200 });
    },
  });
  await assert.rejects(() => client.listAgents(), error => error instanceof AgentEngineError && error.code === 'SERVER_CREDENTIALS_MISSING');
});

test('custom remote origins use only their explicit service token for reads and RunAgent', async () => {
  const requests = [];
  const client = createAgentEngineClient({
    configuration: configuration({ cloudServerUrl: 'https://example.invalid', cloudAccessKey: 'AK', cloudSecretKey: 'SK', cloudServiceToken: 'service-token' }),
    sessionToken: 'loopback-token',
    fetchImpl: async (url, init) => {
      requests.push(url.pathname);
      assert.equal(init.headers.Authorization, 'Bearer service-token');
      assert.equal(init.headers['X-AgentKit-Session'], undefined);
      assert.equal(init.headers['X-Ksc-Source'], 'agentkit-studio');
      if (url.pathname.endsWith('/RunAgent')) return new Response('data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
      return Response.json({ Code: 0, Data: { Session: { SessionId: 'session' } } });
    },
  });
  assert.equal((await client.action('GetSession', { SessionId: 'session' })).data.Session.SessionId, 'session');
  assert.equal((await client.streamAction('RunAgent', { SessionId: 'session', Stream: true })).status, 200);
  assert.deepEqual(requests, ['/agentengine/api/v1/GetSession', '/agentengine/api/v1/RunAgent']);
});

test('KOP calls fail closed when cloud credentials are missing', async () => {
  const client = createAgentEngineClient({ configuration: configuration({ cloudServerUrl: 'https://aicp.api.ksyun.com' }), fetchImpl: async () => { throw new Error('must not call'); } });
  await assert.rejects(() => client.listAgents(), error => error instanceof AgentEngineError && error.code === 'CLOUD_CREDENTIALS_MISSING');
});

test('KOP calls copy the AWS4 Authorization header into fetch', async () => {
  const client = createAgentEngineClient({
    configuration: configuration({ cloudServerUrl: 'https://aicp.api.ksyun.com', cloudAccessKey: 'AKTEST', cloudSecretKey: 'SKTEST' }),
    fetchImpl: async (_url, init) => {
      assert.match(init.headers.Authorization, /^AWS4-HMAC-SHA256 Credential=AKTEST\//);
      assert.equal(init.headers['X-Action'], 'ListAgents');
      return new Response(JSON.stringify({ Code: 0, Data: { Agents: [], Total: 0, Page: 1, PageSize: 20 } }), { status: 200 });
    },
  });
  await client.listAgents();
});

test('KOP signs SubmitInteraction with the strict Server body and preserves ordinary Action bodies', async () => {
  const requests = [];
  const decision = {
    AgentId: 'agent-1', SessionId: 'session-1', RunId: 'run_fixture', InteractionId: 'appr_fixture',
    ExpectedRevision: 1, InteractionAction: 'approve', Response: {}, IdempotencyKey: 'approval-fixture',
  };
  const client = createAgentEngineClient({
    configuration: configuration({ cloudServerUrl: 'https://aicp.api.ksyun.com', cloudAccessKey: 'AKTEST',
      cloudSecretKey: 'SKTEST', cloudSessionToken: 'session-token', cloudRegion: 'pre-online' }),
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      return Response.json({ Code: 0, Data: {} });
    },
  });

  await client.action('SubmitInteraction', decision);
  await client.action('ListAgents', { Page: 1, PageSize: 20 });

  const [approval, ordinary] = requests;
  assert.deepEqual(JSON.parse(approval.init.body), { ...decision, Action: 'SubmitInteraction' });
  assert.deepEqual(Object.fromEntries(approval.url.searchParams), { Action: 'SubmitInteraction', Version: '2024-06-12' });
  assert.equal(approval.init.method, 'POST');
  assert.equal(approval.init.headers['X-Action'], 'SubmitInteraction');
  assert.equal(approval.init.headers['X-Version'], '2024-06-12');
  assert.equal(approval.init.headers['X-Ksc-Region'], 'cn-beijing-6');
  assert.equal(approval.init.headers['X-KSC-CUSTOM-SOURCE'], 'pre');
  assert.equal(approval.init.headers['X-Amz-Security-Token'], 'session-token');
  assert.match(approval.init.headers.Authorization, /^AWS4-HMAC-SHA256 Credential=AKTEST\/\d{8}\/cn-beijing-6\/aicp\/aws4_request,/);
  assert.deepEqual(JSON.parse(ordinary.init.body), {
    Page: 1, PageSize: 20, Service: 'aicp', Action: 'ListAgents', Version: '2024-06-12',
    SdkVersion: 'agentkit-studio', Region: 'cn-beijing-6', Accesskey: 'AKTEST',
  });
});

test('KOP falls back to the intranet endpoint for inner-only accounts', async () => {
  const urls = [];
  const client = createAgentEngineClient({
    ...endpointOptions,
    configuration: configuration({ cloudServerUrl: 'https://aicp.api.ksyun.com', cloudAccessKey: 'AKTEST', cloudSecretKey: 'SKTEST' }),
    fetchImpl: async (url, init) => {
      urls.push(String(url));
      if (urls.length === 1) return new Response(JSON.stringify({ Error: { Message: 'The inner account can only access through intranet' } }), { status: 403 });
      assert.match(init.headers.Authorization, /^AWS4-HMAC-SHA256 Credential=AKTEST\//);
      return new Response(JSON.stringify({ Code: 0, Data: { Agents: [], Total: 0, Page: 1, PageSize: 20 } }), { status: 200 });
    },
  });
  await client.listAgents();
  assert.match(urls[1], /^http:\/\/kop\.test\//);
});

test('ListAgents distinguishes KOP credential failures from missing permissions and service errors', async () => {
  for (const [status, code, expected] of [
    [403, 'AccessDenied', 'CLOUD_ACCESS_DENIED'],
    [401, 'ExpiredToken', 'CLOUD_CREDENTIALS_INVALID'],
    [500, 'InternalError', 'SERVER_ACTION_FAILED'],
  ]) {
    const client = createAgentEngineClient({
      ...endpointOptions,
      configuration: configuration({ cloudServerUrl: 'https://aicp.api.ksyun.com', cloudAccessKey: 'AKTEST', cloudSecretKey: 'SKTEST' }),
      fetchImpl: async () => new Response(JSON.stringify({ Error: { Code: code, Message: 'private gateway detail' } }), { status }),
    });
    await assert.rejects(client.listAgents(), { code: expected });
  }
});

test('inner-account denial uses the official default KOP fallback without runtime configuration', async () => {
  const urls = [];
  const defaults = createCloudEndpointPolicy();
  const client = createAgentEngineClient({
    configuration: configuration({ cloudServerUrl: 'https://aicp.api.ksyun.com', cloudAccessKey: 'AKTEST', cloudSecretKey: 'SKTEST' }),
    fetchImpl: async url => {
      urls.push(new URL(url).origin);
      return new Response(JSON.stringify({ Error: { Message: 'The inner account can only access through intranet' } }), { status: 403 });
    },
  });
  await assert.rejects(() => client.listAgents(), { code: 'SERVER_ACTION_FAILED' });
  assert.deepEqual(urls, [defaults.publicKop.origin, defaults.innerKop.origin]);
});

test('DeleteAgent explains a rejected request without leaking upstream content or releasing an ambiguous write', async () => {
  for (const [status, body, code, message] of [
    [400, { Data: null }, 'DEPLOYMENT_DELETE_REJECTED', /拒绝.*核对关联组件/],
    [400, { Data: { AgentId: 'ar-test' } }, 'SERVER_ACTION_FAILED', /无法确认删除结果/],
    [400, { Data: { Status: 'DELETING', Error: { Code: 'INVALID_PARAMETER' } } }, 'SERVER_ACTION_FAILED', /无法确认删除结果/],
    [400, { Action: 'UpdateAgent' }, 'SERVER_ACTION_FAILED', /无法确认删除结果/],
    [409, { Data: { Error: { Code: 'AGENT_LIFECYCLE_BUSY' } } }, 'DEPLOYMENT_DELETE_BUSY', /暂时无法删除/],
    [409, { Data: { Accepted: true, Error: { Code: 'AGENT_LIFECYCLE_BUSY' } } }, 'SERVER_ACTION_FAILED', /核对删除结果/],
    [403, {}, 'SERVER_ACTION_FAILED', /无权删除/],
    [504, {}, 'SERVER_ACTION_FAILED', /无法确认删除结果/],
  ]) {
    const client = createAgentEngineDeploymentClient({
      configuration: configuration({ cloudServerUrl: 'http://127.0.0.1:8789', cloudServiceToken: 'local-token' }),
      fetchImpl: async () => Response.json({ Code: status, RequestId: 'delete-req', Action: 'DeleteAgent',
        Message: 'private upstream detail', ...body }, { status }),
    });
    await assert.rejects(() => client.forAgent('ar-test').remove(), error => error.code === code && error.status === status
      && error.action === 'DeleteAgent' && error.requestId === 'delete-req' && message.test(error.message)
      && !error.message.includes('private'));
  }
});

test('UpdateAgent maps only a structured ManagedRuntime version rejection to a stale deployment preview', async () => {
  const conflict = { Code: 'VERSION_CONFLICT', Message: 'private upstream detail' };
  const cases = [
    { status: 409, error: { Data: { Error: conflict, CurrentVersionId: 'new-version' } }, code: 'DEPLOYMENT_PREVIEW_STALE' },
    { status: 200, error: { Error: conflict }, code: 'DEPLOYMENT_PREVIEW_STALE' },
    { status: 409, error: { Message: 'VERSION_CONFLICT' }, code: 'SERVER_ACTION_FAILED' },
    { status: 409, error: { Data: { Error: { ...conflict, Code: 'AGENT_LIFECYCLE_BUSY' } } }, code: 'AGENT_LIFECYCLE_BUSY' },
  ];
  for (const { status, error: body, code } of cases) {
    const client = createAgentEngineDeploymentClient({
      configuration: configuration({ cloudServerUrl: 'http://127.0.0.1:8789', cloudServiceToken: 'local-token' }),
      fetchImpl: async () => Response.json({ Code: 409, RequestId: 'update-req', Action: 'UpdateAgent', ...body }, { status }),
    });
    await assert.rejects(
      () => client.forAgent('ar-managed-test').update({ DeploymentType: 'ManagedRuntime', ExpectedVersionId: 'old-version' }),
      error => error instanceof AgentEngineError
        && error.code === code && error.status === 409 && error.action === 'UpdateAgent' && error.requestId === 'update-req'
        && !error.message.includes('private upstream detail'),
    );
  }
});

test('the shared version list is signed and scoped rollback is Host-only', async () => {
  const calls = [];
  const agentId = 'ar-version-test';
  const read = createAgentEngineClient({
    configuration: configuration({ cloudServerUrl: 'https://aicp.api.ksyun.com', cloudAccessKey: 'AKTEST', cloudSecretKey: 'SKTEST', cloudRegion: 'pre-online' }),
    fetchImpl: async (url, init) => {
      assert.equal(url.searchParams.get('Action'), 'ListVersions');
      assert.match(init.headers.Authorization, /^AWS4-HMAC-SHA256 Credential=AKTEST\//);
      assert.equal(init.headers['X-KSC-CUSTOM-SOURCE'], 'pre');
      calls.push(JSON.parse(init.body));
      return Response.json({ Code: 0, Data: { Versions: [], Page: 2, PageSize: 10, TotalCount: 0 } });
    },
  });
  const { data } = await read.action('ListVersions', { AgentId: agentId, Page: 2, PageSize: 10 });
  assert.equal(data.Page, 2);
  assert.deepEqual(calls.map(({ AgentId, Page, PageSize }) => [AgentId, Page, PageSize]), [[agentId, 2, 10]]);
  await assert.rejects(() => read.action('RollbackVersion', { AgentId: agentId }), { code: 'ACTION_NOT_ALLOWED' });

  const write = createAgentEngineDeploymentClient({
    configuration: configuration({ cloudServerUrl: 'http://127.0.0.1:8789', cloudServiceToken: 'local-token' }),
    fetchImpl: async (url, init) => {
      assert.equal(url.pathname, '/agentengine/api/v1/RollbackVersion');
      assert.deepEqual(JSON.parse(init.body), { AgentId: agentId, TargetVersionId: 'v1', ExpectedVersionId: 'v2', ClientToken: 'rollback-request' });
      return Response.json({ Code: 409, Data: { Error: { Code: 'VERSION_CONFLICT' } } });
    },
  }).forAgent(agentId);
  const rollback = { TargetVersionId: 'v1', ExpectedVersionId: 'v2', ClientToken: 'rollback-request' };
  assert.throws(() => write.rollbackVersion({ ...rollback, AgentId: 'ar-different' }), { code: 'DEPLOYMENT_AGENT_MISMATCH' });
  await assert.rejects(() => write.rollbackVersion(rollback), { code: 'DEPLOYMENT_PREVIEW_STALE', action: 'RollbackVersion' });
});

test('runtime endpoint injection rejects malformed origins and the public origin before any request', async () => {
  const credentialOrigin = new URL('http://kop.test');
  credentialOrigin.username = 'fixture-user';
  credentialOrigin.password = 'fixture-password';
  const client = overrides => createAgentEngineClient({
    configuration: configuration({}),
    fetchImpl: async () => assert.fail('invalid runtime origin reached fetch'),
    ...overrides,
  });
  for (const value of [credentialOrigin.href, 'http://kop.test:8080', 'http://kop.test/path',
    'http://kop.test?key=value', 'http://kop.test#fragment', 'ftp://kop.test', 'not a URL']) {
    for (const field of ['innerKopUrl', 'innerIamUrl']) {
      await assert.rejects(client({ [field]: value }).action('ListAgents'), { code: 'SERVER_URL_INVALID' });
    }
  }
  await assert.rejects(client({ innerKopUrl: 'https://aicp.api.ksyun.com' }).action('ListAgents'), { code: 'SERVER_URL_INVALID' });
  await assert.rejects(client({ innerIamUrl: 'https://iam.api.ksyun.com' }).action('ListAgents'), { code: 'SERVER_URL_INVALID' });
});

test('Skill GET falls back to the injected KOP once and does not retry its denial', async () => {
  for (const rejectInner of [false, true]) {
    const origins = [];
    const client = createAgentEngineClient({ ...endpointOptions,
      configuration: configuration({ cloudAccessKey: 'AKTEST', cloudSecretKey: 'SKTEST' }),
      fetchImpl: async (url, init) => {
        origins.push(new URL(url).origin);
        assert.equal(init.method, 'GET');
        assert.equal(init.headers['X-Ksc-Source'], 'agentkit-studio');
        assert.match(init.headers.Authorization, /^AWS4-HMAC-SHA256 Credential=AKTEST\//);
        if (origins.length === 1 || rejectInner) return Response.json({ Error: { Message: 'The inner account can only access through intranet' } }, { status: 403 });
        return Response.json({ Code: 0, Data: { Skills: [] } });
      },
    });
    const result = client.skillAction('ListSkillsBySpaceId', { SpaceId: 'space-test' });
    if (rejectInner) await assert.rejects(result, { code: 'SKILL_SERVICE_FAILED' });
    else assert.deepEqual((await result).data, { Skills: [] });
    assert.deepEqual(origins, ['https://aicp.api.ksyun.com', endpointOptions.innerKopUrl]);
  }
});

test('streamAction signs directly configured runtime KOP and rejects an HTTP lookalike', async () => {
  let calls = 0;
  for (const cloudServerUrl of [endpointOptions.innerKopUrl, `${endpointOptions.innerKopUrl}.attacker.invalid`]) {
    const client = createAgentEngineClient({ ...endpointOptions,
      configuration: configuration({ cloudServerUrl, cloudAccessKey: 'AKTEST', cloudSecretKey: 'SKTEST' }),
      fetchImpl: async (url, init) => {
        calls++;
        assert.equal(new URL(url).origin, endpointOptions.innerKopUrl);
        assert.match(init.headers.Authorization, /^AWS4-HMAC-SHA256 Credential=AKTEST\//);
        return new Response('data: {}\n\n', { headers: { 'content-type': 'text/event-stream' } });
      },
    });
    const result = client.streamAction('RunAgent', { Stream: true });
    if (cloudServerUrl === endpointOptions.innerKopUrl) assert.equal((await result).status, 200);
    else await assert.rejects(result, { code: 'SERVER_URL_INVALID' });
  }
  assert.equal(calls, 1);
});

test('regular KOP Actions fall back when inner-account denial is XML', async () => {
  const urls = [];
  const client = createAgentEngineClient({
    ...endpointOptions,
    configuration: configuration({ cloudServerUrl: 'https://aicp.api.ksyun.com', cloudRegion: 'pre-online', cloudAccessKey: 'AKTEST', cloudSecretKey: 'SKTEST' }),
    fetchImpl: async (url, init) => {
      urls.push(String(url));
      if (urls.length === 1) return new Response('<ErrorResponse><Error><Code>InnerAccountCanOnlyAccessThroughIntranet</Code><Message>The inner account can only access through intranet</Message></Error></ErrorResponse>', { status: 403, headers: { 'content-type': 'application/xml' } });
      assert.match(init.headers.Authorization, /^AWS4-HMAC-SHA256 Credential=AKTEST\//);
      return new Response(JSON.stringify({ Code: 0, Data: { SessionId: 's1' } }), { status: 200 });
    },
  });
  const result = await client.action('CreateSession', { AgentId: 'a1', SessionId: 's1' });
  assert.equal(result.data.SessionId, 's1');
  assert.match(urls[1], /^http:\/\/kop\.test\//);
});

test('pre-online region signs with the real control region and keeps the pre source marker', async () => {
  const headersSeen = [];
  const client = createAgentEngineClient({
    configuration: configuration({ cloudServerUrl: 'https://aicp.api.ksyun.com', cloudRegion: 'pre-online', cloudAccessKey: 'AKTEST', cloudSecretKey: 'SKTEST' }),
    fetchImpl: async (_url, init) => {
      headersSeen.push(init.headers);
      return new Response(JSON.stringify({ Code: 0, Data: { Agents: [], Total: 0, Page: 1, PageSize: 20 } }), { status: 200 });
    },
  });
  await client.listAgents();
  assert.equal(headersSeen[0]['X-Ksc-Region'], 'cn-beijing-6');
  assert.equal(headersSeen[0]['X-KSC-CUSTOM-SOURCE'], 'pre');
  assert.match(headersSeen[0].Authorization, /cn-beijing-6\/aicp\/aws4_request/);
});

test('direct server client normalizes Agent detail and platform resources', async () => {
  const calls = [];
  const client = createAgentEngineClient({
    configuration: configuration({ cloudServerUrl: 'http://127.0.0.1:8789', cloudServiceToken: 'local-token' }),
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), body: JSON.parse(init.body) });
      const action = new URL(url).pathname.split('/').pop();
      const data = action === 'GetAgent'
        ? { Basic: { AgentId: 'a1', Name: 'A', Creator: '研发子账号', Revision: 3, Framework: 'dsh-native' }, ComponentConfig: {
          KnowledgeBase: { Id: 'kb-1', Name: '企业知识库', Region: 'cn-beijing-6' },
          Memory: { Id: 'mem-1', Name: '长期记忆', Region: 'cn-beijing-6' },
          SkillWorkspace: { Id: 'space-1', Name: '研发 Skills', Region: 'cn-beijing-6' },
        } }
        : { Items: [{ Id: 'kb-1', Name: '企业知识库', Region: 'cn-beijing-6' }], Total: 1 };
      return new Response(JSON.stringify({ Code: 0, RequestId: 'req-2', Data: data }), { status: 200 });
    },
  });
  const agent = await client.getAgent('a1');
  assert.equal(agent.metadata.revision, 3);
  assert.equal(agent.metadata.ownerName, '研发子账号');
  assert.deepEqual(agent.spec.bindings.plugins.map(item => item.config.binding.resource), [
    { kind: 'knowledge-base', id: 'kb-1', name: '企业知识库', region: 'cn-beijing-6' },
    { kind: 'memory-instance', id: 'mem-1', name: '长期记忆', region: 'cn-beijing-6' },
    { kind: 'skill-space', id: 'space-1', name: '研发 Skills', region: 'cn-beijing-6' },
  ]);
  assert.deepEqual(buildCloudAgentUpdate('a1', agent).Advanced.ComponentConfig, {
    KnowledgeBase: { Id: 'kb-1', Name: '企业知识库' },
    Memory: { Id: 'mem-1', Name: '长期记忆' },
    SkillWorkspace: { Id: 'space-1', Name: '研发 Skills' },
  });
  const resources = await client.listResource('knowledge-base');
  assert.equal(resources.items[0].id, 'kb-1');
  assert.deepEqual(calls.map(call => call.body), [{ AgentId: 'a1' }, {}]);
});

test('local Studio Agent detail falls back when shared GetAgent action is not mounted', async () => {
  const calls = [];
  const client = createAgentEngineClient({
    configuration: configuration({ cloudServerUrl: 'http://127.0.0.1:8789' }),
    sessionToken: 'studio-session',
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), method: init.method, session: init.headers['X-AgentKit-Session'] });
      if (String(url).endsWith('/agentengine/api/v1/GetAgent')) {
        return new Response(JSON.stringify({ Code: 404, Message: 'Studio 尚未实现共享 Web 动作：GetAgent' }), { status: 404 });
      }
      return new Response(JSON.stringify({ draft: {
        metadata: { id: 'local-a1', name: 'Local Agent', revision: 2 },
        spec: { runtime: { type: 'dsh-native' }, bindings: {} },
      } }), { status: 200, headers: { 'x-request-id': 'local-req' } });
    },
  });
  const agent = await client.getAgent('local-a1');
  assert.equal(agent.metadata.id, 'local-a1');
  assert.equal(agent.metadata.revision, 2);
  assert.deepEqual(calls, [
    { url: 'http://127.0.0.1:8789/agentengine/api/v1/GetAgent', method: 'POST', session: 'studio-session' },
    { url: 'http://127.0.0.1:8789/api/v1/agents/local-a1', method: 'GET', session: 'studio-session' },
  ]);
});

test('local Studio Agent catalog returns complete revisions without a Server Action fan-out', async () => {
  const calls = [];
  const client = createAgentEngineClient({
    configuration: configuration({ cloudServerUrl: 'http://127.0.0.1:8789' }),
    sessionToken: 'studio-session',
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), method: init.method });
      return new Response(JSON.stringify({ items: [{
        metadata: { id: 'local-agent', name: 'Local Agent', revision: 4 },
        spec: { runtime: { type: 'dsh-native' }, bindings: {
          modelProfileIds: ['model:one', 'model:two'],
          mcpServers: ['mcp:one'], skills: ['skill:one'],
        } },
      }], nextCursor: null }), { status: 200 });
    },
  });
  const result = await client.listAgents({ page: 1, pageSize: 20 });
  assert.equal(result.source, 'local-studio');
  assert.equal(result.items[0].spec.bindings.mcpServers.length, 1);
  assert.match(calls[0].url, /127\.0\.0\.1:8789\/api\/v1\/agents\?limit=20/);
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls.length, 1);
});

test('local AgentEngine catalog exposes Tool resources through the existing REST contract', async () => {
  let request;
  const client = createAgentEngineClient({
    configuration: configuration({ cloudServerUrl: 'http://127.0.0.1:8789' }),
    sessionToken: 'studio-session',
    fetchImpl: async (url, init) => {
      request = { url: String(url), init };
      return new Response(JSON.stringify({ items: [{ resourceId: 'tool:builtin:component-status:1.0.0', kind: 'tool', source: 'builtin', name: 'component_status', contract: { executor: 'builtin' } }], nextCursor: null }), { status: 200, headers: { 'x-request-id': 'catalog-1' } });
    },
  });
  const result = await client.listCatalogResources({ kind: 'tool', limit: 20 });
  assert.equal(result.items[0].resourceId, 'tool:builtin:component-status:1.0.0');
  assert.match(request.url, /\/api\/v1\/catalog\/resources\?kind=tool&limit=20/);
  assert.equal(request.init.headers['X-AgentKit-Session'], 'studio-session');
});

test('local cursor catalog keeps the next page reachable when the first window is full', async () => {
  const client = createAgentEngineClient({
    configuration: configuration({ cloudServerUrl: 'http://127.0.0.1:8789' }),
    sessionToken: 'studio-session',
    fetchImpl: async () => new Response(JSON.stringify({ items: Array.from({ length: 20 }, (_, index) => ({
      metadata: { id: `agent-${index}`, name: `Agent ${index}` }, spec: { runtime: { type: 'dsh-native' }, bindings: {} },
    })), nextCursor: 'more' }), { status: 200 }),
  });
  const result = await client.listAgents({ page: 1, pageSize: 20 });
  assert.equal(result.nextCursor, 'more');
  assert.equal(result.total, 21);
});

test('direct server client does not expose unapproved destructive actions', async () => {
  const client = createAgentEngineClient({ configuration: configuration({ cloudServerUrl: 'http://127.0.0.1:8789' }) });
  await assert.rejects(() => client.action('DeleteAgent', { AgentId: 'a1' }), error => error instanceof AgentEngineError && error.code === 'ACTION_NOT_ALLOWED');
});

test('cloud Agent updates translate Studio platform bindings to ComponentConfig', () => {
  const payload = buildCloudAgentUpdate('ar-cloud-1', {
    name: '知识助手',
    description: '云端检索助手',
    spec: { bindings: { plugins: [
      { config: { binding: { resource: { kind: 'knowledge-base', id: 'kb-1', name: '企业知识库' } } } },
      { config: { binding: { resource: { kind: 'memory-instance', id: 'mem-1', name: '长期记忆' } } } },
      { config: { binding: { resource: { kind: 'skill-space', id: 'space-1', name: '研发 Skills' } } } },
    ] } },
  });
  assert.deepEqual(payload, {
    AgentId: 'ar-cloud-1', Name: '知识助手', Description: '云端检索助手',
    Advanced: { ComponentConfig: {
      KnowledgeBase: { Id: 'kb-1', Name: '企业知识库' },
      Memory: { Id: 'mem-1', Name: '长期记忆' },
      SkillWorkspace: { Id: 'space-1', Name: '研发 Skills' },
    } },
  });
});

test('cloud ManagedRuntime updates include the editable system Prompt', () => {
  const payload = buildCloudAgentUpdate('ar-managed-1', {
    spec: { instructions: { system: '请用中文回答，并标注不确定信息。' }, bindings: { plugins: [] } },
  });
  assert.equal(payload.SystemPrompt, '请用中文回答，并标注不确定信息。');
});

test('cloud Agent updates reject local-only bindings instead of dropping them', () => {
  assert.throws(() => buildCloudAgentUpdate('ar-cloud-1', { spec: { bindings: { mcpServers: ['mcp-1'] } } }), error => error instanceof AgentEngineError && error.code === 'CLOUD_BINDING_UNSUPPORTED');
});

test('streamAction keeps RunAgent SSE on the Node credential boundary', async () => {
  let request;
  const client = createAgentEngineClient({
    configuration: configuration({ cloudServerUrl: 'http://127.0.0.1:8789', cloudServiceToken: 'local-token' }),
    fetchImpl: async (url, init) => {
      request = { url: String(url), init };
      return new Response('event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"ok"}\n\n', {
        status: 200, headers: { 'content-type': 'text/event-stream' },
      });
    },
  });
  const response = await client.streamAction('RunAgent', { AgentId: 'a1', SessionId: 's1', Stream: true });
  assert.equal(response.status, 200);
  assert.equal(request.init.headers.Authorization, 'Bearer local-token');
  assert.equal(request.init.headers.Accept, 'text/event-stream');
  assert.match(request.url, /\/agentengine\/api\/v1\/RunAgent$/);
});

test('completed JSON reads release their deadline before it fires', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let requestSignal;
  const client = createAgentEngineClient({
    timeoutMs: 100,
    configuration: configuration({ cloudServerUrl: 'http://127.0.0.1:8789' }),
    fetchImpl: async (_url, { signal }) => {
      requestSignal = signal;
      return Response.json({ Code: 0, Data: { Agents: [], Total: 0 } });
    },
  });
  await client.listAgents({ remoteOnly: true });
  t.mock.timers.tick(200);
  assert.equal(requestSignal.aborted, false);
});

test('managed reads enforce one deadline through fallback and pending response body', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const reading = Promise.withResolvers();
  const client = createAgentEngineClient({
    ...endpointOptions,
    timeoutMs: 100,
    configuration: configuration({ cloudAccessKey: 'AKTEST', cloudSecretKey: 'SKTEST' }),
    fetchImpl: async (url, { signal }) => {
      if (url.origin !== endpointOptions.innerKopUrl) {
        t.mock.timers.tick(60);
        return Response.json({ Error: { Message: 'The inner account can only access through intranet' } }, { status: 403 });
      }
      return { text() {
        reading.resolve(signal);
        return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
      } };
    },
  });
  const pending = client.listAgents({ remoteOnly: true, managedRuntimeOnly: true });
  const signal = await reading.promise;
  t.mock.timers.tick(39);
  assert.equal(signal.aborted, false);
  t.mock.timers.tick(1);
  assert.equal(signal.reason?.name, 'TimeoutError');
  await assert.rejects(pending, { code: 'SERVER_UNAVAILABLE' });
});

test('streamAction uses its longer runtime timeout instead of the JSON action timeout', async () => {
  const client = createAgentEngineClient({
    configuration: configuration({ cloudServerUrl: 'http://127.0.0.1:8789', cloudServiceToken: 'local-token' }),
    timeoutMs: 10,
    streamTimeoutMs: 100,
    fetchImpl: async (_url, init) => {
      await new Promise(resolve => setTimeout(resolve, 30));
      assert.equal(init.signal.aborted, false);
      return new Response('event: response.completed\ndata: {"type":"response.completed"}\n\n', {
        status: 200, headers: { 'content-type': 'text/event-stream' },
      });
    },
  });
  const response = await client.streamAction('RunAgent', { AgentId: 'a1', SessionId: 's1', Stream: true });
  assert.equal(response.status, 200);
});

test('streamAction does not pass a 200 JSON Action error to the SSE parser', async () => {
  const client = createAgentEngineClient({
    configuration: configuration({ cloudServerUrl: 'http://127.0.0.1:8789', cloudServiceToken: 'local-token' }),
    fetchImpl: async () => new Response(JSON.stringify({ Code: 409, RequestId: 'run-req-1', Error: { Message: 'runtime is not ready' } }), {
      status: 200, headers: { 'content-type': 'application/json' },
    }),
  });
  await assert.rejects(
    () => client.streamAction('RunAgent', { AgentId: 'a1', SessionId: 's1', Stream: true }),
    error => error instanceof AgentEngineError
      && error.code === 'SERVER_ACTION_FAILED'
      && error.status === 409
      && error.requestId === 'run-req-1',
  );
});

test('streamAction rejects a successful HTTP response without an SSE content type', async () => {
  const client = createAgentEngineClient({
    configuration: configuration({ cloudServerUrl: 'http://127.0.0.1:8789', cloudServiceToken: 'local-token' }),
    fetchImpl: async () => new Response('gateway closed the stream', {
      status: 200, headers: { 'content-type': 'text/plain' },
    }),
  });
  await assert.rejects(
    () => client.streamAction('RunAgent', { AgentId: 'a1', SessionId: 's1', Stream: true }),
    error => error instanceof AgentEngineError
      && error.code === 'SERVER_INVALID_RESPONSE'
      && error.status === 200,
  );
});

test('streamAction falls back when KOP returns an XML inner-account denial', async () => {
  const urls = [];
  const client = createAgentEngineClient({
    ...endpointOptions,
    configuration: configuration({ cloudServerUrl: 'https://aicp.api.ksyun.com', cloudRegion: 'pre-online', cloudAccessKey: 'AKTEST', cloudSecretKey: 'SKTEST' }),
    fetchImpl: async (url, init) => {
      urls.push(String(url));
      if (urls.length === 1) return new Response('<ErrorResponse><Error><Code>InnerAccountCanOnlyAccessThroughIntranet</Code><Message>The inner account can only access through intranet</Message></Error></ErrorResponse>', { status: 403, headers: { 'content-type': 'application/xml' } });
      assert.match(init.headers.Authorization, /^AWS4-HMAC-SHA256 Credential=AKTEST\//);
      return new Response('event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"ok"}\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
    },
  });
  const response = await client.streamAction('RunAgent', { AgentId: 'a1', SessionId: 's1', Stream: true });
  assert.equal(response.status, 200);
  assert.match(urls[0], /^https:\/\/aicp\.api\.ksyun\.com\//);
  assert.match(urls[1], /^http:\/\/kop\.test\//);
});

test('GetAgent uses the deployed framework when Basic omits it', async () => {
  const client = createAgentEngineClient({
    configuration: configuration({ cloudServerUrl: 'http://127.0.0.1:8789', cloudServiceToken: 'local-token' }),
    fetchImpl: async () => new Response(JSON.stringify({ Code: 0, Data: {
      Basic: { AgentId: 'cloud-langgraph', Name: 'Cloud LangGraph' },
      Deployment: { Framework: 'langgraph' },
    } }), { status: 200 }),
  });
  const agent = await client.getAgent('cloud-langgraph');
  assert.equal(agent.spec.runtime.type, 'langgraph');
});

test('GetAgent projects the server-owned SystemPrompt into the Studio edit spec', async () => {
  const client = createAgentEngineClient({
    configuration: configuration({ cloudServerUrl: 'http://127.0.0.1:8789', cloudServiceToken: 'local-token' }),
    fetchImpl: async () => new Response(JSON.stringify({ Code: 0, Data: {
      Basic: { AgentId: 'ar-managed', Name: '托管 Agent', Framework: 'dsh-native' },
      Deployment: { DeploymentType: 'ManagedRuntime', Framework: 'dsh-native' },
      SystemPrompt: '只回答已确认的信息。',
      ModelConfig: { Model: 'cloud-model', ApiKey: 'sensitive-model-value' },
      MemoryConfig: { Enabled: false, Token: 'sensitive-memory-value' },
    } }), { status: 200 }),
  });
  const agent = await client.getAgent('ar-managed');
  assert.equal(agent.source, 'agentengine-managed-runtime');
  assert.equal(agent.spec.instructions.system, '只回答已确认的信息。');
  assert.equal(agent.spec.model, 'cloud-model');
  assert.deepEqual(agent.spec.memory, { enabled: false });
  assert.doesNotMatch(JSON.stringify(agent.spec), /sensitive-/);
});

test('ListAgents marks flat ManagedRuntime rows for the Studio cloud catalog', async () => {
  const client = createAgentEngineClient({
    configuration: configuration({ cloudServerUrl: 'http://127.0.0.1:8789', cloudServiceToken: 'local-token' }),
    fetchImpl: async () => new Response(JSON.stringify({ Code: 0, Data: {
      Agents: [{ AgentId: 'ar-managed', Name: '托管 Codex', Creator: ' 研发子账号 ', Framework: 'codex', ArtifactType: 'ManagedRuntime', DeploymentType: 'ManagedRuntime', Status: 'RUNNING', CreatedAt: '2026-10-10T00:00:00Z' }],
      Total: 1, Page: 1, PageSize: 20,
    } }), { status: 200 }),
  });
  const result = await client.listAgents();
  assert.equal(result.items[0].source, 'agentengine-managed-runtime');
  assert.equal(result.items[0].managedRuntime, true);
  assert.equal(result.items[0].spec.runtime.type, 'codex');
  assert.equal(result.items[0].deployment.available, true);
  assert.equal(result.items[0].metadata.ownerName, '研发子账号');
});

test('remoteOnly ListAgents bypasses the localhost Studio draft catalog', async () => {
  const calls = [];
  const client = createAgentEngineClient({
    configuration: configuration({ cloudServerUrl: 'http://127.0.0.1:8789', cloudServiceToken: 'local-token' }),
    sessionToken: 'studio-session',
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), method: init.method });
      if (String(url).includes('/api/v1/agents')) return Response.json({ items: [{ id: 'local-only' }], total: 1 });
      return Response.json({ Code: 0, Data: { Agents: [{ AgentId: 'ar-managed', Name: '托管 DSH', Framework: 'dsh-native', DeploymentType: 'ManagedRuntime', Status: 'RUNNING' }], Total: 1, Page: 1, PageSize: 100 } });
    },
  });
  const result = await client.listAgents({ pageSize: 100, remoteOnly: true });
  assert.deepEqual(result.items.map(item => item.id), ['ar-managed']);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /ListAgents/);
});

test('ManagedRuntime ListAgents requests only the frameworks Studio can list', async () => {
  const calls = [];
  const client = createAgentEngineClient({
    configuration: configuration({ cloudServerUrl: 'http://127.0.0.1:8789' }),
    sessionToken: 'studio-session',
    fetchImpl: async (url, init) => {
      calls.push({ path: url.pathname, body: JSON.parse(init.body) });
      return Response.json({ Code: 0, Data: { Agents: [], Total: 0 } });
    },
  });
  await client.listAgents({ remoteOnly: true, managedRuntimeOnly: true, page: 2, pageSize: 100, query: 'name' });
  assert.deepEqual(calls, [{ path: '/agentengine/api/v1/ListAgents', body: {
    Page: 2, PageSize: 100, Name: 'name', DeploymentType: 'ManagedRuntime', Framework: ['dsh-native', 'codex', 'ksxc'],
  } }]);
});

test('ManagedRuntime ListAgents remembers the approved inner route for the same account and environment', async () => {
  const values = { cloudAccessKey: 'AKTEST', cloudSecretKey: 'SKTEST', cloudRegion: 'pre-online' };
  const publicKop = createCloudEndpointPolicy().publicKop.origin;
  const origins = [];
  const client = createAgentEngineClient({
    ...endpointOptions,
    configuration: configuration(values),
    fetchImpl: async url => {
      origins.push(url.origin);
      if (origins.length === 1) return Response.json({ Error: { Message: 'The inner account can only access through intranet' } }, { status: 403 });
      return Response.json({ Code: 0, Data: { Agents: [], Total: 0 } });
    },
  });
  const scoped = { remoteOnly: true, managedRuntimeOnly: true };
  await client.listAgents(scoped);
  await client.listAgents(scoped);
  await client.listAgents({ remoteOnly: true });
  values.cloudCustomSource = 'dev';
  await client.listAgents(scoped);
  values.cloudCustomSource = '';
  values.cloudAccessKey = 'AKOTHER';
  await client.listAgents(scoped);
  assert.deepEqual(origins, [publicKop, endpointOptions.innerKopUrl, endpointOptions.innerKopUrl,
    publicKop, publicKop, publicKop]);
});

test('an unavailable learned ListAgents route returns to the public endpoint', async () => {
  const publicKop = createCloudEndpointPolicy().publicKop.origin;
  const origins = [];
  const client = createAgentEngineClient({
    ...endpointOptions,
    configuration: configuration({ cloudAccessKey: 'AKTEST', cloudSecretKey: 'SKTEST' }),
    fetchImpl: async url => {
      origins.push(url.origin);
      if (origins.length === 1) return Response.json({ Error: { Message: 'The inner account can only access through intranet' } }, { status: 403 });
      if (origins.length === 3 && url.origin === endpointOptions.innerKopUrl) throw new Error('inner endpoint unavailable');
      return Response.json({ Code: 0, Data: { Agents: [], Total: 0 } });
    },
  });
  const scoped = { remoteOnly: true, managedRuntimeOnly: true };
  await client.listAgents(scoped);
  await client.listAgents(scoped);
  await client.listAgents(scoped);
  assert.deepEqual(origins, [publicKop, endpointOptions.innerKopUrl, endpointOptions.innerKopUrl, publicKop, publicKop]);
});

test('managed workbench list and detail share a verified route and ordinary Actions still start at public KOP', async () => {
  const publicKop = createCloudEndpointPolicy().publicKop.origin;
  const values = { cloudAccessKey: 'AKINNER', cloudSecretKey: 'SKTEST', cloudRegion: 'pre-online' };
  const calls = [];
  const client = createAgentEngineClient({
    ...endpointOptions,
    configuration: configuration(values),
    fetchImpl: async url => {
      const action = url.searchParams.get('Action');
      calls.push([action, url.origin]);
      if (calls.length === 1) return Response.json({ Error: { Message: 'The inner account can only access through intranet' } }, { status: 403 });
      const Data = action === 'ListAgents' ? { Agents: [], Total: 0 } : { Basic: { AgentId: 'ar-managed' } };
      return Response.json({ Code: 0, Data });
    },
  });
  const getDetail = () => client.getAgent('ar-managed', { workbenchDetail: true });
  assert.equal((await getDetail()).id, 'ar-managed');
  await client.listAgents({ remoteOnly: true, managedRuntimeOnly: true });
  await getDetail();
  await client.getAgent('ar-managed');
  await client.action('UpdateAgent', { AgentId: 'ar-managed' });
  values.cloudAccessKey = 'AKPUBLIC';
  await getDetail();
  await getDetail();
  assert.deepEqual(calls, [
    ['GetAgent', publicKop], ['GetAgent', endpointOptions.innerKopUrl],
    ['ListAgents', endpointOptions.innerKopUrl], ['GetAgent', endpointOptions.innerKopUrl],
    ['GetAgent', publicKop], ['UpdateAgent', publicKop],
    ['GetAgent', publicKop], ['GetAgent', publicKop],
  ]);
});

test('knowledge retrieval can select the AICP action version without changing the default API', async () => {
  let url;
  const client = createAgentEngineClient({
    configuration: configuration({ cloudServerUrl: 'https://aicp.api.ksyun.com', cloudAccessKey: 'AKTEST', cloudSecretKey: 'SKTEST' }),
    fetchImpl: async (requestUrl) => {
      url = String(requestUrl);
      return new Response(JSON.stringify({ Code: 0, Data: { Records: [] } }), { status: 200 });
    },
  });
  await client.action('RetrieveKnowledge', { DatasetId: 'kb-1', Query: 'hello' }, { apiVersion: '2025-11-14' });
  assert.match(url, /Action=RetrieveKnowledge/);
  assert.match(url, /Version=2025-11-14/);
});

test('Skill Service uses a signed GET action for cloud Skill Spaces', async () => {
  let request;
  const client = createAgentEngineClient({
    configuration: configuration({ cloudServerUrl: 'https://aicp.api.ksyun.com', cloudRegion: 'pre-online', cloudAccessKey: 'AKTEST', cloudSecretKey: 'SKTEST' }),
    fetchImpl: async (url, init) => {
      request = { url: String(url), init };
      return new Response(JSON.stringify({ Code: 0, RequestId: 'skill-req', Data: { Skills: [] } }), { status: 200 });
    },
  });
  const result = await client.skillAction('ListSkillsBySpaceId', { SpaceId: 'space-1', PageNumber: 1, PageSize: 100 });
  assert.deepEqual(result.data, { Skills: [] });
  assert.match(request.url, /Action=ListSkillsBySpaceId/);
  assert.match(request.url, /SpaceId=space-1/);
  assert.equal(request.init.method, 'GET');
  assert.match(request.init.headers.Authorization, /^AWS4-HMAC-SHA256 Credential=AKTEST\//);
});

test('Native Skill space and public listings use the Skill GET allowlist and signing boundary', async () => {
  const calls = [];
  const client = createAgentEngineClient({ configuration: configuration({ cloudServerUrl: 'https://aicp.api.ksyun.com',
    cloudAccessKey: 'AKTEST', cloudSecretKey: 'SKTEST' }), fetchImpl: async (url, init) => {
    calls.push({ url: new URL(url), init }); return Response.json({ Code: 0, Data: { Skills: [] } });
  } });
  for (const action of ['ListSkillSpaces', 'ListAvailablePremadeSkills']) await client.skillAction(action);
  assert.deepEqual(calls.map(call => call.url.searchParams.get('Action')), ['ListSkillSpaces', 'ListAvailablePremadeSkills']);
  assert.ok(calls.every(call => call.init.method === 'GET' && call.init.redirect === 'error'
    && /^AWS4-HMAC-SHA256 Credential=AKTEST\//.test(call.init.headers.Authorization)));
  await assert.rejects(client.skillAction('DeleteSkill'), { code: 'ACTION_NOT_ALLOWED' });
});

test('QueryMemorySdk accepts the native response shape without a Code field', async () => {
  let body;
  const client = createAgentEngineClient({
    configuration: configuration({ cloudServerUrl: 'https://aicp.api.ksyun.com', cloudAccessKey: 'AKTEST', cloudSecretKey: 'SKTEST' }),
    fetchImpl: async (_url, init) => {
      body = JSON.parse(init.body);
      return new Response(JSON.stringify({ Data: [{ Memories: [{ content: 'remembered' }] }] }), { status: 200 });
    },
  });
  const result = await client.action('QueryMemorySdk', { MemoryCollectionId: 'mem-1', AgentUserId: 'u-1', Query: 'q', Limit: 5, SceneId: '_sys_general' }, { apiVersion: '2025-11-14' });
  assert.deepEqual(result.data, [{ Memories: [{ content: 'remembered' }] }]);
  assert.equal(body.MemoryCollectionId, 'mem-1');
  assert.equal(body.AgentUserId, 'u-1');
  assert.equal(body.Service, 'aicp');
  assert.equal(body.Action, 'QueryMemorySdk');
  assert.equal(body.Version, '2025-11-14');
});

test('only the exact signed KOP deployment DryRun receipt authorizes the requested action and target', async () => {
  const seen = [];
  let reply = () => Response.json({ Error: { Code: 'DryRunOperation' }, RequestId: 'read-only-check' }, { status: 412 });
  const data = { RoleName: 'KsyunAgentEngineDefaultRole', HasPermission: true };
  const role = (Code = 0, fields = {}) => Response.json({ Action: 'CheckIamRole', Code, Data: { ...data, ...fields } });
  const wrapped = Message => role(403, { HasPermission: false, IamError: { Error: { Code: 'ServerNetworkError', Message } } });
  let readRole = () => role();
  let resolutions = 0;
  const client = createAgentEngineDeploymentClient({
    ...endpointOptions, configuration: { async resolve() {
      resolutions++;
      return { values: { cloudAccessKey: 'AKTEST', cloudSecretKey: 'SKTEST', cloudRegion: 'pre-online' } };
    } },
    fetchImpl: async (url, init) => {
      const action = url.searchParams.get('Action');
      if (url.hostname === 'iam.api.ksyun.com') {
        const identityAction = new URLSearchParams(init.body).get('Action');
        return Response.json(identityAction === 'ListAccessKeys'
          ? { ListAccessKeyResult: { AccessKeyMetadata: { member: [{ AccessKeyId: 'AKTEST', UserName: 'operator', Status: 'Active' }] } } }
          : { GetUserResult: { User: { UserName: 'operator', UserId: 'test-user', Krn: 'krn:ksc:iam::123456789:user/operator' } } });
      }
      if (action === 'CheckIamRole') {
        assert.equal(url.searchParams.has('DryRun'), false);
        assert.match(init.headers.Authorization, /AWS4-HMAC-SHA256/);
        assert.equal(init.headers['X-Ksc-Account-Id'], '123456789');
        assert.equal(JSON.parse(init.body).Region, 'cn-beijing-6');
        seen.push([action]);
        return readRole();
      }
      assert.equal(url.searchParams.get('DryRun'), 'true');
      const body = JSON.parse(init.body);
      assert.deepEqual(Object.keys(body).sort(), [...(body.AgentId ? ['AgentId'] : []), 'Accesskey', 'Action', 'Region', 'SdkVersion', 'Service', 'Version'].sort());
      assert.match(init.headers.Authorization, /AWS4-HMAC-SHA256/);
      if (url.hostname !== 'kop.test') return Response.json({ Error: { Message: 'inner account' } }, { status: 403 });
      seen.push([action, body.AgentId]);
      return reply();
    },
  });
  for (const [op, id] of [['create', undefined], ['update', 'ar-test'], ['rollback', 'ar-test']]) {
    assert.equal((await client.checkDeploymentPermission(op, id)).requestId, 'read-only-check');
  }
  assert.equal(resolutions, 3, 'the action and account role use the same resolved configuration');
  assert.deepEqual(seen, [['CreateAgentProduct', undefined], ['CheckIamRole'],
    ['UpdateAgent', 'ar-test'], ['CheckIamRole'], ['RollbackVersion', 'ar-test'], ['CheckIamRole']]);
  for (const [request, expected] of [
    [() => role(403, { HasPermission: false }), 'DEPLOYMENT_IAM_ROLE_MISSING'],
    [() => role(403, { HasPermission: false, IamError: { Error: { Code: 'NoSuchEntity.Role', Message: 'private' } } }), 'DEPLOYMENT_IAM_ROLE_MISSING'],
    [() => role(403, { HasPermission: false, IamError: { Error: { Code: 'RoleNoSuchEntity' } } }), 'DEPLOYMENT_IAM_ROLE_MISSING'],
    [() => wrapped(JSON.stringify({ RequestId: 'fixture', Error: { Code: 'RoleNoSuchEntity', Message: 'private' } })), 'DEPLOYMENT_IAM_ROLE_MISSING'],
    [() => wrapped(JSON.stringify({ Error: { Code: 'ServiceUnavailable', Message: 'private RoleNoSuchEntity' } }))],
    [() => wrapped('private RoleNoSuchEntity')],
    [() => wrapped('{"Error":{"Code":"RoleNoSuchEntity"')],
    [() => Response.json({ Error: { Code: 'AccessDenied' } }, { status: 403 }), 'DEPLOYMENT_IAM_ROLE_CHECK_DENIED'],
    [() => Response.json({ Error: { Code: 'ExpiredToken' } }, { status: 403 }), 'CLOUD_CREDENTIALS_INVALID'],
    [() => role(403, { HasPermission: false, IamError: { Error: { Code: 'ServiceUnavailable' } } })],
    [() => role(500, { HasPermission: false })], [() => role(0, { RoleName: 'AnotherRole' })],
    [() => role(0, { HasPermission: 'true' })], [() => Response.json({ Action: 'GetAgent', Code: 0, Data: data })],
    [() => new Response('private')], [() => { throw Error('private'); }],
  ]) {
    readRole = request;
    await assert.rejects(client.checkDeploymentPermission('create'), error =>
      error.code === (expected || 'DEPLOYMENT_IAM_ROLE_UNVERIFIED') && !error.message.includes('private'));
  }
  const beforeDenial = seen.length;
  for (const [status, code, expected] of [
    [403, 'AccessDenied', 'DEPLOYMENT_PERMISSION_DENIED'], [403, 'SignatureDoesNotMatch', 'CLOUD_CREDENTIALS_INVALID'],
    [403, 'InnerAccountCanOnlyAccessThroughIntranet', 'DEPLOYMENT_PERMISSION_UNVERIFIED'],
    [412, 'OtherCondition', 'DEPLOYMENT_PERMISSION_UNVERIFIED'], [200, 'DryRunOperation', 'DEPLOYMENT_PERMISSION_UNVERIFIED'],
  ]) {
    reply = () => Response.json({ Error: { Code: code, Message: 'private account detail' } }, { status });
    await assert.rejects(client.checkDeploymentPermission('update', 'ar-test'), error => error.code === expected && !error.message.includes('private'));
  }
  reply = () => new Response('<ErrorResponse><Error><Code>AccessDenied</Code></Error></ErrorResponse>', { status: 403 });
  await assert.rejects(client.checkDeploymentPermission('rollback', 'ar-test'), { code: 'DEPLOYMENT_PERMISSION_DENIED' });
  assert.ok(seen.slice(beforeDenial).every(([name]) => name !== 'CheckIamRole'));
  await assert.rejects(createAgentEngineClient({}).action('CheckIamRole'), { code: 'ACTION_NOT_ALLOWED' });
  assert.throws(() => client.checkDeploymentPermission('delete', 'ar-test'), { code: 'INVALID_DEPLOYMENT_PERMISSION_TARGET' });
  assert.throws(() => client.checkDeploymentPermission('update'), { code: 'INVALID_DEPLOYMENT_PERMISSION_TARGET' });
  const custom = createAgentEngineDeploymentClient({ configuration: configuration({ cloudServerUrl: 'https://example.com' }),
    fetchImpl: () => assert.fail('never probe writes on custom endpoints') });
  await assert.rejects(custom.checkDeploymentPermission('create'), { code: 'DEPLOYMENT_PERMISSION_UNVERIFIED' });
});

test('RunAgent conflict explains known causes without echoing payloads or retrying a possible write', async () => {
  for (const [http, envelope, hint] of [
    [200, { Code: 409, Message: 'Target DSH Agent version is not ready' }, /版本尚未就绪/],
    [409, { Error: { Code: 'INVOCATION_SESSION_MISMATCH' } }, /会话不匹配/],
    [200, { Code: 409, Message: 'private model text' }, /核对执行结果/],
  ]) {
    let calls = 0;
    const client = createAgentEngineClient({
      configuration: configuration({ cloudServerUrl: 'http://127.0.0.1:8789', cloudServiceToken: 'local-token' }),
      fetchImpl: async () => { calls++; return Response.json({ ...envelope, RequestId: 'req-conflict' }, { status: http }); },
    });
    await assert.rejects(client.streamAction('RunAgent', { AgentId: 'ar-a', SessionId: 's1', Stream: true }), error =>
      error.status === 409 && error.requestId === 'req-conflict' && hint.test(error.message) && !error.message.includes('private model text'));
    assert.equal(calls, 1);
  }
});

test('cloud MCP list preserves the resource identity without sending a creation credential to the client', async () => {
  const client = createAgentEngineClient({
    configuration: configuration({ cloudServerUrl: 'http://127.0.0.1:8789', cloudServiceToken: 'local-token' }),
    fetchImpl: async () => Response.json({ Code: 0, Data: { MCPs: [
      { mcp_id: 'mcp-one', name: 'Read Docs', status: 'running', api_key: 'creation-only' },
    ], Total: 1 } }),
  });
  const result = await client.listResource('mcp');
  assert.equal(result.items[0].resourceId, 'mcp-one');
  assert.equal(result.items[0].status, 'running');
  assert.equal(JSON.stringify(result).includes('creation-only'), false);
});

test('only confirmed input rejection is actionable after CreateAgentProduct (#23702)', async () => {
  const responses = [
    [{ Action: 'CreateAgentProduct', Code: 400, Data: { Error: { Code: 'INVALID_PARAMETER' } } }, 'DEPLOYMENT_INPUT_REJECTED'],
    [{ Action: 'Other', Code: 400, Data: { Error: { Code: 'INVALID_PARAMETER' } } }, 'SERVER_ACTION_FAILED'],
    [{ Action: 'CreateAgentProduct', Code: 400, Data: { AgentId: 'ar-1', Error: { Code: 'INVALID_PARAMETER' } } }, 'SERVER_ACTION_FAILED'],
    [{ Code: 409, Data: { Error: { Code: 'AGENT_LIFECYCLE_BUSY' } } }, 'AGENT_LIFECYCLE_BUSY'],
    [{ Code: 409 }, 'SERVER_ACTION_FAILED'],
  ];
  for (const [body, code] of responses) {
    const client = createAgentEngineDeploymentClient({
      configuration: configuration({ cloudServerUrl: 'http://127.0.0.1:8789', cloudServiceToken: 'local-token' }),
      fetchImpl: async () => Response.json({ ...body, Message: 'hidden secret' }, { status: body.Code }),
    });
    await assert.rejects(client.createAgent({ Name: 'agent' }), error => error.code === code && !error.message.includes('hidden secret'));
  }
});

test('managed description rejections require a matching action without a target (#23553)', async () => {
  const message = 'MANAGED_MANIFEST_INVALID: invalid description';
  for (const action of ['UpdateAgent', 'CreateAgentProduct']) {
    for (const [change, expected] of [
      [{}, 'DEPLOYMENT_DESCRIPTION_REJECTED'],
      [{ Message: 'private detail', Data: { Error: { Code: 'MANAGED_MANIFEST_INVALID' } } }, 'MANAGED_MANIFEST_INVALID'],
      [{ Message: 'private detail' }, 'SERVER_ACTION_FAILED'],
      [{ Data: { TargetVersionId: 'v2' } }, 'SERVER_ACTION_FAILED'],
      [{ Action: 'GetAgent' }, 'SERVER_ACTION_FAILED'],
      [{ Code: 503 }, 'SERVER_ACTION_FAILED'],
    ]) {
      const body = { Code: 400, Action: action, RequestId: 'write-1', Message: message, ...change };
      const client = createAgentEngineDeploymentClient({
        configuration: configuration({ cloudServerUrl: 'http://127.0.0.1:8789', cloudServiceToken: 'local-token' }),
        fetchImpl: async () => Response.json(body, { status: body.Code }),
      });
      const payload = { DeploymentType: 'ManagedRuntime' };
      await assert.rejects(action === 'UpdateAgent' ? client.forAgent('ar-managed-test').update(payload) : client.createAgent(payload),
        error => error.code === expected && error.requestId === 'write-1' && !error.message.includes('private detail'));
    }
  }
});
