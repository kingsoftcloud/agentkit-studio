import test from 'node:test';
import assert from 'node:assert/strict';
import { createChannelsPage } from '../src/client/pages/channels.mjs';
import { createDeliveryPages } from '../src/client/pages/delivery.mjs';
import { createCloudSessionStatus } from '../src/client/dsh/cloud-status.mjs';
import { createObservabilityPage } from '../src/client/pages/observability.mjs';
import { createResourceDialog } from '../src/client/components/resource-dialog.mjs';

const h = (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity).filter(item => item !== null && item !== undefined && item !== false) });
const walk = node => node && typeof node === 'object' ? [node, ...(node.children || []).flatMap(walk)] : [];

function createHookRuntime() {
  const slots = [];
  const queued = [];
  let cursor = 0, dirty = false, tree = null;
  const useState = initial => {
    const index = cursor++;
    if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
    return [slots[index], value => {
      const next = typeof value === 'function' ? value(slots[index]) : value;
      if (!Object.is(next, slots[index])) { slots[index] = next; dirty = true; }
    }];
  };
  const useEffect = (effect, deps) => {
    const index = cursor++;
    const previous = slots[index];
    if (!previous || !deps || deps.some((value, i) => !Object.is(value, previous.deps?.[i]))) {
      slots[index] = { deps, cleanup: previous?.cleanup };
      queued.push(() => { slots[index].cleanup?.(); slots[index].cleanup = effect(); });
    }
  };
  const useRef = initial => useState(() => ({ current: initial }))[0];
  const React = { createElement: h, useState, useEffect, useRef, Fragment: 'fragment' };
  const render = (component, props) => {
    cursor = 0; dirty = false; tree = component(props);
    for (const effect of queued.splice(0)) effect();
  };
  const settle = async (component, props) => {
    for (let i = 0; i < 60; i++) {
      if (dirty || i === 0) render(component, props);
      await Promise.resolve();
    }
  };
  return { React, settle, tree: () => tree };
}

