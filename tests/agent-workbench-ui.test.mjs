import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentWorkbenchPage } from '../src/client/pages/agent-workbench.mjs';
import { cloudRollbackAvailability } from '../src/client/pages/cloud-agent-versions.mjs';
import { publicationJustSucceeded } from '../src/client/pages/agent-publication.mjs';

test('opening a historical success never refreshes the workbench; active and instantly completed submissions do so once', () => {
  const success = { id: 'op-a', state: 'succeeded' };
  assert.equal(publicationJustSucceeded(null, success, ''), false);
  assert.equal(publicationJustSucceeded(null, success, 'op-b'), false);
  assert.equal(publicationJustSucceeded(null, success, 'op-a'), true);
  for (const state of ['running', 'unknown']) {
    assert.equal(publicationJustSucceeded({ id: 'op-a', state }, success, ''), true);
  }
  assert.equal(publicationJustSucceeded(success, { ...success }, 'op-a'), false);
  assert.equal(publicationJustSucceeded({ id: 'op-b', state: 'running' }, success, ''), false);
});

test('cloud versions offer a confirmed platform rollback with no receipt and reuse a matching deployment for tracked history', () => {
  const version = { VersionId: 'v2', Status: 'historical', CanRollback: true };
  const options = { agentId: 'ar-test', observedVersionId: 'v1', onRollback() {}, onCloudRollback() {} };
  const availability = (overrides, row = version) => cloudRollbackAvailability(row, { ...options, ...overrides });
  assert.deepEqual(availability({}), { trackedVersionId: null });
  const deployment = { cloudAgentId: 'ar-test', versionId: 'local-v1', state: 'READY', versions: [{ id: 'local-v2', platformVersionId: 'v2' }] };
  assert.deepEqual(availability({ deployment }), { trackedVersionId: 'local-v2' });
  assert.deepEqual(availability({ deployment: { ...deployment, versionId: 'local-v2' } }), { trackedVersionId: null });
  assert.deepEqual(availability({ deployment: { ...deployment, cloudAgentId: 'ar-other' } }), { trackedVersionId: null });
  assert.equal(availability({ onCloudRollback: null }).reason, '请在云端控制台回滚');
  assert.equal(availability({ observedVersionId: null }).reason, '等待云端部署就绪');
  assert.equal(availability({ rollbackPending: true }).reason, '等待云端部署就绪');
  assert.equal(availability({ observedVersionId: 'v2' }).reason, '当前版本');
  assert.equal(availability({}, { ...version, CanRollback: false, RollbackDisabledReason: '版本已停用' }).reason, '版本已停用');
});

const localId = 'ar-local-0123456789abcdef';
const local = {
  metadata: { id: localId, local: true, name: '工单助手', revision: 3 },
  avatarUrl: 'data:image/png;base64,iVBORw0KGgo=',
  spec: { runtime: { type: 'codex' }, instructions: { system: '本地草稿文本' }, bindings: { tools: ['search'] } },
  builds: [
    { id: 'build_failed', revision: 3, status: 'FAILED' },
    { id: 'build_previous', revision: 2, status: 'SUCCEEDED' },
    { id: 'build_current', revision: 3, status: 'SUCCEEDED' },
  ],
};
const targetA = { id: 'dep_a', agentId: localId, cloudAgentId: 'ar-cloud-a', environment: 'pre-online', region: 'cn-beijing', revision: 2, buildId: 'build_previous', state: 'PROVISIONING' };
const targetB = { id: 'dep_b', agentId: localId, cloudAgentId: 'ar-cloud-b', environment: 'online', region: 'cn-shanghai', revision: 3, buildId: 'build_current', state: 'READY' };
const cloud = target => ({ metadata: { id: target.cloudAgentId, name: '云端工单助手', revision: 1, status: 'RUNNING' },
  spec: { runtime: { type: 'codex' } }, deployment: { observedVersionId: 'v-observed' } });
const frozen = { metadata: { id: localId, revision: 2 }, spec: { instructions: { system: '冻结版本文本' } } };

function harness(initialAgent, agentWorkbench, extraProps, extraRemote, extraUi) {
  const state = [];
  const effects = [];
  const pendingEffects = [];
  const calls = { bound: [], edited: [] };
  let cursor = 0;
  let dirty = true;
  let tree;
  const createElement = (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity).filter(item => item != null && item !== false) });
  function useState(initial) {
    const index = cursor++;
    if (!(index in state)) state[index] = initial;
    return [state[index], update => {
      state[index] = typeof update === 'function' ? update(state[index]) : update;
      dirty = true;
    }];
  }
  function useEffect(effect, deps) {
    const index = cursor++;
    const previous = effects[index];
    if (deps.every((dependency, position) => Object.is(dependency, previous?.deps?.[position])) && previous) return;
    pendingEffects.push(() => {
      previous?.cleanup?.();
      effects[index] = { deps, cleanup: effect() };
    });
  }
  const Page = createAgentWorkbenchPage({
    ui: { React: { createElement, useEffect, useMemo: factory => factory(), useRef: value => useState({ current: value })[0], useState }, EmptyState: 'empty', Pill: 'pill', StudioSubnav: 'nav', StudioPageTabs: 'tabs',
      DeliveryPage: 'delivery', ObservabilityPage: 'observability', AutomationPage: 'automation', EvaluationPage: 'evaluation',
      ResourceDialog: 'dialog', RUNTIME_LABELS: {}, DEPLOYMENT_LABELS: {}, ...extraUi },
    window: {}, hostRemote: { agentWorkbench, ...extraRemote },
    actions: { bindAgent: async args => calls.bound.push(args) },
  });
  async function settle() {
    await Promise.resolve();
    while (dirty) {
      dirty = false;
      cursor = 0;
      tree = Page({ initialAgent, onEdit: id => calls.edited.push(id), ...extraProps });
      for (const effect of pendingEffects.splice(0)) effect();
      await Promise.resolve();
    }
  }
  const walk = node => {
    if (node == null || typeof node !== 'object') return [];
    if (['AgentPodLogs', 'PublishConfirm', 'CloudTraceList', 'SessionPicker', 'ReleaseHistory'].includes(node.type?.name)) return [node];
    const content = typeof node.type === 'function' ? [node.type(node.props)] : node.children;
    return [node, ...content.flatMap(walk)];
  };
  const nodes = () => walk(tree);
  const button = text => nodes().find(node => node.type === 'button' && node.children.includes(text));
  const selector = label => nodes().find(node => node.type === 'select' && node.props['aria-label'] === label);
  const text = value => nodes().some(node => node.children.includes(value) || node.props.title === value);
  const find = type => nodes().find(node => node.type === type);
  return { settle, nodes, text, button, selector, calls, find, changeView: value => nodes().find(node => node.type === 'nav' && node.props.ariaLabel === 'Agent 视角').props.onChange(value), changeTab: value => find('tabs').props.onChange(value) };
}

