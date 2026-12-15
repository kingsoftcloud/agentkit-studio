import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentEngineClient } from '../src/server-client.mjs';
import { createLocalResourceAdapters } from '../src/local-resource-adapters.mjs';

function management(handler, credentials, innerMilvusUrl) {
  const calls = [];
  const values = { cloudAccessKey: 'AKTEST', cloudSecretKey: 'SKTEST', cloudRegion: 'pre-online', cloudAccountId: 'test' };
  const client = createAgentEngineClient({
    configuration: { resolve: async () => ({ values: { ...values } }) }, credentials, innerMilvusUrl,
    fetchImpl: async (url, init) => {
      const query = Object.fromEntries(url.searchParams);
      const call = { action: query.Action, query, body: init.body && JSON.parse(init.body), url,
        method: init.method, headers: new Headers(init.headers), redirect: init.redirect };
      calls.push(call);
      const result = handler(call);
      return result instanceof Response ? result : Response.json(result);
    },
  });
  return { client, run: client.manageCloudResource, values, calls };
}

test('KCBase and KSMem use their native IDs and confirmed billing, with no arbitrary gateway actions or body overrides', async () => {
  for (const [kind, read, update, create, remove, idKey, row] of [
    ['knowledge-base', 'DescribeKnowledgeBase', 'ModifyKnowledgeBase', 'CreateKnowledgeBase', 'DeleteKnowledgeBase', 'DatasetId', { Id: 'kb-1' }],
    ['memory-instance', 'GetMemoryCollection', 'UpdateMemoryCollection', 'CreateMemoryCollection', 'DeleteMemoryCollection', 'MemoryCollectionId', { MemoryCollectionId: 'mem-1' }],
  ]) {
    const { run, client, calls } = management(({ action }) => {
      if (action === read) return { ...row, Name: 'before', Secret: 'do-not-forward' };
      if (action === remove && kind === 'knowledge-base') return { Result: true };
      return row;
    });
    const resourceId = row.Id || row.MemoryCollectionId;
    await assert.rejects(client.action(create), { code: 'ACTION_NOT_ALLOWED' });
    const blank = await run({ kind, operation: 'inspect' });
    const submit = { kind, operation: 'create', ref: blank.ref, form: { name: 'before', ChargeType: 'other', projectId: '123', Region: 'other' } };
    await assert.rejects(run(submit), { code: 'CLOUD_RESOURCE_INVALID' });
    assert.equal(calls.length, 0);
    assert.equal((await run({ ...submit, confirmCost: true })).resourceId, resourceId);
    const detail = await run({ kind, resourceId, operation: 'inspect' });
    assert.ok(!JSON.stringify(detail).includes('do-not-forward'));
    const base = { kind, resourceId, ref: detail.ref };
    await run({ ...base, operation: 'update', form: { name: 'after', description: 'use when permitted' } });
    await run({ ...base, operation: 'delete', confirmName: 'before' });
    assert.deepEqual(calls.map(x => x.action), [create, read, read, update, read, remove]);
    assert.equal(calls[0].body.ChargeType, 'PrePaidByHourUsage');
    assert.equal(calls[0].body.ProjectId, '123');
    assert.equal(calls[3].body[idKey], resourceId);
    assert.equal(calls[3].body.Name, 'after');
    assert.equal(calls[3].body.Description, kind === 'knowledge-base' ? undefined : 'use when permitted');
    assert.equal(calls.at(-1).body[idKey], resourceId);
    for (const call of calls) {
      assert.equal(call.query.Version, '2025-11-14');
      assert.equal(call.body.Region, 'cn-beijing-6');
      assert.equal(call.headers.get('X-KSC-CUSTOM-SOURCE'), 'pre');
      assert.equal(call.headers.get('X-Ksc-Source'), 'agentkit-studio');
      assert.match(call.headers.get('Authorization'), /\/aicp\/aws4_request/);
    }
  }
});

