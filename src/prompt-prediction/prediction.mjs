/**
 * Pure helpers shared by the prompt-prediction host plugin and its tests.
 *
 * Nothing here touches cordis, the network, or the filesystem, so every rule
 * that decides *what* gets predicted, *how* the model is asked, and *whether*
 * a completion is acceptable can be exercised without a running host.
 *
 * @module @kingsoftcloud/agentkit-studio/prompt-prediction
 */

/** Bumped whenever {@link predictionInstruction} or the output contract changes. */
export const PROMPT_VERSION = 'pp-10'

/** Maximum length of a complete suggestion. */
const DEFAULT_MAX_SUGGESTION_CHARS = 120

/** A missing source is accepted for legacy histories; explicit synthetic sources are not. */
export function isHumanUserMessage(message) {
  return message?.role === 'user' && (message.source == null || message.source.kind === 'user')
}

/** Keep the initial request and its final constraints, even around a long paste. */
function clipText(text, limit) {
  if (text.length <= limit) return text
  if (limit < 5) return text.slice(0, limit).replace(/[\ud800-\udbff]$/u, '')
  const head = Math.floor((limit - 3) / 2)
  const first = text.slice(0, head).replace(/[\ud800-\udbff]$/u, '')
  const last = text.slice(head + 3 - limit).replace(/^[\udc00-\udfff]/u, '')
  return first + '\n…\n' + last
}

// Answering a question requires evidence. A follow-up about unfinished work does not.
function needsAnswer(reply = '') {
  return /[?？][”"’')）*]*$/u.test(reply.trimEnd())
    || /(?:请|麻烦|需要你).{0,30}(?:提供|上传|贴|发给|告诉|填写|补充)[^。！？\n]*[。！]?$/u.test(reply)
}

/** One request-only user message. The recent user turns already carry their style. */
export function predictionInstruction(reply) {
  if (needsAnswer(reply)) {
    return `[Composer prediction]
Find an explicit answer to the assistant's last question in the user's own earlier words. If any part needs new information, permission, a decision, or an observation, return {"suggestion":null}.
Otherwise return {"evidence":"exact supporting words from the user","suggestion":"one short natural answer in the user's voice"}. Use only what the evidence establishes. No speculation.`
  }
  return `[Composer prediction]
Complete one brief request to the assistant in the user's own voice and language. Use only the conversation as evidence. Files and tools are hidden here. Rely on the assistant's reported progress. Do not answer as the assistant.
If the assistant asks for approval, secrets, a new fact, a result or an undecided preference, leave the input empty. Do the same if the conversation is finished or uncertain.
Otherwise ask for the missing part, a correction, or the cause and fix of a failure. Use as few words as the user would. Do not write the deliverable. Never claim the user did or didn't do something.
Output only JSON: {"suggestion":"..."} or {"suggestion":null} for an empty input.`
}

/**
 * Whether a session is a subagent child or a fork seed rather than the user's
 * own conversation.
 *
 * @param {{origin?: string, delegationDepth?: number, parentSession?: unknown} | undefined} header
 *   the session header.
 * @returns {boolean} true when the session must not receive predictions.
 */
export function isDerivedSession(header) {
  if (header === undefined || header === null) return false
  if (header.origin === 'subagent') return true
  if (typeof header.delegationDepth === 'number' && header.delegationDepth > 0) return true
  // Fork seeds keep the parent's prefix; the parent is a better prediction target.
  if (header.parentSession !== undefined && header.parentSession !== null) return true
  return false
}

/** Concatenate the text blocks of one model-visible message. */
export function messageText(message) {
  if (message === undefined || message === null) return ''
  const content = message.content
  if (!Array.isArray(content)) return ''
  let text = ''
  for (const block of content) {
    if (block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string') {
      text += block.text
    }
  }
  return text
}

/**
 * Rebuild a short, text-only history for the auxiliary request.
 *
 * Only user and assistant text survives: tool calls, tool results and reasoning
 * add cost without helping predict what the human types next.
 *
 * @param {readonly object[]} messages - `session.deriveMessages()` output.
 * @param {number} turns - user turns to keep.
 * @param {number} [maxChars] - text budget across all retained turns.
 * @returns {object[]} request-only messages, oldest first.
 */
export function compactHistory(messages, turns, maxChars = Infinity) {
  const kept = []
  let seen = 0
  let remaining = maxChars
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message === undefined || message === null) continue
    const role = message.role
    if (role !== 'assistant' && !isHumanUserMessage(message)) continue
    let text = messageText(message).trim()
    if (text.length === 0) continue
    // Reserve room for the latest user message even when a long reply or
    // several intermediate assistant steps would otherwise consume the budget.
    if (!seen && role === 'assistant') {
      if (kept.length) continue
      text = clipText(text, Math.ceil(maxChars / 2))
    }
    if (text.length > remaining) {
      if (seen || remaining === 0) break
      text = clipText(text, remaining)
    }
    remaining -= text.length
    if (role === 'user') {
      seen += 1
      if (seen > turns) break
    }
    // DSH requires message identity/provenance even on compact history. Drop
    // opaque replay state because it describes blocks that were removed here.
    const source = role === 'assistant' && message.source != null
      ? { kind: 'model', provider: message.source.provider, model: message.source.model }
      : message.source
    kept.push({ id: message.id, role, content: [{ type: 'text', text }], ...(source == null ? {} : { source }) })
  }
  kept.reverse()
  // Drop an assistant reply whose own user message fell outside the window: a
  // dangling answer reads as if the user had already spoken.
  while (kept.length > 0 && kept[0].role === 'assistant') kept.shift()
  return kept
}

