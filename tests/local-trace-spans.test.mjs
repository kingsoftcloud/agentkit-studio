import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { selfDuration } from '../src/client/components/trace/span-model.mjs';
import { createLocalTraceSpans } from '../src/client/components/local-trace-spans.mjs';
import { createLocalTraceConversation } from '../src/client/components/local-trace-conversation.mjs';
import { localCallTree } from '../src/client/components/local-call-tree.mjs';

const { TrajectoryTree } = createLocalTraceSpans(React);
const render = (trace, renderDetails) => renderToStaticMarkup(React.createElement(TrajectoryTree, { trace, renderDetails }));

test('Span inspection distinguishes recorded text from the final reply of the associated turn', () => {
  const { SpanTurnText } = createLocalTraceConversation(React, {});
  const conversation = { messages: [
    { role: 'user', text: 'user <input>' }, { role: 'assistant', text: 'settled reply', truncated: true },
  ] };
  const inspect = (name, attributes = {}) => renderToStaticMarkup(React.createElement(SpanTurnText, {
    conversation, node: { name, span: { attributes } },
  }));
  const root = inspect('run');
  assert.match(root, /本轮用户输入.*user &lt;input&gt;.*本轮最终回复.*settled reply/);
  assert.match(root, /正文已截断/);
  assert.doesNotMatch(inspect('turn.input'), /settled reply/);
  const chunk = inspect('turn.text', { chars: 2 });
  assert.match(chunk, /2 个字符，未能从会话匹配对应片段/);
  assert.match(chunk, /本轮最终回复.*settled reply/);
  assert.doesNotMatch(chunk, /user &lt;input&gt;/);
  const recorded = inspect('turn.text', { chars: 2, text: 'hi' });
  assert.match(recorded, /Span 输出.*>hi</);
  assert.doesNotMatch(recorded, /settled reply|未保存/);
  assert.equal(inspect('model.usage'), '');
});

test('a legacy Span shows only the session fragment matched to its own projected Span ID', () => {
  const { SpanTurnText } = createLocalTraceConversation(React, {});
  const conversation = { messages: [{ role: 'assistant', text: 'complete' }],
    eventBodies: [{ eventIndex: 2, spanId: 'first', operation: 'append', text: 'com' }] };
  const inspect = id => renderToStaticMarkup(React.createElement(SpanTurnText, { conversation,
    node: { id, name: 'turn.text', span: { attributes: { chars: 3 } } } }));
  assert.match(inspect('first'), /会话输出片段.*>com</);
  assert.doesNotMatch(inspect('first'), /complete/);
  assert.doesNotMatch(inspect('other'), /会话输出片段/);
});

test('trajectory connects out-of-order children and keeps orphaned and cyclic legacy spans visible', () => {
  const spans = [{ spanId: 'b', parentSpanId: 'a', name: 'child' }, { spanId: 'a', name: 'parent' },
    { spanId: 'c', parentSpanId: 'absent', name: 'orphan' },
    { spanId: 'd', parentSpanId: 'e', name: 'cycle-one' }, { spanId: 'e', parentSpanId: 'd', name: 'cycle-two' }];
  let inspected;
  const html = render({ spans }, node => { inspected = node; return null; });
  assert.match(html, /data-span-id="a" data-depth="0".*?data-span-id="b" data-depth="1"/);
  for (const { name } of spans) assert.equal(html.split(`<strong>${name}</strong>`).length, 2);
  assert.equal(inspected.span, spans[1]);
  assert.equal(inspected.end, null);
  assert.equal(inspected.duration, null);
  assert.match(render({ spans: [], toolCalls: [{ name: 'lookup' }] }), /<strong>lookup<\/strong>/);
});

test('the waterfall uses one time range including end times inferred only for layout', () => {
  const spans = [{ name: 'run', startedAt: 1000, durationMs: 500 }, { name: 'model.request', at: 1400, durationMs: 0 }, { name: 'legacy' }];
  let inspected;
  const html = render({ spans }, node => { inspected = node; return null; });
  assert.equal(inspected.end, null);
  assert.equal(inspected.duration, 500);
  assert.match(html, /耗时 \/ 占全程<small>0 – 500 ms/);
  assert.match(html, /开始 \+400 ms · 耗时 0 ms · 占全程 0%/);
  assert.ok(html.includes('left:min(80%, calc(100% - 2px));width:0%'));
  assert.match(html, /dateTime="1970-01-01T00:00:01.400Z"/);
  assert.match(html, /<strong>legacy<\/strong>.*?<span>—<\/span>/);
  assert.equal((html.match(/aria-pressed="true"/g) || []).length, 1);
});

