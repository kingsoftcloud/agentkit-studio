import test from 'node:test';
import assert from 'node:assert/strict';
import { createResourcePages } from '../src/client/pages/resources.mjs';
import { createFormStyles } from '../src/client/components/form-styles.mjs';

const h = (type, props, ...children) => ({ type, props, children });
const nodes = tree => tree && typeof tree === 'object' ? [tree, ...tree.children.flat(Infinity).flatMap(nodes)] : [];
const text = tree => tree && typeof tree === 'object' ? tree.children.flat(Infinity).map(text).join('') : String(tree ?? '');
function render({ resources = [], platformCatalog = null, kind, status = 'ready', error = '', hostRemote = {} } = {}) {
  let cursor = 0;
  const changes = [];
  const effects = [];
  const values = { 2: resources, 3: platformCatalog, 8: resources.length, 11: status, 13: error };
  const React = { createElement: h, Fragment: 'fragment', useEffect: callback => effects.push(callback), useRef: () => ({ current: 0 }), useState: initial => {
    const index = cursor++;
    return [Object.hasOwn(values, index) ? values[index] : typeof initial === 'function' ? initial() : initial, value => changes.push([index, value])];
  } };
  const ui = { React, ...createFormStyles() };
  for (const name of ['Menu', 'MenuItemButton', 'EmptyState', 'StudioPageTabs', 'ModelResourceDialog', 'ResourceDialog']) ui[name] = name;
  const { ResourcesPage } = createResourcePages({ ui, hostRemote, window: {} });
  const tree = ResourcesPage({ initialKind: kind });
  return { tree, all: nodes(tree), changes, effects };
}

test('My resources opens only the model catalog and offers five management tabs', () => {
  const reads = [];
  const { all, changes, effects } = render({ hostRemote: {
    resources: async ({ kind }) => { reads.push(kind); return { items: [] }; },
  } });
  const tabs = all.find(node => node.type === 'StudioPageTabs');
  assert.deepEqual(tabs.props.items.map(item => item.label), ['模型', 'MCP', 'Skill', '知识库', '记忆库']);
  assert.equal(tabs.props.value, 'model');
  const cleanups = effects.map(effect => effect());
  assert.deepEqual(reads, ['model']);
  tabs.props.onChange('mcp');
  assert.equal(changes.at(-1)[1], 'mcp');
  for (const cleanup of cleanups) cleanup?.();
});

test('MCP and Skill each expose the local and cloud directories in one resource tab', () => {
  for (const [kind, label] of [['mcp', 'MCP'], ['skill', 'Skill']]) {
    const { all } = render({ kind });
    const filter = all.find(element => element.props?.role === 'group' && element.props['aria-label'] === label + ' 来源');
    const choices = nodes(filter).filter(element => element.type === 'button');
    assert.deepEqual(choices.map(text), ['全部', '本地', 'AgentKit 云端']);
    assert.equal(choices.find(element => element.props['aria-pressed']).children[0], '全部');
  }
});

test('resource rows consolidate metadata, keep status detail and dispatch viewing', () => {
  const resource = { resourceId: 'model-one', displayName: '模型一', source: 'local', version: 'v1', status: 'ready' };
  const { tree, all, changes } = render({ resources: [resource] });
  const row = all.find(node => node.props?.['data-studio-resource-card']);
  assert.equal(row.props.className, 'resource-row studio-row');
  assert.equal(row.props.title, '目录状态不代表 Agent 绑定后的实际执行结果。');
  assert.ok(text(row).includes('本地配置 · v1 · model-one'));
  assert.equal(text(row).includes(row.props.title), false);
  assert.equal(all.find(node => node.props?.['data-studio-resource-grid']).props.style.flexDirection, 'column');
  assert.equal(text(tree).includes('Host 已连接'), false);
  assert.deepEqual(nodes(row).filter(node => node.type === 'MenuItemButton').map(text), ['查看详情', '刷新目录']);
  nodes(row).find(node => node.type === 'MenuItemButton' && text(node) === '查看详情').props.onSelect();
  assert.deepEqual(changes.at(-1)[1], resource);
  const search = all.find(node => node.props?.['aria-label'] === '搜索资源');
  assert.equal(search.props.style.height, '32px');
  assert.equal(search.props.style.width, '220px');
  const toolbar = all.find(node => node.props?.className === 'resource-toolbar');
  assert.ok(nodes(toolbar).includes(search));
  assert.equal(nodes(toolbar).some(node => node.props?.['aria-label'] === '资源下一页'), false);
  const footer = all.find(node => node.props?.['data-studio-pager']);
  assert.ok(nodes(footer).some(node => node.props?.['aria-label'] === '资源下一页'));
  const pageSize = nodes(footer).find(node => node.props?.['aria-label'] === '每页显示数量');
  assert.equal(pageSize.props.className, 'af-select studio-pick-quiet');
  assert.equal(pageSize.props.style?.background, undefined);
  pageSize.props.onChange({ target: { value: '50' } });
  assert.deepEqual(changes.at(-1)[1], 50);
  assert.ok(nodes(toolbar).some(node => node.props?.['aria-label'] === '刷新' && nodes(node).some(child => child.type === 'svg')));
  const add = all.find(node => node.type === 'button' && text(node) === '添加模型');
  assert.equal(add.props.style.background, 'var(--dsw-alias-button-primary-fill, #0b0b0d)');
});

