import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  buildOtlpPayload,
  caCertificateChain,
  createOtelExporter,
  installManagedObservability,
  parseOtelHeaders,
  parseResourceAttributes,
  resolveObservabilityConfig,
} from '../src/observability-otel.mjs'

const baseEnv = {
  AGENTENGINE_MANAGED_RUNTIME_NAME: 'dsh-native',
  AGENTENGINE_AGENT_ID: 'ar-1',
  OTEL_EXPORTER_OTLP_ENDPOINT: 'https://langfuse.example/api/public/otel',
  OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: 'https://langfuse.example/api/public/otel/v1/traces',
  OTEL_EXPORTER_OTLP_HEADERS: 'Authorization=Basic%20cGs6c2s=,x-langfuse-ingestion-version=4',
  OTEL_SERVICE_NAME: 'agent-runtime-1',
  OTEL_RESOURCE_ATTRIBUTES: 'agentengine.agent_id=ar-1,agentengine.framework=dsh-native',
  CLOUD_MONITOR_OTLP_TRACES_ENDPOINT: 'https://cloudmonitor.example/v1/traces',
  CLOUD_MONITOR_OTLP_HEADERS: 'Ksc-Appkey=app-1',
}

test('resolves the managed bundle only for a managed runtime', () => {
  assert.equal(resolveObservabilityConfig({}), null)
  assert.ok(resolveObservabilityConfig({ OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: 'https://x', AGENTENGINE_AGENT_ID: 'ar-1' }))
  assert.equal(resolveObservabilityConfig({ ...baseEnv, OTEL_EXPORTER_OTLP_ENDPOINT: '', OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: '' }), null)
  // A desktop session with a developer-provided OTEL env must stay a no-op.
  assert.equal(resolveObservabilityConfig({ OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: 'https://x' }), null)
})

test('managed content defaults on and honors explicit runtime configuration', () => {
  assert.equal(resolveObservabilityConfig(baseEnv).captureContent, true)
  for (const value of ['', '  ', 'true', '  ON  ', '1', 'Yes']) {
    assert.equal(resolveObservabilityConfig({ ...baseEnv, DSH_OBSERVABILITY_CAPTURE_CONTENT: value }).captureContent, true)
  }
  for (const value of ['false', '  OFF  ', '0', 'No', 'invalid']) {
    assert.equal(resolveObservabilityConfig({ ...baseEnv, DSH_OBSERVABILITY_CAPTURE_CONTENT: value }).captureContent, false)
  }
})

test('parses the primary route, secondary route and pinned CA', () => {
  const config = resolveObservabilityConfig({ ...baseEnv, DSH_OTEL_CA_PEM_BASE64: 'cGVt' })
  assert.equal(config.primary.url, 'https://langfuse.example/api/public/otel/v1/traces')
  assert.equal(config.primary.headers.Authorization, 'Basic cGs6c2s=')
  assert.equal(config.primary.headers['x-langfuse-ingestion-version'], '4')
  assert.equal(config.secondary.url, 'https://cloudmonitor.example/v1/traces')
  assert.equal(config.secondary.headers['Ksc-Appkey'], 'app-1')
  assert.equal(config.serviceName, 'agent-runtime-1')
  assert.equal(config.resourceAttributes['agentengine.framework'], 'dsh-native')
  assert.equal(config.caPemBase64, 'cGVt')
  assert.equal(config.certificatePath, '')
  assert.equal(config.caPem, 'pem')
})

test('pins the mounted OTel CA file and appends it to the platform roots', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'otel-ca-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const bundle = join(dir, 'ca-bundle.pem')
  const pem = '-----BEGIN CERTIFICATE-----\nfixture-langfuse-ca\n-----END CERTIFICATE-----\n'
  await writeFile(bundle, pem)

  const config = resolveObservabilityConfig({ ...baseEnv, OTEL_EXPORTER_OTLP_TRACES_CERTIFICATE: bundle })
  assert.equal(config.certificatePath, bundle)
  assert.equal(config.caPem, pem.trim())
  // Node replaces the default store when `ca` is set: the platform roots must
  // stay in front so the CloudMonitor secondary route keeps validating.
  const chain = caCertificateChain(config.caPem)
  assert.ok(chain.length > 1, 'platform roots must be preserved')
  assert.equal(chain.at(-1), pem.trim())
  assert.equal(caCertificateChain(''), undefined)

  // The generic OTel path is the fallback; both sources concatenate.
  const both = resolveObservabilityConfig({ ...baseEnv,
    OTEL_EXPORTER_OTLP_CERTIFICATE: bundle, DSH_OTEL_CA_PEM_BASE64: 'cGVt' })
  assert.match(both.caPem, /fixture-langfuse-ca/)
  assert.match(both.caPem, /^pem\n/)
  // An unreadable path must not disable export: the platform store still works.
  const missing = resolveObservabilityConfig({ ...baseEnv, OTEL_EXPORTER_OTLP_TRACES_CERTIFICATE: join(dir, 'missing.pem') })
  assert.equal(missing.caPem, '')
  assert.equal(caCertificateChain(missing.caPem), undefined)
})

test('derives the traces endpoint and header/resource encodings', () => {
  const config = resolveObservabilityConfig({ ...baseEnv, OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: '' })
  assert.equal(config.primary.url, 'https://langfuse.example/api/public/otel/v1/traces')
  assert.deepEqual(parseOtelHeaders('A=1,B=2%20C'), { A: '1', B: '2 C' })
  assert.deepEqual(parseResourceAttributes('a=1,b=2'), { a: '1', b: '2' })
})

