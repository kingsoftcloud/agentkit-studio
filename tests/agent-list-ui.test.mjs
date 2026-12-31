import test from 'node:test';
import assert from 'node:assert/strict';
import { consumeAgentDetail, requestAgentDetail } from '../src/client/state/agent-detail-intent.mjs';
import { createAgentPages } from '../src/client/pages/agents.mjs';
import { agentPublicationStatus } from '../src/agent-workbench-status.mjs';

const local = { metadata: { id: 'ar-local-0123456789abcdef', name: '工单助手', local: true, revision: 3, updatedAt: '2026-11-30T10:00:00Z' }, spec: { runtime: { type: 'codex' } }, avatarUrl: 'data:image/png;base64,iVBORw0KGgo=' };
const cloud = { metadata: { id: 'ar-cloud-id', name: '云端工单助手', updatedAt: '2026-11-30T11:00:00Z', status: 'RUNNING' } };
const linked = { agent: local, localAgent: local, cloudAgent: cloud,
  deployments: ['dep_a', 'dep_b'].map(id => ({ id, state: 'READY', revision: 3 })), presence: 'linked', cloudStatus: 'selection-required' };
const cloudOnly = { agent: cloud, localAgent: null, cloudAgent: cloud, deployments: [], presence: 'cloud-only', cloudStatus: 'available' };
const result = (items, total = items.length) => ({ items, total, warnings: [] });
const listRequest = overrides => ({ source: 'all', filter: 'all', publication: 'all', sort: 'updated-desc', page: 1, pageSize: 20, query: '', includeAvatars: false, ...overrides });
const h = (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity).filter(item => item !== null && item !== undefined && item !== false) });
const walk = node => node && typeof node === 'object' ? [node, ...node.children.flatMap(walk), ...walk(node.props.anchor), ...walk(node.props.action)] : [];

function harness(agentWorkbenchList, props = {}, page = 'AgentsPage', { actions = {}, remote = {} } = {}) {
  const state = [], effects = [], pending = [];
  const listeners = new Map();
  const requests = [];
  let cursor = 0, dirty = true, tree;
  const useState = initial => {
    const index = cursor++;
    if (!(index in state)) state[index] = initial;
    return [state[index], update => { state[index] = typeof update === 'function' ? update(state[index]) : update; dirty = true; }];
  };
  const useEffect = (effect, deps) => {
    const index = cursor++;
    const previous = effects[index];
    if (!previous || deps.some((value, position) => !Object.is(value, previous.deps[position]))) {
      pending.push(() => { previous?.cleanup?.(); effects[index] = { deps, cleanup: effect() }; });
    }
  };
  const window = {
    addEventListener: (event, listener) => listeners.set(event, listener),
    removeEventListener: event => listeners.delete(event),
    dispatchEvent: event => listeners.get(event.type)?.(event),
  };
  const pages = createAgentPages({
    ui: { React: { Fragment: 'fragment', createElement: h, useState, useEffect, useRef: initial => useState({ current: initial })[0] }, Menu: 'menu', MenuItemButton: 'menuitem', EmptyState: 'empty', RUNTIME_LABELS: {}, AgentEditPage: 'agent-edit' },
    window, hostRemote: { agentWorkbenchList: (input, signal) => { requests.push({ input, signal }); return agentWorkbenchList(input); }, ...remote }, actions,
  });
  async function settle() {
    await Promise.resolve();
    while (dirty) {
      dirty = false;
      cursor = 0;
      tree = pages[page](props);
      pending.splice(0).forEach(effect => effect());
      await Promise.resolve();
    }
  }
  const nodes = () => walk(tree);
  const button = text => nodes().find(node => node.type === 'button' && node.children.includes(text));
  const label = text => nodes().find(node => node.props['aria-label'] === text);
  return { settle, requests, nodes, button, label, listeners, window };
}

