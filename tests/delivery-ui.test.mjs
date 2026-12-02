import assert from 'node:assert/strict';
import test from 'node:test';
import { createDeliveryPages } from '../src/client/pages/delivery.mjs';
import { createDeploymentRoutes } from '../src/host/routes/deployments.mjs';
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; };
const preview = request => ({ ...request, agentName: 'Selected Agent', revision: 1, environment: 'pre-online', region: 'test-region',
  runtime: 'harness', image: { version: 'test' }, resourceCounts: { models: 1, mcps: 0, skills: 0, remote: 0 }, identity: { kind: 'subaccount', userName: 'operator' }, warnings: [] });

function harness(name = 'CloudDeploymentPanel', initialProps = { agentId: 'a', selectedBuild: 'build-a' }, window = { __AGENTKIT_STUDIO__: { controlPlane: 'agentengine-server' } }) {
  const slots = [], effects = [];
  let cursor = 0, dirty = true, tree, props = initialProps;
  const useState = initial => {
    const index = cursor++;
    if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
    return [slots[index], value => { const next = typeof value === 'function' ? value(slots[index]) : value; if (!Object.is(next, slots[index])) { slots[index] = next; dirty = true; } }];
  };
  const useRef = initial => useState(() => ({ current: initial }))[0];
  const useEffect = (effect, deps) => {
    const index = cursor++, previous = slots[index];
    if (!previous || !deps || deps.some((value, i) => !Object.is(value, previous.deps?.[i]))) {
      slots[index] = { deps, cleanup: previous?.cleanup };
      effects.push(() => { slots[index].cleanup?.(); slots[index].cleanup = effect(); });
    }
  };
  const h = (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity).filter(item => item !== null && item !== undefined && item !== false) });
  const calls = [], rows = [], timers = new Set();
  const api = { deployments: async () => ({ items: rows }), prepareDeployment: async request => { calls.push(['prepare', request]); return preview(request); },
    createDeployment: async (...args) => { calls.push(['create', ...args]); return { id: 'created', agentId: 'a', state: 'CREATING' }; },
    agents: async () => ({ items: [] }), operations: async () => ({ items: [] }), agent: async () => ({ builds: [] }) };
  const names = ['Menu', 'MenuItemButton', 'Pill', 'StudioPageTabs', 'SectionHeading', 'EmptyState'];
  const Component = createDeliveryPages({
    ui: { React: { createElement: h, useState, useEffect, useRef, Fragment: 'fragment' }, BRAND: {}, RUNTIME_LABELS: {}, buttonStyle: () => ({}), inputStyle: () => ({}), ...Object.fromEntries(names.map(name => [name, name])) },
    hostRemote: api, actions: { confirm: async () => true, bindAgent: value => calls.push(['bind', value]) }, window, document: { hidden: false },
    setInterval: callback => { timers.add(callback); return callback; }, clearInterval: callback => timers.delete(callback),
  })[name];
  const render = () => { cursor = 0; dirty = false; tree = Component(props); for (const effect of effects.splice(0)) effect(); };
  const walk = node => node && typeof node === 'object' ? [node, ...node.children.flatMap(walk), ...walk(node.props.action), ...walk(node.props.anchor)] : [];
  const nodes = () => { if (dirty) render(); return walk(tree); };
  const text = node => typeof node === 'string' ? node : node?.children?.map(text).join('') || '';
  const button = label => nodes().find(node => node.type === 'button' && text(node) === label);
  const menuItem = label => nodes().find(node => node.type === 'MenuItemButton' && text(node) === label);
  const field = label => nodes().find(node => node.props['aria-label'] === label);
  const settle = async () => { for (let i = 0; i < 30; i++) { if (dirty) render(); await Promise.resolve(); } };
  return { api, calls, rows, nodes, text, button, menuItem, field, settle,
    poll: async () => { for (const callback of timers) callback(); await settle(); },
    props: async value => { props = value; dirty = true; await settle(); } };
}

test('Delivery hydrates the preferred Agent, consumes focus and scrolls the requested section after loading', async () => {
  const focus = { tab: 'delivery', agentId: 'b', section: 'deploy' };
  let stored = JSON.stringify(focus), scrolled = 0;
  const window = { localStorage: { getItem: () => stored, removeItem: () => { stored = null; } } };
  const ui = harness('DeliveryPage', { focus }, window);
  ui.api.agents = async () => ({ items: [{ metadata: { id: 'a' } }] });
  const hydrated = [], selectors = [], classes = new Set();
  ui.api.agent = async id => { hydrated.push(id); return { metadata: { id }, builds: [] }; };
  ui.nodes().find(node => node.props['data-studio-delivery']).props.ref.current = { querySelector: selector => { selectors.push(selector); return { scrollIntoView: () => { scrolled++; }, classList: { add: value => classes.add(value), remove: value => classes.delete(value) } }; } };
  await ui.settle();
  assert.equal(ui.field('目标 Agent').props.value, 'b');
  assert.equal(ui.field('构建与部署进度'), undefined);
  assert.deepEqual(hydrated, ['b']);
  assert.equal(stored, null);
  assert.equal(scrolled, 1);
  assert.deepEqual(selectors, ['[data-delivery-section="deploy"]']);
  assert.ok(classes.has('studio-focus-highlight'));
  await ui.props({ focus: { tab: 'delivery', agentId: 'a', section: 'build' } });
  assert.equal(ui.field('目标 Agent').props.value, 'a');
  assert.deepEqual(hydrated, ['b', 'a']);
  assert.equal(selectors.at(-1), '[data-delivery-section="build"]');
});

test('Delivery retains an unavailable explicit target and never substitutes a different Agent', async () => {
  const focus = { tab: 'delivery', agentId: 'missing', section: 'build' };
  let stored = JSON.stringify(focus);
  const window = { localStorage: { getItem: () => stored, removeItem: () => { stored = null; } } };
  const ui = harness('DeliveryPage', { focus }, window);
  ui.api.agents = async () => ({ items: [{ metadata: { id: 'other' } }] });
  const attempted = [];
  ui.api.agent = async id => { attempted.push(id); return { metadata: { id: 'other' } }; };
  await ui.settle();
  assert.equal(ui.field('目标 Agent'), undefined);
  assert.ok(ui.nodes().some(node => node.props.title === '交付状态不可用' && node.props.detail.includes('missing')));
  assert.notEqual(stored, null);
  await ui.button('重新读取').props.onClick(); await ui.settle();
  assert.deepEqual(attempted, ['missing', 'missing']);
  ui.api.agents = async () => { throw Error('catalog offline'); };
  await ui.props({ focus: { ...focus } });
  assert.notEqual(stored, null);
  assert.ok(ui.nodes().some(node => node.props.title === '交付状态不可用' && node.props.detail === 'catalog offline'));
});

