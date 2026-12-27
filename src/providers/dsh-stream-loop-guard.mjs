/** Detect repeated reasoning in one DSH model response. State belongs to the response. */
const WINDOW_CHARS = 2048;
const CHECK_EVERY_CHARS = 256;
const MIN_REASONING_CHARS = 8192;
const MIN_REPEATED_CHARS = 1024;
const MIN_CYCLES = 6;
const MAX_OPEN_WINDOWS = 8;
const DEFAULT_CHAR_LIMIT = 131072;
const CLOSE_TIMEOUT_MS = 1000;

const REPETITIVE_OUTPUT = Object.freeze({
  code: 'MODEL_REPETITIVE_OUTPUT',
  message: 'Model reasoning repeated and generation was stopped. Try a shorter request or a lower reasoning effort.',
});
const REASONING_OUTPUT_LIMIT = Object.freeze({
  code: 'MODEL_REASONING_OUTPUT_LIMIT',
  message: 'Model reasoning exceeded the output limit and generation was stopped. Try a shorter request or a lower reasoning effort.',
});

function suffixPeriod(text, borders) {
  // Compute prefix borders over the reversed window so a complete cycle can
  // start anywhere in the suffix and its last repetition may be partial.
  const end = text.length - 1;
  for (let i = 1; i <= end; i++) {
    const char = text.charCodeAt(end - i);
    let border = borders[i - 1];
    while (border && char !== text.charCodeAt(end - border)) border = borders[border - 1];
    if (char === text.charCodeAt(end - border)) border++;
    borders[i] = border;
    const length = i + 1;
    const period = length - border;
    if (length >= MIN_REPEATED_CHARS && length >= MIN_CYCLES * period && /\p{L}/u.test(text.slice(-2 * period))) {
      return { period, repeatedChars: length };
    }
  }
}

function createDetector(charLimit) {
  const windows = new Map();
  let borders, chars = 0;
  return chunk => {
    if (chunk.type === 'block-end') windows.delete(chunk.index);
    if (chunk.type !== 'reasoning-delta' || !chunk.text) return;
    let state = windows.get(chunk.index);
    if (!state) {
      if (windows.size === MAX_OPEN_WINDOWS) windows.delete(windows.keys().next().value);
      state = { tail: '', untilCheck: MIN_REASONING_CHARS };
      windows.set(chunk.index, state);
    }

    // Check at the same offsets for a single large delta and for token-sized
    // deltas. A provider's chunk boundaries cannot reset or advance the rule.
    for (let offset = 0; offset < chunk.text.length;) {
      const count = Math.min(chunk.text.length - offset, state.untilCheck, charLimit ? charLimit - chars : Infinity);
      state.tail = (state.tail + chunk.text.slice(offset, offset + count)).slice(-WINDOW_CHARS);
      state.untilCheck -= count;
      chars += count;
      offset += count;
      if (state.untilCheck === 0) {
        state.untilCheck = CHECK_EVERY_CHARS;
        const repeated = suffixPeriod(state.tail, borders ??= new Uint16Array(WINDOW_CHARS));
        if (repeated) return { failure: REPETITIVE_OUTPUT, chars, ...repeated };
      }
      if (charLimit && chars === charLimit) return { failure: REASONING_OUTPUT_LIMIT, chars };
    }
  };
}

async function closeForGuard(iterator, timeoutMs) {
  if (!iterator.return) return 'unavailable';
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(() => iterator.return()).then(() => 'closed', () => 'failed'),
      new Promise(resolve => { timer = setTimeout(resolve, timeoutMs, 'timed-out'); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function* guardDshReasoningStream(source, { mode, charLimit, signal, onHit, closeTimeoutMs = CLOSE_TIMEOUT_MS }) {
  const detect = createDetector(charLimit);
  const iterator = source[Symbol.asyncIterator]();
  let finished = false, hit;
  try {
    for (;;) {
      let item;
      try {
        item = await iterator.next();
      } catch (error) {
        // Async iteration propagates upstream read failures directly.
        finished = true;
        throw error;
      }
      if (item.done) {
        finished = true;
        return;
      }
      if (!hit) {
        hit = detect(item.value);
        if (hit && !signal?.aborted) {
          const { failure, ...counts } = hit;
          const observation = { code: failure.code, ...counts };
          if (mode === 'enforce') {
            // DSH settles the error only once this iterator ends. A failed or
            // stalled cleanup must not replace the failure with a thrown error.
            finished = true;
            const cleanup = await closeForGuard(iterator, closeTimeoutMs);
            if (signal?.aborted) return;
            onHit({ ...observation, cleanup });
            yield { type: 'finish', reason: { kind: 'error', failure } };
            return;
          }
          onHit(observation);
        }
      }
      yield item.value;
    }
  } finally {
    if (!finished) await iterator.return?.();
  }
}

export function mountDshStreamLoopGuard(ctx, { env, isEligible }) {
  const configuredMode = env.AGENTKIT_LOOP_GUARD_MODE;
  if (configuredMode === 'off') return;
  const mode = configuredMode === 'enforce' ? 'enforce' : 'observe';
  const configured = env.AGENTKIT_REASONING_CHAR_LIMIT;
  const limit = /^\d+$/.test(configured ?? '') ? Number(configured) : DEFAULT_CHAR_LIMIT;
  const charLimit = Number.isSafeInteger(limit) ? limit : DEFAULT_CHAR_LIMIT;

  ctx.on('llm/stream', (request, next) => {
    if (!isEligible(request)) return next();
    return guardDshReasoningStream(next(), {
      mode, charLimit, signal: request.signal,
      onHit: hit => {
        try { ctx.logger?.warn('DSH reasoning guard (%s): %o', mode, { sessionId: request.sessionId, ...hit }); }
        catch { /* logging must not affect the stream outcome */ }
      },
    });
  }, { prepend: true });

  if (mode === 'enforce') ctx.on('agent/request-finish', async ({ reason }, next) => {
    if (reason.kind === 'error'
      && (reason.failure.code === REPETITIVE_OUTPUT.code || reason.failure.code === REASONING_OUTPUT_LIMIT.code)) return undefined;
    return next();
  }, { prepend: true });
}