test('builds OTLP/HTTP JSON with numeric integer attributes for Langfuse', () => {
  const payload = buildOtlpPayload([{
    traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), name: 'chat',
    startTimeUnixNano: 1, endTimeUnixNano: 2,
    attributes: { 'gen_ai.usage.input_tokens': 12, 'gen_ai.request.model': 'm' },
  }], { serviceName: 'svc', resourceAttributes: { 'agentengine.agent_id': 'ar-1' } })
  const span = payload.resourceSpans[0].scopeSpans[0].spans[0]
  assert.deepEqual(span.attributes.find(a => a.key === 'gen_ai.usage.input_tokens').value, { intValue: 12 })
  assert.deepEqual(span.attributes.find(a => a.key === 'gen_ai.request.model').value, { stringValue: 'm' })
  assert.equal(payload.resourceSpans[0].resource.attributes.find(a => a.key === 'service.name').value.stringValue, 'svc')
})

const session = { id: 'session-1' }
const emit = (exporter, type, data, time) => exporter.onSessionEvent(session, { type, seq: 0, time, data })
const emitOn = (exporter, sessionId, type, data, time) => exporter.onSessionEvent({ id: sessionId }, { type, seq: 0, time, data })
const allSpans = sent => sent.flatMap(item => item.payload.resourceSpans[0].scopeSpans[0].spans)
const attributesOf = span => Object.fromEntries(span.attributes.map(item => [item.key, item.value]))
const isEvent = span => attributesOf(span)['langfuse.observation.type']?.stringValue === 'event'
const calls = sent => allSpans(sent).filter(span => !isEvent(span))

test('only CloudMonitor indexes every DSH span by Runtime ID and retains the Agent name', async t => {
  const config = resolveObservabilityConfig({
    ...baseEnv, AGENTENGINE_AGENT_ID: 'ar-logical', OTEL_SERVICE_NAME: 'test-ZF',
    OTEL_RESOURCE_ATTRIBUTES: 'agentengine.agent_id=ar-runtime,agentengine.region=cn-beijing-6',
  })
  const sent = []
  const exporter = createOtelExporter(config, {
    send: async (url, _, payload) => { sent.push({ url, payload }); return { ok: true } },
  })
  t.after(() => exporter.stop())
  exporter.setRunIdentity({ nativeSessionId: session.id, agentId: 'ar-logical', runtimeName: 'dsh-native' })
  emit(exporter, 'turn/start', { turn: 1 }, 100)
  emit(exporter, 'step/start', { turn: 1, step: 1 }, 110)
  emit(exporter, 'tool/call', { turn: 1, step: 1, callId: 'c1', name: 'lookup' }, 120)
  emit(exporter, 'tool/result', { turn: 1, step: 1, message: { toolCallId: 'c1' } }, 130)
  emit(exporter, 'step/end', { turn: 1, step: 1 }, 140)
  await exporter.flush()
  emit(exporter, 'turn/end', { turn: 1, reason: 'success' }, 150)
  await exporter.flush()

  const primary = sent.filter(item => item.url === config.primary.url)
  const monitor = sent.filter(item => item.url === config.secondary.url)
  assert.equal(monitor.length, 2)
  for (const { url, payload } of sent) {
    const resource = attributesOf(payload.resourceSpans[0].resource)
    assert.equal(resource['service.name'].stringValue, url === config.primary.url ? 'test-ZF' : 'ar-runtime')
    assert.equal(resource['agentengine.agent_id'].stringValue, 'ar-runtime')
    assert.equal(resource['agentengine.region'].stringValue, 'cn-beijing-6')
  }
  const original = calls(primary)
  assert.deepEqual(original.map(span => span.name), ['execute_tool lookup', 'chat', 'dsh.turn'])
  assert.equal(allSpans(monitor).length, original.length)
  assert.doesNotMatch(JSON.stringify(primary), /gen_ai\.agentengine\.agent_(id|name)/)
  for (const [index, span] of allSpans(monitor).entries()) {
    const attrs = attributesOf(span)
    assert.equal(attrs['gen_ai.agentengine.agent_id'].stringValue, 'ar-runtime')
    assert.equal(attrs['gen_ai.agentengine.agent_name'].stringValue, 'test-ZF')
    assert.equal(attrs['agentengine.agent_id'].stringValue, 'ar-logical')
    const { events, ...parent } = span
    assert.deepEqual({ ...parent, attributes: span.attributes.filter(a => !a.key.startsWith('gen_ai.agentengine.')) }, original[index])
    const points = allSpans(primary).filter(s => s.parentSpanId === span.spanId && isEvent(s))
    assert.deepEqual(events, points.map(s => ({ name: s.name, timeUnixNano: s.startTimeUnixNano })))
  }
})

