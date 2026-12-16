import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createAutomationPage } from '../src/client/pages/automation.mjs';
import { createScheduleSession } from '../src/client/components/schedule-session.mjs';
test('editing a scheduled instant preserves its local wall clock time', () => {
  const moduleUrl = new URL('../src/client/state/automation-data.mjs', import.meta.url).href;
  const value = execFileSync(process.execPath, ['--input-type=module', '-e', `import { localDateTimeValue } from ${JSON.stringify(moduleUrl)}; process.stdout.write(localDateTimeValue('2026-10-07T05:00:00.000Z'));`], {env:{...process.env,TZ:'Asia/Shanghai'},encoding:'utf8'});
  assert.equal(value,'2026-10-07T13:00');
});
test('a blank one-time schedule is refused instead of silently selecting one hour later', async () => {
  const ui = harness(); await ui.ready();
  let submitted = 0; ui.api.createSchedule = async () => { submitted++; };
  ui.buttons('新建自动化')[0].props.onClick(); await ui.settle();
  const field = label => ui.nodes().find(node => node.type === 'label' && node.children[0] === label)?.children.find(node => node && typeof node === 'object');
  field('任务名称').props.onChange({ target: { value: 'Test' } });
  ui.nodes().find(node => node.type === 'textarea').props.onChange({ target: { value: 'Test' } });
  field('触发方式').props.onChange({ target: { value: 'once' } }); await ui.settle();
  assert.equal(field('执行时间').props.value, '');
  ui.nodes().find(node => node.type === 'form').props.onSubmit({ preventDefault() {} }); await ui.settle();
  assert.equal(submitted, 0);
  assert.ok(ui.nodes().some(node => node.props.role === 'alert' && ui.text(node) === '请选择未来的执行时间。'));
});
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
test('task rows retain a right-aligned switch, hover actions and a table for execution records', async () => {
  const ui = harness();
  ui.api.scheduleOccurrences = async () => ({ items: [{ occurrenceId: 'occ-a', taskId: 'a', state: 'succeeded', completedAt: '2026-10-07T05:00:00.000Z' }] });
  await ui.ready();
  assert.equal(ui.nodes().filter(node => node.props.className === 'studio-task-row studio-row').length, 2);
  const toggle = ui.nodes().find(node => node.props.role === 'switch');
  assert.equal(toggle.props['aria-checked'], true);
  assert.equal(toggle.props.disabled, false);
  assert.match(ui.buttons('编辑')[0].props.className, /studio-hover-action/);
  assert.match(ui.buttons('执行一次')[0].props.className, /studio-hover-action/);
  ui.buttons('执行记录')[0].props.onClick(); await ui.settle();
  assert.ok(ui.nodes().some(node => node.type === 'table' && node.props.className === 'studio-tbl'));
});
const task = id => ({ taskId: id, displayName: `Task ${id}`, enabled: true, revision: 1,
  target: { agentId: 'ar-test' }, schedule: { kind: 'interval', everySeconds: 60 },
  nextRunAt: new Date(Date.now() - 1000).toISOString(), command: { payload: { content: 'A saved prompt' } } });

