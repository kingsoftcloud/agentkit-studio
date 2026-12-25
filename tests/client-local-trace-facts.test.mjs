import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createLocalTraceFacts } from '../src/client/components/local-trace-facts.mjs';
import { createLocalTraceConversation } from '../src/client/components/local-trace-conversation.mjs';
import { localTraceSummary } from '../src/client/components/local-run-metrics.mjs';

const { TraceEvents, SpanDetails } = createLocalTraceFacts({ React });
const render = (Component, props) => renderToStaticMarkup(React.createElement(Component, props));

test('receipt events use the timeline without exposing dialogue, provider payloads or credentials', () => {
  const trace = { executionLocation: 'cloud', traceId: 'dsh_test', agentId: 'agent', events: [
    { event_type: 'turn.input', payload: { chars: 9, text: 'input-canary' } },
    { event_type: 'turn.reasoning', payload: { text: 'private-canary' } },
    { event_type: 'tool.started', payload: { name: 'lookup token=secret-canary', arguments: 'args-canary' } },
    { event_type: 'model.usage', payload: { usage: { inputTokens: 7, outputTokens: 2 } } },
  ] };
  for (const row of [trace, { ...trace, executionLocation: 'local', provenance: { actualLocation: 'cloud' } }]) {
    const html = render(TraceEvents, { trace: row });
    assert.match(html, /事件时间线.*用户输入.*9 字符.*开始工具调用.*lookup.*9 Tokens/);
    assert.doesNotMatch(html, /-canary|ak-event-trigger/);
  }
});

test('receipt Span timeline uses exact associations and never falls back to the whole Trace', () => {
  const root = { spanId: 'root', name: 'run', attributes: { 'run.id': 'run-1', 'session.id': 's' } };
  const child = { spanId: 'tool', name: 'tool.started', startedAt: 80, attributes: { seq: 8 }, events: [] };
  const trace = { executionLocation: 'cloud', runId: 'run-1', sessionId: 's', spans: [root, child], events: [
    { event_type: 'run.started', run_id: 'run-1', session_id: 's' },
    { event_type: 'run.failed', run_id: 'run-2', session_id: 's' },
    { event_type: 'tool.started', at: 80, seq: 8 },
    { event_type: 'tool.completed', at: 100, span_id: 'tool' },
    { event_type: 'tool.failed', span_id: 'other' },
    { event_type: 'turn.input' },
  ] };
  const html = span => render(TraceEvents, { trace, span });
  assert.match(html(root), /运行开始/);
  assert.doesNotMatch(html(root), /运行失败|工具调用|用户输入/);
  assert.match(html(child), /开始工具调用.*工具调用完成/);
  assert.doesNotMatch(html(child), /工具调用失败|运行开始|用户输入/);
  assert.match(html({ spanId: 'unknown' }), /此 Span 暂无关联事件/);
  assert.match(html({ spanId: 'a', events: [{ name: 'own-event' }] }), /own-event/);
  assert.match(html(), /运行开始.*工具调用失败.*用户输入/);
});

test('local Trace summary separates measured metrics from precise dates and complete related IDs', () => {
  const trace = { agentId: 'agent', sessionId: 'session', runId: 'run_' + 'b'.repeat(64),
    startedAt: '2026-12-10T03:15:58.280Z', completedAt: '2026-12-10T03:15:59.517Z', durationMs: 1237,
    tokenUsage: { inputTokens: 9, outputTokens: 1, totalTokens: 10 } };
  const html = renderToStaticMarkup(localTraceSummary(React.createElement, trace, '已完成', '本地'));
  for (const value of ['运行概况', '已完成', '1.237 s', 'width:90%', 'Token 总量', '90%', '10%', trace.startedAt,
    trace.completedAt, '.280', '.517', '关联标识', trace.runId]) assert.ok(html.includes(value), value);
  const partial = renderToStaticMarkup(localTraceSummary(React.createElement, { durationMs: 0, usage: { outputTokens: 0 } }, '运行中', '本地'));
  const bounded = renderToStaticMarkup(localTraceSummary(React.createElement, {
    ...trace, provenance: { toolCalls: 501, toolResults: 500, spansTruncated: true },
  }, '已完成', '本地'));
  assert.match(bounded, /501 次，收到 500 个结果/);
  assert.match(bounded, /仅保留部分明细/);
  assert.doesNotMatch(html, /明细上限/);
  assert.match(partial, /0 ms/);
  assert.match(partial, /输入<\/span><b>— —<\/b>/);
  assert.match(partial, /输出<\/span><b>0<\/b>/);
  assert.doesNotMatch(partial, /ak-summary-token-bar|结束时间|关联标识/);
});

