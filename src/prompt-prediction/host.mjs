/** Host-owned prompt prediction for the native DSH composer. */
import { hostFetch } from '../http-fetch.mjs'
import { upstreamRequestHeaders } from '../model-proxy-handler.mjs'
import { HARNESS_SERVICE_MODEL_PROVIDER } from '../model-route.mjs'
import {
  compactHistory,
  isDerivedSession,
  isHumanUserMessage,
  lastAssistantText,
  leastReasoningEffort,
  messageText,
  PROMPT_VERSION,
  parseSuggestion,
  predictionInstruction,
  requestsHumanConfirmation,
} from './prediction.mjs'

export const PROMPT_PREDICTION_STATE_PATH = '/api/agentkit/prompt-prediction/state'
export const PROMPT_PREDICTION_FEEDBACK_PATH = '/api/agentkit/prompt-prediction/feedback'
export const PROMPT_PREDICTION_CONFIG_PATH = '/api/agentkit/prompt-prediction/config'

const MAX_BODY_BYTES = 16 * 1024
const MAX_CONCURRENT = 2

function envBoolean(value, fallback) {
  if (value === undefined) return fallback
  return value !== '0' && value !== 'false'
}

function studioConfig(env = process.env, raw = {}) {
  return {
    enabled: envBoolean(env.AGENTKIT_PROMPT_PREDICTION_ENABLED, raw.enabled !== false),
    promptVersion: PROMPT_VERSION,
    // A reasoning model spends this budget on `reasoning_content` before it writes a
    // single character of the JSON answer, so a 256-token cap came back as HTTP 200
    // with empty content and the suggestion silently never appeared.
    maxOutputTokens: 2048,
    timeoutMs: 20000,
    compactTurns: 8,
    maxHistoryChars: 16000,
  }
}

function sessionEligible(session) {
  if (!session || typeof session.deriveMessages !== 'function') return { ok: false, reason: 'unknown-session' }
  if (isDerivedSession(session.header)) return { ok: false, reason: 'derived-session' }
  let route
  try { route = session.requestHeader?.()?.config } catch { return { ok: false, reason: 'route-unavailable' } }
  if (route?.provider === HARNESS_SERVICE_MODEL_PROVIDER || /(?:codex|cloud|a2a|openclaw|managed|native-harness|ksxc)/iu.test(route?.provider || '')) {
    return { ok: false, reason: 'unsupported-route' }
  }
  let messages
  try { messages = session.deriveMessages() } catch { return { ok: false, reason: 'history-unavailable' } }
  const assistant = lastAssistantText(messages)
  if (!assistant) return { ok: false, reason: 'no-assistant-reply' }
  if (requestsHumanConfirmation(assistant)) return { ok: false, reason: 'human-confirmation' }
  return { ok: true, messages, route, assistant }
}

function json(value, status = 200) {
  return Response.json(value, { status, headers: { 'cache-control': 'no-store' } })
}

function stateSnapshot(state) {
  return {
    rev: state.rev,
    status: state.status,
    turnSeq: state.turnSeq,
    text: state.text,
    reason: state.reason,
    trigger: state.trigger,
    latencyMs: state.latencyMs,
    promptVersion: state.promptVersion,
  }
}

/**
 * Register prediction state and feedback routes on DSH's authenticated Connection.
 * The model request stays on the Host; the browser only receives a bounded suggestion.
 */
