import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentWorkbenchPage } from '../src/client/pages/agent-workbench.mjs';

const localId = 'ar-local-0123456789abcdef';
const local = {
  metadata: { id: localId, local: true, name: '工单助手', revision: 3 },
  spec: { runtime: { type: 'codex' }, instructions: { system: '本地草稿文本' }, bindings: { tools: ['search'] } },
  builds: [
    { id: 'build_failed', revision: 3, status: 'FAILED' },
    { id: 'build_previous', revision: 2, status: 'SUCCEEDED' },
    { id: 'build_current', revision: 3, status: 'SUCCEEDED' },
  ],
};
const targetA = { id: 'dep_a', agentId: localId, cloudAgentId: 'ar-cloud-a', environment: 'pre-online', region: 'cn-beijing', revision: 2, buildId: 'build_previous', state: 'PROVISIONING' };
const targetB = { id: 'dep_b', agentId: localId, cloudAgentId: 'ar-cloud-b', environment: 'online', region: 'cn-shanghai', revision: 3, buildId: 'build_current', state: 'READY' };
const cloud = target => ({ metadata: { id: target.cloudAgentId, name: '云端工单助手', revision: 1, status: 'RUNNING' }, spec: { runtime: { type: 'codex' } } });
const frozen = { metadata: { id: localId, revision: 2 }, spec: { instructions: { system: '冻结版本文本' } } };

function harness(initialAgent, agentWorkbench, extraProps, hostMethods = {}) {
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
    ui: { React: { createElement, useEffect, useMemo: factory => factory(), useRef: value => useState({ current: value })[0], useState }, EmptyState: 'empty', StudioSubnav: 'nav', StudioPageTabs: 'tabs',
      DeliveryPage: 'delivery', ObservabilityPage: 'observability', AutomationPage: 'automation', ResourceDialog: 'dialog', RUNTIME_LABELS: {}, DEPLOYMENT_LABELS: {} },
    window: {}, hostRemote: { agentWorkbench, ...hostMethods },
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
    const content = typeof node.type === 'function' ? [node.type(node.props)] : node.children;
    return [node, ...content.flatMap(walk)];
  };
  const nodes = () => walk(tree);
  const button = text => nodes().find(node => node.type === 'button' && node.children.includes(text));
  const selector = label => nodes().find(node => node.type === 'select' && node.props['aria-label'] === label);
  const text = value => nodes().some(node => node.children.includes(value) || node.props.title === value);
  const find = type => nodes().find(node => node.type === type);
  return { settle, nodes, text, button, selector, calls, find, changeView: value => find('nav').props.onChange(value), changeTab: value => find('tabs').props.onChange(value) };
}