test('Delivery preserves an explicit frozen build and does not fall back when it is unusable', async () => {
  const focus = { tab: 'delivery', agentId: 'a', section: 'deploy', buildId: 'older', deploymentId: 'target' };
  const ui = harness('DeliveryPage', { focus });
  ui.api.agents = async () => ({ items: [{ metadata: { id: 'a', local: true } }] });
  ui.api.agent = async () => ({ builds: [
    { id: 'latest', revision: 2, status: 'SUCCEEDED', createdAt: '2026-11-02' },
    { id: 'older', revision: 1, status: 'SUCCEEDED', createdAt: '2026-11-01' },
  ] });
  await ui.settle();
  const panel = () => ui.nodes().find(node => node.type?.name === 'CloudDeploymentPanel').props;
  assert.equal(ui.field('构建版本').props.value, 'older');
  assert.equal(panel().selectedBuild, 'older');
  assert.equal(panel().deploymentId, 'target');
  await ui.props({ focus: { ...focus, buildId: 'missing' } });
  assert.equal(panel().selectedBuild, '');
  assert.ok(ui.nodes().some(node => node.props.role === 'alert' && ui.text(node).includes('指定的冻结构建当前不可用')));
});

test('a completed build stays selected when another build is returned ahead of it', async () => {
  const ui = harness('DeliveryPage', {});
  const metadata = { id: 'a', revision: 2, local: true };
  let builds = [];
  ui.api.agents = async () => ({ items: [{ metadata }] });
  ui.api.agent = async () => ({ metadata, builds });
  ui.api.createBuild = async (id, revision) => {
    ui.calls.push(['build', id, revision]);
    builds = [
      { id: 'another-build', revision: 3, status: 'SUCCEEDED', createdAt: '2026-11-03' },
      { id: 'completed-build', revision: 2, status: 'SUCCEEDED', createdAt: '2026-11-02' },
    ];
    return { operationId: 'operation' };
  };
  ui.api.operations = async () => ({ items: [{ id: 'operation', status: 'succeeded', result: { buildId: 'completed-build' } }] });
  await ui.settle();
  await ui.button('构建当前版本').props.onClick();
  await ui.settle();
  assert.deepEqual(ui.calls[0], ['build', 'a', 2]);
  assert.equal(ui.field('构建版本').props.value, 'completed-build');
});

test('embedded delivery consumes an explicit exact-revision build intent once without submitting deployment', async () => {
  const focus = { agentId: 'a', section: 'build', startBuild: { revision: 3, idempotencyKey: 'studio-build-one' } };
  const props = { focus, embedded: true };
  const ui = harness('DeliveryPage', props);
  const attempts = [];
  let builds = [];
  ui.api.agents = async () => assert.fail('embedded delivery must not query the global Agent list');
  ui.api.deployments = async () => assert.fail('direct embedded Delivery leaves scoped polling to its child');
  ui.api.agent = async id => ({ metadata: { id, revision: 3, local: true }, builds });
  ui.api.createBuild = async (...args) => {
    attempts.push(args);
    builds = [{ id: 'same-build', revision: 3, status: 'SUCCEEDED' }];
    return { operationId: 'built' };
  };
  ui.api.operations = async scope => {
    assert.deepEqual(scope, { resourceId: 'a' });
    return { items: [{ id: 'built', status: 'succeeded', result: { buildId: 'same-build' } }] };
  };
  await ui.settle();
  assert.equal(ui.field('目标 Agent'), undefined);
  assert.equal(ui.field('构建版本').props.value, 'same-build');
  const steps = ui.field('构建与部署进度').children;
  assert.deepEqual(steps.map(step => [ui.text(step), step.props['aria-current']]), [['1构建', undefined], ['2部署', 'step']]);
  await ui.props({ ...props, focus: { ...focus } });
  assert.deepEqual(attempts, [['a', 3, 'studio-build-one']]);
  assert.equal(ui.calls.some(([kind]) => kind === 'create'), false);
  await ui.props({ ...props, focus: { ...focus, startBuild: { revision: 2, idempotencyKey: 'studio-build-stale' } } });
  assert.equal(attempts.length, 1);
  assert.ok(ui.nodes().some(node => node.props.role === 'alert' && ui.text(node).includes('Agent 定义已变更')));
});

test('guided delivery recovers the same requested build, then runs and hands off only its exact artifact and target', async () => {
  const guide = { id: 'guide-one', revision: 3 };
  const focus = { agentId: 'a', section: 'build', guided: guide, deploymentId: 'target', startBuild: { revision: 3, idempotencyKey: 'once' } };
  const completed = [], creates = [];
  const ui = harness('DeliveryPage', { focus, embedded: true, onBuildCompleted: result => completed.push(result) });
  const old = { id: 'old-build', revision: 1, status: 'SUCCEEDED' };
  let builds = [old];
  ui.api.agent = async id => ({ metadata: { id, revision: 3, local: true }, builds });
  ui.api.createBuild = async (...args) => {
    creates.push(args);
    if (creates.length === 1) throw new Error('result unknown');
    builds = [{ id: 'different-build', revision: 4, status: 'SUCCEEDED' }, old, { id: 'exact-build', revision: 3, status: 'SUCCEEDED' }];
    return { operationId: 'build-operation', status: 'queued' };
  };
  ui.api.operations = async () => ({ items: [{ id: 'build-operation', kind: 'build', resourceId: 'a', status: 'succeeded',
    metadata: { revision: 3 }, result: { buildId: 'exact-build' } }] });
  const panel = () => ui.nodes().find(node => node.type?.name === 'CloudDeploymentPanel').props;
  await ui.settle();
  assert.equal(panel().selectedBuild, '');
  assert.equal(panel().deploymentId, 'target');
  assert.equal(ui.button('在本地运行此版本'), undefined);
  assert.equal(ui.button('构建当前版本'), undefined);
  await ui.button('继续查询构建').props.onClick();
  await ui.settle();
  assert.deepEqual(creates, [['a', 3, 'once'], ['a', 3, 'once']]);
  assert.deepEqual(completed, [{ agentId: 'a', revision: 3, buildId: 'exact-build' }]);
  assert.equal(panel().selectedBuild, 'exact-build');
  assert.equal(panel().deploymentId, 'target');
  await ui.button('在本地运行此版本').props.onClick();
  assert.deepEqual(ui.calls, [['bind', { agentId: 'a', buildId: 'exact-build' }]]);
  assert.deepEqual(ui.field('构建与部署进度').children.map(ui.text), ['1构建', '2部署', '3核对运行状态']);
});

test('guided recovery reads a known operation without another submission after a polling failure', async () => {
  const focus = { agentId: 'a', section: 'build', guided: { id: 'guide-one', revision: 3 }, startBuild: { revision: 3, idempotencyKey: 'once' } };
  const creates = [];
  const ui = harness('DeliveryPage', { focus, embedded: true });
  let builds = [];
  ui.api.agent = async id => ({ metadata: { id, revision: 3, local: true }, builds });
  ui.api.createBuild = async (...args) => { creates.push(args); return { operationId: 'existing-operation' }; };
  ui.api.operations = async () => { throw new Error('unavailable'); };
  await ui.settle();
  assert.equal(ui.button('在本地运行此版本'), undefined);
  builds = [{ id: 'exact-build', revision: 3, status: 'SUCCEEDED' }];
  ui.api.operations = async () => ({ items: [{ id: 'existing-operation', kind: 'build', resourceId: 'a', status: 'succeeded',
    metadata: { revision: 3 }, result: { buildId: 'exact-build' } }] });
  await ui.button('继续查询构建').props.onClick();
  await ui.settle();
  assert.deepEqual(creates, [['a', 3, 'once']]);
  assert.ok(ui.button('在本地运行此版本'));
});

