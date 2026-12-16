import assert from 'node:assert/strict'
import test from 'node:test'
import { compactHistory, messageText, parseSuggestion } from '../src/prompt-prediction/prediction.mjs'
import { createPromptPredictionHost, PROMPT_PREDICTION_FEEDBACK_PATH, PROMPT_PREDICTION_STATE_PATH } from '../src/prompt-prediction/host.mjs'

function message(role, text, source = role === 'assistant' ? { kind: 'model', provider: 'ksyun', model: 'flash' } : { kind: 'user' }) {
  return { role, source, content: [{ type: 'text', text }] }
}

function harness({ response = '{"suggestion":"继续跑测试"}', header = { config: { provider: 'ksyun', model: 'flash' } }, fetch: customFetch, headers } = {}) {
  const routes = new Map()
  const listeners = new Map()
  const calls = []
  const session = {
    id: 'session-1', header: {}, requestHeader: () => header,
    deriveMessages: () => [message('user', '请分析代码'), message('assistant', '我已经列出修改步骤。')],
  }
  const ctx = {
    connection: { fetch: { register(route) { routes.set(route.path, route); return async () => routes.delete(route.path) } } },
    on(name, handler) { const list = listeners.get(name) ?? []; list.push(handler); listeners.set(name, list); return () => list.splice(list.indexOf(handler), 1) },
    emit(name, ...args) { for (const handler of listeners.get(name) ?? []) handler(...args) },
  }
  const models = { profile: async () => ({ baseUrl: 'https://model.invalid/v1', apiKey: 'secret', modelName: 'flash', headers }) }
  const fetchImpl = customFetch ?? (async (_url, options) => {
    calls.push(JSON.parse(options.body))
    return Response.json({ choices: [{ message: { content: response } }] })
  })
  const dispose = createPromptPredictionHost(ctx, { models, fetchImpl, env: { AGENTKIT_PROMPT_PREDICTION_AUDIT: '0' } })
  return { ctx, routes, calls, session, dispose }
}

async function readState(h, rev = -1, wait = false) {
  const route = h.routes.get(PROMPT_PREDICTION_STATE_PATH)
  const url = new URL('http://localhost' + PROMPT_PREDICTION_STATE_PATH)
  url.search = new URLSearchParams({ sessionId: h.session.id, rev: String(rev) })
  if (wait) url.searchParams.set('wait', '1')
  return (await route.fetch(new Request(url))).json()
}

test('the composer accepts concise prose but not echoes, malformed output or invented values', () => {
  const options = {
    lastUserText: '对比 2 份报告', previousAssistantText: '已经整理好了。',
    context: '对比 2 份报告\n已经整理好了。',
  }
  const parse = text => parseSuggestion(text, options)
  const json = suggestion => JSON.stringify({ suggestion })
  assert.deepEqual(parse('发我看看'), { ok: true, text: '发我看看' })
  assert.deepEqual(parse(json('**“把 2 份差异列一下”**')), { ok: true, text: '把 2 份差异列一下' })
  for (const raw of [
    '{"suggestion":"未完成', '用户：发我看看', '```js', 'null', json(null),
    ...['对比 2 份报告！', '已经整理好了', '我的验证码是 123456', 'Password: secret',
      '改成 5 份', '/run', '@file', '\u200b/run', '分两行\n后半句', '很'.repeat(121)].map(json),
  ]) assert.equal(parse(raw).ok, false, raw)
})

test('a long exchange keeps both the request and its closing constraints within budget', () => {
  const rows = [
    message('user', '看看日志' + '😀'.repeat(1000) + '不要重启'),
    message('assistant', '发现异常' + '🔎'.repeat(1000) + '还没定位'),
  ]
  const [request, reply] = compactHistory(rows, 8, 80).map(messageText)
  assert.match(request, /^看看日志.*不要重启$/su)
  assert.match(reply, /^发现异常.*还没定位$/su)
  assert.ok(request.length + reply.length <= 80)
  assert.ok(request.isWellFormed() && reply.isWellFormed())
})

