import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createStudioShell } from '../src/client/components/shell.mjs';
const source = await readFile(new URL('../src/client/pages/channels.mjs', import.meta.url), 'utf8');
const h = (type, props, ...children) => ({ type, props, children });
// The structural probe calls the component outside a React render, so the hook
// the shell uses to mount the macOS drag strip is a no-op here.
const { StudioShell } = createStudioShell({ ui: { React: { createElement: h, Fragment: 'Fragment', useEffect: () => {} }, BRAND: {}, StudioAgentHub: 'StudioAgentHub', ResourceWorkspace: 'ResourceWorkspace', AutomationPage: 'AutomationPage', OperationsWorkspace: 'OperationsWorkspace' } });
test('page heading and content share the padded scroll container', () => {
  for (const [page, content] of [['resource-hub', 'ResourceWorkspace'], ['agents', 'StudioAgentHub']]) {
    const tree = StudioShell({ page });
    const main = tree.children.find(child => child.type === 'main');
    assert.ok(main.children.some(child => child.type === content), `${page} escaped main padding and scrolling`);
    assert.equal(tree.children.length, 1);
  }
  assert.match(source, /actions\.confirm/, 'destructive actions must route through the scoped Studio confirm dialog');
});

test('legacy local schedules use the existing scheduling page and 运行工具 remains an independent route', () => {
  const scheduleRemote = Object.freeze({});
  const main = page => StudioShell({ page, scheduleRemote }).children[0];
  const heading = node => node.children[0].children[0].children[0].children[0];
  const schedules = main('schedules');
  assert.equal(heading(schedules), '本地 Agent 计划');
  assert.deepEqual(schedules.children[1], h('AutomationPage', { scheduleRemote, legacyLocalOnly: true }));
  const operations = main('operations');
  assert.equal(heading(operations), '运行工具');
  assert.equal(operations.children[1].type, 'OperationsWorkspace');
});
