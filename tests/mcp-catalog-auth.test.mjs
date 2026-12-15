import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeMcpCatalogPreset } from '../src/mcp-catalog-auth.mjs';
import { createTemplateResourceLibrary } from '../src/template-resource-library.mjs';

const endpoint = 'https://connector.example.test/mcp';
function fixture({ authType, current, remote = false } = {}) {
  const item = { id: 'example-entry', kind: 'mcp', name: 'example-mcp', version: '1.0.0', digest: 'test',
    preset: { key: 'example-mcp', authType, server: { transport: 'http', endpointUrl: endpoint }, setupReasons: [], requiredCredentials: [] } };
  const library = createTemplateResourceLibrary({
    catalog: { isRemote: remote, resources: () => [item], resource: () => item,
      listResources: remote ? async (query, include) => {
        const items = [item].filter(include);
        return { items, total: items.length };
      } : undefined, ensure: async () => {} },
    skills: { listInstalled: async () => ({ items: [] }) },
    mcps: { list: async () => current ? [current] : [] },
    credentials: { describe: async () => { throw new Error('must not resolve credentials'); } },
  });
  return { library, item };
}

for (const remote of [false, true]) test(`explicit catalog OAuth refuses unauthenticated prepare (${remote ? 'remote' : 'local'})`, async () => {
  const { library, item } = fixture({ authType: 'oauth', remote });
  const row = (await library.list({ kind: 'mcp' })).items[0];
  assert.equal(row.authType, 'oauth');
  assert.equal(row.requiresConfiguration, true);
  assert.equal(row.installable, false);
  assert.match(row.setupReasons.join(' '), /OAuth/);
  await assert.rejects(library.prepare({ id: item.id }), { code: 'MCP_OAUTH_UNSUPPORTED' });
  assert.equal((await library.list({ kind: 'mcp', configurableOnly: true })).total, 0);
  assert.equal(item.preset.authorizationRequired, undefined);
  assert.deepEqual(item.preset.setupReasons, []);
});

test('existing local OAuth catalog connection remains manageable with its saved headers and identity', async () => {
  const current = { resourceId: 'local-existing', name: 'example-mcp', status: 'ready',
    server: { transport: 'http', endpointUrl: endpoint, envRefs: { Authorization: 'env://EXISTING_REF' } } };
  const { library, item } = fixture({ authType: 'oauth', current });
  assert.equal((await library.list({ kind: 'mcp', configurableOnly: true })).items[0].installable, true);
  const prepared = await library.prepare({ id: item.id });
  assert.equal(prepared.resourceId, current.resourceId);
  assert.deepEqual(prepared.server, current.server);
});

test('catalog entries at the same endpoint follow their declared authentication type', async () => {
  for (const authType of [undefined, 'unspecified', 'none', 'token']) {
    const { library, item } = fixture({ authType });
    const row = (await library.list({ kind: 'mcp' })).items[0];
    assert.equal(row.authType, authType);
    assert.equal(row.installable, true);
    assert.equal((await library.prepare({ id: item.id })).server.endpointUrl, endpoint);
  }
});

test('normalizing explicit catalog OAuth metadata is idempotent', () => {
  const value = { authType: 'oauth', server: { transport: 'http', endpointUrl: endpoint } };
  const once = normalizeMcpCatalogPreset(value);
  assert.equal(once.authType, 'oauth');
  assert.equal(once.autoInstall, false);
  assert.deepEqual(normalizeMcpCatalogPreset(once), once);
});
