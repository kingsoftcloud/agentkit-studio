import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModelService } from '../src/model-service.mjs';
import { useNativeModelConfiguration } from '../src/host/services/native-model-settings.mjs';
import { createAuthoringServices } from '../src/host/services/authoring.mjs';
import { createAuthoringTools } from '../src/authoring-tools.mjs';

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'studio-authoring-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const writes = [];
  const remote = {
    resources: async query => ({ items: [{ resourceId: `${new URLSearchParams(query).get('kind')}:one`, displayName: 'First resource' }] }),
    quickAuthorAgent: async payload => {
      writes.push(payload);
      return { metadata: { id: 'created-agent', name: payload.name, revision: 1 } };
    },
  };
  const make = () => new Map(createAuthoringTools({ directory, remoteFactory: async () => remote }).map(tool => [tool.name, tool]));
  const exec = { agent: { session: { id: 'native-session-1' } }, signal: new AbortController().signal };
  return { directory, remote, writes, make, exec };
}

test('smart creation reads an empty patch without writing and advertises the actual default runtime', async t => {
  const { make, exec, writes } = await fixture(t);
  const tool = make().get('studio_agent_draft');
  const draft = await tool.execute({ patch: {} }, exec);
  assert.equal(draft.revision, 0);
  assert.ok(tool.description.includes('Default runtime is ' + draft.draft.runtimeType));
  assert.equal(tool.presentCall({ patch: {} }).kind, 'read');
  assert.equal(tool.presentCall({ reset: true }).kind, 'other');
  await assert.rejects(tool.execute({ patch: { name: 'first' } }, exec), { code: 'DRAFT_REVISION_CONFLICT' });
  assert.equal((await tool.execute({}, exec)).revision, 0);
  assert.equal(writes.length, 0);
});

test('native conversation preserves the draft across turns and restart; only confirmation creates', async t => {
  const { make, writes, exec } = await fixture(t);
  let tools = make();
  const first = await tools.get('studio_agent_draft').execute({ expectedRevision: 0, patch: {
    name: '日报助手', systemPrompt: '整理工作区日报', taskPrompt: '输出重点', modelProfileIds: ['model:one'],
  } }, exec);
  assert.equal(first.revision, 1);
  assert.equal(writes.length, 0);
  tools = make();
  assert.equal((await tools.get('studio_agent_draft').execute({}, exec)).draft.name, '日报助手');
  const second = await tools.get('studio_agent_draft').execute({ expectedRevision: 1, patch: { name: '周报助手', taskPrompt: '输出重点、风险与负责人' } }, exec);
  assert.equal(second.draft.systemPrompt, '整理工作区日报');
  assert.deepEqual(second.draft.modelProfileIds, ['model:one']);
  assert.equal(second.revision, 2);
  assert.equal(writes.length, 0);
  const created = await tools.get('studio_agent_create').execute({ expectedRevision: 2, confirm: true }, exec);
  assert.equal(created.agent.id, 'created-agent');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].name, '周报助手');
  assert.equal(writes[0].runtimeType, 'dsh-native');
  assert.deepEqual(writes[0].spec.security, { toolPolicy: 'deny-by-default', allowedPermissions: [] });
  assert.deepEqual(writes[0].spec.instructions, { system: '整理工作区日报', task: '输出重点、风险与负责人' });
  assert.deepEqual(writes[0].spec.bindings.modelProfileIds, ['model:one']);
  assert.deepEqual(writes[0].spec.bindings.tools, []);
  await make().get('studio_agent_create').execute({ expectedRevision: 2, confirm: true }, exec);
  assert.equal(writes.length, 1, 'repeated confirmation must not duplicate the Agent');
});

test('explicit DSH/Codex drafts survive reopening; a requested fresh draft returns to Native', async t => {
  const { make, writes, exec } = await fixture(t);
  for (const runtimeType of ['dsh-native', 'codex']) {
    const scoped = { ...exec, agent: { session: { id: runtimeType } } };
    await make().get('studio_agent_draft').execute({ expectedRevision: 0, patch: {
      name: runtimeType, runtimeType, systemPrompt: 'Explicit engine', modelProfileIds: ['model:one'],
    } }, scoped);
    assert.equal((await make().get('studio_agent_draft').execute({}, scoped)).draft.runtimeType, runtimeType);
    await make().get('studio_agent_create').execute({ expectedRevision: 1, confirm: true }, scoped);
    assert.equal(writes.at(-1).runtimeType, runtimeType); assert.deepEqual(writes.at(-1).spec.security.allowedPermissions, []);
    const reset = await make().get('studio_agent_draft').execute({ expectedRevision: 1, reset: true }, scoped);
    assert.equal(reset.draft.runtimeType, 'dsh-native'); assert.equal(reset.status, 'draft');
  }
});

test('drafts isolate native sessions, reject stale edits and require reviewed confirmation', async t => {
  const { make, exec, writes } = await fixture(t);
  const tools = make();
  await tools.get('studio_agent_draft').execute({ expectedRevision: 0, patch: { name: 'A' } }, exec);
  const other = { ...exec, agent: { session: { id: 'another-session' } } };
  assert.equal((await tools.get('studio_agent_draft').execute({}, other)).revision, 0);
  await assert.rejects(tools.get('studio_agent_draft').execute({ expectedRevision: 0, patch: { name: 'B' } }, exec), /DRAFT_REVISION_CONFLICT/);
  await assert.rejects(tools.get('studio_agent_create').execute({ expectedRevision: 1 }, exec), /CONFIRMATION_REQUIRED/);
  await assert.rejects(tools.get('studio_agent_create').execute({ expectedRevision: 0, confirm: true }, exec), /DRAFT_REVISION_CONFLICT/);
  assert.equal(writes.length, 0);
});

