/**
 * Managed OTLP trace exporter for the AgentKit Studio runtime.
 *
 * The platform injects a managed observability env bundle into managed runtime
 * pods (`OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` + `OTEL_EXPORTER_OTLP_HEADERS`, and
 * the CloudMonitor secondary route). Studio's managed Host filters its child
 * environment, so the bundle only reaches this plugin when the launcher
 * forwards it (see `managed-runtime-host.mjs`). Without an endpoint the plugin
 * registers nothing and the Host behaves exactly as before.
 *
 * When the primary route uses a private CA, the standard OTel
 * `OTEL_EXPORTER_OTLP_TRACES_CERTIFICATE` (or `OTEL_EXPORTER_OTLP_CERTIFICATE`)
 * path points at a PEM bundle. Its certificates are appended to the platform
 * trust roots, never substituted for them, so the CloudMonitor secondary route
 * keeps validating against the public store.
 *
 * Spans are generated from the public DSH session event stream:
 *   - one `dsh.turn` span per turn,
 *   - one Langfuse generation span per model step (`step/start`..`step/end`),
 *   - one tool span per `tool/call`..`tool/result`,
 *   - one tool span per `agentkit/codex-tool` lifecycle (Codex and KSXC runtimes).
 *
 * The transport also owns the run identity: the managed runtime calls
 * `setRunIdentity` when a run starts and `clearRunIdentity` when it settles, so
 * one InvocationId maps to exactly one trace. Managed runtimes can additionally
 * send bounded conversation text to the primary project. Both routes keep
 * tool arguments and results out of telemetry.
 */
import { readFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { randomBytes } from 'node:crypto'
import * as tls from 'node:tls'
import { CODEX_TOOL_EVENT } from './providers/codex-tool-events.mjs'
import { assistantTraceText, contentAttributes, traceText } from './observability-content.mjs'
import { publicErrorCode } from './diagnostic-text.mjs'
import { isManagedRuntimeType } from './runtime-types.mjs'
import { dshUsageTotals, tokenCount } from './telemetry/host-run.mjs'

export const name = 'agentkit-studio-observability-otel'

const SCOPE_NAME = 'agentengine.dsh-observability'
const SCOPE_VERSION = '1'
const FLUSH_INTERVAL_MILLIS = 3000
const REQUEST_TIMEOUT_MILLIS = 5000
const MAX_BATCH_SPANS = 64
const MAX_STEP_EVENTS = 32
const FAILURE_LOG_INTERVAL_MILLIS = 60000
const MAX_RUN_IDENTITIES = 256
// A platform InvocationId is `hh-<32 hex>` in production; that hex doubles as
// the trace id so an invocation can be looked up directly in Langfuse.
const INVOCATION_TRACE_ID = /^(?:[a-z][a-z0-9]*-)?([0-9a-f]{32})$/
const traceIdForInvocation = value => (typeof value === 'string' ? INVOCATION_TRACE_ID.exec(value)?.[1] || '' : '')

/** Parses an OTel header list ("k=v,k2=v2", values percent-encoded). */
export function parseOtelHeaders(value) {
  const headers = {}
  if (typeof value !== 'string') return headers
  for (const part of value.split(',')) {
    const index = part.indexOf('=')
    if (index <= 0) continue
    const key = part.slice(0, index).trim()
    const raw = part.slice(index + 1).trim()
    if (!key) continue
    let decoded = raw
    try { decoded = decodeURIComponent(raw) } catch { /* keep the raw value */ }
    headers[key] = decoded
  }
  return headers
}

/** Parses `OTEL_RESOURCE_ATTRIBUTES` ("k=v,k2=v2"). */
export function parseResourceAttributes(value) {
  const attributes = {}
  if (typeof value !== 'string') return attributes
  for (const part of value.split(',')) {
    const index = part.indexOf('=')
    if (index <= 0) continue
    const key = part.slice(0, index).trim()
    if (!key) continue
    attributes[key] = part.slice(index + 1).trim()
  }
  return attributes
}

function resolveTracesEndpoint(env) {
  const explicit = env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT
  if (typeof explicit === 'string' && explicit.trim()) return explicit.trim()
  const base = env.OTEL_EXPORTER_OTLP_ENDPOINT
  if (typeof base === 'string' && base.trim()) return `${base.trim().replace(/\/+$/, '')}/v1/traces`
  return ''
}

/** Platform trust roots. `ca` options replace this store, so callers append. */
function defaultCaCertificates() {
  if (typeof tls.getCACertificates === 'function') {
    try { return tls.getCACertificates('default') } catch { /* fall back to the bundled roots */ }
  }
  return tls.rootCertificates
}

/** One HTTPS target's CA chain: platform roots plus the pinned certificates. */
export function caCertificateChain(caPem) {
  const pinned = typeof caPem === 'string' ? caPem.trim() : ''
  return pinned ? [...defaultCaCertificates(), pinned] : undefined
}

/**
 * Resolves the managed exporter configuration from the process environment.
 * Returns null when the platform did not enable managed tracing, which keeps
 * the plugin a no-op for local/desktop sessions.
 */
export function resolveObservabilityConfig(env = process.env) {
  // Never export from an interactive desktop session: only a managed runtime
  // carries the platform identity and the injected observability bundle.
  if (!env.AGENTENGINE_MANAGED_RUNTIME_NAME && !env.AGENTENGINE_AGENT_ID) return null
  const primaryUrl = resolveTracesEndpoint(env)
  if (!primaryUrl) return null
  const primaryHeaders = {
    ...parseOtelHeaders(env.OTEL_EXPORTER_OTLP_TRACES_HEADERS || env.OTEL_EXPORTER_OTLP_HEADERS),
  }
  const primary = { url: primaryUrl, headers: primaryHeaders }
  const secondaryUrl = typeof env.CLOUD_MONITOR_OTLP_TRACES_ENDPOINT === 'string'
    ? env.CLOUD_MONITOR_OTLP_TRACES_ENDPOINT.trim()
    : ''
  const secondary = secondaryUrl
    ? {
        url: secondaryUrl,
        headers: parseOtelHeaders(env.CLOUD_MONITOR_OTLP_TRACES_HEADERS || env.CLOUD_MONITOR_OTLP_HEADERS),
      }
    : null
  const serviceName = (typeof env.OTEL_SERVICE_NAME === 'string' && env.OTEL_SERVICE_NAME.trim())
    ? env.OTEL_SERVICE_NAME.trim()
    : SCOPE_NAME
  // A private Langfuse endpoint pins its CA instead of disabling verification.
  // The OTel-standard certificate path is what the runtime service mounts for
  // the pre-production ingress; DSH_OTEL_CA_PEM_BASE64 remains a legacy escape
  // hatch. Both are appended to the platform roots when a target is contacted.
  const caPemBase64 = typeof env.DSH_OTEL_CA_PEM_BASE64 === 'string' ? env.DSH_OTEL_CA_PEM_BASE64.trim() : ''
  const certificatePath = (
    (typeof env.OTEL_EXPORTER_OTLP_TRACES_CERTIFICATE === 'string' && env.OTEL_EXPORTER_OTLP_TRACES_CERTIFICATE.trim())
    || (typeof env.OTEL_EXPORTER_OTLP_CERTIFICATE === 'string' && env.OTEL_EXPORTER_OTLP_CERTIFICATE.trim())
    || ''
  )
  const pinnedPem = []
  if (caPemBase64) {
    try { pinnedPem.push(Buffer.from(caPemBase64, 'base64').toString('utf8')) } catch { /* ignore an undecodable bundle */ }
  }
  if (certificatePath) {
    try { pinnedPem.push(readFileSync(certificatePath, 'utf8')) } catch { /* fall back to the platform store */ }
  }
  const contentSetting = String(env.DSH_OBSERVABILITY_CAPTURE_CONTENT ?? '').trim().toLowerCase()
  return {
    primary,
    secondary,
    serviceName,
    resourceAttributes: parseResourceAttributes(env.OTEL_RESOURCE_ATTRIBUTES),
    caPemBase64,
    certificatePath,
    caPem: pinnedPem.map(pem => pem.trim()).filter(Boolean).join('\n'),
    captureContent: contentSetting === '' || ['1', 'true', 'yes', 'on'].includes(contentSetting),
  }
}

const stringAttribute = value => ({ stringValue: String(value) })
// Langfuse's OTLP/JSON decoder rejects the spec's int64-as-string form and
// silently drops those attributes, so emit JSON numbers here (still exact for
// token counts and turn/step numbers, which stay far below 2^53).
const intAttribute = value => ({ intValue: Math.max(0, Math.trunc(Number(value) || 0)) })

function attributesToOtel(attributes) {
  return Object.entries(attributes)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([key, value]) => ({
      key,
      value: typeof value === 'number' ? intAttribute(value) : stringAttribute(value),
    }))
}