function harness(initialProps = {}, confirm = async () => true, factory = createAutomationPage) {
  const slots = [], effects = [], intervals = new Set();
  let cursor = 0, dirty = true, tree, pageProps = initialProps;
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
  const rows = [task('a'), task('b')], calls = [];
  const api = {
    schedules: async (_, scope) => ({ items: structuredClone(rows), availability: { triggerActive: true, catalogReadable: true, readyAgentIds: ['ar-test'] }, warnings: [] }),
    agents: async () => ({ items: [{ metadata: { id: 'ar-test', name: 'Test Agent' } }] }),
    scheduleOccurrences: async id => { calls.push(id); return { items: [] }; },
  };
  const window = { setInterval: callback => { intervals.add(callback); return callback; }, clearInterval: callback => intervals.delete(callback) };
  const names = ['Menu', 'MenuItemButton', 'StudioSubnav', 'ResourcesPage', 'CodexPluginMarketItem', 'OperationalPageHeading', 'Pill', 'EmptyState', 'ResourceDialog', 'StudioPageTabs', 'OperationalPager'];
  const { AutomationPage: Page } = factory({
    ui: { React: { createElement: h, useState, useEffect, useRef, Fragment: 'fragment' }, BRAND: {}, buttonStyle: () => ({}), inputStyle: () => ({}), ...Object.fromEntries(names.map(name => [name, name])) }, hostRemote: api, actions: { confirm }, window, document: { hidden: false },
  });
  const render = () => { cursor = 0; dirty = false; tree = Page(pageProps); for (const effect of effects.splice(0)) effect(); return tree; };
  const walk = node => node && typeof node === 'object' ? [node, ...node.children.flatMap(walk), ...walk(node.props.action)] : [];
  const nodes = () => { if (dirty) render(); return walk(tree); };
  const text = node => typeof node === 'string' ? node : node?.children?.map(text).join('') || '';
  const buttons = label => nodes().filter(node => node.type === 'button' && text(node) === label);
  const settle = async () => { for (let i = 0; i < 30; i++) { if (dirty) render(); await Promise.resolve(); } };
  return { api, rows, calls, nodes, buttons, settle, intervals, text,
    tick: async () => { for (const callback of [...intervals]) callback(); await settle(); },
    ready: async () => { await settle(); nodes().find(node => node.type === 'StudioPageTabs').props.onChange('cloud'); await settle(); },
    changeProps: async props => { pageProps = props; dirty = true; await settle(); },
    dialog: () => nodes().find(node => node.type === 'ResourceDialog'),
  };
}

const sessionHarness = props => harness(props, undefined, ({ ui, hostRemote }) => ({
  AutomationPage: createScheduleSession(ui.React, hostRemote),
}));
const receipt = { sessionId: 'session', occurrenceId: 'run', messages: [
  { role: 'user', text: 'Original request' }, { role: 'assistant', text: 'Progress' }, { role: 'assistant', text: 'Final' },
] };
const item = { sessionId: 'session', occurrenceId: 'run', taskId: 't', commandId: 'cmd' };

test('successful execution opens a precise result or its conversation with one on-demand read', async () => {
  const ui = sessionHarness({ item, agentId: 'a', showResult: true });
  let reads = 0;
  ui.api.scheduleOccurrenceSession = async (...args) => {
    assert.deepEqual(args.slice(0, 3), ['t', 'a', 'run']); reads++;
    return receipt;
  };
  const panel = () => ui.nodes().find(n => n.type === 'section');
  assert.equal(panel(), undefined);
  assert.equal(reads, 0);
  ui.buttons('查看执行结果')[0].props.onClick(); await ui.settle();
  assert.equal(ui.text(panel()), 'Final');
  ui.buttons('查看会话')[0].props.onClick(); await ui.settle();
  assert.match(ui.text(panel()), /Original request.*Progress.*Final/);
  assert.equal(reads, 1);
  ui.buttons('收起会话')[0].props.onClick(); await ui.settle();
  assert.equal(panel(), undefined);
});

test('interactive failures offer a draft, never an approval, and refuse a mismatched transcript', async () => {
  const drafts = [];
  const ui = sessionHarness({ item: { ...item, errorCode: 'interaction_required' }, agentId: 'a',
    taskPrompt: 'Revised', onNewChat: text => drafts.push(text) });
  ui.api.scheduleOccurrenceSession = async () => ({ ...receipt, occurrenceId: 'someone-else' });
  ui.buttons('在新对话中处理')[0].props.onClick();
  ui.buttons('查看会话')[0].props.onClick(); await ui.settle();
  assert.equal(ui.nodes().some(n => ui.text(n).includes('Original request')), false);
  ui.api.scheduleOccurrenceSession = async () => ({ ...receipt, question: { text: 'Which?', options: ['A', 'B'] } });
  ui.buttons('重试')[0].props.onClick(); await ui.settle();
  assert.deepEqual(ui.nodes().filter(n => n.type === 'li').map(ui.text), ['A', 'B']);
  assert.deepEqual(ui.nodes().filter(n => n.type === 'button').map(ui.text), ['收起会话', '在新对话中处理']);
  assert.deepEqual(drafts, ['Revised']);
  ui.buttons('在新对话中处理')[0].props.onClick();
  assert.deepEqual(drafts, ['Revised', 'Original request']);
});

