import test from 'node:test';
import assert from 'node:assert/strict';
import { createDshRuntimeAdapter } from '../src/providers/dsh-runtime.mjs';
import { createRuntimeResponsesStream } from '../src/runtime-responses-stream.mjs';

const answer = '已核对，清单共 12 项。';
const first = { type: 'response.output_text.delta', item_id: 'm1', output_index: 0, content_index: 0, delta: '已核对，' };
const message = (id, ...texts) => ({ type: 'message', id, role: 'assistant', status: 'completed',
  content: texts.map(text => ({ type: 'output_text', text })) });
const complete = response => ({ type: 'response.completed', response: { id: 'r1', ...response } });
const flat = complete({ output_text: answer });
const structured = complete({ output: [message('m1', answer)] });
const done = { type: 'response.output_text.done', item_id: 'm1', output_index: 0, content_index: 0, text: answer };

async function stream(events, frames = []) {
  const body = new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('')).body;
  const adapter = createDshRuntimeAdapter({ cloudClient: { async streamAction(name) {
    assert.equal(name, 'RunAgent');
    return { body };
  } } });
  for await (const frame of adapter.stream({ model: 'cloud:test', messages: [{ role: 'user', content: '核对' }] })) frames.push(frame);
  return frames;
}

async function check(events, expected) {
  const frames = await stream(events);
  const text = frames.filter(frame => frame.type === 'text-delta').map(frame => frame.text).join('');
  const committed = frames.filter(frame => frame.type === 'block-end' && frame.block.type === 'text');
  assert.equal(text, expected);
  assert.equal(committed.map(frame => frame.block.text).join(''), expected);
  assert.deepEqual(frames.filter(frame => frame.type === 'finish').map(frame => frame.reason.kind), ['stop']);
  assert.equal(frames.at(-1).type, 'finish');
  return committed;
}

for (const [scenario, events] of [
  ['partial delta then full output_text', [first, flat]],
  ['only output message content', [structured]],
  ['only output_text', [flat]],
  ['complete delta and matching output_text', [{ ...first, delta: answer }, flat]],
  ['partial delta then explicit done and completed', [first, done, flat]],
]) test('cloud completion delivers a single answer with ' + scenario, async () => {
  assert.equal((await check(events, answer)).length, 1);
});

test('structured completion fills the partial message and retains distinct equal parts and messages in order', async () => {
  const output = [message('m1', answer, '好'), { type: 'reasoning', summary: [{ text: 'private' }] },
    { type: 'function_call_output', output: 'tool' }, { ...message('user', 'input'), role: 'user' }, message('m2', '好')];
  for (const prefix of [[], [first], [first, done], [first, done, { ...first, content_index: 1, delta: '好' }]]) {
    await check([...prefix, complete({ output, output_text: answer + '好好' })], answer + '好好');
  }
});

test('completion matches an item by index or ID and does not duplicate replayed snapshots', async () => {
  for (const partial of [{ ...first, item_id: undefined }, { ...first, output_index: undefined },
    { type: first.type, delta: first.delta }]) {
    await check([partial, structured, structured], answer);
  }
  await check([{ ...first, sequence_number: 2 }, { ...first, sequence_number: 2 }, structured], answer);
  await check([first, done, done, complete({ output: [message('m1', answer), message('m1', answer)] })], answer);
});

test('a flat terminal snapshot covers all text blocks without incorporating reasoning or duplicating earlier text', async () => {
  await check([first, { type: 'response.reasoning_summary_text.delta', item_id: 'r', output_index: 1, delta: '思考' },
    { ...first, item_id: 'm2', output_index: 2, delta: '清单' }, { type: 'response.completed', output_text: answer }], answer);
  await check([{ type: first.type, delta: '已核' }, flat], answer);
});

test('the managed producer can report only the last attempt in output_text alongside earlier messages', async () => {
  const events = [];
  const writer = createRuntimeResponsesStream({ runId: 'run_test' }, (_, frame) => events.push(frame));
  writer.start();
  for (const [attemptId, text] of [['one', '请稍候。'], ['two', answer]]) {
    writer.frame({ kind: 'assistant', value: { type: 'chunk', attemptId, chunk: { index: 0, type: 'text-delta', text } } });
    writer.frame({ kind: 'assistant', value: { type: 'end', attemptId, outcome: { kind: 'committed', eventType: 'assistant/message' } } });
  }
  writer.complete({ output: answer });
  assert.equal(events.at(-1).response.output_text, answer);
  await check(events, '请稍候。' + answer);
  await check([events.at(-1)], '请稍候。' + answer);
});