test('guided builds retry with a new key only after an exact terminal failure', async () => {
  const focus = { agentId: 'a', section: 'build', guided: { id: 'guide-one', revision: 3 }, startBuild: { revision: 3, idempotencyKey: 'first' } };
  const creates = [], retries = [];
  const ui = harness('DeliveryPage', { focus, embedded: true, onBuildRetry: result => retries.push(result) });
  ui.api.agent = async id => ({ metadata: { id, revision: 3, local: true }, builds: [{ id: 'previous', revision: 2, status: 'SUCCEEDED' }] });
  ui.api.createBuild = async (...args) => { creates.push(args); return { operationId: 'operation-' + creates.length }; };
  ui.api.operations = async () => ({ items: [{ id: 'operation-' + creates.length, kind: 'build', resourceId: 'a', status: 'failed',
    metadata: { revision: 3 }, result: { message: 'known failure' } }] });
  await ui.settle();
  assert.equal(ui.nodes().find(node => node.type?.name === 'CloudDeploymentPanel').props.selectedBuild, '');
  await ui.button('重新构建已确认版本').props.onClick();
  await ui.settle();
  assert.equal(creates.length, 2);
  assert.deepEqual(creates[1].slice(0, 2), ['a', 3]);
  assert.notEqual(creates[1][2], 'first');
  assert.deepEqual(retries, [{ agentId: 'a', revision: 3, idempotencyKey: creates[1][2] }]);
  assert.ok(ui.button('重新构建已确认版本'));
});

test('guided preflight uses the exact existing deployment and only explicit confirmation applies it', async () => {
  const evidence = [];
  const props = { agentId: 'a', guidedId: 'g', selectedBuild: 'next-build', deploymentId: 'target-b', embedded: true, onVerificationChange: result => evidence.push(result) };
  const ui = harness('CloudDeploymentPanel', props);
  const target = { id: 'target-b', agentId: 'a', cloudAgentId: 'ar-cloud-b', state: 'READY', buildId: 'old-build' };
  ui.rows.push({ id: 'target-a', agentId: 'a', cloudAgentId: 'ar-cloud-a', state: 'READY', buildId: 'next-build' }, target);
  ui.api.prepareDeploymentUpdate = async request => { ui.calls.push(['update-check', request]); return { ...preview({ agentId: 'a', buildId: 'next-build', resources: {} }), deploymentId: request.deploymentId }; };
  ui.api.applyDeploymentUpdate = async request => {
    ui.calls.push(['apply-update', request]);
    return { ...target, rollout: { buildId: 'next-build' }, state: 'UPDATING' };
  };
  await ui.settle();
  assert.equal(ui.field('部署目标').props.disabled, true);
  assert.deepEqual(ui.calls, [['update-check', { deploymentId: 'target-b', buildId: 'next-build', useRecommendedImage: true }]]);
  assert.equal(evidence.some(result => result?.verified), false);
  assert.equal(ui.button('确认创建云端实例'), undefined);
  await ui.button('确认升级当前实例').props.onClick();
  await ui.settle();
  assert.equal(ui.calls.at(-1)[0], 'apply-update');
  assert.equal(evidence.at(-1).record.id, 'target-b');
  assert.equal(evidence.at(-1).buildId, 'next-build');
  assert.equal(evidence.at(-1).verified, false);
});

test('a formal delivery creates an independent candidate and restores its exact record on reopening', async () => {
  const logical = 'ar-logical';
  const props = { agentId: 'a', guidedId: 'formal', selectedBuild: 'next', embedded: true, formalReleaseLogicalAgentId: logical };
  const stable = { id: 'stable', agentId: 'a', cloudAgentId: logical, state: 'READY', buildId: 'old' };
  const candidate = { id: 'candidate', agentId: 'a', cloudAgentId: 'ar-candidate', state: 'READY', buildId: 'next', formalReleaseLogicalAgentId: logical };
  const ui = harness('CloudDeploymentPanel', props);
  ui.rows.push(stable);
  ui.api.prepareDeploymentUpdate = () => assert.fail('an independent candidate must never update the logical instance');
  await ui.settle();
  assert.equal(ui.field('部署目标'), undefined);
  assert.equal(ui.calls[0][0], 'prepare');
  assert.equal(ui.calls[0][1].formalReleaseLogicalAgentId, logical);
  await ui.button('确认部署候选版本').props.onClick();
  assert.equal(ui.calls[1][0], 'create');
  assert.equal(ui.calls[1][2].formalReleaseLogicalAgentId, logical);
  const reopened = harness('CloudDeploymentPanel', props);
  reopened.rows.push(stable, candidate);
  await reopened.settle();
  assert.deepEqual(reopened.calls, []);
  assert.ok(reopened.nodes().some(node => node.children.includes('候选版本已就绪，可以开始业务验证。')));
});

test('rollback Delivery can prepare an exact historical Build without the current local draft', async () => {
  const focus = { agentId: 'a', section: 'deploy', buildId: 'older', guided: { id: 'rollback', revision: 1 },
    formalReleaseLogicalAgentId: 'ar-logical', rollbackToReleaseId: 'release-1' };
  const ui = harness('DeliveryPage', { focus, embedded: true });
  ui.api.agent = () => assert.fail('rollback does not read or rebuild the current draft');
  await ui.settle();
  const panel = ui.nodes().find(node => node.type?.name === 'CloudDeploymentPanel').props;
  assert.equal(panel.selectedBuild, 'older');
  assert.equal(panel.formalReleaseLogicalAgentId, focus.formalReleaseLogicalAgentId);
  assert.equal(panel.rollbackToReleaseId, focus.rollbackToReleaseId);
  assert.equal(ui.field('构建版本'), undefined);
  assert.equal(ui.button('构建当前版本'), undefined);
});

test('a rollback keeps its historical release in both candidate requests and only resumes the matching candidate', async () => {
  const props = { agentId: 'a', selectedBuild: 'older', guidedId: 'rollback', embedded: true,
    formalReleaseLogicalAgentId: 'ar-logical', rollbackToReleaseId: 'release-1' };
  const sameBuild = { id: 'other-candidate', agentId: 'a', cloudAgentId: 'ar-other-candidate', state: 'READY', buildId: 'older',
    formalReleaseLogicalAgentId: props.formalReleaseLogicalAgentId };
  const exact = { ...sameBuild, id: 'rollback-candidate', cloudAgentId: 'ar-rollback-candidate', rollbackToReleaseId: props.rollbackToReleaseId };
  const ui = harness('CloudDeploymentPanel', props);
  ui.rows.push(sameBuild);
  ui.api.createDeployment = async (...args) => { ui.calls.push(['create', ...args]); return exact; };
  await ui.settle();
  assert.equal(ui.calls.length, 1);
  assert.equal(ui.calls[0][1].rollbackToReleaseId, props.rollbackToReleaseId);
  assert.equal(ui.field('部署目标'), undefined);
  await ui.button('确认部署回滚候选').props.onClick();
  assert.equal(ui.calls.length, 2);
  assert.equal(ui.calls[1][2].rollbackToReleaseId, props.rollbackToReleaseId);
  assert.equal(ui.calls[1][2].formalReleaseLogicalAgentId, props.formalReleaseLogicalAgentId);
  const reopened = harness('CloudDeploymentPanel', props);
  reopened.rows.push(sameBuild, exact);
  await reopened.settle();
  assert.deepEqual(reopened.calls, []);
  assert.ok(reopened.nodes().some(node => node.children.includes('候选版本已就绪，可以开始业务验证。')));
});