test('CloudMonitor prefers an explicit Agent name and never substitutes a logical ID for a missing Runtime ID', async () => {
  for (const [resource, expectedService, expectedId, expectedName] of [
    ['agentengine.agent_id=ar-runtime,service.name=alias,agentengine.agent_name=test-ZF', 'ar-runtime', 'ar-runtime', 'test-ZF'],
    ['agentengine.agent_id=ar-runtime,service.name=alias', 'ar-runtime', 'ar-runtime', 'alias'],
    ['agentengine.agent_id=  ,service.name=alias', 'alias', undefined, undefined],
  ]) {
    const config = resolveObservabilityConfig({ ...baseEnv, OTEL_RESOURCE_ATTRIBUTES: resource })
    const sent = []
    const exporter = createOtelExporter(config, {
      send: async (url, _, payload) => { sent.push({ url, payload }); return { ok: true } },
    })
    emit(exporter, 'turn/start', { turn: 1 }, 100)
    emit(exporter, 'turn/end', { turn: 1, reason: 'success' }, 110)
    await exporter.flush()
    exporter.stop()
    const batch = sent.find(item => item.url === config.secondary.url).payload.resourceSpans[0]
    const attrs = attributesOf(batch.scopeSpans[0].spans[0])
    assert.equal(attributesOf(batch.resource)['service.name'].stringValue, expectedService)
    assert.equal(attrs['gen_ai.agentengine.agent_id']?.stringValue, expectedId)
    assert.equal(attrs['gen_ai.agentengine.agent_name']?.stringValue, expectedName)
  }
})

test('flush waits for both routes and a burst of finished steps keeps every span once', async () => {
  const config = resolveObservabilityConfig(baseEnv)
  const sent = []
  const slow = Promise.withResolvers()
  const exporter = createOtelExporter(config, { send: async (url, _, payload) => {
    if (url === config.secondary.url) await slow.promise
    sent.push({ url, payload })
    return { ok: true }
  } })
  emit(exporter, 'turn/start', { turn: 1 }, 1)
  for (let step = 1; step <= 600; step++) {
    emit(exporter, 'step/start', { turn: 1, step }, step * 2)
    emit(exporter, 'step/end', { turn: 1, step }, step * 2 + 1)
  }
  emit(exporter, 'turn/end', { turn: 1, reason: 'success' }, 1202)
  await new Promise(setImmediate)
  let drained = false
  const done = exporter.flush().then(() => { drained = true })
  await new Promise(setImmediate)
  const early = drained
  slow.resolve()
  await done
  exporter.stop()
  assert.equal(early, false, 'a slow secondary must finish before shutdown')
  const primary = sent.filter(item => item.url === config.primary.url)
  const secondary = sent.filter(item => item.url === config.secondary.url)
  assert.ok(primary.length < 600, 'synchronous steps share requests')
  assert.ok(primary.every(batch => allSpans([batch]).length <= 64), 'the batch limit includes event observations')
  const ids = batches => calls(batches).map(span => span.spanId)
  assert.equal(ids(primary).length, 601)
  assert.equal(new Set(ids(primary)).size, 601)
  assert.deepEqual(ids(secondary), ids(primary))
  assert.equal(allSpans(primary).filter(isEvent).length, 601 * 2)
})

test('managed runtime content is scoped to its invocation and primary OTLP route', async () => {
  const sent = []
  const config = resolveObservabilityConfig({ ...baseEnv, AGENTENGINE_MANAGED_RUNTIME_NAME: 'codex' })
  const exporter = createOtelExporter(config, { send: async (url, headers, payload) => {
    sent.push({ url, payload }); return { ok: true }
  } })
  function run(turn, system, user, runtimeName = 'codex') {
    exporter.setRunIdentity({ nativeSessionId: session.id, invocationId: 'hh-' + String(turn).repeat(32), runtimeName }, { system, user })
    emit(exporter, 'turn/start', { turn }, 100)
    emit(exporter, 'step/start', { turn, step: 1 }, 110)
    emit(exporter, 'user/message', { source: { kind: 'studio/codex-tool-observation' }, content: 'PRIVATE_TOOL_BODY' }, 115)
    emit(exporter, 'agentkit/codex-tool', { callId: 'call', name: 'search', phase: 'started', arguments: 'PRIVATE_TOOL_BODY' }, 120)
    emit(exporter, 'agentkit/codex-tool', { callId: 'call', name: 'search', phase: 'completed', content: 'PRIVATE_TOOL_BODY' }, 125)
    emit(exporter, 'assistant/message', { turn, step: 1, message: { role: 'assistant', content: [
      { type: 'reasoning', text: 'PRIVATE_REASONING' }, { type: 'text', text: '回答' + turn },
      { type: 'image', data: 'PRIVATE_IMAGE' }, { type: 'tool-call', arguments: 'PRIVATE_TOOL_BODY' },
    ] }, usage: { totalTokens: 31 } }, 130)
    emit(exporter, 'step/end', { turn, step: 1 }, 140)
    emit(exporter, 'turn/end', { turn, reason: { kind: 'completed' } }, 150)
    exporter.clearRunIdentity(session.id)
  }
  run(1, '业务提示词', '问题1 token=PRIVATE_TOKEN data:image/png;base64,QUJDRA==')
  run(2, '', '🧪'.repeat(2000), 'dsh-native')
  run(3, 'KSXC instructions', 'KSXC question', 'ksxc')
  run(4, 'OTHER_RUNTIME', 'OTHER_RUNTIME', 'native-engine')
  await exporter.flush()
  exporter.stop()
  const primary = allSpans(sent.filter(item => item.url === config.primary.url))
  const secondary = allSpans(sent.filter(item => item.url === config.secondary.url))
  assert.deepEqual(primary.filter(s => !isEvent(s)).map(span => span.spanId), secondary.map(span => span.spanId))
  assert.doesNotMatch(JSON.stringify(sent), /PRIVATE_(TOKEN|REASONING|IMAGE|TOOL_BODY)|QUJDRA==|OTHER_RUNTIME/)
  assert.doesNotMatch(JSON.stringify(primary.filter(isEvent)), /observation\.(input|output)|gen_ai\.|业务提示词|回答1|问题1|🧪/)
  assert.doesNotMatch(JSON.stringify(secondary), /observation\.(input|output)|gen_ai\.(input.messages|output.messages|system_instructions)|业务提示词|回答1|问题1|🧪/)
  const generation = primary.find(span => span.name === 'chat')
  const attrs = attributesOf(generation)
  const firstValue = (value, key) => value.arrayValue.values[0].kvlistValue.values.find(field => field.key === key).value
  assert.equal(firstValue(attrs['gen_ai.system_instructions'], 'content').stringValue, '业务提示词')
  const parts = firstValue(attrs['gen_ai.input.messages'], 'parts')
  assert.match(firstValue(parts, 'content').stringValue, /问题1 token=\[redacted\] \[attachment\]/)
  assert.equal(firstValue(firstValue(attrs['gen_ai.output.messages'], 'parts'), 'content').stringValue, '回答1')
  assert.equal(JSON.parse(attrs['langfuse.observation.input'].stringValue)[0].role, 'system')
  assert.equal(JSON.parse(attrs['langfuse.observation.output'].stringValue).content, '回答1')
  const turns = primary.filter(span => span.name === 'dsh.turn').map(attributesOf)
  assert.equal(JSON.parse(turns[0]['langfuse.observation.output'].stringValue), '回答1')
  const second = JSON.parse(turns[1]['langfuse.observation.input'].stringValue)
  assert.ok(second.endsWith('…') && second.isWellFormed() && Buffer.byteLength(second) <= 4096)
  assert.doesNotMatch(JSON.stringify(primary.filter(span => span.traceId === '2'.repeat(32))), /业务提示词|回答1|问题1/)
  assert.equal(JSON.parse(turns[2]['langfuse.observation.input'].stringValue), 'KSXC question')
  assert.equal(turns[3]['langfuse.observation.input'], undefined)
  assert.ok(primary.filter(span => span.name.startsWith('execute_tool')).every(span => !attributesOf(span)['langfuse.observation.input']))
})