test('Token breakdown labels small measured shares and omits ratios for incomplete or inconsistent data', () => {
  const summary = tokenUsage => renderToStaticMarkup(localTraceSummary(React.createElement, { tokenUsage }, '已完成', '本地'));
  const skewed = summary({ inputTokens: 9434, outputTokens: 12, totalTokens: 9446 });
  assert.match(skewed, /9,446/);
  assert.match(skewed, /输入<\/span><b>9,434<\/b><small>99.87%/);
  assert.match(skewed, /输出<\/span><b>12<\/b><small>0.13%/);
  assert.match(summary({ inputTokens: 100000, outputTokens: 1 }), /&lt;0.01%/);
  assert.match(summary({ inputTokens: 9, outputTokens: 0 }), /输出<\/span><b>0<\/b><small>0%/);
  for (const usage of [{ inputTokens: 0, outputTokens: 0 }, { totalTokens: 100 }, { inputTokens: 5, outputTokens: 1, totalTokens: 20 }]) {
    assert.doesNotMatch(summary(usage), /ak-summary-token-bar|\d%/);
  }
});

test('Span details show its exact identity, timestamps, duration and typed attributes', () => {
  const start = Date.parse('2026-12-10T03:15:58.280Z');
  const span = { status: { code: 0 }, attributes: [
    { key: 'resource', value: { kvlistValue: { values: [
      { key: 'enabled', value: { boolValue: false } }, { key: 'ids', value: { arrayValue: { values: [{ intValue: '9007199254740993' }] } } },
    ] } } },
  ] };
  const node = { span, id: '4abc502193cb35d9', name: 'openclaw.context.assembled', kind: 'INTERNAL',
    service: 'agent-service', start, end: null, duration: 0 };
  const html = render(SpanDetails, { node, trace: { attributes: { environment: 'outside-selected-span' } } });
  for (const value of [node.id, node.name, node.kind, node.service, '0 ms', 'UNSET', '9007199254740993']) assert.ok(html.includes(value));
  assert.match(html, />false</);
  assert.match(html, /<dt>结束时间<\/dt><dd>— —<\/dd>/);
  assert.doesNotMatch(html, /outside-selected-span/);
});

test('Trace events expose failures from older Span records and keep a long stream folded', () => {
  const span = { name: 'tool', events: [{ name: 'tool.completed', attributes: [{ key: 'status', value: { stringValue: 'failed' } }] }] };
  const trace = { events: Array.from({ length: 104 }, () => ({ event_type: 'turn.text' })), spans: [span] };
  const timeline = render(TraceEvents, { trace });
  assert.equal((timeline.match(/data-event-count=/g) || []).length, 2);
  assert.match(timeline, /data-event-count="104"/);
  assert.match(timeline, /工具调用失败/);
  assert.match(timeline, /data-filter="error"/);
  assert.doesNotMatch(timeline, /aria-label="逐条记录"/);
});

test('the event feed shows measured values inline and mounts only visible rows and open payloads', () => {
  const trace = { startedAt: '2026-12-10T01:00:00Z', events: [
    { event_type: 'model.usage', at: '2026-12-10T01:00:00.055Z', payload: { usage: { inputTokens: 2100, outputTokens: 0 } } },
    ...Array.from({ length: 52 }, () => ({ event_type: 'custom', payload: { privateDebugField: 'nested-content' } })),
  ] };
  const html = render(TraceEvents, { trace });
  for (const value of ['+55 ms', '输入 2,100', '输出 0', '2,100 Tokens', '剩余 3 行']) assert.ok(html.includes(value));
  assert.equal((html.match(/data-event-count=/g) || []).length, 50);
  assert.doesNotMatch(html, /privateDebugField|nested-content|data-filter="error"/);
  assert.match(render(TraceEvents, { trace: {} }), /本次运行没有记录事件/);
});