test('MCP rows retain every local action and a visible error status', () => {
  const { all } = render({ kind: 'mcp', resources: [{ resourceId: 'local-mcp', source: 'local', health: { errorCode: 'unreachable' } }] });
  const row = all.find(node => node.props?.['data-studio-resource-card']);
  assert.equal(row.props.title, 'unreachable');
  assert.ok(text(row).includes('探测失败'));
  assert.deepEqual(nodes(row).filter(node => node.type === 'button').map(text), ['编辑凭证', '查看']);
  const fix = nodes(row).find(node => node.type === 'button' && text(node) === '编辑凭证');
  assert.equal(fix.props['data-size'], 'sm');
  assert.equal(fix.props.className, 'af-btn');
  assert.deepEqual(nodes(row).filter(node => node.type === 'MenuItemButton').map(text), ['重新探测', '查看工具', '移除配置']);
  assert.equal(nodes(row).find(node => node.type === 'Menu').props.align, 'end');
});

test('cloud catalog rows open scoped detail, editing and deletion while keeping the provider explicit', () => {
  const items = [
    { resourceId: 'kb-one', displayName: '知识库一', kind: 'knowledge-base', status: 'available' },
    { resourceId: 'memory-one', displayName: '记忆库一', kind: 'memory-instance', status: 'available' },
    { resourceId: 'space-one', displayName: 'Skill Space 一', kind: 'skill-space', status: 'available' },
  ];
  for (const item of items) {
    const { all, changes } = render({ kind: item.kind, platformCatalog: { connectionRef: 'cloud-one', items: [item] } });
    const row = all.find(node => node.props?.['data-studio-resource-card']);
    const menu = nodes(row).filter(node => node.type === 'MenuItemButton');
    assert.deepEqual(menu.map(text).slice(0, 2), ['查看详情', '编辑']);
    assert.ok(menu[2].props.danger);
    menu[0].props.onSelect();
    assert.equal(changes.at(-1)[1].resource, item);
    if (item.kind === 'memory-instance') {
      assert.equal(changes.at(-1)[1].kind, 'kcmem');
      assert.ok(all.some(node => node.type === 'button' && text(node) === 'KSMem'));
    }
  }
});

test('cloud Skill Space management stays distinct from installed Skill actions', () => {
  const cloud = render({ kind: 'skill', resources: [{ resourceId: 'space-one', displayName: '云端 Skill', source: 'agentengine-server', status: 'available' }] });
  const cloudRow = cloud.all.find(node => node.props?.['data-studio-resource-card']);
  const actions = nodes(cloudRow).filter(node => node.type === 'MenuItemButton');
  assert.deepEqual(actions.map(text), ['查看详情', '编辑', '删除技能空间']);
  actions.at(-1).props.onSelect();
  assert.equal(cloud.changes.at(-1)[1].kind, 'skill-space');

  const local = render({ kind: 'skill', resources: [{ resourceId: 'local-one', displayName: '本地 Skill', source: 'local-import', status: 'ready' }] });
  const localRow = local.all.find(node => node.props?.['data-studio-resource-card']);
  assert.deepEqual(nodes(localRow).filter(node => node.type === 'MenuItemButton').map(text), ['查看文件', '移除本地 Skill']);
});

test('empty and unavailable catalogs preserve their existing recovery surfaces', () => {
  const empty = render();
  assert.ok(empty.all.some(node => node.type === 'EmptyState' && node.props.title === '暂无模型'));
  assert.equal(empty.all.some(node => node.props?.['data-studio-resource-card']), false);
  const failed = render({ status: 'error', error: '目录离线' });
  const recovery = failed.all.find(node => node.type === 'EmptyState' && node.props.title === '资源目录不可用');
  assert.equal(recovery.props.detail, '目录离线');
  assert.equal(text(recovery.props.action), '重新读取');
});
