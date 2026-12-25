import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import traceStyles from '../src/client/styles/trace-components.css.mjs';
import formStyles from '../src/client/styles/agent-form.css.mjs';
import agentTheme from '../src/client/styles/agent-theme.css.mjs';
import cloudTraceStyles from '../src/client/styles/cloud-trace-detail.css.mjs';
import cloudListStyles from '../src/client/styles/cloud-trace-list.css.mjs';
import observabilityStyles from '../src/client/styles/observability.css.mjs';
import tableStyles from '../src/client/styles/forms.css.mjs';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { resolveNativeBrowserExecutable } from '@kingsoftcloud/agentkit-harness-node/native/browser-availability';

const executablePath = resolveNativeBrowserExecutable();
const start = '2026-12-01T02:00:00.000Z';
const span = (id, parent = null) => ({
  ObservationId: id, Name: id, ParentObservationId: parent, Type: 'SPAN', Level: 'DEFAULT',
  StartedAt: start, EndedAt: start, Model: null, StatusMessage: null, Input: null, Output: null,
});

async function detailPage(t) {
  const bundle = await build({ stdin: { resolveDir: fileURLToPath(new URL('..', import.meta.url)), contents: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { createCloudTraceDetail } from './src/client/components/cloud-trace-detail.mjs';
    const Detail = createCloudTraceDetail({ React }, { cloudAgentTrace: (...args) => window.read(...args) });
    const root = createRoot(document.getElementById('root'));
    window.mount = id => root.render(React.createElement(Detail, { agentId: 'agent', agentName: '示例 Agent',
      trace: {TraceId: id, SessionId:'session-' + id, RunStatus:'SUCCEEDED'}, onBack() {} }));
  ` }, bundle: true, format: 'iife', write: false, define: { 'process.env.NODE_ENV': '"production"' } });
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.setContent('<div id="root"></div>');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.addStyleTag({ content: formStyles + agentTheme + traceStyles + cloudTraceStyles });
  return page;
}

test('cloud detail joins observation pages, retries partial trees and reads only selected, authorized content', {
  skip: executablePath ? false : 'No installed browser executable', timeout: 30000,
}, async t => {
  const page = await detailPage(t);
  const first = [{ ...span('child', '01-root'), Level: 'WARNING' }, span('orphan', 'missing'),
    { ...span('child-event', '01-root'), Type: 'EVENT', Level: 'WARNING' },
    ...Array.from({ length: 97 }, (_, i) => span('z-' + i))];
  const last = [span('01-root'), { ...span('child', '01-root'), Name: 'duplicate' }];
  await page.evaluate(({ first, last, start }) => {
    let failSecond = true;
    let denyContent = true;
    window.calls = [];
    window.read = async ({ TraceId, AgentId, Page, PageSize, IncludeContent }, signal) => {
      window.calls.push([TraceId, Page, IncludeContent]);
      if (TraceId === 'old') {
        window.oldSignal = signal;
        await new Promise(resolve => { window.release = resolve; });
      }
      if (TraceId === 'good' && Page === 2 && !IncludeContent && failSecond) {
        failSecond = false;
        throw new Error('上游暂不可用');
      }
      if (IncludeContent && denyContent) {
        denyContent = false;
        throw Object.assign(new Error('没有正文读取权限'), { status: 403, code: 'CONTENT_FORBIDDEN' });
      }
      const trace = { TraceId, SessionId: 'session-' + TraceId, Name: 'root metadata', StartedAt: start, DurationMs: 1200,
        Input: null, Output: IncludeContent ? 'root-output' : null };
      const result = { AgentId, Trace: trace, ContentIncluded: IncludeContent, Page, PageSize, NextPage: null, Total: 0, Observations: [] };
      if (TraceId !== 'good') {
        if (TraceId === 'wrong-session') result.Trace.SessionId = 'another-session';
        return result;
      }
      result.NextPage = Page === 1 ? 2 : null;
      result.Total = 101;
      result.Observations = (Page === 1 ? first : last).map(node => ({ ...node,
        Input: IncludeContent ? false : null, Output: IncludeContent ? { answer: 0 } : null }));
      return result;
    };
    window.mount('good');
  }, { first, last, start });
  await page.evaluate(() => {
    document.documentElement.setAttribute('data-windows-titlebar', '');
    document.getElementById('root').dataset.studioPage = 'agents';
  });
  const caption = () => page.evaluate(() => document.body.style.getPropertyValue('--studio-window-controls-fill'));
  const tree = page.getByRole('table', { name: '云端 Span 调用树' });
  const child = tree.locator('[data-span-id="child"]');
  await page.getByRole('alert').filter({ hasText: '上游暂不可用' }).waitFor();
  assert.match(await child.innerText(), /父节点尚未加载/);
  await page.getByRole('button', { name: '重试' }).click();
  await tree.locator('[data-span-id="child"][data-depth="1"]').waitFor();
  assert.equal(await tree.locator('[data-span-id="child-event"]').count(), 0);
  assert.match(await tree.locator('[data-span-id="orphan"]').innerText(), /父节点未上报/);
  assert.equal(await tree.locator('[data-span-id]').count(), 20);
  assert.match(await child.innerText(), /0 ms/);
  assert.equal(await child.locator('.ak-workbench-status[data-tone="warn"] .ak-agent-status-dot').count(), 1);
  assert.equal(await tree.getByText('duplicate').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.calls), [['good', 1, false], ['good', 2, false], ['good', 2, false]]);

  await tree.getByRole('button', { name: '收起 01-root' }).click();
  assert.equal(await child.count(), 0);
  await tree.getByRole('button', { name: '展开 01-root' }).click();
  await page.getByRole('button', { name: 'Span 下一页' }).click();
  assert.equal(await child.count(), 0);
  await page.getByRole('button', { name: 'Span 上一页' }).click();
  await tree.getByRole('button', { name: '01-root', exact: true }).click();
  const inspector = page.getByRole('dialog', { name: 'Span 详情 · 01-root' });
  await inspector.getByRole('tab', { name: '事件' }).click();
  assert.match(await caption(), /--studio-agent-dim/);
  await inspector.getByText('child-event', { exact: true }).waitFor();
  assert.equal(await inspector.locator('.ak-workbench-status[data-tone="warn"] .ak-agent-status-dot').count(), 1);
  await inspector.getByRole('tab', { name: '属性' }).click();
  await inspector.getByText('Span ID').waitFor();
  assert.equal(await page.evaluate(() => window.calls.length), 3);
  await inspector.getByRole('tab', { name: '基本信息' }).click();
  await inspector.getByRole('button', { name: '查看脱敏正文' }).click();
  await inspector.getByRole('alert').getByText('没有正文读取权限').waitFor();
  await inspector.getByRole('button', { name: '重试' }).click();
  await inspector.getByText('false', { exact: true }).waitFor();
  assert.match(await inspector.getByRole('region', { name: '输出' }).innerText(), /"answer": 0/);
  assert.deepEqual(await page.evaluate(() => window.calls.slice(-2)), [['good', 2, true], ['good', 2, true]]);

  await inspector.getByRole('tab', { name: '属性' }).click();
  await inspector.getByRole('tab', { name: '基本信息' }).click();
  await inspector.getByText('false', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await inspector.waitFor({ state: 'detached' });
  assert.equal(await caption(), '');
  await child.getByRole('button', { name: 'child' }).click();
  const eventDialog = page.getByRole('dialog');
  await eventDialog.getByRole('tab', { name: '事件' }).click();
  await eventDialog.getByText('该节点未上报独立事件。').waitFor();
  await eventDialog.getByRole('button', { name: '关闭', exact: true }).click();
  assert.equal(await page.evaluate(() => window.calls.length), 5);
  await page.evaluate(() => window.mount('old'));
  await page.waitForFunction(() => typeof window.release === 'function');
  await page.evaluate(() => window.mount('new'));
  await tree.getByText('这条链路暂无 Span。').waitFor();
  assert.ok(await page.evaluate(() => window.oldSignal.aborted));
  await page.evaluate(() => window.release());
  await page.getByRole('button', { name: '链路信息' }).click();
  const metadata = page.getByRole('region', { name: '链路信息' });
  assert.match(await metadata.innerText(), /session-new/);
  await metadata.getByRole('button', { name: '查看脱敏正文' }).click();
  await metadata.getByText('root-output', { exact: true }).waitFor();
  await page.evaluate(() => window.mount('wrong-session'));
  await page.getByRole('alert').filter({ hasText: '不匹配' }).waitFor();
  assert.equal(await tree.count(), 0);
  assert.equal(await metadata.count(), 0);
});

test('cloud trace summary keeps long IDs readable across desktop widths', {
  skip: executablePath ? false : 'No installed browser executable',
}, async t => {
  const page = await detailPage(t);
  const id = '12345678-1234-1234-1234-123456789abc';
  await page.evaluate(({ id, start }) => {
    window.read = async ({ AgentId, TraceId }) => ({
      AgentId, Page: 1, PageSize: 100, NextPage: null, Total: 0, Observations: [], ContentIncluded: false,
      Trace: { TraceId, SessionId: 'session-' + TraceId, Name: 'run ' + id, InvocationId: id, StartedAt: start, DurationMs: 250 },
    });
    window.mount('a'.repeat(32));
  }, { id, start });
  await page.getByRole('button', { name: '链路信息' }).click();
  const info = page.getByRole('region', { name: '链路信息' });
  await info.getByText(id, { exact: true }).waitFor();
  assert.equal((await info.innerText()).split(id).length, 2);
  for (const [width, columns] of [[864, 2], [520, 1]]) {
    await page.setViewportSize({ width, height: 720 });
    const positions = await info.locator('dl + dl dd').evaluateAll(items => items.map(item => item.offsetLeft));
    assert.equal(new Set(positions).size, columns);
    assert.ok(await info.evaluate(el => el.scrollWidth <= el.clientWidth));
  }
});

test('cloud observation picks a session on page two, opens the scoped trace and clears its filter', {
  skip: executablePath ? false : 'No installed browser executable', timeout: 30000,
}, async t => {
  const bundle = await build({ stdin: { resolveDir: fileURLToPath(new URL('..', import.meta.url)), contents: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { createCloudTraceList } from './src/client/pages/cloud-trace-list.mjs';
    const List = createCloudTraceList({ ui: { React }, hostRemote: {
      listCloudAgentVersions: async (AgentId, Page) => ({
        AgentId, Page, PageSize: 1, TotalCount: 2, Versions: Page === 1
          ? [{ VersionId: 'active', VersionName: 'v2', Status: 'current' }]
          : [{ VersionId: 'historical', VersionName: 'v1' }]
      }),
      cloudAgentSessions: async ({ AgentId, Page, PageSize }) => ({
        AgentId, Page, PageSize, Total: 21, Sessions: [{ SessionId: 'session-' + Page, Title: null }]
      }),
      cloudAgentTraces: async ({ AgentId, Page, PageSize, SessionId, TraceId }) => ({
        AgentId, Page, PageSize, Total: TraceId === 'missing' ? 0 : 1, StartTime: '2026-12-01T00:00:00Z', EndTime: '2026-12-08T00:00:00Z',
        Traces: TraceId === 'missing' ? [] : [{ TraceId: TraceId || (SessionId ? 'scoped-' + SessionId : 'all-traces'), SessionId, VersionId: 'historical', TokenUsage: { Input: 6547, CacheRead: 4096, Output: 166, Total: 10809 } }]
      }),
    } });
    createRoot(document.getElementById('root')).render(React.createElement(List, {
      agentId: 'agent', onOpenTrace: target => { window.selection = target; }
    }));
  ` }, bundle: true, format: 'iife', write: false, define: { 'process.env.NODE_ENV': '"production"' } });
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.setContent('<div id="root"></div>');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const button = name => page.getByRole('button', { name, exact: true });
  await button('all-traces').waitFor();
  assert.match(await button('all-traces').getAttribute('class'), /\bak-agent-text-action\b/);
  await button('选择会话').click();
  await button('观测会话 下一页').click();
  await button('session-2').click();
  await button('scoped-session-2').waitFor();
  assert.equal(await page.locator('thead th').count(), 6);
  assert.equal(await page.getByText('v1', { exact: true }).count(), 0);
  assert.equal(await page.getByText('10,809').getAttribute('title'), '输入 6,547 · 缓存读取 4,096 · 输出 166');
  await page.getByLabel('筛选运行状态').selectOption('SUCCEEDED');
  await button('按结束时间排序').click();
  assert.equal(await page.locator('th[aria-sort]').getAttribute('aria-sort'), 'ascending');
  await button('按结束时间排序').click();
  assert.equal(await page.locator('th[aria-sort]').getAttribute('aria-sort'), 'descending');
  await button('scoped-session-2').click();
  assert.equal(await page.evaluate(() => window.selection.trace.Version), 'v1');
  assert.equal(await page.evaluate(() => window.selection.trace.SessionId), 'session-2');
  await button('清除会话筛选').click();
  await button('all-traces').waitFor();
  const search = page.getByRole('searchbox', { name: 'Trace ID' });
  await search.fill('  trace-exact  ');
  await search.press('Enter');
  await button('trace-exact').waitFor();
  await search.fill('missing');
  await button('搜索 Trace ID').click();
  await page.getByText('当前筛选范围内未找到匹配的 Trace ID。').waitFor();
  assert.equal(await page.locator('thead th').count(), 6);
  assert.equal(await page.getByRole('alert').count(), 0);
  await search.fill('');
  await button('all-traces').waitFor();
});