test('closing an execution aborts the read and cannot show its delayed result', async () => {
  const ui = sessionHarness({ item, agentId: 'a', showResult: true });
  const pending = deferred();
  let signal;
  ui.api.scheduleOccurrenceSession = async (...args) => { signal = args.at(-1); return pending.promise; };
  ui.buttons('查看会话')[0].props.onClick(); await ui.settle();
  ui.buttons('收起会话')[0].props.onClick(); await ui.settle();
  assert.equal(signal.aborted, true);
  ui.api.scheduleOccurrenceSession = async () => ({ ...receipt, messages: [receipt.messages[0]] });
  ui.buttons('查看执行结果')[0].props.onClick(); await ui.settle();
  pending.resolve(receipt); await ui.settle();
  assert.match(ui.text(ui.nodes().find(n => n.type === 'section')), /尚无可显示/);
});

test('scheduled cloud tasks refresh when due without closing an open editor', async () => {
  const ui = harness(); await ui.ready();
  assert.ok(ui.intervals.size > 0, 'a waiting task needs a refresh timer before its first occurrence');
  ui.buttons('编辑')[0].props.onClick(); await ui.settle();
  const input = ui.nodes().find(node => node.type === 'textarea');
  input.props.onChange({ target: { value: 'Unsaved draft' } }); await ui.settle();
  const pending = deferred();
  ui.api.schedules = () => pending.promise;
  await ui.tick();
  assert.ok(ui.dialog(), 'background refresh must not unmount the editor');
  assert.equal(ui.nodes().find(node => node.type === 'textarea').props.value, 'Unsaved draft');
  pending.resolve({ items: ui.rows, availability: { readyAgentIds: ['ar-test'] } }); await ui.settle();
  assert.equal(ui.nodes().find(node => node.type === 'textarea').props.value, 'Unsaved draft');
});

test('switching or closing task details ignores the previous asynchronous response', async () => {
  const ui = harness(); await ui.ready();
  const a = deferred(), b = deferred();
  ui.api.scheduleOccurrences = id => id === 'a' ? a.promise : b.promise;
  ui.buttons('详情')[0].props.onClick(); await ui.settle();
  ui.buttons('详情')[1].props.onClick(); await ui.settle();
  b.resolve({ items: [{ occurrenceId: 'result-b', state: 'succeeded' }] }); await ui.settle();
  a.resolve({ items: [{ occurrenceId: 'result-a', state: 'failed' }] }); await ui.settle();
  assert.equal(ui.dialog().props.title, 'Task b');
  assert.match(ui.text(ui.dialog()), /result-b/);
  assert.doesNotMatch(ui.text(ui.dialog()), /result-a/);
});

test('a failed occurrence read is visible in task details instead of a false empty history', async () => {
  const ui = harness(); await ui.ready();
  ui.api.scheduleOccurrences = async () => { throw new Error('cloud temporarily unavailable'); };
  ui.buttons('详情')[0].props.onClick(); await ui.settle();
  assert.doesNotMatch(ui.text(ui.dialog()), /暂无执行记录/);
  assert.match(ui.text(ui.dialog()), /读取失败|无法读取/);
  assert.ok(ui.nodes().some(node => node.props.role === 'alert'));
});

test('history retains successful tasks and reports unavailable tasks instead of hiding failures', async () => {
  const ui = harness(); await ui.ready();
  ui.api.scheduleOccurrences = async id => {
    if (id === 'a') throw new Error('unavailable');
    return { items: [{ occurrenceId: 'result-b', state: 'succeeded' }] };
  };
  ui.buttons('执行记录')[0].props.onClick(); await ui.settle();
  assert.match(ui.nodes().map(ui.text).join(' '), /result-b/);
  assert.ok(ui.nodes().some(node => node.props.role === 'alert' && /读取失败|无法读取/.test(ui.text(node))), 'partial failure must be surfaced');
});

