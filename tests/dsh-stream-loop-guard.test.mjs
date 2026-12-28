import assert from 'node:assert/strict';
import { test } from 'node:test';
import { guardDshReasoningStream, mountDshStreamLoopGuard } from '../src/providers/dsh-stream-loop-guard.mjs';

const repetition = 'MODEL_REPETITIVE_OUTPUT';
const limit = 'MODEL_REASONING_OUTPUT_LIMIT';
const start = (index = 0) => ({ type: 'block-start', index, blockType: 'reasoning' });
const delta = (text, index = 0) => ({ type: 'reasoning-delta', index, text });
const end = (text, index = 0) => ({ type: 'block-end', index, block: { type: 'reasoning', text } });
const success = { type: 'finish', reason: { kind: 'stop' }, replayState: { response: { cache: 'receipt' } } };
const reasonOf = chunks => chunks.at(-1)?.reason;

const asStream = chunks => (async function* () { yield* chunks; })();
async function run(source, options = {}) {
  const hits = [];
  const chunks = await Array.fromAsync(guardDshReasoningStream(source, {
    mode: 'enforce', charLimit: 131072, onHit: hit => hits.push(hit), ...options,
  }));
  return { chunks, hits };
}

for (const unit of ['好。', 'let me do it', 'Plan A. Review B. Continue C.', '𠮷']) {
  test(`detects the same suffix and offset for any chunk boundaries (${unit})`, async () => {
    const text = 'Initial useful reasoning.' + unit.repeat(9000);
    const whole = await run(asStream([delta(text), success]));
    const fragmented = await run(asStream(text.split('').map(part => delta(part))));
    assert.equal(reasonOf(whole.chunks).failure.code, repetition);
    assert.equal(reasonOf(fragmented.chunks).failure.code, repetition);
    assert.deepEqual(fragmented.hits, whole.hits);
    assert.equal(whole.hits[0].chars, 8192);
    assert.equal(fragmented.hits[0].period, unit.length);
    assert.equal(fragmented.chunks.filter(chunk => chunk.type === 'finish').length, 1);
    assert.equal(fragmented.chunks.at(-1).replayState, undefined);
  });
}

test('normal and observe streams preserve blocks, usage, replay state and finish', async () => {
  const nonperiodic = Array.from({ length: 700 }, (_, i) => `Compare measurement ${i} and evaluate the expected result. `).join('');
  const normal = [start(), delta(nonperiodic), end(nonperiodic), { type: 'text-delta', index: 1, text: 'Visible output' }, success];
  assert.deepEqual(await run(asStream(normal)), { chunks: normal, hits: [] });
  const repeated = 'Repeated.'.repeat(4000);
  const observed = [start(), delta(repeated), end(repeated), success];
  const result = await run(asStream(observed), { mode: 'observe' });
  assert.deepEqual(result.chunks, observed);
  assert.equal(result.hits.length, 1);
  assert.equal(result.hits[0].code, repetition);
});

test('counts deltas across blocks and resets only each block’s suffix', async () => {
  const first = start(), left = delta('a'.repeat(4500));
  const right = delta('a'.repeat(4500), 1);
  const chunks = [first, left, end(left.text), start(1), right, end(right.text, 1), success];
  assert.deepEqual((await run(asStream(chunks), { charLimit: 0 })).chunks, chunks);

  const short = [delta('first'), end('first'), delta('second', 1), success];
  const capped = await run(asStream(short), { charLimit: 10 });
  assert.equal(reasonOf(capped.chunks).failure.code, limit);
  assert.deepEqual(capped.chunks.slice(0, -1), short.slice(0, 2));
  assert.equal(capped.hits[0].chars, 10);
});

test('ignores repeated visible text and tool input', async () => {
  const text = 'read'.repeat(50000);
  const chunks = [{ type: 'text-delta', index: 0, text },
    { type: 'tool-call-delta', index: 1, id: 'tool', argumentsDelta: text }, success];
  assert.deepEqual(await run(asStream(chunks)), { chunks, hits: [] });
});

for (const behavior of ['failed', 'timed-out']) {
  test(`publishes the guard failure when provider cleanup ${behavior}`, async () => {
    let closes = 0;
    const { chunks, hits } = await run({
      [Symbol.asyncIterator]() { return this; },
      async next() { return { value: delta('Loop.'.repeat(2500)), done: false }; },
      async return() {
        closes++;
        if (behavior === 'failed') throw new Error('cleanup failed');
        return new Promise(() => {});
      },
    }, { closeTimeoutMs: 10 });
    assert.equal(closes, 1);
    assert.equal(reasonOf(chunks).failure.code, repetition);
    assert.equal(hits[0].cleanup, behavior);
  });
}

test('propagates an upstream read error and preserves a provider terminal error', async () => {
  const error = new Error('read failed');
  await assert.rejects(run({
    [Symbol.asyncIterator]() { return this; },
    async next() { throw error; },
    async return() { throw new Error('a cleanup failure'); },
  }), reason => reason === error);
  const finish = { type: 'finish', reason: { kind: 'error', failure: { code: 'SERVER', message: 'busy' } } };
  assert.deepEqual(await run(asStream([delta('Some thinking'), finish])), { chunks: [delta('Some thinking'), finish], hits: [] });
});

test('user cancellation during guard cleanup takes precedence over the guard error', async () => {
  const user = new AbortController();
  const source = (async function* () {
    try { yield delta('Loop.'.repeat(2500)); }
    finally { user.abort(); }
  })();
  assert.deepEqual(await run(source, { signal: user.signal }), { chunks: [], hits: [] });
});

test('mounting uses a front-of-waterfall veto only in enforce mode and bypasses ineligible streams', async () => {
  const env = { AGENTKIT_LOOP_GUARD_MODE: 'off' };
  const listeners = new Map();
  const warnings = [];
  const ctx = { on: (event, listener, option) => listeners.set(event, { listener, option }),
    logger: { warn: (...args) => warnings.push(args) } };
  const isEligible = request => request.eligible;
  mountDshStreamLoopGuard(ctx, { env, isEligible });
  assert.equal(listeners.size, 0);

  mountDshStreamLoopGuard(ctx, { env: {}, isEligible });
  assert.equal(listeners.has('agent/request-finish'), false);
  const source = asStream([success]);
  assert.equal(listeners.get('llm/stream').listener({}, () => source), source);
  listeners.clear();

  mountDshStreamLoopGuard(ctx, { env: { AGENTKIT_LOOP_GUARD_MODE: 'enforce', AGENTKIT_REASONING_CHAR_LIMIT: '3' }, isEligible });
  const stream = listeners.get('llm/stream');
  assert.equal(stream.option.prepend, true);
  const output = await Array.fromAsync(stream.listener({ eligible: true, sessionId: 'session' }, () => asStream([delta('review')])));
  assert.equal(reasonOf(output).failure.code, limit);
  assert.ok(!JSON.stringify(warnings).includes('review'));
  const { listener, option } = listeners.get('agent/request-finish');
  assert.equal(option.prepend, true);
  for (const code of [repetition, limit]) {
    assert.equal(await listener({ reason: { kind: 'error', failure: { code } } }, () => assert.fail('veto must short-circuit')), undefined);
  }
  const retry = { kind: 'retry' };
  assert.equal(await listener({ reason: { kind: 'error', failure: { code: 'SERVER' } } }, () => retry), retry);
  for (const reason of [success.reason, { kind: 'aborted', failure: { code: 'ABORTED' } }]) {
    let forwarded = 0;
    await listener({ reason }, () => { forwarded++; });
    assert.equal(forwarded, 1);
  }
});
