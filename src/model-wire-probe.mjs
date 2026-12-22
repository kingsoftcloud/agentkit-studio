import { harnessModelEndpoint } from './model-endpoint.mjs';

// Manual diagnosis for a gateway that has no usable protocol declaration.
// Only probe the next route when the gateway explicitly rejects the previous one.
const PROBE_PROMPT = 'OK';
const PROBE_MAX_OUTPUT_TOKENS = 32;
const PROBE_TIMEOUT_MS = 10_000;
const routeUnavailable = ({ status, body }) => status === 404 || status === 405
  || status === 400 && ['unsupported_endpoint', 'unsupported_api', 'endpoint_not_supported'].includes(body?.error?.code);

/**
 * @typedef {'openai-responses' | 'openai-completions' | 'anthropic-messages' | 'unknown'} ModelWire
 */

export async function probeModelWire(options) {
  try { return (await inspectModelWire(options)).wire; }
  catch { return 'unknown'; }
}

export async function inspectModelWire({ baseUrl, modelName, apiKey, headers = {}, fetchImpl = fetch, timeoutMs = PROBE_TIMEOUT_MS, signal, onlyProtocol }) {
  const model = String(modelName ?? '').trim();
  const root = String(baseUrl ?? '').trim().replace(/\/+$/, '');
  if (!model || !root || signal?.aborted) return { wire: 'unknown' };
  const request = async (path, body, auth = 'bearer') => {
    let url;
    try { url = new URL(`${path === '/messages' ? harnessModelEndpoint(root, 'anthropic-messages') : root}${path}`); } catch { return { status: 0, body: null }; }
    if (!['http:', 'https:'].includes(url.protocol)) return { status: 0, body: null };
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), timeoutMs);
    const requestHeaders = new Headers({ 'content-type': 'application/json' });
    if (apiKey) requestHeaders.set(auth === 'anthropic' ? 'x-api-key' : 'authorization', auth === 'anthropic' ? apiKey : `Bearer ${apiKey}`);
    for (const [name, value] of Object.entries(headers)) requestHeaders.set(name, value);
    if (auth === 'anthropic' && !requestHeaders.has('anthropic-version')) requestHeaders.set('anthropic-version', '2023-06-01');
    try {
      const response = await fetchImpl(url, { method: 'POST', headers: requestHeaders, body: JSON.stringify(body), signal: signal ? AbortSignal.any([controller.signal, signal]) : controller.signal, redirect: 'error' });
      const text = await response.text();
      let value; try { value = JSON.parse(text); } catch { value = null; }
      return { status: response.status, body: value };
    } catch {
      return { status: 0, body: null, reason: signal?.aborted ? undefined : controller.signal.aborted ? 'timeout' : 'unavailable' };
    }
    finally { clearTimeout(timer); }
  };
  const result = ({ status, reason }, matches, wire) => {
    if (status >= 200 && status < 300 && matches) return { wire };
    const failure = status === 429 ? 'rate_limit' : status === 401 || status === 403 ? 'authentication' : reason;
    return { wire: 'unknown', ...(failure ? { reason: failure } : {}) };
  };
  if (!onlyProtocol || onlyProtocol === 'openai-responses') {
    const responses = await request('/responses', {
      model,
      max_output_tokens: PROBE_MAX_OUTPUT_TOKENS,
      input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: PROBE_PROMPT }] }],
    });
    if (onlyProtocol || !routeUnavailable(responses)) return result(responses,
      Array.isArray(responses.body?.output) && !responses.body.error, 'openai-responses');
  }
  if (!onlyProtocol || onlyProtocol === 'anthropic-messages') {
    const anthropic = await request('/messages', { model, max_tokens: PROBE_MAX_OUTPUT_TOKENS,
      messages: [{ role: 'user', content: PROBE_PROMPT }] }, 'anthropic');
    if (onlyProtocol || !routeUnavailable(anthropic)) return result(anthropic,
      anthropic.body?.type === 'message' && Array.isArray(anthropic.body.content), 'anthropic-messages');
  }
  if (onlyProtocol && onlyProtocol !== 'openai-completions') return { wire: 'unknown' };
  const chat = await request('/chat/completions', {
    model, max_tokens: PROBE_MAX_OUTPUT_TOKENS, messages: [{ role: 'user', content: PROBE_PROMPT }],
  });
  return result(chat, Array.isArray(chat.body?.choices) && !chat.body.error
    && chat.body.choices.some(choice => choice?.message?.role === 'assistant'), 'openai-completions');
}

/**
 * How many probes may be in flight at once.
 *
 * Serial per gateway (a batch of probes must not look like a burst to one
 * provider) and bounded across gateways, which is what this constant caps.
 */
export const PROBE_CONCURRENCY = 5;

/**
 * Probe many models of one gateway, preserving input order.
 *
 * Each entry is `{ modelName, wire }`; a failing probe never rejects the batch,
 * it reports `unknown` for that model.
 *
 * @param {object} options - batch inputs.
 * @param {string} options.baseUrl - the gateway base URL.
 * @param {string} [options.apiKey] - bearer credential.
 * @param {Record<string, string>} [options.headers] - configured request headers.
 * @param {readonly string[]} options.models - model ids to probe.
 * @param {typeof fetch} [options.fetchImpl] - transport.
 * @param {number} [options.concurrency] - parallel probes.
 * @param {AbortSignal} [options.signal] - lifetime of the enclosing batch.
 * @returns {Promise<Array<{ modelName: string, wire: ModelWire }>>}
 */
export async function probeModelWires({ baseUrl, apiKey, headers = {}, models, fetchImpl = fetch, concurrency = PROBE_CONCURRENCY, signal }) {
  const queue = [...new Set((models || []).map(model => String(model ?? '').trim()).filter(Boolean))];
  const results = new Array(queue.length);
  let next = 0;
  const worker = async () => {
    while (true) {
      const index = next++;
      if (index >= queue.length) return;
      results[index] = { modelName: queue[index], wire: await probeModelWire({ baseUrl, apiKey, headers, modelName: queue[index], fetchImpl, signal }) };
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, queue.length)) }, worker));
  return results;
}
