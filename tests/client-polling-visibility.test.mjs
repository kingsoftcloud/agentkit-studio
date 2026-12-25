import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createCloudSessionPage } from '../src/client/pages/cloud-session.mjs';
import { createDeliveryPages } from '../src/client/pages/delivery.mjs';
import { createCloudSessionStatus } from '../src/client/dsh/cloud-status.mjs';
import { createCloudTraceList } from '../src/client/pages/cloud-trace-list.mjs';
import { createLocalEvaluationView } from '../src/client/pages/local-evaluation-view.mjs';
import { createEvaluationPage } from '../src/client/pages/evaluation.mjs';
import { createLocalEvaluationRunQuery } from '../src/client/pages/local-evaluation-run-query.mjs';
import { pageEvaluationRuns } from '../src/evaluation-run-list.mjs';
import { installSessionLocations } from '../src/client/dsh/session-location.mjs';
import { cloudTaskState, createAnswerDrafts } from '../src/client/dsh/cloud-task.mjs';
import { createObservabilityPage } from '../src/client/pages/observability.mjs';
import { createLocalTraceConversation } from '../src/client/components/local-trace-conversation.mjs';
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

test('cloud traces pin the service window across pages, retain the selected page on return and discard superseded requests', async () => {
  const runtime = createHookRuntime(), requests = [];
  const Page = createCloudTraceList({ ui: { React: runtime.React }, hostRemote: {
    cloudAgentSessions: async () => ({}),
    cloudAgentTraces: (payload, signal) => new Promise(resolve => requests.push({ payload, signal, resolve })),
  } });
  const opened = [];
  const agentId = 'cloud-a', props = { agentId, agentName: '工单助手', onOpenTrace: selection => opened.push(selection) };
  const window = { StartTime: '2026-12-03T01:02:03.987654321Z', EndTime: '2026-12-10T01:02:03.987654321Z' };
  const respond = (req, id) => req.resolve({ AgentId: agentId, ...window,
    Page: req.payload.Page, PageSize: req.payload.PageSize, Total: 24, Traces: [{ TraceId: id, SessionId: 's-1' }] });
  const find = pred => walk(runtime.tree()).find(pred);
  const pager = () => find(node => node.props.label === '云端链路');
  await runtime.settle(Page, props);
  assert.deepEqual(requests[0].payload, { AgentId: agentId, Page: 1, PageSize: 20, IncludeUsage: true, SortBy: 'StartedAt', SortOrder: 'DESC', OnlyAbnormal: false, TimeRange: 'LAST_7_DAYS' });
  const searchField = () => find(node => node.props['aria-label'] === 'Trace ID');
  find(node => node.type === 'button' && node.props.onClick && !node.props['aria-label']).props.onClick();
  await runtime.settle(Page, props);
  find(node => node.props.onSelect && node.props.onBack).props.onSelect('s-1');
  await runtime.settle(Page, props);
  assert.equal(requests[0].signal.aborted, true);
  assert.equal(requests[1].payload.SessionId, 's-1');
  respond(requests[1], 'trace-first');
  await runtime.settle(Page, props);
  pager().props.onChange(2);
  await runtime.settle(Page, props);
  assert.deepEqual(requests[2].payload, { AgentId: agentId, Page: 2, PageSize: 20, IncludeUsage: true, SortBy: 'StartedAt', SortOrder: 'DESC', OnlyAbnormal: false, SessionId: 's-1', ...window });
  respond(requests[2], 'trace-older');
  await runtime.settle(Page, props);
  const traceButton = id => find(node => node.type === 'button' && node.props['aria-label'] === id);
  const button = traceButton('trace-older');
  let focused = 0;
  const element = { focus() { focused++; } };
  button.props.onClick({ currentTarget: element });
  assert.deepEqual(opened, [{ agentId, agentName: props.agentName, trace: { TraceId: 'trace-older', SessionId: 's-1' } }]);
  await runtime.settle(Page, { ...props, visible: false });
  assert.equal(focused, 0);
  await runtime.settle(Page, props);
  assert.equal(pager().props.page, 2);
  assert.equal(searchField().props.value, '');
  assert.equal(focused, 1);
  assert.equal(requests.length, 3);
  pager().props.onSizeChange(10);
  await runtime.settle(Page, props);
  assert.deepEqual(requests[3].payload, { AgentId: agentId, Page: 1, PageSize: 10, IncludeUsage: true, SortBy: 'StartedAt', SortOrder: 'DESC', OnlyAbnormal: false, SessionId: 's-1', ...window });
  find(node => node.props.type === 'checkbox').props.onChange({ target: { checked: true } });
  await runtime.settle(Page, props);
  assert.equal(requests[3].signal.aborted, true);
  assert.deepEqual(requests[4].payload, { AgentId: agentId, Page: 1, PageSize: 10, IncludeUsage: true, SortBy: 'StartedAt', SortOrder: 'DESC', OnlyAbnormal: false, RunStatus: 'FAILED', SessionId: 's-1', TimeRange: 'LAST_7_DAYS' });
  respond(requests[4], 'trace-abnormal');
  respond(requests[3], 'stale');
  await runtime.settle(Page, props);
  assert.ok(traceButton('trace-abnormal'));
  assert.equal(traceButton('stale'), undefined);
});

test('cloud abnormal shortcut and status filter select the same failed runs before pagination', async () => {
  const runtime = createHookRuntime();
  const props = { agentId: 'cloud-a' };
  const traces = [
    { TraceId: 'quality', RunStatus: 'SUCCEEDED', AnomalyStatus: 'QUALITY_ANOMALY' },
    { TraceId: 'timeout', RunStatus: 'TIMEOUT', AnomalyStatus: 'SYSTEM_FAILURE' },
    ...Array.from({ length: 21 }, (_, i) => ({ TraceId: 'failure-' + i, RunStatus: 'FAILED', AnomalyStatus: 'UNKNOWN' })),
  ];
  const Page = createCloudTraceList({ ui: { React: runtime.React }, hostRemote: {
    cloudAgentTraces: async ({ AgentId, RunStatus, OnlyAbnormal, Page, PageSize }) => {
      const rows = traces.filter(row => (!RunStatus || row.RunStatus === RunStatus)
        && (!OnlyAbnormal || row.AnomalyStatus !== 'UNKNOWN'));
      return { AgentId, Page, PageSize, Total: rows.length, Traces: rows.slice((Page - 1) * PageSize, Page * PageSize),
        StartTime: '2026-12-03T00:00:00Z', EndTime: '2026-12-10T00:00:00Z' };
    },
  } });
  const find = pred => walk(runtime.tree()).find(node => pred(node.props))?.props;
  const toggle = () => find(p => p.type === 'checkbox');
  const status = () => find(p => p['aria-label'] === '筛选运行状态');
  const pager = () => find(p => p.label === '云端链路');
  await runtime.settle(Page, props);
  toggle().onChange({ target: { checked: true } });
  await runtime.settle(Page, props);
  assert.equal(status().value, 'FAILED');
  assert.equal(pager().total, 21);
  assert.ok(find(p => p['aria-label'] === 'failure-0'));
  assert.equal(find(p => p['aria-label'] === 'quality'), undefined);
  pager().onChange(2);
  await runtime.settle(Page, props);
  assert.ok(find(p => p['aria-label'] === 'failure-20'));
  status().onChange({ target: { value: 'SUCCEEDED' } });
  await runtime.settle(Page, props);
  assert.equal(toggle().checked, false);
  assert.equal(pager().page, 1);
  assert.ok(find(p => p['aria-label'] === 'quality'));
  status().onChange({ target: { value: 'FAILED' } });
  await runtime.settle(Page, props);
  assert.equal(toggle().checked, true);
  toggle().onChange({ target: { checked: false } });
  await runtime.settle(Page, props);
  assert.equal(status().value, 'all');
  assert.equal(pager().total, traces.length);
});