test('explicitly disabled agents send only metadata, including on rebinding', async () => {
  for (const setting of ['false', '0']) {
    const sent = []
    const config = resolveObservabilityConfig({ ...baseEnv, DSH_OBSERVABILITY_CAPTURE_CONTENT: setting })
    const exporter = createOtelExporter(config, { send: async (url, headers, payload) => {
      sent.push({ url, payload }); return { ok: true }
    } })
    exporter.setRunIdentity({ nativeSessionId: session.id, runtimeName: 'codex' }, { system: 'OFF_MARKER', user: 'OFF_MARKER' })
    emit(exporter, 'turn/start', { turn: 1 }, 100)
    emit(exporter, 'step/start', { turn: 1, step: 1 }, 110)
    emit(exporter, 'assistant/message', { turn: 1, step: 1, message: { role: 'assistant', content: 'OFF_MARKER' }, usage: { totalTokens: 31 } }, 115)
    emit(exporter, 'step/end', { turn: 1, step: 1 }, 120)
    emit(exporter, 'turn/end', { turn: 1, reason: { kind: 'completed' } }, 130)
    exporter.clearRunIdentity(session.id)
    await exporter.flush()
    exporter.stop()
    assert.ok(allSpans(sent).some(span => attributesOf(span)['gen_ai.usage.total_tokens']?.intValue === 31))
    assert.doesNotMatch(JSON.stringify(sent), /OFF_MARKER|observation\.(input|output)|gen_ai\.(input.messages|output.messages|system_instructions)/)
  }
})