test('background reads do not overlap or query future tasks on every timer tick', async () => {
  const ui = harness();
  ui.rows.forEach(row => { row.nextRunAt = new Date(Date.now() + 60000).toISOString(); });
  await ui.ready();
  const previous = ui.calls.length;
  await ui.tick();
  assert.equal(ui.calls.length, previous, 'future tasks do not require repeated occurrence queries');
  ui.rows[0].nextRunAt = new Date(Date.now() - 1000).toISOString();
  ui.nodes().find(node => node.type === 'button' && node.props['aria-label'] === '刷新').props.onClick(); await ui.settle();
  const pending = deferred(); let reads = 0;
  ui.api.schedules = () => { reads++; return pending.promise; };
  await ui.tick(); await ui.tick();
  assert.equal(reads, 1, 'slow catalogue requests must not stack up');
  pending.resolve({ items: ui.rows }); await ui.settle();
});

test('the open detail updates to the terminal result on a refresh', async () => {
  const ui = harness(); await ui.ready();
  ui.api.scheduleOccurrences = async id => ({ items: [{ occurrenceId: `${id}-run`, state: 'running' }] });
  ui.buttons('详情')[0].props.onClick(); await ui.settle();
  assert.match(ui.text(ui.dialog()), /执行中/);
  ui.api.scheduleOccurrences = async id => ({ items: [{ occurrenceId: `${id}-run`, state: 'succeeded', trigger: 'schedule',
    agentVersionId: 'deployed-v4', sessionId: 'scheduled-session', runId: 'scheduled-response', resultText: 'Saved output' }] });
  await ui.tick();
  assert.doesNotMatch(ui.text(ui.dialog()), /执行中/);
  assert.match(ui.text(ui.dialog()), /执行成功/);
  assert.match(ui.text(ui.dialog()), /定时触发.*deployed-v4.*scheduled-session.*scheduled-response/);
  assert.equal(ui.nodes().find(node => node.props['data-schedule-occurrence'] === 'a-run').props['data-schedule-execution-state'], 'succeeded');
  assert.match(ui.text(ui.dialog()), /查看执行结果.*Saved output/);
});

test('closing a detail or changing execution scope ignores late failures and records', async () => {
  const ui = harness(); await ui.ready();
  const pending = deferred();
  ui.api.scheduleOccurrences = () => pending.promise;
  ui.buttons('详情')[0].props.onClick(); await ui.settle();
  ui.dialog().props.onClose(); await ui.settle();
  pending.reject(new Error('obsolete read')); await ui.settle();
  assert.equal(ui.dialog(), undefined);
  assert.equal(ui.nodes().some(node => node.props.role === 'alert' && /obsolete/.test(ui.text(node))), false);
  const late = deferred();
  ui.api.scheduleOccurrences = () => late.promise;
  ui.buttons('详情')[0].props.onClick(); await ui.settle();
  ui.nodes().find(node => node.type === 'StudioPageTabs').props.onChange('local'); await ui.settle();
  late.resolve({ items: [{ occurrenceId: 'cloud-only-result', state: 'succeeded' }] }); await ui.settle();
  assert.equal(ui.dialog(), undefined);
  assert.doesNotMatch(ui.nodes().map(ui.text).join(' '), /cloud-only-result/);
});

test('an entirely failed history shows an unavailable state and a retry can recover it', async () => {
  const ui = harness(); await ui.ready();
  ui.api.scheduleOccurrences = async () => { throw new Error('unavailable'); };
  ui.buttons('执行记录')[0].props.onClick(); await ui.settle();
  assert.ok(ui.nodes().some(node => node.type === 'EmptyState' && node.props.title === '执行记录暂时无法读取'));
  assert.equal(ui.nodes().some(node => node.type === 'EmptyState' && node.props.title === '暂无执行记录'), false);
  ui.api.scheduleOccurrences = async id => ({ items: [{ occurrenceId: `recovered-${id}`, state: 'succeeded' }] });
  ui.nodes().find(node => node.type === 'button' && node.props['aria-label'] === '刷新').props.onClick(); await ui.settle();
  assert.match(ui.nodes().map(ui.text).join(' '), /recovered-a/);
  assert.equal(ui.nodes().some(node => node.props.role === 'alert'), false);
});

const cloudAgent = id => ({ metadata: { id, name: `Cloud ${id}` } });
const scopedTask = (agentId, id) => ({ ...task(id), target: { agentId } });
const scopedAvailability = agentId => ({ catalogReadable: true, triggerActive: true, readyAgentIds: [agentId] });