test('KSXC cloud credentials cannot start a desktop conversation (#23920)', async () => {
  const agent = { ...local, spec: { ...local.spec, runtime: { type: 'ksxc', authMode: 'environment' } } };
  const ui = harness(agent, async () => ({ localAgent: agent, deployments: [], cloudStatus: 'not-linked' }));
  await ui.settle();
  const chat = ui.nodes().find(node => node.props['aria-label'] === '对话 · 本地 Agent');
  assert.equal(chat.props.disabled, true);
  assert.ok(ui.text('此 KSXC 认证仅支持云端对话，请发布后切换到云端 Agent。'));
});

test('the cloud action bar keeps only conversation and deletion (#23859/#23623)', async () => {
  const base = cloud(targetA);
  const managed = { ...base, source: 'agentengine-managed-runtime', managedRuntime: true,
    spec: { runtime: { type: 'dsh-native' } } };
  const show = async (cloudAgent, detail = {}, props = {}) => {
    const ui = harness(cloudAgent, async () => ({ cloudAgent, cloudStatus: 'available', deployments: [], ...detail }), props);
    await ui.settle();
    return ui;
  };

  const ui = await show(managed, {}, { onDeleteManaged: async () => {} });
  ui.changeView('cloud');
  await ui.settle();
  assert.ok(ui.button('对话 · 云端 Agent'));
  assert.ok(ui.nodes().some(node => node.type === 'button' && node.children.includes('删除')), 'delete targets the cloud instance');
  assert.equal(ui.button('云端会话'), undefined, 'the dedicated session shortcut is gone (#23859)');
  assert.equal(ui.button('Pod 日志'), undefined, 'the header Pod log shortcut is gone (#23621/#23859)');
  assert.equal(ui.button('编辑'), undefined);
  assert.equal(ui.button('发布至云端'), undefined);
  // Deletion is unavailable without a handler or in the missing-draft view.
  assert.equal((await show(managed)).nodes().some(node => node.type === 'button' && node.children.includes('删除')), false);
  assert.equal((await show(managed, { stale: true })).button('对话 · 云端 Agent').props.disabled, true);
});

test('the local publication tab offers a single publish action that opens draft review', async () => {
  const ui = harness(local, async () => ({ localAgent: local, deployments: [], cloudStatus: 'not-linked' }),
    { initialTab: 'delivery' }, { preparePublication() {}, publishAgent() {}, agentPublications: async () => ({ items: [], total: 0 }) });
  await ui.settle();
  const nodes = ui.nodes();
  assert.ok(nodes.some(node => node.props['aria-label'] === '发布阶段'));
  const publish = nodes.filter(node => node.type === 'button' && node.children.includes('发布至云端'));
  assert.equal(publish.length, 1);
  assert.ok(!publish[0].props.disabled);
  publish[0].props.onClick();
  await ui.settle();
  const review = ui.nodes().find(node => node.type?.name === 'PublishConfirm');
  assert.equal(review.props.agentId, localId);
  assert.equal(review.props.revision, local.metadata.revision);
});

test('a recovered Studio draft can publish anew only after its own deployment is deleted (#24405)', async () => {
  const source = { deploymentId: targetB.id, cloudAgentId: targetB.cloudAgentId, cloudVersionId: 'v1', buildId: targetB.buildId };
  const draft = { ...local, metadata: { ...local.metadata, restoreSource: source } };
  const retired = { ...targetB, state: 'DELETED' };
  const backend = { preparePublication() {}, publishAgent() {}, agentPublications() {} };
  for (const [receipt, status] of [[retired, 'not-linked'], [null, 'not-linked'], [{ ...retired, cloudAgentId: targetA.cloudAgentId }, 'not-linked'],
    [{ ...retired, id: targetA.id }, 'not-linked'], [retired, 'unknown']]) {
    const ui = harness(draft, async () => ({ localAgent: draft, deployments: receipt ? [receipt] : [], cloudStatus: status }), {}, backend);
    await ui.settle();
    ui.button('发布至云端').props.onClick();
    await ui.settle();
    const review = ui.nodes().find(node => node.type?.name === 'PublishConfirm');
    if (receipt === retired && status === 'not-linked') {
      assert.ok(review);
      assert.equal(review.props.initialTarget, null);
      assert.equal(review.props.sourceCloudAgentId, undefined);
      assert.deepEqual(review.props.targets, []);
    } else {
      assert.equal(review, undefined);
      assert.ok(ui.text('当前无法确认原部署目标，请核对账号、区域和部署记录后再发布。'));
    }
  }
});

test('workbench binds publication of a restored draft to its verified remote ID without a local receipt', async () => {
  const cloudAgent = { ...cloud(targetA), managedRuntime: true };
  const restoreSource = { kind: 'cloud-declaration', cloudAgentId: targetA.cloudAgentId, cloudVersionId: 'v-observed' };
  const draft = { ...local, metadata: { ...local.metadata, restoreSource } };
  const backend = { preparePublication() {}, publishAgent() {}, agentPublications() {} };
  for (const remote of [cloudAgent, { ...cloud(targetB), managedRuntime: true }, null]) {
    const ui = harness(draft, async () => ({ localAgent: draft, cloudAgent: remote,
      deployments: [], cloudStatus: remote ? 'available' : 'unknown' }), {}, backend);
    await ui.settle();
    ui.button('发布至云端').props.onClick();
    await ui.settle();
    const review = ui.nodes().find(node => node.type?.name === 'PublishConfirm');
    if (remote === cloudAgent) {
      assert.equal(review.props.initialTarget, null);
      assert.equal(review.props.sourceCloudAgentId, targetA.cloudAgentId);
    } else {
      assert.equal(review, undefined);
      assert.ok(ui.text('当前无法确认原部署目标，请核对账号、区域和部署记录后再发布。'));
    }
  }
});

test('an unpublished-change hint sits under the view switch and follows the real local state (#23857)', async () => {
  // Edited local draft beside a published target: warn hint.
  const edited = { ...local, metadata: { ...local.metadata, revision: 4 } };
  const changedUi = harness(edited, async () => ({ localAgent: edited, deployments: [targetB], selectedDeploymentId: targetB.id, frozenAgent: null, cloudAgent: cloud(targetB), cloudStatus: 'available', warnings: [] }));
  await changedUi.settle();
  assert.ok(changedUi.text('本地有未发布变更'));
  // Once the draft is published, the hint clears.
  const currentUi = harness(local, async () => ({ localAgent: local, deployments: [targetB], selectedDeploymentId: targetB.id, frozenAgent: null, cloudAgent: cloud(targetB), cloudStatus: 'available', warnings: [] }));
  await currentUi.settle();
  assert.equal(currentUi.text('本地有未发布变更'), false);
  // Unknown cloud state never masquerades as unpublished changes.
  const failing = { ...targetB, state: 'FAILED' };
  const unknownUi = harness(local, async () => ({ localAgent: local, deployments: [failing], selectedDeploymentId: failing.id, frozenAgent: null, cloudAgent: null, cloudStatus: 'unknown', warnings: [] }));
  await unknownUi.settle();
  assert.ok(unknownUi.text('本地发布状态未知'));
  assert.equal(unknownUi.text('本地有未发布变更'), false);
});