test('workspace returns to the same Agent and delivers only the confirmed edit intent', async () => {
  const ui = harness(async () => result([linked]), {}, 'AgentWorkspace');
  const workbench = () => ui.nodes().find(node => Object.hasOwn(node.props, 'deliveryAfterSave')).props;
  await ui.settle();
  ui.nodes().find(node => typeof node.props.onOpen === 'function').props.onOpen(local);
  await ui.settle();
  assert.equal(workbench().deliveryAfterSave, null);
  workbench().onEdit(local.metadata.id);
  await ui.settle();
  ui.nodes().find(node => node.type === 'agent-edit').props.onSavedForDelivery({ id: local.metadata.id, revision: 4 });
  await ui.settle();
  assert.equal(ui.nodes()[0].props['data-agent-workspace-view'], 'detail');
  assert.equal(workbench().initialAgent, local);
  assert.equal(workbench().refreshKey, 1);
  assert.deepEqual(workbench().deliveryAfterSave, { agentId: local.metadata.id, revision: 4 });
  workbench().onDeliveryAfterSaveConsumed(workbench().deliveryAfterSave);
  await ui.settle();
  assert.equal(workbench().deliveryAfterSave, null);
  workbench().onEdit(local.metadata.id);
  await ui.settle();
  ui.nodes().find(node => node.type === 'agent-edit').props.onSaved({ id: local.metadata.id, revision: 5 });
  await ui.settle();
  assert.equal(workbench().deliveryAfterSave, null);
  assert.equal(workbench().refreshKey, 2);
});

test('a cloud trace opens as a separate workspace page and returns to the same mounted workbench', async () => {
  const ui = harness(async () => result([cloudOnly]), {}, 'AgentWorkspace');
  const workbench = () => ui.nodes().find(node => Object.hasOwn(node.props, 'deliveryAfterSave'));
  const parentOf = node => ui.nodes().find(parent => parent.children.includes(node));
  await ui.settle();
  ui.nodes().find(node => typeof node.props.onOpen === 'function').props.onOpen(cloud);
  await ui.settle();
  const initialWorkbench = workbench();
  const selected = { agentId: cloud.metadata.id, agentName: cloud.metadata.name, trace: { TraceId: 'trace-2', SessionId: 'session-2' } };
  workbench().props.onOpenTrace(selected);
  await ui.settle();
  const workspace = ui.nodes()[0];
  assert.equal(workspace.props['data-agent-workspace-view'], 'cloud-trace');
  assert.equal(parentOf(workbench()).props.hidden, true);
  assert.equal(workbench().props.visible, false);
  assert.equal(workbench().props.key, initialWorkbench.props.key);
  const detail = ui.nodes().find(node => node.props.trace === selected.trace);
  assert.equal(detail.props.agentId, selected.agentId);
  assert.equal(detail.props.agentName, selected.agentName);
  assert.ok(!walk(parentOf(workbench())).includes(detail));
  detail.props.onBack();
  await ui.settle();
  assert.equal(ui.nodes()[0].props['data-agent-workspace-view'], 'detail');
  assert.equal(parentOf(workbench()).props.hidden, false);
  assert.equal(workbench().props.visible, true);
  assert.equal(workbench().props.initialAgent, cloud);
  assert.equal(workbench().props.key, initialWorkbench.props.key);
  assert.equal(ui.nodes().some(node => node.props.trace === selected.trace), false);
});

test('the Agent workspace returns to the same workbench after opening its cloud session', async () => {
  const ui = harness(async () => result([cloudOnly]), {}, 'AgentWorkspace');
  await ui.settle();
  ui.nodes().find(node => typeof node.props.onOpen === 'function').props.onOpen(cloud);
  await ui.settle();

  const target = { id: cloud.metadata.id, name: cloud.metadata.name };
  ui.nodes().find(node => node.props.onOpenCloudSession).props.onOpenCloudSession(target);
  await ui.settle();
  const session = ui.nodes().find(node => node.props.agent === target);
  assert.equal(ui.nodes()[0].props['data-agent-workspace-view'], 'cloud-session');
  session.props.onBack();
  await ui.settle();
  assert.equal(ui.nodes()[0].props['data-agent-workspace-view'], 'detail');
  assert.equal(ui.nodes().find(node => node.props.onOpenCloudSession).props.initialAgent, cloud);
});

test('the directory opens only the configured native DEV session from the toolbar', async () => {
  const target = { id: cloud.metadata.id, sessionId: 'session-dev' };
  const opened = [];
  const show = async value => {
    const ui = harness(async () => result([]), { onOpenNativeDsh: item => opened.push(item) }, 'AgentsPage',
      { remote: { nativeDshTarget: async () => ({ target: value }) } });
    await ui.settle();
    return ui.button('打开 DEV 原生 DSH 会话');
  };
  assert.equal(await show(null), undefined);
  assert.equal(await show({ id: target.id }), undefined);
  (await show(target)).props.onClick();
  assert.deepEqual(opened, [target]);
});