test('embedded automation reads and manages only the current cloud Agent', async () => {
  const cloudId = 'ar-cloud-selected';
  const ui = harness({ embedded: true, agent: cloudAgent(cloudId) });
  const reads = [], occurrences = [], writes = [];
  ui.api.schedules = async (agentId, scope) => {
    reads.push([agentId, scope]);
    return { items: [scopedTask(cloudId, 'own'), scopedTask('ar-cloud-other', 'foreign')], availability: scopedAvailability(cloudId) };
  };
  ui.api.agents = async () => { assert.fail('embedded automation must not list the workspace Agent catalog'); };
  ui.api.scheduleOccurrences = async (...args) => { occurrences.push(args); return { items: [] }; };
  ui.api.createSchedule = async (...args) => { writes.push(['create', ...args]); };
  ui.api.updateSchedule = async (...args) => { writes.push(['update', ...args]); };
  ui.api.runSchedule = async (...args) => { writes.push(['run', ...args]); };
  ui.api.deleteSchedule = async (...args) => { writes.push(['delete', ...args]); };
  await ui.settle();
  assert.deepEqual(reads, [[cloudId, 'cloud']]);
  assert.deepEqual(occurrences, [['own', cloudId, 'cloud']]);
  assert.equal(ui.nodes().some(node => node.type === 'StudioPageTabs' || node.props['aria-label'] === '按 Agent 筛选'), false);
  assert.doesNotMatch(ui.nodes().map(ui.text).join(' '), /Task foreign|DSH 原生/);
  ui.buttons('新建自动化')[0].props.onClick(); await ui.settle();
  assert.match(ui.text(ui.dialog()), new RegExp(`Cloud ${cloudId}`));
  assert.equal(ui.nodes().filter(node => node.type === 'select').length, 1, 'only the schedule type is selectable');
  ui.buttons('取消')[0].props.onClick(); await ui.settle();
  assert.equal(ui.nodes().some(node => node.props['aria-label'] === '使用模板 每日简报'), false);
  ui.buttons('新建自动化')[0].props.onClick(); await ui.settle();
  ui.nodes().find(node => node.props['aria-label'] === '使用模板 每日简报').props.onClick(); await ui.settle();
  assert.equal(ui.nodes().find(node => node.props.placeholder === '例如：每日工作摘要').props.value, '每日工作摘要');
  ui.nodes().find(node => node.props.placeholder === '例如：每日工作摘要').props.onChange({ target: { value: 'New cloud task' } });
  ui.nodes().find(node => node.type === 'textarea').props.onChange({ target: { value: 'Perform the scheduled check' } }); await ui.settle();
  ui.nodes().find(node => node.type === 'form').props.onSubmit({ preventDefault() {} }); await ui.settle();
  ui.nodes().find(node => node.props.role === 'switch').props.onClick(); await ui.settle();
  ui.buttons('执行一次')[0].props.onClick(); await ui.settle();
  ui.nodes().find(n => n.type === 'MenuItemButton' && ui.text(n) === '删除').props.onSelect(); await ui.settle();
  assert.deepEqual(writes.map(entry => [entry[0], entry[1], entry.at(-1)]), [
    ['create', cloudId, 'cloud'], ['update', cloudId, 'cloud'], ['run', cloudId, 'cloud'], ['delete', cloudId, 'cloud'],
  ]);
  assert.deepEqual(writes.slice(1).map(entry => entry[2]), ['own', 'own', 'own']);
  assert.ok(reads.every(([agentId, scope]) => agentId === cloudId && scope === 'cloud'));
});

test('switching the cloud Agent ignores late requests and cancels the old delete confirmation', async () => {
  const a = 'ar-cloud-a', b = 'ar-cloud-b';
  const delayedRead = deferred(), confirm = deferred(), reads = [], deletes = [];
  const ui = harness({ embedded: true, agent: cloudAgent(a) }, () => confirm.promise);
  ui.api.schedules = async agentId => {
    reads.push(agentId);
    if (agentId === a && reads.length > 1) return delayedRead.promise;
    return { items: [scopedTask(agentId, agentId)], availability: scopedAvailability(agentId) };
  };
  ui.api.deleteSchedule = async (...args) => { deletes.push(args); };
  await ui.settle();
  ui.nodes().find(n => n.type === 'MenuItemButton' && ui.text(n) === '删除').props.onSelect();
  await ui.tick();
  await ui.changeProps({ embedded: true, agent: cloudAgent(b) });
  delayedRead.resolve({ items: [scopedTask(a, 'obsolete')], availability: scopedAvailability(a) });
  confirm.resolve(true); await ui.settle();
  assert.deepEqual(reads, [a, a, b]);
  assert.deepEqual(deletes, []);
  assert.match(ui.nodes().map(ui.text).join(' '), /Task ar-cloud-b/);
  assert.doesNotMatch(ui.nodes().map(ui.text).join(' '), /Task ar-cloud-a|Task obsolete/);
});