const { EventTurnText, recordedEventBody } = createLocalTraceConversation(React, {});
const turn = { messages: [
  { role: 'user', seq: 1, text: 'question from this turn' },
  { role: 'assistant', seq: 2, text: 'settled answer from this turn' },
] };
test('event bodies preserve a recorded empty string and reject unrelated legacy event identifiers', () => {
  const trace = { traceId: 't', runId: 'r', sessionId: 's', agentId: 'a' };
  const state = { trace, conversation: { ...turn, turn: 2 } };
  assert.match(eventText('turn.text', [{ text: '' }], state), /空文本/);
  for (const payload of [{ run_id: 'other' }, { sessionId: 'another' }, { agent_id: 'elsewhere' }, { turn: 3 }]) {
    const html = eventText('turn.text', [payload], state);
    assert.doesNotMatch(html, /settled answer from this turn/);
    assert.match(html, /没有可关联/);
  }
  assert.match(eventText('turn.text', [{ runId: 'r', session_id: 's', turn: 2 }], state), /settled answer from this turn/);
});
function eventText(type, payloads, state = {}) {
  const group = { type, events: payloads.map((payload, i) => ({ type, key: String(i), payload })) };
  return render(EventTurnText, { group, conversation: turn, ...state });
}

test('input and output events prefer the recorded body and otherwise show only their associated role', () => {
  for (const [type, label] of [['turn.input', '事件输入'], ['turn.text', '事件输出']]) {
    const html = eventText(type, [{ text: '<recorded>', chars: 10 }], { conversation: null, failed: true });
    assert.ok(html.includes(label));
    assert.match(html, /&lt;recorded&gt;/);
    assert.doesNotMatch(html, /重试|本轮最终回复|本轮用户输入/);
  }
  const input = eventText('turn.input', [{ chars: 8 }]);
  assert.match(input, /本轮用户输入/);
  assert.match(input, /question from this turn/);
  assert.doesNotMatch(input, /settled answer|事件输入/);
  const output = eventText('turn.text', [{ chars: 2 }, { chars: 3 }, { chars: 5 }]);
  assert.match(output, /本轮最终回复/);
  assert.equal(output.split('settled answer from this turn').length - 1, 1);
  assert.doesNotMatch(output, /question from this turn|事件输出/);
});

test('fully recorded streams use their individual records and unrelated events never display turn text', () => {
  assert.equal(eventText('turn.text', [{ text: 'one' }, { text: 'two' }]), '');
  const recorded = renderToStaticMarkup(recordedEventBody({ type: 'turn.text', payload: { text: 'one' } }));
  assert.match(recorded, /事件输出.*>one</);
  const mixed = eventText('turn.text', [{ text: 'recorded chunk' }, { chars: 11 }]);
  assert.equal(mixed.split('settled answer from this turn').length - 1, 1);
  assert.match(mixed, /1 条输出记录未能从会话匹配对应片段/);
  assert.doesNotMatch(mixed, /recorded chunk/);
  for (const type of ['model.usage', 'turn.reasoning', 'tool.completed', 'run.started']) {
    assert.equal(eventText(type, [{ text: 'other payload' }]), '');
  }
});

test('verified legacy output is labelled as session text and is never substituted for a recorded body', () => {
  const event = { type: 'turn.text', payload: { chars: 4 }, sessionBody: { text: 'ab<>', operation: 'snapshot' } };
  const present = props => renderToStaticMarkup(recordedEventBody(props));
  assert.match(present(event), /会话输出快照.*ab&lt;&gt;/);
  assert.match(present({ ...event, sessionBody: { text: 'ab', operation: 'append' } }), /会话输出片段.*>ab</);
  assert.doesNotMatch(present({ ...event, payload: { text: 'original' } }), /会话输出快照|ab&lt;/);
  assert.equal(render(EventTurnText, { group: { type: 'turn.text', events: [event, event] } }), '');
});