test('a stale READY receipt for a deleted cloud instance still opens publication review', async () => {
  // The instance was deleted outside the deployment flow (managed-delete or
  // console), so the receipt stays READY until the publication preview retires
  // it. The workbench must not dead-end before that preview runs.
  const stale = { id: 'dep_stale', agentId: localId, cloudAgentId: 'ar-cloud-gone', environment: 'online',
    region: 'cn-beijing-6', revision: 2, buildId: 'build_previous', state: 'READY', deploymentType: 'ManagedRuntime' };
  const ui = harness({ ...local, deployment: { id: 'dep_stale' } },
    async () => ({ localAgent: local, deployments: [stale], selectedDeploymentId: 'dep_stale',
      frozenAgent: null, cloudAgent: null, cloudStatus: 'unknown',
      warnings: [{ code: 'CLOUD_AGENT_UNAVAILABLE', message: '云端 Agent 状态暂不可读取' }] }),
    {}, { preparePublication() {}, publishAgent() {}, agentPublications: async () => ({ items: [], total: 0 }) });
  await ui.settle();
  assert.ok(ui.text('云端状态未知'));
  const publish = ui.button('发布至云端');
  assert.ok(publish);
  assert.equal(publish.props.disabled, false);
  publish.props.onClick();
  await ui.settle();
  const review = ui.nodes().find(node => node.type?.name === 'PublishConfirm');
  assert.equal(review.props.initialTarget, 'dep_stale');
  assert.equal(review.props.revision, local.metadata.revision);
});

test('republishing in place follows the new receipt instead of reloading the deleted instance (#23497)', async () => {
  const deleted = { ...targetA, state: 'DELETED' };
  const requests = [];
  const ui = harness({ ...local, deployment: { id: deleted.id } }, async query => {
    requests.push(query.deploymentId);
    return query.deploymentId === targetB.id
      ? { localAgent: local, deployments: [targetB, deleted], selectedDeploymentId: targetB.id, cloudAgent: cloud(targetB), cloudStatus: 'available' }
      : { localAgent: local, deployments: [deleted], selectedDeploymentId: deleted.id, cloudStatus: 'not-linked' };
  }, {}, { preparePublication() {}, publishAgent() {}, agentPublications: async () => ({
    items: [{ id: 'op-new', state: 'succeeded', deploymentId: targetB.id }], total: 1,
  }) });
  await ui.settle();
  ui.button('发布至云端').props.onClick();
  await ui.settle();
  ui.nodes().find(node => node.type?.name === 'PublishConfirm').props.onStarted('op-new');
  await ui.settle();
  ui.nodes().find(node => node.type?.name === 'PublicationPanel').props.onComplete('op-new', targetB.id);
  await ui.settle();
  assert.deepEqual(requests, [deleted.id, targetB.id]);
  assert.ok(ui.text('本地已发布'));
  assert.ok(ui.text('云端已发布'));
});

test('retry an unbound failed create, but never create over an uncertain result (#23851)', async () => {
  for (const state of ['FAILED', 'CREATE_UNKNOWN']) {
    const failed = { ...targetA, state, cloudAgentId: null };
    const ui = harness(local, async () => ({ localAgent: local, deployments: [failed],
      selectedDeploymentId: null, cloudStatus: state === 'FAILED' ? 'not-linked' : 'unknown' }),
    {}, { preparePublication() {}, publishAgent() {}, agentPublications() {} });
    await ui.settle();
    ui.button('发布至云端').props.onClick();
    await ui.settle();
    const review = ui.nodes().find(node => node.type?.name === 'PublishConfirm');
    if (state === 'FAILED') {
      assert.ok(ui.text('云端发布失败'));
      assert.equal(review.props.initialTarget, null);
    } else assert.equal(review, undefined);
  }
});

test('cloud-only managed runtimes offer draft creation on the cloud detail', async () => {
  for (const runtime of ['dsh-native', 'codex', 'ksxc']) {
    const agent = { ...cloud(targetB), managedRuntime: true, spec: { runtime: { type: runtime } } };
    const detail = { localAgent: null, cloudAgent: agent, cloudStatus: 'available', deployments: [] };
    const ui = harness(agent, async () => detail, { onRestored: () => {} }, {
      previewCloudDraftRestore: async () => ({}), restoreCloudDraft: async () => ({}),
    });
    await ui.settle();
    assert.ok(ui.button('生成本地草稿'), runtime);
  }
});

test('a missing local draft keeps its recovery view accessible without offering local writes or cloud deletion', async () => {
  const agent = { ...cloud(targetB), managedRuntime: true, metadata: { ...cloud(targetB).metadata, local: false } };
  const ui = harness(local, async () => ({ localAgent: null, cloudAgent: agent, cloudStatus: 'available',
    deployments: [targetB], selectedDeploymentId: targetB.id }), { onRestored() {}, onDeleteLocal() {}, onDeleteManaged() {} }, {
    previewCloudDraftRestore: async () => ({}), restoreCloudDraft: async () => ({}),
  });
  await ui.settle();
  const nav = () => ui.nodes().find(node => node.props.ariaLabel === 'Agent 视角');
  assert.equal(nav().props.value, 'local');
  assert.equal(ui.find('tabs'), undefined);
  assert.ok(ui.text('抱歉，当前工作区没有本地草稿'));
  assert.ok(ui.text('恢复版本：v-observed（线上）'));
  for (const label of ['对话', '删除', '编辑', '发布至云端']) assert.ok(ui.button(label).props.disabled, label);
  assert.equal(ui.text('删除云端 Agent'), false);
  assert.ok(ui.button('从云端恢复'));
  assert.equal(ui.text('未配置'), false);
  assert.equal(ui.text('未开启'), false);
  ui.changeView('cloud');
  await ui.settle();
  assert.equal(nav().props.value, 'cloud');
  assert.ok(ui.find('tabs'));
  ui.changeView('local');
  await ui.settle();
  assert.equal(nav().props.value, 'local');
  assert.ok(ui.button('从云端恢复'));
});

