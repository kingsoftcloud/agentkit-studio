/** Local trace store for the Studio plugin Node host.
 *
 * Port of the legacy Studio trace projection: run events are projected into
 * OTLP-shaped JSON files under ~/.agentkit/studio/traces. The read model
 * serves overview, list, detail, and raw OTLP to the observability page.
 */
import { randomUUID, createHash } from 'node:crypto';
import { mkdir, readdir, readFile, unlink, open, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { NATIVE_SKILL_EVENTS, selectNativeSkillEvents } from './contracts/engine-skill-events.mjs';
import { hasLocalTurnBody, withoutLocalTurnBody } from './local-trace-text.mjs';
import { cloudTraceRunId } from './cloud-chat-contract.mjs';

export class StudioObservabilityError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'StudioObservabilityError';
    this.code = code;
    this.details = details;
  }
}

function parseRange(range) {
  const hours = { '1h': 1, '6h': 6, '24h': 24, '7d': 168, '30d': 720 }[String(range || '24h')] || 24;
  return hours * 3600 * 1000;
}
const TRACE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const MAX_TRACE_EVENTS = 10_000;
const MAX_TRACE_EVENT_BYTES = 64 * 1024;
const traceStorageId = value => {
  const id = String(value || '').trim();
  if (!TRACE_ID_RE.test(id)) throw new StudioObservabilityError('TRACE_ID_INVALID', 'Trace ID 无效');
  return id;
};
const matchesTraceScope = (record, agentId, executionLocation) =>
  (!agentId || record.agentId === agentId)
  && (!executionLocation || (record.executionLocation || 'local') === executionLocation);

function projectSpans(events, calls) {
  const spans = [];
  const skillIds = new Set();
  const rootSpanId = randomUUID().replace(/-/g, '').slice(0, 16);
  const rootStart = events.length ? new Date(events[0].at).getTime() : Date.now();
  const rootEnd = events.length ? new Date(events[events.length - 1].at).getTime() : rootStart;
  spans.push({ spanId: rootSpanId, parentSpanId: null, name: 'run', kind: 'INTERNAL', startedAt: new Date(rootStart).toISOString(), endedAt: new Date(rootEnd).toISOString(), attributes: { 'run.id': events[0]?.run_id || '', 'session.id': events[0]?.session_id || '' } });
  if (calls?.length) {
    for (const call of calls) spans.push({ ...call, parentSpanId: call.parentSpanId || rootSpanId });
  }
  for (const [index, event] of events.entries()) {
    const type = String(event.event_type || event.type || '');
    if ((!calls?.length && /^(tool|turn|model)\./.test(type)) || type === 'resource.checked') {
      const attributes = { seq: event.seq || 0, ...event.payload };
      const span = { spanId: randomUUID().replace(/-/g, '').slice(0, 16), parentSpanId: rootSpanId, name: type, kind: 'INTERNAL', startedAt: event.at, endedAt: event.at, attributes };
      if (hasLocalTurnBody(event)) {
        // Keep the preview once, on its local event. The OTLP projection uses only attributes.
        delete attributes.text;
        span.eventIndex = index;
      }
      spans.push(span);
    }
    if (type === 'tool.completed' && event.payload?.name === 'execute_skills') {
      let result = event.payload.content;
      try { if (typeof result === 'string' && Buffer.byteLength(result) <= 2 * 1024 ** 2) result = JSON.parse(result); } catch { continue; }
      if (result?.skill_event_contract !== NATIVE_SKILL_EVENTS) continue;
      for (const fact of selectNativeSkillEvents(result.skill_events)) {
        if (skillIds.has(fact.event_id)) continue;
        skillIds.add(fact.event_id);
        spans.push({ spanId: createHash('sha256').update(fact.event_id).digest('hex').slice(0, 16),
          parentSpanId: rootSpanId, name: fact.event_type, kind: 'INTERNAL',
          startedAt: new Date(fact.started_at * 1000).toISOString(), endedAt: new Date((fact.ended_at ?? fact.started_at) * 1000).toISOString(),
          attributes: { 'ksadk.skill.event_id': fact.event_id, 'ksadk.skill.status': fact.status,
            'ksadk.skill.event_type': fact.event_type, 'ksadk.skill.trace_id': fact.trace_id,
            'ksadk.skill.invocation_id': fact.skill_invocation_id, 'ksadk.skill.runtime_id': fact.runtime_id,
            'ksadk.skill.run_id': fact.run_id, 'ksadk.skill.binding_snapshot_id': fact.binding_snapshot_id,
            'ksadk.skill.decision_id': fact.decision_id, 'ksadk.skill.error_code': fact.error_code,
            'ksadk.skill.error_category': fact.error_category,
            ...(fact.skill_ref ? { 'ksadk.skill.id': fact.skill_ref.skill_id,
              'ksadk.skill.version_id': fact.skill_ref.version_id, 'ksadk.skill.name': fact.skill_ref.name } : {}), ...fact.attributes } });
      }
    }
  }
  return spans;
}