test('local conversation reads discard late responses and reject a different trace or agent', async () => {
  const runtime = createHookRuntime(), requests = [];
  const { useTraceConversation } = createLocalTraceConversation(runtime.React, {
    traceConversation: (traceId, agentId, signal) => new Promise(resolve => requests.push({ traceId, agentId, signal, resolve })),
  });
  const first = { traceId: 'a', agentId: 'local' }, second = { ...first, traceId: 'b' };
  const messages = [{ role: 'user', text: 'turn b' }];
  const useTurn = ({ traceId, agentId, enabled }) => useTraceConversation(traceId, agentId, enabled);
  await runtime.settle(useTurn, { ...first, enabled: false });
  assert.equal(requests.length, 0);
  await runtime.settle(useTurn, first);
  await runtime.settle(useTurn, first);
  assert.equal(requests.length, 1);
  await runtime.settle(useTurn, second);
  assert.equal(requests[0].signal.aborted, true);
  requests[1].resolve({ ...second, messages });
  requests[0].resolve({ ...first, messages: [] });
  await runtime.settle(useTurn, second);
  assert.deepEqual(runtime.tree().conversation, { ...second, messages });
  const third = { ...first, traceId: 'c' };
  await runtime.settle(useTurn, third);
  requests[2].resolve({ ...third, agentId: 'other-agent', messages });
  await runtime.settle(useTurn, third);
  assert.equal(runtime.tree().conversation, null);
  assert.equal(runtime.tree().failed, true);
});

function mountCloudSessionPicker(managedCloudSessions, agent = { id: 'ar-cloud' }, cloudSessionTitlePreview, cloudExecutionPolicy, cloudSessionSummary) {
  const runtime = createHookRuntime(), window = new EventTarget();
  const props = { agent };
  const Page = createCloudSessionPage({ ui: { React: runtime.React },
    hostRemote: { managedCloudSessions, cloudSessionTitlePreview, cloudExecutionPolicy, cloudSessionSummary }, window });
  return {
    settle: () => runtime.settle(Page, props),
    online: () => window.dispatchEvent(new Event('online')),
    picker: () => walk(runtime.tree()).find(node => node.type === 'select'),
    heading: () => walk(runtime.tree()).find(node => node.type === 'h1')?.children[0],
    search: () => walk(runtime.tree()).find(node => node.type === 'input' && node.props.type === 'search'),
    text: label => walk(runtime.tree()).some(node => node.children.includes(label)),
    button: label => walk(runtime.tree()).find(node => node.type === 'button'
      && (node.props['aria-label'] === label || walk(node).some(child => child.children.includes(label)))),
  };
}

async function mountMobileConversation(observeCloudNativeDsh, onRead) {
  const root = createHookRuntime(), conversation = createHookRuntime();
  const window = Object.assign(new EventTarget(), { document: new EventTarget(), navigator: { onLine: true } });
  const agent = { id: 'ar-cloud', carrier: 'native-mobile', sessionId: 'platform-session' };
  let reads = 0;
  const hostRemote = {
    managedCloudSessions: async () => ({ sessions: [{ sessionId: agent.sessionId, title: '已有会话' }] }),
    cloudSession: async (_query, signal) => {
      reads++;
      if (onRead) return onRead(signal);
      return { status: 'idle', events: [], cursor: { source: 'runtime', historyEpoch: 'epoch', seq: 1 } };
    },
    observeCloudNativeDsh,
  };
  let hooks = root.React;
  const React = { ...hooks, useEffect: (...args) => hooks.useEffect(...args),
    useState: initial => hooks.useState(initial), useRef: initial => hooks.useRef(initial) };
  const Page = createCloudSessionPage({ ui: { React }, hostRemote, window });
  await root.settle(Page, { agent, resumeConversation: true });
  const child = walk(root.tree()).find(node => node.props.sessionId === agent.sessionId);
  assert.ok(child);
  hooks = conversation.React;
  const settle = () => conversation.settle(child.type, child.props);
  await settle();
  const text = label => walk(conversation.tree()).some(node => node.children.includes(label));
  return { window, settle, text, reads: () => reads, connected: () => text('DSH 原生连接') };
}

test('an offline refresh cannot delay or overwrite the reconnected mobile session', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = [];
  const view = await mountMobileConversation(async () => ({ available: true, cursor: 1 }),
    signal => new Promise(resolve => pending.push({ resolve, signal })));
  assert.equal(pending.length, 1);
  view.window.navigator.onLine = false;
  view.window.dispatchEvent(new Event('offline'));
  assert.ok(pending[0].signal.aborted);
  view.window.navigator.onLine = true;
  view.window.dispatchEvent(new Event('online'));
  await view.settle();
  assert.equal(pending.length, 2);
  pending[1].resolve({ status: 'idle', invocationId: null, events: [] });
  await view.settle();
  assert.ok(view.text('空闲'));
  pending[0].resolve({ status: 'waiting', invocationId: 'stale-turn', events: [] });
  await view.settle();
  assert.ok(view.text('空闲'));
  assert.equal(view.text('等待中'), false);
});

test('unsupported native observation backs off without blocking history and probes again on foreground', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let attempts = 0;
  const view = await mountMobileConversation(async () => {
    if (++attempts <= 2) throw Object.assign(new Error(), { code: 'RUNTIME_ACTION_UNSUPPORTED', status: 404 });
    return { available: true, cursor: 3 };
  });
  assert.equal(attempts, 1);
  t.mock.timers.tick(59_999);
  await view.settle();
  assert.ok(view.reads() > 1);
  assert.equal(attempts, 1);
  t.mock.timers.tick(1);
  await view.settle();
  assert.equal(attempts, 2);
  view.window.document.dispatchEvent(new Event('visibilitychange'));
  await view.settle();
  assert.equal(attempts, 3);
  assert.ok(view.connected());
});

test('mobile observation retries transient errors, pauses both reads offline and resumes on reconnect', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let attempts = 0;
  const view = await mountMobileConversation(async () => {
    if (++attempts === 1) throw Object.assign(new Error(), { status: 502 });
    return { available: true, cursor: 7 };
  });
  t.mock.timers.tick(2_000);
  await view.settle();
  assert.equal(attempts, 2);
  assert.ok(view.connected());
  const reads = view.reads();
  view.window.navigator.onLine = false;
  view.window.dispatchEvent(new Event('offline'));
  view.window.document.dispatchEvent(new Event('visibilitychange'));
  t.mock.timers.tick(45_000);
  await view.settle();
  assert.equal(view.connected(), false);
  assert.equal(view.reads(), reads);
  assert.equal(attempts, 2);
  view.window.navigator.onLine = true;
  view.window.dispatchEvent(new Event('online'));
  await view.settle();
  assert.ok(view.reads() > reads);
  assert.equal(attempts, 3);
  assert.ok(view.connected());
});

test('the mobile cloud directory shows the session heading and the Agent sandbox before opening a session', async () => {
  const requests = [];
  const view = mountCloudSessionPicker(async () => ({ sessions: [{ sessionId: 'existing-session', title: '项目会话' }] }),
    { id: 'ar-cloud', carrier: 'native-mobile', name: '验收 Agent' }, undefined, async ({ agentId }) => {
      requests.push(agentId);
      if (requests.length === 1) return { modes: ['read-only', 'workspace-write'], defaultMode: 'workspace-write' };
      throw Object.assign(new Error('Unknown mobile action'), { status: 404 });
    });
  await view.settle();
  assert.equal(view.heading(), '会话列表');
  assert(view.button('项目会话'));
  assert(view.text('验收 Agent'));
  assert(view.text('沙箱等级'));
  assert(view.text('工作区内修改'));
  view.online();
  await view.settle();
  assert.deepEqual(requests, ['ar-cloud', 'ar-cloud']);
  assert(view.text('等级未提供'));
  assert.equal(view.text('工作区内修改'), false);
  view.search().props.onChange({ target: { value: 'EXISTING-SESSION' } });
  await view.settle();
  assert(view.button('项目会话'));
  view.search().props.onChange({ target: { value: '没有匹配的标题' } });
  await view.settle();
  assert.equal(view.button('项目会话'), undefined);
  assert(view.text('暂无匹配会话'));
});

async function loadMobileRemote() {
  const entry = fileURLToPath(new URL('../src/mobile/remote.mjs', import.meta.url));
  const { outputFiles: [module] } = await build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'browser', write: false });
  const { createMobileRemote } = await import('data:text/javascript;base64,' + Buffer.from(module.contents).toString('base64'));
  return createMobileRemote;
}