test('a verified Web update allows cloud chat without claiming the local build is live (#24406)', async () => {
  const target = { ...targetB, name: cloud(targetB).metadata.name, runtime: 'codex', deploymentType: 'ManagedRuntime', platformVersionId: 'v1',
    versions: [{ id: 'initial', platformVersionId: 'v1' }] };
  const remote = { ...cloud(target), managedRuntime: true, source: 'agentengine-managed-runtime',
    deployment: { observedVersionId: 'web-v2', state: 'RUNNING', available: true } };
  const show = async (agent, selected = target) => {
    const ui = harness(local, async () => ({ localAgent: local, cloudAgent: agent, frozenAgent: frozen,
      deployments: [selected], selectedDeploymentId: selected.id, cloudStatus: 'available' }));
    await ui.settle();
    ui.changeView('cloud');
    await ui.settle();
    return ui;
  };
  const ui = await show(remote);
  assert.ok(ui.text('本地有未发布变更'));
  assert.ok(ui.text('当前云端定义 · 只读'));
  const chat = ui.button('对话 · 云端 Agent');
  assert.equal(chat.props.disabled, false);
  await chat.props.onClick();
  assert.deepEqual(ui.calls.bound, [target.cloudAgentId]);
  for (const agent of [{ ...remote, managedRuntime: false },
    { ...remote, metadata: { ...remote.metadata, id: targetA.cloudAgentId } },
    { ...remote, metadata: { ...remote.metadata, status: 'UPDATING' } },
    { ...remote, deployment: { ...remote.deployment, available: false } }]) {
    assert.equal((await show(agent)).button('对话 · 云端 Agent').props.disabled, true);
  }
  const renamed = { ...remote, metadata: { ...remote.metadata, name: 'Renamed in Web' } };
  assert.equal((await show(renamed)).button('对话 · 云端 Agent').props.disabled, false);
  const renameOnly = { ...renamed, deployment: { ...renamed.deployment, observedVersionId: 'v1' } };
  const stale = { ...target, state: 'ACTION_REQUIRED', failure: { code: 'DEPLOYMENT_PROVENANCE_MISMATCH' } };
  assert.equal((await show(renameOnly, stale)).button('对话 · 云端 Agent').props.disabled, false);
  assert.equal((await show(renameOnly, { ...stale, failure: null })).button('对话 · 云端 Agent').props.disabled, true);
  const delayed = { ...stale, platformVersionId: undefined, versions: [] };
  assert.equal((await show(renamed, delayed)).button('对话 · 云端 Agent').props.disabled, false);
  const known = { ...target, versions: [...target.versions, { id: 'prior', platformVersionId: 'web-v2' }] };
  assert.equal((await show(remote, known)).button('对话 · 云端 Agent').props.disabled, true);
  assert.equal((await show(renamed, known)).button('对话 · 云端 Agent').props.disabled, true);
  const pending = { ...target, rollout: { status: 'UNKNOWN' } };
  assert.equal((await show(remote, pending)).button('对话 · 云端 Agent').props.disabled, true);
});

test('a READY deployment watches platform updates and stops showing stale build details after rollback', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const target = { ...targetB, deploymentType: 'ManagedRuntime', platformVersionId: 'v1', versionId: 'local-v2',
    versions: [{ id: 'local-v2', platformVersionId: 'v2' }] };
  const agent = { ...cloud(target), managedRuntime: true, metadata: { ...cloud(target).metadata, status: 'UPDATING', local: false },
    deployment: { observedVersionId: 'v2' }, spec: { model: 'kscc', memory: { enabled: true } } };
  let reads = 0;
  const ui = harness(local, async () => {
    reads++;
    return { localAgent: local, cloudAgent: structuredClone(agent), frozenAgent: frozen,
      deployments: [target], selectedDeploymentId: target.id, cloudStatus: 'available' };
  }, {}, { refreshDeployment: () => assert.fail('no pending receipt') });
  await ui.settle();
  assert.ok(ui.text('云端发布中'));
  agent.metadata.status = 'RUNNING';
  t.mock.timers.tick(5000);
  await new Promise(resolve => setImmediate(resolve));
  await ui.settle();
  assert.equal(reads, 2);
  assert.ok(ui.text('本地已发布'));
  assert.equal(ui.button('部署到云端').props.disabled, true);
  ui.changeView('cloud');
  await ui.settle();
  assert.ok(ui.text('部署版本 r3 · 只读'));
  agent.deployment.observedVersionId = 'v1';
  ui.nodes().find(n => n.props['aria-label'] === '刷新 Agent 详情').props.onClick();
  await ui.settle();
  assert.ok(ui.text('本地有未发布变更'));
  assert.ok(ui.text('当前云端定义 · 只读'));
  assert.ok(ui.text('kscc'));
  assert.ok(ui.text('已开启'));
  assert.equal(ui.button('对话 · 云端 Agent').props.disabled, true);
  ui.changeView('local');
  await ui.settle();
  assert.equal(ui.button('部署到云端').props.disabled, false);
});

async function submittedRollback(t, state) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let reads = 0;
  const ui = harness(cloud(targetB), async () => {
    reads++;
    const restored = state.verified;
    const target = { ...targetB, deploymentType: 'ManagedRuntime', revision: restored ? 2 : 3,
      versionId: restored ? 'initial' : 'second',
      versions: [{ id: 'initial', platformVersionId: 'v1' }, { id: 'second', platformVersionId: 'v2' }] };
    return { localAgent: local, publicationFailed: state.priorFailure,
      cloudAgent: { ...cloud(target), deployment: { observedVersionId: state.observed, failedVersionId: state.failed } },
      deployments: [target], selectedDeploymentId: target.id, cloudStatus: 'available',
      frozenAgent: { metadata: { id: localId, revision: target.revision }, spec: { runtime: { type: 'codex' } } } };
  }, {}, { refreshDeployment: () => assert.fail('no pending local rollout'),
    listCloudAgentVersions: async () => ({ Page: 1, PageSize: 10, TotalCount: 0, Versions: [] }) });
  await ui.settle();
  ui.changeTab('versions');
  await ui.settle();
  ui.nodes().find(node => node.props.ariaLabel === '版本管理').props.onChange('definition');
  await ui.settle();
  ui.nodes().find(node => node.type?.name === 'CloudAgentVersions').props.onCloudRollback({
    agentId: targetB.cloudAgentId, targetVersionId: 'v1',
  });
  await ui.settle();
  ui.changeTab('overview');
  await ui.settle();
  const poll = async () => {
    t.mock.timers.tick(5000);
    await new Promise(resolve => setImmediate(resolve));
    await ui.settle();
  };
  return { ui, poll, reads: () => reads };
}