test('the Agent directory opens the representative row and keeps its identity text-only', async () => {
  const opened = [];
  const ui = harness(async () => result([linked, cloudOnly]), { onOpen: item => opened.push(item) });
  await ui.settle();
  assert.deepEqual(ui.requests.map(row => row.input), [listRequest()]);
  assert.deepEqual(ui.nodes().filter(node => node.type === 'th').map(node => node.children[0].children[0]),
    ['Agent 名称 / ID', '状态', '负责人', '最近更新时间', '操作']);
  assert.equal(ui.nodes().filter(node => node.props['data-studio-agent-card']).length, 2);
  assert.equal(ui.nodes().some(node => node.type === 'img' && node.props.src === local.avatarUrl), false);
  assert.ok(ui.nodes().some(node => node.type === 'time' && node.props.dateTime === '2026-11-30T11:00:00.000Z'));
  const localRow = walk(ui.nodes().find(node => node.props['data-studio-agent-row'] === local.metadata.id));
  const localCurrent = localRow.find(node => node.children.includes('已发布') && node.children.some(child => child?.children?.includes('本地')));
  assert.equal(localCurrent?.props['data-tone'], 'ok');
  assert.equal(ui.nodes().filter(node => node.props['data-studio-agent-cloud-status'] && node.children.includes('已发布')).length, 2);
  const localButton = ui.nodes().find(node => node.props['data-studio-agent-card'] === local.metadata.id);
  let stopped = false;
  localButton.props.onClick({ stopPropagation() { stopped = true; } });
  assert.equal(stopped, true);
  const cloudRow = ui.nodes().find(node => node.props['data-studio-agent-row'] === cloud.metadata.id);
  cloudRow.props.onClick();
  assert.deepEqual(opened, [local, cloud]);
  assert.equal(ui.nodes().some(node => node.children.includes('删除') || node.children.includes('管理部署')), false);
});

test('owner cells show the cloud creator for linked and cloud-only rows, and only known draft owners locally', async () => {
  const withCreator = { ...cloud, metadata: { ...cloud.metadata, ownerName: '云端创建人' } };
  const draft = { ...local, metadata: { ...local.metadata, ownerName: '本地作者' } };
  const ui = harness(async () => result([
    { ...linked, agent: draft, localAgent: draft, cloudAgent: withCreator },
    { ...cloudOnly, agent: withCreator, cloudAgent: withCreator },
    { agent: draft, localAgent: draft, presence: 'local-only', deployments: [] },
    { agent: local, localAgent: local, presence: 'local-only', deployments: [] },
  ]));
  await ui.settle();
  assert.deepEqual(ui.nodes().filter(node => node.props.className === 'ak-agent-owner').map(node => node.children.at(-1)),
    ['云端创建人', '云端创建人', '本地作者', '— —']);
});

test('unified listing applies search and scope in the Host before paging; emptiness can be cleared', async () => {
  const ui = harness(async input => input.query ? result([]) : result([linked], 28));
  await ui.settle();
  ui.label('Agent 下一页').props.onClick();
  await ui.settle();
  assert.deepEqual(ui.requests.at(-1).input, listRequest({ page: 2 }));
  ui.button('已关联云端').props.onClick();
  await ui.settle();
  assert.deepEqual(ui.requests.at(-1).input, listRequest({ filter: 'linked' }));
  ui.label('筛选云端发布状态').props.onClick();
  await ui.settle();
  const statusChoice = () => ui.nodes().find(n => n.type === 'label' && n.children.includes('已发布')).children[0];
  statusChoice().props.onChange();
  await ui.settle();
  ui.button('取消').props.onClick();
  await ui.settle();
  assert.equal(ui.requests.at(-1).input.publication, 'all');
  ui.label('筛选云端发布状态').props.onClick();
  await ui.settle();
  statusChoice().props.onChange();
  await ui.settle();
  ui.button('确定').props.onClick();
  await ui.settle();
  ui.label('按最近更新时间排序').props.onClick();
  await ui.settle();
  assert.deepEqual(ui.requests.at(-1).input, listRequest({ filter: 'linked', publication: 'published', sort: 'updated-asc' }));
  ui.label('搜索 Agent').props.onChange({ target: { value: '无结果' } });
  await ui.settle();
  assert.equal(ui.requests.at(-1).input.query, '无结果');
  assert.ok(ui.nodes().some(node => node.props.title === '没有匹配的 Agent'));
  ui.button('清除搜索和筛选').props.onClick();
  await ui.settle();
  assert.deepEqual(ui.requests.at(-1).input, listRequest({ sort: 'updated-asc' }));
});