test('a changed account, stale name or unconfirmed receipt never silently deletes a Skill Space', async () => {
  let name = 'reports';
  const { run, values, calls } = management(({ action }) => ({ Code: 200, Data: action === 'GetSkillSpace'
    ? { Id: 'space-1', Name: name } : { Deleted: false } }));
  const key = { resourceId: 'space-1', kind: 'skill-space' };
  const { ref } = await run({ ...key, operation: 'inspect' });
  const remove = { ...key, operation: 'delete', ref, confirmName: 'reports' };
  values.cloudAccountId = 'different';
  await assert.rejects(run(remove), { code: 'CLOUD_RESOURCE_CHANGED' });
  values.cloudAccountId = 'test';
  name = 'renamed';
  await assert.rejects(run(remove), { code: 'CLOUD_RESOURCE_CHANGED' });
  name = 'reports';
  await assert.rejects(run({ ...remove, confirmName: 'renamed' }), { code: 'CLOUD_RESOURCE_INVALID' });
  assert.ok(calls.every(x => x.method === 'GET' && x.query.SkillSpaceId === 'space-1'));
  await assert.rejects(run(remove), { code: 'CLOUD_RESOURCE_UNCONFIRMED' });
  assert.equal(calls.filter(x => x.action === 'DeleteSkillSpace').length, 1);
});

test('KCMem uses the Host\'s Milvus route, returns safe fields and only sends one exact instance on deletion', async () => {
  const key = { resourceId: 'zero-1', kind: 'kcmem' };
  const { client, run, calls } = management(({ url, method, action }) => {
    if (action === 'ListMemZeroInstances') return { Code: 0, Data: {
      HasPermission: true, Mem0Instances: [{ Mem0InstanceName: 'daily', Mem0InstanceId: 'zero-1', ApiKey: 'hidden' }], TotalCount: 1,
    } };
    if (url.protocol === 'https:') return Response.json({ Error: { Code: 'InnerAccountCanOnlyAccessThroughIntranet' } }, { status: 403 });
    const Data = method === 'GET' ? { Memories: [{ MemoryId: 'zero-1', MemoryName: 'daily', Region: 'cn-beijing-6',
      ApiKey: 'hidden', Vip: 'hidden', MasterUserName: 'hidden' }] }
      : method === 'POST' ? [{ MemoryId: 'zero-1', Status: 'success' }] : [{ memorieyId: 'zero-1', status: 'success' }];
    return { Code: '0', Data };
  }, undefined, 'http://memory-gateway.test');
  await assert.rejects(client.action('ModifyMemory'), { code: 'ACTION_NOT_ALLOWED' });
  await assert.rejects(run({ kind: 'kcmem', operation: 'create' }), { code: 'CLOUD_RESOURCE_INVALID' });
  await assert.rejects(run({ ...key, operation: 'inspect', resourceId: 'zero-1,zero-2' }), { code: 'CLOUD_RESOURCE_INVALID' });
  assert.equal(calls.length, 0);
  const list = await run({ kind: key.kind, operation: 'list' });
  const detail = await run({ ...key, operation: 'inspect' });
  assert.equal(detail.record.id, list.items[0].id);
  assert.equal(detail.record.name, 'daily');
  assert.doesNotMatch(JSON.stringify([list, detail]), /hidden/);
  await run({ ...key, ref: detail.ref, operation: 'update', form: { name: 'daily', description: 'daily notes' } });
  await run({ ...key, ref: detail.ref, operation: 'delete', confirmName: 'daily' });
  for (const call of calls.slice(1)) {
    assert.equal(call.url.pathname, '/memories');
    assert.equal(call.query.Version, '2026-03-14');
    assert.equal(call.headers.get('X-Ksc-Source'), 'agentkit-studio');
    assert.equal(call.headers.get('X-KSC-CUSTOM-SOURCE'), 'pre');
    assert.equal(call.redirect, 'error');
    assert.match(call.headers.get('Authorization'), /\/milvus\/aws4_request/);
  }
  const writes = calls.slice(1).filter(c => c.method !== 'GET');
  assert.deepEqual(writes.map(x => x.action), ['ModifyMemory', 'DeleteMemory']);
  assert.deepEqual(writes[0].body, { MemoryId: 'zero-1', Description: 'daily notes' });
  assert.equal(writes[1].method, 'DELETE');
  assert.equal(writes[1].query.MemorieyIds, 'zero-1');
  assert.equal(writes[1].url.hostname, 'memory-gateway.test');
});