test('platform rollback waits for the target even when the instance already says RUNNING', async t => {
  const state = { observed: 'v2', priorFailure: true };
  const { ui, poll, reads } = await submittedRollback(t, state);
  for (const version of ['v2', null, 'v1']) {
    state.observed = version;
    await poll();
    assert.ok(ui.text('云端发布中'));
    assert.equal(ui.text('部署版本 r3 · 只读'), false);
    assert.equal(ui.button('对话 · 云端 Agent').props.disabled, true);
  }
  state.verified = true;
  await poll();
  assert.ok(ui.text('部署版本 r2 · 只读'));
  assert.equal(ui.button('对话 · 云端 Agent').props.disabled, false);
  const settled = reads();
  await poll();
  assert.equal(reads(), settled);
});

test('only failure of the requested rollback version stops following a still-running instance', async t => {
  const state = { observed: 'v2' };
  const { ui, poll, reads } = await submittedRollback(t, state);
  state.observed = null;
  state.failed = 'older-failure';
  await poll();
  assert.ok(ui.text('云端发布中'));
  state.failed = 'v1';
  await poll();
  assert.equal(ui.text('云端发布中'), false);
  assert.ok(ui.text('云端回滚失败，请检查目标版本的实例状态和启动日志。'));
  const settled = reads();
  await poll();
  assert.equal(reads(), settled);
});

test('the header Pod log shortcut is gone while the cloud-run log view stays reachable (#23621/#23859)', async () => {
  const agent = { ...cloud(targetB), managedRuntime: true };
  const ui = harness(local, async () => ({ localAgent: local, cloudAgent: agent, cloudStatus: 'available', deployments: [] }), {},
    { runtimeLogs: async () => ({ agentId: agent.metadata.id, instance: '', instances: [], lines: [] }) });
  await ui.settle();
  assert.equal(ui.button('Pod 日志'), undefined, 'no Pod log shortcut in the local view');
  ui.changeView('cloud');
  await ui.settle();
  assert.equal(ui.button('Pod 日志'), undefined, 'no Pod log shortcut in the cloud view either');
  // Other log entries remain available: the cloud-run tab still lists Pod logs.
  ui.changeTab('cloud-run');
  await ui.settle();
  const runNav = ui.nodes().find(node => node.type === 'nav' && node.props.ariaLabel === '云端运行记录来源');
  assert.ok(runNav, 'cloud run sources include the log view');
  runNav.props.onChange('logs');
  await ui.settle();
  assert.equal(ui.nodes().find(node => node.type?.name === 'AgentPodLogs')?.props.agentId, agent.metadata.id);
});

test('cloud workbench reconciles a managed rollback after leaving the deployment records', async () => {
  let target = { ...targetB, deploymentType: 'ManagedRuntime', state: 'UPDATING' };
  const refreshed = [];
  let finish;
  const ui = harness(local, async () => ({
    localAgent: local, cloudAgent: cloud(target), cloudStatus: 'available', selectedDeploymentId: target.id, deployments: [target],
  }), {}, { refreshDeployment: id => new Promise(resolve => {
    refreshed.push(id);
    finish = () => { target = { ...target, state: 'READY' }; resolve(target); };
  }) });
  await ui.settle();
  ui.changeView('cloud');
  await ui.settle();
  assert.deepEqual(refreshed, [target.id]);
  assert.equal(ui.button('对话 · 云端 Agent').props.disabled, true);
  finish();
  await new Promise(resolve => setImmediate(resolve));
  await ui.settle();
  assert.equal(ui.button('对话 · 云端 Agent').props.disabled, false);
});

test('the workbench follows the first deployment to readiness without manually reopening details', async () => {
  let target = { ...targetA, deploymentType: 'ManagedRuntime', state: 'PROVISIONING' };
  const refreshed = [];
  const ui = harness(local, async () => ({
    localAgent: local, cloudAgent: cloud(target), cloudStatus: 'available', selectedDeploymentId: target.id, deployments: [target],
  }), {}, { refreshDeployment: async id => {
    refreshed.push(id);
    target = { ...target, state: 'READY' };
    return target;
  } });
  await ui.settle();
  ui.changeView('cloud');
  await new Promise(resolve => setImmediate(resolve));
  await ui.settle();
  assert.deepEqual(refreshed, [target.id]);
  assert.ok(ui.text('云端已发布'));
});

test('stock DSH keeps draft editing and offers no preset-bound conversations', async () => {
  const host = { agentPresetsUnavailable: true };
  const draft = harness(local, async () => ({ localAgent: local, deployments: [], cloudStatus: 'not-linked' }), {}, {}, host);
  await draft.settle();
  assert.equal(draft.button('对话'), undefined);
  draft.button('编辑').props.onClick();
  assert.deepEqual(draft.calls.edited, [localId]);
  const managed = { ...cloud(targetA), source: 'agentengine-managed-runtime', managedRuntime: true,
    spec: { runtime: { type: 'dsh-native' } } };
  const remote = harness(managed, async () => ({ cloudAgent: managed, cloudStatus: 'available', deployments: [] }), {}, {}, host);
  await remote.settle();
  remote.changeView('cloud');
  await remote.settle();
  assert.equal(remote.button('对话 · 云端 Agent'), undefined);
  assert.equal(remote.button('云端会话'), undefined, 'the dedicated session shortcut is gone (#23859)');
});

test('cloud run tabs stay above the content when switching to the session directory', async () => {
  const agent = { ...cloud(targetA), managedRuntime: true };
  const ui = harness(agent, async () => ({ cloudAgent: agent, cloudStatus: 'available', deployments: [] }),
    { onOpenObservedSession() {} },
    { cloudAgentTraces() {}, cloudAgentTrace() {}, cloudAgentSessions() {}, runtimeLogs() {} });
  await ui.settle();
  ui.changeTab('cloud-run');
  await ui.settle();
  const tabs = () => ui.nodes().find(node => node.props.className === 'ak-workbench-run').children[0];
  assert.deepEqual(tabs().props.items.map(item => item.label), ['观测', '云端会话', '本机留存凭据', 'Pod 日志']);
  for (const value of ['sessions', 'receipts', 'logs', 'traces']) {
    tabs().props.onChange(value);
    await ui.settle();
    assert.equal(tabs().type, 'nav');
    assert.equal(tabs().props.value, value);
  }
});