test('legacy local automation keeps existing task controls without cloud or creation affordances', async () => {
  const ui = harness({ legacyLocalOnly: true });
  const reads = [], writes = [];
  ui.api.schedules = async (...args) => {
    reads.push(args);
    return { items: ui.rows, nativeItems: [{title: 'Native task'}], availability: { triggerActive: true } };
  };
  ui.api.runSchedule = async (...args) => { writes.push(args); };
  await ui.settle();
  assert.deepEqual(reads, [[undefined, 'local']]);
  assert.equal(ui.nodes().some(node => node.type === 'StudioPageTabs'), false);
  assert.equal(ui.buttons('新建自动化').length, 0);
  assert.doesNotMatch(ui.nodes().map(ui.text).join(' '), /Native task|DSH 原生|从常用任务开始/);
  assert.ok(ui.buttons('编辑').length);
  ui.buttons('执行一次')[0].props.onClick(); await ui.settle();
  assert.deepEqual(writes, [['ar-test', 'a', undefined]]);
});

test('a cloud Agent without a scheduling contract can be changed and retried without blocking a later supported response', async () => {
  const id = 'ar-cloud-codex';
  let back = false;
  const ui = harness({ embedded: true, agent: { ...cloudAgent(id), spec: { runtime: { type: 'codex' } } }, onBack: () => { back = true; } });
  let availability = { catalogReadable: true, schedulerEnabled: true, readyAgentIds: [] };
  ui.api.schedules = async () => ({ items: [], availability });
  await ui.settle();
  const state = () => ui.nodes().find(node => node.type === 'EmptyState').props;
  assert.match(state().detail, /Codex Agent.*调度服务/);
  assert.doesNotMatch(state().detail, /DSH Native Harness/);
  assert.equal(ui.buttons('新建自动化').length, 0);
  ui.buttons('选择其他智能体')[0].props.onClick();
  assert.equal(back, true);
  availability.schedulerEnabled = false;
  ui.buttons('重新加载')[0].props.onClick(); await ui.settle();
  assert.match(state().title, /尚未开放云端调度/);
  availability = scopedAvailability(id);
  ui.buttons('重新加载')[0].props.onClick(); await ui.settle();
  ui.buttons('新建自动化')[0].props.onClick(); await ui.settle();
  assert.match(ui.text(ui.dialog()), /Cloud ar-cloud-codex/);
});

test('embedded catalog distinguishes confirmed empty, denied, failed and filtered results with working recovery actions', async () => {
  const id = 'ar-console', ui = harness({ embedded: true, agent: cloudAgent(id) });
  const state = () => ui.nodes().find(node => node.type === 'EmptyState').props;
  let result = { items: [], availability: { catalogReadable: false, readIssue: 'permission' }, warnings: ['private diagnostic'] };
  ui.api.schedules = async () => result;
  await ui.settle();
  assert.equal(state().illustration, 'permission');
  assert.doesNotMatch(ui.nodes().map(ui.text).join(' '), /全部任务 0|常用模板|private diagnostic|新建自动化/);
  result.availability.readIssue = 'load';
  ui.buttons('重新加载')[0].props.onClick(); await ui.settle();
  assert.equal(state().illustration, 'load');
  result = {};
  ui.buttons('重新加载')[0].props.onClick(); await ui.settle();
  assert.equal(state().illustration, 'load');
  result = { items: [], availability: { catalogReadable: true, schedulerEnabled: true, readyAgentIds: [] } };
  ui.buttons('重新加载')[0].props.onClick(); await ui.settle();
  assert.match(state().title, /无法新建自动化/);
  assert.match(state().detail, /云端运行/);
  result = { items: [scopedTask(id, 'weekly')], availability: scopedAvailability(id) };
  ui.buttons('重新加载')[0].props.onClick(); await ui.settle();
  ui.nodes().find(node => node.props['aria-label'] === '搜索自动化').props.onChange({ target: { value: 'no match' } });
  await ui.settle(); assert.equal(state().illustration, 'search');
  ui.buttons('清除搜索')[0].props.onClick(); await ui.settle();
  assert.equal(ui.nodes().some(node => node.type === 'EmptyState'), false);
});