test('an unavailable cloud list still lets users clear an empty local search', async () => {
  const ui = harness(async ({ query }) => ({ ...result(query ? [] : [linked]), warnings: ['云端暂不可读'] }));
  await ui.settle();
  ui.label('搜索 Agent').props.onChange({ target: { value: '无结果' } });
  await ui.settle();
  assert.ok(ui.nodes().some(node => node.props.role === 'status' && node.children.includes('云端暂不可读')));
  ui.button('清除搜索和筛选').props.onClick();
  await ui.settle();
  assert.equal(ui.requests.at(-1).input.query, '');
});

test('refresh failure keeps the last rows while marking cloud state unknown', async () => {
  let failed = false;
  const ui = harness(async () => {
    if (failed) throw new Error('网络不可用');
    return result([linked]);
  });
  await ui.settle();
  failed = true;
  ui.label('刷新 Agent').props.onClick();
  await ui.settle();
  assert.ok(ui.nodes().some(node => node.props['data-studio-agent-card'] === local.metadata.id));
  assert.ok(ui.nodes().some(node => node.props['data-studio-agent-cloud-status'] === 'unknown' && node.children.includes('状态未知')));
  assert.ok(ui.nodes().find(node => node.props.role === 'alert').children.some(text => text.includes('网络不可用')));
  assert.equal(ui.nodes().some(node => node.props.title === '还没有 Agent'), false);
});

test('the new menu opens the three creation modes and keeps runtime targets separate', async () => {
  const actions = [];
  const ui = harness(async () => result([]), { onSmartCreate: () => actions.push('smart'), onManualCreate: () => actions.push('manual'), onOpenTemplates: () => actions.push('templates'), onOpenRuntime: () => actions.push('runtime') });
  await ui.settle();
  assert.ok(ui.nodes().some(node => node.props.title === '还没有 Agent'));
  const menu = () => ui.nodes().find(node => node.type === 'menu');
  const items = () => ui.nodes().filter(node => node.type === 'menuitem');
  assert.equal(ui.button('新建').props['data-variant'], 'primary');
  const modes = ['智能新建', '手动新建', '从专家模板创建'];
  ui.button('新建').props.onMouseEnter();
  await ui.settle();
  assert.equal(menu().props.open, true);
  menu().props.onClose();
  await ui.settle();
  assert.equal(menu().props.open, false);
  assert.deepEqual(items().map(item => item.children[0]), modes);
  for (const label of modes) {
    ui.button('新建').props.onClick();
    await ui.settle();
    assert.equal(menu().props.open, true);
    items().find(item => item.children.includes(label)).props.onSelect();
    await ui.settle();
    assert.equal(menu().props.open, false);
  }
  ui.button('运行目标').props.onClick();
  assert.deepEqual(actions, ['smart', 'manual', 'templates', 'runtime']);
});

test('first load retains column headings and differentiates request failure from an empty directory', async () => {
  let fail;
  const ui = harness(() => new Promise((_, reject) => { fail = reject; }));
  await ui.settle();
  assert.equal(ui.nodes().filter(node => node.type === 'th').length, 5);
  assert.equal(ui.nodes().filter(node => node.props.className === 'ak-agent-skeleton').length, 15);
  fail(new Error('Host 不可达'));
  await ui.settle();
  assert.ok(ui.nodes().some(node => node.props.title === 'Agent 列表读取失败'));
  assert.equal(ui.nodes().some(node => node.props.title === '还没有 Agent'), false);
});