test('service names and kind labels reflect the selected Span and its own OTLP resource', () => {
  const spans = [{ spanId: 'a', name: 'first', kind: 1 }, { spanId: 'b', name: 'second', attributes: { 'openinference.span.kind': 'LLM' } }];
  const trace = { spans, agentId: 'not-a-service', otlp: { resourceSpans: [{
    resource: { attributes: [{ key: 'service.name', value: { stringValue: 'service-a' } }] }, scopeSpans: [{ spans: [spans[0]] }],
  }] } };
  const html = render(trace);
  assert.match(html, />服务名<\/th>/);
  assert.match(html, />service-a<\/td>/);
  assert.match(html, />INTERNAL<\/span>/);
  assert.match(html, />LLM<\/span>/);
  assert.doesNotMatch(render({ spans, agentId: 'agent' }), /服务名/);
});

test('large trajectories paginate each sibling group', () => {
  const spans = [{ spanId: 'root', name: 'root' }];
  for (let i = 0; i < 1200; i++) spans.push({ spanId: String(i), name: `step-${i}`, parentSpanId: 'root' });
  const tree = render({ spans });
  assert.match(tree, /1–100 \/ 1200/);
  assert.doesNotMatch(tree, />step-100</);
  assert.equal((tree.match(/data-span-id="/g) || []).length, 101);
});

test('self time clips and merges concurrent children and never guesses missing durations', () => {
  const node = { start: 10, duration: 100, children: [
    { start: 70, duration: 60 }, { start: 5, duration: 25 }, { start: 15, duration: 30 },
  ] };
  assert.equal(selfDuration(node), 25);
  assert.equal(selfDuration({ ...node, children: [{ start: 15, duration: null }] }), null);
  assert.equal(selfDuration({ ...node, children: [{ start: null, duration: 20 }] }), null);
});

test('local replay skips a lone grouping step without changing timing or hiding distinct steps', () => {
  const spans = [
    { spanId: 'run', name: 'run', startedAt: 0, durationMs: 1401 },
    { spanId: 'step', kind: 'STEP', name: '第 1 步', startedAt: 0, durationMs: 1399 },
    { spanId: 'llm', kind: 'LLM', name: 'demo-replay', parentSpanId: 'step', startedAt: 0, durationMs: 1396 },
  ];
  const trace = { traceId: 'dsh_demo', executionLocation: 'local', spans, events: [{ spanId: 'llm', event_type: 'model.usage' }] };
  const html = render(localCallTree(trace));
  assert.doesNotMatch(html, /第 1 步/);
  assert.match(html, /data-span-id="llm" data-depth="1"/);
  assert.match(html, /自身 2 ms/);
  assert.match(render(localCallTree({ ...trace, spans: [...spans, { spanId: 'next', kind: 'STEP', name: '第 2 步' }] })), /第 1 步.*第 2 步/);
});

test('a nested replay reports the fraction of the full run and marks estimated intervals', () => {
  const html = render({ spans: [
    { spanId: 'run', name: 'run', startedAt: 0, durationMs: 1401 },
    { spanId: 'step', name: 'step', parentSpanId: 'run', startedAt: 0, durationMs: 1399 },
    { spanId: 'llm', name: 'llm', parentSpanId: 'step', startedAt: 0, durationMs: 1396, attributes: { timing: 'step' } },
  ] });
  assert.match(html, /自身 2 ms/);
  assert.match(html, /自身约 3 ms/);
  assert.match(html, /99.86%/);
  assert.match(html, /99.64%/);
  assert.match(html, /data-estimated="true"/);
});

test('truncated local traces withhold self time and keep unpositioned durations textual', () => {
  const html = render({ provenance: { spansTruncated: true }, spans: [
    { name: 'agent', spanId: 'agent', startedAt: 0, durationMs: 1000 },
    { name: 'child', parentSpanId: 'agent', startedAt: 125, durationMs: 375 },
    { name: 'missing start', durationMs: 123 },
  ] });
  assert.match(html, /开始 \+125 ms · 耗时 375 ms · 占全程 37.5%/);
  assert.match(html, /耗时 123 ms/);
  assert.equal(html.match(/class="ak-trace-span-track"/g).length, 2);
  assert.doesNotMatch(html, /自身|NaN|Infinity/);
});
