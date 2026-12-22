export const DEFAULT_KSYUN_BASE_URL = 'https://kspmas.ksyun.com/v1';

export function isKingsoftModelEndpoint(baseUrl) {
  const endpoint = String(baseUrl || '').replace(/\/+$/, '');
  return endpoint === DEFAULT_KSYUN_BASE_URL || endpoint === 'http://kspmas.ksyun.com/v1';
}

/** Keep compatibility fields valid when a Kingsoft connection changes OpenAI protocol. */
export function dshGatewayCompatibility(api, baseUrl) {
  if (api === 'anthropic-messages') return {};
  return { compat: {
    supportsDeveloperRole: false,
    // Older Chat-only proxies reject the store field. Kspmas accepts store: false on both APIs.
    ...(api === 'openai-completions' && !isKingsoftModelEndpoint(baseUrl) ? { supportsStore: false } : {}),
  } };
}

/** Complete an OpenAI-compatible base URL without discarding a custom gateway prefix. */
export function normalizeModelEndpoint(value, provider = 'custom') {
  let input = String(value || '').trim();
  if (!input) return provider === 'ksyun' ? DEFAULT_KSYUN_BASE_URL : provider === 'openai' ? 'https://api.openai.com/v1' : '';
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) {
    input = (/^(localhost|127\.\d+\.\d+\.\d+|\[::1\])(?::\d+)?(?:\/|$)/i.test(input) ? 'http://' : 'https://') + input;
  }
  let url;
  try { url = new URL(input); } catch { throw Object.assign(new Error('请填写有效的模型服务地址'), { code: 'MODEL_ENDPOINT_INVALID' }); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw Object.assign(new Error('模型服务地址须使用 HTTP(S)，且不包含账号、查询参数或片段'), { code: 'MODEL_ENDPOINT_INVALID' });
  }
  let path = url.pathname.replace(/\/+$/, '').replace(/\/(?:chat\/completions|responses|models)$/, '');
  if (!path) path = '/v1';
  url.pathname = path;
  return url.href.replace(/\/$/, '');
}

// pi-ai uses the Anthropic SDK, which supplies /v1/messages itself. The
// Studio catalog, wire probes and engine use /models and /messages instead.
export function piAiEndpoint(baseUrl, protocol) {
  if (protocol !== 'anthropic-messages') return baseUrl;
  return baseUrl.replace(/([^/])\/v1(?:\/messages)?\/*$/, '$1');
}

export function studioApiEndpoint(value, protocol) {
  const baseUrl = normalizeModelEndpoint(value);
  return baseUrl && protocol === 'anthropic-messages' ? piAiEndpoint(baseUrl, protocol) + '/v1' : baseUrl;
}

/** Harness appends `/messages` to an Anthropic API root with its version. */
// pi-ai uses the Anthropic SDK, which supplies /v1/messages itself. The
// Studio catalog, wire probes and engine use /models and /messages instead.
export function piAiEndpoint(baseUrl, protocol) {
  if (protocol !== 'anthropic-messages') return baseUrl;
  return baseUrl.replace(/([^/])\/v1(?:\/messages)?\/*$/, '$1');
}

export function studioApiEndpoint(value, protocol) {
  const baseUrl = normalizeModelEndpoint(value);
  return baseUrl && protocol === 'anthropic-messages' ? piAiEndpoint(baseUrl, protocol) + '/v1' : baseUrl;
}

export function harnessModelEndpoint(baseUrl, protocol) {
  if (protocol !== 'anthropic-messages') return baseUrl;
  const url = new URL(baseUrl);
  if (url.origin === 'https://api.deepseek.com' && url.pathname.replace(/\/+$/, '') === '/anthropic') {
    url.pathname = '/anthropic/v1';
    return url.href;
  }
  return baseUrl;
}
