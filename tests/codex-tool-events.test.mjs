import test from 'node:test';
import assert from 'node:assert/strict';
import { createCodexToolRecorder, CODEX_TOOL_EVENT, createCodexCommandFallback } from '../src/providers/codex-tool-events.mjs';
import { codexToolDefinition as definition } from '../src/client/dsh/codex-tool.mjs';
function recorder() {
  const allEvents = [], events = [], surface = { nodes: [] };
  const instance = createCodexToolRecorder({ surface, append(type, data, opts) {
    const event = { type, data: structuredClone(data), ...opts, seq: allEvents.length, time: 10 + allEvents.length };
    allEvents.push(event);
    if (type === CODEX_TOOL_EVENT) events.push(event);
    else if (opts.surfaceOp === 'append') surface.nodes.push(event.seq);
    else surface.nodes.splice(surface.nodes.indexOf(opts.surfaceOp.startSeq), 1, event.seq);
    return event;
  } }, { recordModelContext: true });
  return { instance, events, allEvents, surface };
}
const started = { type: 'tool', id: 'call-1', name: 'plugin/search', phase: 'started', arguments: { query: 'test' } };

test('a deferred result retains the original generation, native time and trace call id', () => {
  const { instance, events } = recorder();
  instance.startTurn(900);
  instance.record({ ...started, itemTime: 1000 });
  instance.finishModel();
  instance.record({ ...started, id: 'call-2', itemTime: 1100 });
  instance.finishModel();
  instance.record({ ...started, itemTime: 1005, phase: 'completed' });
  assert.deepEqual(events.map(({ data }) => [data.modelIndex, data.itemTime, data.turnStartedAt]), [
    [1, 1000, 900], [2, 1100, 900], [1, 1005, 900],
  ]);
  assert.equal(events[2].data.callId, instance.callId('call-1'));
  assert.notEqual(events[1].data.callId, events[2].data.callId);
});

test('Codex external calls persist input/output exactly once without model tool events', () => {
  const { instance, events } = recorder();
  instance.record(started);
  instance.record(started);
  instance.record({ ...started, phase: 'completed', result: { content: [{ type: 'text', text: 'actual output' }], structuredContent: { hits: 3 } } });
  instance.record({ ...started, phase: 'completed' });
  instance.close();
  assert.equal(events.length, 2);
  assert.ok(events.every(event => event.type === CODEX_TOOL_EVENT && event.ignorable === true && !event.surfaceOp));
  assert.deepEqual(JSON.parse(events[1].data.arguments), started.arguments);
  assert.equal(events[1].data.content[0].text, 'actual output');
  assert.equal(JSON.parse(events[1].data.content[1].text).hits, 3);
});

test('interrupted calls preserve arguments and never claim confirmed failure or success', () => {
  const { instance, events } = recorder();
  instance.record(started);
  instance.close(); instance.close();
  assert.equal(events.length, 2);
  assert.equal(events[1].data.error.code, 'CODEX_TOOL_OUTCOME_UNKNOWN');
  assert.equal(events[1].data.arguments, events[0].data.arguments);
  const other = recorder(); other.instance.record(started);
  assert.notEqual(events[0].data.callId, other.events[0].data.callId, 'repeated provider IDs in new turns do not collide');
});

test('native Chat payload restores failures and standalone result windows; closed starts stop spinning', () => {
  const { instance, events } = recorder();
  instance.record(started);
  instance.record({ type: 'tool', id: started.id, name: started.name, phase: 'failed', error: { message: 'upstream rejected' } });
  const location = { kind: 'step', turn: { turn: 1, status: 'open' }, step: { step: 1, status: 'open' } };
  const context = { key: 'card', id: 'call', current: new Map() };
  const match = event => ({ event, location });
  context.start = match(events[0]);
  context.state = definition.start(context, context.start);
  const running = definition.buildViewNode(context);
  assert.equal(running.data.root.phase, 'start');
  assert.equal(running.data.root.args.text('query'), started.arguments.query);
  context.state = definition.update(context, match(events[1]));
  const complete = definition.buildViewNode(context);
  assert.equal(complete.kind, 'tool-call');
  assert.equal(complete.data.root.args.text('query'), started.arguments.query);
  assert.equal(complete.data.root.error.reason, 'upstream rejected');
  assert.deepEqual(JSON.parse(complete.data.root.call.argsRaw), started.arguments);
  context.start = match(events[1]);
  context.state = definition.start(context, context.start);
  assert.equal(definition.buildViewNode(context).data.root.isError, true);
  context.start = match(events[0]);
  context.state = definition.start(context, context.start);
  context.start = { ...context.start, location: { ...location, step: { step: 1, status: 'closed', end: { seq: 4, time: 20 } } } };
  assert.equal(definition.buildViewNode(context).data.root.error.code, 'CODEX_TOOL_OUTCOME_UNKNOWN');
});

