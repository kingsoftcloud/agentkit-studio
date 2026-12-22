import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { resolveNativeBrowserExecutable } from '@kingsoftcloud/agentkit-harness-node/native/browser-availability';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createLocalEvaluationCases } from '../src/client/components/local-evaluation-cases.mjs';

const Cases = createLocalEvaluationCases({ React }, {});
const result = i => ({ caseId: 'same', status: 'passed', output: `reply-${i}`,
  sample: { source: 'run', input: `prompt-${i}`, expectedOutput: false, metadata: { set: 'fruit' } } });
const render = cases => renderToStaticMarkup(React.createElement(Cases, { run: { id: 'evaluation', cases }, agentId: 'agent',
  runSummary: 'sample run information' }));

test('the default case list pairs each input with its actual output in two columns, even for duplicate case IDs', () => {
  const html = render([result(1), result(2)]);
  assert.match(html, /ak-workbench-table-scroll/);
  assert.match(html, /aria-label="运行摘要".*?sample run information<\/section><section[^>]*aria-label="用例列表".*?<table/s);
  assert.doesNotMatch(html, /role="tablist"/);
  assert.deepEqual(Array.from(html.matchAll(/<th\b[^>]*>(?:<div[^>]*>)?([^<]+)(?:<\/div>)?<\/th>/g), match => match[1]), ['输入', '实际输出']);
  const rows = html.match(/<tr\b[^>]*>.*?<\/tr>/gs);
  assert.equal(rows.length, 3);
  assert.match(rows[1], /<button\b[^>]*>.*?prompt-1.*?reply-1/s);
  assert.match(rows[2], /<button\b[^>]*>.*?prompt-2.*?reply-2/s);
  assert.doesNotMatch(html, /选择评测用例|参考答案|运行时样本|断言结果|fruit/);
});

test('empty results do not offer a case to open', () => {
  const html = render([]);
  assert.match(html, /sample run information/);
  assert.match(html, /暂无用例/);
  assert.doesNotMatch(html, /<button|<select/);
});