test('a READY receipt does not stop following a cloud update or allow publishing an unchanged draft', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let status = 'UPDATING';
  const receipt = { ...linked.deployments[0], deploymentType: 'ManagedRuntime', platformVersionId: 'v2' };
  const ui = harness(async () => result([{ ...linked, cloudStatus: 'linked', deployments: [receipt], cloudAgent: {
    ...cloud, managedRuntime: true, metadata: { ...cloud.metadata, status }, deployment: { observedVersionId: 'v2' },
  } }]), { onPublish() {} }, 'AgentsPage', { remote: { refreshDeployment: () => assert.fail('no pending receipt') } });
  await ui.settle();
  assert.equal(ui.button('发布云端'), undefined, 'list column no longer offers publication (#23853)');
  status = 'RUNNING';
  t.mock.timers.tick(5000);
  await ui.settle();
  assert.equal(ui.requests.length, 2);
  assert.ok(ui.nodes().some(node => node.children.includes('已发布')));
  assert.equal(ui.button('发布云端'), undefined);
  t.mock.timers.tick(10000);
  await ui.settle();
  assert.equal(ui.requests.length, 2);
});

test('an unconfirmed cloud catalog keeps a matching local READY publication current', async () => {
  const receipt = { ...linked.deployments[0], deploymentType: 'ManagedRuntime', platformVersionId: 'v2' };
  const ui = harness(async () => result([{ ...linked, cloudAgent: null, cloudStatus: 'unknown', deployments: [receipt] }]));
  await ui.settle();
  const row = ui.nodes().find(node => node.props['data-studio-agent-row'] === local.metadata.id);
  assert.match(JSON.stringify(row), /状态未知/);
  assert.match(JSON.stringify(row), /已发布/);
});

test('row actions operate on the selected draft and never invoke a mutation on an unrelated cloud row', async () => {
  const edited = [], deleted = [];
  const ui = harness(async () => result([linked, cloudOnly]), {
    onEdit: agent => edited.push(agent), onPublish: agent => assert.fail('list must not offer publication (#23853)'),
    onDelete: async (row, allowCloud, onConfirmed) => { deleted.push([row, allowCloud]); onConfirmed(); },
  });
  await ui.settle();
  for (const label of ['编辑', '删除']) {
    assert.equal(ui.nodes().filter(node => node.type === 'button' && node.children.includes(label)).length, 1);
    ui.button(label).props.onClick({ stopPropagation() {} });
  }
  await ui.settle();
  assert.equal(ui.button('发布云端'), undefined);
  assert.deepEqual(edited, [local]);
  assert.deepEqual(deleted, [[linked, true]]);
});


test('recent Agent opens its own workbench on mount and on subsequent selections', async () => {
  const ui = harness(async () => result([linked]), {}, 'AgentWorkspace');
  const detail = () => ui.nodes().find(node => Object.hasOwn(node.props, 'deliveryAfterSave')).props;
  requestAgentDetail(local, ui.window);
  await ui.settle();
  assert.equal(ui.nodes()[0].props['data-agent-workspace-view'], 'detail');
  assert.equal(detail().initialAgent, local);
  assert.equal(detail().publishOnOpen, false);
  assert.equal(consumeAgentDetail(ui.window), undefined);
  detail().onBack();
  await ui.settle();
  assert.equal(ui.nodes()[0].props['data-agent-workspace-view'], 'list');
  requestAgentDetail(cloudOnly.agent, ui.window);
  await ui.settle();
  assert.equal(detail().initialAgent, cloudOnly.agent);
  assert.equal(consumeAgentDetail(ui.window), undefined);
});

test('opening detail skips the hidden directory query until the list is visible', async () => {
  const props = { visible: false };
  const ui = harness(async () => result([linked]), props);
  await ui.settle();
  assert.equal(ui.requests.length, 0);
});

test('deleting from a linked row uses the chosen deployment and preserves the other scopes', async () => {
  const targets = ['one', 'two'].map(id => ({ id: 'dep-' + id, cloudAgentId: 'ar-' + id, state: 'READY', deploymentType: 'ManagedRuntime' }));
  const row = { agent: local, localAgent: local, deployments: targets };
  const calls = [], confirmed = [], prompts = [];
  let selection = false;
  const view = harness(async () => result([row]), {}, 'AgentWorkspace', {
    actions: { confirm: async options => { prompts.push(options); return selection; } },
    remote: { deleteLocalAgent: async id => calls.push(['local', id]), deleteManagedAgent: async id => calls.push(['agent', id]),
      removeDeployment: async id => { calls.push(['deployment', id]); return { state: 'DELETING' }; } },
  });
  await view.settle();
  const remove = view.nodes().find(node => typeof node.props.onOpen === 'function').props.onDelete;
  assert.equal(await remove(row, true, scope => confirmed.push(scope)), false);
  assert.deepEqual(prompts[0].choices.map(choice => choice.value), ['local','dep-one','dep-two']);
  assert.deepEqual(calls, []);
  selection = 'dep-two';
  await remove(row, true, scope => confirmed.push(scope));
  assert.deepEqual(confirmed, ['cloud']);
  assert.deepEqual(calls, [['deployment','dep-two']]);
});

