import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentEngineClient } from '../src/server-client.mjs';
import { listStudioResources } from '../src/resource-catalog.mjs';
import { createLocalResourceAdapters, resolveMcpConnection } from '../src/local-resource-adapters.mjs';

test('custom MCP authoring reads the Web catalog, isolates credentials and rechecks the endpoint before use', async t => {
  const values = { cloudRegion: 'pre-online', cloudAccessKey: 'fixture', cloudSecretKey: 'fixture-key' };
  let url = 'https://custom.example/mcp';
  const keys = new Map();
  const credentials = { describe: async name => ({ configured: keys.has(name) }), resolve: async name => ({ value: keys.get(name) }) };
  const serverClient = createAgentEngineClient({ configuration: { resolve: async () => ({ values }) }, credentials,
    fetchImpl: async (_, init) => {
      const body = JSON.parse(init.body);
      assert.equal(body.Action, 'DescribeMcpServers');
      assert.equal(body.Version, '2025-11-14');
      assert.equal(body.Region, 'cn-beijing-6');
      return Response.json({ McpServers: [{ McpServerId: 'abc123', McpServerName: 'Search', State: 'Active',
        ParamConfig: JSON.stringify({ mcpServers: { search: { url, type: 'streamable-http', headers: { Authorization: 'Bearer {placeholder}' } } } }) },
      { McpServerId: 'other', State: 'Deleted' }] });
    } });
  const list = () => listStudioResources({ serverClient, localMcpStore: { list: async () => [{ resourceId: 'mcp-local-example' }] },
    query: { kind: 'mcp', catalog: 'custom-mcp' } });
  const page = await list();
  assert.deepEqual(page.items.map(item => item.resourceId), ['mcp-local-example', 'abc123'], JSON.stringify(page.warnings));
  assert.doesNotMatch(JSON.stringify(page), /placeholder|custom.example|ParamConfig/);
  await assert.rejects(serverClient.action('DescribeMcpServers'), { code: 'ACTION_NOT_ALLOWED' });
  const { resourceId, catalog, credentialRef } = page.items[1];
  assert.equal(page.items[1].configured, false);
  const binding = { resourceId, catalog, credentialRef };
  const adapters = createLocalResourceAdapters({ serverClient, credentials });
  t.after(() => adapters.close());
  const detail = await adapters.describeMcp(binding);
  await assert.rejects(resolveMcpConnection(detail, credentials), { code: 'MCP_CREDENTIAL_MISSING' });
  keys.set(credentialRef, 'fixture-secret');
  assert.equal((await list()).items[1].configured, true);
  assert.deepEqual((await resolveMcpConnection(detail, credentials)).headers, { Authorization: 'Bearer fixture-secret' });
  await assert.rejects(adapters.describeMcp({ ...binding, resourceId: 'other' }), { code: 'MCP_NOT_FOUND' });
  values.cloudRegion = 'cn-beijing-6';
  await assert.rejects(adapters.describeMcp(binding), { code: 'MCP_CONNECTION_CHANGED' });
  values.cloudRegion = 'pre-online';
  url = 'https://another.example/mcp';
  await assert.rejects(adapters.describeMcp(binding), { code: 'MCP_CONNECTION_CHANGED' });
});