export function createPromptPredictionHost(ctx, {
  models,
  env = process.env,
  fetchImpl = hostFetch,
  config: rawConfig,
  sessionAllowed = () => true,
} = {}) {
  const config = studioConfig(env, rawConfig)
  const states = new Map()
  let running = 0
  let disposed = false

  const stateOf = (sessionId) => {
    let state = states.get(sessionId)
    if (state !== undefined) return state
    state = {
      session: undefined,
      rev: 0,
      status: 'idle',
      turnSeq: null,
      candidateTurnSeq: null,
      text: null,
      reason: null,
      trigger: null,
      latencyMs: null,
      promptVersion: config.promptVersion,
      turnOpen: false,
      inflight: null,
    }
    states.set(sessionId, state)
    return state
  }

  const publish = (state, patch) => {
    Object.assign(state, patch)
    state.rev += 1
  }

  const finish = (state, job) => {
    if (state.inflight !== job) return
    clearTimeout(job.timer)
    state.inflight = null
    running -= 1
    job.resolve()
  }

  const abort = (state) => {
    const job = state.inflight
    if (!job) return
    finish(state, job)
    job.controller.abort()
  }

  const schedule = (session, state, turnSeq) => {
    if (disposed || state.turnOpen || running >= MAX_CONCURRENT) return
    if (state.inflight !== null || state.candidateTurnSeq !== turnSeq) return
    if (!config.enabled || !sessionAllowed(session)) {
      publish(state, { status: 'ineligible', reason: config.enabled ? 'unsupported-route' : 'disabled', text: null, turnSeq, candidateTurnSeq: null })
      return
    }
    const eligibility = sessionEligible(session)
    if (!eligibility.ok) {
      publish(state, { status: 'ineligible', reason: eligibility.reason, text: null, turnSeq, candidateTurnSeq: null })
      return
    }
    const job = { ...Promise.withResolvers(), controller: new AbortController() }
    state.inflight = job
    publish(state, { turnSeq, text: null, reason: null, status: 'pending', trigger: 'live' })
    running += 1
    const startedAt = Date.now()
    // A gateway that never answers must not pin `running`: with MAX_CONCURRENT === 2 two
    // stuck sessions would silently starve every other session's prediction forever.
    job.timer = setTimeout(() => {
      if (state.inflight !== job) return
      publish(state, { status: 'failed', text: null, reason: 'timeout', latencyMs: Date.now() - startedAt, candidateTurnSeq: null })
      abort(state)
    }, config.timeoutMs)
    void predict(session, eligibility, job.controller.signal, config, ctx, models, fetchImpl)
      .then((result) => {
        if (state.inflight !== job || state.turnOpen || state.candidateTurnSeq !== turnSeq) return
        publish(state, {
          status: result.ok ? 'ready' : result.status,
          text: result.ok ? result.text : null,
          reason: result.ok ? null : result.reason,
          latencyMs: Date.now() - startedAt,
          candidateTurnSeq: null,
        })
      })
      .catch((error) => {
        if (state.inflight !== job) return
        publish(state, { status: 'failed', text: null, reason: error?.code || 'exception', latencyMs: Date.now() - startedAt, candidateTurnSeq: null })
      })
      .finally(() => finish(state, job))
  }

  const onSessionEvent = (session, event) => {
    const sessionId = String(session?.id ?? '')
    if (!sessionId) return
    const state = stateOf(sessionId)
    state.session = session
    if (event?.type === 'turn/start') {
      state.turnOpen = true
      state.candidateTurnSeq = null
      abort(state)
      publish(state, { status: 'idle', text: null, turnSeq: null, reason: 'turn-open', trigger: null, latencyMs: null })
      return
    }
    if (event?.type !== 'turn/end') return
    state.turnOpen = false
    const reason = event.data?.reason?.kind
    const turnSeq = Number(event.seq)
    if (reason !== 'completed' || !Number.isSafeInteger(turnSeq)) {
      state.candidateTurnSeq = null
      publish(state, { status: 'none', text: null, turnSeq: Number.isSafeInteger(turnSeq) ? turnSeq : null, reason: reason || 'turn-not-completed' })
      return
    }
    state.candidateTurnSeq = turnSeq
    publish(state, { status: 'idle', text: null, turnSeq, reason: null, trigger: 'live', latencyMs: null })
  }

  const handleState = async (request) => {
    const url = new URL(request.url)
    const sessionId = url.searchParams.get('sessionId')?.trim() || ''
    if (!sessionId || sessionId.length > 256) return json({ error: { code: 'SESSION_ID_INVALID' } }, 400)
    const state = stateOf(sessionId)
    if (state.session === undefined) return json({ ...stateSnapshot(state), status: 'unknown-session', reason: 'unknown-session' })
    // A poll is also the only driver that starts a prediction, so schedule before the
    // revision comparison: an unchanged client revision must still be able to kick the
    // model call, otherwise the client and host wait for each other forever.
    if (state.candidateTurnSeq !== null && !state.turnOpen) schedule(state.session, state, state.candidateTurnSeq)
    // Remounts can await the same bounded job. Older clients still get
    // an immediate snapshot while a prediction is in flight.
    if (state.inflight && url.searchParams.get('wait') === '1') await state.inflight.promise
    const revision = Number(url.searchParams.get('rev'))
    if (Number.isSafeInteger(revision) && revision === state.rev) return json({ rev: state.rev, unchanged: true })
    return json(stateSnapshot(state))
  }

  const handleFeedback = async (request) => {
    const length = Number(request.headers.get('content-length'))
    if (Number.isFinite(length) && length > MAX_BODY_BYTES) return json({ error: { code: 'REQUEST_TOO_LARGE' } }, 413)
    const body = await request.text()
    if (Buffer.byteLength(body) > MAX_BODY_BYTES) return json({ error: { code: 'REQUEST_TOO_LARGE' } }, 413)
    let value
    try { value = JSON.parse(body) } catch { return json({ error: { code: 'INVALID_JSON' } }, 400) }
    const action = typeof value?.action === 'string' ? value.action : ''
    if (!['mounted', 'shown', 'accepted', 'dismissed', 'blocked', 'inactive', 'conflict'].includes(action)) {
      return json({ error: { code: 'INVALID_FEEDBACK' } }, 400)
    }
    return json({ ok: true })
  }

  const routeOwner = ctx.connection?.fetch
  if (routeOwner === undefined) throw new Error('prompt prediction requires DSH Connection fetch routes')
  const disposers = [
    routeOwner.register({ path: PROMPT_PREDICTION_STATE_PATH, methods: ['GET'], requestBody: 'buffered', fetch: handleState }),
    routeOwner.register({ path: PROMPT_PREDICTION_FEEDBACK_PATH, methods: ['POST'], requestBody: 'buffered', fetch: handleFeedback }),
    routeOwner.register({ path: PROMPT_PREDICTION_CONFIG_PATH, methods: ['GET'], requestBody: 'buffered', fetch: () => json({ enabled: config.enabled, promptVersion: config.promptVersion }) }),
  ]
  const offEvent = ctx.on('session/event', onSessionEvent)
  const offDisposed = ctx.on('session/disposed', session => {
    const id = String(session?.id ?? '')
    const state = states.get(id)
    if (state !== undefined) abort(state)
    states.delete(id)
  })
  return async () => {
    disposed = true
    offEvent?.()
    offDisposed?.()
    for (const dispose of disposers) await dispose()
    for (const state of states.values()) abort(state)
    states.clear()
  }
}