test('local workbench routes draft editing, chat, deployment and observation through the same Agent', async () => {
  const ui = harness(local, async () => ({ localAgent: local, deployments: [], cloudStatus: 'not-linked' }));
  await ui.settle();
  assert.deepEqual(ui.find('tabs').props.items.map(item => item.label), ['定义', '发布', '本地运行', '上下文']);
  assert.ok(ui.text('本地草稿文本'));
  ui.button('编辑草稿').props.onClick();
  assert.deepEqual(ui.calls.edited, [localId]);
  await ui.button('对话 · 本地 Agent').props.onClick();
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

test('a formal delivery keeps the logical publish target and never selects its active instance for update', async () => {
  const stable = { ...targetA, runtime: 'dsh-native', deploymentType: 'ManagedRuntime', state: 'READY' };
  const candidate = { ...targetB, formalReleaseLogicalAgentId: stable.cloudAgentId };
  const publicReads = [];
  const ui = harness(local, async () => ({ localAgent: local, deployments: [stable, candidate], cloudStatus: 'available' }), null, {
    cloudReleaseHistory: async id => { publicReads.push(id); return { agentId: id, environment: stable.environment, routeSubmissionEnabled: true, effectiveReleaseId: 'rel-active' }; },
  });
  await ui.settle();
  ui.button('部署到云端').props.onClick();
  await ui.settle();
  assert.deepEqual(publicReads, [stable.cloudAgentId]);
  assert.equal(ui.selector('交付目标').props.value, stable.id);
  assert.ok(ui.text('我确认部署独立候选实例'));
  ui.nodes().find(node => node.type === 'input' && node.props.type === 'checkbox').props.onChange({ target: { checked: true } });
  await ui.settle();
  ui.button('开始交付').props.onClick();
  await ui.settle();
  const { focus } = ui.find('delivery').props;
  assert.equal(focus.formalReleaseLogicalAgentId, stable.cloudAgentId);
  assert.equal(focus.deploymentId, undefined);
});

test('an unavailable route check does not offer an in-place update to a formal release target', async () => {
  const stable = { ...targetA, runtime: 'dsh-native', deploymentType: 'ManagedRuntime', state: 'READY' };
  let readRelease = async () => { throw new Error('temporary outage'); };
  const ui = harness(local, async () => ({ localAgent: local, deployments: [stable], cloudStatus: 'available' }), null, {
    cloudReleaseHistory: () => readRelease(),
  });
  await ui.settle();
  ui.button('部署到云端').props.onClick();
  await ui.settle();
  const checkbox = () => ui.nodes().find(node => node.type === 'input' && node.props.type === 'checkbox');
  assert.equal(checkbox(), undefined);
  assert.equal(ui.button('开始交付').props.disabled, true);

  readRelease = async () => ({ agentId: stable.cloudAgentId, environment: stable.environment, routeSubmissionEnabled: false,
    effectiveReleaseId: 'rel-active', pendingReleaseId: null });
  ui.button('重新核对发布状态').props.onClick();
  await ui.settle();
  assert.equal(checkbox(), undefined);
  assert.equal(ui.button('开始交付').props.disabled, true);

  readRelease = async () => ({ agentId: stable.cloudAgentId, environment: stable.environment, routeSubmissionEnabled: true,
    effectiveReleaseId: 'rel-active', pendingReleaseId: null });
  ui.button('重新核对发布状态').props.onClick();
  await ui.settle();
  assert.equal(ui.button('开始交付').props.disabled, true);
  checkbox().props.onChange({ target: { checked: true } });
  await ui.settle();
  ui.button('开始交付').props.onClick();
  await ui.settle();
  assert.equal(ui.find('delivery').props.focus.formalReleaseLogicalAgentId, stable.cloudAgentId);
  assert.equal(ui.find('delivery').props.focus.deploymentId, undefined);
});

test('an older endpoint without release history keeps the checked in-place update path', async () => {
  const target = { ...targetA, runtime: 'dsh-native', deploymentType: 'ManagedRuntime', state: 'READY' };
  const ui = harness(local, async () => ({ localAgent: local, deployments: [target], cloudStatus: 'available' }), null, {
    cloudReleaseHistory: async () => { throw Object.assign(new Error('Missing Action'), { code: 'CLOUD_RELEASE_HISTORY_UNSUPPORTED' }); },
  });
  await ui.settle();
  ui.button('部署到云端').props.onClick();
  await ui.settle();
  assert.ok(ui.text('我已知晓会更新所选实例'));
  ui.nodes().find(node => node.type === 'input' && node.props.type === 'checkbox').props.onChange({ target: { checked: true } });
  await ui.settle();
  ui.button('开始交付').props.onClick();
  await ui.settle();
  assert.equal(ui.find('delivery').props.focus.deploymentId, target.id);
});

const restoredAgent = { ...local, spec: { ...local.spec, runtime: { type: 'dsh-native' } },
  metadata: { ...local.metadata, restoreSource: { type: 'release', cloudAgentId: targetA.cloudAgentId,
    environment: 'pre-online', releaseId: 'rel-restored', authorityScope: 'a'.repeat(64) } } };
const restoredCloud = { ...cloud(targetA), spec: { runtime: { type: 'dsh-native' } }, managedRuntime: true };
const restoredReleaseTarget = { cloudAgentId: targetA.cloudAgentId, environment: 'pre-online' };
const currentRestoredHistory = { agentId: targetA.cloudAgentId, environment: 'pre-online',
  routeSubmissionEnabled: true, effectiveReleaseId: 'rel-effective', releases: [] };
const emptyAction = (ui, label) => ui.find('empty').props.action.children.find(node => node?.children?.includes(label));

test('the publish tab of a freshly restored draft requires confirmation of its original logical Agent', async () => {
  const workbenchReads = [];
  const releaseReads = [];
  const candidate = { ...targetB, formalReleaseLogicalAgentId: restoredReleaseTarget.cloudAgentId };
  const ui = harness(restoredAgent, async input => {
    workbenchReads.push(input);
    return { localAgent: restoredAgent, cloudAgent: restoredCloud, cloudStatus: 'available', deployments: [], restoredReleaseTarget };
  }, { initialTab: 'delivery' }, {
    cloudReleaseHistory: async id => { releaseReads.push(id); return currentRestoredHistory; },
    previewDeploymentRelease: async () => { throw Error('release must remain an explicit next step'); },
  });
  await ui.settle();
  assert.equal(ui.find('delivery'), undefined);
  assert.deepEqual(releaseReads, []);
  emptyAction(ui, '核对发布目标').props.onClick();
  await ui.settle();
  assert.deepEqual(releaseReads, [restoredReleaseTarget.cloudAgentId]);
  assert.equal(ui.selector('交付目标'), undefined);
  assert.ok(ui.text('原云端 Agent'));
  assert.ok(ui.text(restoredReleaseTarget.cloudAgentId));
  assert.ok(ui.button('开始交付').props.disabled);
  ui.nodes().find(node => node.type === 'input' && node.props.type === 'checkbox').props.onChange({ target: { checked: true } });
  await ui.settle();
  ui.button('开始交付').props.onClick();
  await ui.settle();
  const delivery = ui.find('delivery').props;
  assert.equal(delivery.focus.agentId, localId);
  assert.equal(delivery.focus.formalReleaseLogicalAgentId, restoredReleaseTarget.cloudAgentId);
  assert.equal(delivery.focus.deploymentId, undefined);
  assert.equal(delivery.focus.buildId, 'build_current');
  delivery.onViewRelease(candidate, { releaseId: 'rel-next', logicalAgentId: 'ar-wrong', candidateAgentId: candidate.cloudAgentId });
  await ui.settle();
  assert.deepEqual(workbenchReads, [{ agentId: localId }]);
  delivery.onViewRelease(candidate, {
    releaseId: 'rel-next', logicalAgentId: restoredReleaseTarget.cloudAgentId, candidateAgentId: candidate.cloudAgentId,
  });
  await ui.settle();
  assert.deepEqual(workbenchReads.at(-1), { agentId: restoredReleaseTarget.cloudAgentId });
  assert.equal(ui.nodes().find(node => node.props.ariaLabel === '云端版本管理').props.value, 'releases');
});

test('restored drafts keep their identity when the Host can no longer confirm the original Agent', async () => {
  let available = false;
  const ui = harness(restoredAgent, async () => ({
    localAgent: restoredAgent, cloudStatus: available ? 'available' : 'not-linked', deployments: [],
    ...(available ? { cloudAgent: restoredCloud, restoredReleaseTarget } : {}),
  }), { initialTab: 'delivery' }, { cloudReleaseHistory: async () => currentRestoredHistory });
  await ui.settle();
  assert.equal(ui.find('delivery'), undefined);
  assert.equal(ui.find('empty').props.title, '暂无法核对原云端 Agent');
  assert.equal(ui.find('empty').props.action.children[0], '重新核对');
  assert.equal(ui.button('开始交付'), undefined);
  available = true;
  ui.find('empty').props.action.props.onClick();
  await ui.settle();
  assert.equal(ui.find('delivery'), undefined);
  assert.ok(emptyAction(ui, '核对发布目标'));
});

test('a mismatched scope and an existing pending Release block restored delivery without a fallback', async () => {
  let history = { ...currentRestoredHistory, environment: 'online' };
  const reads = [];
  const ui = harness(restoredAgent, async input => {
    reads.push(input);
    return { localAgent: restoredAgent, cloudAgent: restoredCloud, cloudStatus: 'available', deployments: [], restoredReleaseTarget };
  }, { initialTab: 'delivery' }, { cloudReleaseHistory: async () => history });
  await ui.settle();
  emptyAction(ui, '核对发布目标').props.onClick();
  await ui.settle();
  assert.ok(ui.button('开始交付').props.disabled);
  assert.ok(ui.text('当前无法确认原 Agent 可接收正式发布。请重新核对发布状态。'));
  history = { ...currentRestoredHistory, pendingReleaseId: 'rel-pending' };
  ui.button('重新核对发布状态').props.onClick();
  await ui.settle();
  assert.ok(ui.button('开始交付').props.disabled);
  assert.ok(ui.text('该 Agent 有一条发布等待切流，请先查看发布记录。'));
  assert.equal(ui.find('delivery'), undefined);
  ui.button('查看云端发布记录').props.onClick();
  await ui.settle();
  assert.deepEqual(reads.at(-1), { agentId: restoredReleaseTarget.cloudAgentId });
  assert.equal(ui.nodes().find(node => node.props.ariaLabel === '云端版本管理').props.value, 'releases');
});

test('saving a restored draft reopens the formal route for its exact revision with only candidate receipts', async () => {
  const saved = { ...restoredAgent, builds: [], metadata: { ...restoredAgent.metadata, revision: 4 } };
  const request = { agentId: localId, revision: 4 };
  const candidate = { ...targetB, formalReleaseLogicalAgentId: restoredReleaseTarget.cloudAgentId };
  const consumed = [];
  const ui = harness(restoredAgent, async () => ({
    localAgent: saved, cloudAgent: restoredCloud, cloudStatus: 'available', deployments: [candidate], restoredReleaseTarget,
  }), { deliveryAfterSave: request, onDeliveryAfterSaveConsumed: value => consumed.push(value) },
  { cloudReleaseHistory: async () => currentRestoredHistory });
  await ui.settle();
  assert.deepEqual(consumed, [request]);
  assert.ok(ui.button('开始交付').props.disabled);
  assert.equal(ui.find('delivery'), undefined);
  ui.nodes().find(node => node.type === 'input' && node.props.type === 'checkbox').props.onChange({ target: { checked: true } });
  await ui.settle();
  ui.button('开始交付').props.onClick();
  await ui.settle();
  const { focus } = ui.find('delivery').props;
  assert.equal(focus.formalReleaseLogicalAgentId, restoredReleaseTarget.cloudAgentId);
  assert.equal(focus.deploymentId, undefined);
  assert.equal(focus.startBuild.revision, 4);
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

test('switching cloud targets suppresses the previous target and focuses the exact revalidated cloud ID', async () => {
  const reads = [];
  let finishSecond;
  const ui = harness({ ...cloud(targetA), deployment: { id: targetA.id } }, (input, signal) => {
    reads.push({ input, signal });
    if (input.deploymentId === targetB.id) return new Promise(resolve => { finishSecond = resolve; });
    return Promise.resolve({ localAgent: local, deployments: [targetA, targetB], selectedDeploymentId: targetA.id, cloudAgent: cloud(targetA), frozenAgent: frozen, cloudStatus: 'available' });
  });
  await ui.settle();
  assert.equal(ui.selector('选择云端部署目标').props.value, targetA.id);
  assert.ok(ui.text('冻结版本文本'));
  assert.equal(ui.text('本地草稿文本'), false);
  assert.equal(ui.button('编辑草稿'), undefined);
  ui.changeTab('automation');
  await ui.settle();
  assert.deepEqual(ui.find('automation').props, { key: targetA.cloudAgentId, agent: cloud(targetA), embedded: true });

  ui.selector('选择云端部署目标').props.onChange({ target: { value: targetB.id } });
  await ui.settle();
  assert.deepEqual(reads.map(row => row.input), [
    { agentId: targetA.cloudAgentId, deploymentId: targetA.id },
    { agentId: localId, deploymentId: targetB.id },
  ]);
  assert.equal(reads[0].signal.aborted, true);
  assert.equal(ui.button('对话 · 云端 Agent').props.disabled, true);
  assert.equal(ui.find('automation'), undefined);
  assert.equal(ui.text('冻结版本文本'), false);
  finishSecond({ localAgent: local, deployments: [targetA, targetB], selectedDeploymentId: targetB.id, cloudAgent: cloud(targetB), cloudStatus: 'available' });
  await ui.settle();
  assert.deepEqual(ui.find('tabs').props.items.map(item => item.label), ['概览', '版本管理', '云端运行', '自动化']);
  assert.deepEqual(ui.find('automation').props, { key: targetB.cloudAgentId, agent: cloud(targetB), embedded: true });
  await ui.button('对话 · 云端 Agent').props.onClick();
  assert.deepEqual(ui.calls.bound, [targetB.cloudAgentId]);
  ui.changeTab('cloud-run');
  await ui.settle();
  assert.deepEqual(ui.find('observability').props.focus,
    { tab: 'observability', agentId: targetB.cloudAgentId, section: 'observe', source: 'cloud' });
  ui.changeTab('versions');
  await ui.settle();
  assert.deepEqual(ui.find('delivery').props, { embedded: true, mode: 'deployments', focus: {
    tab: 'delivery', agentId: localId, section: 'deploy', deploymentId: targetB.id, buildId: targetB.buildId,
  } });
  ui.nodes().find(node => node.props.ariaLabel === '云端版本管理').props.onChange('definition');
  await ui.settle();
  assert.ok(ui.text('当前云端定义'));
  assert.equal(ui.find('delivery'), undefined);
});

test('cloud version management exposes business evidence even with no local deployment receipt', async () => {
  const agent = { ...cloud(targetA), managedRuntime: true, spec: { runtime: { type: 'dsh-native' } } };
  const ui = harness(agent, async () => ({ deployments: [], cloudAgent: agent, cloudStatus: 'available' }),
    { initialTab: 'versions' }, { cloudDeploymentVerifications: async () => { throw Error('must wait for explicit open'); } });
  await ui.settle();
  assert.equal(ui.find('delivery'), undefined);
  const empty = ui.nodes().find(node => node.props.title === '暂无可读取的 Studio 部署版本');
  assert.equal(empty.props.action.props.cloudAgentId, targetA.cloudAgentId);
  assert.equal(empty.props.action.props.record, undefined);
});

test('cloud-only version management prioritizes release records and retains deployment and revision views', async () => {
  const agent = { ...cloud(targetA), managedRuntime: true, spec: { runtime: { type: 'dsh-native' } } };
  const ui = harness(agent, async () => ({ deployments: [], cloudAgent: agent, cloudStatus: 'available' }),
    { initialTab: 'versions' }, { cloudReleaseHistory: async () => ({ releases: [] }) });
  await ui.settle();
  const versionSwitch = () => ui.nodes().find(node => node.props.ariaLabel === '云端版本管理');
  assert.deepEqual(versionSwitch().props.items.map(item => item.label), ['发布记录', '部署记录', '版本信息']);
  assert.equal(versionSwitch().props.value, 'releases');
  assert.ok(ui.text('正在读取云端发布记录…'));
  versionSwitch().props.onChange('deployments');
  await ui.settle();
  assert.ok(ui.text('暂无可读取的 Studio 部署版本'));
  versionSwitch().props.onChange('definition');
  await ui.settle();
  assert.ok(ui.text('当前云端定义'));
});

test('rollback from cloud history enters delivery with the exact verified historical Build', async () => {
  const agent = { ...cloud(targetA), managedRuntime: true, spec: { runtime: { type: 'dsh-native' } } };
  const cloudAgentId = agent.metadata.id;
  const row = { id: 'release-historical', buildId: 'build_historical', candidate: { versionId: 'version-historical', manifestSha256: 'a'.repeat(64) } };
  const source = { cloudAgentId, releaseId: row.id, agentId: localId, buildId: row.buildId,
    cloudVersionId: row.candidate.versionId, manifestSha256: row.candidate.manifestSha256, revision: 1 };
  const reads = [];
  let next = null;
  const ui = harness(agent, async () => ({ deployments: [], cloudAgent: agent, cloudStatus: 'available' }),
    { initialTab: 'versions' }, {
      cloudReleaseHistory: async () => ({ releases: [] }),
      previewRollbackSource: async input => {
        reads.push(input);
        if (!next) throw new Error('本机缺少该历史发布的冻结构建。');
        return next;
      },
    });
  await ui.settle();
  const rollback = () => ui.nodes().find(node => node.type?.name === 'CloudReleaseHistory').props.prepareRollback(row);
  await rollback(); await ui.settle();
  assert.ok(ui.text('本机缺少该历史发布的冻结构建。'));
  assert.equal(ui.find('delivery'), undefined);
  next = { ...source, buildId: 'another-build' };
  await rollback(); await ui.settle();
  assert.ok(ui.text('所选历史发布与冻结构建不一致，请重新核对回滚来源。'));
  assert.equal(ui.find('delivery'), undefined);
  next = source;
  await rollback(); await ui.settle();
  const { embedded, mode, focus } = ui.find('delivery').props;
  assert.equal(embedded, true);
  assert.equal(mode, 'delivery');
  assert.deepEqual(focus, { tab: 'delivery', agentId: localId, section: 'deploy', buildId: row.buildId, guided: { id: focus.guided.id, revision: 1 },
    formalReleaseLogicalAgentId: cloudAgentId, rollbackToReleaseId: row.id });
  assert.deepEqual(reads, Array(3).fill({ cloudAgentId, releaseId: row.id }));
  ui.button('返回发布记录').props.onClick(); await ui.settle();
  assert.equal(ui.find('delivery'), undefined);
});

test('a cloud-only DSH Agent can discover a release restore when switched to the local draft view', async () => {
  const agent = { ...cloud(targetA), managedRuntime: true, spec: { runtime: { type: 'dsh-native' } } };
  const onRestored = () => assert.fail('no restore was requested');
  const ui = harness(agent, async () => ({ deployments: [], cloudAgent: agent, cloudStatus: 'available' }), { onRestored },
    { previewReleaseDraftRestore: async () => null, restoreReleaseDraft: async () => assert.fail('no restore was requested') });
  await ui.settle();
  ui.changeView('local'); await ui.settle();
  const empty = ui.nodes().find(node => node.props.title === '当前工作区没有此 Agent 的本地草稿');
  assert.equal(empty.props.action.children[0].props.sourceType, 'release');
  assert.equal(empty.props.action.children[0].props.cloudAgentId, targetA.cloudAgentId);
});

test('a physical candidate exposes only its logical Agent Release as a restore source', async () => {
  const candidate = { ...targetB, formalReleaseLogicalAgentId: targetA.cloudAgentId };
  const agent = { ...cloud(candidate), managedRuntime: true, spec: { runtime: { type: 'dsh-native' } } };
  const unexpected = async () => assert.fail('unexpected deployment restore');
  const ui = harness(agent, async () => ({ deployments: [candidate], selectedDeploymentId: candidate.id, cloudAgent: agent,
    cloudStatus: 'available' }), { onRestored: unexpected }, {
    previewReleaseDraftRestore: async () => null, restoreReleaseDraft: unexpected,
    previewCloudDraftRestore: unexpected, restoreCloudDraft: unexpected,
  });
  await ui.settle();
  ui.changeView('local');
  await ui.settle();
  const empty = ui.nodes().find(node => node.props.title === '当前工作区没有此 Agent 的本地草稿');
  const restore = empty.props.action.children[0];
  assert.equal(restore.props.sourceType, 'release');
  assert.equal(restore.props.cloudAgentId, targetA.cloudAgentId);
  assert.equal(restore.props.deploymentId, undefined);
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
  assert.ok(ui.text('云端 · 状态未知'));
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