test('Agent detail opens observations for exactly the selected source and can clear the focus', async () => {
  const runtime = createHookRuntime();
  const components = ['OperationalPageHeading', 'EmptyState', 'Metric', 'OperationalBars', 'OperationalPager', 'OperationalTable', 'OperationalToolbar', 'ResourceDialog', 'StudioPageTabs'];
  const cloud = { traceId: 'cloud-trace', agentId: 'agent-a', executionLocation: 'cloud', sessionId: 'cloud-session',
    runId: 'response-from-cloud', status: 'completed', provenance: { responseId: 'response-from-cloud' }, durationMs: 125,
    tokenUsage: { inputTokens: 0, outputTokens: 42, totalTokens: 42 } };
  const local = { traceId: 'local-trace', agentId: 'agent-a', executionLocation: 'local', sessionId: 'local-session' };
  const unrelated = { traceId: 'other-trace', agentId: 'agent-b', executionLocation: 'cloud' };
  const requests = [], opened = [];
  let sessionIds = ['local-session'];
  const capture = (kind, query, result) => {
    requests.push([kind, Object.fromEntries(new URLSearchParams(query))]);
    return Promise.resolve(result);
  };
  const Page = createObservabilityPage({
    ui: { React: runtime.React, BRAND: {}, buttonStyle: () => ({}), inputStyle: () => ({}), operationalStatus: value => value, ...Object.fromEntries(components.map(name => [name, name])) },
    hostRemote: {
      traces: query => capture('list', query, { items: [cloud, local, unrelated] }),
      tracesOverview: query => capture('overview', query, { total: 1, cloud: { sessionCount: 999 } }),
      agents: async () => ({ items: [] }),
      trace: async id => [cloud, local].find(row => row.traceId === id),
    },
    actions: { openSession: id => opened.push(id), sessionListSnapshot: () => ({ ids: sessionIds }) },
    window: {}, document: {},
  });
  const find = type => walk(runtime.tree()).find(node => node.type === type);
  const cloudProps = { focus: { section: 'observe', agentId: 'agent-a', source: 'cloud' } };
  await runtime.settle(Page, cloudProps);
  assert.deepEqual(requests.slice(0, 2), [
    ['overview', { range: '24h', agentId: 'agent-a', executionLocation: 'cloud' }],
    ['list', { range: '24h', agentId: 'agent-a', executionLocation: 'cloud', limit: '200' }],
  ]);
  assert.deepEqual(find('OperationalTable').props.rows, [cloud]);
  assert.equal(find('p').children[0], '云端执行 · 本机留存凭据 · agent-a');
  assert.equal(walk(runtime.tree()).some(node => node.children.some(child => typeof child === 'string' && child.includes('999'))), false);
  await find('OperationalTable').props.onRowClick(cloud);
  await runtime.settle(Page, cloudProps);
  assert.equal(walk(find('ResourceDialog')).some(node => node.children.includes('打开本地会话')), false);

  const localProps = { focus: { ...cloudProps.focus, source: 'local' } };
  await runtime.settle(Page, localProps);
  assert.deepEqual(find('OperationalTable').props.rows, [local]);
  assert.equal(find('ResourceDialog'), undefined);
  await find('OperationalTable').props.onRowClick(local);
  await runtime.settle(Page, localProps);
  const openLocal = walk(find('ResourceDialog')).find(node => node.children.includes('打开本地会话'));
  openLocal.props.onClick();
  sessionIds = [];
  openLocal.props.onClick();
  assert.deepEqual(opened, ['local-session']);

  find('OperationalPageHeading').props.action.props.onClick();
  await runtime.settle(Page, localProps);
  assert.deepEqual(find('OperationalTable').props.rows, [cloud, local, unrelated]);
  assert.equal(requests.at(-1)[1].agentId, undefined);

  const embedded = { ...cloudProps, embedded: true };
  const beforeCloudPanel = requests.length;
  await runtime.settle(Page, embedded);
  assert.deepEqual(requests.slice(beforeCloudPanel), [
    ['list', { range: '24h', agentId: 'agent-a', executionLocation: 'cloud', limit: '200' }],
  ]);
  assert.equal(find('OperationalTable').props.onRowClick, undefined);
  assert.equal(find('Metric'), undefined);
  assert.equal(find('OperationalBars'), undefined);
  assert.deepEqual(find('OperationalTable').props.columns.map(column => column.id), ['run', 'session', 'status', 'startedAt', 'duration', 'action']);
  assert.equal(find('OperationalTable').props.columns[0].cell(cloud).children[0], 'response-from-cloud');
  const abnormalities = () => walk(runtime.tree()).find(node => node.props.role === 'switch');
  abnormalities().props.onClick();
  await runtime.settle(Page, embedded);
  assert.equal(abnormalities().props['aria-checked'], true);
  assert.deepEqual(find('OperationalTable').props.rows, []);
  abnormalities().props.onClick();
  await runtime.settle(Page, embedded);
  const openSelected = find('OperationalTable').props.columns.find(column => column.id === 'action').cell(cloud);
  assert.deepEqual(openSelected.children, ['查看详情']);
  await openSelected.props.onClick();
  await runtime.settle(Page, embedded);
  const drawer = find('ResourceDialog');
  assert.equal(drawer.props.placement, 'right');
  assert.equal(drawer.props.title, '云端运行详情');
  assert.equal(drawer.props.detail, 'response-from-cloud');
  assert.equal(find('StudioPageTabs').props.value, 'summary');
  assert.deepEqual(find('StudioPageTabs').props.items[0], { id: 'summary', label: '摘要' });
  assert.ok(find('StudioPageTabs').props.items.some(tab => tab.id === 'raw'));
  const facts = Object.fromEntries(walk(drawer).filter(node => node.children[0]?.type === 'dt').map(node => {
    const [label, value] = node.children.map(item => item.children[0]);
    return [label, value?.type === 'span' ? value.children[0] : value];
  }));
  assert.deepEqual(facts, { 状态: '已完成', 执行位置: '云端 · 本机留存凭据', 'Agent ID': 'agent-a', 'Session ID': 'cloud-session', '云端响应 ID': 'response-from-cloud',
    耗时: '125 ms', '输入 Tokens': 0, '输出 Tokens': 42, '总 Tokens': 42 });
});

