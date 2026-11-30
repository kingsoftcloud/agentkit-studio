/** Responses ingress for a frozen Agent; DSH owns the underlying conversation. */
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { sanitizeResourceCheck } from './resource-checks.mjs';

export const runtimeError = (code, status = 400) => Object.assign(new Error(code), { code, status });
const digest = value => createHash('sha256').update(value).digest('hex').slice(0, 32);
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const identity = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);

const INLINE_IMAGE = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/;
const MAX_RESPONSE_IMAGE_BYTES = 6 * 1024 * 1024;

export function responsesRequestFingerprint(request) {
  // Only an actual business identity changes the replay fingerprint; a run that
  // never named one keeps its pre-existing fingerprint.
  const businessDigest = request.businessInvocation?.businessDigest;
  return createHash('sha256').update(JSON.stringify({ version: businessDigest ? 2 : 1, input: request.input,
    model: request.model ?? null, ...(request.images?.length ? { images: request.images } : {}),
    ...(businessDigest ? { businessDigest } : {}) })).digest('hex');
}

function userInput(input, allowImages) {
  if (typeof input === 'string' && input.trim()) return { input };
  if (!Array.isArray(input) || input.length !== 1) throw runtimeError('RESPONSES_SINGLE_USER_MESSAGE_REQUIRED');
  const message = input[0];
  if (!object(message) || message.role !== 'user' || (message.type && message.type !== 'message')
    || Object.keys(message).some(key => !['role', 'type', 'content'].includes(key))) throw runtimeError('RESPONSES_SINGLE_USER_MESSAGE_REQUIRED');
  if (typeof message.content === 'string' && message.content.trim()) return { input: message.content };
  if (!Array.isArray(message.content) || !message.content.length) throw runtimeError('RESPONSES_TEXT_INPUT_REQUIRED');
  let text = '', encodedBytes = 0;
  const images = [];
  for (const part of message.content) {
    if (object(part) && ['text', 'input_text'].includes(part.type) && typeof part.text === 'string'
      && Object.keys(part).every(key => ['type', 'text'].includes(key))) {
      text += part.text;
      continue;
    }
    if (!allowImages || !object(part) || part.type !== 'input_image') throw runtimeError('RESPONSES_TEXT_INPUT_REQUIRED');
    const match = typeof part.image_url === 'string' ? INLINE_IMAGE.exec(part.image_url) : null;
    if (!match || match[2].length % 4 || Object.keys(part).some(key => !['type', 'image_url', 'detail'].includes(key))
      || (part.detail !== undefined && part.detail !== 'auto')) throw runtimeError('RESPONSES_IMAGE_INPUT_INVALID');
    encodedBytes += part.image_url.length;
    if (images.length >= 8 || encodedBytes > MAX_RESPONSE_IMAGE_BYTES) throw runtimeError('RESPONSES_IMAGE_INPUT_TOO_LARGE', 413);
    images.push({ type: 'image', mediaType: match[1], data: match[2] });
  }
  if (!text.trim() && !images.length) throw runtimeError('RESPONSES_TEXT_INPUT_REQUIRED');
  return { input: text, ...(images.length ? { images } : {}) };
}

