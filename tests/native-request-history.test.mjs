import test from 'node:test';
import assert from 'node:assert/strict';
import { readNativeRequestEvents } from '../src/native-request-history.mjs';
import { createNativeAutomationRunner } from '../src/native-automation-runner.mjs';

const turn = (number, requestId, output) => [
  { type: 'turn/start', data: { turn: number } },
  { type: 'user/message', data: { source: { rpcId: requestId } } },
  { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: output }] } } },
  { type: 'turn/end', data: { turn: number, reason: { kind: 'completed' } } },
];
test('paged request lookup returns the exact older turn, never the latest answer', async () => {
  const events = [...turn(1, 'request-1', 'first'), ...turn(2, 'request-2', 'second')].map((event, seq) => ({ ...event, seq }));
  const controller = {
    projections: async () => ({ asOfSeq: 7 }),
    events: async ({ beforeSeq = 8 }) => ({ records: events.slice(Math.max(0, beforeSeq - 3), beforeSeq).map(event => ({ type: 'event', event })), hasMore: beforeSeq > 3 }),
  };
  const result = await readNativeRequestEvents(controller, 'session', 'request-1', new AbortController().signal);
  assert.equal(result[2].data.message.content[0].text, 'first');
  await assert.rejects(readNativeRequestEvents(controller, 'session', 'absent', new AbortController().signal), { code: 'HISTORY_REQUEST_NOT_FOUND' });
});

test('native continuation keeps the existing preset/model and deduplicates through DSH requestId', async () => {
  let exists = false, admits = 0, creates = 0, modelChanges = 0, prompts = 0, flushes = 0;
  const session = { id: 'session' };
  const events = [];
  const controller = {
    projections: async () => exists ? { asOfSeq: events.length - 1 } : null,
    create: async () => { exists = true; creates++; }, selectModel: async () => { modelChanges++; },
    resolveAgent: async () => ({ agent: { session, whenIdle: async () => {}, cancel() {} } }),
    prompt: async ({ requestId, content }) => {
      if (events.some(event => event.type === 'user/message' && event.data.source.rpcId === requestId)) return;
      prompts++;
      for (const event of turn(prompts, requestId, content[0].text)) events.push({ ...event, seq: events.length });
    },
    events: async () => ({ records: events.map(event => ({ type: 'event', event })) }),
  };
  const services = { sessionController: controller, sessions: { flush: async actual => { assert.equal(actual, session); flushes++; return true; } },
    agents: { withoutInitiator: work => work() }, permissionPresets: { set() {} }, approval: { setPolicy: (_agent, policy) => assert.equal(policy, 'never') } };
  const run = createNativeAutomationRunner({ reuseSession: true, getService: name => services[name], admit: async () => { admits++; return { presetId: 'frozen-r1', modelSelection: { provider: 'bound', model: 'model' } }; } });
  const first = { agentId: 'agent', sessionId: 'session', occurrenceId: 'one', input: 'first' };
  assert.equal((await run(first)).output, 'first');
  assert.equal((await run({ ...first, occurrenceId: 'two', input: 'second' })).output, 'second');
  assert.equal((await run(first)).output, 'first');
  assert.deepEqual({ admits, creates, modelChanges, prompts }, { admits: 1, creates: 1, modelChanges: 1, prompts: 2 });
  assert.equal(flushes, 3, 'each response waits for the existing Session persistence boundary');
});

test('legacy request lookup finds an inherited native header on an earlier history page', async () => {
  const header = { type: 'request/header', data: { header: { config: { provider: 'fixture', model: 'old-model' } } } };
  const events = [header, ...turn(1, 'first', 'first answer'), ...turn(2, 'second', 'second answer'),
    { ...header, data: { header: { config: { provider: 'fixture', model: 'new-model' } } } }, ...turn(3, 'third', 'third answer')]
    .map((event, seq) => ({ ...event, seq }));
  const pages = [];
  const controller = {
    projections: async () => ({ asOfSeq: events.length - 1 }),
    events: async ({ beforeSeq = events.length }) => {
      pages.push(beforeSeq);
      return { records: events.slice(Math.max(0, beforeSeq - 4), beforeSeq).map(event => ({ type: 'event', event })), hasMore: beforeSeq > 4 };
    },
  };
  const result = await readNativeRequestEvents(controller, 'session', 'second', new AbortController().signal, { includeRequestHeader: true });
  assert.equal(result[0].data.header.config.model, 'old-model');
  assert.equal(result.find(event => event.type === 'assistant/message').data.message.content[0].text, 'second answer');
  assert.equal(result.at(-1).data.turn, 2);
  assert.ok(pages.length >= 3);
});

