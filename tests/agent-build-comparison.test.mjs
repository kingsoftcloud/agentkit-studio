import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentBuildComparison } from '../src/client/pages/agent-build-comparison.mjs';
import { createBuildRoutes } from '../src/host/routes/builds.mjs';
import { createControlPlaneDispatcher } from '../src/host/routes/dispatcher.mjs';
import { createProductClient } from '../src/client/remote/product-client.mjs';
import { createStudioBuild } from '../src/studio-build.mjs';

test('the registered Build definition RPC returns only allowlisted fields from the exact verified archive', async () => {
  const storeDir = await mkdtemp(join(tmpdir(), 'studio-build-comparison-'));
  try {
    const build = createStudioBuild({ storeDir });
    const agentId = 'ar-local-0123456789abcdef';
    const record = await build.build({ agentId, agentName: '冻结 Agent', revision: 3,
      metadata: { local: true, credential: 'fixture-secret-metadata' },
      spec: { description: '冻结描述', instructions: { system: '冻结提示词' }, runtime: { type: 'codex', environment: { API_TOKEN: 'fixture-secret-runtime' } }, memory: { enabled: true } },
      bindings: { modelProfileIds: ['model-a'], tools: [{ id: 'tool-b', config: { token: 'fixture-secret-tool' } }],
        plugins: [{ config: { binding: { resource: { kind: 'knowledge-base', id: 'knowledge-c', authorization: 'fixture-secret-resource' } } } }] },
    });
    const serverClientPromise = Promise.reject(new Error('云端初始化未完成'));
    void serverClientPromise.catch(() => {});
    const builds = createBuildRoutes({ studioBuildPromise: Promise.resolve({ build }), serverClientPromise });
    const routes = new Proxy({ builds }, { get(target, domain) { return target[domain] || (() => assert.fail('unexpected route')); } });
    const dispatch = createControlPlaneDispatcher({ bridge: new AbortController(), serverClientPromise, routes });
    const calls = [];
    const connection = { rpc: { call(channel, operation, payload, signal) { calls.push([channel, operation, payload, signal]); return dispatch(operation, payload, signal); } } };
    const client = createProductClient(connection, { window: {} });
    const signal = new AbortController().signal;
    const data = await client.buildDefinition(agentId, record.id, signal);
    assert.deepEqual(calls, [['/agentkit', 'builds/definition', { agentId, buildId: record.id }, signal]]);
    assert.deepEqual(JSON.parse(JSON.stringify(data)), { agentId, buildId: record.id, revision: 3, definition: { name: '冻结 Agent', description: '冻结描述', runtime: 'codex', systemPrompt: '冻结提示词',
      models: ['model-a'], tools: ['tool-b'], resources: [{ kind: 'knowledge-base', id: 'knowledge-c' }], memoryEnabled: true } });
    await assert.rejects(client.buildDefinition('ar-local-1111111111111111', record.id), { code: 'BUILD_NOT_FOUND' });
    await writeFile(await build.artifactPath(agentId, record.id), 'corrupt');
    await assert.rejects(client.buildDefinition(agentId, record.id), { code: 'BUILD_ARTIFACT_INVALID' });
  } finally { await rm(storeDir, { recursive: true, force: true }); }
});

test('comparison requests the two selected owned Builds and drops stale or wrong-identity definitions', async () => {
  const agentId = 'agent-a';
  const entry = (id, revision, owner = agentId, status = 'SUCCEEDED') => ({ id, revision, agentId: owner, status });
  const agent = { metadata: { id: agentId }, builds: [entry('build-2', 2), entry('build-1', 1), entry('build-3', 3), entry('build-foreign', 4, 'agent-b'), entry('build-failed', 4, agentId, 'FAILED')] };
  const slots = [], effects = [], pending = [], calls = [];
  let cursor = 0;
  const h = (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity).filter(item => item != null && item !== false) });
  const useState = initial => {
    const index = cursor++;
    if (!(index in slots)) slots[index] = initial;
    return [slots[index], value => { slots[index] = value; }];
  };
  const useEffect = (effect, deps) => {
    const index = cursor++, previous = effects[index];
    if (!previous || deps.some((dep, position) => dep !== previous.deps[position])) pending.push(() => {
      previous?.cleanup?.(); effects[index] = { deps, cleanup: effect() };
    });
  };
  const Component = createAgentBuildComparison({ ui: { React: { createElement: h, useState, useEffect, Fragment: 'fragment' }, ResourceDialog: 'dialog' },
    hostRemote: { buildDefinition: (id, buildId, signal) => new Promise(resolve => calls.push({ id, buildId, signal, resolve })) } });
  const render = () => { cursor = 0; const tree = Component({ agent, selectedBuildId: 'build-2' }); for (const effect of pending.splice(0)) effect(); return tree; };
  const walk = node => node && typeof node === 'object' ? [node, ...node.children.flatMap(walk)] : [];
  const text = node => typeof node === 'string' ? node : node?.children.map(text).join(' ');
  walk(render()).find(node => node.children.includes('对比构建定义')).props.onClick();
  const initial = render();
  assert.deepEqual(calls.map(({ id, buildId }) => [id, buildId]), [[agentId, 'build-1'], [agentId, 'build-2']]);
  assert.doesNotMatch(text(initial), /build-foreign|build-failed/);
  const selectTarget = (tree, buildId) => walk(tree).find(node => node.props['aria-label'] === '目标构建').props.onChange({ target: { value: buildId } });
  selectTarget(initial, 'build-3');
  render();
  assert.ok(calls.slice(0, 2).every(call => call.signal.aborted));
  assert.deepEqual(calls.slice(2).map(call => call.buildId), ['build-1', 'build-3']);
  const answer = (call, revision, prompt, owner = agentId) => call.resolve({ agentId: owner, buildId: call.buildId, revision, definition: { systemPrompt: prompt } });
  answer(calls[2], 1, '实际基准'); answer(calls[3], 3, '实际目标');
  await new Promise(setImmediate);
  assert.match(text(render()), /实际基准.*实际目标/);
  answer(calls[0], 1, '迟到的基准'); answer(calls[1], 2, '迟到的目标');
  await new Promise(setImmediate);
  assert.doesNotMatch(text(render()), /迟到/);

  selectTarget(render(), 'build-2');
  assert.doesNotMatch(text(render()), /实际目标/);
  answer(calls[4], 1, '正确基准'); answer(calls[5], 2, '另一 Agent 的定义', 'agent-b');
  await new Promise(setImmediate);
  const output = render();
  assert.ok(walk(output).some(node => node.props.role === 'alert' && text(node).includes('与所选构建不一致')));
  assert.doesNotMatch(text(output), /另一 Agent 的定义|正确基准/);
});