export function createRuntimeResponsesContract({ agentId, buildId, definitionId, versionId, token, model = '', models = [model], dynamicModels = false, allowImages = false }) {
  // Handles carry only scoped hashes. Their signature binds Agent, Build and
  // principal without a second transcript/response store beside DSH.
  const scope = buildId || JSON.stringify([versionId, definitionId]);
  const metadataIdentity = buildId ? { agentId, buildId } : { agentId, versionId, manifestSha256: definitionId };
  const sign = (value, principal = '') => createHmac('sha256', token).update(JSON.stringify([agentId, scope, principal, value])).digest('hex').slice(0, 32);
  const checked = (value, prefix, principal) => {
    const match = new RegExp(`^${prefix}_([a-f0-9]{32}${prefix === 'resp' ? '_[a-f0-9]{32}' : ''})_([a-f0-9]{32})$`).exec(value || '');
    if (!match || !timingSafeEqual(Buffer.from(sign(`${prefix}_${match[1]}`, principal)), Buffer.from(match[2]))) throw runtimeError('RESPONSES_HANDLE_INVALID', 404);
    return match[1].split('_');
  };
  const responseHandle = (session, run, principal) => { const value = `resp_${session}_${run}`; return `${value}_${sign(value, principal)}`; };
  const sessionHandle = (session, principal) => { const value = `conv_${session}`; return `${value}_${sign(value, principal)}`; };
  function readRequest(input, headers, verifiedPrincipal) {
    const allowed = ['input', 'stream', 'session_id', 'conversation', 'previous_response_id', 'request_id', 'model', 'user', 'account_id', 'metadata'];
    if (!object(input) || Object.keys(input).some(key => !allowed.includes(key))) throw runtimeError('RESPONSES_UNSUPPORTED_FIELD');
    if (input.stream !== undefined && typeof input.stream !== 'boolean') throw runtimeError('RESPONSES_INPUT_INVALID');
    if (input.model !== undefined && (dynamicModels
      ? typeof input.model !== 'string' || !/^[^\s\x00-\x1f\x7f]{1,512}$/.test(input.model)
      : !models.includes(input.model))) throw runtimeError('RESPONSES_FROZEN_MODEL_MISMATCH');
    for (const field of ['session_id', 'user', 'account_id', 'request_id']) if (input[field] !== undefined && !identity(input[field])) throw runtimeError('RESPONSES_INPUT_INVALID');
    if (input.metadata !== undefined && (!object(input.metadata) || Object.entries(input.metadata).some(([key, value]) => key !== 'agentengine' && (key.length > 64 || typeof value !== 'string' || value.length > 512))
      || Object.keys(input.metadata).length > 17)) throw runtimeError('RESPONSES_METADATA_INVALID');
    const principal = verifiedPrincipal ?? JSON.stringify([input.account_id || '', input.user || '']);
    let conversation = input.conversation;
    if (object(conversation) && Object.keys(conversation).length === 1) conversation = conversation.id;
    if (conversation !== undefined && !identity(conversation)) throw runtimeError('RESPONSES_INPUT_INVALID');
    if ((conversation && input.session_id && conversation !== input.session_id) || (conversation && input.previous_response_id)) throw runtimeError('RESPONSES_SESSION_CONFLICT');
    const ids = [input.request_id, headers['idempotency-key'], input.metadata?.agentengine?.invocation_id].filter(value => value !== undefined);
    if (ids.some(value => !identity(value)) || new Set(ids).size > 1) throw runtimeError('RESPONSES_REQUEST_ID_INVALID');
    const requestId = ids[0] || randomUUID();
    const label = conversation || input.session_id;
    const conversationSession = label?.startsWith('conv_') ? checked(label, 'conv', principal)[0] : undefined;
    let prior;
    if (input.previous_response_id !== undefined) {
      if (typeof input.previous_response_id !== 'string') throw runtimeError('RESPONSES_INPUT_INVALID');
      prior = checked(input.previous_response_id, 'resp', principal);
    }
    return { label, conversationSession, prior, principal,
      request: { ...userInput(input.input, allowImages), requestId, stream: input.stream === true,
        ...(verifiedPrincipal === undefined ? {} : { sessionLabel: label || requestId }),
        model: input.model ?? model, createdAt: Math.floor(Date.now() / 1000), metadata: { ...(input.metadata || {}), agentkit: metadataIdentity } } };
  }
  function bindRequest({ label, conversationSession, prior, principal, request }, nativeSessionId) {
    const { requestId } = request;
    let session = conversationSession ?? digest(JSON.stringify([agentId, scope, principal, label || requestId]));
    if (nativeSessionId !== undefined) {
      const registered = /^runtime-([a-f0-9]{32})$/.exec(nativeSessionId);
      if (!registered) throw runtimeError('RUNTIME_SESSION_METADATA_INVALID', 503);
      session = registered[1];
    }
    let previous;
    if (prior) {
      const [priorSession, priorRun] = prior;
      if (label && session !== priorSession) throw runtimeError('RESPONSES_SESSION_CONFLICT');
      session = priorSession;
      previous = { sessionId: `runtime-${session}`, occurrenceId: `run_${priorRun}` };
    }
    const run = digest(JSON.stringify([session, requestId]));
    return { ...request, sessionId: `runtime-${session}`, runId: `run_${run}`,
      responseId: responseHandle(session, run, principal), conversationId: sessionHandle(session, principal), previous };
  }
  return {
    nativeSessionForHandle(handle, principal) {
      return `runtime-${checked(handle, 'conv', principal)[0]}`;
    },
    retrieval(responseId, principal) {
      const [session, run] = checked(responseId, 'resp', principal);
      return { agentId, buildId, sessionId: `runtime-${session}`, runId: `run_${run}`, responseId, conversationId: sessionHandle(session, principal),
        metadata: { agentkit: metadataIdentity } };
    },
    cancellation(responseId) {
      // Cancellation holds the Agent bearer, but has no body carrying a user.
      // Active entries verify the complete opaque response ID before aborting.
      if (!/^resp_[a-f0-9]{32}_[a-f0-9]{32}_[a-f0-9]{32}$/.test(responseId)) throw runtimeError('RESPONSES_HANDLE_INVALID', 404);
      return `run_${responseId.split('_')[2]}`;
    },
    parse(input, headers = {}, { principal } = {}) {
      return bindRequest(readRequest(input, headers, principal));
    },
    async parseManaged(input, headers, { principal, findNativeSession }) {
      const parsed = readRequest(input, headers, principal);
      // Public session labels can survive deployment updates. Signed handles
      // still belong to the version that issued them.
      const { label, conversationSession, prior, request } = parsed;
      const nativeSessionId = !conversationSession && (label || !prior) ? await findNativeSession(label || request.requestId) : undefined;
      return bindRequest(parsed, nativeSessionId);
    },
  };
}

export function runtimeResponse(request, result = {}, status = 'in_progress', output = []) {
  const { inputTokens: input, outputTokens: generated } = result.tokenUsage ?? {};
  const usageReported = [input, generated].every(value => Number.isSafeInteger(value) && value >= 0)
    && Number.isSafeInteger(input + generated);
  const text = status === 'completed' ? String(result.output || '') : '';
  return { id: request.responseId, object: 'response', created_at: request.createdAt, status, model: request.model,
    session_id: request.publicSessionId || request.conversationId, conversation: { id: request.conversationId }, metadata: Array.isArray(result.resourceChecks)
      ? { ...request.metadata, agentkit: { ...request.metadata?.agentkit, resourceChecks: result.resourceChecks.map(sanitizeResourceCheck).filter(Boolean) } } : request.metadata,
    output, output_text: text, error: result.error || null,
    ...(usageReported ? { usage: { input_tokens: input, output_tokens: generated, total_tokens: input + generated } } : {}) };
}