test('a contradictory completion never silently stops, appends a second answer or publishes an unverified tail', async () => {
  for (const events of [
    [first, complete({ output_text: '不同的答复' })],
    [{ ...first, delta: answer }, complete({ output_text: first.delta })],
    [first, complete({ output: [message('other', answer)] })],
    [first, complete({ output: [message('m1', answer), message('m1', '另一个版本')] })],
    [first, complete({ output: [message('m1', answer)], output_text: '不同的答复' })],
    [first, { ...flat, output_text: '另一个版本' }],
    [first, { ...first, item_id: 'm2', output_index: 1, delta: '后段' },
      complete({ output: [message('m1', answer), message('m2', '后段')] })],
  ]) {
    const frames = [];
    await assert.rejects(stream(events, frames), { code: 'CLOUD_STREAM_ITEM_CHANGED' });
    assert.equal(frames.some(frame => frame.type === 'finish'), false);
    assert.equal(frames.filter(frame => frame.type === 'text-delta').map(frame => frame.text).join(''),
      events.slice(0, -1).map(event => event.delta).join(''));
  }
});

test('an incomplete stream is not a successful completion, even after a full text snapshot', async () => {
  const frames = [];
  await assert.rejects(stream([first, done], frames), { code: 'CLOUD_STREAM_INCOMPLETE' });
  assert.equal(frames.some(frame => frame.type === 'finish'), false);
});

test('content and message done snapshots survive a bare terminal event without replaying earlier text', async () => {
  const part = { type: 'response.content_part.done', item_id: 'm1', output_index: 0, content_index: 0,
    part: { type: 'output_text', text: answer } };
  const item = { type: 'response.output_item.done', output_index: 0, item: message('m1', answer) };
  for (const events of [[part], [item], [first, part], [first, item], [first, done, part, item]]) {
    await check([...events, complete({})], answer);
  }
  await check([part, { ...item, item: message('m1', answer, '后续') },
    { ...item, output_index: 1, item: message('m2', '后续') }, complete({})], answer + '后续后续');
});

test('conflicting mirrors or a nonterminal status on response.completed keep the result uncertain', async () => {
  for (const event of [
    { ...structured, output: [message('m1', '另一段正文')] },
    { ...structured, output: [message('m2', answer)] },
    complete({ status: 'incomplete', output_text: answer }),
    complete({ output: [{ ...message('m1', answer), status: 'incomplete' }] }),
    complete({ output: [message('m1', { text: answer })] }),
  ]) {
    const frames = [];
    await assert.rejects(stream([event], frames), { code: 'CLOUD_STREAM_ITEM_CHANGED' });
    assert.deepEqual(frames, []);
  }
});

test('nested text that explicitly belongs to a different session, invocation or response cannot reach the user', async () => {
  for (const binding of [
    { session_id: 'other-session' }, { metadata: { agentengine: { invocation_id: 'other-turn' } } },
    { response_id: 'other-response' }, { metadata: { agentkit: { agentId: 'other-agent' } } },
  ]) {
    const item = message('m1', 'foreign');
    const content = [{ ...item.content[0], ...binding }];
    for (const event of [complete({ output: [{ ...item, ...binding }] }), complete({ output: [{ ...item, content }] }),
      { type: 'response.content_part.done', item_id: item.id, part: content[0] },
      { type: 'response.output_item.done', item: { ...item, content } }]) {
      const frames = [];
      await assert.rejects(stream([{ type: 'response.created', response: { id: 'r1' } }, event, complete({})], frames),
        { code: 'CLOUD_CHAT_ROUTE_UNAVAILABLE' });
      assert.deepEqual(frames, []);
    }
  }
});

test('bound memory uses committed text after a correction and never copies a conflicting reply', async () => {
  const writes = [];
  const agent = { metadata: { id: 'bound', local: false }, spec: { bindings: { plugins: [
    { config: { binding: { resource: { kind: 'memory-instance', id: 'memory' } } } },
  ] } } };
  const turn = async events => {
    const adapter = createDshRuntimeAdapter({
      cloudClient: { streamAction: async () => ({ body: new Response(
        events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('')).body }) },
      resourceAdapter: { searchMemory: async () => [], writeMemory: async (_id, _user, messages) => {
        writes.push(messages.at(-1).content);
        return { accepted: true };
      } },
    });
    return Array.fromAsync(adapter.stream({ model: 'cloud:bound', sessionId: 's', agent,
      messages: [{ role: 'user', content: '核对清单' }] }));
  };
  const frames = await turn([{ ...first, delta: '修订前' }, { ...first, delta: answer, replace: true }, flat]);
  assert.equal(frames.find(frame => frame.type === 'block-end').block.text, answer);
  await assert.rejects(turn([first, complete({ output_text: '不一致' })]), { code: 'CLOUD_STREAM_ITEM_CHANGED' });
  assert.deepEqual(writes, [answer]);
});