test('a failed turn that recorded no user message surfaces the recorded failure code', async () => {
  const events = [];
  const controller = {
    projections: async () => ({ asOfSeq: events.length - 1 }),
    create: async () => {}, selectModel: async () => {},
    resolveAgent: async () => ({ agent: { whenIdle: async () => {}, cancel() {} } }),
    prompt: async () => {
      events.push({ type: 'turn/start', data: { turn: 1 }, seq: events.length });
      events.push({ type: 'turn/end', data: { turn: 1, reason: { kind: 'failed', error: { code: 'MANAGED_RESOURCE_SERVER_UNAVAILABLE', message: 'resource server unavailable' } } }, seq: events.length });
    },
    events: async () => ({ records: events.map(event => ({ type: 'event', event })) }),
  };
  const services = { sessionController: controller, sessions: { flush: async () => true }, agents: { withoutInitiator: work => work() }, permissionPresets: { set() {} }, approval: { setPolicy() {} } };
  const run = createNativeAutomationRunner({ reuseSession: true, getService: name => services[name], admit: async () => ({ presetId: 'frozen-r1' }) });
  await assert.rejects(run({ agentId: 'agent', sessionId: 'session', occurrenceId: 'failed-turn', input: 'hello' }),
    { code: 'MANAGED_RESOURCE_SERVER_UNAVAILABLE' });
});

test('an absent request keeps the missing-request code when the session ended cleanly', async () => {
  const events = turn(1, 'other-request', 'other answer').map((event, seq) => ({ ...event, seq }));
  const controller = {
    projections: async () => ({ asOfSeq: events.length - 1 }),
    create: async () => {}, selectModel: async () => {},
    resolveAgent: async () => ({ agent: { whenIdle: async () => {}, cancel() {} } }),
    prompt: async () => {},
    events: async () => ({ records: events.map(event => ({ type: 'event', event })) }),
  };
  const services = { sessionController: controller, sessions: { flush: async () => true }, agents: { withoutInitiator: work => work() }, permissionPresets: { set() {} }, approval: { setPolicy() {} } };
  const run = createNativeAutomationRunner({ reuseSession: true, getService: name => services[name], admit: async () => ({ presetId: 'frozen-r1' }) });
  await assert.rejects(run({ agentId: 'agent', sessionId: 'session', occurrenceId: 'missing', input: 'hello' }),
    { code: 'HISTORY_REQUEST_NOT_FOUND' });
});

for (const pageSize of [3, 200]) test(`OAuth replay keeps original request identity across ${pageSize}-event history pages`, async () => {
  const original = turn(1, 'request', 'before authorization');
  original[1].data = { source: { rpcId: 'request', requestFingerprint: 'original-fingerprint' }, content: [{ type: 'text', text: 'original question' }] };
  const resumed = turn(2, 'request', 'completed result');
  resumed[1].data = { source: { rpcId: 'request', kind: 'mcp-oauth' }, content: [{ type: 'text', text: 'internal continuation' }] };
  const events = [...original, ...resumed].map((event, seq) => ({ ...event, seq }));
  const controller = {
    projections: async () => ({ asOfSeq: events.length - 1 }),
    events: async ({ beforeSeq = events.length }) => ({ records: events.slice(Math.max(0, beforeSeq - pageSize), beforeSeq).map(event => ({ type: 'event', event })), hasMore: beforeSeq > pageSize }),
  };
  const result = await readNativeRequestEvents(controller, 'session', 'request', new AbortController().signal, { includeRequestHeader: true });
  assert.equal(result.find(event => event.type === 'user/message').data.source.requestFingerprint, 'original-fingerprint');
  assert.deepEqual(result.filter(event => event.type === 'assistant/message').map(event => event.data.message.content[0].text), ['completed result']);
  const ordinary = await readNativeRequestEvents(controller, 'session', 'request', new AbortController().signal);
  assert.equal(ordinary.find(event => event.type === 'user/message').data.source.kind, 'mcp-oauth');
});

test('OAuth replay fails closed when the original request identity is missing', async () => {
  const events = turn(2, 'request', 'completed result').map((event, seq) => ({ ...event, seq }));
  events[1].data.source.kind = 'mcp-oauth';
  const controller = { projections: async () => ({ asOfSeq: events.length - 1 }),
    events: async () => ({ records: events.map(event => ({ type: 'event', event })) }) };
  await assert.rejects(readNativeRequestEvents(controller, 'session', 'request', new AbortController().signal, { includeRequestHeader: true }),
    { code: 'RUNTIME_REQUEST_HISTORY_UNAVAILABLE' });
});