test('local workbench routes draft editing, chat, deployment and observation through the same Agent', async () => {
  const ui = harness(local, async () => ({ localAgent: local, deployments: [], cloudStatus: 'not-linked' }));
  await ui.settle();
  assert.deepEqual(ui.find('tabs').props.items.map(item => item.label), ['定义', '发布', '本地运行']);
  assert.ok(ui.text('本地草稿文本'));
  // A custom avatar outranks the default portrait in the detail header (#23854).
  assert.ok(ui.nodes().some(node => node.type === 'img' && node.props.src === local.avatarUrl));
  ui.button('编辑').props.onClick();
  assert.deepEqual(ui.calls.edited, [localId]);
  await ui.button('对话').props.onClick();
  assert.deepEqual(ui.calls.bound, [localId]);
  ui.button('部署到云端').props.onClick();
  await ui.settle();
  const { onBuildCompleted, onBuildRetry, onViewDeployment, ...delivery } = ui.find('delivery').props;
  assert.equal(typeof onBuildCompleted, 'function');
  assert.equal(typeof onBuildRetry, 'function');
  assert.equal(typeof onViewDeployment, 'function');
  assert.deepEqual(delivery, { embedded: true, mode: 'delivery', focus: {
    tab: 'delivery', agentId: localId, section: 'deploy', buildId: 'build_current', deploymentId: undefined,
    guided: { id: delivery.focus.guided.id, revision: 3 },
  } });
  ui.changeTab('local-run');
  await ui.settle();
  assert.deepEqual(ui.find('observability').props, { embedded: true, focus: {
    tab: 'observability', agentId: localId, section: 'observe', source: 'local',
  } });
  const runs = () => ui.nodes().find(node => node.props.className === 'ak-workbench-run').children[0];
  assert.equal(runs().props.ariaLabel, '本地运行功能');
  assert.deepEqual(runs().props.items.map(item => item.label), ['观测', '评测']);
  runs().props.onChange('evaluation');
  await ui.settle();
  assert.equal(ui.find('evaluation').props.agentId, localId);
  ui.changeView('cloud');
  await ui.settle();
  assert.ok(ui.find('tabs').props.items.some(item => item.id === 'automation' && item.label === '自动化'));
  ui.changeTab('automation');
  await ui.settle();
  assert.ok(ui.text('暂无关联的云端 Agent'));
});

test('deployment environment, region and Agent ID are shown separately with distinct environment labels', async () => {
  const ui = harness(local, async ({ deploymentId }) => {
    const target = deploymentId === targetB.id ? targetB : targetA;
    return { localAgent: local, deployments: [targetA, targetB], selectedDeploymentId: target.id, cloudAgent: cloud(target), cloudStatus: 'available' };
  });
  await ui.settle();
  const facts = () => ui.nodes().filter(node => node.type === 'dd').flatMap(node => node.children);
  assert.ok(facts().includes('预发环境'));
  assert.ok(facts().includes('cn-beijing'));
  assert.ok(facts().includes(targetA.cloudAgentId));
  const picker = () => ui.selector('选择云端部署目标');
  assert.deepEqual(picker().children.slice(1).map(option => option.children[0]), [
    '预发环境 · cn-beijing · ar-cloud-a', '线上环境 · cn-shanghai · ar-cloud-b',
  ]);
  picker().props.onChange({ target: { value: targetB.id } });
  await ui.settle();
  assert.ok(facts().includes('线上环境'));
  assert.ok(facts().includes('cn-shanghai'));
  assert.ok(facts().includes(targetB.cloudAgentId));
});

test('publication entry starts a build only for the current unbuilt revision', async () => {
  const unbuilt = { ...local, builds: local.builds.slice(0, 2) };
  const ui = harness(unbuilt, async () => ({ localAgent: unbuilt, deployments: [], cloudStatus: 'not-linked' }));
  await ui.settle();
  ui.changeTab('delivery');
  await ui.settle();
  assert.equal(ui.find('delivery').props.focus.startBuild, undefined);
  ui.changeTab('define');
  await ui.settle();
  ui.button('构建并部署').props.onClick();
  await ui.settle();
  const { agentId, section, startBuild, buildId } = ui.find('delivery').props.focus;
  assert.equal(agentId, localId);
  assert.equal(section, 'build');
  assert.equal(buildId, undefined);
  assert.equal(startBuild.revision, 3);
  assert.match(startBuild.idempotencyKey, /^studio-build-[\da-f-]{36}$/);
  ui.find('delivery').props.onBuildRetry({ agentId, revision: 3, idempotencyKey: 'retried-build' });
  ui.changeTab('define');
  await ui.settle();
  ui.changeTab('delivery');
  await ui.settle();
  assert.equal(ui.find('delivery').props.focus.startBuild.idempotencyKey, 'retried-build');
  ui.find('delivery').props.onBuildCompleted({ agentId, revision: 3, buildId: 'build_exact' });
  ui.changeTab('define');
  await ui.settle();
  ui.changeTab('delivery');
  await ui.settle();
  assert.equal(ui.find('delivery').props.focus.buildId, 'build_exact');
  assert.equal(ui.find('delivery').props.focus.startBuild, undefined);
});

test('an existing target needs explicit selection and acknowledgement, and the guided build keeps that target across tabs', async () => {
  const unbuilt = { ...local, builds: local.builds.slice(0, 2) };
  const ui = harness(unbuilt, async () => ({ localAgent: unbuilt, deployments: [targetA, targetB], cloudStatus: 'selection-required' }));
  await ui.settle();
  ui.button('构建并部署').props.onClick();
  await ui.settle();
  assert.equal(ui.find('dialog').props.title, '核对云端交付');
  assert.equal(ui.selector('交付目标').props.value, '');
  assert.ok(ui.button('开始交付').props.disabled);
  assert.equal(ui.find('delivery'), undefined);
  ui.selector('交付目标').props.onChange({ target: { value: targetB.id } });
  await ui.settle();
  assert.ok(ui.button('开始交付').props.disabled);
  ui.nodes().find(node => node.type === 'input' && node.props.type === 'checkbox').props.onChange({ target: { checked: true } });
  await ui.settle();
  assert.equal(ui.button('开始交付').props.disabled, false);
  ui.button('开始交付').props.onClick();
  await ui.settle();
  const focus = ui.find('delivery').props.focus;
  assert.equal(focus.deploymentId, targetB.id);
  assert.deepEqual(focus.startBuild, { revision: 3, idempotencyKey: `studio-build-${focus.guided.id}` });
  ui.changeTab('define');
  await ui.settle();
  ui.button('继续交付').props.onClick();
  await ui.settle();
  assert.deepEqual(ui.find('delivery').props.focus, focus);
});

test('save and deploy starts the exact saved revision after reading it from the Host', async () => {
  const saved = { ...local, builds: [], metadata: { ...local.metadata, revision: 4 } };
  const request = { agentId: localId, revision: 4 };
  const consumed = [];
  const ui = harness(local, async () => ({ localAgent: saved, deployments: [], cloudStatus: 'not-linked' }), {
    deliveryAfterSave: request, onDeliveryAfterSaveConsumed: value => consumed.push(value),
  });
  await ui.settle();
  assert.deepEqual(consumed, [request]);
  assert.equal(ui.find('delivery').props.focus.startBuild.revision, 4);
});

