import test from 'node:test';
import assert from 'node:assert/strict';
import { createOverviewPage } from '../src/client/pages/overview.mjs';
import { createRuntimeCatalogPage } from '../src/client/pages/runtime-catalog.mjs';
import { createStatusText } from '../src/client/components/status-text.mjs';
import { createOperationalComponents } from '../src/client/components/operational.mjs';
import { createStudioPrimitives } from '../src/client/components/primitives.mjs';

const h = (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity).filter(item => item !== null && item !== undefined && item !== false) });
const nodes = tree => tree && typeof tree === 'object' ? [tree, ...tree.children.flatMap(nodes)] : [];
const text = tree => tree && typeof tree === 'object' ? tree.children.map(text).join('') : String(tree ?? '');
const react = values => {
  let cursor = 0;
  return { createElement: h, useEffect() {}, useRef: initial => ({ current: initial }), useState: initial => [cursor in values ? values[cursor++] : (cursor++, initial), () => {}] };
};
const ui = values => ({ React: react(values), BRAND: {}, buttonStyle: () => ({}), SectionHeading: 'SectionHeading', EmptyState: 'EmptyState', StartChecks: 'StartChecks', Pill: 'Pill' });

test('overview populated workspace renders real agents, activity and creation actions', () => {
  const events = [], routes = [], bound = [];
  const agents = [
    { metadata: { id: 'agent-code', name: '代码助手', revision: 2, createdAt: '2026-11-26T08:00:00Z' }, spec: { runtime: { type: 'codex' } }, builds: [{ status: 'SUCCEEDED', revision: 2 }] },
    { metadata: { id: 'agent-doc', name: '文档助手', revision: 1, createdAt: '2026-11-25T08:00:00Z' }, spec: { runtime: { type: 'dsh-native' } } },
  ];
  const connection = {
    status: 'ready', agents: 3, runtimeCatalog: { items: [{ runtimeType: 'dsh-native' }, { runtimeType: 'codex' }] }, agentItems: agents,
    traceOverview: { total: 12, successRate: 0.75 },
    traces: [{ traceId: 'trace-1', agentId: 'agent-code', status: 'SUCCEEDED', durationMs: 1200, startedAt: '2026-11-26T09:00:00Z' }],
    schedules: [{ taskId: 'task-1', displayName: '每日总结', target: { agentId: 'agent-code' }, enabled: true, nextRunAt: '2026-11-27T09:00:00Z' }],
  };
  const Page = createOverviewPage({ ui: ui([connection, { status: 'ready', configured: false }, '']), actions: { bindAgent: async agentId => { bound.push(agentId); } }, hostRemote: {}, window: { dispatchEvent: event => events.push(event.type) }, CustomEvent: class { constructor(type) { this.type = type; } } });
  const tree = Page({ onNavigate: route => routes.push(route) }), all = nodes(tree);
  assert.equal(all.filter(node => node.props.className === 'studio-start-card').length, 0);
  assert.equal(all.filter(node => node.props['data-overview-agent']).length, 2);
  assert.equal(all.filter(node => node.props.className === 'studio-overview-activity-row').length, 2);
  const metrics = all.find(node => node.props.className === 'studio-overview-metrics');
  assert.deepEqual(metrics.children.map(cell => cell.children.map(text)), [
    ['智能体', '3'], ['可用运行时', '2'], ['近 24 小时运行', '12'], ['运行完成率', '75%'],
  ]);
  for (const label of ['对话创建', '手动配置', '从模板开始', '配置模型']) all.find(node => node.type === 'button' && text(node) === label).props.onClick();
  assert.deepEqual(events, ['agentkit-studio:open-authoring', 'agentkit-studio:create-manual-agent', 'agentkit-studio:open-settings']);
  assert.deepEqual(routes, ['agents', 'experts']);
  all.find(node => node.type === 'button' && node.props['aria-label'] === '查看 代码助手 的详情').props.onClick();
  assert.equal(routes.at(-1), 'agents');
  assert.equal(events.at(-1), 'agentkit-studio:open-agent-detail');
  assert.deepEqual(bound, []);
  all.find(node => node.type === 'button' && text(node) === '对话').props.onClick();
  assert.deepEqual(bound, ['agent-code']);
  assert.equal(all.some(node => node.type === 'EmptyState'), false);
});