test('an answer needs a quote from the user, not an option proposed by the assistant', async t => {
  for (const [evidence, expected] of [['只读', '选观察者'], ['观察者', null], ['编辑者', null], [undefined, null]]) {
    const h = harness({ response: JSON.stringify({ suggestion: '选观察者', evidence }) })
    t.after(h.dispose)
    h.session.deriveMessages = () => [
      message('user', '只读就行'), message('assistant', '先选择一个账号。'),
      message('user', '第一个账号'), message('assistant', '观察者只能阅读，编辑者可以修改。用哪个？'),
    ]
    const state = await completedSnapshot(h)
    assert.equal(state.text, expected)
    assert.ok(!('evidence' in state))
  }
})

test('a pending human approval or secret input never starts a model request', async t => {
  const h = harness()
  t.after(h.dispose)
  const replies = [
    '草稿已准备好。需要我直接群发给所有人吗？',
    '已核对三处改动。要我把它们整理成一个提交吗？',
    '检查已完成，确认现在开始迁移吗？',
    '请提供短信验证码。',
    'Everything is ready. Should I publish the release?',
  ]
  for (const [index, reply] of replies.entries()) {
    h.session.deriveMessages = () => [message('user', '看看进度'), message('assistant', reply)]
    const state = await completedSnapshot(h, index + 1)
    assert.equal(state.reason, 'human-confirmation')
    assert.equal(state.text, null)
  }
  assert.equal(h.calls.length, 0)
})

test('two mounted editors share one result and polling clients still see pending', async t => {
  const model = Promise.withResolvers()
  let calls = 0
  const h = harness({ fetch: () => { calls += 1; return model.promise } })
  t.after(h.dispose)
  h.ctx.emit('session/event', h.session, { type: 'turn/end', seq: 3, data: { reason: { kind: 'completed' } } })
  const first = readState(h, -1, true)
  const second = readState(h, -1, true)
  assert.equal((await readState(h)).status, 'pending')
  model.resolve(Response.json({ choices: [{ message: { content: '先给我看一下差异' } }] }))
  assert.equal((await first).text, '先给我看一下差异')
  assert.deepEqual(await second, await first)
  assert.equal(calls, 1)
})

test('timeout unblocks the next turn even if the model ignores cancellation', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let calls = 0
  const h = harness({ fetch: () => {
    if (++calls <= 2) return new Promise(() => {})
    return Response.json({ choices: [{ message: { content: '{"suggestion":"再看一下日志"}' } }] })
  } })
  t.after(h.dispose)
  for (const seq of [1, 2, 3]) {
    h.ctx.emit('session/event', h.session, { type: 'turn/end', seq, data: { reason: { kind: 'completed' } } })
    const result = readState(h, -1, true)
    await settle()
    t.mock.timers.tick(20000)
    if (seq < 3) assert.equal((await result).reason, 'timeout')
    else assert.equal((await result).text, '再看一下日志')
  }
  assert.equal(calls, 3)
})