function extractTokenUsage(events) {
  let inputTokens = 0, outputTokens = 0, reported = false;
  for (const event of events) {
    const usage = event?.payload?.usage || event?.payload?.tokenUsage;
    if (usage) { reported = true; inputTokens += Number(usage.input_tokens || usage.inputTokens || 0); outputTokens += Number(usage.output_tokens || usage.outputTokens || 0); }
  }
  return reported ? { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens } : { inputTokens: null, outputTokens: null, totalTokens: null };
}

function measuredUsage(value, events) {
  if (value === undefined) return extractTokenUsage(events);
  if (!value || !['inputTokens', 'outputTokens', 'totalTokens'].every(key => Number.isSafeInteger(value[key]) && value[key] >= 0)
    || value.inputTokens + value.outputTokens !== value.totalTokens)
    throw new StudioObservabilityError('TRACE_USAGE_INVALID', 'Trace measured usage is invalid');
  return { inputTokens: value.inputTokens, outputTokens: value.outputTokens, totalTokens: value.totalTokens };
}

async function saveTrace(path, record) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    const handle = await open(temporary, 'wx', 0o600);
    try { await handle.writeFile(JSON.stringify(record, null, 2)); await handle.sync(); }
    finally { await handle.close(); }
    await rename(temporary, path);
  } finally { await rm(temporary, { force: true }); }
}

function normalizeTrace(record) {
  const duration = Date.parse(record.completedAt) - Date.parse(record.startedAt);
  const tokenUsage = measuredUsage(record.measuredTokenUsage, record.events || []);
  const spans = (record.spans || []).map(span => {
    const interval = Date.parse(span.endedAt) - Date.parse(span.startedAt);
    const durationMs = Number.isFinite(interval) && interval >= 0 ? interval : span.durationMs;
    const source = record.events?.[span.eventIndex];
    const hasBody = (record.executionLocation || 'local') === 'local' && Number.isInteger(span.eventIndex)
      && hasLocalTurnBody(source) && span.name === (source.event_type || source.type);
    return { ...span, ...(hasBody && { attributes: { ...span.attributes, text: source.payload.text } }),
      durationMs: Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : null };
  });
  const otlp = structuredClone(record.otlp);
  const otlpTraceId = createHash('sha256').update(String(record.traceId)).digest('hex').slice(0, 32);
  for (const resource of otlp?.resourceSpans || []) for (const scope of resource.scopeSpans || []) for (const span of scope.spans || []) { span.traceId = otlpTraceId; if (span.kind === 'INTERNAL') span.kind = 1; if (!span.parentSpanId) delete span.parentSpanId; }
  return { ...record, spans, otlp, durationMs: Number.isFinite(duration) ? Math.max(0, duration) : null, runId: record.runId || record.events?.find(event => event.run_id)?.run_id || record.traceId, tokenUsage, totalTokens: tokenUsage.totalTokens };
}