test('a sidebar 「智能体」 selection returns detail and drill-downs to the list, forms keep their guard (#23919)', async () => {
  const ui = harness(async () => result([cloudOnly]), {}, 'AgentWorkspace');
  const { registerPanelNavigation } = await import('../src/client/dsh/panel-navigation.mjs');
  const document = new EventTarget();
  Object.assign(ui.window, { document, CustomEvent });
  let close;
  const ctx = { effect: install => { close = install(); }, layout: { panelInfo: { getSnapshot: () => ({ activePanelId: 'studio-agents' }) } } };
  registerPanelNavigation(ctx, { window: ui.window });
  const click = (label = '智能体') => {
    const button = {
      closest: selector => selector === 'nav' ? {} : null,
      getAttribute: key => key === 'aria-label' ? label : 'page',
      querySelector: () => null,
    };
    const event = new Event('click');
    Object.defineProperty(event, 'target', { value: { closest: () => button } });
    document.dispatchEvent(event);
  };
  const workspaceView = () => ui.nodes()[0].props['data-agent-workspace-view'];
  await ui.settle();
  ui.nodes().find(node => typeof node.props.onOpen === 'function').props.onOpen(cloud);
  await ui.settle();
  assert.equal(workspaceView(), 'detail');
  click('资源库');
  await ui.settle();
  assert.equal(workspaceView(), 'detail');
  click();
  await ui.settle();
  assert.equal(workspaceView(), 'list', 'the sidebar re-selection returns the detail to the list');
  assert.equal(ui.nodes().find(node => typeof node.props.onOpen === 'function').props.visible, true,
    'the list stays mounted with its own filters');

  ui.nodes().find(node => typeof node.props.onOpen === 'function').props.onOpen(cloud);
  await ui.settle();
  const workbench = ui.nodes().find(node => Object.hasOwn(node.props, 'deliveryAfterSave')).props;
  workbench.onOpenTrace({ agentId: cloud.metadata.id, agentName: cloud.metadata.name, trace: { TraceId: 't-1', SessionId: 's-1' } });
  await ui.settle();
  assert.equal(workspaceView(), 'cloud-trace', 'a deep drill-down is active');
  click();
  await ui.settle();
  assert.equal(workspaceView(), 'list', 'the sidebar re-selection also leaves a deep drill-down');

  ui.nodes().find(node => typeof node.props.onOpen === 'function').props.onOpen(cloud);
  await ui.settle();
  ui.nodes().find(node => Object.hasOwn(node.props, 'deliveryAfterSave')).props.onEdit(cloud.metadata.id);
  await ui.settle();
  assert.equal(workspaceView(), 'edit');
  click();
  await ui.settle();
  assert.equal(workspaceView(), 'edit', 'an open edit form keeps its unsaved-change protection');
  close();
});

test('publication failures surface as 发布失败 for first publish and failed updates (#23851)', async () => {
  const firstFailure = { deployments: [{ state: 'FAILED' }], cloudStatus: 'unknown' };
  const updateFailure = { deployments: [{ state: 'ACTION_REQUIRED', rollout: { status: 'FAILED' }, revision: 2 }],
    cloudAgent: { metadata: { id: 'ar-cloud-one', status: 'RUNNING' }, deployment: { state: 'RUNNING', available: true } } };
  const uncertain = { deployments: [{ state: 'UPDATE_UNKNOWN', rollout: { status: 'UNKNOWN' } }], cloudStatus: 'unknown' };
  assert.equal(agentPublicationStatus(firstFailure), 'failed', 'a failed first publish is findable by the 发布失败 filter');
  assert.equal(agentPublicationStatus(updateFailure), 'failed', 'a failed update is reported while the old version still serves');
  assert.equal(agentPublicationStatus(uncertain), 'unknown', 'an uncertain apply keeps 状态未知');
  const serving = { deployments: [{ state: 'READY', revision: 2 }], cloudStatus: 'unknown' };
  assert.equal(agentPublicationStatus(serving), 'unknown', 'a plain READY receipt without a failed rollout is unchanged');
});
