import { redactDiagnosticText } from './diagnostic-text.mjs'

export const TRACE_TEXT_MAX_BYTES = 4096
const SCAN_LIMIT = 32768

// Only the configured Agent prompt, this request's user text and settled
// assistant text cross this boundary. Never serialize arbitrary session events.
export function traceText(value) {
  return traceTextPreview(value).text
}

export function traceTextPreview(value) {
  if (typeof value !== 'string' || !value) return { text: '' }
  const prefix = value.slice(0, SCAN_LIMIT)
    .replace(/data:[^\s,]{0,256};base64,[a-z0-9+/=_-]+/gi, '[attachment]')
  const clean = redactDiagnosticText(prefix, 8192).toWellFormed()
  const bytes = Buffer.from(clean)
  if (bytes.length <= TRACE_TEXT_MAX_BYTES && value.length <= SCAN_LIMIT) return { text: clean }
  let end = Math.min(TRACE_TEXT_MAX_BYTES - Buffer.byteLength('…'), bytes.length)
  while ((bytes[end] & 0xc0) === 0x80) end--
  return { text: bytes.toString('utf8', 0, end) + '…', truncated: true }
}

export function assistantTraceText(message) {
  if (message?.role !== 'assistant') return ''
  if (typeof message.content === 'string') return traceText(message.content)
  if (!Array.isArray(message.content)) return ''
  let text = ''
  for (const part of message.content) {
    if (part?.type !== 'text' || typeof part.text !== 'string') continue
    text += part.text.slice(0, SCAN_LIMIT + 1 - text.length)
    if (text.length > SCAN_LIMIT) break
  }
  return traceText(text)
}

// OTLP AnyValue supports structured GenAI messages. Langfuse also accepts
// JSON-serialized observation input/output for its conversation viewer.
function anyValue(value) {
  if (typeof value === 'string') return { stringValue: value }
  if (Array.isArray(value)) return { arrayValue: { values: value.map(anyValue) } }
  return { kvlistValue: { values: Object.entries(value).map(([key, item]) => ({ key, value: anyValue(item) })) } }
}

export function contentAttributes({ system, user, output }, generation) {
  const attributes = []
  const add = (key, value) => attributes.push({ key, value: anyValue(value) })
  const parts = content => [{ type: 'text', content }]
  if (generation) {
    if (system) add('gen_ai.system_instructions', parts(system))
    if (user) add('gen_ai.input.messages', [{ role: 'user', parts: parts(user) }])
    if (output) add('gen_ai.output.messages', [{ role: 'assistant', parts: parts(output) }])
  }
  const input = []
  if (generation && system) input.push({ role: 'system', content: system })
  if (user) input.push({ role: 'user', content: user })
  if (input.length) add('langfuse.observation.input', JSON.stringify(generation ? input : user))
  if (output) add('langfuse.observation.output', JSON.stringify(generation ? { role: 'assistant', content: output } : output))
  return attributes
}