test('a cached definition renders while actions wait for the live workbench read', async () => {
  const requests = [];
  let finish;
  const available = { localAgent: local, deployments: [], cloudStatus: 'not-linked' };
  const ui = harness(local, async input => {
    requests.push(input);
    return input.preferCached ? { ...available, cached: true } : new Promise(resolve => { finish = resolve; });
  });
  await ui.settle();
  assert.deepEqual(requests, [{ agentId: localId, preferCached: true }, { agentId: localId, recoverSnapshot: true }]);
  assert.ok(ui.text('本地草稿文本'));
  assert.ok(ui.text('正在刷新 Agent 详情…'));
  await ui.button('对话').props.onClick();
  assert.deepEqual(ui.calls.bound, []);
  assert.equal(ui.button('对话').props.disabled, true);
  assert.equal(ui.button('构建并部署').props.disabled, true);
  ui.changeTab('delivery');
  await ui.settle();
  assert.equal(ui.find('delivery'), undefined);

  const latest = { ...local, metadata: { ...local.metadata, revision: 4 }, builds: [] };
  finish({ ...available, localAgent: latest });
  await new Promise(resolve => setImmediate(resolve));
  await ui.settle();
  assert.ok(ui.find('delivery'));
  assert.equal(ui.text('正在刷新 Agent 详情…'), false);
  assert.equal(ui.button('构建并部署').props.disabled, false);
  await ui.button('对话').props.onClick();
  assert.deepEqual(ui.calls.bound, [localId]);
});

test('switching cloud targets suppresses the previous target and focuses the exact revalidated cloud ID', async () => {
  const reads = [];
  let finishSecond;
  const onBack = () => {};
  const ui = harness({ ...cloud(targetA), deployment: { id: targetA.id } }, (input, signal) => {
    reads.push({ input, signal });
    if (input.deploymentId === targetB.id) return new Promise(resolve => { finishSecond = resolve; });
    return Promise.resolve({ localAgent: local, deployments: [targetA, targetB], selectedDeploymentId: targetA.id, cloudAgent: cloud(targetA), frozenAgent: frozen, cloudStatus: 'available' });
  }, { onBack }, { listCloudAgentVersions: async (agentId, page) => ({
    AgentId: agentId, Page: page, PageSize: 10, TotalCount: 2,
    Versions: [{ VersionId: 'v-observed', VersionName: '当前版本', Status: 'current' },
      { VersionId: 'v-previous', VersionName: '历史版本', Status: 'historical', CanRollback: true }],
  }) });
  await ui.settle();
  assert.equal(ui.selector('选择云端部署目标').props.value, targetA.id);
  assert.ok(ui.text('冻结版本文本'));
  assert.equal(ui.text('本地草稿文本'), false);
  assert.equal(ui.button('编辑草稿'), undefined);
  ui.changeTab('automation');
  await ui.settle();
  assert.deepEqual(ui.find('automation').props.agent, cloud(targetA));
  assert.equal(ui.find('automation').props.embedded, true);
  assert.equal(ui.find('automation').props.onBack, onBack);

  ui.selector('选择云端部署目标').props.onChange({ target: { value: targetB.id } });
  await ui.settle();
  assert.deepEqual(reads.map(row => row.input), [
    { agentId: targetA.cloudAgentId, deploymentId: targetA.id, preferCached: true },
    { agentId: localId, deploymentId: targetB.id },
  ]);
  assert.equal(reads[0].signal.aborted, true);
  assert.equal(ui.button('对话 · 云端 Agent').props.disabled, true);
  assert.equal(ui.find('automation'), undefined);
  assert.equal(ui.text('冻结版本文本'), false);
  finishSecond({ localAgent: local, deployments: [targetA, targetB], selectedDeploymentId: targetB.id, cloudAgent: cloud(targetB), cloudStatus: 'available' });
  await ui.settle();
  assert.deepEqual(ui.find('tabs').props.items.map(item => item.label), ['概览', '版本管理', '云端运行', '自动化']);
  assert.deepEqual(ui.find('automation').props.agent, cloud(targetB));
  await ui.find('automation').props.onNewChat('Check the API');
  assert.deepEqual(ui.calls.bound.pop(), { agentId: targetB.cloudAgentId, prompt: 'Check the API' });
  await ui.button('对话 · 云端 Agent').props.onClick();
  assert.deepEqual(ui.calls.bound, [targetB.cloudAgentId]);
  ui.changeTab('cloud-run');
  await ui.settle();
  assert.deepEqual(ui.find('observability').props.focus,
    { tab: 'observability', agentId: targetB.cloudAgentId, section: 'observe', source: 'cloud' });
  ui.changeTab('versions');
  await ui.settle();
  const versions = ui.nodes().find(node => node.props.ariaLabel === '版本管理');
  assert.deepEqual(versions.props.items.map(item => item.label), ['发布记录', '版本信息']);
  assert.equal(versions.props.value, 'history');
  assert.equal(ui.find('delivery'), undefined);
  versions.props.onChange('definition');
  await ui.settle();
  await new Promise(resolve => setImmediate(resolve));
  await ui.settle();
  assert.ok(ui.text('版本信息'));
  assert.ok(ui.nodes().some(node => node.type?.name === 'CloudAgentVersions'));
  assert.equal(ui.text('当前云端定义'), false);
  assert.equal(ui.find('delivery'), undefined);
});

test('ambiguous or unknown cloud state does not imply publication or enable cloud observations', async () => {
  const ui = harness(local, async input => input.deploymentId
    ? { localAgent: local, deployments: [targetA, targetB], selectedDeploymentId: targetA.id, frozenAgent: frozen, cloudStatus: 'unknown' }
    : { localAgent: local, deployments: [targetA, targetB], selectedDeploymentId: null, cloudStatus: 'selection-required' });
  await ui.settle();
  ui.changeView('cloud');
  await ui.settle();
  assert.equal(ui.selector('选择云端部署目标').props.value, '');
  assert.ok(ui.text('选择部署目标'));
  assert.equal(ui.button('对话 · 云端 Agent').props.disabled, true);
  ui.selector('选择云端部署目标').props.onChange({ target: { value: targetA.id } });
  await ui.settle();
  assert.ok(ui.text('云端状态未知'));
  assert.ok(ui.text('未知'));
  assert.ok(ui.text('部署回执状态'));
  assert.ok(ui.text('PROVISIONING'));
  assert.equal(ui.text('实例状态'), false);
  assert.equal(ui.text('冻结版本文本'), false);
  assert.equal(ui.text('已发布'), false);
  assert.equal(ui.text('未发布'), false);
  ui.changeTab('cloud-run');
  await ui.settle();
  assert.equal(ui.find('observability'), undefined);
});