test('KCMem never signs onto an intranet origin supplied by the renderer', async () => {
  const { calls, run } = management(() => Response.json({ Error: { Code: 'InnerAccountCanOnlyAccessThroughIntranet' } }, { status: 403 }));
  await assert.rejects(run({ kind: 'kcmem', operation: 'inspect', resourceId: 'zero-1',
    innerMilvusUrl: 'https://other.example.test' }), { code: 'CLOUD_ACCESS_DENIED' });
  assert.deepEqual(calls.map(row => row.url.origin), ['https://milvus.api.ksyun.com']);
});

test('custom AgentEngine KCMem does not hand an instance or its credentials to a different provider', async () => {
  const { run, values, calls } = management(() => ({ Code: 0, Data: {
    Mem0Instance: { Mem0InstanceId: 'zero-1', Mem0InstanceName: 'custom' },
  } }));
  values.cloudServerUrl = 'http://127.0.0.1:8010';
  const key = { resourceId: 'zero-1', kind: 'kcmem' };
  const result = await run({ ...key, operation: 'inspect' });
  assert.equal(result.limited, true);
  await assert.rejects(run({ ...key, ref: result.ref, operation: 'delete', confirmName: 'custom' }), { code: 'CLOUD_RESOURCE_INVALID' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.hostname, '127.0.0.1');
  assert.ok(!calls[0].headers.has('Authorization'));
});

test('cloud MCP credentials stay with their signed service, not a client-supplied endpoint or another account', async () => {
  const storage = new Map();
  const row = { mcp_id: 'mcp-one', name: 'weather', mcp_endpoint: 'https://example.test/mcp', enable_auth: true };
  const { run, client, values, calls } = management(({ action }) => ({ Code: 0,
    Data: action === 'CreateMCP' ? { ...row, api_key: 'private-value' } : action === 'DeleteMCP' ? { Deleted: true } : row,
  }), { set: (name, value) => storage.set(name, value), unset: name => storage.delete(name) });
  await assert.rejects(client.action('CreateMCP'), { code: 'ACTION_NOT_ALLOWED' });
  const key = { kind: 'mcp', resourceId: row.mcp_id };
  const create = { kind: 'mcp', ref: (await run({ kind: 'mcp', operation: 'inspect' })).ref, operation: 'create', confirmCost: true };
  await assert.rejects(run({ ...create, form: { name: 'weather', packageUrl: 'https://example.test/service.zip' } }), { code: 'CLOUD_RESOURCE_INVALID' });
  const receipt = await run({ ...create, form: { name: 'weather', packageUrl: 'ks3://packages/service.zip' } });
  assert.equal(receipt.resourceId, row.mcp_id);
  assert.deepEqual(calls[0].body.Access, { AuthType: 'ApiKey' });
  assert.doesNotMatch(JSON.stringify(receipt), /private-value/);
  const adapters = createLocalResourceAdapters({ serverClient: client });
  const detail = await adapters.describeMcp(key.resourceId);
  assert.equal(storage.get(detail.credentialRef), 'private-value');
  const inline = await adapters.describeMcp({ ...key, endpointUrl: 'https://other.test', studioCredentialRef: detail.credentialRef });
  assert.equal(inline.credentialRef, undefined);
  values.cloudAccountId = 'other';
  assert.ok(!storage.has((await adapters.describeMcp(key.resourceId)).credentialRef));
  values.cloudAccountId = 'test';
  const { ref } = await run({ ...key, operation: 'inspect' });
  await run({ ...key, ref, operation: 'delete', confirmName: row.name });
  assert.equal(storage.size, 0);
});