/** Builds the OTLP/HTTP JSON body for a batch of finished span records. */
export function buildOtlpPayload(spans, { serviceName, resourceAttributes = {} } = {}, includeContent = false) {
  return {
    resourceSpans: [{
      resource: {
        attributes: attributesToOtel({
          'service.name': serviceName || SCOPE_NAME,
          'telemetry.sdk.name': SCOPE_NAME,
          'telemetry.sdk.language': 'nodejs',
          ...resourceAttributes,
        }),
      },
      scopeSpans: [{
        scope: { name: SCOPE_NAME, version: SCOPE_VERSION },
        spans: spans.map(span => ({
          traceId: span.traceId,
          spanId: span.spanId,
          ...(span.parentSpanId ? { parentSpanId: span.parentSpanId } : {}),
          name: span.name,
          kind: 1,
          startTimeUnixNano: String(span.startTimeUnixNano),
          endTimeUnixNano: String(span.endTimeUnixNano),
          ...(span.events?.length && { events: span.events.map(({ name, time }) => ({
            name, timeUnixNano: String(time),
          })) }),
          attributes: attributesToOtel(span.attributes || {}).concat(includeContent && span.content
            ? contentAttributes(span.content, span.attributes['langfuse.observation.type'] === 'generation') : []),
          status: { code: span.error ? 2 : 1 },
        })),
      }],
    }],
  }
}

// Langfuse exposes point observations as zero-duration child spans. Keep the
// parent intact and never copy model usage, message bodies or tool data to events.
function langfuseSpans(spans) {
  return spans.flatMap(({ events, ...span }) => {
    const attributes = {
      ...span.identity,
      'langfuse.observation.type': 'event',
      'dsh.turn.number': span.attributes['dsh.turn.number'],
      'dsh.step.number': span.attributes['dsh.step.number'],
    }
    return [span, ...events.map(({ name, time }) => ({
      traceId: span.traceId, spanId: randomBytes(8).toString('hex'), parentSpanId: span.spanId,
      name, startTimeUnixNano: time, endTimeUnixNano: time, attributes,
      error: name.endsWith('.failed') || (name === 'run.interrupted' && span.error),
    }))]
  })
}

// CloudMonitor indexes span attributes. Only the platform resource identifies
// the Runtime; the run's agentengine.agent_id can refer to a different Agent.
function buildCloudMonitorPayload(spans, { serviceName, resourceAttributes = {} }) {
  const runtimeId = resourceAttributes['agentengine.agent_id']?.trim()
  if (!runtimeId) return buildOtlpPayload(spans, { serviceName, resourceAttributes })
  const agentName = resourceAttributes['agentengine.agent_name']
    || [resourceAttributes['service.name'], serviceName].find(name => name && name !== runtimeId && name !== SCOPE_NAME)
  const cloudSpans = spans.map(span => ({
    ...span,
    attributes: {
      ...span.attributes,
      'gen_ai.agentengine.agent_id': runtimeId,
      'gen_ai.agentengine.agent_name': agentName,
    },
  }))
  return buildOtlpPayload(cloudSpans, { resourceAttributes: { ...resourceAttributes, 'service.name': runtimeId } })
}