test('mobile read deadlines bound a stalled session lookup without replaying it or timing out writes', async t => {
  const createMobileRemote = await loadMobileRemote();
  const deadline = new AbortController(), caller = new AbortController();
  const timeout = t.mock.method(AbortSignal, 'timeout', () => deadline.signal);
  const agentId = 'ar-cloud', sessionId = 'existing-session';
  const calls = [];
  const remote = createMobileRemote({ origin: 'https://mobile.example.test', doFetch: async (url, { signal }) => {
    if (url.pathname.endsWith('/targets')) return Response.json({ targets: [{ id: agentId, kind: 'cloud' }] });
    const action = url.pathname.split('/').at(-1);
    calls.push(action);
    if (action === 'CreateSession') {
      assert.equal(signal, caller.signal);
      return Response.json({ Code: 0, Data: { Session: { SessionId: sessionId, AgentId: agentId } } });
    }
    assert.equal(action, 'GetSession');
    assert.notEqual(signal, caller.signal);
    assert.equal(timeout.mock.calls.at(-1).arguments[0], 10_000);
    deadline.abort(new DOMException('connection stalled', 'TimeoutError'));
    signal.throwIfAborted();
  } });
  await remote.targets();
  await assert.rejects(remote.cloudSessionSummary({ agentId, sessionId }, caller.signal), { name: 'TimeoutError' });
  assert.equal(caller.signal.aborted, false);
  await remote.createCloudSession({ agentId }, caller.signal);
  assert.deepEqual(calls, ['GetSession', 'CreateSession']);
});

test('leaving a mobile session link aborts its in-flight ownership check', async () => {
  const createMobileRemote = await loadMobileRemote();
  const agentId = 'ar-cloud', caller = new AbortController();
  const remote = createMobileRemote({ origin: 'https://mobile.example.test', doFetch: async (url, { signal }) => {
    if (url.pathname.endsWith('/targets')) return Response.json({ targets: [{ id: agentId, kind: 'cloud' }] });
    assert.ok(url.pathname.endsWith('/GetSession'));
    caller.abort();
    signal.throwIfAborted();
  } });
  await remote.targets();
  await assert.rejects(remote.cloudSessionSummary({ agentId, sessionId: 's1' }, caller.signal), { name: 'AbortError' });
});

test('mobile desktop launches stay on the paired device origin even when another target is returned', async () => {
  const createMobileRemote = await loadMobileRemote();
  const id = 'pc-' + 'a'.repeat(48);
  const other = 'pc-' + 'b'.repeat(48);
  const computer = { kind: 'studio', id, origin: 'https://' + id + '.studio.example.test:8443' };
  const legacy = { kind: 'studio', id: 'office', origin: 'https://office.example.test' };
  const remote = createMobileRemote({ origin: 'https://mobile.example.test:8443', doFetch: async url =>
    url.pathname.endsWith('/targets') ? Response.json({ targets: [computer, legacy, { ...computer, id: other }] })
      : Response.json({ url: legacy.origin + '/_studio/launch#' + 'c'.repeat(43) }) });
  assert.deepEqual(await remote.targets(), [computer, legacy]);
  await assert.rejects(remote.launchStudio(other), { status: 404 });
  await assert.rejects(remote.launchStudio(id), { status: 502 });
});

test('mobile sandbox reads recover from temporary bootstrap faults without replaying writes or ignoring cancellation', async () => {
  const createMobileRemote = await loadMobileRemote();
  const agentId = 'ar-cloud';
  const calls = [];
  const responses = [502, 200, 403, 503, 503, 503, 504];
  const remote = createMobileRemote({ origin: 'https://mobile.example.test', doFetch: async url => {
    if (url.pathname.endsWith('/targets')) return Response.json({ targets: [{ id: agentId, kind: 'cloud' }] });
    calls.push(url.pathname.split('/').at(-1));
    const status = responses.shift();
    if (status !== 200) return Response.json({}, { status });
    return Response.json({ Code: 0, Data: { AgentId: agentId, ExecutionPolicy: {
      Format: 'agentkit.execution-policy/v1', Modes: ['read-only'], DefaultMode: 'read-only',
    } } });
  } });
  await remote.targets();
  const read = signal => remote.cloudExecutionPolicy({ agentId }, signal);
  assert.deepEqual(await read(), { modes: ['read-only'], defaultMode: 'read-only' });
  await assert.rejects(read(), { status: 403 });
  assert.equal(calls.length, 3);
  await assert.rejects(read(), { status: 503 });
  assert.equal(calls.length, 6);
  const stop = new AbortController();
  const pending = read(stop.signal);
  await new Promise(resolve => setImmediate(resolve));
  stop.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.deepEqual(calls, Array(7).fill('GetExecutionPolicy'));
});

test('a paired mobile Agent keeps its directory usable while restoring authored title previews', async () => {
  const createMobileRemote = await loadMobileRemote();
  const agentId = 'ar-cloud';
  const sessionId = 'recent-ab1234';
  const olderId = 'older-session-abc';
  const origin = 'https://mobile.example.test';
  const requests = [];
  const history = Promise.withResolvers();
  const remote = createMobileRemote({ origin, doFetch: async (url, options) => {
    const body = JSON.parse(options.body);
    requests.push([url.pathname, body]);
    if (url.pathname.endsWith('/targets')) return Response.json({ targets: [{ id: agentId, kind: 'cloud' }] });
    if (url.pathname.endsWith('/GetSession')) return Response.json({ Code: 0, Data: { Session: {
      SessionId: body.SessionId, AgentId: body.SessionId === olderId ? agentId : 'ar-other', UpdatedAt: '2026-11-10T06:00:00Z',
    } } });
    if (url.pathname.endsWith('/ListSessionMessages') && body.SessionId === olderId) {
      const first = body.AfterSeqId === 0;
      return Response.json({ Code: 0, Data: { SessionId: olderId, HasMore: !first, Messages: [
        { SessionId: olderId, Role: 'user', Content: { text: first ? '较早的对话标题' : '发送的最新消息' } },
      ] } });
    }
    if (url.pathname.endsWith('/ListSessionMessages')) return history.promise;
    return Response.json({ Code: 0, Data: {
      Total: 4,
      Sessions: [{ AgentId: agentId, SessionId: 'existing-session', Title: '项目会话' },
        { AgentId: agentId, SessionId: 'untitled-7', FirstPrompt: '  手机上的验收记录  ' },
        { AgentId: agentId, SessionId: sessionId, LastPrompt: '后续消息不应取代会话标题', UpdatedAt: '2026-12-07T12:00:00Z' },
        { AgentId: 'ar-other', SessionId: 'unrelated-session', Title: '其他 Agent 会话' }],
    } });
  } });
  await remote.targets();
  const view = mountCloudSessionPicker(remote.managedCloudSessions, { id: agentId, carrier: 'native-mobile', sessionId }, remote.cloudSessionTitlePreview);
  await view.settle();
  assert.equal(requests.length, 3);
  assert.equal(requests[1][0], '/agentengine/mobile/v1/agents/ar-cloud/actions/ListSessions');
  assert.deepEqual({ AgentId: requests[1][1].AgentId, Page: requests[1][1].Page }, { AgentId: agentId, Page: 1 });
  assert.deepEqual(requests[2], ['/agentengine/mobile/v1/agents/ar-cloud/actions/ListSessionMessages', {
    AgentId: agentId, SessionId: sessionId, Limit: 6, IncludeReasoning: false, IncludeToolEvents: false, IncludeAttachments: false, AfterSeqId: 0,
  }]);
  assert.equal(view.picker(), undefined);
  assert(view.button('项目会话'));
  assert(view.button('手机上的验收记录'));
  assert(view.button('会话 AB1234'));
  assert.equal(view.button('其他 Agent 会话'), undefined);

  history.resolve(Response.json({ Code: 0, Data: { SessionId: sessionId, Messages: [
    { SessionId: sessionId, Role: 'user', Content: { text: '  跟进手机\n配对反馈  ' } },
    { SessionId: sessionId, Role: 'user', Content: { text: '发送的最新消息' } },
    { SessionId: sessionId, Role: 'assistant', Content: { text: 'Agent 的回复' } },
    { SessionId: 'unrelated-session', Role: 'user', Content: { text: '其他会话的消息' } },
  ] } }));
  await view.settle();
  assert.equal(view.button('会话 AB1234'), undefined);
  assert.equal(view.button('继续上次会话'), view.button('跟进手机 配对反馈'));
  assert.equal(view.button('其他会话的消息'), undefined);
  view.button('继续上次会话').props.onClick();
  await view.settle();
  assert.equal(view.heading(), '跟进手机 配对反馈');
  assert.equal(requests.length, 3);

  view.button('会话列表').props.onClick();
  await view.settle();
  assert.deepEqual(requests.slice(3), [requests[1]]);
  assert(view.button('跟进手机 配对反馈'));
  view.search().props.onChange({ target: { value: '手机上的验收' } });
  await view.settle();
  assert(view.button('手机上的验收记录'));
  assert.equal(view.button('跟进手机 配对反馈'), undefined);

  const older = mountCloudSessionPicker(remote.managedCloudSessions, { id: agentId, carrier: 'native-mobile', sessionId: olderId },
    remote.cloudSessionTitlePreview, undefined, remote.cloudSessionSummary);
  await older.settle();
  assert.equal(older.button('继续上次会话'), older.button('较早的对话标题'));
  assert(older.button('较早的对话标题'));
  const olderRequests = requests.filter(([, body]) => body.SessionId === olderId);
  assert.deepEqual(olderRequests.map(([path, body]) => [path.split('/').at(-1), body.AfterSeqId]), [
    ['GetSession', undefined], ['ListSessionMessages', 0],
  ]);
  await assert.rejects(remote.cloudSessionSummary({ agentId, sessionId: 'another-session' }), { code: 'CLOUD_SESSION_NOT_FOUND' });
});