test('projects real session events into a turn, generation and tool span', async () => {
  const config = resolveObservabilityConfig(baseEnv)
  const sent = []
  const exporter = createOtelExporter(config, {
    now: () => 1000,
    send: async (url, headers, payload, ca) => { sent.push({ url, headers, payload, ca }); return { ok: true, status: 200 } },
    logger: { warn() {} },
  })
  emit(exporter, 'request/context', { provider: 'ksyun', model: 'deepseek-v4.1-flash' }, 100)
  emit(exporter, 'turn/start', { turn: 1 }, 110)
  emit(exporter, 'step/start', { turn: 1, step: 1 }, 120)
  emit(exporter, 'tool/call', { turn: 1, step: 1, callId: 'call_1|fc_item', name: 'read_file', arguments: '{}' }, 130)
  emit(exporter, 'tool/result', { turn: 1, step: 1, message: { toolCallId: 'call_1|fc_item', isError: false } }, 140)
  emit(exporter, 'assistant/message', {
    turn: 1, step: 1, message: { role: 'assistant' }, stream: [],
    usage: { inputTokens: 1124, outputTokens: 56, totalTokens: 1290, cacheReadTokens: 100, cacheWriteTokens: 10 },
  }, 150)
  emit(exporter, 'step/end', { turn: 1, step: 1 }, 160)
  await exporter.flush()
  exporter.stop()

  assert.equal(sent.length, 2, 'dual-writes Langfuse and CloudMonitor')
  assert.deepEqual(sent.map(item => item.url).sort(), [
    'https://cloudmonitor.example/v1/traces', 'https://langfuse.example/api/public/otel/v1/traces',
  ])
  const spans = calls([sent[0]])
  assert.equal(spans.length, 2, 'tool span and generation span (turn still open)')
  const generation = spans.find(span => span.name === 'chat')
  assert.equal(generation.parentSpanId.length, 16)
  const attributes = Object.fromEntries(generation.attributes.map(item => [item.key, item.value]))
  assert.equal(attributes['gen_ai.usage.input_tokens'].intValue, 1234)
  assert.equal(attributes['gen_ai.usage.cache_read.input_tokens'].intValue, 100)
  assert.equal(attributes['gen_ai.usage.cache_creation.input_tokens'].intValue, 10)
  assert.equal(attributes['gen_ai.usage.cache_read_tokens'].intValue, 100)
  assert.equal(attributes['gen_ai.usage.output_tokens'].intValue, 56)
  assert.equal(attributes['gen_ai.usage.total_tokens'].intValue, 1290)
  assert.equal(attributes['gen_ai.request.model'].stringValue, 'deepseek-v4.1-flash')
  assert.equal(attributes['langfuse.observation.type'].stringValue, 'generation')
  const tool = spans.find(span => span.name === 'execute_tool read_file')
  assert.equal(tool.parentSpanId, generation.spanId)
  assert.deepEqual(tool.status, { code: 1 })

  emit(exporter, 'turn/end', { turn: 1, reason: 'success' }, 170)
  await exporter.flush()
  exporter.stop()
  const turn = sent.at(-1).payload.resourceSpans[0].scopeSpans[0].spans[0]
  assert.equal(turn.name, 'dsh.turn')
  assert.equal(turn.parentSpanId, undefined)
})

test('keeps failed tool results and never emits content attributes', async () => {
  const config = resolveObservabilityConfig(baseEnv)
  const sent = []
  const exporter = createOtelExporter(config, {
    now: () => 1000,
    send: async (url, headers, payload) => { sent.push({ url, payload }); return { ok: true, status: 200 } },
    logger: { warn() {} },
  })
  emit(exporter, 'turn/start', { turn: 1 }, 100)
  emit(exporter, 'step/start', { turn: 1, step: 1 }, 110)
  emit(exporter, 'tool/call', { turn: 1, step: 1, callId: 'c2', name: 'shell', arguments: '{"secret":"x"}' }, 120)
  emit(exporter, 'tool/result', { turn: 1, step: 1, message: { toolCallId: 'c2', isError: true }, error: { name: 'ToolError', code: 'TOOL_FAILED' } }, 130)
  emit(exporter, 'turn/end', { turn: 1, reason: { kind: 'error', error: { message: 'secret' } } }, 140)
  await exporter.flush()
  exporter.stop()
  const spans = sent[0].payload.resourceSpans[0].scopeSpans[0].spans
  const tool = spans.find(span => span.name === 'execute_tool shell')
  assert.deepEqual(tool.status, { code: 2 })
  const failures = spans.filter(span => isEvent(span) && span.status.code === 2)
  assert.deepEqual(failures.map(span => span.name), ['tool.failed', 'run.failed'])
  assert.equal(failures[0].parentSpanId, tool.spanId)
  assert.equal(failures[1].parentSpanId, spans.find(span => span.name === 'dsh.turn').spanId)
  const serialized = JSON.stringify(sent[0].payload)
  assert.ok(!serialized.includes('secret'), 'arguments are never exported')
  assert.ok(!serialized.includes('messages'), 'message content is never exported')
})

test('projects Codex tool lifecycles into step-scoped tool spans', async () => {
  const config = resolveObservabilityConfig(baseEnv)
  const sent = []
  const exporter = createOtelExporter(config, {
    now: () => 1000,
    send: async (url, headers, payload) => { sent.push({ url, payload }); return { ok: true, status: 200 } },
    logger: { warn() {} },
  })
  emit(exporter, 'turn/start', { turn: 1 }, 100)
  emit(exporter, 'step/start', { turn: 1, step: 1 }, 110)
  emit(exporter, 'agentkit/codex-tool', { callId: 'run:call-1', name: 'codex/command', phase: 'started', arguments: '{"command":"cat private-argument"}' }, 120)
  emit(exporter, 'agentkit/codex-tool', { callId: 'run:call-1', name: 'codex/command', phase: 'completed', arguments: '{"command":"cat private-argument"}', content: [{ type: 'text', text: 'private-result' }] }, 130)
  emit(exporter, 'step/end', { turn: 1, step: 1 }, 140)
  emit(exporter, 'turn/end', { turn: 1, reason: 'success' }, 150)
  await exporter.flush()
  exporter.stop()

  const spans = allSpans(sent)
  const generation = spans.find(span => span.name === 'chat')
  const tool = spans.find(span => span.name === 'execute_tool codex/command')
  assert.ok(tool, 'a Codex tool event produces a tool span')
  assert.equal(tool.parentSpanId, generation.spanId)
  const attributes = attributesOf(tool)
  assert.equal(attributes['langfuse.observation.type'].stringValue, 'tool')
  assert.equal(attributes['gen_ai.operation.name'].stringValue, 'execute_tool')
  assert.equal(attributes['gen_ai.tool.name'].stringValue, 'codex/command')
  assert.equal(attributes['dsh.tool.call_id'].stringValue, 'run:call-1')
  assert.equal(attributes['dsh.tool.phase'].stringValue, 'completed')
  assert.deepEqual(tool.status, { code: 1 })
  const serialized = JSON.stringify(sent.map(item => item.payload))
  assert.ok(!serialized.includes('private-argument'), 'tool arguments are never exported')
  assert.ok(!serialized.includes('private-result'), 'tool results are never exported')
})