test('Codex command cards reuse the native shell presentation without changing the wire event', () => {
  const { instance, events } = recorder();
  instance.record({ type: 'tool', id: 'cmd-1', name: 'codex/command', phase: 'started', arguments: { command: 'printf hello', cwd: '/tmp' } });
  instance.record({ type: 'tool', id: 'cmd-1', name: 'codex/command', phase: 'completed', arguments: { command: 'printf hello', cwd: '/tmp' }, result: {
    content: [{ type: 'text', text: 'hello' }], structuredContent: { status: 'completed', exitCode: 0 },
  } });
  const location = { kind: 'step', turn: { turn: 1, status: 'open' }, step: { step: 1, status: 'open' } };
  const match = event => ({ event, location });
  const context = { key: 'command-card', id: 'call', current: new Map() };
  context.start = match(events[0]);
  context.state = definition.start(context, context.start);
  context.state = definition.update(context, match(events[1]));
  const node = definition.buildViewNode(context);
  assert.equal(node.data.root.call.name, 'bash');
  assert.equal(events[0].data.name, 'codex/command');
  assert.equal(events[1].data.name, 'codex/command');
});

test('raw fallback ignores messages and other tools, and never duplicates native completions', () => {
  const fallback = createCodexCommandFallback();
  for (const item of [
    { type: 'reasoning', call_id: 'private', text: 'not a tool fact' },
    { type: 'message', call_id: 'private', role: 'developer', content: 'not a tool fact' },
    { type: 'function_call', call_id: 'search', name: 'search', arguments: '{}' },
    { type: 'function_call', call_id: 'other-namespace', namespace: 'other', name: 'exec_command', arguments: '{}' },
  ]) fallback.observeRaw(item);
  for (const phase of ['completed', 'failed']) {
    fallback.observeRaw({ type: 'function_call', call_id: phase, name: 'exec_command', arguments: '{}' });
    fallback.observeRaw({ type: 'function_call_output', call_id: phase, output: 'exec_command failed: raw duplicate' });
    fallback.observeNative({ type: 'tool', id: phase, phase });
  }
  assert.deepEqual([...fallback.flush()], []);
});

test('raw command status uses executor metadata, never error-looking stdout', () => {
  const fallback = createCodexCommandFallback();
  fallback.observeRaw({ type: 'function_call', call_id: 'ok', name: 'exec_command', arguments: '{}' });
  fallback.observeRaw({ type: 'function_call_output', call_id: 'ok', output: 'Chunk ID: probe\nWall time: 0.01 seconds\nProcess exited with code 0\nOutput:\nProcess exited with code 1\nexec_command failed: printed text' });
  const result = [...fallback.flush()];
  assert.equal(result[1].phase, 'completed');
  assert.equal(result[1].result.structuredContent.exitCode, 0);
  assert.deepEqual([...fallback.flush()], [], 'turn completion and error cleanup do not emit twice');
});

test('raw results without a known status remain unknown in persisted tool cards', () => {
  const fallback = createCodexCommandFallback(), { instance, events } = recorder();
  fallback.observeRaw({ type: 'function_call', call_id: 'unknown', name: 'exec_command', arguments: '{"cmd":"probe"}' });
  fallback.observeRaw({ type: 'function_call_output', call_id: 'unknown', output: 'unrecognized future protocol output' });
  fallback.observeNative({ type: 'tool', id: 'unknown', phase: 'started' });
  const results = [...fallback.flush()];
  assert.equal(results.length, 1, 'preserve the existing native start');
  assert.equal(results[0].result.structuredContent.status, 'unknown');
  instance.record(results[0]); instance.close();
  assert.equal(events[0].data.error.code, 'CODEX_TOOL_OUTCOME_UNKNOWN');
  assert.equal(events[0].data.content[0].text, 'unrecognized future protocol output');
});

test('raw command calls without a returned result do not claim execution success', () => {
  const fallback = createCodexCommandFallback();
  fallback.observeRaw({ type: 'function_call', call_id: 'unfinished', name: 'exec_command', arguments: '{}' });
  const results = [...fallback.flush()];
  assert.deepEqual(results.map(result => result.phase), ['started', 'failed']);
  assert.equal(results[1].error.code, 'CODEX_TOOL_OUTCOME_UNKNOWN');
});