test('a single legacy text stream can gain or omit its slot binding without echoing its prefix', async () => {
  const anonymous = { type: first.type, delta: first.delta };
  const unbound = { type: done.type, text: answer };
  const item = { type: 'response.output_item.done', output_index: 0, item: message('m1', answer) };
  for (const events of [
    [anonymous, done, complete({})], [anonymous, item, structured], [first, unbound, done, structured],
    [first, done, unbound, complete({})], [{ ...first, item_id: undefined }, { ...done, output_index: undefined }, structured],
  ]) assert.equal((await check(events, answer)).length, 1);
  await check([{ type: 'response.output_item.done', item: message(undefined, '好', '好') }, complete({})], '好好');
});

test('reasoning may split one logical output part across native blocks without duplicating text', async () => {
  const reasoning = { type: 'response.reasoning_summary_text.delta', item_id: 'r', output_index: 1, delta: '思考' };
  for (const suffix of [done, { ...first, delta: answer.slice(first.delta.length) }]) {
    const blocks = await check([first, reasoning, suffix, structured], answer);
    assert.equal(blocks.length, 2);
  }
  assert.equal((await check([first, { ...done, text: first.delta }, structured], answer)).length, 1);
});

test('closed parts cannot accept fresh deltas, ambiguous snapshots or unrelated replacement text', async () => {
  for (const events of [
    [done, first],
    [first, { type: 'response.output_item.done', output_index: 0, item: message('m1', '矛盾版本') }],
    [first, { type: 'response.content_part.done', item_id: 'm1', part: { type: 'output_text', text: '矛盾版本' } }],
    [first, { ...first, item_id: 'm2', output_index: 1 }, { type: done.type, text: answer }],
    [first, { ...first, item_id: 'm2', output_index: 1 }, first],
  ]) {
    const frames = [];
    await assert.rejects(stream([...events, complete({})], frames), { code: 'CLOUD_STREAM_ITEM_CHANGED' });
    assert.equal(frames.some(frame => frame.type === 'finish'), false);
    assert.equal(frames.some(frame => frame.text === '矛盾版本'), false);
  }
});

test('opaque tool results carry data, not conversation or response bindings', async () => {
  await check([{ type: 'response.tool_result', output: [
    { type: 'text', text: 'tool result', session_id: 'tool-specific', response_id: 'tool-specific' },
  ] }, structured], answer);
});

test('conflicting part and message identifiers cannot attach content to a different output slot', async () => {
  const item = { type: 'response.output_item.done', output_index: 0, item: message('m1', answer) };
  const part = { type: 'response.content_part.done', item_id: 'm1', output_index: 0, content_index: 0 };
  for (const conflicting of [
    { ...item, item_id: 'm2' }, { ...item, item: { ...item.item, output_index: 2 } },
    { ...part, part: { type: 'output_text', item_id: 'm2', text: answer } },
    { ...part, part: { type: 'output_text', content_index: 1, text: answer } },
  ]) {
    const frames = [];
    await assert.rejects(stream([conflicting, complete({})], frames), { code: 'CLOUD_STREAM_ITEM_CHANGED' });
    assert.deepEqual(frames, []);
  }
});

test('typed reasoning and tool argument deltas never leak into an assistant completion', async () => {
  const frames = await stream([
    { type: 'response.reasoning_text.delta', delta: 'internal thought' },
    { type: 'response.function_call_arguments.delta', delta: '{"q":"internal query"}' },
    structured,
  ]);
  assert.equal(frames.filter(frame => frame.type === 'text-delta').map(frame => frame.text).join(''), answer);
});

test('a top-level legacy lifecycle ID must agree with the original stream, including on reopen', async () => {
  for (const start of [{ type: 'response.created', response: { id: 'r1' } }, { type: 'response.created', id: 'r1' }]) {
    const frames = [];
    await assert.rejects(stream([start, { type: 'response.completed', id: 'r2', output_text: answer }], frames),
      { code: 'CLOUD_CHAT_ROUTE_UNAVAILABLE' });
    assert.deepEqual(frames, []);
    await check([start, { type: 'response.completed', id: 'r1', output: [message('m1', answer)] }], answer);
  }
});

test('a failed or incomplete message cannot be silently reported as a successful empty reply', async () => {
  for (const outcome of ['incomplete', 'failed']) {
    const item = { type: 'response.output_item.done', output_index: 0, item: { ...message('m1', answer), status: outcome } };
    const frames = [];
    await assert.rejects(stream([first, item, complete({})], frames), { code: 'CLOUD_STREAM_ITEM_CHANGED' });
    assert.equal(frames.some(frame => frame.type === 'finish'), false);
    await assert.rejects(stream([first, item, { type: 'response.failed', error: { message: 'explicit error' } }]),
      { code: 'CLOUD_RUN_FAILED' });
  }
});