const retryForm = { agentId: 'a', selectedBuild: 'frozen', guidedId: 'retry-rollback', embedded: true,
  formalReleaseLogicalAgentId: 'ar-logical', rollbackToReleaseId: 'release-rollback-source' };
const retryFailed = { id: 'dep-failed', agentId: retryForm.agentId, agentName: '旧失败记录', state: 'FAILED', buildId: retryForm.selectedBuild,
  createdAt: '2026-12-02T02:00:00Z', formalReleaseLogicalAgentId: retryForm.formalReleaseLogicalAgentId,
  formalReleaseBaseId: 'release-effective', formalCandidateAttempt: 0, rollbackToReleaseId: retryForm.rollbackToReleaseId,
  canRetryBeforeCreate: true, failure: { code: 'UPLOAD_FAILURE', message: '运行包上传失败' } };

test('formal candidate retry checks and confirms the same Build, rollback scope and exact prior failure', async () => {
  const evidence = [];
  const ui = harness('CloudDeploymentPanel', { ...retryForm, onVerificationChange: value => evidence.push(value) });
  ui.rows.push({ ...retryFailed, id: 'wrong-build', buildId: 'different' }, retryFailed);
  ui.api.prepareDeployment = async request => { ui.calls.push(['prepare', request]); return { ...preview(request), formalReleaseBaseId: retryFailed.formalReleaseBaseId }; };
  ui.api.createDeployment = async (...args) => {
    ui.calls.push(['create', ...args]);
    return { ...retryFailed, id: 'dep-retry', agentName: '重试记录', state: 'CREATING', formalCandidateAttempt: 1,
      retryDeploymentId: retryFailed.id, canRetryBeforeCreate: false, failure: null };
  };
  await ui.settle();
  assert.deepEqual(ui.calls, []);
  assert.ok(ui.button('重试部署'));
  assert.equal(ui.button('确认部署回滚候选'), undefined);
  await ui.button('重试部署').props.onClick(); await ui.settle();
  assert.equal(ui.calls.length, 1);
  assert.deepEqual(ui.calls[0], ['prepare', { agentId: retryForm.agentId, buildId: retryForm.selectedBuild, deploymentType: 'ManagedRuntime',
    resources: { cpu: 2, memoryGiB: 4, storageGiB: 20 }, formalReleaseLogicalAgentId: retryForm.formalReleaseLogicalAgentId,
    rollbackToReleaseId: retryForm.rollbackToReleaseId, retryDeploymentId: retryFailed.id }]);
  assert.equal(ui.button('确认部署回滚候选').props.disabled, false);
  assert.ok(ui.nodes().some(node => node.type === 'code' && ui.text(node) === retryFailed.id));
  await ui.button('确认部署回滚候选').props.onClick(); await ui.settle();
  const [kind, buildId, request, requestKey] = ui.calls.at(-1);
  assert.equal(kind, 'create');
  assert.equal(buildId, retryForm.selectedBuild);
  assert.equal(request.retryDeploymentId, retryFailed.id);
  assert.equal(request.formalReleaseLogicalAgentId, retryForm.formalReleaseLogicalAgentId);
  assert.equal(request.rollbackToReleaseId, retryForm.rollbackToReleaseId);
  assert.match(requestKey, /^studio-deploy-/);
  assert.equal(ui.button('重试部署'), undefined);
  assert.equal(evidence.at(-1).record.id, 'dep-retry');
  assert.equal(evidence.at(-1).verified, false);
  for (const name of ['旧失败记录', '重试记录', 'UPLOAD_FAILURE · 运行包上传失败']) {
    assert.ok(ui.nodes().some(node => ui.text(node) === name), name);
  }
});

test('formal retry requires a verified eligible failure, while a physical failed instance or unknown create remains actionable', async () => {
  for (const item of [
    { ...retryFailed, canRetryBeforeCreate: false },
    { ...retryFailed, cloudAgentId: 'ar-failed-instance' },
    { ...retryFailed, state: 'CREATE_UNKNOWN' },
  ]) {
    const ui = harness('CloudDeploymentPanel', retryForm);
    ui.rows.push(item);
    await ui.settle();
    assert.equal(ui.button('重试部署'), undefined);
    assert.equal(ui.button('检查部署').props.disabled, true);
    assert.equal(ui.button('确认部署回滚候选'), undefined);
    assert.deepEqual(ui.calls, []);
    if (item.cloudAgentId) assert.ok(ui.nodes().some(node => node.type === 'p' && ui.text(node).includes('手动删除失败实例')));
    if (item.state === 'CREATE_UNKNOWN') assert.ok(ui.button('核对创建结果'));
  }
});

test('interrupted early formal candidate stages are polled and classified before retry can be offered', async () => {
  for (const state of ['PREPARED', 'UPLOADING', 'UPLOADED', 'CREATING']) {
    const ui = harness('CloudDeploymentPanel', retryForm);
    ui.rows.push({ ...retryFailed, state, canRetryBeforeCreate: false }, { ...retryFailed, id: 'ordinary', formalReleaseLogicalAgentId: null, state });
    const refreshed = [];
    ui.api.refreshDeployment = async id => { refreshed.push(id); return retryFailed; };
    await ui.settle();
    assert.deepEqual(refreshed, [retryFailed.id]);
    assert.ok(ui.button('重试部署'));
    assert.deepEqual(ui.calls, [], 'classification never starts a deployment');
  }
});

test('formal retry never falls back to an older failed row after a newer attempt is deleted', async () => {
  const ui = harness('CloudDeploymentPanel', retryForm);
  ui.rows.push(retryFailed);
  ui.api.prepareDeployment = async request => { ui.calls.push(['prepare', request]); return { ...preview(request), formalReleaseBaseId: retryFailed.formalReleaseBaseId }; };
  await ui.settle();
  await ui.button('重试部署').props.onClick(); await ui.settle();
  const staleConfirm = ui.button('确认部署回滚候选').props.onClick;
  ui.rows.push({ ...retryFailed, id: 'dep-deleted', agentName: '已删除的较新尝试', state: 'DELETED', formalCandidateAttempt: 1,
    createdAt: retryFailed.createdAt, retryDeploymentId: retryFailed.id });
  await ui.poll();
  assert.equal(ui.button('重试部署'), undefined);
  assert.equal(ui.button('确认部署回滚候选'), undefined);
  assert.equal(ui.button('检查部署').props.disabled, false);
  await staleConfirm();
  assert.equal(ui.calls.length, 1, 'no automatic check or stale confirmation');
  await ui.button('检查部署').props.onClick(); await ui.settle();
  assert.equal(ui.calls.length, 2);
  assert.equal(ui.calls[1][1].retryDeploymentId, undefined);
  assert.equal(ui.calls[1][1].buildId, retryForm.selectedBuild);
});

