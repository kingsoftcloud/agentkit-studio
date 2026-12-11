import { createHash } from 'node:crypto';
import { runtimeError } from './runtime-responses-contract.mjs';

const fields = ['messages', 'model', 'stream', 'stream_options', 'n', 'user'];
const roles = ['system', 'developer', 'user', 'assistant'];
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const textParts = parts => Array.isArray(parts) && parts.length > 0 && parts.every(part => object(part)
  && part.type === 'text' && typeof part.text === 'string' && Object.keys(part).every(key => ['type', 'text'].includes(key)));

export function parseKsxcChatCompletion(body) {
  if (!object(body) || Object.keys(body).some(key => !fields.includes(key)) || (body.n !== undefined && body.n !== 1)) {
    throw runtimeError('RESPONSES_CHAT_COMPLETION_UNSUPPORTED_FIELD');
  }
  const options = body.stream_options;
  if (options !== undefined && (body.stream !== true || !object(options)
    || Object.keys(options).some(key => key !== 'include_usage')
    || (options.include_usage !== undefined && typeof options.include_usage !== 'boolean'))) {
    throw runtimeError('RESPONSES_CHAT_COMPLETION_STREAM_OPTIONS_INVALID');
  }
  if (!Array.isArray(body.messages) || body.messages.at(-1)?.role !== 'user') throw runtimeError('RESPONSES_CHAT_COMPLETION_USER_MESSAGE_REQUIRED');
  const images = [];
  const messages = body.messages.map((message, index) => {
    if (!object(message) || !roles.includes(message.role)
      || Object.keys(message).some(key => !['role', 'content', 'name'].includes(key))
      || (message.name !== undefined && (typeof message.name !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(message.name)))) {
      throw runtimeError('RESPONSES_CHAT_COMPLETION_MESSAGE_UNSUPPORTED');
    }
    const content = index === body.messages.length - 1 && Array.isArray(message.content)
      ? message.content.filter(part => {
        if (part?.type !== 'image_url') return true;
        if (!object(part.image_url) || Object.keys(part).some(key => !['type', 'image_url'].includes(key))
          || Object.keys(part.image_url).some(key => !['url', 'detail'].includes(key))) throw runtimeError('RESPONSES_IMAGE_INPUT_INVALID');
        images.push({ type: 'input_image', image_url: part.image_url.url, detail: part.image_url.detail });
        return false;
      }) : message.content;
    const text = typeof content === 'string' ? content
      : textParts(content) ? content.map(part => part.text).join('')
        : Array.isArray(content) && !content.length && images.length ? '' : null;
    if (text === null || (!text.trim() && !images.length)) throw runtimeError('RESPONSES_TEXT_INPUT_REQUIRED');
    return { role: message.role, content: text, ...(message.name ? { name: message.name } : {}) };
  });
  // Chat roles describe client-supplied context inside a frozen Agent turn.
  // They cannot replace the Agent instructions or bind a business principal.
  const input = messages.length === 1 && !messages[0].name ? messages[0].content
    : `Continue this client-provided chat transcript by answering the final user message.\n${JSON.stringify(messages)}`;
  return {
    input: { input: images.length ? [{ role: 'user', content: [
      ...(input ? [{ type: 'input_text', text: input }] : []), ...images,
    ] }] : input, model: body.model, stream: body.stream, user: body.user },
    includeUsage: options?.include_usage === true,
    lastUserText: messages.at(-1).content,
  };
}

function envelope(response, chunk = false) {
  const id = createHash('sha256').update(response.id).digest('hex').slice(0, 32);
  return { id: `chatcmpl-${id}`, object: chunk ? 'chat.completion.chunk' : 'chat.completion', created: response.created_at, model: response.model };
}

function usage(response) {
  const value = response.usage;
  return value && { prompt_tokens: value.input_tokens, completion_tokens: value.output_tokens, total_tokens: value.total_tokens };
}

export function ksxcChatCompletion(response) {
  return { ...envelope(response), choices: [{ index: 0, message: { role: 'assistant', content: response.output_text }, finish_reason: 'stop' }],
    ...(response.usage ? { usage: usage(response) } : {}) };
}

export function ksxcChatError(code, status) {
  return { error: { code, message: code, type: status >= 500 ? 'server_error' : 'invalid_request_error', param: null } };
}

// Some CLI errors have a domain code but no HTTP status.
export function ksxcFailureStatus(error) {
  if (error?.status) return error.status;
  switch (error?.code) {
    case 'KSXC_CONNECTION_EXPIRED': return 401;
    case 'KSXC_CONNECTION_REQUIRED':
    case 'KSXC_EXPLICIT_AUTH_REJECTED':
    case 'KSXC_MODEL_FORBIDDEN': return 403;
    case 'KSXC_MODEL_RATE_LIMITED': return 429;
    default: return 500;
  }
}

export function ksxcChatChunks(event, { response }, includeUsage) {
  if (!response) return [];
  if (event !== 'response.created' && event !== 'response.completed') return [];
  const base = envelope(response, true);
  const chunk = (delta, finish_reason = null) => ({ ...base, choices: [{ index: 0, delta, finish_reason }], ...(includeUsage ? { usage: null } : {}) });
  if (event === 'response.created') return [chunk({ role: 'assistant' })];
  // Only the completed projection identifies the committed assistant answer.
  return [chunk({ content: response.output_text }), chunk({}, 'stop'), ...(includeUsage ? [{ ...base, choices: [], usage: usage(response) ?? null }] : [])];
}