export function createStudioObservability({ storeDir, retentionDays = 30, maxTraces = 500 } = {}) {
  const retentionMs = Number.isFinite(Number(retentionDays)) && Number(retentionDays) > 0 ? Number(retentionDays) * 24 * 3600 * 1000 : 30 * 24 * 3600 * 1000;
  const traceLimit = Number.isInteger(maxTraces) && maxTraces > 0 ? maxTraces : 500;
  async function ensureDir() { await mkdir(storeDir, { recursive: true, mode: 0o700 }); }

  // Running turns are a read-only overlay. Never persist unfinished local turns
  // or expose their partial messages, model payloads or tool arguments.
  let readRunningLocalTraces = () => [];
  function setRunningLocalTraceReader(read) { readRunningLocalTraces = read; }
  function runningTraces() {
    const now = Date.now();
    return readRunningLocalTraces().map(turn => ({
      ...turn, agentName: turn.agentId, executionLocation: 'local', status: 'running',
      completedAt: null, durationMs: Math.max(0, now - Date.parse(turn.startedAt)),
      provenance: { localConversationUnavailable: true },
      spanCount: 0, spans: [], events: [], totalTokens: null, tokenUsage: extractTokenUsage([]),
    }));
  }

  // Write the identity before crossing the network boundary. syncTrace
  // atomically replaces this same file at turn/end and handles retention.
  async function checkpointCloudTurn({ traceId, sessionId, agentId, startedAt, provenance }) {
    await ensureDir();
    await saveTrace(join(storeDir, `${traceStorageId(traceId)}.json`), {
      traceId, sessionId, agentId, agentName: agentId, runId: provenance.cloudInvocationId,
      status: 'unconfirmed', executionLocation: 'cloud', startedAt, completedAt: null,
      spanCount: 0, spans: [], events: [], provenance,
    });
  }

  async function syncTrace({ traceId, sessionId, agentId, agentName, status, startedAt, completedAt, executionLocation = 'local', provenance, events = [], localCalls, measuredTokenUsage }) {
    await ensureDir();
    if (!Array.isArray(events) || events.length > MAX_TRACE_EVENTS || events.some(event => Buffer.byteLength(JSON.stringify(event), 'utf8') > MAX_TRACE_EVENT_BYTES)) throw new StudioObservabilityError('TRACE_TOO_LARGE', 'Trace 事件超过大小或数量上限');
    traceId = traceStorageId(traceId || `trace_${randomUUID().replace(/-/g, '')}`);
    if (executionLocation !== 'local' || provenance?.actualLocation === 'cloud') events = events.map(withoutLocalTurnBody);
    const spans = projectSpans(events, executionLocation === 'local' && ['none', 'local'].includes(provenance?.actualLocation) ? localCalls : undefined);
    const tokenUsage = measuredUsage(measuredTokenUsage, events);
    const record = {
      traceId,
      sessionId: String(sessionId || ''), agentId: String(agentId || ''), agentName: String(agentName || ''),
      executionLocation, ...(provenance ? { provenance } : {}),
      status: String(status || 'completed'), startedAt: String(startedAt || (events[0]?.at || new Date().toISOString())),
      completedAt: String(completedAt || (events[events.length - 1]?.at || new Date().toISOString())),
      tokenUsage, ...(measuredTokenUsage ? { measuredTokenUsage: tokenUsage } : {}), spanCount: spans.length, spans, events,
      otlp: { resourceSpans: [{ resource: { attributes: [{ key: 'agent.id', value: { stringValue: String(agentId || '') } }, { key: 'agent.name', value: { stringValue: String(agentName || '') } }] }, scopeSpans: [{ spans: spans.map(span => ({ traceId: traceId, spanId: span.spanId, parentSpanId: span.parentSpanId, name: span.name, kind: ['STEP', 'LLM', 'TOOL'].includes(span.kind) ? 'INTERNAL' : span.kind, startTimeUnixNano: String(new Date(span.startedAt).getTime() * 1e6), ...(span.endedAt && { endTimeUnixNano: String(new Date(span.endedAt).getTime() * 1e6) }), attributes: Object.entries(span.attributes).map(([key, value]) => ({ key, value: { stringValue: String(value) } })) })) }] }] },
    };
    await saveTrace(join(storeDir, `${record.traceId}.json`), record);
    await cleanup();
    return record;
  }

  async function cleanup() {
    let names;
    try { names = (await readdir(storeDir)).filter(item => item.endsWith('.json')); } catch { return; }
    const now = Date.now(), records = [];
    for (const name of names) {
      try {
        const value = JSON.parse(await readFile(join(storeDir, name), 'utf8'));
        const started = Date.parse(value.startedAt);
        if (!Number.isFinite(started) || now - started > retentionMs) { await unlink(join(storeDir, name)).catch(() => {}); continue; }
        records.push({ name, started });
      } catch { /* keep malformed files for diagnosis */ }
    }
    records.sort((a, b) => b.started - a.started);
    for (const item of records.slice(traceLimit)) await unlink(join(storeDir, item.name)).catch(() => {});
  }

  async function loadAll() {
    // Snapshot before I/O so a turn finishing during the read appears exactly
    // once, with the on-disk result taking precedence as soon as it exists.
    const records = new Map(runningTraces().map(record => [record.traceId, record]));
    let names;
    try { names = await readdir(storeDir); } catch { return [...records.values()]; }
    for (const name of names.filter(item => item.endsWith('.json')).sort()) {
      try {
        const record = normalizeTrace(JSON.parse(await readFile(join(storeDir, name), 'utf8')));
        records.set(record.traceId, record);
      } catch { /* skip */ }
    }
    return [...records.values()];
  }

  async function overview({ range = '24h', agentId, executionLocation } = {}) {
    const ms = parseRange(range);
    const cutoff = Date.now() - ms;
    const records = (await loadAll()).filter(record => new Date(record.startedAt).getTime() >= cutoff
      && matchesTraceScope(record, agentId, executionLocation));
    const bucketMs = ms <= 6 * 3600 * 1000 ? 15 * 60 * 1000 : 3600 * 1000;
    const buckets = {};
    for (const record of records) {
      const bucketStart = Math.floor(new Date(record.startedAt).getTime() / bucketMs) * bucketMs;
      const key = new Date(bucketStart).toISOString();
      if (!buckets[key]) buckets[key] = { startedAt: key, runs: 0, completed: 0, failed: 0 };
      buckets[key].runs++;
      if (record.status === 'completed' || record.status === 'succeeded') buckets[key].completed++;
      if (record.status === 'failed') buckets[key].failed++;
    }
    const agentMap = {};
    for (const record of records) { const key = record.agentId || 'unknown'; if (!agentMap[key]) agentMap[key] = { agentId: key, agentName: record.agentName || key, runs: 0 }; agentMap[key].runs++; }
    const settled = records.filter(record => record.status !== 'running');
    const completed = settled.filter(record => ['completed', 'succeeded'].includes(record.status)).length;
    const durations = settled.map(record => record.durationMs).filter(Number.isFinite).sort((a, b) => a - b);
    const usage = records.filter(record => Number.isFinite(record.totalTokens));
    return {
      total: records.length, totalRuns: records.length,
      successRate: settled.length ? completed / settled.length : null,
      failedRuns: records.filter(record => record.status === 'failed').length,
      avgDurationMs: durations.length ? durations.reduce((sum, value) => sum + value, 0) / durations.length : null,
      p95DurationMs: durations[Math.ceil(durations.length * 0.95) - 1] ?? null,
      totalTokens: usage.length ? usage.reduce((sum, record) => sum + record.totalTokens, 0) : null,
      inputTokens: usage.length ? usage.reduce((sum, record) => sum + record.tokenUsage.inputTokens, 0) : null,
      outputTokens: usage.length ? usage.reduce((sum, record) => sum + record.tokenUsage.outputTokens, 0) : null,
      buckets: Object.values(buckets).sort((a, b) => a.startedAt.localeCompare(b.startedAt)), agents: Object.values(agentMap),
    };
  }

  async function list({ range = '24h', agentId, sessionId, cloudSessionId, executionLocation, query, limit = 200, retained } = {}) {
    const ms = parseRange(range);
    const cutoff = Date.now() - ms;
    const records = (await loadAll()).filter(record => new Date(record.startedAt).getTime() >= cutoff
      && matchesTraceScope(record, agentId, executionLocation)
      && (!sessionId || record.sessionId === sessionId)
      && (!cloudSessionId || cloudTraceRunId(record, agentId, cloudSessionId))
      && (!query || `${record.agentName} ${record.agentId} ${record.traceId} ${record.runId} ${record.sessionId} ${record.status}`.toLowerCase().includes(String(query).toLowerCase())));
    records.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
    const scoped = agentId && ['local', 'cloud'].includes(executionLocation) && String(retained) === 'true' ? records : records.slice(0, Number(limit));
    return { items: scoped.map(record => ({ executionLocation: record.executionLocation || 'local', provenance: record.provenance, runId: record.runId, durationMs: record.durationMs, totalTokens: record.totalTokens, traceId: record.traceId, agentId: record.agentId, agentName: record.agentName, sessionId: record.sessionId, status: record.status, startedAt: record.startedAt, completedAt: record.completedAt, tokenUsage: record.tokenUsage, spanCount: record.spanCount })) };
  }

  async function get(traceId) {
    const running = runningTraces().find(record => record.traceId === traceId);
    try { return normalizeTrace(JSON.parse(await readFile(join(storeDir, `${traceStorageId(traceId)}.json`), 'utf8'))); }
    catch (error) { return error.code === 'ENOENT' ? running ?? null : null; }
  }

  async function getOtlp(traceId) {
    const trace = await get(traceId);
    return trace?.otlp || null;
  }

  return { setRunningLocalTraceReader, checkpointCloudTurn, syncTrace, overview, list, get, getOtlp };
}