test('unavailable event bodies distinguish loading, retryable failure and missing local history', () => {
  const loading = eventText('turn.input', [{}], { conversation: null });
  assert.match(loading, /正在读取/);
  assert.doesNotMatch(loading, /重试/);
  const failed = eventText('turn.input', [{}], { conversation: null, failed: true, retry: () => {} });
  assert.match(failed, /失败/);
  assert.match(failed, /<button[^>]*>重试<\/button>/);
  const missing = eventText('turn.text', [{ chars: 11 }], { conversation: { messages: [] } });
  assert.match(missing, /(?:没有|未找到|暂无)/);
  assert.doesNotMatch(missing, /ak-span-message-text|重试/);
});

test('Span details only display events attached to that Span or explicitly linked by ID', () => {
  const trace = { events: [{ spanId: 'b', name: 'other-span-event' }, { span_id: 'a', name: 'linked-event' }, { name: 'unscoped-event' }] };
  const node = { span: {}, id: 'a', name: 'turn.input' };
  const html = render(SpanDetails, { trace, node });
  assert.match(html, /linked-event/);
  assert.doesNotMatch(html, /other-span-event|unscoped-event/);
  const direct = render(SpanDetails, { trace: {}, node: { ...node, span: { events: [{ name: 'own-event' }] } } });
  assert.match(direct, /own-event/);
});

test('missing reasoning is explicit, raw provider payloads are never used as summaries', () => {
  const trace = { agentId: 'agent', traceId: 'dsh_trace' };
  const html = eventText('turn.reasoning', [{ chars: 8, text: 'provider-private' }], { trace });
  assert.match(html, /推理摘要未留存/);
  assert.doesNotMatch(html, /provider-private|chars/);
  const { SpanTurnText } = createLocalTraceConversation(React, {});
  const node = { kind: 'LLM', id: 'model', span: { attributes: { step: 1 },
    inputs: [{ label: '用户输入', text: 'input' }], outputs: [{ label: '模型输出', text: 'answer' }],
    reasoning: { text: 'public <example>' } } };
  const rendered = render(SpanTurnText, { node, localObservation: true });
  assert.match(rendered, /用户输入.*<details[^>]*><summary>推理摘要.*public &lt;example&gt;.*模型输出/);
  assert.doesNotMatch(rendered, /<details[^>]* open/);
  assert.doesNotMatch(render(SpanTurnText, { node }), /推理摘要|public/);
});

test('local tool events and model requests use the same previews even for parallel calls returning in reverse', () => {
  const { SpanTurnText } = createLocalTraceConversation(React, {});
  const trace = { traceId: 'dsh_test', agentId: 'local', sessionId: 'session', executionLocation: 'local' };
  const tool = (callId, text) => ({ kind: 'TOOL', name: 'bash', attributes: { step: 1, callId },
    inputs: [{ text: 'arg-' + text }], outputs: [{ text: 'result-' + text }] });
  const conversation = { ...trace, turn: 1, calls: [tool('b', 'two'), tool('a', 'one')] };
  const node = { kind: 'LLM', id: 'model', span: { attributes: { step: 1 },
    outputs: ['a', 'b'].map(toolCallId => ({ label: '请求工具', text: 'bash', toolCallId })) } };
  const html = render(SpanTurnText, { node, conversation, localObservation: true });
  assert.match(html, /<details .*请求工具 · bash.*arg-one.*result-one.*<details .*arg-two.*result-two/);
  assert.doesNotMatch(render(SpanTurnText, { node, conversation }), /arg-|result-/);
  function event(type, payload, raw = {}) {
    const group = { type, events: [{ type, raw, payload }] };
    return render(EventTurnText, { trace, group, conversation });
  }
  for (const type of ['tool.started', 'tool.completed']) {
    const detail = event(type, { callId: 'b', name: 'bash' });
    assert.match(detail, /arg-two.*result-two/);
    assert.doesNotMatch(detail, /arg-one|result-one/);
  }
  for (const raw of [{ turn: 2 }, { sessionId: 'other' }, { step: 2 }, { callId: 'b' }])
    assert.doesNotMatch(event('tool.completed', { callId: 'a' }, raw), /arg-|result-/);
  conversation.calls.push(tool('a', 'duplicate'));
  assert.doesNotMatch(event('tool.completed', { callId: 'a' }), /arg-|result-/);
});