function postJson(url, headers, body, caPem) {
  return new Promise(resolve => {
    let parsed
    try { parsed = new URL(url) } catch { resolve({ ok: false, error: 'invalid endpoint url' }); return }
    const transport = parsed.protocol === 'https:' ? httpsRequest : parsed.protocol === 'http:' ? httpRequest : null
    if (!transport) { resolve({ ok: false, error: `unsupported protocol ${parsed.protocol}` }); return }
    const payload = Buffer.from(JSON.stringify(body))
    const options = {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': payload.length, ...headers },
      timeout: REQUEST_TIMEOUT_MILLIS,
    }
    if (parsed.protocol === 'https:') {
      // Never replace the default store: append the pinned certificates so the
      // publicly trusted CloudMonitor route keeps working.
      const chain = caCertificateChain(caPem)
      if (chain) options.ca = chain
    }
    const req = transport(parsed, options, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => resolve({
        ok: res.statusCode >= 200 && res.statusCode < 300,
        status: res.statusCode,
        body: Buffer.concat(chunks).toString('utf8').slice(0, 300),
      }))
    })
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', error => resolve({ ok: false, error: String(error?.message || error) }))
    req.end(payload)
  })
}

class SessionTraceState {
  constructor(sessionId) {
    this.sessionId = sessionId
    // Per-session fallback trace id; a run identity may override it.
    this.traceId = randomBytes(16).toString('hex')
    this.identity = null
    this.turn = null
    this.step = null
    this.tools = new Map()
    this.model = ''
    this.provider = ''
  }

  bind(identity) {
    this.identity = identity
    this.turn = null
    this.step = null
    this.tools.clear()
  }
}

/** Run identity attributes attached to every span of an identified run. */
function identityAttributes(identity) {
  if (!identity) return {}
  return {
    'user.id': identity.userId,
    'langfuse.user.id': identity.userId,
    'agentengine.invocation_id': identity.invocationId,
    'agentengine.run_id': identity.runId,
    'agentengine.platform_session_id': identity.platformSessionId,
    'agentengine.agent_id': identity.agentId,
    'agentengine.version_id': identity.versionId,
    'agentengine.runtime_name': identity.runtimeName,
  }
}

function normalizeRunIdentity(value) {
  if (!value || typeof value !== 'object') return null
  const field = key => (typeof value[key] === 'string' && value[key] ? value[key] : '')
  const nativeSessionId = field('nativeSessionId')
  if (!nativeSessionId) return null
  const invocationId = field('invocationId')
  return {
    nativeSessionId,
    userId: field('userId'),
    platformSessionId: field('platformSessionId'),
    invocationId,
    runId: field('runId'),
    agentId: field('agentId'),
    versionId: field('versionId'),
    runtimeName: field('runtimeName'),
    traceId: traceIdForInvocation(invocationId),
  }
}

/**
 * Creates the exporter instance. `send` is injectable so tests never open a
 * socket; production uses {@link postJson} with the resolved endpoints.
 */