const executablePath = resolveNativeBrowserExecutable();
test('keyboard drill-down preserves pagination and opens assertions, long output and trajectory for the selected case index',
  { skip: executablePath ? false : 'No installed browser executable', timeout: 30000 }, async t => {
    const cases = Array.from({ length: 24 }, (_, i) => result(i));
    Object.assign(cases[20], { status: 'failed', runId: 'case-run', sessionId: 'session', outputChars: 40000,
      outputTruncated: true, fullOutputAvailable: true, assertions: [
        { type: 'response.equals', required: true, passed: false, value: 'reference' },
        { type: 'runtime.maxInputTokens', measured: 0, passed: true, value: 10 },
        { type: 'runtime.maxLatencyMs', passed: false, value: 200 },
      ] });
    cases[21] = { caseId: 'old', output: 'partial reply', outputMayBeTruncated: true,
      sample: { source: 'current-evalset', input: 'current prompt', expectedOutput: null } };
    cases[22] = { caseId: 'skipped', status: 'skipped' };
    cases[23] = { caseId: 'unmatched', sessionId: 'old-session', runId: 'old-run', output: 'old reply' };
    const bundle = await build({ stdin: { resolveDir: fileURLToPath(new URL('..', import.meta.url)), contents: `
      import React from 'react'; import { createRoot } from 'react-dom/client';
      import { createNavigation } from './src/client/components/navigation.mjs';
      import { createLocalEvaluationCases } from './src/client/components/local-evaluation-cases.mjs';
      import { createOperationalComponents } from './src/client/components/operational.mjs';
      const ui = { React, pagerButtonStyle: () => ({}) };
      Object.assign(ui, createNavigation({ ui }), createOperationalComponents({ ui }));
      const Cases = createLocalEvaluationCases(ui, {
        async evaluationCaseOutput({ caseIndex }) { return { output: 'full reply for row ' + caseIndex }; },
        async evaluationCaseTrace({ caseIndex, agentId }) {
          window.traceReads.push(caseIndex);
          return caseIndex === 23 ? { agentId, traceId: 'legacy-trace', sessionId: 'old-session',
            spans: [
              { spanId: 'r', name: 'run', startedAt: 0, endedAt: 200 },
              { spanId: 't', name: 'turn.text', parentSpanId: 'r', startedAt: 100, endedAt: 150,
                attributes: { text: 'recorded reply' }, events: [{ name: 'marker', at: 112, payload: { attempt: 2 } }] },
            ] } : null;
        },
        async traceConversation(traceId, agentId, signal, includeReasoning) {
          window.reasoningReads.push(includeReasoning);
          return { traceId, agentId, messages: [{ role: 'user', text: 'executed prompt' }] };
        },
      });
      window.traceReads = [];
      window.reasoningReads = [];
      const root = createRoot(document.getElementById('root'));
      window.mount = cases => root.render(React.createElement(Cases, { run: { id: 'evaluation', cases }, agentId: 'agent', runSummary: 'summary data' }));
    ` }, bundle: true, format: 'iife', write: false, define: { 'process.env.NODE_ENV': '"production"' } });
    const browser = await chromium.launch({ executablePath, headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.evaluate(cases => window.mount(cases), cases);
    const rows = page.locator('tbody tr');
    await rows.first().waitFor();
    const runSummary = page.getByRole('region', { name: '运行摘要' });
    await runSummary.waitFor();
    assert.equal(await rows.count(), 20);
    assert.deepEqual(await page.evaluate(() => window.traceReads), []);
    await page.getByRole('button', { name: /下一页/ }).click();
    assert.equal(await rows.count(), 4);
    await rows.nth(3).getByText('executed prompt', { exact: true }).waitFor();
    assert.match(await rows.nth(1).innerText(), /当前评测集/);
    await rows.nth(0).getByRole('button', { name: '查看第 21 条用例' }).press('Enter');
    await page.getByText('prompt-20', { exact: true }).waitFor();
    assert.equal(await runSummary.count(), 0);
    assert.equal(await page.getByText('prompt-0', { exact: true }).count(), 0);
    await page.getByText('false', { exact: true }).waitFor();
    await page.getByRole('button', { name: '查看完整输出' }).first().click();
    await page.getByText('full reply for row 20', { exact: true }).waitFor();
    await page.getByRole('tab', { name: /断言/ }).click();
    await page.getByText('1 / 3 通过', { exact: true }).waitFor();
    assert.equal(await page.locator('.ak-eval-assertion-pair').count(), 3);
    assert.equal(await page.locator('.ak-eval-checks .ak-eval-comparison').count(), 0);
    const measured = page.getByRole('region', { name: '实际值', exact: true });
    assert.match(await measured.nth(0).innerText(), /实际值\s+0/);
    assert.match(await measured.nth(1).innerText(), /实际值\s+未记录/);
    await page.getByRole('tab', { name: /执行轨迹/ }).click();
    await page.getByText(/本机没有可关联到本次用例的 Trace/).waitFor();
    assert.deepEqual(await page.evaluate(() => window.traceReads), [23, 20]);
    const back = page.getByRole('button', { name: /返回用例列表/ });
    await back.click();
    assert.equal(await rows.count(), 4);
    await runSummary.waitFor();
    assert.equal(await rows.first().getByRole('button').evaluate(button => button === document.activeElement), true);
    await rows.nth(1).getByRole('button').click();
    await page.getByText(/本机没有可核对的本次执行输入/).waitFor();
    await page.getByText(/可能已截断/).waitFor();
    assert.equal(await page.getByRole('button', { name: '查看完整输出' }).count(), 0);
    await back.click();
    await rows.nth(2).getByRole('button').click();
    await page.getByRole('tab', { name: /执行轨迹/ }).click();
    await page.getByText(/已跳过，没有执行轨迹/).waitFor();
    await back.click();
    assert.ok((await page.evaluate(() => window.reasoningReads)).every(value => value === false));
    await rows.nth(3).getByRole('button').click();
    await page.getByRole('tab', { name: /执行轨迹/ }).click();
    const tree = page.getByRole('table', { name: '执行轨迹' });
    await tree.getByRole('button', { name: '收起 run' }).click();
    assert.equal(await tree.locator('[data-span-id="t"]').count(), 0);
    await tree.getByRole('button', { name: '展开 run' }).click();
    assert.equal(await page.evaluate(() => window.reasoningReads.at(-1)), true);
    await tree.getByRole('button', { name: 'turn.text', exact: true }).press('Enter');
    assert.match(await tree.locator('[data-span-id="t"]').innerText(), /25%/);
    const details = page.getByRole('complementary', { name: 'Span 详情' });
    await details.getByRole('region', { name: 'Span 输出' }).getByText('recorded reply').waitFor();
    await details.getByText('事件 · 1').click();
    const timeline = details.getByRole('list', { name: '事件时间线' });
    assert.match(await timeline.innerText(), /\+12 ms/);
    assert.doesNotMatch(await timeline.innerText(), /attempt/);
    await timeline.getByRole('button', { name: 'marker' }).click();
    await timeline.getByText('attempt').waitFor();
  });
