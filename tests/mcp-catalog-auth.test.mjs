import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeMcpCatalogPreset } from '../src/mcp-catalog-auth.mjs';
import { createTemplateResourceLibrary } from '../src/template-resource-library.mjs';

const endpoint = 'https://agent.qcc.com/mcp/company/stream';
function fixture({ url = endpoint, authType = 'unspecified', current, remote = false } = {}) {
  const item = { id: 'qcc-entry', kind: 'mcp', name: 'qcc-company', version: '1.0.0', digest: 'test',
    preset: { key: 'qcc-company', authType, server: { transport: 'http', endpointUrl: url }, setupReasons: [], requiredCredentials: [] } };
  const library = createTemplateResourceLibrary({
    catalog: { isRemote: remote, resources: () => [item], resource: () => item,
      listResources: async () => ({ items: [item], total: 1 }), ensure: async () => {} },
    skills: { listInstalled: async () => ({ items: [] }) },
    mcps: { list: async () => current ? [current] : [] },
    credentials: { describe: async () => { throw new Error('must not resolve credentials'); } },
  });
  return { library, item };
}

for (const remote of [false, true]) test(`QCC catalog requires OAuth and refuses unauthenticated prepare (${remote ? 'remote' : 'local'})`, async () => {
  const { library, item } = fixture({ remote });
  const row = (await library.list({ kind: 'mcp' })).items[0];
  assert.equal(row.authType, 'oauth');
  assert.equal(row.requiresConfiguration, true);
  assert.equal(row.installable, false);
  assert.match(row.setupReasons.join(' '), /OAuth/);
  await assert.rejects(library.prepare({ id: item.id }), { code: 'MCP_OAUTH_UNSUPPORTED' });
  assert.equal(item.preset.authType, 'unspecified'); // no mutation of signed catalog
});

test('existing local QCC connection remains manageable without overwriting its headers or identity', async () => {
  const current = { resourceId: 'local-existing', name: 'qcc-company', status: 'ready',
    server: { transport: 'http', endpointUrl: endpoint, envRefs: { Authorization: 'env://EXISTING_REF' } } };
  const { library } = fixture({ current });
  assert.equal((await library.list({ kind: 'mcp' })).items[0].installable, true);
  const prepared = await library.prepare({ id: 'qcc-entry' });
  assert.equal(prepared.resourceId, current.resourceId);
  assert.deepEqual(prepared.server, current.server);
});

test('same display name, lookalike origins, other paths and explicit token presets are unaffected', async () => {
  for (const url of ['https://service.example/mcp', 'https://agent.qcc.com.evil.example/mcp/company/stream',
    'https://agent.qcc.com/mcp/other/stream', endpoint + '?tenant=another']) {
    const { library } = fixture({ url });
    assert.equal((await library.list({ kind: 'mcp' })).items[0].installable, true);
    assert.equal((await library.prepare({ id: 'qcc-entry' })).server.endpointUrl, url);
  }
  const { library } = fixture({ authType: 'token' });
  assert.equal((await library.list({ kind: 'mcp' })).items[0].authType, 'token');
  await library.prepare({ id: 'qcc-entry' });
});

test('explicit third-party OAuth stays OAuth and legal endpoint metadata is also corrected', async () => {
  const { library } = fixture({ url: 'https://service.example/mcp', authType: 'oauth' });
  await assert.rejects(library.prepare({ id: 'qcc-entry' }), { code: 'MCP_OAUTH_UNSUPPORTED' });
  const value = { server: { transport: 'http', endpointUrl: 'https://agent.qcc.com/mcp/legal/stream' } };
  const once = normalizeMcpCatalogPreset(value);
  assert.equal(once.authType, 'oauth');
  assert.equal(once.autoInstall, false);
  assert.deepEqual(normalizeMcpCatalogPreset(once), once);
});