test('marks a failed Codex tool span with its error identity and no content', async () => {
  const config = resolveObservabilityConfig(baseEnv)
  const sent = []
  const exporter = createOtelExporter(config, {
    now: () => 1000,
    send: async (url, headers, payload) => { sent.push({ url, payload }); return { ok: true, status: 200 } },
    logger: { warn() {} },
  })
  emit(exporter, 'turn/start', { turn: 1 }, 100)
  emit(exporter, 'step/start', { turn: 1, step: 1 }, 110)
  emit(exporter, 'agentkit/codex-tool', { callId: 'c1', name: 'codex/command', phase: 'started', arguments: 'private-argument' }, 120)
  emit(exporter, 'agentkit/codex-tool', { callId: 'c1', name: 'codex/command', phase: 'failed', arguments: 'private-argument',
    content: [{ type: 'text', text: 'private-result' }], error: { name: 'ToolError', code: 'CODEX_TOOL_FAILED', reason: 'private-reason' } }, 130)
  emit(exporter, 'agentkit/codex-tool', { callId: 'c2', name: 'codex/command', phase: 'started' }, 140)
  emit(exporter, 'agentkit/codex-tool', { callId: 'c2', name: 'codex/command', phase: 'failed', error: { name: 'Interrupted' } }, 150)
  await exporter.flush()
  exporter.stop()

  const spans = allSpans(sent)
  const coded = spans.find(span => span.attributes.some(item => item.key === 'dsh.tool.call_id' && item.value.stringValue === 'c1'))
  assert.deepEqual(coded.status, { code: 2 })
  const codedAttributes = attributesOf(coded)
  assert.equal(codedAttributes['dsh.tool.phase'].stringValue, 'failed')
  assert.equal(codedAttributes['error.type'].stringValue, 'CODEX_TOOL_FAILED')
  const named = spans.find(span => span.attributes.some(item => item.key === 'dsh.tool.call_id' && item.value.stringValue === 'c2'))
  assert.equal(attributesOf(named)['error.type'].stringValue, 'Interrupted', 'falls back to the error name')
  const serialized = JSON.stringify(sent.map(item => item.payload))
  for (const leaked of ['private-argument', 'private-result', 'private-reason']) assert.ok(!serialized.includes(leaked))
})

const invocationId = 'hh-0123456789abcdef0123456789abcdef'
const invocationTraceId = '0123456789abcdef0123456789abcdef'

test('associates spans with the run identity and uses the InvocationId hex as the trace id', async () => {
  const config = resolveObservabilityConfig(baseEnv)
  const sent = []
  const exporter = createOtelExporter(config, {
    now: () => 1000,
    send: async (url, headers, payload) => { sent.push({ url, payload }); return { ok: true, status: 200 } },
    logger: { warn() {} },
  })
  exporter.setRunIdentity({ nativeSessionId: 'runtime-native-1', platformSessionId: 'platform-session-1', invocationId,
    runId: 'run_identity_1', agentId: 'ar-1', versionId: 'version-1', runtimeName: 'codex' })
  emitOn(exporter, 'runtime-native-1', 'turn/start', { turn: 1 }, 100)
  emitOn(exporter, 'runtime-native-1', 'step/start', { turn: 1, step: 1 }, 110)
  emitOn(exporter, 'runtime-native-1', 'agentkit/codex-tool', { callId: 'c1', name: 'codex/command', phase: 'started' }, 120)
  emitOn(exporter, 'runtime-native-1', 'agentkit/codex-tool', { callId: 'c1', name: 'codex/command', phase: 'completed' }, 130)
  emitOn(exporter, 'runtime-native-1', 'step/end', { turn: 1, step: 1 }, 140)
  emitOn(exporter, 'runtime-native-1', 'turn/end', { turn: 1, reason: 'success' }, 150)
  await exporter.flush()
  exporter.stop()

  const spans = [...new Map(allSpans(sent).map(span => [span.spanId, span])).values()]
  assert.equal(spans.filter(s => !isEvent(s)).length, 3, 'turn, generation and tool spans')
  assert.equal(spans.filter(isEvent).length, 6)
  for (const span of spans) {
    assert.equal(span.traceId, invocationTraceId, 'every run span shares the InvocationId hex trace id')
    const attributes = attributesOf(span)
    assert.equal(attributes['agentengine.invocation_id'].stringValue, invocationId)
    assert.equal(attributes['agentengine.run_id'].stringValue, 'run_identity_1')
    assert.equal(attributes['agentengine.platform_session_id'].stringValue, 'platform-session-1')
    assert.equal(attributes['agentengine.agent_id'].stringValue, 'ar-1')
    assert.equal(attributes['agentengine.version_id'].stringValue, 'version-1')
    assert.equal(attributes['agentengine.runtime_name'].stringValue, 'codex')
  }
  const turn = spans.find(span => span.name === 'dsh.turn')
  assert.equal(turn.parentSpanId, undefined)
  const turnAttributes = attributesOf(turn)
  assert.equal(turnAttributes['langfuse.session.id'].stringValue, 'platform-session-1')
  assert.equal(turnAttributes['langfuse.trace.name'].stringValue, `run ${invocationId}`)
})