test('overview explains DSH runtimes and an empty activity sample without placeholder dashes', () => {
  const connection = {
    status: 'ready', agents: 1, runtimeCatalog: { source: 'dsh' },
    agentItems: [{ metadata: { id: 'agent-one', name: '示例 Agent', revision: 1 }, spec: { runtime: { type: 'dsh-native' } } }],
    traceOverview: { total: 0 }, traces: [], schedules: [],
  };
  const Page = createOverviewPage({ ui: ui([connection, { status: 'ready', configured: true }, '']), hostRemote: {}, window: {} });
  const all = nodes(Page({}));
  const metrics = all.find(node => node.props.className === 'studio-overview-metrics');
  assert.deepEqual(metrics.children[1].children.map(text), ['可用运行时', '1']);
  assert.ok(all.some(node => text(node) === '运行环境DSH 原生'));
  assert.deepEqual(metrics.children[3].children.map(text), ['运行完成率', '暂无']);
  assert.equal(metrics.children.some(cell => cell.children.some(child => text(child) === '—')), false);
});

test('overview offers model settings when credentials exist but no model is usable', () => {
  const events = [];
  const connection = { status: 'ready', agents: 1, runtimeCatalog: { source: 'dsh' }, agentItems: [{ metadata: { id: 'agent-one', name: '示例 Agent' }, spec: {} }], traceOverview: { total: 0 }, traces: [], schedules: [] };
  const Page = createOverviewPage({ ui: ui([connection, { status: 'ready', configured: true, modelConfigured: false }, '']), hostRemote: {}, window: { dispatchEvent: event => events.push(event.type) }, CustomEvent: class { constructor(type) { this.type = type; } } });
  const all = nodes(Page({}));
  assert.ok(all.some(node => node.props.role === 'status' && text(node).includes('还没有可用的模型')));
  const action = all.find(node => node.type === 'button' && text(node) === '配置模型');
  action.props.onClick();
  assert.deepEqual(events, ['agentkit-studio:open-settings']);
});

test('overview routes credential issues to the cloud form without exposing cloud errors or trace IDs', async () => {
  const { readOverview } = await import('../src/client/state/overview-data.mjs');
  const traceId = 'dsh_' + 'a'.repeat(64);
  const connection = {};
  await readOverview({
    health: async () => ({ status: 'ok' }), bootstrap: async () => ({}),
    agentWorkbenchList: async () => ({ items: [], total: 0, warnings: [
      { code: 'CLOUD_CREDENTIALS_MISSING', message: '托管 Runtime 列表暂不可读取' },
      { code: 'DEPLOYMENT_SCOPE_UNAVAILABLE', message: '当前云端范围的部署记录暂不可读取' },
    ] }),
    traces: async () => ({ items: [{ name: traceId, status: 'SUCCEEDED' }] }),
    runtimes: async () => ({ source: 'dsh' }), tracesOverview: async () => ({ total: 1 }), schedules: async () => [],
  }, new AbortController().signal, patch => Object.assign(connection, patch));
  const events = [];
  const page = createOverviewPage({
    ui: ui([connection, { status: 'ready', configured: false, cloudConfigured: false }]), hostRemote: {},
    window: { dispatchEvent: ({ type, detail }) => events.push([type, detail]) },
    CustomEvent: class { constructor(type, { detail }) { this.type = type; this.detail = detail; } },
  })({});
  const all = nodes(page);
  assert.doesNotMatch(text(page), /暂不可读取|dsh_[a-f0-9]{64}/);
  assert.match(text(page), /本地会话/);
  assert.equal(all.filter(node => node.props.role === 'status' && text(node).includes('配置云端凭证')).length, 1);
  for (const label of ['配置云端凭证', '配置模型']) all.find(node => node.type === 'button' && text(node) === label).props.onClick();
  assert.deepEqual(events, [['agentkit-studio:open-settings', 'agentkit-cloud-credentials'], ['agentkit-studio:open-settings', 'models']]);
});

