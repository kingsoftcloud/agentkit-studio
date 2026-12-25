import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStudioObservability } from '../src/studio-observability.mjs';
import { createTraceRoutes } from '../src/host/routes/traces.mjs';
import { createNativeSkillEventJournal, nativeSkillEventEvidence } from '../src/providers/studio-skill-event-journal.mjs';
import { createNativeSkillEventJournal as createExistingJournal } from '@kingsoftcloud/agentkit-harness-node/native/skill-events';

async function makeStore() { return mkdtemp(join(tmpdir(), 'agentkit-traces-')); }

test('turn bodies live once in local events and hydrate their own Spans without entering OTLP or cloud traces', async t => {
  const storeDir = await makeStore();
  t.after(() => rm(storeDir, { recursive: true, force: true }));
  const obs = createStudioObservability({ storeDir });
  const at = new Date().toISOString();
  const events = [
    { event_type: 'turn.input', at, payload: { chars: 10, operation: 'input', text: 'input-only' } },
    { event_type: 'turn.text', at, payload: { chars: 10, operation: 'append', text: 'delta-only' } },
    { event_type: 'turn.text', at, payload: { chars: 51, operation: 'snapshot', text: 'final-only', truncated: true } },
    { event_type: 'turn.text', at, payload: { chars: 20 } },
    { event_type: 'tool.completed', at, payload: { text: 'custom tool attribute' } },
  ];
  await obs.syncTrace({ traceId: 'local-turn', events });
  const raw = await readFile(join(storeDir, 'local-turn.json'), 'utf8');
  const local = await createStudioObservability({ storeDir }).get('local-turn');
  const otlpSpans = (await obs.getOtlp('local-turn')).resourceSpans[0].scopeSpans[0].spans;
  assert.deepEqual(local.events, events);
  for (const [index, event] of events.slice(0, 3).entries()) {
    assert.equal(raw.split(event.payload.text).length - 1, 1);
    assert.deepEqual(local.spans[index + 1].attributes, { seq: 0, ...event.payload });
    assert.equal(otlpSpans[index + 1].attributes.some(attribute => attribute.key === 'text'), false);
  }
  assert.deepEqual(local.spans[4].attributes, { seq: 0, chars: 20 });
  assert.equal(otlpSpans[5].attributes.find(attribute => attribute.key === 'text').value.stringValue, 'custom tool attribute');
  await obs.syncTrace({ traceId: 'cloud-turn', executionLocation: 'cloud', events });
  const cloud = await readFile(join(storeDir, 'cloud-turn.json'), 'utf8');
  for (const event of events.slice(0, 3)) assert.equal(cloud.includes(event.payload.text), false);
  assert.equal(local.events[2].payload.truncated, true);
  assert.equal((await obs.get('cloud-turn')).events[2].payload.chars, 51);
});

test('durable Skill tool facts project into Studio trace detail and OTLP without duplicate spans', async () => {
  const store = await makeStore(), obs = createStudioObservability({ storeDir: store }), events = [];
  const options = { runtimeId: 'runtime', request: { runId: 'run' }, bindingDigest: 'binding' };
  const journal = createNativeSkillEventJournal({ ...options, events });
  const existing = createExistingJournal(options);
  for (const writer of [journal, existing]) {
    writer.emit('skill.workflow.started', 'running', { startedAt: 20 });
    writer.emit('skill.workflow.completed', 'completed', { startedAt: 21 });
  }
  assert.deepEqual(events, existing.snapshot());
  const at = new Date().toISOString(), content = JSON.stringify({ ok: true, ...nativeSkillEventEvidence(events) });
  try {
    const facts = [1, 2].map(seq => ({ seq, event_type: 'tool.completed', at, payload: { name: 'execute_skills', content } }));
    await obs.syncTrace({ traceId: 'skill-trace', sessionId: 'session', agentId: 'agent', status: 'completed', startedAt: at, completedAt: at, events: facts });
    const first = await obs.get('skill-trace'), spans = first.spans.filter(span => span.name.startsWith('skill.'));
    assert.deepEqual(spans.map(span => span.name), ['skill.workflow.started', 'skill.workflow.completed']);
    assert.equal(spans[0].attributes['ksadk.skill.run_id'], 'run');
    const reopened = createStudioObservability({ storeDir: store });
    assert.deepEqual((await reopened.get('skill-trace')).spans, first.spans);
    assert.ok((await reopened.getOtlp('skill-trace')).resourceSpans[0].scopeSpans[0].spans.some(span => span.name === 'skill.workflow.completed'));
  } finally { await rm(store, { recursive: true, force: true }); }
});