/**
 * The most recent assistant *speech*, not simply the most recent assistant
 * message.
 *
 * A step that calls tools produces an assistant message carrying reasoning and
 * tool-call blocks with no text at all, so stopping at the newest assistant row
 * would report "the assistant never spoke" for a perfectly normal conversation.
 *
 * @param {readonly object[]} messages - `session.deriveMessages()` output.
 * @returns {string} trimmed text of the last assistant message that has some,
 *   or an empty string when the assistant never produced visible text.
 */
export function lastAssistantText(messages) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (isHumanUserMessage(message)) return ''
    if (message?.role !== 'assistant') continue
    const text = messageText(message).trim()
    if (text.length > 0) return text
  }
  return ''
}

/** Remove ```json fences a model may wrap the JSON payload in. */
export function stripFences(text) {
  const trimmed = text.trim()
  if (!trimmed.startsWith('```')) return trimmed
  const firstNewline = trimmed.indexOf('\n')
  if (firstNewline === -1) return trimmed.replace(/^`+|`+$/g, '').trim()
  const withoutOpening = trimmed.slice(firstNewline + 1)
  const closing = withoutOpening.lastIndexOf('```')
  return (closing === -1 ? withoutOpening : withoutOpening.slice(0, closing)).trim()
}

/**
 * Extract the JSON object from model output.
 *
 * Models occasionally prepend a sentence before the payload; the first `{` and
 * the last `}` bracket it well enough that a strict parse then decides.
 */
export function extractJsonObject(text) {
  const body = stripFences(text)
  if (body.length === 0) return undefined
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (start === -1 || end === -1 || end <= start) return undefined
  try {
    const parsed = JSON.parse(body.slice(start, end + 1))
    return parsed !== null && typeof parsed === 'object' ? parsed : undefined
  } catch {
    return undefined
  }
}

/**
 * Turn one completion into a displayable suggestion.
 *
 * Rejects everything the composer cannot safely show: empty output, an explicit
 * `null` (the model's "no confident guess"), too many paragraphs, and text that
 * would start a command (`/`) or a reference (`@`) instead of prose.
 *
 * @param {string} raw - assembled model text.
 * @param {{previousAssistantText?: string, lastUserText?: string, context?: string, userTexts?: string[]}} [options]
 * @returns {{ok: true, text: string} | {ok: false, reason: string}}
 */