export function createOtelExporter(config, { now = () => Date.now(), send = postJson, logger = console } = {}) {
  const pending = []
  let pendingObservations = 0
  const inFlight = new Set()
  let timer = null
  let scheduled = false
  let lastFailureAt = 0
  const sessions = new Map()
  const runIdentities = new Map()
  const targets = [config.primary, config.secondary].filter(Boolean)

  const warn = (message, error) => {
    const timestamp = now()
    if (timestamp - lastFailureAt < FAILURE_LOG_INTERVAL_MILLIS) return
    lastFailureAt = timestamp
    try { (logger.warn || logger.error || console.warn).call(logger, `[observability-otel] ${message}`, error || '') } catch { /* logging must never fail the Host */ }
  }

  const dispatch = () => {
    if (timer) { clearTimeout(timer); timer = null }
    if (pending.length === 0) return
    const spans = pending.splice(0, pending.length)
    pendingObservations = 0
    const delivery = Promise.all(targets.map(async target => {
      try {
        const payload = target === config.primary
          ? buildOtlpPayload(langfuseSpans(spans), config, config.captureContent === true)
          : buildCloudMonitorPayload(spans, config)
        const result = await send(target.url, target.headers, payload, config.caPem)
        if (!result.ok) warn(`trace export rejected by ${target.url}`, result.status ? `status ${result.status}` : result.error)
      } catch (error) {
        warn(`trace export failed for ${target.url}`, error)
      }
    }))
    inFlight.add(delivery)
    void delivery.then(() => inFlight.delete(delivery))
  }

  // Coalesce a synchronous burst of step/turn completions without delaying
  // the next model request or opening one connection per step and route.
  const flushSoon = () => {
    if (scheduled || !pending.length) return
    scheduled = true
    queueMicrotask(() => { scheduled = false; dispatch() })
  }

  const push = span => {
    const count = 1 + span.events.length
    if (pendingObservations + count > MAX_BATCH_SPANS) dispatch()
    pending.push(span)
    pendingObservations += count
    if (pendingObservations >= MAX_BATCH_SPANS) return dispatch()
    if (!timer) {
      timer = setTimeout(dispatch, FLUSH_INTERVAL_MILLIS)
      timer.unref?.()
    }
  }

  const nanos = milliseconds => milliseconds * 1e6

  const startSpan = (state, name, startMs, parentSpanId, attributes, firstEvent) => {
    const identity = identityAttributes(state.identity)
    return {
      traceId: state.identity?.traceId || state.traceId,
      spanId: randomBytes(8).toString('hex'),
      parentSpanId, name, identity,
      startTimeUnixNano: nanos(startMs),
      endTimeUnixNano: 0,
      events: [{ name: firstEvent, time: nanos(startMs) }],
      attributes: { ...identity, ...attributes },
    }
  }

  const finishSpan = (span, endMs, lastEvent, extraAttributes = {}, error = false) => {
    span.endTimeUnixNano = nanos(Math.max(endMs, span.startTimeUnixNano / 1e6))
    if (span.events.at(-1)?.name !== lastEvent) span.events.push({ name: lastEvent, time: span.endTimeUnixNano })
    Object.assign(span.attributes, extraAttributes)
    if (error) span.error = true
    push(span)
  }

  // A cancelled request can close the turn without a tool/result or step/end.
  const interruptOpenCalls = (state, time) => {
    for (const { span } of state.tools.values()) finishSpan(span, time, 'tool.interrupted')
    state.tools.clear()
    if (state.step) finishSpan(state.step.span, time, 'model.interrupted')
    state.step = null
  }

  const stateFor = sessionId => {
    let state = sessions.get(sessionId)
    if (!state) {
      state = new SessionTraceState(sessionId)
      state.identity = runIdentities.get(sessionId) || null
      sessions.set(sessionId, state)
      // A long-lived Host must not accumulate one entry per session forever.
      if (sessions.size > 256) sessions.delete(sessions.keys().next().value)
    }
    return state
  }

  /** Binds the next spans of one native DSH session to a platform run. */
  const setRunIdentity = (value, content) => {
    const identity = normalizeRunIdentity(value)
    if (!identity) return
    if (config.captureContent && content && isManagedRuntimeType(identity.runtimeName)) {
      identity.content = { system: traceText(content.system), user: traceText(content.user) }
    }
    runIdentities.set(identity.nativeSessionId, identity)
    if (runIdentities.size > MAX_RUN_IDENTITIES) runIdentities.delete(runIdentities.keys().next().value)
    sessions.get(identity.nativeSessionId)?.bind(identity)
  }

  /** Drops the run identity; later spans fall back to the session trace id. */
  const clearRunIdentity = sessionId => {
    if (typeof sessionId !== 'string' || !sessionId) return
    runIdentities.delete(sessionId)
    sessions.get(sessionId)?.bind(null)
  }

  const onSessionEvent = (session, event) => {
    const sessionId = session?.id
    if (typeof sessionId !== 'string' || !sessionId) return
    const data = event?.data || {}
    const state = stateFor(sessionId)
    const eventTime = typeof event.time === 'number' ? event.time : now()
    switch (event.type) {
      case 'request/context':
        if (typeof data.model === 'string') state.model = data.model
        if (typeof data.provider === 'string') state.provider = data.provider
        return
      case 'turn/start': {
        interruptOpenCalls(state, eventTime)
        if (state.turn) finishSpan(state.turn.span, eventTime, 'run.interrupted')
        const identity = state.identity
        state.turn = { span: startSpan(state, 'dsh.turn', eventTime, '', {
          'langfuse.observation.type': 'span',
          // Langfuse groups the run under the platform session when the run
          // identity knows it; the DSH-native id remains the fallback.
          'langfuse.session.id': identity?.platformSessionId || sessionId,
          'dsh.turn.number': data.turn,
          ...(identity?.invocationId ? { 'langfuse.trace.name': `run ${identity.invocationId}` } : {}),
        }, 'run.started'), startMs: eventTime }
        if (identity?.content) state.turn.span.content = { user: identity.content.user }
        return
      }
      case 'step/start': {
        const parentSpanId = state.turn?.span.spanId || ''
        state.step = {
          span: startSpan(state, 'chat', eventTime, parentSpanId, {
            'langfuse.observation.type': 'generation',
            'gen_ai.operation.name': 'chat',
            'dsh.turn.number': data.turn,
            'dsh.step.number': data.step,
          }, 'model.request'),
          startMs: eventTime,
          usage: undefined,
        }
        if (state.turn?.span.content && state.identity?.content) {
          delete state.turn.span.content.output
          state.step.span.content = { system: state.identity.content.system,
            user: state.turn.startedStep ? '' : state.identity.content.user }
          state.turn.startedStep = true
        }
        return
      }
      case 'llm/retry-started':
      case 'assistant/attempt':
      case 'assistant/message': {
        if (state.step && state.step.span.attributes['dsh.step.number'] === data.step
          && (data.turn === undefined || state.step.span.attributes['dsh.turn.number'] === data.turn)) {
          const { events } = state.step.span
          if (event.type !== 'assistant/message') {
            const name = event.type === 'llm/retry-started' ? 'model.retry' : 'model.attempt.ended'
            if (!state.step.responded && events.length < MAX_STEP_EVENTS - 3) events.push({ name, time: nanos(eventTime) })
            return
          }
          // Only the first timed delta matters. Never export the stream itself.
          const first = Array.isArray(data.stream) && data.stream.find(item =>
            ['text-chunks', 'reasoning-chunks', 'tool-call-chunks'].includes(item?.type))
          if (!state.step.responded && Number.isSafeInteger(first?.time0) && first.time0 >= state.step.startMs && first.time0 <= eventTime) {
            events.push({ name: 'model.first_token', time: nanos(first.time0) })
          }
          if (!state.step.responded) events.push({ name: data.interrupted ? 'model.interrupted' : 'model.response', time: nanos(eventTime) })
          state.step.responded = true
          state.step.usage = data.usage
          if (state.step.span.content) {
            const output = assistantTraceText(data.message)
            if (output) {
              state.step.span.content.output = output
              if (!data.interrupted && state.turn?.span.content) state.turn.span.content.output = output
            }
          }
        }
        return
      }
      case 'tool/call': {
        const parentSpanId = state.step?.span.spanId || state.turn?.span.spanId || ''
        state.tools.set(data.callId, {
          span: startSpan(state, `execute_tool ${data.name || 'tool'}`, eventTime, parentSpanId, {
            'langfuse.observation.type': 'tool',
            'gen_ai.operation.name': 'execute_tool',
            'gen_ai.tool.name': data.name || '',
            'dsh.tool.call_id': data.callId,
          }, 'tool.started'),
          startMs: eventTime,
        })
        return
      }
      case 'tool/result': {
        const callId = data.message?.toolCallId || data.message?.source?.callId || data.callId
        const call = state.tools.get(callId)
        if (!call) return
        state.tools.delete(callId)
        // DSH repairs an interrupted tool with a synthetic error result. The
        // actual outcome is unknown, so this is not evidence of a tool failure.
        if (data.error?.code === 'TOOL_OUTCOME_UNKNOWN') {
          finishSpan(call.span, eventTime, 'tool.interrupted')
          return
        }
        const failed = Boolean(data.error) || data.message?.isError === true
        finishSpan(call.span, eventTime, failed ? 'tool.failed' : 'tool.completed',
          failed && data.error?.code ? { 'error.type': data.error.code } : {}, failed)
        return
      }
      case CODEX_TOOL_EVENT: {
        // Codex and KSXC own their tool loops and expose their tool lifecycle as extension
        // events. Arguments, content and error reasons stay out of the export.
        const callId = data.callId
        if (typeof callId !== 'string' || !callId) return
        if (data.phase === 'started') {
          const parentSpanId = state.step?.span.spanId || state.turn?.span.spanId || ''
          state.tools.set(callId, {
            span: startSpan(state, `execute_tool ${data.name || 'tool'}`, eventTime, parentSpanId, {
              'langfuse.observation.type': 'tool',
              'gen_ai.operation.name': 'execute_tool',
              'gen_ai.tool.name': data.name || '',
              'dsh.tool.call_id': callId,
              'dsh.tool.phase': 'started',
            }, 'tool.started'),
            startMs: eventTime,
          })
          return
        }
        if (data.phase !== 'completed' && data.phase !== 'failed') return
        const call = state.tools.get(callId)
        if (!call) return
        state.tools.delete(callId)
        const failed = data.phase === 'failed'
        const errorType = failed ? data.error?.code || data.error?.name : ''
        finishSpan(call.span, eventTime, failed ? 'tool.failed' : 'tool.completed', {
          'dsh.tool.phase': data.phase,
          ...(errorType ? { 'error.type': errorType } : {}),
        }, failed)
        return
      }
      case 'step/end': {
        if (!state.step) return
        const step = state.step
        state.step = null
        const attributes = {
          'gen_ai.request.model': state.model,
          'gen_ai.system': state.provider,
          'gen_ai.provider.name': state.provider,
        }
        if (step.usage) {
          const usage = dshUsageTotals(step.usage)
          if (usage) {
            attributes['gen_ai.usage.input_tokens'] = usage.inputTokens
            attributes['gen_ai.usage.output_tokens'] = usage.outputTokens
            attributes['gen_ai.usage.total_tokens'] = usage.inputTokens + usage.outputTokens
          }
          if (tokenCount(step.usage.totalTokens)) {
            attributes['gen_ai.usage.total_tokens'] = step.usage.totalTokens
          }
          if (tokenCount(step.usage.cacheReadTokens)) {
            // Preserve the original attribute for existing dashboards.
            attributes['gen_ai.usage.cache_read_tokens'] = step.usage.cacheReadTokens
            attributes['gen_ai.usage.cache_read.input_tokens'] = step.usage.cacheReadTokens
          }
          if (tokenCount(step.usage.cacheWriteTokens))
            attributes['gen_ai.usage.cache_creation.input_tokens'] = step.usage.cacheWriteTokens
        }
        if (state.model) attributes['langfuse.observation.model.name'] = state.model
        finishSpan(step.span, eventTime, 'model.step.ended', attributes)
        flushSoon()
        return
      }
      case 'turn/end': {
        interruptOpenCalls(state, eventTime)
        if (state.turn) {
          const reason = typeof data.reason === 'string' ? data.reason : data.reason?.kind
          const failed = ['error', 'blocked', 'max-tokens', 'interrupted'].includes(reason)
          const lastEvent = failed && reason !== 'interrupted' ? 'run.failed' : ['aborted', 'cancelled', 'canceled'].includes(reason)
            ? 'run.canceled' : ['success', 'completed'].includes(reason) ? 'run.completed' : 'run.interrupted'
          finishSpan(state.turn.span, eventTime, lastEvent, { 'dsh.turn.reason': reason || '',
            ...(failed ? { 'error.type': publicErrorCode(data.reason?.error, reason === 'error' ? 'MODEL_ERROR' : reason) } : {}) }, failed)
          state.turn = null
        }
        flushSoon()
        return
      }
      default:
        return
    }
  }

  return {
    onSessionEvent,
    setRunIdentity,
    clearRunIdentity,
    async flush() {
      dispatch()
      await Promise.all(inFlight)
    },
    stop() { if (timer) { clearTimeout(timer); timer = null } },
    get pendingCount() { return pending.length },
  }
}

/**
 * Mounts managed tracing on a Cordis context. Returns null when the platform
 * did not inject a managed observability bundle, so callers can stay silent.
 */
export function installManagedObservability(ctx) {
  const config = resolveObservabilityConfig(process.env)
  if (!config) return null
  const exporter = createOtelExporter(config, { logger: ctx?.logger || console })
  ctx.on('session/event', (session, event) => {
    try { exporter.onSessionEvent(session, event) } catch (error) { console.warn('[observability-otel] session event failed', error) }
  })
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => async () => { await exporter.flush(); exporter.stop() })
  }
  return exporter
}

/** Cordis plugin entry used when this module is mounted as its own row. */
export function apply(ctx) {
  installManagedObservability(ctx)
}
