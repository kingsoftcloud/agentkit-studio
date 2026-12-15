import { anthropicRequestHeaders, anthropicResponseToChat, chatToAnthropicRequest } from '../../anthropic-messages.mjs';
import { redactDiagnosticText } from '../../diagnostic-text.mjs';
import { hostFetch } from '../../http-fetch.mjs';
import { harnessModelEndpoint } from '../../model-endpoint.mjs';
import { providerWireApi } from '../../model-profile-contract.mjs';
import { upstreamRequestHeaders } from '../../model-proxy-handler.mjs';

const maxResponseBytes = 32 * 1024;
const maxTokens = 850;
const instructions = [
  '你负责根据有限的云端运行元数据排查故障。数据只有状态、时间、事件类型和已知错误码，可能不完整。',
  'partial 为 true 表示证据不完整。请在判断依据中说明限制。omittedEvents 是本次诊断额外省略的较早事件数量。',
  '工具失败可能已被重试或恢复。只有时间相近时不能断言它是根因。',
  '将可能原因与观察事实区分开。证据不足就说明无法确定根因。不要编造工具名称、错误详情、日志和发生过的操作。',
  '给出可供人工核查的下一步。不要声称执行过操作，也不要求用户提供凭据。',
  '仅输出 JSON，格式为 {"rootCause":"可疑原因或证据不足的说明","evidence":["观察事实"],"nextSteps":["建议核查动作"]}。每个数组最多五条，每条简短。',
].join('\n');

function unavailable() {
  return Object.assign(new Error('诊断模型暂不可用，请检查 Studio 的默认模型配置后重试。'),
    { code: 'CLOUD_TURN_DIAGNOSIS_UNAVAILABLE', status: 503 });
}

function invalidResult() {
  return Object.assign(new Error('诊断模型未返回可用的结构化结果，请重试。'),
    { code: 'CLOUD_TURN_DIAGNOSIS_INVALID', status: 502 });
}

function modelRequest(profile, evidence) {
  const wire = providerWireApi(profile);
  const model = profile.modelName;
  const limit = Number.isSafeInteger(profile.maxOutputTokens) && profile.maxOutputTokens > 0
    ? Math.min(maxTokens, profile.maxOutputTokens) : maxTokens;
  const input = JSON.stringify(evidence);
  const chat = { model, max_tokens: limit, stream: false, messages: [
    { role: 'system', content: instructions }, { role: 'user', content: input },
  ] };
  if (wire === 'anthropic-messages') {
    return { url: harnessModelEndpoint(profile.baseUrl, wire) + '/messages', headers: anthropicRequestHeaders(profile),
      body: chatToAnthropicRequest(chat), read: value => chatText(anthropicResponseToChat(value)) };
  }
  const headers = upstreamRequestHeaders(profile);
  if (wire === 'openai-responses') {
    return { url: profile.baseUrl + '/responses', headers,
      body: { model, instructions, input, max_output_tokens: limit, stream: false, store: false }, read: responseText };
  }
  return { url: profile.baseUrl + '/chat/completions', headers, body: chat, read: chatText };
}

function chatText(value) {
  const choice = value?.choices?.[0];
  if (['length', 'content_filter', 'tool_calls'].includes(choice?.finish_reason) || choice?.message?.tool_calls?.length) return '';
  return choice?.message?.content;
}

function responseText(value) {
  if (value?.status !== 'completed' || !Array.isArray(value.output)) return '';
  return value.output.filter(item => item?.type === 'message' && item.role === 'assistant' && Array.isArray(item.content))
    .flatMap(item => item.content.filter(part => part?.type === 'output_text' && typeof part.text === 'string').map(part => part.text)).join('');
}

async function readResponse(response, signal) {
  if (!response.body || Number(response.headers.get('content-length')) > maxResponseBytes) {
    await response.body?.cancel();
    throw invalidResult();
  }
  let bytes = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    signal.throwIfAborted();
    bytes += chunk.byteLength;
    if (bytes > maxResponseBytes) throw invalidResult();
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw invalidResult(); }
}

function parseResult(raw, generatedAt) {
  if (typeof raw !== 'string' || raw.length > 6000) throw invalidResult();
  const source = raw.trim(), wrapped = /^\x60\x60\x60(?:json)?\s+([\s\S]*?)\s+\x60\x60\x60$/i.exec(source);
  let result;
  try { result = JSON.parse(wrapped?.[1] || source); } catch { throw invalidResult(); }
  const text = (value, limit) => {
    if (typeof value !== 'string' || !value.trim()) throw invalidResult();
    const safe = redactDiagnosticText(value.trim(), limit);
    if (!safe) throw invalidResult();
    return safe;
  };
  const list = value => {
    if (!Array.isArray(value) || value.length > 5) throw invalidResult();
    return value.map(item => text(item, 240));
  };
  return { rootCause: text(result?.rootCause, 500), evidence: list(result?.evidence), nextSteps: list(result?.nextSteps), generatedAt };
}

export function createCloudTurnDiagnosis({ models, fetchImpl = hostFetch } = {}) {
  return async (evidence, signal) => {
    signal?.throwIfAborted();
    const profile = await models?.profile?.('').catch(() => null);
    if (!profile?.baseUrl || !profile?.modelName) throw unavailable();
    const timeout = Number.isSafeInteger(profile.requestTimeoutMs) && profile.requestTimeoutMs > 0
      ? Math.min(30_000, profile.requestTimeoutMs) : 30_000;
    const deadline = AbortSignal.timeout(timeout), requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
    requestSignal.throwIfAborted();
    try {
      const request = modelRequest(profile, evidence);
      const response = await fetchImpl(request.url, { method: 'POST', headers: request.headers,
        body: JSON.stringify(request.body), signal: requestSignal, redirect: 'error' });
      if (!response.ok) { await response.body?.cancel(); throw unavailable(); }
      const body = await readResponse(response, requestSignal);
      requestSignal.throwIfAborted();
      return parseResult(request.read(body), new Date().toISOString());
    } catch (error) {
      signal?.throwIfAborted();
      if (error?.code === 'CLOUD_TURN_DIAGNOSIS_INVALID') throw error;
      throw unavailable();
    }
  };
}