test('syncTrace projects events into OTLP and persists', async () => {
  const store = await makeStore();
  const obs = createStudioObservability({ storeDir: store });
  const startedAt = new Date(Date.now() - 60_000).toISOString();
  const toolStartedAt = new Date(Date.now() - 50_000).toISOString();
  const toolCompletedAt = new Date(Date.now() - 40_000).toISOString();
  const completedAt = new Date(Date.now() - 30_000).toISOString();
  try {
    await obs.syncTrace({
      traceId: 'trace_abc', sessionId: 'ses-1', agentId: 'ar-1', agentName: 'My Agent',
      status: 'succeeded', startedAt, completedAt,
      events: [
        { seq: 1, event_type: 'turn.start', at: startedAt, run_id: 'run-1', session_id: 'ses-1', payload: {} },
        { seq: 2, event_type: 'tool.start', at: toolStartedAt, payload: { name: 'read_file' } },
        { seq: 3, event_type: 'tool.completed', at: toolCompletedAt, payload: { name: 'read_file' } },
        { seq: 4, event_type: 'turn.completed', at: completedAt, payload: { usage: { input_tokens: 100, output_tokens: 50 } } },
      ],
    });
    const trace = await obs.get('trace_abc');
    assert.equal(trace.agentId, 'ar-1');
    assert.deepEqual(trace.spans.slice(1).map(span => span.eventIndex), [0, 1, 2, 3]);
    assert.equal(trace.tokenUsage.totalTokens, 150);
    assert.ok(trace.otlp?.resourceSpans?.length > 0);
    const listed = await obs.list({});
    assert.equal(listed.items.length, 1);
    assert.equal(listed.items[0].traceId, 'trace_abc');
    const overview = await obs.overview({});
    assert.equal(overview.totalRuns, 1);
    assert.equal(overview.totalTokens, 150);
    assert.equal(overview.agents[0].agentName, 'My Agent');
    const otlp = await obs.getOtlp('trace_abc');
    assert.ok(otlp.resourceSpans[0].scopeSpans[0].spans.length > 0);
    assert.match(otlp.resourceSpans[0].scopeSpans[0].spans[0].traceId, /^[0-9a-f]{32}$/);
    assert.equal(otlp.resourceSpans[0].scopeSpans[0].spans[0].kind, 1);
  } finally { await rm(store, { recursive: true, force: true }).catch(() => {}); }
});

test('stored local spans distinguish instant events, measured durations and missing timing', async t => {
  const storeDir = await makeStore();
  t.after(() => rm(storeDir, { recursive: true, force: true }));
  const at = '2026-12-10T03:15:58.280Z';
  const record = { traceId: 'local-timing', executionLocation: 'local', spans: [
    { startedAt: at, endedAt: at }, { startedAt: at, durationMs: 500 }, { startedAt: at },
  ] };
  await writeFile(join(storeDir, record.traceId + '.json'), JSON.stringify(record));
  const trace = await createStudioObservability({ storeDir }).get(record.traceId);
  assert.deepEqual(trace.spans.map(span => span.durationMs), [0, 500, null]);
});

test('overview and list filter by range and agentId', async () => {
  const store = await makeStore();
  const obs = createStudioObservability({ storeDir: store });
  const firstStartedAt = new Date(Date.now() - 60_000).toISOString();
  const firstCompletedAt = new Date(Date.now() - 50_000).toISOString();
  const secondStartedAt = new Date(Date.now() - 40_000).toISOString();
  const secondCompletedAt = new Date(Date.now() - 30_000).toISOString();
  try {
    await obs.syncTrace({ traceId: 't1', agentId: 'ar-1', agentName: 'A', status: 'succeeded', startedAt: firstStartedAt, completedAt: firstCompletedAt, events: [] });
    await obs.syncTrace({ traceId: 't2', agentId: 'ar-2', agentName: 'B', status: 'failed', startedAt: secondStartedAt, completedAt: secondCompletedAt, events: [] });
    const byAgent = await obs.list({ agentId: 'ar-2' });
    assert.equal(byAgent.items.length, 1);
    assert.equal(byAgent.items[0].traceId, 't2');
    const all = await obs.list({});
    assert.equal(all.items.length, 2);
    const overview = await obs.overview({ range: '24h' });
    assert.equal(overview.totalRuns, 2);
    assert.equal(overview.agents.length, 2);
  } finally { await rm(store, { recursive: true, force: true }).catch(() => {}); }
});

