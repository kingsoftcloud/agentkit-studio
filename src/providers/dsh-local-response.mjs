/** Stream one in-process model request and cancel it when its consumer stops. */
function createAsyncQueue() {
  const values = [];
  const waiters = [];
  let closed = false;
  let failure;
  return {
    push(value) {
      if (closed) return;
      const waiter = waiters.shift();
      if (waiter) waiter.resolve({ value, done: false });
      else values.push(value);
    },
    close() {
      if (closed) return;
      closed = true;
      while (waiters.length) waiters.shift().resolve({ value: undefined, done: true });
    },
    fail(error) {
      if (closed) return;
      closed = true;
      failure = error;
      while (waiters.length) waiters.shift().reject(error);
    },
    async next() {
      if (values.length) return { value: values.shift(), done: false };
      if (failure) throw failure;
      if (closed) return { value: undefined, done: true };
      return new Promise((resolve, reject) => waiters.push({ resolve, reject }));
    },
    [Symbol.asyncIterator]() { return this; },
  };
}

export async function* streamDshLocalResponse(handler, payload, context, decodeRecord) {
  const requestBody = Buffer.from(JSON.stringify(payload));
  const queue = createAsyncQueue();
  const consumer = new AbortController();
  const signal = context.signal ? AbortSignal.any([context.signal, consumer.signal]) : consumer.signal;
  const errorChunks = [];
  const request = {
    async *[Symbol.asyncIterator]() { yield requestBody; },
  };
  const response = {
    headersSent: false,
    writableEnded: false,
    statusCode: 200,
    writeHead(status) { this.headersSent = true; this.statusCode = status; },
    write(chunk) {
      const value = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      if (this.statusCode >= 400) errorChunks.push(value);
      queue.push(value);
      return true;
    },
    end(chunk = '') { if (chunk) this.write(chunk); this.writableEnded = true; queue.close(); },
  };
  const handlerPromise = Promise.resolve().then(() => handler(request, response, { ...context, signal })).catch(error => {
    queue.fail(error);
    throw error;
  });
  // The consumer can return before the local handler settles.
  void handlerPromise.catch(() => {});
  let buffer = '';
  try {
    for await (const chunk of queue) {
      buffer += chunk;
      let split = buffer.indexOf('\n\n');
      while (split >= 0) {
        const record = buffer.slice(0, split);
        buffer = buffer.slice(split + 2);
        yield* decodeRecord(record);
        split = buffer.indexOf('\n\n');
      }
    }
    if (buffer.trim()) yield* decodeRecord(buffer);
    await handlerPromise;
    if (response.statusCode >= 400) {
      let detail;
      try { detail = JSON.parse(errorChunks.join(''))?.error; } catch { detail = undefined; }
      const error = new Error(detail?.message || `Studio local runtime failed (${response.statusCode})`);
      error.code = detail?.code || 'STUDIO_LOCAL_RUNTIME_FAILED';
      throw error;
    }
  } catch (error) {
    await handlerPromise.catch(() => {});
    if (response.statusCode >= 400) {
      const detail = String(error?.message || 'Studio local runtime failed');
      const wrapped = new Error(detail);
      wrapped.code = error?.code || 'STUDIO_LOCAL_RUNTIME_FAILED';
      throw wrapped;
    }
    throw error;
  } finally {
    if (!response.writableEnded) {
      queue.close();
      consumer.abort();
    }
  }
}