test('overview keeps cached agents and distinguishes a retry from a credential change', async () => {
  const { readOverview } = await import('../src/client/state/overview-data.mjs');
  const connection = {};
  await readOverview({
    health: async () => ({ status: 'ok' }), bootstrap: async () => ({}),
    agentWorkbenchList: async ({ preferCached }) => {
      if (!preferCached) throw new Error('failed to reach the service');
      return { cached: true, total: 1, items: [{ agent: { metadata: { name: '代码助手', id: 'agent-1' } } }] };
    },
    traces: async () => [], runtimes: async () => ({}), tracesOverview: async () => ({}), schedules: async () => [],
  }, new AbortController().signal, patch => Object.assign(connection, patch));
  const render = state => text(createOverviewPage({
    ui: ui([state, { status: 'ready', configured: true, cloudConfigured: true }]), hostRemote: {}, window: {},
  })({}));
  assert.match(render(connection), /代码助手.*重新加载/);
  assert.doesNotMatch(render(connection), /配置云端凭证|更新云端凭证/);
  assert.match(render({ ...connection, issues: ['CLOUD_CREDENTIALS_INVALID'] }), /更新云端凭证/);
  assert.match(render({ ...connection, issues: ['CLOUD_ACCESS_DENIED'] }), /访问受限.*管理云端凭证/);
});

test('overview zero-agent onboarding avoids empty workspace widgets and keeps recovery states', () => {
  for (const status of ['loading', 'error', 'ready']) {
    const Page = createOverviewPage({ ui: ui([{ status, agents: 0, agentItems: [], traces: [], schedules: [], error: 'Host offline' }, { status: 'ready', configured: true }, '']), hostRemote: {}, window: {} });
    const all = nodes(Page({}));
    assert.equal(all.some(node => node.props.className === 'studio-overview-metrics'), false);
    assert.equal(all.some(node => node.type === 'EmptyState'), status !== 'ready');
    assert.equal(all.some(node => text(node) === '配置模型'), false);
    if (status === 'ready') {
      assert.equal(all.filter(node => node.props.className === 'studio-start-card').length, 3);
      assert.equal(all.filter(node => node.props.className === 'studio-overview-guide-number').length, 3);
      assert.equal(all.some(node => text(node) === '最近智能体'), false);
      assert.equal(all.some(node => text(node) === '最近运行'), false);
    } else {
      assert.equal(all.filter(node => node.props.className === 'studio-start-card').length, 0);
    }
    if (status === 'error') assert.equal(all.find(node => node.type === 'EmptyState').props.detail, 'Host offline');
  }
});

test('unavailable runtimes direct users to plugins and selectable runtimes start the matching form', () => {
  const events = [];
  const Page = createRuntimeCatalogPage({
    ui: ui([{ status: 'ready', types: ['harness', 'codex', 'dsh-native'], starReady: false, codexReady: false }]),
    hostRemote: {}, window: { dispatchEvent: event => events.push(event.type) },
  });
  const rows = nodes(Page({ onCreate: type => events.push(type) })).filter(node => node.type === 'article');
  for (const row of rows) {
    const action = nodes(row).find(node => node.type === 'button');
    assert.equal(text(action), row.props['data-runtime'] === 'dsh-native' ? '新建智能体' : '打开插件中心');
    action.props.onClick();
  }
  assert.deepEqual(events, ['agentkit-studio:open-plugin-center', 'agentkit-studio:open-plugin-center', 'dsh-native']);
});

test('runtime catalog empty and failed reads keep existing recovery', () => {
  for (const [status, title] of [['ready', '没有可用运行目标'], ['error', '运行目标不可用']]) {
    const Page = createRuntimeCatalogPage({ ui: ui([{ status, types: [], ksxcVisible: false, error: 'Catalog offline' }]), hostRemote: {}, window: {} });
    const empty = nodes(Page({})).find(node => node.type === 'EmptyState');
    assert.equal(empty.props.title, title);
    assert.equal(text(empty.props.action), '重新读取');
    if (status === 'error') assert.equal(empty.props.detail, 'Catalog offline');
  }
});

test('status text preserves labels and attributes without colored pill surfaces', () => {
  const Status = createStatusText(h);
  for (const [tone, expected] of [['accent', 'ok'], ['signal', 'warn'], ['neutral', 'neutral']]) {
    const node = Status({ tone, role: 'status', children: 'Existing label' });
    assert.equal(node.props.className, 'studio-st');
    assert.equal(node.props['data-tone'], expected);
    assert.equal(node.props.role, 'status');
    assert.equal(text(node), 'Existing label');
  }
});

test('operational object rows retain cells and dispatch while time records remain tables', () => {
  const { OperationalTable } = createOperationalComponents({ ui: { React: { createElement: h }, BRAND: {} } });
  const row = { id: 'one', name: 'Example' }, opened = [];
  const props = { columns: [{ id: 'name', label: '名称' }], rows: [row], onRowClick: item => opened.push(item) };
  const list = OperationalTable({ ...props, layout: 'rows' });
  assert.equal(text(list), '◈Example');
  nodes(list).find(node => node.type === 'article').props.onClick();
  assert.deepEqual(opened, [row]);
  assert.ok(nodes(OperationalTable(props)).some(node => node.type === 'table' && node.props.className === 'studio-tbl'));
  assert.equal(OperationalTable({ ...props, rows: [], layout: 'rows' }).children[0].props.className, 'studio-empty');
});