test('unknown resources and runtimes cannot become a silently accepted binding', async t => {
  const { make, exec, writes } = await fixture(t);
  const tools = make();
  await assert.rejects(tools.get('studio_agent_draft').execute({ expectedRevision: 0, patch: { runtimeType: 'langgraph' } }, exec), /RUNTIME_UNSUPPORTED/);
  await tools.get('studio_agent_draft').execute({ expectedRevision: 0, patch: { name: 'A', systemPrompt: 'B', modelProfileIds: ['model:missing'] } }, exec);
  await assert.rejects(tools.get('studio_agent_create').execute({ expectedRevision: 1, confirm: true }, exec), /RESOURCE_NOT_FOUND/);
  assert.equal(writes.length, 0);
});

test('ambiguous commit failure is not automatically retried', async t => {
  const { make, remote, exec } = await fixture(t);
  let requests = 0;
  remote.quickAuthorAgent = async () => { requests++; throw new Error('connection closed after write'); };
  const tools = make();
  await tools.get('studio_agent_draft').execute({ expectedRevision: 0, patch: { name: 'A', systemPrompt: 'B', modelProfileIds: ['model:one'] } }, exec);
  await assert.rejects(tools.get('studio_agent_create').execute({ expectedRevision: 1, confirm: true }, exec), /CREATE_OUTCOME_UNKNOWN/);
  await assert.rejects(make().get('studio_agent_create').execute({ expectedRevision: 1, confirm: true }, exec), /CREATE_OUTCOME_UNKNOWN/);
  assert.equal(requests, 1);
});

test('authoring searches the live native profiles and paginates by wire ID without exposing credentials', async t => {
  const { remote, make, exec } = await fixture(t);
  const legacy = [{ id: 'old', provider: 'ksyun', baseUrl: 'https://kspmas.ksyun.com/v1', modelName: 'old' }];
  const documents = [{ ns: 'llm-pi-ai', user: { providers: {
    gateway: { baseURL: 'https://models.test/v1', api: 'openai-responses', apiKeyEnv: 'TEST_KEY', models: [
      { id: 'flash-1214', name: 'Flash' }, { id: 'pro-1214', name: 'Pro' }, { id: 'other' }, { id: 'hidden-1214' },
    ] },
    empty: { baseURL: 'https://empty.test/v1', api: 'openai-responses', models: [{ id: 'no-key-1214' }] },
  } } }, { ns: 'agentkit-model-registry', user: { disabled: { gateway: ['hidden-1214'] } } }];
  const credentials = { describe: async key => ({ configured: key === 'TEST_KEY' }),
    resolve: async key => key === 'TEST_KEY' ? { value: 'private-fixture' } : undefined };
  const configuration = useNativeModelConfiguration({
    resolve: async () => ({ values: { modelProfiles: legacy } }), describe: async () => ({ modelProfiles: legacy }),
  }, { credentials, settings: () => ({ describe: () => documents }) });
  const models = createModelService({ configuration, credentials });
  const host = createAuthoringServices({ getModels: () => models });
  remote.resources = (await host.authoringRemoteFactory(exec.signal)).resources;
  const list = args => make().get('studio_agent_resources').execute({ kind: 'model', ...args }, exec);
  const first = await list({ query: '1214', limit: 1 });
  assert.ok(first.nextCursor);
  const second = await list({ query: '1214', cursor: first.nextCursor });
  assert.equal(second.nextCursor, undefined);
  assert.deepEqual([...first.items, ...second.items].map(item => item.name), ['Flash', 'Pro']);
  assert.match(first.items[0].resourceId, /^dsh-/);
  assert.deepEqual((await list({ query: 'old' })).items, []);
  assert.deepEqual((await list({ query: 'FLASH' })).items, first.items);
  assert.deepEqual(Object.keys(first.items[0]), ['resourceId', 'name']);
  documents[0].user.providers.gateway.models.shift();
  assert.deepEqual((await list({ query: '1214' })).items, second.items);
});

test('authoring binds later pages, local MCPs and configured custom MCPs with a host-only credential reference', async t => {
  const { remote, make, exec, writes } = await fixture(t);
  const models = {
    settings: () => ({ modelProfiles: Array.from({ length: 101 }, (_, i) => ({ id: 'model-' + i })) }),
    profile: async id => ({ id }),
  };
  const host = createAuthoringServices({ getModels: () => models,
    localMcpStorePromise: Promise.resolve({ list: () => [{ resourceId: 'local', name: 'Local' }] }),
    serverClientPromise: Promise.resolve({ customMcpServers: async () => [
      { resourceId: 'cloud', name: 'Cloud', catalog: 'custom-mcp', credentialRef: 'PRIVATE_REF', configured: true },
    ] }),
  });
  remote.resources = (await host.authoringRemoteFactory(exec.signal)).resources;
  const tools = make();
  const result = await tools.get('studio_agent_resources').execute({ kind: 'mcp' }, exec);
  assert.deepEqual(result.items, [{ resourceId: 'local', name: 'Local' }, { resourceId: 'cloud', name: 'Cloud' }]);
  await tools.get('studio_agent_draft').execute({ expectedRevision: 0, patch: {
    name: '助手', systemPrompt: '帮助用户', modelProfileIds: ['model-100'], mcpResourceIds: ['local', 'cloud'],
  } }, exec);
  await tools.get('studio_agent_create').execute({ expectedRevision: 1, confirm: true }, exec);
  assert.deepEqual(writes[0].spec.bindings.mcpServers, [
    { resourceId: 'local' }, { resourceId: 'cloud', catalog: 'custom-mcp', credentialRef: 'PRIVATE_REF' },
  ]);
});