async function predict(session, { messages, route, assistant }, signal, config, ctx, models, fetchImpl) {
  const lastUser = messages.findLast(isHumanUserMessage)
  const history = compactHistory(messages, config.compactTurns, config.maxHistoryChars)
  if (history.length === 0) return { ok: false, status: 'ineligible', reason: 'no-history' }
  const instruction = predictionInstruction(assistant)
  const llm = ctx.get?.('llm')
  let raw
  if (llm?.prepareCall) {
    if (!route?.provider || !route.model) return { ok: false, status: 'ineligible', reason: 'route-unavailable' }
    // Stay on this conversation's authorized adapter. Never replay tools, run the
    // Agent loop, or retry a failed call against a different provider.
    const call = await llm.prepareCall({
      provider: route.provider, model: route.model,
      maxTokens: Math.min(route.maxTokens || config.maxOutputTokens, config.maxOutputTokens),
    }, signal, leastReasoningEffort)
    signal.throwIfAborted()
    const stream = call.stream({
      ...call.config, sessionId: session.id, purpose: 'prompt-prediction', signal,
      messages: [...history, { role: 'user', content: [{ type: 'text', text: instruction }] }],
    })
    raw = ''
    let completed = false
    for await (const chunk of stream) {
      signal.throwIfAborted()
      if (chunk.type === 'text-delta') raw += chunk.text
      if (chunk.type === 'tool-call-delta' || chunk.block?.type === 'tool-call' || raw.length > MAX_BODY_BYTES) {
        return { ok: false, status: 'none', reason: 'unexpected-output' }
      }
      if (chunk.type === 'finish') {
        completed = chunk.reason?.kind === 'stop'
        break
      }
    }
    if (!completed) return { ok: false, status: 'failed', reason: 'incomplete-output' }
  } else {
    if (!models?.profile) return { ok: false, status: 'ineligible', reason: 'model-service-unavailable' }
    const result = await predictWithProfile(models, history, instruction, signal, config, fetchImpl)
    if (!result.ok) return result
    raw = result.text
  }
  const parsed = parseSuggestion(raw, {
    previousAssistantText: assistant, lastUserText: messageText(lastUser), context: history.map(messageText).join('\n'),
    userTexts: history.filter(isHumanUserMessage).map(messageText),
  })
  return parsed.ok ? parsed : { ok: false, status: 'none', reason: parsed.reason }
}

// Legacy sessions have no prepared DSH route. Use the same credentials and
// header precedence as other requests to the Studio default profile.
async function predictWithProfile(models, history, instruction, signal, config, fetchImpl) {
  const profile = await models.profile('')
  signal.throwIfAborted()
  const requestMessages = history.map(item => ({ role: item.role, content: messageText(item) }))
  const payload = JSON.stringify({
    model: profile.modelName,
    messages: [...requestMessages, { role: 'user', content: instruction }],
    max_tokens: config.maxOutputTokens,
    temperature: 0.2,
    stream: false,
  })
  const send = () => fetchImpl(`${profile.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: upstreamRequestHeaders(profile),
    body: payload,
    signal,
    redirect: 'error',
  })
  let response
  for (let attempt = 0; ; attempt += 1) {
    try {
      response = await send()
    } catch (error) {
      // One retry covers a connection reset; abort (turn start, timeout) must not retry.
      if (attempt > 0 || signal.aborted) throw error
      await sleep(200)
      continue
    }
    if (response.ok || attempt > 0 || response.status < 500) break
    // A transient gateway 5xx used to end the turn's only attempt, so the ghost text
    // silently never appeared even though the next request would have succeeded.
    await sleep(200)
  }
  if (!response.ok) return { ok: false, status: 'failed', reason: `model-${response.status}` }
  const choice = (await response.json())?.choices?.[0]
  if ((choice?.finish_reason && choice.finish_reason !== 'stop') || choice?.message?.tool_calls?.length) {
    return { ok: false, status: 'failed', reason: 'incomplete-output' }
  }
  return { ok: true, text: choice?.message?.content }
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}