test('operational tables fit the desktop column and toolbar filters share its available width', () => {
  const { OperationalTable, OperationalToolbar } = createOperationalComponents({ ui: { React: { createElement: h }, BRAND: {}, buttonStyle: () => ({}) } });
  for (const rows of [[], [{ id: 'trace-1' }]]) {
    const table = OperationalTable({ columns: Array.from({ length: 7 }, (_, id) => ({ id, label: String(id) })), rows });
    assert.equal(nodes(table).find(node => node.type === 'table').props.style.minWidth, '680px');
  }
  const toolbar = OperationalToolbar({ children: h('input'), onRefresh() {} });
  assert.equal(toolbar.children[0].props.style.flex, 1);
  assert.equal(toolbar.children[0].props.style.minWidth, 0);
});

test('operational headings group multiple actions at the right without losing empty or error help', () => {
  const { OperationalPageHeading } = createStudioPrimitives({ React: react([]) });
  const actions = h('Fragment', null, h('button', null, '开始评测'), h('span', null, '待配置'));
  const heading = OperationalPageHeading({ title: '评测', detail: '连接错误', action: actions });
  const group = nodes(heading).find(node => node.props.className === 'studio-page-actions');
  assert.ok(group);
  assert.equal(group.children[0], actions);
  assert.ok(nodes(heading).some(node => node.props.title === '连接错误'));
  assert.equal(OperationalPageHeading({ title: '观测' }).children.length, 1);
});

test('manual Agent create intent survives the panel switch and is consumed once', async () => {
  const { MANUAL_AGENT_CREATE_EVENT, consumeManualAgentCreate, requestManualAgentCreate } = await import('../src/client/state/agent-create-intent.mjs');
  const events = [];
  const window = { dispatchEvent: event => events.push(event.type) };
  requestManualAgentCreate(window);
  assert.deepEqual(events, [MANUAL_AGENT_CREATE_EVENT]);
  // A workspace that mounts after the click consumes the pending intent once.
  assert.equal(consumeManualAgentCreate(), true);
  assert.equal(consumeManualAgentCreate(), false);
  // A workspace that is already mounted takes the announced event instead.
  requestManualAgentCreate(window);
  assert.deepEqual(events, [MANUAL_AGENT_CREATE_EVENT, MANUAL_AGENT_CREATE_EVENT]);
  assert.equal(consumeManualAgentCreate(), true);
  assert.equal(consumeManualAgentCreate(), false);
});

test('overview shows the recent workbench rows while independent metrics and schedules are pending', async () => {
  const { readOverview } = await import('../src/client/state/overview-data.mjs');
  const slow = Promise.withResolvers();
  const catalog = Promise.withResolvers();
  const fresh = Promise.withResolvers();
  const query = [];
  const seen = {};
  const agent = { metadata: { id: 'ar-real-one', name: 'Recent cloud Agent' } };
  const remote = {
    health: async () => ({ status: 'ok' }), bootstrap: async () => ({ workspaceReady: true }),
    agentWorkbenchList: options => { query.push(options); return options.preferCached ? catalog.promise : fresh.promise; },
    runtimes: () => slow.promise, tracesOverview: () => slow.promise, traces: () => slow.promise, schedules: () => slow.promise,
  };
  const load = readOverview(remote, new AbortController().signal, patch => Object.assign(seen, patch));
  catalog.resolve({ cached: true, total: 17, items: [{ agent }] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(seen.status, 'ready');
  assert.deepEqual(seen.agentItems, [agent]);
  assert.equal(seen.agents, 17);
  assert.deepEqual(query.map(options => [options.pageSize, options.sort, options.includeAvatars, options.preferCached]),
    [[5, 'updated-desc', false, true], [5, 'updated-desc', false, false]]);
  fresh.resolve({ total: 0, items: [] });
  slow.reject(Error('offline'));
  await load;
  assert.equal(seen.status, 'ready');
  assert.equal(seen.agents, 0);
  assert.equal(seen.tracesStatus, 'error');
  assert.equal(seen.schedulesStatus, 'error');
});