test('keeps the per-session trace id when the invocation is not a hex addressable id', async () => {
  const config = resolveObservabilityConfig(baseEnv)
  const sent = []
  const exporter = createOtelExporter(config, {
    now: () => 1000,
    send: async (url, headers, payload) => { sent.push({ url, payload }); return { ok: true, status: 200 } },
    logger: { warn() {} },
  })
  exporter.setRunIdentity({ nativeSessionId: 'runtime-native-2', platformSessionId: 'platform-session-2',
    invocationId: 'invocation-log', runId: 'run_identity_2', agentId: 'ar-1' })
  emitOn(exporter, 'runtime-native-2', 'turn/start', { turn: 1 }, 100)
  emitOn(exporter, 'runtime-native-2', 'turn/end', { turn: 1, reason: 'success' }, 110)
  await exporter.flush()
  exporter.stop()

  const turn = allSpans(sent).find(span => span.name === 'dsh.turn')
  assert.match(turn.traceId, /^[0-9a-f]{32}$/)
  assert.notEqual(turn.traceId, invocationTraceId)
  const attributes = attributesOf(turn)
  assert.equal(attributes['langfuse.session.id'].stringValue, 'platform-session-2')
  assert.equal(attributes['langfuse.trace.name'].stringValue, 'run invocation-log')
  assert.equal(attributes['agentengine.invocation_id'].stringValue, 'invocation-log')
})

test('a new run rebinds the session trace id and clear restores the session fallback', async () => {
  const config = resolveObservabilityConfig({ ...baseEnv, CLOUD_MONITOR_OTLP_TRACES_ENDPOINT: '' })
  const sent = []
  const exporter = createOtelExporter(config, {
    now: () => 1000,
    send: async (url, headers, payload) => { sent.push({ url, payload }); return { ok: true, status: 200 } },
    logger: { warn() {} },
  })
  const firstTraceId = 'a'.repeat(32), secondTraceId = 'b'.repeat(32)
  exporter.setRunIdentity({ nativeSessionId: 'runtime-multi', platformSessionId: 'platform-a',
    invocationId: `hh-${firstTraceId}`, runId: 'run-1' })
  emitOn(exporter, 'runtime-multi', 'turn/start', { turn: 1 }, 100)
  emitOn(exporter, 'runtime-multi', 'turn/end', { turn: 1, reason: 'success' }, 110)
  await exporter.flush()
  assert.equal(allSpans(sent).find(span => span.name === 'dsh.turn').traceId, firstTraceId)

  exporter.setRunIdentity({ nativeSessionId: 'runtime-multi', platformSessionId: 'platform-b',
    invocationId: `hh-${secondTraceId}`, runId: 'run-2' })
  emitOn(exporter, 'runtime-multi', 'turn/start', { turn: 2 }, 200)
  emitOn(exporter, 'runtime-multi', 'turn/end', { turn: 2, reason: 'success' }, 210)
  await exporter.flush()
  const secondTurn = allSpans(sent).filter(span => span.name === 'dsh.turn').at(-1)
  assert.equal(secondTurn.traceId, secondTraceId)
  assert.equal(attributesOf(secondTurn)['langfuse.session.id'].stringValue, 'platform-b')

  exporter.clearRunIdentity('runtime-multi')
  emitOn(exporter, 'runtime-multi', 'turn/start', { turn: 3 }, 300)
  emitOn(exporter, 'runtime-multi', 'turn/end', { turn: 3, reason: 'success' }, 310)
  await exporter.flush()
  exporter.stop()
  const lastTurn = allSpans(sent).filter(span => span.name === 'dsh.turn').at(-1)
  assert.match(lastTurn.traceId, /^[0-9a-f]{32}$/)
  assert.ok(![firstTraceId, secondTraceId].includes(lastTurn.traceId))
  const attributes = attributesOf(lastTurn)
  assert.equal(attributes['langfuse.session.id'].stringValue, 'runtime-multi')
  assert.equal(attributes['agentengine.invocation_id'], undefined)
  assert.equal(attributes['langfuse.trace.name'], undefined)
})

test('keeps the session trace id and exports no identity attributes without a run identity', async () => {
  const config = resolveObservabilityConfig(baseEnv)
  const sent = []
  const exporter = createOtelExporter(config, {
    now: () => 1000,
    send: async (url, headers, payload) => { sent.push({ url, payload }); return { ok: true, status: 200 } },
    logger: { warn() {} },
  })
  emit(exporter, 'turn/start', { turn: 1 }, 100)
  emit(exporter, 'turn/end', { turn: 1, reason: 'success' }, 110)
  await exporter.flush()
  exporter.stop()

  const turn = allSpans(sent).find(span => span.name === 'dsh.turn')
  assert.match(turn.traceId, /^[0-9a-f]{32}$/)
  const keys = turn.attributes.map(item => item.key)
  assert.ok(!keys.some(key => key.startsWith('agentengine.')))
  assert.ok(!keys.includes('langfuse.trace.name'))
  assert.equal(attributesOf(turn)['langfuse.session.id'].stringValue, 'session-1')
})