test('observed sessions page retains pagination and shows only session metadata and scoped traces', {
  skip: executablePath ? false : 'No installed browser executable', timeout: 30000,
}, async t => {
  const bundle = await build({ stdin: { resolveDir: fileURLToPath(new URL('..', import.meta.url)), contents: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { createObservationSessions } from './src/client/pages/observation-sessions.mjs';
    import { createObservedSessionPage } from './src/client/pages/cloud-trace-list.mjs';
    const ui = { React };
    const date = new Date(Date.now() - 5000).toISOString();
    window.reads = [];
    const hostRemote = {
      cloudAgentSessions: async request => ({ ...request, Total: 21, Sessions: [
        { SessionId: request.Page === 1 ? 'session-' + 'a'.repeat(64) : 's2', CreatedAt: date, UpdatedAt: date }
      ] }),
      cloudAgentTraces: async request => {
        window.reads.push(request);
        return { ...request, Total: 1, Traces: [{ TraceId: 't', SessionId: request.SessionId, StartedAt: date }] };
      },
      cloudAgentTrace: async request => { window.reads.push(request); throw Error('unexpected content request'); }
    };
    const List = createObservationSessions({ ui, hostRemote });
    const Page = createObservedSessionPage({ ui, hostRemote });
    function App() {
      const [session, set] = React.useState(null);
      return React.createElement('main', null,
        React.createElement('div', { hidden: !!session }, React.createElement(List, { agentId: 'a', onOpen: set })),
        session && React.createElement(Page, { session, agentId: 'a', agentName: 'Agent', onBack: () => set(null),
          onOpenTrace: target => window.selected = target.trace.TraceId }));
    }
    createRoot(document.getElementById('root')).render(React.createElement(App));
  ` }, bundle: true, format: 'iife', write: false, define: { 'process.env.NODE_ENV': '"production"' } });
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.setViewportSize({ width: 864, height: 720 });
  await page.setContent('<div id="root" data-studio-page="agents" style="color:var(--agent-blue)"></div>');
  await page.addStyleTag({ content: tableStyles + formStyles + observabilityStyles + agentTheme + cloudListStyles });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const table = page.getByRole('table', { name: '云端会话列表' });
  const id = table.getByRole('button', { name: 'session-' + 'a'.repeat(64) });
  await id.waitFor();
  assert.deepEqual(await table.getByRole('columnheader').allTextContents(), ['会话 ID', '创建时间', '最近活动']);
  assert.equal(await table.getByRole('button').count(), 1);
  assert.equal(await id.getAttribute('title'), 'session-' + 'a'.repeat(64));
  assert.ok(await id.evaluate(el => el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === 'ellipsis'));
  const sessionColor = await id.evaluate(el => getComputedStyle(el).color);
  assert.equal(sessionColor, await page.locator('#root').evaluate(el => getComputedStyle(el).color));
  await click('云端会话 下一页');
  await page.getByText('s2', { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.reads), []);
  await click('s2');
  await page.getByText('会话基本信息').waitFor();
  const trace = page.getByRole('button', { name: 't', exact: true });
  await trace.waitFor();
  assert.equal(await trace.evaluate(el => getComputedStyle(el).color), sessionColor);
  const requests = await page.evaluate(() => window.reads);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].SessionId, 's2');
  assert.equal(requests[0].IncludeContent, undefined);
  assert.equal(await page.getByRole('tab').count(), 0);
  await click('t');
  assert.equal(await page.evaluate(() => window.selected), 't');
  await click('返回云端会话');
  await table.getByRole('button', { name: 's2', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: '第 2 页' }).getAttribute('aria-current'), 'page');
});

test('cloud Span dialog scrolls each tab within the window while keeping header, tabs and close controls visible', {
  skip: executablePath ? false : 'No installed browser executable', timeout: 30000,
}, async t => {
  const page = await detailPage(t);
  const rows = [{ ...span('root'), TurnNumber: 1, StepNumber: 2,
    TokenUsage: { Input: 100, Output: 12, CacheRead: 0, Total: 112 } },
    ...Array.from({ length: 40 }, (_, i) => ({ ...span('event-' + i, 'root'), Type: 'EVENT' }))];
  await page.evaluate(({ rows, start }) => {
    window.read = async ({ TraceId, AgentId, Page, PageSize, IncludeContent }) => ({
      AgentId, Page, PageSize, NextPage: null, Total: rows.length, ContentIncluded: IncludeContent,
      Trace: { TraceId, SessionId: 'session-' + TraceId, StartedAt: start },
      Observations: rows.map(node => IncludeContent && node.ObservationId === 'root'
        ? { ...node, Input: 'long input\n'.repeat(80), Output: 'x'.repeat(5000) + 'END' } : node),
    });
    window.mount('scroll');
  }, { rows, start });
  await page.getByRole('button', { name: 'root', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const body = dialog.locator('.ak-span-body');
  await dialog.getByRole('button', { name: '查看脱敏正文' }).click();
  await dialog.getByText(/x+END/).waitFor();
  for (const [width, height] of [[1100, 900], [540, 320]]) {
    await page.setViewportSize({ width, height });
    const bounds = await dialog.boundingBox();
    assert.ok(bounds.y > 0 && bounds.y + bounds.height < height);
    assert.ok(bounds.height <= 720);
    for (const name of ['基本信息', '事件', '属性']) {
      await dialog.getByRole('tab', { name }).click();
      const before = await dialog.getByRole('tablist').boundingBox();
      const metrics = await body.evaluate(el => {
        const initial = el.scrollTop;
        el.scrollTop = el.scrollHeight;
        return [initial, el.scrollTop, el.scrollWidth - el.clientWidth];
      });
      assert.equal(metrics[0], 0);
      if (height === 320 || name !== '属性') assert.ok(metrics[1] > 0, name);
      assert.equal(metrics[2], 0);
      assert.deepEqual(await dialog.getByRole('tablist').boundingBox(), before);
      const close = await dialog.getByRole('button', { name: '关闭', exact: true }).boundingBox();
      assert.ok(close.y + close.height <= height);
      if (name === '基本信息') {
        const output = body.getByRole('region', { name: '输出' }).locator('pre');
        assert.ok(await output.evaluate(el => el.scrollHeight <= el.clientHeight));
      }
    }
    await dialog.getByRole('tab', { name: '基本信息' }).click();
  }
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
});

test('trace and node timelines order simultaneous events and isolate tool calls without fetching content', {
  skip: executablePath ? false : 'No installed browser executable', timeout: 30000,
}, async t => {
  const page = await detailPage(t);
  const rows = [
    { ...span('agent'), EndedAt: new Date(Date.parse(start) + 2000).toISOString() },
    { ...span('tool', 'agent'), Type: 'TOOL' },
    { ...span('a', 'agent'), Type: 'EVENT', Name: 'run.completed' },
    { ...span('b', 'tool'), Type: 'EVENT', Name: 'tool.completed' },
    { ...span('c', 'tool'), Type: 'EVENT', Name: 'tool.started' },
    { ...span('d', 'agent'), Type: 'EVENT', Name: 'run.started' },
  ];
  await page.evaluate(({ rows, start }) => {
    window.requests = [];
    window.read = async ({ TraceId, AgentId, Page, PageSize, IncludeContent }) => {
      window.requests.push(IncludeContent);
      return { AgentId, Page, PageSize, NextPage: null, Total: rows.length, ContentIncluded: IncludeContent,
        Trace: { TraceId, SessionId: 'session-' + TraceId,
          StartedAt: new Date(Date.parse(start) + 1000).toISOString(), DurationMs: 2000 }, Observations: rows };
    };
    window.mount('events');
  }, { rows, start });
  const types = region => region.locator('[data-event-type]').evaluateAll(rows => rows.map(row => row.dataset.eventType));
  const tree = page.getByRole('table', { name: '云端 Span 调用树' });
  await page.getByRole('button', { name: '事件 (4)' }).click();
  const timeline = page.getByRole('region', { name: '链路事件' });
  assert.deepEqual(await types(timeline), ['run.started', 'tool.started', 'tool.completed', 'run.completed']);
  assert.equal(await timeline.locator('.ak-event-offset').first().innerText(), '+0 ms');
  assert.match(await tree.locator('[data-span-id="agent"]').innerText(), /100%/);
  assert.equal(await tree.locator('[data-span-id]').count(), 2);
  await tree.getByRole('button', { name: 'tool', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('tab', { name: '事件' }).click();
  assert.deepEqual(await types(dialog), ['tool.started', 'tool.completed']);
  assert.deepEqual(await page.evaluate(() => window.requests), [false]);
});

test('cloud waterfall anchors every page to the trace and expands event metadata without reading content', {
  skip: executablePath ? false : 'No installed browser executable', timeout: 30000,
}, async t => {
  const page = await detailPage(t);
  const at = offset => new Date(Date.parse(start) + offset).toISOString();
  const rows = [
    { ...span('agent'), Type: 'AGENT', EndedAt: at(1000) },
    { ...span('model', 'agent'), Type: 'GENERATION', StartedAt: at(250), EndedAt: at(750) },
    { ...span('tool', 'agent'), Type: 'TOOL', StartedAt: at(600), EndedAt: at(900) },
    { ...span('event', 'model'), Type: 'EVENT', StartedAt: at(350), EndedAt: at(350), StepNumber: 4 },
    { ...span('00-missing'), EndedAt: null },
    ...Array.from({ length: 16 }, (_, i) => span('short-' + i, 'agent')),
    { ...span('last', 'agent'), StartedAt: at(950), EndedAt: at(1000) },
  ];
  await page.evaluate(({ rows, start }) => {
    window.requests = [];
    window.read = async ({ TraceId, AgentId, Page, PageSize, IncludeContent }) => {
      window.requests.push(IncludeContent);
      return { AgentId, Page, PageSize, NextPage: null, Total: rows.length, ContentIncluded: IncludeContent,
        Trace: { TraceId, SessionId: 'session-' + TraceId, StartedAt: start, DurationMs: TraceId === 'unknown' ? null : 1000 },
        Observations: rows };
    };
    window.mount('timed');
  }, { rows, start });
  const tree = page.getByRole('table', { name: '云端 Span 调用树' });
  const row = id => tree.locator('[data-span-id="' + id + '"]');
  const bar = id => row(id).locator('.ak-trace-span-track i');
  await page.setViewportSize({ width: 864, height: 760 });
  await bar('model').waitFor();
  assert.match(await row('agent').innerText(), /自身 300 ms/);
  assert.match(await row('model').innerText(), /50%/);
  const geometry = await bar('model').evaluate(el => {
    const track = el.parentElement.getBoundingClientRect(), fill = el.getBoundingClientRect();
    return [Math.round((fill.left - track.left) / track.width * 100), Math.round(fill.width / track.width * 100)];
  });
  assert.deepEqual(geometry, [25, 50]);
  assert.equal(await row('00-missing').count(), 1);
  assert.equal(await bar('00-missing').count(), 0);
  await tree.getByRole('button', { name: 'model', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('tab', { name: '事件' }).click();
  const timeline = dialog.getByRole('list', { name: '事件时间线' });
  assert.match(await timeline.innerText(), /\+100 ms/);
  assert.doesNotMatch(await timeline.innerText(), /步骤/);
  await timeline.getByRole('button', { name: 'event' }).click();
  await timeline.getByText('步骤', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Span 下一页' }).click();
  assert.match(await bar('last').getAttribute('style'), /95%.*width: 5%/);
  assert.match(await row('last').innerText(), /父节点 · agent/);
  await page.evaluate(() => window.mount('unknown'));
  await row('model').waitFor();
  assert.match(await row('model').innerText(), /500 ms/);
  assert.equal(await tree.locator('.ak-trace-span-track').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.requests), [false, false]);
});