test('schedules only after a completed native turn and serves a bounded suggestion', async () => {
  const h = harness()
  h.ctx.emit('session/event', h.session, { type: 'turn/end', seq: 9, data: { reason: { kind: 'completed' } } })
  let state
  for (let attempt = 0; attempt < 20; attempt += 1) {
    state = await readState(h)
    if (state.status === 'ready') break
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.equal(state.status, 'ready')
  assert.equal(state.text, '继续跑测试')
  assert.equal(h.calls.length, 1)
  assert.match(h.calls[0].messages.at(-1).content, /Composer prediction/u)
  await h.dispose()
})

test('turn start invalidates an in-flight prediction and derived routes stay ineligible', async () => {
  const h = harness({ header: { config: { provider: 'agentkit-studio-cloud', model: 'cloud' } } })
  h.ctx.emit('session/event', h.session, { type: 'turn/end', seq: 9, data: { reason: { kind: 'completed' } } })
  const before = await readState(h)
  assert.equal(before.status, 'ineligible')
  assert.equal(before.reason, 'unsupported-route')
  assert.equal(h.calls.length, 0)
  await h.dispose()

  const slow = harness()
  slow.routes.get(PROMPT_PREDICTION_STATE_PATH)
  slow.ctx.emit('session/event', slow.session, { type: 'turn/end', seq: 9, data: { reason: { kind: 'completed' } } })
  const pending = await readState(slow)
  assert.ok(['pending', 'ready'].includes(pending.status))
  slow.ctx.emit('session/event', slow.session, { type: 'turn/start', seq: 10, data: { turn: 2 } })
  const cleared = await readState(slow)
  assert.equal(cleared.status, 'idle')
  await slow.dispose()
})

test('feedback rejects oversized or unknown payloads without echoing text', async () => {
  const h = harness()
  const route = h.routes.get(PROMPT_PREDICTION_FEEDBACK_PATH)
  const invalid = await route.fetch(new Request('http://localhost' + PROMPT_PREDICTION_FEEDBACK_PATH, {
    method: 'POST', body: JSON.stringify({ action: 'unknown' }),
  }))
  assert.equal(invalid.status, 400)
  const oversized = await route.fetch(new Request('http://localhost' + PROMPT_PREDICTION_FEEDBACK_PATH, {
    method: 'POST', body: JSON.stringify({ action: 'shown', text: 'x'.repeat(20000) }),
  }))
  assert.equal(oversized.status, 413)
  await h.dispose()
})

function multiSessionHarness(fetchImpl) {
  const routes = new Map()
  const listeners = new Map()
  const sessions = new Map()
  const ctx = {
    connection: { fetch: { register(route) { routes.set(route.path, route); return async () => routes.delete(route.path) } } },
    on(name, handler) {
      const list = listeners.get(name) ?? []
      list.push(handler)
      listeners.set(name, list)
      return () => list.splice(list.indexOf(handler), 1)
    },
    emit(name, ...args) { for (const handler of listeners.get(name) ?? []) handler(...args) },
  }
  const models = { profile: async () => ({ baseUrl: 'https://model.invalid/v1', apiKey: 'secret', modelName: 'flash' }) }
  const dispose = createPromptPredictionHost(ctx, { models, fetchImpl, env: { AGENTKIT_PROMPT_PREDICTION_AUDIT: '0' } })
  const session = (id) => {
    if (!sessions.has(id)) {
      sessions.set(id, {
        id,
        header: {},
        requestHeader: () => ({ config: { provider: 'ksyun', model: 'flash' } }),
        deriveMessages: () => [message('user', '请分析代码'), message('assistant', '我已经列出修改步骤。')],
      })
    }
    return sessions.get(id)
  }
  const read = async (id, rev = -1) => (await routes.get(PROMPT_PREDICTION_STATE_PATH).fetch(
    new Request(`http://localhost${PROMPT_PREDICTION_STATE_PATH}?sessionId=${id}&rev=${rev}`),
  )).json()
  return { ctx, session, read, dispose }
}

const settle = async () => { for (let i = 0; i < 8; i += 1) await new Promise(resolve => setImmediate(resolve)) }

test('a poll holding the current revision still starts a prediction blocked by MAX_CONCURRENT', async () => {
  const gates = []
  const calls = []
  const fetchImpl = async (_url, options) => {
    calls.push(JSON.parse(options.body))
    if (calls.length <= 2) await new Promise(resolve => gates.push(resolve))
    return Response.json({ choices: [{ message: { content: '{"suggestion":"继续跑测试"}' } }] })
  }
  const h = multiSessionHarness(fetchImpl)
  for (const id of ['session-a', 'session-b']) {
    h.ctx.emit('session/event', h.session(id), { type: 'turn/end', seq: 9, data: { reason: { kind: 'completed' } } })
    assert.equal((await h.read(id)).status, 'pending')
  }
  await settle()
  assert.equal(calls.length, 2)

  // Both slots are saturated, so the third session receives an idle snapshot and stores
  // that revision — the state a polling client is in right before this bug froze it.
  const sessionC = h.session('session-c')
  h.ctx.emit('session/event', sessionC, { type: 'turn/end', seq: 9, data: { reason: { kind: 'completed' } } })
  const blocked = await h.read('session-c')
  assert.equal(blocked.status, 'idle')
  assert.equal(calls.length, 2)

  for (const gate of gates) gate()
  await settle()

  const retried = await h.read('session-c', blocked.rev)
  assert.ok(['pending', 'ready'].includes(retried.status), `expected the poll to schedule, got ${retried.status}`)
  assert.equal(calls.length, 3)
  await settle()
  const settled = await h.read('session-c', retried.rev)
  assert.equal(settled.status, 'ready')
  assert.equal(settled.text, '继续跑测试')
  await h.dispose()
})

test('a gateway that never answers releases its slot instead of pinning the host', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls = []
  const fetchImpl = (_url, options) => {
    calls.push(1)
    if (calls.length > 1) return Promise.resolve(Response.json({ choices: [{ message: { content: '{"suggestion":"继续跑测试"}' } }] }))
    return new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { code: 'ABORT_ERR' })))
    })
  }
  const h = multiSessionHarness(fetchImpl)
  h.ctx.emit('session/event', h.session('session-a'), { type: 'turn/end', seq: 9, data: { reason: { kind: 'completed' } } })
  assert.equal((await h.read('session-a')).status, 'pending')
  t.mock.timers.tick(20000)
  await settle()
  const timedOut = await h.read('session-a')
  assert.equal(timedOut.status, 'failed')
  assert.equal(timedOut.reason, 'timeout')

  // The slot is free again: a different session still gets its prediction.
  h.ctx.emit('session/event', h.session('session-b'), { type: 'turn/end', seq: 9, data: { reason: { kind: 'completed' } } })
  const next = await h.read('session-b')
  assert.ok(['pending', 'ready'].includes(next.status), `expected the freed slot to predict, got ${next.status}`)
  await h.dispose()
})