test('only the right dialog variant gets drawer alignment and keyboard focus behavior', () => {
  const Dialog = createResourceDialog({ React: { createElement: h }, buttonStyle: () => ({}) });
  let closed = 0, focused = false;
  const props = { title: 'Trace', onClose: () => closed++ };
  const center = Dialog(props);
  assert.equal(center.props.style.placeItems, 'center');
  assert.equal(center.children[0].props.onKeyDown, undefined);
  const drawer = Dialog({ ...props, placement: 'right' });
  const panel = drawer.children[0];
  assert.equal(drawer.props.style.placeItems, 'stretch end');
  assert.equal(panel.props.role, 'dialog');
  assert.equal(panel.props['aria-label'], 'Trace');
  assert.equal(panel.children[1].props.className, 'ak-observe-drawer-body');
  assert.equal(walk(drawer).find(node => node.props['aria-label'] === '关闭').props.autoFocus, true);
  panel.props.onKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.equal(closed, 1);
  const first = { tabIndex: 0, focus() { focused = true; } }, last = { tabIndex: 0 };
  const currentTarget = { querySelectorAll: () => [first, last, { tabIndex: -1 }] };
  panel.props.onKeyDown({ key: 'Tab', target: last, currentTarget, preventDefault() {} });
  assert.equal(focused, true);
});

test('scoped local observations offer the actual DSH session even without a Trace', async () => {
  const runtime = createHookRuntime();
  const components = ['OperationalPageHeading', 'EmptyState', 'Metric', 'OperationalBars', 'OperationalPager', 'OperationalTable', 'OperationalToolbar', 'ResourceDialog', 'StudioPageTabs'];
  const agentId = 'ar-local-0123456789abcdef', id = 'actual-dsh-session';
  const row = { id, blank: false, displayTitle: '最近的本地会话', projectionValues: { agentPreset: `agentkit-studio-agent-${agentId}-r2` } };
  const opened = [];
  const readRanges = [];
  let notify;
  let snapshot = { phase: 'pending', ids: [], byId: {} };
  const Page = createObservabilityPage({
    ui: { React: runtime.React, BRAND: {}, buttonStyle: () => ({}), inputStyle: () => ({}), operationalStatus: value => value, ...Object.fromEntries(components.map(name => [name, name])) },
    hostRemote: { traces: async query => {
      readRanges.push(new URLSearchParams(query).get('range'));
      return { items: [] };
    }, tracesOverview: async () => ({ total: 0 }) },
    actions: { openSession: sessionId => opened.push(sessionId), sessionListSnapshot: () => snapshot,
      subscribeSessionList: listener => { notify = listener; return () => { notify = undefined; }; } },
    window: {}, document: {},
  });
  const props = { focus: { section: 'observe', agentId, source: 'local' }, embedded: true };
  const sessionTable = () => walk(runtime.tree()).find(node => node.props['aria-label'] === '关联的本地会话')?.children[1];
  await runtime.settle(Page, props);
  assert.equal(sessionTable(), undefined);
  const localPanel = runtime.tree();
  assert.equal(localPanel.children[0].props.className, 'ak-observe-toolbar');
  assert.deepEqual(walk(localPanel).find(node => node.props.className === 'ak-observe-metrics').children.map(card => card.children[0].children[0]),
    ['运行次数', '完成率', '平均耗时', 'Token 用量']);
  assert.deepEqual(walk(localPanel).find(node => node.type === 'OperationalTable').props.columns.map(column => column.id),
    ['trace', 'run', 'status', 'duration', 'tokens', 'startedAt', 'action']);
  walk(localPanel).find(node => node.props['aria-label'] === '时间范围').props.onChange({ target: { value: '30d' } });
  await runtime.settle(Page, props);
  assert.deepEqual(readRanges, ['24h', '30d']);
  snapshot = { phase: 'ready', ids: [id], byId: { [id]: row } };
  notify();
  await runtime.settle(Page, props);
  assert.equal(walk(runtime.tree()).some(node => node.type === 'OperationalPageHeading' || node.props['aria-label'] === '按 Agent 筛选'), false);
  assert.deepEqual(sessionTable().props.rows, [row]);
  sessionTable().props.columns.find(column => column.id === 'open').cell(row).props.onClick();
  assert.deepEqual(opened, [id]);
  await runtime.settle(Page, { ...props, focus: { ...props.focus, source: 'cloud' } });
  assert.equal(sessionTable(), undefined);
  assert.equal(notify, undefined);
  await runtime.settle(Page, { embedded: true });
  assert.equal(runtime.tree().props.title, 'Agent 观测范围不可用');
});

