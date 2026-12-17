import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { hostFetch } from '../../http-fetch.mjs';
import { isKingsoftModelEndpoint } from '../../model-endpoint.mjs';
import { KSYUN_DEFAULT_ROUTE } from '../../model-route.mjs';
import { normalizeResponsesSse } from '../../responses-sse.mjs';
import { listenModelProxy } from '../../providers/codex-model-proxy.mjs';

const admissionHeader = 'x-agentkit-local-model-proxy';
const gateways = new Map(['http', 'https'].map(scheme => [scheme, scheme + '://kspmas.ksyun.com/v1']));
const hopHeaders = ['host', 'connection', 'keep-alive', 'transfer-encoding', 'te', 'trailer', 'upgrade',
  'proxy-authorization', 'proxy-authenticate', 'proxy-connection', admissionHeader];

function endToEndHeaders(headers) {
  const result = new Headers(headers);
  const connection = result.get('connection') || '';
  for (const name of [...connection.split(',').map(value => value.trim()).filter(Boolean), ...hopHeaders]) result.delete(name);
  return result;
}

/** The DSH adapter owns the request, including tool history, per-call headers and credentials. */
export function createDshResponsesProxy(fetchImpl = hostFetch) {
  return listenModelProxy(admit => async (request, response) => {
    if (admit(request).rejection) { response.writeHead(401).end(); return; }
    const path = new URL(request.url, 'http://localhost');
    const scheme = /^\/agentkit\/models\/(https?)\/v1\/responses$/.exec(path.pathname)?.[1];
    if (request.method !== 'POST' || !gateways.has(scheme)) { response.writeHead(404).end(); return; }
    const abort = new AbortController();
    const disconnect = () => { if (!response.writableEnded) abort.abort(); };
    response.once('close', disconnect);
    try {
      const upstream = await fetchImpl(gateways.get(scheme) + '/responses' + path.search, {
        method: 'POST', headers: endToEndHeaders(request.headers), body: request, duplex: 'half',
        signal: abort.signal, redirect: 'error',
      });
      const headers = endToEndHeaders(upstream.headers);
      const sse = upstream.ok && /^text\/event-stream(?:\s*;|$)/i.test(headers.get('content-type') || '');
      if (sse || headers.has('content-encoding')) headers.delete('content-length');
      headers.delete('content-encoding'); // Fetch delivers decompressed response bytes.
      response.writeHead(upstream.status, Object.fromEntries(headers));
      if (!upstream.body) { response.end(); return; }
      response.flushHeaders();
      await pipeline(Readable.from(sse ? normalizeResponsesSse(upstream.body) : upstream.body), response, { signal: abort.signal });
    } catch {
      if (!response.headersSent && !response.destroyed) {
        response.writeHead(502, { 'Content-Type': 'application/json' }).end('{"error":{"message":"Model gateway connection failed"}}');
      } else if (!response.writableEnded) response.destroy();
    } finally {
      response.off('close', disconnect);
    }
  }, admissionHeader);
}

function gatewayFor(route, profile) {
  if (!route.startsWith('agentkit-studio-') || profile?.api !== 'openai-responses' ||
      (profile.transport && profile.transport !== 'sse')) return;
  const base = profile.baseURL?.replace(/\/$/, '');
  for (const [scheme, gateway] of gateways) if (base === gateway) return scheme;
}

// Older Studio profiles expanded one configured model to the entire
// gateway catalog, but left the selected model's effort on the shared route.
// DSH validates that effort even for siblings with no reasoning capability.
function scopedReasoning(route, profile) {
  const level = profile?.reasoning;
  if (!level || !route.startsWith('agentkit-studio-') || !isKingsoftModelEndpoint(profile.baseURL)
      || !Array.isArray(profile.models) || profile.models.length < 2) return profile;
  const supports = model => Object.hasOwn(model?.reasoningEfforts || {}, level);
  if (!profile.models.some(supports) || profile.models.every(supports)) return profile;
  const { reasoning, ...rest } = profile;
  return { ...rest, models: profile.models.map(model => supports(model) && model.defaultReasoningEffort === undefined
    ? { ...model, defaultReasoningEffort: reasoning } : model) };
}

/** Project the live pi-ai config only. Durable profiles retain the original URL, model settings and credentials. */
export async function mountDshModelRoutes(ctx, { includePreset = true } = {}) {
  // Older profiles replace the entire providers map. Restore just the bundled
  // route in memory, without turning it into a user provider or changing the default.
  const preset = includePreset && ctx.get('settings')?.describe?.({ redactSecrets: true })
    .find(row => row.ns === 'llm-pi-ai')?.base?.providers?.[KSYUN_DEFAULT_ROUTE];
  const needsPreset = providers => preset && providers && !Object.hasOwn(providers, KSYUN_DEFAULT_ROUTE);
  const proxy = await createDshResponsesProxy();
  const local = new Map([...gateways].map(([scheme, gateway]) => [proxy.modelUrl(scheme), gateway]));
  const isPi = fiber => fiber?.runtime?.name === 'llm-pi-ai';
  let active = true;
  ctx.on('internal/config', (fiber, next) => {
    const raw = next();
    if (!active || !isPi(fiber) || !raw?.providers) return raw;
    let providers = needsPreset(raw.providers) ? { [KSYUN_DEFAULT_ROUTE]: preset, ...raw.providers } : undefined;
    for (const [route, profile] of Object.entries(raw.providers)) {
      const scheme = gatewayFor(route, profile);
      const scoped = scopedReasoning(route, profile);
      if (!scheme && scoped === profile) continue;
      providers ??= { ...raw.providers };
      providers[route] = scheme ? { ...scoped, baseURL: proxy.modelUrl(scheme) } : scoped;
    }
    return providers ? { ...raw, providers } : raw;
  }, { global: true });
  // Only this Host's live proxy URLs identify a durable upstream for discovery.
  ctx.on('llm-pi-ai/discovery-endpoint', (baseURL, next) => local.get(baseURL) ?? next(), { global: true });
  ctx.on('llm-pi-ai/request-headers', (request, headers, next) => {
    if (local.has(request.baseURL)) headers.set(admissionHeader, 'Bearer ' + proxy.apiKey);
    return next();
  }, { global: true });
  const refresh = async () => {
    for (const entry of ctx.get('loader')?.entries() ?? []) {
      const fiber = entry.fiber;
      if (!isPi(fiber) || fiber.uid == null) continue;
      const profiles = fiber.config?.providers;
      if (needsPreset(profiles) || Object.entries(profiles || {})
        .some(([route, profile]) => gatewayFor(route, profile) || scopedReasoning(route, profile) !== profile)) {
        await fiber.update(fiber.config, true);
      }
    }
  };
  ctx.effect(() => async () => {
    active = false;
    try { await refresh(); } finally { await proxy.close(); }
  }, 'agentkit-studio: native Responses transport');
  await refresh();
}