test('cloud session picker retries a failed read on reconnect and leaves the successful result alone', async () => {
  const requests = [];
  const view = mountCloudSessionPicker(async request => {
    requests.push(request);
    if (requests.length === 1) throw new TypeError('Failed to fetch');
    return { sessions: [{ sessionId: 'resumed-session' }], hasMore: false };
  });
  await view.settle();
  assert.equal(view.picker().props.disabled, true);
  assert.equal(view.button('重试列表').props.disabled, false);

  view.online();
  await view.settle();
  assert.deepEqual(requests, [{ agentId: 'ar-cloud', page: 1 }, { agentId: 'ar-cloud', page: 1 }]);
  assert.equal(view.picker().props.disabled, false);
  assert.deepEqual(view.picker().children.map(option => option.props.value), ['', 'resumed-session']);
  assert.equal(view.button('重试列表'), undefined);

  view.online();
  await view.settle();
  assert.equal(requests.length, 2, 'an online event must not refresh an already loaded list');
});

test('cloud session picker retries the in-flight page after reconnect and ignores its stale response', async () => {
  const firstPage = { sessionId: 'existing-session' }, recovered = { sessionId: 'next-session' };
  const delayed = Promise.withResolvers(), requests = [];
  const view = mountCloudSessionPicker(async ({ page }, signal) => {
    requests.push({ page, signal });
    if (page === 1) return { sessions: [firstPage], hasMore: true };
    if (requests.length === 2) return delayed.promise;
    return { sessions: [recovered], hasMore: false };
  });
  await view.settle();
  view.picker().props.onChange({ target: { value: firstPage.sessionId } });
  view.button('更多会话').props.onClick();
  await view.settle();
  assert.deepEqual(requests.map(request => request.page), [1, 2]);
  assert.equal(requests[1].signal.aborted, false);

  view.online();
  delayed.resolve({ sessions: [{ sessionId: 'stale-session' }], hasMore: true });
  await Promise.resolve();
  await Promise.resolve();
  await view.settle();
  assert.deepEqual(requests.map(request => request.page), [1, 2, 2]);
  assert.equal(requests[1].signal.aborted, true);
  assert.deepEqual(view.picker().children.map(option => option.props.value), ['', firstPage.sessionId, recovered.sessionId]);
  assert.equal(view.picker().props.value, firstPage.sessionId);
  assert.equal(view.button('更多会话'), undefined);
});

test('Agent detail opens observations for exactly the selected source and can clear the focus', async () => {
  const runtime = createHookRuntime();
  const components = ['OperationalPageHeading', 'EmptyState', 'Metric', 'OperationalBars', 'OperationalPager', 'OperationalTable', 'OperationalToolbar', 'ResourceDialog', 'StudioPageTabs', 'StudioSubnav'];
  const cloud = { traceId: 'cloud-trace', agentId: 'agent-a', executionLocation: 'cloud', sessionId: 'cloud-session',
    runId: 'response-from-cloud', status: 'completed', provenance: { responseId: 'response-from-cloud' }, durationMs: 125,
    spans: [{ spanId: 'root', name: 'run' }, { spanId: 'tool', name: 'lookup' }],
    events: [{ event_type: 'run.started' }, { event_type: 'tool.started', spanId: 'tool' }],
    tokenUsage: { inputTokens: 0, outputTokens: 42, totalTokens: 42 } };
  const local = { traceId: 'local-trace', agentId: 'agent-a', executionLocation: 'local', sessionId: 'local-session',
    spans: [{ spanId: 'root', name: 'run' }], events: [{ event_type: 'turn.input' }] };
  const unrelated = { traceId: 'other-trace', agentId: 'agent-b', executionLocation: 'cloud' };
  const requests = [], opened = [];
  const receipts = [cloud, local, unrelated];
  let sessionIds = ['local-session'];
  const capture = (kind, query, result) => {
    requests.push([kind, Object.fromEntries(new URLSearchParams(query))]);
    return Promise.resolve(result);
  };
  const Page = createObservabilityPage({
    ui: { React: runtime.React, BRAND: {}, buttonStyle: () => ({}), inputStyle: () => ({}), operationalStatus: value => value, ...Object.fromEntries(components.map(name => [name, name])) },
    hostRemote: {
      traces: query => capture('list', query, { items: receipts }),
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
  const eventFeed = () => walk(find('ResourceDialog')).find(node => node.type?.name === 'TraceEvents');
  find('StudioPageTabs').props.onChange('events');
  await runtime.settle(Page, localProps);
  assert.equal(eventFeed().props.trace, local);
  assert.equal(eventFeed().props.span, undefined);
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
  const failure = { ...cloud, traceId: 'failed-cloud', status: 'failed' };
  const error = { ...cloud, traceId: 'error-cloud', status: 'ERROR' };
  receipts.push(failure, error, { ...cloud, traceId: 'canceled-cloud', status: 'canceled' },
    { ...cloud, traceId: 'interrupted-cloud', status: 'interrupted' },
    { ...cloud, traceId: 'pending-cloud', status: 'unconfirmed' });
  const beforeCloudPanel = requests.length;
  await runtime.settle(Page, embedded);
  assert.deepEqual(requests.slice(beforeCloudPanel), [
    ['list', { range: '24h', agentId: 'agent-a', executionLocation: 'cloud', retained: 'true' }],
  ]);
  assert.equal(find('OperationalTable').props.onRowClick, undefined);
  assert.equal(find('Metric'), undefined);
  assert.equal(find('OperationalBars'), undefined);
  assert.deepEqual(find('OperationalTable').props.columns.map(column => column.id), ['run', 'session', 'status', 'startedAt', 'duration', 'action']);
  assert.equal(find('OperationalTable').props.columns[0].cell(cloud).children[0], 'response-from-cloud');
  const abnormalities = () => walk(runtime.tree()).find(node => node.type === 'input' && node.props.type === 'checkbox');
  abnormalities().props.onChange({ target: { checked: true } });
  await runtime.settle(Page, embedded);
  assert.equal(abnormalities().props.checked, true);
  assert.deepEqual(find('OperationalTable').props.rows, [failure, error]);
  abnormalities().props.onChange({ target: { checked: false } });
  await runtime.settle(Page, embedded);
  assert.equal(find('OperationalTable').props.rows.length, 6);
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
    return [label, value?.type === 'span' ? value.children.at(-1) : value];
  }));
  assert.deepEqual(facts, { 状态: '已完成', 执行位置: '云端 · 本机留存凭据', 'Agent ID': 'agent-a', 'Session ID': 'cloud-session', '云端响应 ID': 'response-from-cloud',
    耗时: '125 ms', '输入 Tokens': 0, '输出 Tokens': 42, '总 Tokens': 42 });
  find('StudioPageTabs').props.onChange('spans');
  await runtime.settle(Page, embedded);
  walk(find('ResourceDialog')).find(node => node.type === 'button' && walk(node).some(child => child.children.includes('lookup'))).props.onClick();
  await runtime.settle(Page, embedded);
  walk(find('ResourceDialog')).find(node => node.props.ariaLabel === 'Span 详情视图').props.onChange('events');
  await runtime.settle(Page, embedded);
  assert.equal(eventFeed().props.span, cloud.spans[1]);
  find('StudioPageTabs').props.onChange('events');
  await runtime.settle(Page, embedded);
  assert.equal(eventFeed().props.trace, cloud);
  assert.equal(eventFeed().props.span, undefined);

  const localWorkbench = { focus: { ...localProps.focus }, embedded: true };
  await runtime.settle(Page, localWorkbench);
  await walk(runtime.tree()).find(node => node.type === 'button' && node.props['aria-label'] === local.traceId).props.onClick();
  await runtime.settle(Page, localWorkbench);
  const tabs = () => find('StudioPageTabs').props;
  assert.equal(tabs().value, 'summary');
  assert.deepEqual(tabs().items.map(item => item.label), ['摘要', '事件', '轨迹']);
  for (const id of ['events', 'trajectory']) {
    tabs().onChange(id);
    await runtime.settle(Page, localWorkbench);
    assert.equal(tabs().value, id);
    assert.ok(walk(find('ResourceDialog')).some(node => node.props.trace === local));
  }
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
  const close = walk(drawer).find(node => node.props['aria-label'] === '关闭');
  assert.equal(close.props.autoFocus, true);
  assert.equal(close.props['data-studio-no-drag'], true);
  close.props.onClick();
  assert.equal(closed, 1);
  panel.props.onKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.equal(closed, 2);
  const first = { tabIndex: 0, focus() { focused = true; } }, last = { tabIndex: 0 };
  const currentTarget = { querySelectorAll: () => [first, last, { tabIndex: -1 }] };
  panel.props.onKeyDown({ key: 'Tab', target: last, currentTarget, preventDefault() {} });
  assert.equal(focused, true);
});