test('formal retry rejects a stale or mismatched check result and keeps confirmation hidden', async () => {
  const ui = harness('CloudDeploymentPanel', retryForm);
  ui.rows.push(retryFailed);
  ui.api.prepareDeployment = async request => ({ ...preview(request), formalReleaseBaseId: retryFailed.formalReleaseBaseId, retryDeploymentId: 'foreign' });
  await ui.settle();
  await ui.button('重试部署').props.onClick(); await ui.settle();
  assert.equal(ui.button('确认部署回滚候选'), undefined);
  assert.ok(ui.nodes().some(node => node.props.role === 'alert' && ui.text(node) === '部署检查与所选失败记录不一致。'));
  const late = deferred(); let request;
  ui.api.prepareDeployment = payload => { request = payload; return late.promise; };
  const checking = ui.button('重试部署').props.onClick(); await ui.settle();
  ui.rows.push({ ...retryFailed, id: 'dep-unknown', state: 'CREATE_UNKNOWN', formalCandidateAttempt: 1 });
  await ui.poll();
  late.resolve({ ...preview(request), formalReleaseBaseId: retryFailed.formalReleaseBaseId });
  await checking; await ui.settle();
  assert.equal(ui.button('确认部署回滚候选'), undefined);
  assert.equal(ui.button('重试部署'), undefined);
  assert.ok(ui.button('核对创建结果'));
});

test('returning to the same build cannot revive a pending retry check from the previous selection', async () => {
  const ui = harness('CloudDeploymentPanel', retryForm);
  ui.rows.push(retryFailed);
  const late = deferred(); let request;
  ui.api.prepareDeployment = payload => { request = payload; return late.promise; };
  await ui.settle();
  const checking = ui.button('重试部署').props.onClick(); await ui.settle();
  await ui.props({ ...retryForm, selectedBuild: 'other-build' });
  await ui.props(retryForm);
  late.resolve({ ...preview(request), formalReleaseBaseId: retryFailed.formalReleaseBaseId });
  await checking; await ui.settle();
  assert.equal(ui.button('确认部署回滚候选'), undefined);
  assert.equal(ui.button('重试部署').props.disabled, false);
});

test('guided delivery links only an exact ready deployment record after verification', async () => {
  const focus = { agentId: 'a', section: 'deploy', buildId: 'chosen', deploymentId: 'target', guided: { id: 'guide-one', revision: 3 } };
  const opened = [];
  const ui = harness('DeliveryPage', { focus, embedded: true, onViewDeployment: record => opened.push(record) });
  ui.api.agent = async id => ({ metadata: { id, local: true, revision: 3 }, builds: [{ id: 'chosen', revision: 3, status: 'SUCCEEDED' }] });
  await ui.settle();
  const verify = ui.nodes().find(node => node.type?.name === 'CloudDeploymentPanel').props.onVerificationChange;
  verify({ guide: 'guide-one', buildId: 'different', verified: true, record: { id: 'other' } });
  await ui.settle();
  assert.equal(ui.button('查看云端部署记录'), undefined);
  const record = { id: 'target', agentId: 'a', cloudAgentId: 'ar-cloud-target', state: 'READY', buildId: 'chosen' };
  verify({ guide: 'guide-one', buildId: 'chosen', verified: true, record });
  await ui.settle();
  assert.equal(ui.field('构建与部署进度').children[2].props['aria-current'], 'step');
  ui.button('查看云端部署记录').props.onClick();
  assert.deepEqual(opened, [record]);
});

test('guided delivery leaves ambiguous targets unselected and blocks fresh creation while the outcome is unknown', async () => {
  const props = { agentId: 'a', guidedId: 'guide', selectedBuild: 'new-build', embedded: true };
  const ambiguous = harness('CloudDeploymentPanel', props);
  ambiguous.rows.push({ id: 'a-live', agentId: 'a', cloudAgentId: 'ar-one', state: 'READY' },
    { id: 'b-live', agentId: 'a', cloudAgentId: 'ar-two', state: 'READY' });
  await ambiguous.settle();
  assert.equal(ambiguous.field('部署目标').props.value, '');
  assert.deepEqual(ambiguous.calls, []);

  const unknown = harness('CloudDeploymentPanel', props);
  unknown.rows.push({ id: 'pending', agentId: 'a', state: 'CREATE_UNKNOWN' });
  await unknown.settle();
  assert.equal(unknown.button('检查部署').props.disabled, true);
  assert.equal(unknown.button('确认创建云端实例'), undefined);
  await unknown.button('检查部署').props.onClick();
  assert.deepEqual(unknown.calls, []);
});

test('embedded deployment history polls only the selected receipt and omits local construction', async () => {
  const props = { agentId: 'a', deploymentId: 'wanted', selectedBuild: 'build-a', embedded: true, mode: 'deployments' };
  const ui = harness('CloudDeploymentPanel', props);
  ui.rows.push({ id: 'wanted', agentId: 'a', agentName: 'Selected instance', state: 'STARTING', cloudAgentId: 'cloud-wanted' },
    { id: 'other-target', agentId: 'a', agentName: 'Other target', state: 'STARTING', cloudAgentId: 'cloud-other' },
    { id: 'other-agent', agentId: 'b', agentName: 'Other agent', state: 'STARTING', cloudAgentId: 'cloud-foreign' });
  const lists = [], refreshed = [];
  ui.api.deployments = async scope => { lists.push(scope); return { items: ui.rows }; };
  ui.api.refreshDeployment = async id => { refreshed.push(id); return ui.rows.find(item => item.id === id); };
  await ui.settle();
  assert.deepEqual(lists, [{ agentId: 'a', deploymentId: 'wanted' }]);
  assert.deepEqual(refreshed, ['wanted']);
  assert.ok(ui.nodes().some(node => ui.text(node) === 'Selected instance'));
  assert.equal(ui.nodes().some(node => ['Other target', 'Other agent'].includes(ui.text(node))), false);
  assert.equal(ui.field('部署目标'), undefined);
  assert.equal(ui.field('部署记录范围'), undefined);
  assert.ok(ui.button('刷新状态'));
});

test('embedded deployment history uses the verified receipt even when the local draft is gone', async () => {
  const delivery = harness('DeliveryPage', { focus: { agentId: 'a', section: 'deploy', deploymentId: 'wanted' }, embedded: true, mode: 'deployments' });
  const scopes = [];
  delivery.api.agent = async () => assert.fail('deployment history must not require a local draft');
  delivery.api.deployments = async scope => { scopes.push(scope); return { items: delivery.rows }; };
  delivery.rows.push({ id: 'wanted', agentId: 'a', cloudAgentId: 'cloud-wanted', state: 'READY' });
  await delivery.settle();
  assert.deepEqual(scopes, [{ agentId: 'a', deploymentId: 'wanted' }]);
  assert.equal(delivery.field('目标 Agent'), undefined);
  assert.equal(delivery.button('构建当前版本'), undefined);
  assert.equal(delivery.field('构建与部署进度'), undefined);
  const panel = () => delivery.nodes().find(node => node.type?.name === 'CloudDeploymentPanel');
  assert.equal(panel().props.mode, 'deployments');
  assert.equal(panel().props.deploymentId, 'wanted');
  delivery.rows[0] = { ...delivery.rows[0], agentId: 'different-owner' };
  await delivery.props({ focus: { agentId: 'a', section: 'deploy', deploymentId: 'wanted' }, embedded: true, mode: 'deployments' });
  assert.equal(panel(), undefined);
  assert.ok(delivery.nodes().some(node => node.props.title === '交付状态不可用' && node.props.detail === '所选部署记录暂不可读取'));
});