test('channels connection polling skips hidden documents but keeps the first load immediate', async () => {
  const runtime = createHookRuntime();
  const document = { hidden: true };
  let reads = 0, interval;
  const names = ['OperationalPageHeading', 'Pill', 'EmptyState', 'Metric', 'OperationalToolbar', 'ResourceDialog', 'StudioPageTabs', 'OperationalTable', 'OperationalPager'];
  const Page = createChannelsPage({
    ui: { React: runtime.React, BRAND: {}, buttonStyle: () => ({}), inputStyle: () => ({}), operationalStatus: value => value, ...Object.fromEntries(names.map(name => [name, name])) },
    hostRemote: {
      channelConnection: async () => { reads++; return { configured: true, serverUrl: '', accountId: '', workspaceId: '' }; },
      channelAction: async () => ({ Code: 0, Data: { Items: [] } }),
    },
    actions: { confirm: async () => true }, window: {}, document,
    setInterval: callback => { interval = callback; return callback; }, clearInterval: () => {},
  });
  await runtime.settle(Page, {});
  assert.equal(reads, 1, 'opening the page reads the connection immediately');
  await interval(); await runtime.settle(Page, {});
  assert.equal(reads, 1, 'a hidden tab must not poll the connection');
  document.hidden = false;
  await interval(); await runtime.settle(Page, {});
  assert.equal(reads, 2, 'a visible tab resumes polling');
});

test('deployment polling skips hidden documents but keeps the first load immediate', async () => {
  const runtime = createHookRuntime();
  const document = { hidden: true };
  let reads = 0, interval;
  const names = ['Pill', 'StudioPageTabs', 'SectionHeading', 'EmptyState'];
  const Component = createDeliveryPages({
    ui: { React: runtime.React, BRAND: {}, RUNTIME_LABELS: {}, buttonStyle: () => ({}), inputStyle: () => ({}), ...Object.fromEntries(names.map(name => [name, name])) },
    hostRemote: { deployments: async () => { reads++; return { items: [] }; } },
    actions: { confirm: async () => true }, window: {}, document,
    setInterval: callback => { interval = callback; return callback; }, clearInterval: () => {},
  }).CloudDeploymentPanel;
  const props = { agentId: 'a', selectedBuild: 'build-a' };
  await runtime.settle(Component, props);
  assert.equal(reads, 1, 'opening the page reads deployments immediately');
  await interval(); await runtime.settle(Component, props);
  assert.equal(reads, 1, 'a hidden tab must not poll deployments');
  document.hidden = false;
  await interval(); await runtime.settle(Component, props);
  assert.equal(reads, 2, 'a visible tab resumes polling');
});

test('cloud execution receipt polling skips hidden documents but keeps the first load immediate', async () => {
  const runtime = createHookRuntime();
  const document = { hidden: true };
  let reads = 0, interval;
  const hostRemote = {
    agents: async () => ({ total: 1, items: [{ metadata: { id: 'ag', status: 'RUNNING' }, source: 'agentengine-managed-runtime', managedRuntime: true,
      spec: { runtime: { type: 'codex' }, bindings: {} }, deployment: { DeploymentType: 'ManagedRuntime', state: 'RUNNING', available: true } }] }),
    traces: async () => { reads++; return { items: [] }; },
  };
  const CloudSessionStatus = createCloudSessionStatus({
    ui: { React: runtime.React, ResourceDialog: 'ResourceDialog', buttonStyle: () => ({}) },
    hostRemote, document,
    setInterval: callback => { interval = callback; return callback; }, clearInterval: () => {},
  });
  const useSessions = selector => selector({ byId: { session: { projectionValues: { agentPreset: 'agentkit-studio-agent-ag-r1' } } } });
  const props = { sessionId: 'session', useSessions };
  await runtime.settle(CloudSessionStatus, props);
  const button = walk(runtime.tree()).find(node => node.type === 'button');
  assert.ok(button, 'managed runtime status opens from the session header');
  assert.equal(button.children[0], '云端 · 托管');
  button.props.onClick();
  await runtime.settle(CloudSessionStatus, props);
  assert.equal(reads, 1, 'opening the dialog reads the latest receipt immediately');
  await interval(); await runtime.settle(CloudSessionStatus, props);
  assert.equal(reads, 1, 'a hidden tab must not poll execution receipts');
  document.hidden = false;
  await interval(); await runtime.settle(CloudSessionStatus, props);
  assert.equal(reads, 2, 'a visible tab resumes polling');
});