test('Agent-scoped trace routes filter by execution location before pagination and omit account metrics', async () => {
  const store = await makeStore();
  const observability = createStudioObservability({ storeDir: store });
  const now = Date.now();
  const records = [
    { traceId: 'selected-cloud', agentId: 'agent-a', executionLocation: 'cloud', status: 'failed' },
    { traceId: 'same-agent-local', agentId: 'agent-a', executionLocation: 'local', status: 'completed' },
    { traceId: 'other-agent-cloud', agentId: 'agent-b', executionLocation: 'cloud', status: 'completed' },
  ];
  let cloudReads = 0;
  const route = createTraceRoutes({
    studioObservabilityPromise: Promise.resolve(observability),
    serverClientPromise: Promise.resolve({ async getObservabilityOverview() {
      cloudReads++;
      return { Summary: { SessionCount: 99 } };
    } }),
  });
  try {
    for (const [index, record] of records.entries()) {
      const at = new Date(now - (3 - index) * 1000).toISOString();
      await observability.syncTrace({ ...record, startedAt: at, completedAt: at });
    }
    const scope = { agentId: 'agent-a', executionLocation: 'cloud' };
    const listed = await route('traces/list', { ...scope, limit: 1 });
    assert.equal(listed.ok, true);
    assert.deepEqual(listed.value.items.map(item => item.traceId), ['selected-cloud']);
    const overview = await route('traces/overview', scope);
    assert.equal(overview.ok, true);
    assert.equal(overview.value.total, 1);
    assert.equal(overview.value.successRate, 0);
    assert.equal(overview.value.cloud, undefined);
    assert.equal(cloudReads, 0);
    const overviewPanel = await route('traces/overview', { includeCloudSummary: 'false' });
    assert.equal(overviewPanel.value.total, 3);
    assert.equal(overviewPanel.value.cloud, undefined);
    assert.equal(cloudReads, 0);
    const all = await route('traces/overview', {});
    assert.equal(all.value.total, 3);
    assert.equal(all.value.cloud.sessionCount, 99);
    assert.equal(cloudReads, 1);
  } finally { await rm(store, { recursive: true, force: true }); }
});

test('real trace rows expose measured duration, Run/Session search and completion metrics', async () => {
  const store = await makeStore(); const obs = createStudioObservability({ storeDir: store });
  try {
    const now = Date.now();
    const start = new Date(now-5000).toISOString(); const end = new Date(now-1000).toISOString();
    await obs.syncTrace({ traceId: 'local-trace', sessionId: 'session-canary', agentId: 'agent-canary', status: 'completed', startedAt: start, completedAt: end, events: [] });
    const rows = await obs.list({ query: 'session-canary' }); assert.equal(rows.items.length, 1); assert.equal(rows.items[0].durationMs, 4000);
    assert.equal(rows.items[0].totalTokens, null);
    const overview = await obs.overview({}); assert.equal(overview.successRate, 1); assert.equal(overview.avgDurationMs, 4000);
  } finally { await rm(store, { recursive: true, force: true }); }
});

test('retains only recent traces within the configured count', async () => {
  const store = await makeStore(); const obs = createStudioObservability({ storeDir: store, retentionDays: 1, maxTraces: 1 });
  try {
    await obs.syncTrace({ traceId: 'old', startedAt: new Date(Date.now() - 2 * 86400000).toISOString(), completedAt: new Date(Date.now() - 2 * 86400000 + 1000).toISOString(), events: [] });
    await obs.syncTrace({ traceId: 'newest', startedAt: new Date(Date.now() - 1000).toISOString(), completedAt: new Date().toISOString(), events: [] });
    assert.equal((await obs.list({ range: '30d' })).items.length, 1);
    assert.equal((await obs.get('old')), null);
    assert.ok(await obs.get('newest'));
  } finally { await rm(store, { recursive: true, force: true }); }
});

test('the workbench can filter all retained traces for one Agent and execution location', async t => {
  const store = await makeStore();
  t.after(() => rm(store, { recursive: true, force: true }));
  const obs = createStudioObservability({ storeDir: store });
  const now = Date.now();
  for (const executionLocation of ['local', 'cloud']) {
    const records = Array.from({ length: 201 }, (_, i) => ({
      traceId: executionLocation + '-' + i, agentId: 'agent-a', executionLocation: executionLocation === 'cloud' ? 'cloud' : undefined,
      startedAt: new Date(now - i * 1000).toISOString(), status: i === 200 ? 'failed' : 'completed',
    }));
    records.push({ ...records[200], traceId: executionLocation + '-other', agentId: 'agent-b' });
    await Promise.all(records.map(record => writeFile(join(store, record.traceId + '.json'), JSON.stringify(record))));
    const query = { range: '7d', agentId: 'agent-a', executionLocation };
    assert.equal((await obs.list(query)).items.length, 200);
    const rows = (await obs.list({ ...query, retained: 'true' })).items;
    assert.equal(rows.length, 201);
    assert.ok(rows.every(row => row.agentId === query.agentId && row.executionLocation === executionLocation));
    assert.equal(rows.at(-1).status, 'failed');
  }
  assert.equal((await obs.list({ retained: true, executionLocation: 'cloud' })).items.length, 200);
  assert.equal((await obs.list({ retained: true, agentId: 'agent-a' })).items.length, 200);
});