test('the production deployment RPC preserves global reads and honors exact embedded scope', async () => {
  const current = [{ id: 'receipt-a', agentId: 'a' }, { id: 'receipt-b', agentId: 'a' }, { id: 'receipt-c', agentId: 'b' }];
  const items = [...current, { id: 'receipt-other-account', agentId: 'a' }];
  let legacyReads = 0;
  const dispatch = createDeploymentRoutes({ deployments: async () => ({
    list: async () => { legacyReads++; return { items }; },
    workbenchReceipts: async () => current,
  }) });
  assert.deepEqual((await dispatch('deployments/list', { scopeAgentId: 'a' })).value.items, current.slice(0, 2));
  assert.deepEqual((await dispatch('deployments/list', { scopeAgentId: 'a', scopeDeploymentId: 'receipt-c' })).value.items, []);
  assert.deepEqual((await dispatch('deployments/list', { scopeAgentId: 'a', scopeDeploymentId: 'receipt-b' })).value.items, [current[1]]);
  assert.deepEqual((await dispatch('deployments/list', { scopeAgentId: 'a', scopeDeploymentId: 'receipt-other-account' })).value.items, []);
  assert.equal(legacyReads, 0);
  assert.deepEqual((await dispatch('deployments/list', {})).value.items, items);
  assert.equal(legacyReads, 1);
});

test('invalid or unavailable embedded deployment scope never falls back to unscoped records', async () => {
  const dispatch = createDeploymentRoutes({ deployments: async () => ({
    list: () => assert.fail('Do not fall back to the unscoped records'),
    workbenchReceipts: async () => { throw Error('Credentials are unavailable'); },
  }) });
  assert.equal((await dispatch('deployments/list', { scopeAgentId: 'a' })).error.code, 'DEPLOYMENT_SCOPE_UNAVAILABLE');
  assert.equal((await dispatch('deployments/list', { scopeDeploymentId: 'receipt-b' })).error.code, 'DEPLOYMENT_SCOPE_INVALID');
  assert.equal((await dispatch('deployments/list', { scopeAgentId: '' })).error.code, 'DEPLOYMENT_SCOPE_INVALID');
});

test('Delivery keeps the deployment selected on the Cloud Agent card', async () => {
  const ui = harness('CloudDeploymentPanel', { agentId: 'a', deploymentId: 'older', selectedBuild: 'build-new' });
  for (const [id, createdAt] of [['older', '2026-01-01'], ['latest', '2026-01-02']]) {
    ui.rows.push({ id, agentId: 'a', cloudAgentId: `ar-${id}`, state: 'READY', createdAt });
  }
  await ui.settle();
  assert.equal(ui.field('部署目标').props.value, 'older');
});

test('Delivery can recheck the original build when a managed deployment needs repair', async () => {
  const choices = [
    { state: 'ACTION_REQUIRED', deploymentType: 'ManagedRuntime', allowed: true },
    { state: 'ACTION_REQUIRED', deploymentType: 'Container', allowed: false },
    { state: 'READY', deploymentType: 'ManagedRuntime', allowed: false },
  ];
  for (const { state, deploymentType, allowed } of choices) {
    const ui = harness();
    ui.rows.push({ id: 'target', agentId: 'a', cloudAgentId: 'ar-target', state, deploymentType, buildId: 'build-a' });
    ui.api.prepareDeploymentUpdate = async request => {
      ui.calls.push(['prepare-update', request]);
      return preview({ ...request, resources: { cpu: 2, memoryGiB: 4 } });
    };
    await ui.settle();
    ui.field('使用推荐运行镜像').props.onChange({ target: { checked: false } });
    await ui.settle();
    const check = ui.button('检查更新');
    const menu = ui.menuItem(state === 'READY' ? '升级到所选版本' : '用所选版本修复');
    assert.equal(check.props.disabled, !allowed);
    assert.equal(menu.props.disabled, !allowed);
    if (allowed) {
      await check.props.onClick(); await ui.settle();
      await menu.props.onSelect(); await ui.settle();
      const expected = ['prepare-update', { deploymentId: 'target', buildId: 'build-a', useRecommendedImage: false }];
      assert.deepEqual(ui.calls, [expected, expected]);
    }
  }
});

test('focused delivery of a build waits for an explicit choice among existing instances', async () => {
  const ui = harness('CloudDeploymentPanel', { agentId: 'a', selectedBuild: 'build-pinned', requireTargetSelection: true });
  for (const id of ['first', 'second']) ui.rows.push({ id, agentId: 'a', cloudAgentId: `ar-${id}`, state: 'READY' });
  ui.api.prepareDeploymentUpdate = async request => {
    ui.calls.push(['prepare-update', request]);
    return preview({ ...request, resources: { cpu: 2, memoryGiB: 4 } });
  };
  await ui.settle();
  assert.equal(ui.field('部署目标').props.value, '');
  assert.equal(ui.button('检查部署').props.disabled, true);
  ui.field('部署目标').props.onChange({ target: { value: 'first' } }); await ui.settle();
  await ui.button('检查更新').props.onClick(); await ui.settle();
  assert.deepEqual(ui.calls, [['prepare-update', { deploymentId: 'first', buildId: 'build-pinned', useRecommendedImage: true }]]);
});

test('paired specifications default to 2 cores / 4 GB and checking never submits a create', async () => {
  const ui = harness(); await ui.settle();
  assert.equal(ui.field('实例规格').props.value, '2:2');
  ui.field('实例规格').props.onChange({ target: { value: '1:2' } }); await ui.settle();
  await ui.button('检查部署').props.onClick(); await ui.settle();
  assert.deepEqual(ui.calls[0][1].resources, { cpu: 1, memoryGiB: 2, storageGiB: 20 });
  assert.equal(ui.calls.some(([kind]) => kind === 'create'), false);
  assert.ok(ui.button('确认创建云端实例'));
  ui.field('实例规格').props.onChange({ target: { value: '2:2' } }); await ui.settle();
  assert.equal(ui.button('确认创建云端实例'), undefined, 'changed configuration needs a fresh check');
});

test('deployment specification is editable after the build reload', async () => {
  const props = { agentId: 'a', selectedBuild: 'build-a' };
  const ui = harness('CloudDeploymentPanel', { ...props, building: true });
  await ui.settle();
  assert.equal(ui.field('实例规格').props.disabled, true);
  assert.equal(ui.button('处理中…').props.disabled, true);
  await ui.props(props);
  assert.equal(ui.field('实例规格').props.disabled, false);
  ui.field('实例规格').props.onChange({ target: { value: '1:2' } });
  await ui.settle();
  await ui.button('检查部署').props.onClick();
  await ui.settle();
  await ui.button('确认创建云端实例').props.onClick();
  assert.deepEqual(ui.calls.at(-1)[2].resources, { cpu: 1, memoryGiB: 2, storageGiB: 20 });
});