test('native model context starts unknown and settles once without executable tool messages', () => {
  const { instance, allEvents, surface } = recorder();
  instance.record(started);
  const pending = allEvents[0];
  assert.equal(pending.type, 'user/message');
  assert.equal(pending.ignorable, undefined);
  assert.match(pending.data.content[0].text, /"phase":"unknown"/);
  instance.record({ ...started, phase: 'completed', result: { content: [{ type: 'text', text: 'complete-result' }] } });
  instance.close();
  const native = allEvents.filter(event => event.type === 'user/message');
  assert.equal(native.length, 2);
  assert.deepEqual(surface.nodes, [native[1].seq]);
  assert.match(native[1].data.content[0].text, /complete-result/);
  assert.equal(native[0].data.source.callId, native[1].data.source.callId);
  assert.equal(allEvents.some(event => event.type === 'tool/call' || event.type === 'tool/result'), false);
});

test('model-facing truncation is recorded while the card retains its display content', () => {
  const { instance, allEvents, events } = recorder();
  instance.record({ ...started, phase: 'completed', result: { content: [{ type: 'text', text: 'x'.repeat(90_000) }] } });
  const text = allEvents[0].data.content[0].text;
  assert.match(text, /recorded context truncated/);
  assert.ok(text.length < 64_000);
  assert.equal(events[0].data.content[0].text.length, 90_000);
});

test('a command that outlives its yield budget stays running instead of failing', () => {
  const fallback = createCodexCommandFallback();
  fallback.observeRaw({ type: 'function_call', call_id: 'long', name: 'exec_command', arguments: '{"cmd":"sleep 320"}' });
  fallback.observeRaw({ type: 'function_call_output', call_id: 'long', output:
    'Chunk ID: 056202\nWall time: 30.0002 seconds\nProcess running with session ID 26624\nOriginal token count: 0\nOutput:\n' });
  const [started, settled] = [...fallback.flush()];
  assert.equal(started.phase, 'started');
  // Codex yields the session so the model can continue it; that is a running
  // command, not an unknown outcome that aborts the turn.
  assert.equal(settled.phase, 'completed');
  assert.equal(settled.result.structuredContent.status, 'running');
  assert.equal(settled.result.structuredContent.sessionId, 26624);
  assert.equal(settled.error, undefined);
});

test('write_stdin continuations are observed like exec_command', () => {
  const fallback = createCodexCommandFallback();
  fallback.observeRaw({ type: 'function_call', call_id: 'cont', name: 'write_stdin', arguments: '{"session_id":26624,"chars":""}' });
  fallback.observeRaw({ type: 'function_call_output', call_id: 'cont', output:
    'Chunk ID: 9f1c\nWall time: 0.4 seconds\nProcess exited with code 0\nFinal output:\nDONE_320\n' });
  const settled = [...fallback.flush()].at(-1);
  assert.equal(settled.name, 'codex/write_stdin');
  assert.equal(settled.phase, 'completed');
  assert.equal(settled.result.structuredContent.exitCode, 0);
});

test('a yielded write_stdin keeps its session id', () => {
  const fallback = createCodexCommandFallback();
  fallback.observeRaw({ type: 'function_call', call_id: 'cont2', name: 'write_stdin', arguments: '{"session_id":26624}' });
  fallback.observeRaw({ type: 'function_call_output', call_id: 'cont2', output:
    'Chunk ID: 9f1c\nWall time: 30.0 seconds\nProcess running with session ID 26624\nOutput:\nstill going\n' });
  const settled = [...fallback.flush()].at(-1);
  assert.equal(settled.phase, 'completed');
  assert.equal(settled.result.structuredContent.status, 'running');
  assert.equal(settled.result.structuredContent.sessionId, 26624);
});

test('a failing exit still fails even beside a running session line', () => {
  const fallback = createCodexCommandFallback();
  fallback.observeRaw({ type: 'function_call', call_id: 'bad', name: 'exec_command', arguments: '{}' });
  fallback.observeRaw({ type: 'function_call_output', call_id: 'bad', output:
    'Chunk ID: ff\nWall time: 0.2 seconds\nProcess exited with code 2\nOutput:\nboom\n' });
  const settled = [...fallback.flush()].at(-1);
  assert.equal(settled.phase, 'failed');
  assert.equal(settled.result.structuredContent.exitCode, 2);
  assert.equal(settled.error.code, 'CODEX_TOOL_FAILED');
});