test('a cloud publish in progress disables the publish action for an imported draft', async () => {
  const cloudAgent = { ...cloud(targetA), managedRuntime: true, metadata: { ...cloud(targetA).metadata, status: 'UPDATING' } };
  const restoreSource = { kind: 'cloud-declaration', cloudAgentId: targetA.cloudAgentId, cloudVersionId: 'v-observed' };
  const draft = { ...local, metadata: { ...local.metadata, restoreSource } };
  const ui = harness(draft, async () => ({ localAgent: draft, cloudAgent, deployments: [], cloudStatus: 'available' }), {},
    { preparePublication() {}, publishAgent() {}, agentPublications: async () => ({ items: [], total: 0 }) });
  await ui.settle();
  assert.equal(ui.button('发布至云端').props.disabled, true);
});

test('local and frozen cloud definitions resolve MCP names in binding order across catalog pages (#24084)', async () => {
  const calls = [];
  const bindings = [{ resourceId: 'mcp-local-42' }, { resourceId: 'uuid-cloud', catalog: 'custom-mcp', credentialRef: 'private-ref' }];
  const agent = { ...local, spec: { ...local.spec, bindings: { mcpServers: bindings } } };
  const published = { ...frozen, spec: { ...frozen.spec, bindings: { mcpServers: ['uuid-cloud', { id: 'mcp-local-42' }] } } };
  const ui = harness(agent, async () => ({ localAgent: agent, deployments: [targetA], selectedDeploymentId: targetA.id,
    cloudAgent: cloud(targetA), frozenAgent: published, cloudStatus: 'available' }), {}, {
    resources: async query => {
      calls.push(query);
      return query.cursor ? { items: [{ resourceId: 'mcp-local-42', name: '本地文档' }] }
        : { items: [{ resourceId: 'uuid-cloud', name: '客户服务' }], nextCursor: 'second' };
    },
  });
  await ui.settle();
  await new Promise(resolve => setImmediate(resolve));
  await ui.settle();
  assert.ok(ui.text('本地文档、客户服务'));
  const query = { kind: 'mcp', catalog: 'custom-mcp', limit: 200 };
  assert.deepEqual(calls, [query, { ...query, cursor: 'second' }]);
  ui.changeView('cloud');
  await ui.settle();
  await new Promise(resolve => setImmediate(resolve));
  await ui.settle();
  assert.ok(ui.text('客户服务、本地文档'));
  assert.equal(ui.nodes().some(node => node.children.some(child => typeof child === 'string' && /mcp-local-42|uuid-cloud|private-ref/.test(child))), false);
  assert.equal(bindings[1].credentialRef, 'private-ref');
  assert.equal(bindings[1].name, undefined);
});

test('local and published skill names follow their own bindings, including paginated catalog entries (#24269)', async () => {
  const id = 'skill-catalog-0123456789abcdef01234567';
  const skills = [{ resourceId: id }, 'skill-other'];
  const agent = { ...local, spec: { ...local.spec, bindings: { skills } } };
  const published = { ...frozen, spec: { ...frozen.spec, bindings: { skills: ['skill-other', { id }] } } };
  const ui = harness(agent, async () => ({ localAgent: agent, deployments: [targetA], selectedDeploymentId: targetA.id,
    cloudAgent: cloud(targetA), frozenAgent: published, cloudStatus: 'available' }), {}, {
    resources: async query => query.kind !== 'skill' ? { items: [] } : query.cursor
      ? { items: [{ resourceId: id, name: 'check-contract', displayName: '合同审核' }] }
      : { items: [{ resourceId: 'skill-other', name: '报告生成' }], nextCursor: 'more' },
  });
  for (const view of ['local', 'cloud']) {
    if (view === 'cloud') ui.changeView(view);
    await ui.settle();
    await new Promise(resolve => setImmediate(resolve));
    await ui.settle();
    assert.ok(ui.text(view === 'local' ? '合同审核、报告生成' : '报告生成、合同审核'));
    assert.equal(ui.nodes().some(node => node.children.some(child => typeof child === 'string' && child.includes(id))), false);
  }
  assert.deepEqual(skills, [{ resourceId: id }, 'skill-other']);
});

test('unavailable skill catalogs preserve saved names without exposing IDs or stale responses (#24269)', async () => {
  let resolveDraft;
  const agent = { ...local, spec: { ...local.spec, bindings: { skills: ['draft-only'] } } };
  const live = { ...cloud(targetA), spec: { bindings: { skills: [{ resourceId: 'known', name: '已存技能' }, { id: 'gone', name: 'gone' }] } } };
  const ui = harness(agent, async () => ({ localAgent: agent, cloudAgent: live, cloudStatus: 'available', deployments: [] }), {}, {
    resources: async query => {
      if (query.kind !== 'skill') return { items: [] };
      if (!resolveDraft) return new Promise(resolve => { resolveDraft = resolve; });
      throw Error('private-error');
    },
  });
  await ui.settle();
  assert.ok(ui.text('正在加载技能名称…'));
  ui.changeView('cloud');
  await ui.settle();
  resolveDraft({ items: [{ resourceId: 'gone', name: '过期名称' }] });
  await new Promise(resolve => setImmediate(resolve));
  await ui.settle();
  assert.ok(ui.text('已存技能、技能名称暂不可用'));
});

test('MCP lookup never displays stale results, raw IDs or errors on the live cloud overview (#24084)', async () => {
  let resolveDraft;
  const agent = { ...local, spec: { ...local.spec, bindings: { mcpServers: ['draft-only'] } } };
  const live = { ...cloud(targetA), spec: { bindings: { mcpServers: [{ resourceId: 'live', name: '已存名称' }, { id: 'gone', name: 'gone' }] } } };
  const ui = harness(agent, async () => ({ localAgent: agent, cloudAgent: live, cloudStatus: 'available', deployments: [] }), {}, {
    resources: async () => {
      if (!resolveDraft) return new Promise(resolve => { resolveDraft = resolve; });
      throw new Error('private-catalog-error');
    },
  });
  await ui.settle();
  assert.equal(ui.text('draft-only'), false);
  ui.changeView('cloud');
  await ui.settle();
  resolveDraft({ items: [{ resourceId: 'live', name: '过期名称' }] });
  await new Promise(resolve => setImmediate(resolve));
  await ui.settle();
  assert.ok(ui.text('已存名称、服务名称暂不可用'));
  assert.equal(ui.text('private-catalog-error'), false);
});

test('no extra MCP catalog read for an agent without bindings (#24084)', async () => {
  let reads = 0;
  const ui = harness(local, async () => ({ localAgent: local, cloudStatus: 'not-linked', deployments: [] }), {},
    { resources: async () => { reads++; return { items: [] }; } });
  await ui.settle();
  assert.equal(reads, 0);
});