test('cloud workspace keeps navigation when every task read fails and can reload the catalog', async () => {
  const ui = harness();
  ui.api.schedules = async (_, scope) => scope === 'cloud'
    ? { items: [], warnings: ['private diagnostic'], availability: { catalogReadable: false, readIssue: 'permission' } }
    : { items: [], availability: {} };
  await ui.ready();
  assert.equal(ui.nodes().find(node => node.type === 'EmptyState').props.illustration, 'permission');
  assert.ok(ui.nodes().some(node => node.type === 'StudioPageTabs'));
  assert.equal(ui.buttons('全部任务 0').length, 0);
  ui.api.schedules = async () => ({ items: [task('recovered')], availability: scopedAvailability('ar-test') });
  ui.buttons('重新加载')[0].props.onClick(); await ui.settle();
  assert.ok(ui.nodes().some(node => ui.text(node).includes('Task recovered')));
});

test('KSXC setup and read-only policy reflect the current cloud deployment', async () => {
  const id = 'ar-ksxc';
  const ui = harness({ embedded: true, agent: { ...cloudAgent(id), spec: { runtime: { type: 'ksxc' } } } });
  let availability = { catalogReadable: true, schedulerEnabled: true, readyAgentIds: [], unavailableReason: 'ksxc_identity_required' };
  ui.api.schedules = async () => ({ items: [], availability });
  await ui.settle();
  const empty = () => ui.nodes().find(node => node.type === 'EmptyState').props;
  assert.match(empty().detail, /IAM/);
  availability.unavailableReason = 'ksxc_connection_required';
  ui.buttons('重新加载')[0].props.onClick(); await ui.settle();
  assert.match(empty().detail, /KSXC/);
  assert.equal(ui.buttons('新建自动化').length, 0);
  availability = { ...scopedAvailability(id), readOnlyAgentIds: [id] };
  ui.buttons('重新加载')[0].props.onClick(); await ui.settle();
  ui.buttons('新建自动化')[0].props.onClick(); await ui.settle();
  assert.match(ui.text(ui.dialog()), /只读.*审批.*暂停/);
});

test('uncertain runs show recovery IDs and require confirmation before resuming', async () => {
  const id = 'ar-cloud-codex', confirmations = [], updates = [];
  const ui = harness({ embedded: true, agent: cloudAgent(id) }, async options => {
    confirmations.push(options); return confirmations.length > 1;
  });
  const row = { ...scopedTask(id, 'one'), enabled: false, disabledReason: 'execution_result_unknown' };
  ui.api.schedules = async () => ({ items: [row], availability: scopedAvailability(id) });
  ui.api.updateSchedule = async (...args) => updates.push(args);
  ui.api.scheduleOccurrences = async () => ({ items: [{ taskId: 'one', occurrenceId: 'occ-one', state: 'failed',
    sessionId: 'session-one', commandId: 'command-one', errorCode: row.disabledReason, detail: 'internal error text' }] });
  await ui.settle();
  assert.equal(ui.buttons('执行一次')[0].props.disabled, true);
  ui.buttons('执行记录').at(-1).props.onClick(); await ui.settle();
  const content = ui.nodes().map(ui.text).join(' ');
  assert.match(content, /先核对云端会话/);
  assert.match(content, /session-one.*command-one/);
  assert.doesNotMatch(content, /internal error text/);
  const resume = () => ui.nodes().find(node => node.props.role === 'switch').props.onClick();
  resume(); await ui.settle();
  assert.equal(updates.length, 0);
  assert.match(confirmations[0].detail, /结果尚未确认/);
  resume(); await ui.settle();
  assert.equal(updates.length, 1);
  assert.equal(updates[0][2].enabled, true);
});
