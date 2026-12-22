export function textOf(message) {
  if (!message || typeof message !== 'object') return '';
  const content = message.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter(part => part?.type === 'text' || part?.kind === 'text')
    .map(part => String(part.text || part.value || '')).join('');
}

/** User tasks include reminders delivered by the official cloud scheduler. */
export function isDshUserInput(message) {
  return message?.role === 'user' && (!message.source || ['user', 'schedule'].includes(message.source.kind));
}

export function isDshUserMessageEvent(data) {
  if (!data?.message) return isDshUserInput(data);
  return isDshUserInput(data.message) && isDshUserInput({ role: data.message.role, source: data.source });
}

/** Current DSH peer delivery and runtime completion notices remain recorded context. */
export function isDshAgentNotice(message) {
  return message?.role === 'user' && ((message.source?.kind === 'agent-message' && message.source.form === 'relay')
    || (message.source?.kind === 'subagent-settled' && message.source.form === 'notice'));
}

/** Read the requested image through the pinned Host's byte-budget contract. */
export function readDshImageRequest(store, ref, signal) {
  const maxImageBytes = 2 * 1024 * 1024;
  return store.readImageRequest(ref, {
    width: ref.width,
    height: ref.height,
    maxImageBytes,
    imageTargetBytes: maxImageBytes,
  }, signal);
}

/** Resolve DSH's durable image receipts only at the model transport boundary. */
export async function gatewayHistory(messages, { attachments, signal, includeNotices = false } = {}) {
  const images = new Map();
  const contentOf = async message => {
    if (typeof message.content === 'string') return message.content;
    const parts = [];
    for (const block of Array.isArray(message.content) ? message.content : []) {
      if (block?.type === 'text' || block?.kind === 'text') {
        parts.push({ type: 'text', text: String(block.text || block.value || '') });
      } else if (block?.type === 'image') {
        if (block.offloaded === true) {
          parts.push({ type: 'text', text: `[Image ${block.attachment?.name || block.attachment?.attachmentId || ''} omitted from this request]` });
          continue;
        }
        const ref = block.attachment;
        const store = typeof attachments === 'function' ? attachments() : attachments;
        if (!ref?.attachmentId || !store?.readImageRequest) {
          throw Object.assign(new Error('无法读取会话图片，请确认 DSH 附件服务已启用'), { code: 'STUDIO_IMAGE_ATTACHMENT_UNAVAILABLE' });
        }
        if (!images.has(ref.attachmentId)) {
          // Admission, integrity verification, encoding and caching belong to
          // DSH. Never treat an attachment identifier as a filesystem path.
          const version = await readDshImageRequest(store, ref, signal);
          images.set(ref.attachmentId, { type: 'image_url', image_url: {
            url: `data:${version.mediaType};base64,${Buffer.from(version.data).toString('base64')}`,
          } });
        }
        parts.push(images.get(ref.attachmentId));
      }
    }
    return parts.some(part => part.type === 'image_url') ? parts : parts.map(part => part.text).join('');
  };
  const history = [];
  for (const message of Array.isArray(messages) ? messages : []) {
    if (isDshUserInput(message) || (includeNotices && isDshAgentNotice(message))) {
      const content = await contentOf(message);
      if (content?.length) history.push({ role: 'user', content });
    } else if (message?.role === 'assistant') {
      const calls = Array.isArray(message.content) ? message.content.filter(block => block?.type === 'tool-call')
        .map(block => ({ id: String(block.id || ''), type: 'function', function: { name: String(block.name || ''), arguments: String(block.arguments || '{}') } }))
        .filter(call => call.id && call.function.name) : [];
      const reasoning = Array.isArray(message.content)
        ? message.content.filter(block => block?.type === 'reasoning' || block?.kind === 'reasoning')
          .map(block => String(block.text || block.value || '')).join('')
        : (typeof message.reasoning_content === 'string' ? message.reasoning_content : '');
      const content = await contentOf(message);
      if (content || calls.length || reasoning) {
        history.push({
          role: 'assistant',
          content: content || null,
          ...(reasoning ? { reasoning_content: reasoning } : {}),
          ...(calls.length ? { tool_calls: calls } : {}),
        });
      }
    } else if (message?.role === 'tool' && message.toolCallId) {
      const content = await contentOf(message);
      if (content?.length) history.push({ role: 'tool', tool_call_id: String(message.toolCallId), content });
    }
  }
  return history;
}