test('scoped local observations offer the actual DSH session even without a Trace', async () => {
  const runtime = createHookRuntime();
  const components = ['OperationalPageHeading', 'EmptyState', 'Metric', 'OperationalBars', 'OperationalPager', 'OperationalTable', 'OperationalToolbar', 'ResourceDialog', 'StudioPageTabs', 'StudioSubnav'];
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
  assert.equal(localPanel.children[0].props.className, 'ak-observe-metrics');
  assert.deepEqual(walk(localPanel).find(node => node.props.className === 'ak-observe-metrics').children.map(card => card.children[0].children[0]),
    ['运行次数', '完成率', '平均耗时（s）', 'Token 用量']);
  assert.deepEqual(walk(localPanel).filter(node => node.type === 'th').map(node => node.children[0].children[0]),
    ['Trace ID', '状态', '耗时（s）', 'Tokens']);
  const ranges = walk(localPanel).find(node => node.type === 'StudioSubnav' && node.props.ariaLabel === '时间范围').props;
  assert.equal(ranges.variant, 'segmented');
  ranges.onChange(ranges.items.find(item => item.label === '近 30 天').id);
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

test('local sessions page independently of traces and keep older sessions accessible', async () => {
  const runtime = createHookRuntime();
  const agentId = 'ar-local-0123456789abcdef';
  const props = { embedded: true, focus: { section: 'observe', agentId, source: 'local' } };
  const sessions = Array.from({ length: 23 }, (_, index) => ({
    id: 'session-' + index, blank: false, projectionValues: { agentPreset: 'agentkit-studio-agent-' + agentId + '-r1' },
  }));
  const byId = Object.fromEntries(sessions.map(row => [row.id, row]));
  let snapshot = { phase: 'ready', ids: sessions.map(row => row.id), byId };
  let notify, opened, reads = 0;
  const Page = createObservabilityPage({
    ui: { React: runtime.React, OperationalTable: 'table', operationalStatus: value => value },
    actions: {
      sessionListSnapshot: () => snapshot, subscribeSessionList(fn) { notify = fn; return () => {}; },
      openSession(id) { opened = id; },
    },
    hostRemote: {
      tracesOverview: async () => ({}),
      traces: async () => { reads++; return { items: sessions.map(row => ({ agentId, traceId: 'trace-' + row.id })) }; },
    },
    window: {}, document: {},
  });
  const region = () => walk(runtime.tree()).find(node => node.props['aria-label'] === '关联的本地会话');
  const table = () => walk(region()).find(node => node.type === 'table').props;
  const pager = () => walk(region()).find(node => node.props.label === '本地会话').props;
  await runtime.settle(Page, props);
  assert.deepEqual(table().rows, sessions.slice(0, 20));
  assert.equal(pager().total, 23);
  pager().onChange(2);
  await runtime.settle(Page, props);
  assert.deepEqual(table().rows, sessions.slice(20));
  table().columns.find(column => column.id === 'open').cell(table().rows[0]).props.onClick();
  assert.equal(opened, 'session-20');
  assert.ok(walk(runtime.tree()).some(node => node.props['aria-label'] === 'trace-session-0'));
  pager().onSizeChange(10);
  await runtime.settle(Page, props);
  assert.deepEqual(table().rows, sessions.slice(0, 10));
  pager().onChange(3);
  await runtime.settle(Page, props);
  snapshot = { ...snapshot, ids: snapshot.ids.slice(0, 17) };
  notify();
  await runtime.settle(Page, props);
  assert.equal(pager().page, 2);
  assert.equal(pager().total, 17);
  assert.deepEqual(table().rows, sessions.slice(10, 17));
  snapshot = { ...snapshot, ids: sessions.map(row => row.id) };
  notify();
  await runtime.settle(Page, props);
  assert.equal(pager().page, 2);
  assert.deepEqual(table().rows, sessions.slice(10, 20));
  assert.equal(reads, 1);
});

test('local status filtering follows running turns through cancellation, including an open drawer', async () => {
  const runtime = createHookRuntime();
  const agentId = 'ar-local-0123456789abcdef';
  const props = { embedded: true, focus: { section: 'observe', agentId, source: 'local' } };
  const document = { hidden: false }, timers = new Set(), details = [];
  const row = (traceId, status) => ({ traceId, agentId, status, executionLocation: 'local' });
  const history = [row('old-cancel', 'CANCELLED'), row('failed', 'failed'), row('done', 'completed')];
  let items = history, notify, running = false, reads = 0, listUnavailable = false;
  const Page = createObservabilityPage({
    ui: { React: runtime.React, ResourceDialog: 'drawer', StudioPageTabs: 'tabs', operationalStatus: value => value },
    actions: {
      subscribeSessionList(fn) { notify = fn; return () => {}; },
      sessionListSnapshot: () => ({ phase: 'ready', ids: ['s'], byId: { s: { id: 's', blank: false, running,
        projectionValues: { agentPreset: 'agentkit-studio-agent-' + agentId + '-r1' } } } }),
    },
    window: { setInterval(fn) { timers.add(fn); return fn; }, clearInterval: fn => timers.delete(fn) }, document,
    hostRemote: {
      tracesOverview: async () => ({}),
      traces: async () => {
        reads++;
        if (listUnavailable) throw new Error('List temporarily unavailable');
        return { items };
      },
      trace: async id => { details.push(id); return { ...items.find(item => item.traceId === id), events: [{ event_type: 'run.canceled' }] }; },
    },
  });
  const settle = () => runtime.settle(Page, props);
  const find = label => walk(runtime.tree()).find(node => node.props['aria-label'] === label);
  const filter = async value => { find('运行状态').props.onChange({ target: { value } }); await settle(); };
  const visible = () => items.filter(item => find(item.traceId)).map(item => item.traceId);
  await settle();
  const canceled = find('运行状态').children.find(node => node.children.includes('已取消'));
  assert.ok(canceled);
  await filter(canceled.props.value);
  assert.deepEqual(visible(), ['old-cancel']);
  await filter('failed');
  assert.deepEqual(visible(), ['failed']);
  await filter('all');
  assert.equal(timers.size, 0);
  running = true;
  notify();
  await settle();
  assert.equal(timers.size, 1);
  const before = reads;
  document.hidden = true;
  for (const tick of timers) tick();
  await settle();
  assert.equal(reads, before);
  items = [row('live-turn', 'running'), ...history];
  document.hidden = false;
  for (const tick of timers) tick();
  await settle();
  await filter('active');
  assert.deepEqual(visible(), ['live-turn']);
  await find('live-turn').props.onClick();
  await settle();
  walk(runtime.tree()).find(node => node.type === 'tabs').props.onChange('events');
  await settle();
  assert.match(JSON.stringify(runtime.tree()), /运行中.*结束后/);
  items = [row('live-turn', 'canceled'), ...history];
  // The final Session notification may race a transient host read failure.
  running = false;
  listUnavailable = true;
  notify();
  await settle();
  assert.deepEqual(visible(), ['live-turn']);
  assert.match(JSON.stringify(runtime.tree()), /暂时显示上次的观测数据/);
  assert.equal(timers.size, 1);
  listUnavailable = false;
  for (const tick of timers) await tick();
  await settle();
  assert.deepEqual(visible(), []);
  assert.doesNotMatch(JSON.stringify(runtime.tree()), /暂时显示上次的观测数据/);
  assert.equal(details.at(-1), 'live-turn');
  assert.equal(walk(runtime.tree()).find(node => node.props.trace)?.props.trace.events[0].event_type, 'run.canceled');
  await filter(canceled.props.value);
  assert.deepEqual(visible(), ['live-turn', 'old-cancel']);
  assert.equal(timers.size, 0);
});

test('local trace links shorten long IDs while searching and opening the full trace', async () => {
  const runtime = createHookRuntime();
  const traceId = 'dsh_' + '1234567890abcdef'.repeat(4);
  const rows = [traceId, 'short-trace'].map(id => ({ traceId: id, agentId: 'agent', executionLocation: 'local' }));
  const requested = [];
  const Page = createObservabilityPage({
    ui: { React: runtime.React, Tooltip: 'Tooltip', buttonStyle: () => ({}), operationalStatus: value => value },
    hostRemote: { traces: async () => ({ items: rows }), tracesOverview: async () => ({}),
      trace: async id => { requested.push(id); return rows.find(row => row.traceId === id); } },
    document: {},
  });
  const props = { embedded: true, focus: { section: 'observe', agentId: 'agent', source: 'local' } };
  await runtime.settle(Page, props);
  const link = id => walk(runtime.tree()).find(node => node.type === 'button' && node.props['aria-label'] === id);
  assert.deepEqual(link('short-trace').children, ['short-trace']);
  assert.deepEqual(link(traceId).children, ['dsh_12345678…90abcdef']);
  assert.equal(walk(runtime.tree()).find(node => node.type === 'Tooltip').props.label, traceId);
  walk(runtime.tree()).find(node => node.props['aria-label'] === '搜索 Trace 或 Run').props.onChange({ target: { value: traceId } });
  await runtime.settle(Page, props);
  assert.equal(link('short-trace'), undefined);
  await link(traceId).props.onClick();
  assert.deepEqual(requested, [traceId]);
});

test('local evaluation controls query the Host page and keep counts, scores and filters in their proper scope', async () => {
  const runtime = createHookRuntime();
  const View = createLocalEvaluationView({ React: runtime.React, StudioSubnav: 'nav', EmptyState: 'empty' });
  const base = { agentId: 'agent', summary: { totalCases: 2, passedCases: 0, failedCases: 2 } };
  const runs = [{ ...base, id: 'old', createdAt: '2026-01-01', status: 'failed' },
    { ...base, id: 'new', createdAt: '2026-01-02', status: 'running', progress: { current: 1 } },
    ...Array.from({ length: 21 }, (_, i) => ({ ...base, id: `archive-${i}`, status: 'completed', createdAt: `2025-11-${String(i + 1).padStart(2, '0')}` }))];
  const requests = [], document = { hidden: true };
  let poll;
  const useRuns = createLocalEvaluationRunQuery({ React: runtime.React, document,
    window: { setInterval(callback) { poll = callback; return callback; }, clearInterval() {} },
    hostRemote: { async evaluationRuns(raw) {
      const query = Object.fromEntries(new URLSearchParams(raw));
      requests.push(query);
      return pageEvaluationRuns(runs.filter(row => row.agentId === query.agentId), query);
    } } });
  const props = { evalsets: [{ id: 'suite', name: '回归集', version: 2, caseCount: 2 }], sets: { tools() {}, actions() {} }, targets: [], unavailable: [] };
  const Page = () => View({ ...props, runList: useRuns('agent', props.targets) });
  const settle = () => runtime.settle(Page);
  const find = (type, label) => walk(runtime.tree()).find(node => node.type === type && node.props['aria-label'] === label);
  const cells = () => walk(runtime.tree()).find(node => node.type === 'tbody').children.map(row => row.children.map(td => td.children[0]));
  await settle();
  assert.deepEqual(requests, [{ agentId: 'agent', view: 'summary', page: '1', pageSize: '20', order: 'desc' }]);
  assert.equal(cells().length, 20);
  assert.deepEqual(cells().slice(0, 2).map(row => [row[0].children[0], row[4], row[5]]), [['new', '— —', '1/2'], ['old', '0.0', '2/2']]);
  find('button', '运行记录 下一页').props.onClick();
  await settle();
  assert.equal(requests.at(-1).page, '2');
  assert.deepEqual(cells().map(row => row[0].children[0]), ['archive-2', 'archive-1', 'archive-0']);
  assert.equal(find('button', '第 2 页').props['aria-current'], 'page');
  const reads = requests.length;
  poll(); await settle();
  assert.equal(requests.length, reads);
  document.hidden = false;
  poll(); await settle();
  assert.equal(requests.length, reads + 1);
  assert.equal(requests.at(-1).page, '2', 'a run outside the visible page keeps the current page polling');
  find('select', '每页显示数量').props.onChange({ target: { value: '10' } });
  await settle();
  assert.equal(requests.at(-1).pageSize, '10');
  assert.equal(requests.at(-1).page, '1');
  assert.equal(cells().length, 10);
  find('button', '按开始时间排序').props.onClick();
  await settle();
  assert.equal(requests.at(-1).order, 'asc');
  assert.equal(cells()[0][0].children[0], 'archive-0');
  const statusOptions = () => walk(find('select', '评测状态')).filter(node => node.type === 'option');
  const expectedStatuses = ['all', 'pending', 'queued', 'admitting', 'running', 'succeeded', 'passed',
    'completed', 'partial', 'failed', 'error', 'skipped', 'interrupted'];
  assert.deepEqual(statusOptions().map(option => option.props.value), expectedStatuses);
  assert.equal(new Set(statusOptions().map(option => option.children[0])).size, expectedStatuses.length);
  find('select', '评测状态').props.onChange({ target: { value: 'pending' } });
  await settle();
  assert.equal(requests.at(-1).status, 'pending');
  assert.equal(cells()[0][0], '没有符合条件的记录。');
  assert.deepEqual(statusOptions().map(option => option.props.value), expectedStatuses);
  find('select', '评测状态').props.onChange({ target: { value: 'failed' } });
  await settle();
  assert.equal(cells().length, 1);
  assert.equal(cells()[0][0].children[0], 'old');
  assert.equal(requests.at(-1).status, 'failed');
  const metrics = walk(find('div', '评测指标')).filter(node => node.type === 'strong');
  assert.deepEqual(metrics.map(node => node.children[0]), ['23', '1', '0', '1']);
  find('input', '搜索运行记录').props.onChange({ target: { value: 'new' } });
  await settle();
  assert.equal(requests.at(-1).q, 'new');
  assert.equal(cells()[0][0], '没有符合条件的记录。');
  walk(runtime.tree()).find(node => node.type === 'nav').props.onChange('sets');
  await settle();
  assert.equal(cells()[0][0].children[0], '回归集');
  assert.equal(cells()[0][1], 'v2');
});

test('changing pages discards late evaluation responses and keeps the new page visible', async () => {
  const runtime = createHookRuntime(), requests = [];
  const useRuns = createLocalEvaluationRunQuery({ React: runtime.React, window: {}, document: {}, hostRemote: {
    evaluationRuns: (query, signal) => new Promise(resolve => requests.push({ query: new URLSearchParams(query), signal, resolve })),
  } });
  const Page = () => useRuns('agent', []);
  const pageResult = page => ({ page, pageSize: 20, total: 60, items: [{ id: 'result-' + page, agentId: 'agent' }], stats: { total: 60, active: 0 } });
  const settle = () => runtime.settle(Page);
  await settle();
  requests[0].resolve(pageResult(1)); await settle();
  runtime.tree().change({ page: 2 }); await settle();
  assert.deepEqual(runtime.tree().rows, []);
  runtime.tree().change({ page: 3 }); await settle();
  assert.deepEqual(requests.map(call => call.query.get('page')), ['1', '2', '3']);
  assert.equal(requests[1].signal.aborted, true);
  requests[2].resolve(pageResult(3)); await settle();
  requests[1].resolve(pageResult(2)); await settle();
  assert.equal(runtime.tree().page, 3);
  assert.deepEqual(runtime.tree().rows, [{ id: 'result-3', agentId: 'agent' }]);
});

test('local evaluation polling keeps page two and late details cannot reopen the drawer', async () => {
  const runtime = createHookRuntime(), timers = new Set(), pending = Promise.withResolvers();
  const runs = Array.from({ length: 23 }, (_, index) => ({ id: 'run-' + index, agentId: 'local', status: index ? 'partial' : 'running' }));
  const pages = [];
  const Page = createEvaluationPage({ ui: { React: runtime.React, ResourceDialog: 'dialog' }, document: { hidden: false },
    window: { setInterval(fn) { timers.add(fn); return fn; }, clearInterval: fn => timers.delete(fn) },
    hostRemote: {
      evaluationTargets: async () => [], evaluationSets: async () => [],
      evaluationRuns: async query => {
        const result = pageEvaluationRuns(runs, Object.fromEntries(new URLSearchParams(query)));
        pages.push(result.page);
        return result;
      },
      evaluationRun: () => pending.promise,
    } });
  const settle = () => runtime.settle(Page, { agentId: 'local' });
  const view = () => runtime.tree().props;
  const dialog = () => walk(view().dialogs).find(node => node.type === 'dialog');
  await settle();
  view().runList.change({ page: 2 }); await settle();
  for (const poll of [...timers]) poll();
  await settle();
  assert.deepEqual(pages, [1, 2, 2]);
  assert.equal(view().runList.page, 2);
  const row = view().runList.rows[0];
  view().onOpen(row); await settle();
  dialog().props.onClose(); await settle();
  pending.resolve(row); await settle();
  assert.equal(dialog(), undefined);
  view().runList.change({ status: 'partial' }); await settle();
  assert.equal(view().runList.page, 1);
  assert.equal(view().runList.total, 22);
});

test('a scoped legacy run opens before targets load and continues updating after leaving the visible page', async () => {
  const runtime = createHookRuntime(), timers = new Set(), document = { hidden: false };
  const listed = { id: 'legacy', agentId: 'agent', targetId: 'build', status: 'running' };
  let items = [listed], detail = { id: 'legacy', targetId: 'build', status: 'running', cases: [] }, detailReads = 0;
  const catalog = Promise.withResolvers();
  const Page = createEvaluationPage({ ui: { React: runtime.React, ResourceDialog: 'dialog' }, document,
    window: { setInterval(fn) { timers.add(fn); return fn; }, clearInterval: fn => timers.delete(fn) },
    hostRemote: {
      evaluationTargets: () => catalog.promise, evaluationSets: async () => ({ items: [] }),
      evaluationRuns: async () => ({ items, page: 1, pageSize: 20, total: 21, stats: { total: 21, active: detail.status === 'running' ? 1 : 0 } }),
      evaluationRun: async id => { assert.equal(id, 'legacy'); detailReads++; return detail; },
    } });
  const settle = () => runtime.settle(Page, { agentId: 'agent' });
  const tick = async () => { for (const poll of [...timers]) poll(); await settle(); };
  const view = () => runtime.tree().props;
  const drawer = () => walk(view().dialogs);
  const shown = () => drawer().find(node => node.props.run)?.props.run;
  await settle();
  view().onOpen(view().runList.rows[0]); await settle();
  assert.deepEqual(view().targets, []);
  assert.equal(shown()?.id, 'legacy');

  items = [{ ...listed, id: 'more-recent' }];
  view().runList.refresh(); await settle();
  assert.deepEqual(view().runList.rows.map(row => row.id), ['more-recent']);
  const reads = detailReads;
  document.hidden = true; await tick();
  assert.equal(detailReads, reads);
  document.hidden = false;
  detail = { ...detail, status: 'succeeded', cases: [{ id: 'completed-case' }] };
  await tick();
  assert.equal(shown()?.status, 'succeeded');
  assert.deepEqual(shown().cases, [{ id: 'completed-case' }]);
  const completedReads = detailReads;
  await tick();
  assert.equal(detailReads, completedReads, 'completed details stop polling');

  drawer().find(node => node.type === 'dialog').props.onClose(); await settle();
  items = [listed]; view().runList.refresh(); await settle();
  detail = { ...detail, targetId: 'unrelated-build' };
  view().onOpen(view().runList.rows[0]); await settle();
  assert.equal(shown(), undefined, 'list scope must not authorize a different Build');
  assert.ok(drawer().find(node => node.props.role === 'alert'));
  catalog.resolve({ items: [] }); await settle();
});

test('an older Host collection is scoped by Agent and Build before local filtering or pagination', async () => {
  const runtime = createHookRuntime(), requests = [];
  const records = [
    { id: 'current', agentId: 'agent', status: 'succeeded', createdAt: '2026-04-02' },
    { id: 'legacy', targetId: 'owned-build', status: 'failed', createdAt: '2026-04-01' },
    { id: 'other-agent', agentId: 'other', targetId: 'owned-build', status: 'failed' },
    { id: 'other-build', targetId: 'other-build', status: 'failed' },
  ];
  const useRuns = createLocalEvaluationRunQuery({ React: runtime.React, window: {}, document: {}, hostRemote: {
    async evaluationRuns(raw) {
      const query = new URLSearchParams(raw);
      requests.push(query);
      return { items: records.filter(row => !query.has('status') || row.status === query.get('status')) };
    },
  } });
  const Page = () => useRuns('agent', [{ id: 'owned-build' }]);
  const settle = () => runtime.settle(Page);
  await settle();
  assert.deepEqual(runtime.tree().rows.map(row => row.id), ['current', 'legacy']);
  const reads = requests.length;
  runtime.tree().change({ page: 2, pageSize: 1 }); await settle();
  assert.equal(runtime.tree().page, 2);
  assert.deepEqual(runtime.tree().rows.map(row => row.id), ['legacy']);
  runtime.tree().change({ status: 'failed' }); await settle();
  assert.equal(requests.length, reads, 'query controls reuse the old Host snapshot');
  assert.deepEqual(runtime.tree().rows.map(row => row.id), ['legacy']);
  assert.equal(runtime.tree().total, 1);
  assert.equal(runtime.tree().stats.total, 2);
  assert.deepEqual(runtime.tree().statuses, ['failed', 'succeeded']);
  runtime.tree().refresh(); await settle();
  assert.equal(requests.length, reads + 1);
  assert.equal(requests.at(-1).has('status'), false, 'refresh reads all statuses before filtering');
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

test('sidebar icons and hover text follow each session binding and omit ambiguous rows', () => {
  const components = {};
  installSessionLocations({ slots: {
    inject: (_, mount) => mount(),
    register: ({ name }, render) => { components[name] = render; },
  } }, h);
  const byId = {
    local: { projectionValues: { agentPreset: 'agentkit-studio-agent-ar-local-0123456789abcdef-r2-build_123' } },
    team: { projectionValues: { agentPreset: 'agentkit-studio-agent-team-role-0123456789abcdef01234567-r1' } },
    cloud: { projectionValues: { agentPreset: 'agentkit-studio-agent-ar-20261214113952-5a0fdd4a-r1-deployment_1' } },
    custom: { projectionValues: { agentPreset: 'default' } },
    blank: { blank: true, projectionValues: { agentPreset: 'agentkit-studio-agent-ar-123-r2' } },
  };
  const render = (seat, sessionId) => components['sidebar.session.row.' + seat]({ sessionId, useSessions: select => select({ byId }) });
  for (const [id, label] of [['local', '本地智能体'], ['team', '本地智能体'], ['cloud', '云端智能体']]) {
    assert.equal(render('trailing', id).props['aria-label'], label);
    assert.ok(render('hover', id).children.includes(label));
  }
  byId.local.projectionValues = byId.cloud.projectionValues;
  assert.equal(render('trailing', 'local').props['aria-label'], '云端智能体');
  delete byId.local.projectionValues;
  for (const id of ['local', 'custom', 'blank', 'missing']) {
    assert.equal(render('trailing', id), null);
    assert.equal(render('hover', id), null);
  }
});

test('local session header follows the bound preset without probing cloud resources', async () => {
  const runtime = createHookRuntime();
  let reads = 0, agentPreset;
  const probe = async () => { reads++; return { items: [] }; };
  const Component = createCloudSessionStatus({
    ui: { React: runtime.React, buttonStyle: () => ({}) }, document: {},
    hostRemote: { agents: probe, traces: probe, cloudChatReadiness: probe },
  });
  const useSessions = selector => selector({ byId: { session: { projectionValues: { agentPreset } } } });
  const props = { sessionId: 'session', useSessions };
  for (const preset of ['agentkit-studio-agent-ar-local-0123456789abcdef-r2', 'agentkit-studio-agent-ar-local-0123456789abcdef-r2-build_123', 'agentkit-studio-agent-team-role-0123456789abcdef01234567-r1', 'default']) {
    agentPreset = preset;
    await runtime.settle(Component, props);
    const label = walk(runtime.tree()).find(node => node.type === 'svg' && node.props['aria-label'] === '本地智能体');
    assert.equal(Boolean(label), preset !== 'default');
  }
  assert.equal(reads, 0);
});

test('a missing cloud catalog row preserves the binding icon without offering an empty receipt dialog', async () => {
  const runtime = createHookRuntime();
  const Component = createCloudSessionStatus({
    ui: { React: runtime.React, buttonStyle: () => ({}) }, document: {},
    hostRemote: { agents: async () => ({ items: [] }) },
  });
  const useSessions = select => select({ byId: { cloud: { projectionValues: { agentPreset: 'agentkit-studio-agent-ar-123-r1' } } } });
  await runtime.settle(Component, { sessionId: 'cloud', useSessions });
  assert.ok(walk(runtime.tree()).some(node => node.props['aria-label'] === '云端智能体'));
  assert.equal(walk(runtime.tree()).some(node => node.type === 'button'), false);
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
  assert.match(button.props['aria-label'], /云端智能体 · 托管.*查看执行凭据/);
  assert.equal(button.children[0].props['data-studio-location'], 'cloud');
  button.props.onClick();
  await runtime.settle(CloudSessionStatus, props);
  assert.equal(reads, 1, 'opening the dialog reads the latest receipt immediately');
  await interval(); await runtime.settle(CloudSessionStatus, props);
  assert.equal(reads, 1, 'a hidden tab must not poll execution receipts');
  document.hidden = false;
  await interval(); await runtime.settle(CloudSessionStatus, props);
  assert.equal(reads, 2, 'a visible tab resumes polling');
});

test('cloud header isolates late session reads, holds unknown operations and releases only its own block', async () => {
  const runtime = createHookRuntime(), window = new EventTarget(), document = new EventTarget();
  const blocks = new Map(), reads = [], agentId = 'ar-recovery', presetId = 'agentkit-studio-agent-ar-recovery-r1';
  const composerBlocks = {
    storeFor: id => ({ getSnapshot: () => blocks.get(id) }),
    set: (id, block) => block ? blocks.set(id, block) : blocks.delete(id),
  };
  const hostRemote = {
    agents: async () => ({ items: [] }),
    cloudChatReadiness: (id, signal) => new Promise(resolve => reads.push({ id, signal,
      reply: (status, sessionId = id) => resolve({ sessionId, agentId, presetId, recovery: { status, traceId: 'trace-' + id } }) })),
  };
  const Component = createCloudSessionStatus({ ui: { React: runtime.React, ResourceDialog: 'dialog', buttonStyle: () => ({}) },
    document, window, hostRemote, setInterval: () => 1, clearInterval() {} });
  const render = (sessionId, agentPreset = presetId) => runtime.settle(Component, { sessionId, composerBlocks,
    useSessions: select => select({ byId: { [sessionId]: { projectionValues: { agentPreset } } } }) });
  const label = () => walk(runtime.tree()).flatMap(node => node.children.filter(child => typeof child === 'string')).join(' ');
  await render('a');
  await render('b');
  assert.equal(reads[0].signal.aborted, true);
  reads[1].reply('unconfirmed');
  reads[0].reply('waiting_for_approval');
  await render('b');
  assert.match(label(), /结果待核对/);
  assert.doesNotMatch(label(), /等待审批/);
  assert.equal(blocks.has('a'), false);
  assert.match(blocks.get('b').reason, /核对/);
  window.dispatchEvent(new Event('agentkit-studio:connection-reset'));
  await render('b');
  reads[2].reply('completed', 'a');
  await render('b');
  assert.match(label(), /云端不可用/);
  const foreign = { reason: '其他插件' };
  blocks.set('b', foreign);
  await render('local', 'agentkit-studio-agent-ar-local-draft-r1');
  assert.equal(blocks.get('b'), foreign);
  assert.equal(reads.length, 3);
  assert.doesNotMatch(label(), /结果待核对|等待审批|云端不可用/);
});

test('an interrupted approval without a live interaction explains where to continue', () => {
  for (const status of ['waiting_for_approval', 'waiting_for_input', 'awaiting_input']) {
    const state = cloudTaskState({ status, reconciled: true });
    assert.ok(state.block);
    assert.equal(state.running, true);
    assert.match(state.hint, /原任务入口/);
  }
});

test('question drafts are tab-local, scoped to a live card, validated and disposable', () => {
  const data = new Map();
  const window = { sessionStorage: { getItem: k => data.get(k), setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k) } };
  const questions = [{ id: 'constructor', options: [] }, { id: 'how', options: ['a', 'b'], multiSelect: true }];
  const card = { draftId: 'one', questions };
  const drafts = createAnswerDrafts(window);
  drafts.save(card, { constructor: 'keep', how: ['a'], other: 'ignored' });
  const reopened = createAnswerDrafts(window);
  assert.deepEqual(reopened.read(card), { constructor: 'keep', how: ['a'] });
  assert.deepEqual(reopened.read({ ...card, draftId: 'two' }), {});
  assert.deepEqual(reopened.read({ ...card, questions: [{ id: 'how', options: ['b'], multiSelect: true }] }), {});
  reopened.remove(card);
  assert.equal(data.size, 0);
  const isolated = createAnswerDrafts({ get sessionStorage() { throw Error('storage disabled'); } });
  isolated.save(card, { constructor: 'kept in memory' });
  assert.deepEqual(isolated.read(card), { constructor: 'kept in memory' });
});

test('cloud receipt cannot skip the newest failed turn or apply a slow older poll', async () => {
  const runtime = createHookRuntime(), agentId = 'ar-recovery', sessionId = 'session-a';
  const presetId = 'agentkit-studio-agent-ar-recovery-r1', reads = [];
  let interval;
  const hostRemote = {
    agents: async () => ({ items: [{ metadata: { id: agentId }, source: 'agentengine-managed-runtime', deployment: {} }] }),
    cloudChatReadiness: async () => ({ sessionId, agentId, presetId }),
    traces: () => new Promise(resolve => reads.push(items => resolve({ items }))),
  };
  const Component = createCloudSessionStatus({ ui: { React: runtime.React, ResourceDialog: 'dialog', buttonStyle: () => ({}) },
    document: {}, hostRemote, setInterval: callback => { interval = callback; return callback; }, clearInterval() {} });
  const props = { sessionId, useSessions: select => select({ byId: { [sessionId]: { projectionValues: { agentPreset: presetId } } } }) };
  const render = () => runtime.settle(Component, props);
  await render();
  walk(runtime.tree()).find(node => node.type === 'button').props.onClick();
  await render();
  void interval();
  assert.equal(reads.length, 1);
  const row = { sessionId, agentId, executionLocation: 'cloud', status: 'completed', provenance: { responseId: 'obsolete' } };
  reads[0]([{ ...row, agentId: 'ar-other' }, { ...row, status: 'failed', provenance: { actualLocation: 'none' } }, row]);
  await render();
  assert.doesNotMatch(JSON.stringify(runtime.tree()), /obsolete|最近一轮 · 云端响应已核验/);
});

test('a denied readiness check cannot read or display the prior account’s deployment evidence', async () => {
  const runtime = createHookRuntime(), agentId = 'ar-recovery', sessionId = 'session-a';
  const presetId = 'agentkit-studio-agent-ar-recovery-r1';
  let reads = 0;
  const hostRemote = {
    agents: async () => ({ items: [{ metadata: { id: agentId }, source: 'agentengine-managed-runtime',
      deployment: { model: 'private-model' } }] }),
    cloudChatReadiness: async () => { throw Error('授权已失效'); },
    traces: async () => {
      reads++;
      return { items: [{ agentId, sessionId, executionLocation: 'cloud', provenance: { responseId: 'old-id' } }] };
    },
  };
  const Component = createCloudSessionStatus({ ui: { React: runtime.React, ResourceDialog: 'dialog', buttonStyle: () => ({}) },
    document: {}, hostRemote, setInterval: () => 1, clearInterval() {} });
  const props = { sessionId, useSessions: select => select({ byId: { [sessionId]: { projectionValues: { agentPreset: presetId } } } }) };
  await runtime.settle(Component, props);
  walk(runtime.tree()).find(node => node.type === 'button').props.onClick();
  await runtime.settle(Component, props);
  assert.equal(reads, 0);
  assert.doesNotMatch(JSON.stringify(runtime.tree()), /old-id|private-model/);
  assert.match(JSON.stringify(runtime.tree()), /授权已失效/);
});