test('delivery groups settings into panels without repeating the active tab heading', async () => {
  const ui = harness('DeliveryPage', {}); await ui.settle();
  assert.equal(ui.nodes().some(node => node.type === 'SectionHeading' && node.props.title === '构建与部署'), false);
  assert.ok(ui.nodes().some(node => node.props.className === 'ad-panel studio-panel'));
  assert.equal(ui.button('构建当前版本').props['data-variant'], 'primary');
  assert.ok(ui.button('构建当前版本').props.className.includes('ad-build-primary'));
  assert.equal(ui.button('构建当前版本').props.disabled, true);
});

test('deployments always use the default persistent volume and never offer a storage choice', async () => {
  const ui = harness(); await ui.settle();
  assert.equal(ui.field('对话存储'), undefined, 'storage is stated, not selected');
  const content = ui.nodes().map(ui.text).join(' ');
  assert.match(content, /20 GiB 持久化云盘/);
  assert.match(content, /挂载 \/home\/node/);
  await ui.button('检查部署').props.onClick(); await ui.settle();
  assert.deepEqual(ui.calls[0][1].resources, { cpu: 2, memoryGiB: 4, storageGiB: 20 });
  assert.equal(ui.calls.some(([kind]) => kind === 'create'), false);
});

test('a late deployment check cannot confirm an obsolete build', async () => {
  const ui = harness(); await ui.settle();
  const pending = deferred(); ui.api.prepareDeployment = () => pending.promise;
  const checking = ui.button('检查部署').props.onClick(); await ui.settle();
  await ui.props({ agentId: 'a', selectedBuild: 'new-build' });
  pending.resolve(preview({ agentId: 'a', buildId: 'old-build', resources: { cpu: 2, memoryGiB: 4 } }));
  await checking; await ui.settle();
  assert.equal(ui.button('确认创建云端实例'), undefined);
});

test('a ready deployment defaults the primary delivery action to updating that instance', async () => {
  const ui = harness();
  ui.rows.push({ id: 'live', agentId: 'a', agentName: 'Existing instance', state: 'READY', cloudAgentId: 'ar-existing', buildId: 'old-build' });
  ui.api.prepareDeploymentUpdate = async request => { ui.calls.push(['update-check', request]); return { ...preview({ agentId: 'a', buildId: 'build-a', resources: {} }), deploymentId: request.deploymentId }; };
  await ui.settle();
  assert.equal(ui.field('部署目标').props.value, 'live');
  await ui.button('检查更新').props.onClick(); await ui.settle();
  assert.deepEqual(ui.calls[0], ['update-check', { deploymentId: 'live', buildId: 'build-a', useRecommendedImage: true }]);
  assert.equal(ui.button('确认创建云端实例'), undefined);
  assert.ok(ui.button('确认升级当前实例'));
});

test('records default to the selected Agent, hide deleted history and keep other unresolved creates discoverable', async () => {
  const ui = harness();
  ui.rows.push({ id: 'a-live', agentId: 'a', agentName: 'Current live', state: 'READY' },
    { id: 'a-deleted', agentId: 'a', agentName: 'Deleted history', state: 'DELETED' },
    { id: 'b-unknown', agentId: 'b', agentName: 'Other unknown', state: 'CREATE_UNKNOWN' });
  await ui.settle();
  let content = ui.nodes().map(ui.text).join(' ');
  assert.match(content, /Current live/); assert.doesNotMatch(content, /Deleted history|Other unknown/);
  assert.match(content, /其他 Agent 有 1 条部署需要处理/);
  ui.button('查看全部').props.onClick(); await ui.settle();
  assert.ok(ui.button('核对创建结果'));
  assert.equal(ui.button('确认创建云端实例'), undefined, 'unknown creation has no retry-create action');
  ui.nodes().find(node => node.type === 'input' && node.props.type === 'checkbox').props.onChange({ target: { checked: true } }); await ui.settle();
  content = ui.nodes().map(ui.text).join(' '); assert.match(content, /Deleted history/);
});

test('deployment surfaces retain current and frozen target image identities with missing-value fallbacks', async () => {
  for (const populated of [true, false]) {
    const ui = harness();
    const imageVersion = populated ? 'runtime-current' : undefined;
    const imageDigest = populated ? 'sha256:current' : undefined;
    const image = populated ? { version: 'runtime-target', digest: 'sha256:target' } : {};
    ui.rows.push({ id: 'live', agentId: 'a', agentName: 'Existing instance', state: 'READY', cloudAgentId: 'ar-existing', imageVersion, imageDigest });
    ui.api.prepareDeploymentUpdate = async request => ({ ...preview({ resources: {} }), deploymentId: request.deploymentId, image });
    await ui.settle();
    assert.ok(ui.nodes().some(node => node.props.className === 'ad-record-meta' && ui.text(node).includes(`镜像 ${imageVersion || '—'}`)));
    ui.menuItem('详情').props.onSelect(); await ui.settle();
    assert.ok(ui.nodes().some(node => node.type === 'dd' && ui.text(node) === (populated ? 'runtime-current · sha256:current' : '—')));
    await ui.button('检查更新').props.onClick(); await ui.settle();
    const result = ui.text(ui.field('部署检查结果'));
    assert.ok(result.includes(`当前镜像 ${imageVersion || '—'}`));
    assert.ok(result.includes(`目标运行镜像${populated ? 'runtime-target · sha256:target' : '—'}`));
    assert.equal(ui.calls.some(([kind]) => kind === 'create'), false);
  }
});

test('deployment history pages newest first and details retain the cloud identity', async () => {
  const ui = harness();
  for (let i = 0; i < 7; i++) ui.rows.push({ id: `d-${i}`, agentId: 'a', agentName: `Record ${i}`, state: 'READY', cloudAgentId: `ar-cloud-${i}`, createdAt: `2026-10-0${i + 1}T00:00:00Z` });
  await ui.settle();
  let content = ui.nodes().filter(node => node.type === 'strong').map(ui.text).join(' ');
  assert.match(content, /Record 6/); assert.doesNotMatch(content, /Record 0/);
  ui.menuItem('详情').props.onSelect(); await ui.settle(); assert.match(ui.nodes().map(ui.text).join(' '), /ar-cloud-6/);
  ui.button('下一页').props.onClick(); await ui.settle();
  content = ui.nodes().filter(node => node.type === 'strong').map(ui.text).join(' '); assert.match(content, /Record 0/); assert.doesNotMatch(content, /Record 6/);
});