export function parseSuggestion(raw, options = {}) {
  if (typeof raw !== 'string' || raw.trim().length === 0) return { ok: false, reason: 'empty-output' }
  const payload = extractJsonObject(raw)
  // Some adapters return the sentence alone. Never salvage broken JSON, labels,
  // code fences or explanations as if they were the user's words.
  if (!payload && (/[{}\[\]<>\r\n]|^["#*`]|^[-+]\s/u.test(raw.trim())
    || /^(?:assistant|user|suggestion|建议|用户|助手)\s*[:：]/iu.test(raw.trim()))) {
    return { ok: false, reason: 'invalid-json' }
  }
  const suggestion = payload ? payload.suggestion : raw
  if (suggestion === null) return { ok: false, reason: 'declined' }
  if (typeof suggestion !== 'string') return { ok: false, reason: 'invalid-shape' }

  if (/[\p{Cc}\u200b\u2028\u2029\u202a-\u202e\ufeff]/u.test(suggestion.trim())) {
    return { ok: false, reason: 'invalid-line' }
  }
  const text = normalizeSuggestionText(suggestion)
  if (!text || /^(?:null|none|undefined|n\/a|\.{3}|…|无建议)$/iu.test(text)) return { ok: false, reason: 'blank-suggestion' }
  // Keep the composer's first character meaningful: `/` claims a command and
  // `@` claims a reference, and a prediction must stay editable prose.
  if (text.startsWith('/') || text.startsWith('@')) return { ok: false, reason: 'reserved-lead' }
  if (text.startsWith('```')) return { ok: false, reason: 'code-block' }
  // A guess must never put an invented credential in front of the user.
  if (looksLikeCredential(text)) return { ok: false, reason: 'credential-shaped' }
  if (text.length > DEFAULT_MAX_SUGGESTION_CHARS) return { ok: false, reason: 'too-long' }
  const numbers = text.match(/\d+/gu)
  if (numbers && options.context) {
    const known = new Set(options.context.match(/\d+/gu))
    if (numbers.some(value => !known.has(value))) return { ok: false, reason: 'unknown-number' }
  }

  const previous = options.previousAssistantText
  if (needsAnswer(previous)) {
    // Only an exact quotation from a retained human turn counts. Never send
    // this supporting text to the input or store it as part of the suggestion.
    const quote = typeof payload?.evidence === 'string' ? payload.evidence.trim() : ''
    if (!quote || !options.userTexts?.some(turn => turn.includes(quote))) {
      return { ok: false, reason: 'unverified-answer' }
    }
  }
  if (typeof previous === 'string' && previous.length > 0 && normalizeForCompare(previous) === normalizeForCompare(text)) {
    // Repeating the assistant verbatim is not a user message.
    return { ok: false, reason: 'echoed-assistant' }
  }
  // Restating what the user just sent adds nothing over an empty composer.
  const lastUser = options.lastUserText
  if (typeof lastUser === 'string' && lastUser.trim().length > 0 && normalizeForCompare(lastUser) === normalizeForCompare(text)) {
    return { ok: false, reason: 'repeated-user' }
  }
  return { ok: true, text }
}

/** The end of a reply may ask the user to approve a change or supply a secret. */
export function requestsHumanConfirmation(previous) {
  const last = previous.trim().split(/[。！？!?\n]+|\.\s+/u).filter(Boolean).at(-1)?.trim() || ''
  return /(?:请|需要你|麻烦|please|enter|provide).{0,45}(?:密码|验证码|动态口令|密钥|password|\botp\b|verification code|api[ -]?key)/iu.test(last)
    || /(?:^|[，,]\s*)(?:请(?:你)?|需要你)?(?:确认(?:要|是否|现在|执行|授权)|是否(?:同意|批准|授权)|(?:shall|should|may|can) I (?:go ahead|proceed|delete|deploy|publish|send|push)\b)/iu.test(last)
    || /(?:开通|扣款|群发|删除|上线|切到生产|打开公网|授权|提交|合并|部署|发布|发送).{0,20}[吗么]$/u.test(last)
}

/**
 * Normalize whitespace and unambiguous whole-message decoration only.
 * Keep identifiers, operators and inline code intact; paragraph limits are
 * checked by the caller so an incomplete draft is never silently accepted.
 */
function normalizeSuggestionText(text) {
  let cleaned = text.trim()
  // Permit nested whole-message wrappers, such as **“run tests”**.
  for (let depth = 0; depth < 4; depth += 1) {
    let next = unwrapQuotes(cleaned)
    if (next.startsWith('**') && next.endsWith('**') && next.length > 4) {
      const inner = next.slice(2, -2).trim()
      if (inner && !inner.includes('**')) next = inner
    }
    if (next === cleaned) break
    cleaned = next
  }
  return cleaned.replace(/\s+/gu, ' ')
}

/** Ignore sentence-ending punctuation, but retain code/math symbols and case. */
function normalizeForCompare(text) {
  return text.trim().replace(/\s+/gu, ' ').replace(/[。！？.!?]+$/u, '').trimEnd()
}

/** Strip one layer of wrapping quotes or guillemets around the whole line. */
function unwrapQuotes(text) {
  const pairs = [['"', '"'], ["'", "'"], ['“', '”'], ['「', '」'], ['『', '』'], ['《', '》'], ['`', '`']]
  for (const [open, close] of pairs) {
    if (text.length > 2 && text.startsWith(open) && text.endsWith(close)) {
      const inner = text.slice(open.length, text.length - close.length).trim()
      if (inner.length > 0 && !inner.includes(close)) return inner
    }
  }
  return text
}

/**
 * Whether a line reads like a secret the plugin must not invent.
 *
 * Grounded in a real failure: with an npm 2FA prompt in context the model
 * produced `验证码：123456`. A plausible-looking code is worse than no guess.
 */
function looksLikeCredential(text) {
  // A numeric-only suggestion is too ambiguous to invent: it may be an OTP.
  if (/^\d{4,8}$/u.test(text.trim())) return true
  // Labels must be adjacent to a value, not merely somewhere in a message
  // containing an unrelated budget or port number. Word boundaries exclude
  // identifiers such as maxOutputTokens and descriptive phrases like token budget.
  if (/\b(?:password|passcode|otp|api[ -]?key|secret|token)\b\s*(?:[:：=]|is\b)\s*\S+/iu.test(text)) return true
  if (/(?:验证码|校验码|动态码|一次性密码|密码|口令)\s*(?:[:：=]|是|为)\s*\S+/u.test(text)) return true
  if (/(?:验证码|校验码|动态码|一次性密码|密码|口令)\s*\d{4,8}(?!\d)/u.test(text)) return true
  const compact = text.trim()
  if (/^[A-Za-z0-9_-]{24,}$/u.test(compact) && /[0-9]/u.test(compact) && /[A-Za-z]/u.test(compact)) return true
  // Recognizable provider tokens are refused even when embedded in prose.
  if (/(?:^|[^A-Za-z0-9_])(?:sk|pk|ghp|gho|ghs|npm|xox[baprs])[-_][A-Za-z0-9_-]{12,}/u.test(text)) return true
  return false
}

/**
 * The lowest reasoning effort a model advertises, as a `ConfigureCall`.
 *
 * A prediction is a short guess: paying for the route's top effort would make
 * the feature slower and more expensive than the turn it follows.
 */
export function leastReasoningEffort(controls, model) {
  const effort = model?.reasoning?.efforts?.[0]?.id
  return effort === undefined ? controls : { ...controls, reasoningEffort: effort }
}