test('the model request leaves room for a reasoning model to think before it answers', async () => {
  const h = harness()
  h.ctx.emit('session/event', h.session, { type: 'turn/end', seq: 9, data: { reason: { kind: 'completed' } } })
  let state
  for (let attempt = 0; attempt < 20; attempt += 1) {
    state = await readState(h)
    if (state.status === 'ready') break
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.equal(state.status, 'ready')
  assert.ok(h.calls[0].max_tokens >= 1024, `max_tokens ${h.calls[0].max_tokens} is smaller than the reasoning preamble`)
  await h.dispose()
})

test('a transient gateway 5xx is retried once instead of ending the turn', async () => {
  const bodies = []
  const fetchImpl = async (_url, options) => {
    bodies.push(JSON.parse(options.body))
    if (bodies.length === 1) return new Response('upstream unavailable', { status: 503 })
    return Response.json({ choices: [{ message: { content: '{"suggestion":"重试之后有了"}' } }] })
  }
  const h = harness({ fetch: fetchImpl })
  h.ctx.emit('session/event', h.session, { type: 'turn/end', seq: 9, data: { reason: { kind: 'completed' } } })
  let state
  for (let attempt = 0; attempt < 40; attempt += 1) {
    state = await readState(h)
    if (state.status === 'ready') break
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.equal(bodies.length, 2)
  assert.equal(state.status, 'ready')
  assert.equal(state.text, '重试之后有了')
  await h.dispose()
})

test('two consecutive 5xx answers fail the turn without a retry storm', async () => {
  const bodies = []
  const fetchImpl = async (_url, options) => {
    bodies.push(JSON.parse(options.body))
    return new Response('upstream unavailable', { status: 500 })
  }
  const h = harness({ fetch: fetchImpl })
  h.ctx.emit('session/event', h.session, { type: 'turn/end', seq: 9, data: { reason: { kind: 'completed' } } })
  let state
  for (let attempt = 0; attempt < 200; attempt += 1) {
    state = await readState(h)
    if (state.status === 'failed') break
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.equal(state.status, 'failed')
  assert.equal(state.reason, 'model-500')
  assert.equal(bodies.length, 2)
  await h.dispose()
})

async function completedSnapshot(h, seq = 9) {
  h.ctx.emit('session/event', h.session, { type: 'turn/end', seq, data: { reason: { kind: 'completed' } } })
  await readState(h)
  await settle()
  return readState(h)
}

test('prediction uses the current adapter with bounded speech, no tools, replay state or synthetic inputs', async t => {
  const h = harness({ header: { config: { provider: 'selected', model: 'reply-model', maxTokens: 8192 } } })
  t.after(h.dispose)
  const requests = []
  h.ctx.get = name => name === 'llm' && {
    async prepareCall({ model, provider, ...controls }, signal, configure) {
      const options = configure(controls, { reasoning: { efforts: [{ id: 'low' }, { id: 'high' }] } })
      return {
        config: { model, provider, ...options },
        async *stream(input) {
          requests.push(input)
          yield { type: 'reasoning-delta', text: 'ignore this' }
          yield { type: 'text-delta', text: '{"suggestion":' }
          yield { type: 'text-delta', text: '"把两份结果对比一下"}' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      }
    },
  }
  const content = [
    message('system', 'system instruction'),
    message('user', '看一下这两份报告'),
    message('assistant', 'intermediate step'),
    message('user', 'injected context', { kind: 'synthetic' }),
    message('tool', 'tool output'),
    message('assistant', '长'.repeat(130000) + '报告已生成', { kind: 'model', provider: 'selected', model: 'reply-model', replayState: 'opaque' }),
  ]
  content.at(-1).content.push({ type: 'reasoning', text: 'private reasoning' })
  h.session.deriveMessages = () => content
  const state = await completedSnapshot(h)
  assert.equal(state.text, '把两份结果对比一下')
  assert.equal(h.calls.length, 0)
  assert.equal(requests.length, 1)
  const [input] = requests
  assert.equal(input.model, 'reply-model')
  assert.equal(input.provider, 'selected')
  assert.equal(input.sessionId, h.session.id)
  assert.equal(input.reasoningEffort, 'low')
  assert.equal(input.tools, undefined)
  assert.deepEqual(input.messages.map(m => m.role), ['user', 'assistant', 'user'])
  assert.equal(input.messages[0].content[0].text, '看一下这两份报告')
  assert.ok(input.messages[1].content[0].text.endsWith('报告已生成'))
  assert.ok(JSON.stringify(input.messages).length < 20000)
  assert.doesNotMatch(JSON.stringify(input.messages), /opaque|private reasoning|intermediate step|injected context|tool output|system instruction/)
  assert.equal(content.at(-1).content.length, 2)
})

test('tool requests, partial streams and adapter failures never surface a draft or retry with the default profile', async t => {
  const h = harness()
  t.after(h.dispose)
  const failures = [undefined, { type: 'tool-call-delta' }, { type: 'finish', reason: { kind: 'length' } }, 'failure']
  for (const [seq, end] of failures.entries()) {
    h.ctx.get = () => ({
      prepareCall: async () => ({
        config: {},
        async *stream() {
          yield { type: 'text-delta', text: '{"suggestion":"给我结果"}' }
          if (end === 'failure') throw new Error('disconnected')
          if (end) yield end
        },
      }),
    })
    const state = await completedSnapshot(h, seq + 1)
    assert.equal(state.text, null)
    assert.ok(['failed', 'none'].includes(state.status))
  }
  assert.equal(h.calls.length, 0)
})

test('a non-native or unresolved route and unsuccessful turns never invoke a model', async t => {
  const h = harness()
  t.after(h.dispose)
  let calls = 0
  h.ctx.get = () => ({ prepareCall: async () => { calls++ } })
  for (const [i, provider] of ['agentkit-studio-cloud', 'agentkit-studio-codex', 'ksxc', 'agentkit-studio-harness-service', undefined].entries()) {
    h.session.requestHeader = () => ({ config: { provider, model: 'ignored' } })
    assert.equal((await completedSnapshot(h, i + 1)).status, 'ineligible')
  }
  h.session.requestHeader = () => { throw new Error('unavailable') }
  assert.equal((await completedSnapshot(h, 7)).status, 'ineligible')
  h.session.requestHeader = () => ({ config: { provider: 'selected', model: 'active' } })
  h.ctx.emit('session/event', h.session, { type: 'turn/end', seq: 8, data: { reason: { kind: 'failed' } } })
  assert.equal((await readState(h)).status, 'none')
  assert.equal(calls + h.calls.length, 0)
})

test('legacy profiles preserve configured request headers without adding a second Authorization', async t => {
  let headers
  const h = harness({
    headers: { authorization: 'Example first', 'X-Client': 'studio' },
    fetch: async (_url, options) => {
      headers = new Headers(options.headers)
      return Response.json({ choices: [{ message: { content: '{"suggestion":"先给我看下计划"}' } }] })
    },
  })
  t.after(h.dispose)
  const state = await completedSnapshot(h)
  assert.equal(state.text, '先给我看下计划')
  assert.equal(headers.get('authorization'), 'Example first')
  assert.equal(headers.get('X-Client'), 'studio')
})