test('fast Agent changes retain the latest target builds even when the earlier response arrives last', async () => {
  const ui = harness('DeliveryPage', {});
  ui.api.agents = async () => ({ items: ['a', 'b', 'c'].map(id => ({ metadata: { id, name: id, local: true } })) });
  ui.api.agent = async id => ({ builds: [{ id: `${id}-build`, revision: 1, status: 'SUCCEEDED' }] });
  await ui.settle();
  const b = deferred(), c = deferred(); ui.api.agent = id => id === 'b' ? b.promise : c.promise;
  ui.field('目标 Agent').props.onChange({ target: { value: 'b' } }); await ui.settle();
  ui.field('目标 Agent').props.onChange({ target: { value: 'c' } }); await ui.settle();
  c.resolve({ builds: [{ id: 'c-build', revision: 3, status: 'SUCCEEDED' }] }); await ui.settle();
  b.resolve({ builds: [{ id: 'b-build', revision: 2, status: 'SUCCEEDED' }] }); await ui.settle();
  assert.equal(ui.field('目标 Agent').props.value, 'c');
  assert.equal(ui.field('构建版本').props.value, 'c-build');
});

test('subject and current-revision build show compact identity, completed step and outline rebuild', async () => {
  const ui = harness('DeliveryPage', {});
  ui.api.agents = async () => ({ items: [{ metadata: { id: 'a', name: 'Research', revision: 2, local: true }, spec: { runtime: { type: 'codex' } } }] });
  ui.api.agent = async () => ({ builds: [{ id: 'build-a', revision: 2, status: 'SUCCEEDED' }] });
  await ui.settle();
  assert.ok(ui.nodes().some(node => node.props.className === 'studio-row-id' && ui.text(node) === 'a'));
  assert.ok(ui.nodes().some(node => node.props.className === 'studio-row-meta' && ui.text(node) === 'codex · 当前配置 r2'));
  assert.ok(ui.field('目标 Agent').props.className.includes('ad-agent-picker'));
  assert.equal(ui.field('目标 Agent').props.value, 'a');
  assert.equal(ui.field('目标 Agent').props.disabled, false);
  assert.equal(ui.button('重新构建').props['data-variant'], 'outline');
  assert.equal(ui.nodes().find(node => node.props.className === 'ad-step-number').props['data-done'], true);
  const history = ui.nodes().find(node => node.type === 'details');
  assert.equal(Boolean(history.props.open), false);
  assert.match(ui.text(history), /构建历史 · 1 个版本/);
  assert.ok(ui.button('在新会话运行'));
  ui.button('在新会话运行').props.onClick();
  assert.deepEqual(ui.calls.at(-1), ['bind', { agentId: 'a', buildId: 'build-a' }]);
  assert.equal(ui.button('下载定义 ZIP'), undefined);
  assert.ok(ui.menuItem('下载定义 ZIP'));
  assert.ok(ui.menuItem('导出运行包'));
  const menu = ui.nodes().find(node => node.type === 'Menu');
  assert.equal(menu.props.open, false);
  ui.field('更多操作 build-a').props.onClick(); await ui.settle();
  assert.equal(ui.nodes().find(node => node.type === 'Menu').props.open, true);
  assert.equal(ui.nodes().find(node => node.type === 'Menu').props.align, 'end');
});

test('a stale revision keeps build primary while an unbuilt deployment stays dimmed with its original disabled controls', async () => {
  const page = harness('DeliveryPage', {});
  page.api.agents = async () => ({ items: [{ metadata: { id: 'a', revision: 3, local: true } }] });
  page.api.agent = async () => ({ builds: [{ id: 'old', revision: 1, status: 'SUCCEEDED' }] });
  await page.settle();
  assert.equal(page.button('构建当前版本').props['data-variant'], 'primary');
  assert.equal(page.nodes().find(node => node.type?.name === 'CloudDeploymentPanel').props.hasCurrentBuild, false);
  const cloud = harness('CloudDeploymentPanel', { agentId: 'a', selectedBuild: '' });
  await cloud.settle();
  const deploy = cloud.nodes().find(node => node.props['data-delivery-section'] === 'deploy');
  assert.match(deploy.props.className, /ad-step-dimmed/);
  assert.match(cloud.text(deploy), /构建成功后可以部署/);
  assert.equal(cloud.button('检查部署').props.disabled, true);
  assert.equal(cloud.button('检查部署').props['data-variant'], 'outline');
  assert.equal(cloud.field('部署目标').props.disabled, false);
  assert.equal(cloud.field('实例规格').props.disabled, false);
});

test('deployment steps keep checks, warnings, records actions and two-stage deletion behind an overflow menu', async () => {
  const ui = harness();
  const record = { id: 'live', agentId: 'a', agentName: 'Current', state: 'READY', cloudAgentId: 'cloud-a', buildId: 'old', resources: { cpu: 2, memoryGiB: 4 } };
  ui.rows.push(record);
  ui.api.deploymentLogs = async id => { ui.calls.push(['logs', id]); return { lines: ['running'] }; };
  ui.api.removeDeployment = async id => { ui.calls.push(['remove', id]); return { ...record, state: 'DELETED' }; };
  await ui.settle();
  assert.equal(ui.button('检查更新').props['data-variant'], 'outline');
  assert.ok(ui.nodes().some(node => node.type === 'table' && node.props.className.includes('studio-tbl')));
  assert.ok(ui.nodes().some(node => node.type === 'StudioPageTabs' && node.props.value === 'current' && node.props.ariaLabel === '部署记录范围'));
  assert.ok(ui.button('开始对话'));
  assert.ok(ui.button('刷新状态'));
  assert.equal(ui.button('日志'), undefined);
  await ui.menuItem('日志').props.onSelect(); await ui.settle();
  assert.deepEqual(ui.calls.at(-1), ['logs', 'live']);
  assert.match(ui.nodes().map(ui.text).join(' '), /running/);
  ui.menuItem('详情').props.onSelect(); await ui.settle();
  await ui.menuItem('删除').props.onSelect(); await ui.settle();
  assert.equal(ui.calls.some(([name]) => name === 'remove'), false);
  await ui.menuItem('确认删除云端实例').props.onSelect(); await ui.settle();
  assert.deepEqual(ui.calls.at(-1), ['remove', 'live']);

  const checked = harness();
  checked.api.prepareDeployment = async request => ({ ...preview(request), warnings: ['配额提醒'] });
  await checked.settle();
  assert.equal(checked.button('检查部署').props['data-variant'], 'primary');
  await checked.button('检查部署').props.onClick(); await checked.settle();
  const result = checked.field('部署检查结果');
  assert.match(checked.text(result), /检查通过/);
  assert.match(checked.text(result), /冻结版本.*资源凭证.*部署位置与配额/);
  assert.match(checked.text(result), /配额提醒/);
  assert.equal(checked.button('检查部署').props['data-variant'], 'outline');
  assert.equal(checked.button('确认创建云端实例').props['data-variant'], 'primary');
  checked.button('取消').props.onClick(); await checked.settle();
  assert.equal(checked.field('部署检查结果'), undefined);
});

test('deployment failure remains a one-line alert without changing retry availability', async () => {
  const ui = harness();
  ui.api.prepareDeployment = async () => { throw Error('quota unavailable'); };
  await ui.settle();
  await ui.button('检查部署').props.onClick(); await ui.settle();
  assert.ok(ui.nodes().some(node => node.props.role === 'alert' && node.props.title === 'quota unavailable'));
  assert.equal(ui.button('检查部署').props.disabled, false);
  assert.equal(ui.field('部署检查结果'), undefined);
});