test('retries, timed output and cancelled tools stay attached to their call without copying content', async t => {
  const config = resolveObservabilityConfig(baseEnv)
  const sent = []
  const exporter = createOtelExporter(config, {
    send: async (url, headers, payload) => { sent.push({ url, payload }); return { ok: true } },
  })
  t.after(() => exporter.stop())
  const step = { turn: 1, step: 1 }
  emit(exporter, 'turn/start', { turn: 1 }, 100)
  emit(exporter, 'step/start', step, 101)
  emit(exporter, 'assistant/attempt', { ...step, error: 'private-error' }, 103)
  emit(exporter, 'llm/retry-started', step, 104)
  emit(exporter, 'llm/retry-started', { ...step, step: 2 }, 105)
  emit(exporter, 'assistant/message', {
    ...step, stream: [
      { type: 'reasoning-chunks', time0: 106, text: 'private-stream' },
      { type: 'tool-call-chunks', time0: 108, text: 'private-tool' },
    ], usage: { inputTokens: 10, outputTokens: 2 },
  }, 109)
  emit(exporter, 'tool/call', { ...step, callId: 'a', name: 'lookup', arguments: 'private-args' }, 110)
  emit(exporter, 'turn/end', { turn: 1, reason: { kind: 'aborted' } }, 115)
  await exporter.flush()
  const primary = sent.filter(item => item.url === config.primary.url)
  const points = allSpans(primary).filter(isEvent)
  const timeline = name => {
    const parent = calls(primary).find(s => s.name === name)
    return points.filter(s => s.parentSpanId === parent.spanId).map(s => s.name)
  }
  assert.deepEqual(timeline('chat'), [
    'model.request', 'model.attempt.ended', 'model.retry', 'model.first_token', 'model.response', 'model.interrupted',
  ])
  assert.deepEqual(timeline('execute_tool lookup'), ['tool.started', 'tool.interrupted'])
  assert.deepEqual(timeline('dsh.turn'), ['run.started', 'run.canceled'])
  assert.equal(Number(points.find(s => s.name === 'model.first_token').startTimeUnixNano), 106e6)
  assert.ok(points.every(s => s.startTimeUnixNano === s.endTimeUnixNano))
  assert.doesNotMatch(JSON.stringify(points), /usage|private-|tool\.arguments/)
  assert.doesNotMatch(JSON.stringify(sent), /private-/)
})

test('DSH terminal failures and repaired tool results retain their distinct outcomes', async t => {
  const sent = []
  const config = resolveObservabilityConfig(baseEnv)
  const exporter = createOtelExporter(config, {
    send: async (url, headers, payload) => { sent.push({ url, payload }); return { ok: true } },
  })
  t.after(() => exporter.stop())
  for (const [index, kind] of ['blocked', 'max-tokens', 'interrupted', 'aborted'].entries()) {
    const turn = index + 1
    const time = turn * 10
    emit(exporter, 'turn/start', { turn }, time)
    if (kind === 'aborted') {
      emit(exporter, 'step/start', { turn, step: 1 }, time + 1)
      emit(exporter, 'tool/call', { turn, step: 1, name: 'lookup', callId: 'pending' }, time + 2)
      emit(exporter, 'tool/result', { turn, step: 1, message: { toolCallId: 'pending', isError: true },
        error: { code: 'TOOL_OUTCOME_UNKNOWN' } }, time + 3)
      emit(exporter, 'step/end', { turn, step: 1 }, time + 4)
    }
    emit(exporter, 'turn/end', { turn, reason: { kind } }, time + 5)
  }
  await exporter.flush()
  const primary = allSpans(sent.filter(item => item.url === config.primary.url))
  const turns = primary.filter(span => span.name === 'dsh.turn')
  assert.deepEqual(turns.map(span => span.status.code), [2, 2, 2, 1])
  assert.deepEqual(primary.filter(s => isEvent(s) && s.name !== 'run.started' && s.name.startsWith('run.'))
    .map(s => [s.name, s.status.code]), [['run.failed', 2], ['run.failed', 2], ['run.interrupted', 2], ['run.canceled', 1]])
  const tool = primary.find(s => s.name === 'execute_tool lookup')
  assert.equal(tool.status.code, 1)
  assert.equal(attributesOf(tool)['error.type'], undefined)
  assert.deepEqual(primary.filter(s => s.parentSpanId === tool.spanId).map(s => s.name), ['tool.started', 'tool.interrupted'])
})

test('installManagedObservability self-gates and registers a session listener', () => {
  const saved = { ...process.env }
  try {
    for (const key of Object.keys(process.env)) if (key.startsWith('OTEL_') || key.startsWith('CLOUD_MONITOR_') || key.startsWith('AGENTENGINE_') || key.startsWith('DSH_')) delete process.env[key]
    const handlers = new Map()
    const ctx = { on: (event, handler) => { handlers.set(event, handler) }, effect: fn => fn() }
    assert.equal(installManagedObservability(ctx), null)
    assert.equal(handlers.size, 0)

    Object.assign(process.env, baseEnv)
    const exporter = installManagedObservability(ctx)
    assert.ok(exporter)
    assert.equal(handlers.has('session/event'), true)
    handlers.get('session/event')({ id: 's' }, { type: 'turn/start', time: 1, data: { turn: 1 } })
    assert.equal(exporter.pendingCount, 0, 'an open span is not exported yet')
    exporter.stop()
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key]
    Object.assign(process.env, saved)
  }
})
