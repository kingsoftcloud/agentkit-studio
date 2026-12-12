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
