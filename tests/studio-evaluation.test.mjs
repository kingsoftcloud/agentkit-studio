import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStudioEvaluation } from '../src/studio-evaluation.mjs';

async function makeStore() { return mkdtemp(join(tmpdir(), 'agentkit-eval-')); }

async function waitForPublishedRun(evaluation, runId, { observe = () => {}, until = record => record?.completedAt && ['succeeded', 'partial', 'failed'].includes(record.status) } = {}) {
  const deadline = performance.now() + 5000;
  let record;
  while (performance.now() < deadline) {
    record = await evaluation.getRun(runId);
    observe(record);
    if (until(record)) return record;
    // Yield to the producer's asynchronous filesystem work. Read counts are
    // not a completion clock, especially with parallel CI workers.
    await new Promise(setImmediate);
  }
  assert.fail(`evaluation did not reach the expected published state (last status: ${record?.status || 'missing'})`);
}

test('evalset native and studio_suite formats parse with assertions', async () => {
  const store = await makeStore();
  const evaluation = createStudioEvaluation({ storeDir: store });
  try {
    const native = await evaluation.importEvalset({ content: '[{ "id": "c1", "input": "hello", "assertions": [{ "type": "response.contains", "value": "hi" }] }]', fileName: 'native.json' });
    assert.equal(native.sourceFormat, 'native');
    assert.equal(native.caseCount, 1);

    const studio = await evaluation.importEvalset({ content: 'apiVersion: schedule.ksadk.io/v1\nkind: EvalSet\nmetadata:\n  name: my-set\ncases:\n  - id: c1\n    input: test\n    assertions:\n      - type: response.contains\n        value: ok', fileName: 'my-set.yaml' });
    assert.equal(studio.sourceFormat, 'studio_suite/v0');
    assert.equal(studio.name, 'my-set');
    assert.equal(studio.cases[0].input, 'test');

    const listed = await evaluation.listEvalsets();
    assert.equal(listed.items.length, 2);
  } finally { await rm(store, { recursive: true, force: true }); }
});

test('evaluation without a runner records pending then honest failure', async () => {
  const store = await makeStore();
  const evaluation = createStudioEvaluation({ storeDir: store });
  try {
    const imported = await evaluation.importEvalset({ content: '[{ "id": "c1", "input": "hello", "assertions": [{ "type": "response.contains", "value": "hi" }] }]', fileName: 'native.json' });
    const run = await evaluation.createEvaluation({ evalsetId: imported.id, target: 'build_test', agentId: 'ar-1', config: {} });
    assert.equal(run.status, 'pending');
    for (let i = 0; i < 20; i++) { await new Promise(r => setTimeout(r, 25)); const current = await evaluation.getRun(run.id); if (current?.status === 'failed') break; }
    const done = await evaluation.getRun(run.id);
    assert.equal(done.status, 'failed');
    assert.equal(done.summary.skipped, 1);
    assert.match(done.caseResults[0].error, /run 合同/);
  } finally { await rm(store, { recursive: true, force: true }); }
});

test('evaluation with a runner executes cases and evaluates assertions', async () => {
  const store = await makeStore();
  const evaluation = createStudioEvaluation({ storeDir: store, runner: async ({ input }) => ({ output: 'hello world', toolCalls: [], tokenUsage: { inputTokens: 10, outputTokens: 5 }, latencyMs: 5 }) });
  try {
    const imported = await evaluation.importEvalset({ content: '[{ "id": "c1", "input": "hi", "assertions": [{ "type": "response.contains", "value": "hello" }, { "type": "runtime.maxOutputTokens", "value": 100 }] }]', fileName: 'native.json' });
    const run = await evaluation.createEvaluation({ evalsetId: imported.id, target: 'build_test', agentId: 'ar-1', config: {} });
    for (let i = 0; i < 40; i++) { await new Promise(r => setTimeout(r, 25)); const current = await evaluation.getRun(run.id); if (current?.status === 'succeeded') break; }
    const done = await evaluation.getRun(run.id);
    assert.equal(done.status, 'succeeded');
    assert.equal(done.summary.passed, 1);
    assert.equal(done.caseResults[0].assertions.length, 2);
    assert.equal(done.caseResults[0].assertions.every(item => item.passed), true);
  } finally { await rm(store, { recursive: true, force: true }); }
});

test('the Studio create contract resolves a frozen target before running and respects JSON Schema', async () => {
  const store = await makeStore(); const seen = [];
  const evaluation = createStudioEvaluation({ storeDir: store, resolveTarget: async id => ({ id, agentId: 'frozen-agent' }), runner: async request => { seen.push(request); return { output: '{"value":"wrong-type"}', toolCalls: [] }; } });
  try {
    const imported = await evaluation.importEvalset({ content: JSON.stringify([{ input: 'check', assertions: [{ type: 'response.jsonSchema', value: { type: 'object', properties: { value: { type: 'number' } }, required: ['value'] } }] }]), fileName: 'schema.json' });
    const run = await evaluation.createEvaluation({ evalsetFile: imported.id, target: { kind: 'studio_build', locator: 'build-frozen' } });
    const done = await waitForPublishedRun(evaluation, run.id);
    assert.equal(seen[0].agentId, 'frozen-agent'); assert.equal(seen[0].buildId, 'build-frozen');
    assert.equal(done.status, 'failed'); assert.equal(done.summary.failed, 1);
  } finally { await rm(store, { recursive: true, force: true }); }
});

test('case snapshots survive a replacement import and preserve the authored turns and measured values', async t => {
  const storeDir = await makeStore();
  t.after(() => rm(storeDir, { recursive: true, force: true }));
  const release = Promise.withResolvers(), inputs = [];
  const output = 'x'.repeat(3000);
  const evaluation = createStudioEvaluation({ storeDir, runner: async ({ input }) => {
    inputs.push(input);
    await release.promise;
    return { output, latencyMs: 0, tokenUsage: { outputTokens: 12 }, toolCalls: [{ name: 'search' }] };
  } });
  const original = { id: 'case', turns: [{ input: 'first', expectedOutput: 'first reference' },
    { input: 'second', expectedOutput: 'last reference' }], metadata: { task: 'demo' },
    assertions: [{ type: 'runtime.maxLatencyMs', value: 2 }, { type: 'runtime.maxOutputTokens', value: 20 },
      { type: 'tool.sequence', value: ['search'] }, 'x'] };
  const source = sample => JSON.stringify({ apiVersion: 'v0', metadata: { name: 'suite' }, cases: [sample] });
  await evaluation.importEvalset({ content: source(original) });
  const run = await evaluation.createEvaluation({ evalsetId: 'suite', target: 'build' });
  try {
    await evaluation.importEvalset({ content: source({ id: 'case', input: 'replacement', assertions: ['new'] }) });
  } finally { release.resolve(); }
  const record = await waitForPublishedRun(evaluation, run.id);
  const [item] = record.cases;
  assert.deepEqual(inputs, ['first\nsecond']);
  assert.equal(item.sample.source, 'run');
  assert.equal(item.sample.input, inputs[0]);
  assert.equal(item.sample.expectedOutput, 'last reference');
  assert.deepEqual(item.sample.raw, original);
  assert.deepEqual(item.assertions.map(a => a.measured), [0, 12, ['search'], undefined]);
  assert.equal(item.output, output);
  assert.equal(item.outputChars, 3000);
  assert.equal(item.outputTruncated, false);
  assert.equal((await evaluation.listRuns({ view: 'summary' })).items[0].cases, undefined);
});

test('legacy details label an unchanged current sample and reject replaced or ambiguous samples', async t => {
  const storeDir = await makeStore();
  t.after(() => rm(storeDir, { recursive: true, force: true }));
  const evaluation = createStudioEvaluation({ storeDir });
  const item = { id: 'case', input: 'old', assertions: ['ok'] };
  const set = await evaluation.importEvalset({ fileName: 'old.json', content: JSON.stringify([item]) });
  const path = join(storeDir, 'runs', 'legacy.json');
  const run = { id: 'legacy', evalsetId: set.id, createdAt: set.updatedAt, caseResults: [{ caseId: 'case', output: 'x'.repeat(2048),
    assertions: [{ type: 'response.contains', value: 'ok', required: true, passed: false }] }] };
  await writeFile(path, JSON.stringify(run));
  const detail = await evaluation.getRun('legacy');
  assert.equal(detail.cases[0].sample.source, 'current-evalset');
  assert.equal(detail.cases[0].sample.input, 'old');
  assert.equal(detail.cases[0].outputMayBeTruncated, true);
  const setPath = join(storeDir, 'evalsets', set.id + '.json');
  await writeFile(setPath, JSON.stringify({ ...set, updatedAt: new Date(Date.parse(run.createdAt) + 1).toISOString() }));
  assert.equal((await evaluation.getRun('legacy')).cases[0].sample, undefined);
  await writeFile(setPath, JSON.stringify({ ...set, cases: [...set.cases, ...set.cases] }));
  assert.equal((await evaluation.getRun('legacy')).cases[0].sample, undefined);
  await writeFile(setPath, JSON.stringify({ ...set, cases: [{ ...set.cases[0], assertions: [] }] }));
  assert.equal((await evaluation.getRun('legacy')).cases[0].sample, undefined);
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), run);
});

test('failed and skipped cases retain samples and available execution evidence', async t => {
  const storeDir = await makeStore();
  t.after(() => rm(storeDir, { recursive: true, force: true }));
  const ids = { sessionId: 'session', runId: 'turn', traceId: 'trace', turnStartSeq: 0 };
  const output = 'x'.repeat(32767) + '😀';
  const evaluation = createStudioEvaluation({ storeDir, runner: async ({ input }) => {
    if (input === 'error') throw Object.assign(new Error('runtime failed'), { evaluationTrace: { ...ids, internal: true } });
    return { ...ids, output };
  } });
  const runCases = async (samples, config) => {
    const set = await evaluation.importEvalset({ fileName: 'sample.json', content: JSON.stringify(samples) });
    const run = await evaluation.createEvaluation({ evalsetId: set.id, target: 'build', config });
    return (await waitForPublishedRun(evaluation, run.id)).cases;
  };
  const [scoring, skipped] = await runCases([{ input: 'scoring' }, { input: 'skipped' }], { failFast: true });
  assert.equal(scoring.status, 'failed');
  assert.equal(scoring.traceId, ids.traceId);
  assert.equal(scoring.turnStartSeq, 0);
  assert.equal(scoring.output, 'x'.repeat(32767));
  assert.equal(scoring.outputChars, 32769);
  assert.equal(scoring.outputTruncated, true);
  assert.equal(skipped.status, 'skipped');
  assert.equal(skipped.sample.input, 'skipped');
  const [failed] = await runCases([{ input: 'error' }], {});
  assert.equal(failed.runId, ids.runId);
  assert.equal(failed.traceId, ids.traceId);
  assert.equal(failed.internal, undefined);
  assert.equal(failed.output, undefined);
});

test('full case outputs round-trip by run, Agent and case index without inflating the run record', async t => {
  const storeDir = await makeStore();
  t.after(() => rm(storeDir, { recursive: true, force: true }));
  const outputs = ['a'.repeat(32767) + '😀\nFIRST_SUFFIX', 'b'.repeat(32768) + '\nSECOND_SUFFIX'];
  const evaluation = createStudioEvaluation({ storeDir, runner: async ({ input }) => ({ output: outputs[Number(input)] }) });
  const set = await evaluation.importEvalset({ fileName: 'large.json',
    content: JSON.stringify(['0', '1'].map(input => ({ id: 'repeated', input, assertions: ['SUFFIX'] }))) });
  const run = await evaluation.createEvaluation({ evalsetId: set.id, target: 'build', agentId: 'owner' });
  const done = await waitForPublishedRun(evaluation, run.id);
  assert.equal(done.status, 'succeeded');
  assert.ok(done.cases.every(item => item.outputTruncated && item.fullOutputAvailable));
  assert.equal(done.cases[0].output.length, 32767);
  assert.ok(!(await readFile(join(storeDir, 'runs', run.id + '.json'), 'utf8')).includes('SECOND_SUFFIX'));
  assert.ok(!JSON.stringify(await evaluation.listRuns({ view: 'summary' })).includes('FIRST_SUFFIX'));
  const reader = createStudioEvaluation({ storeDir });
  for (const [index, output] of outputs.entries()) {
    assert.deepEqual(await reader.getCaseOutput(run.id, index, 'owner'), { output });
    assert.deepEqual(await reader.getCaseOutput(run.id, index, 'owner'), { output });
  }
  for (const index of [-1, 0.5, '0', 2]) assert.equal(await reader.getCaseOutput(run.id, index, 'owner'), null);
  assert.equal(await reader.getCaseOutput(run.id, 0, 'elsewhere'), null);
  assert.equal(await reader.getCaseOutput('../other', 0, 'owner'), null);
  await writeFile(join(storeDir, 'runs', 'legacy.json'), JSON.stringify({ id: 'legacy', agentId: 'owner', caseResults: [{ output: 'x'.repeat(2048) }] }));
  assert.equal(await reader.getCaseOutput('legacy', 0, 'owner'), null);
  await writeFile(join(storeDir, 'outputs', run.id, '1.json'), JSON.stringify('incomplete'));
  assert.equal(await reader.getCaseOutput(run.id, 1, 'owner'), null);
});

test('a full-output write failure preserves the score and preview without advertising a readable file', async t => {
  const storeDir = await makeStore();
  t.after(() => rm(storeDir, { recursive: true, force: true }));
  await writeFile(join(storeDir, 'outputs'), 'prevent directory creation');
  const evaluation = createStudioEvaluation({ storeDir, runner: async () => ({ output: 'x'.repeat(40000) }) });
  const set = await evaluation.importEvalset({ fileName: 'io.json', content: JSON.stringify([{ input: 'input', assertions: ['x'] }]) });
  const run = await evaluation.createEvaluation({ evalsetId: set.id, target: 'build', agentId: 'owner' });
  const done = await waitForPublishedRun(evaluation, run.id);
  assert.equal(done.status, 'succeeded');
  assert.equal(done.cases[0].output.length, 32768);
  assert.equal(done.cases[0].fullOutputAvailable, false);
  assert.equal(await evaluation.getCaseOutput(run.id, 0, 'owner'), null);
});

test('polling a running evaluation never observes a partially written record', async () => {
  const store = await makeStore();
  const releaseRunner = Promise.withResolvers();
  const evaluation = createStudioEvaluation({ storeDir: store, runner: async () => { await releaseRunner.promise; return { output: 'ok'.repeat(1024), toolCalls: [] }; } });
  try {
    const imported = await evaluation.importEvalset({ content: JSON.stringify(Array.from({ length: 24 }, (_, i) => ({ id: `case-${i}`, input: 'check', assertions: [{ type: 'response.contains', value: 'ok' }] }))), fileName: 'poll.json' });
    const run = await evaluation.createEvaluation({ evalsetId: imported.id, target: 'build-poll', agentId: 'agent-poll' });
    await waitForPublishedRun(evaluation, run.id, { until: record => record?.status === 'running' });
    let missing = 0, startedReaders = 0;
    await Promise.all(Array.from({ length: 8 }, async () => {
      let firstRead = true;
      const done = await waitForPublishedRun(evaluation, run.id, { observe(record) {
        if (!record) missing++;
        if (firstRead) {
          firstRead = false;
          assert.equal(record?.status, 'running', 'every reader must observe the live run before completion is released');
          if (++startedReaders === 8) releaseRunner.resolve();
        }
      } });
      assert.equal(done.status, 'succeeded'); assert.equal(done.summary.passed, 24);
    }));
    assert.equal(missing, 0, 'a published run must remain readable while its status is updated');
  } finally { releaseRunner.resolve(); await rm(store, { recursive: true, force: true }); }
});

test('a scoped evaluation publishes case progress and a lightweight result for its Build owner', async t => {
  const store = await makeStore();
  const release = Promise.withResolvers();
  const builds = [{ id: 'build-a', agentId: 'agent-a' }, { id: 'build-b', agentId: 'agent-b' }];
  const evaluation = createStudioEvaluation({ storeDir: store,
    resolveTarget: async id => builds.find(build => build.id === id), listBuilds: async () => builds,
    runner: async ({ input }) => {
      if (input === 'second') await release.promise;
      return { output: input };
    },
  });
  t.after(async () => { release.resolve(); await rm(store, { recursive: true, force: true }); });
  const set = await evaluation.importEvalset({ fileName: 'progress.json',
    content: JSON.stringify(['first', 'second'].map(input => ({ input, assertions: ['first'] }))) });
  const args = { agentId: 'agent-a', evalsetId: set.id, target: { kind: 'studio_build', locator: 'build-a' } };
  await assert.rejects(evaluation.createEvaluation({ ...args, agentId: 'agent-b' }), { code: 'EVALUATION_TARGET_MISMATCH' });
  const run = await evaluation.createEvaluation(args);
  try {
    await waitForPublishedRun(evaluation, run.id, { until: record => record?.progress?.current === 1 });
    const query = { agentId: 'agent-a', view: 'summary' };
    const [active] = (await evaluation.listRuns(query)).items;
    assert.deepEqual(active.progress, { current: 1, total: 2 });
    assert.equal(active.status, 'running');
    assert.equal(active.cases, undefined);
    assert.deepEqual((await evaluation.listRuns({ ...query, agentId: 'agent-b' })).items, []);
  } finally { release.resolve(); }
  const done = await waitForPublishedRun(evaluation, run.id);
  assert.equal(done.status, 'partial');
  assert.equal(done.cases.length, 2);
  assert.equal(done.summary.passedCases, 1);
  // Before runs stored their own Agent ID, the local Build was the ownership record.
  const { agentId, ...legacy } = done;
  await writeFile(join(store, 'runs', run.id + '.json'), JSON.stringify(legacy));
  const listLegacy = agentId => evaluation.listRuns({ agentId, view: 'summary' });
  assert.equal((await listLegacy('agent-a')).items[0].id, run.id);
  assert.deepEqual((await listLegacy('agent-b')).items, []);
});

test('run pages scope totals before filtering and return stable lightweight rows from the full Agent history', async t => {
  const store = await makeStore();
  t.after(() => rm(store, { recursive: true, force: true }));
  const builds = [{ id: 'legacy-build', agentId: 'a' }];
  const evaluation = createStudioEvaluation({ storeDir: store, listBuilds: async () => builds });
  await evaluation.listRuns(); // Initialize the existing run store.
  const today = new Date().toISOString();
  const put = row => writeFile(join(store, 'runs', row.id + '.json'), JSON.stringify({
    createdAt: today, agentId: 'a', status: 'succeeded', evalsetId: 'set', target: { name: '火烈鸟' },
    caseResults: [{ output: 'SAMPLE_BODY' }], ...row,
  }));
  await Promise.all([
    put({ id: 'run-a', startedAt: '2010-01-01T00:00:00Z', createdAt: '2009-01-01T00:00:00Z' }),
    put({ id: 'run-b' }), put({ id: 'run-c' }), put({ id: 'run-d', status: 'RUNNING' }),
    put({ id: 'old', agentId: null, targetId: 'legacy-build', status: 'failed', evalsetId: 'archived' }),
    put({ id: 'other', agentId: 'b', status: 'pending' }), put({ id: 'unowned', agentId: null, targetId: 'missing' }),
  ]);
  const list = query => evaluation.listRuns({ agentId: 'a', page: '1', pageSize: '2', ...query });
  const first = await list({});
  assert.deepEqual(first.items.map(row => row.id), ['run-d', 'run-c']);
  assert.deepEqual(first.stats, { total: 5, thisWeek: 4, active: 1, failed: 1 });
  assert.deepEqual(first.statuses, ['failed', 'running', 'succeeded']);
  assert.equal(first.total, 5);
  assert.ok(!JSON.stringify(first).includes('SAMPLE_BODY'));
  const second = await list({ page: 2 });
  assert.deepEqual(second.items.map(row => row.id), ['run-b', 'old']);
  assert.equal(second.items[1].agentId, 'a');
  const last = await list({ page: 300 });
  assert.deepEqual(last.items.map(row => row.id), ['run-a']);
  assert.equal(last.page, 3);
  assert.equal(last.pageSize, 2);
  const oldest = await list({ order: 'asc', status: 'all', q: '火烈鸟' });
  assert.deepEqual(oldest.items.map(row => row.id), ['run-a', 'old']);
  const filtered = await list({ page: 42, q: '已完成', status: 'SuCcEeDeD' });
  assert.deepEqual(filtered.items.map(row => row.id), ['run-a']);
  assert.equal(filtered.total, 3);
  assert.deepEqual(filtered.stats, first.stats);
  const none = await list({ q: 'not-in-any-result' });
  assert.deepEqual([none.page, none.total, none.items], [1, 0, []]);
  assert.deepEqual(none.statuses, first.statuses);
  assert.deepEqual((await list({ evalsetId: 'archived' })).stats, first.stats);
  assert.deepEqual((await list({ q: 'rUn-D' })).items.map(row => row.id), ['run-d']);
  assert.deepEqual(Object.keys(await evaluation.listRuns({ agentId: 'a', view: 'summary' })), ['items']);

  // A new write or changed Build owner must invalidate previous page contents.
  await put({ id: 'run-d', status: 'failed' });
  await rm(join(store, 'runs', 'run-b.json'));
  builds[0].agentId = 'b';
  const updated = await list({ status: 'failed' });
  assert.deepEqual(updated.items.map(row => row.id), ['run-d']);
  assert.deepEqual(updated.stats, { total: 3, thisWeek: 2, active: 0, failed: 1 });
  await assert.rejects(evaluation.listRuns({ page: '1' }, AbortSignal.abort()), { name: 'AbortError' });
});

const dataset = input => JSON.stringify({ name: 'support', cases: [{ input, reference_output: input }] });

test('Agent libraries keep independent versions, reject stale mutations and copy a selected revision', async t => {
  const storeDir = await makeStore();
  t.after(() => rm(storeDir, { recursive: true, force: true }));
  const ev = createStudioEvaluation({ storeDir });
  const otherHost = createStudioEvaluation({ storeDir });
  const a = { agentId: 'A', evalsetId: 'support' }, b = { ...a, agentId: 'B' };
  const first = await ev.importEvalset({ ...a, content: dataset('alpha') });
  assert.equal(first.version, 1);
  assert.ok(first.revision);
  assert.deepEqual((await ev.listEvalsets(b)).items, []);
  assert.deepEqual((await ev.listEvalsets()).items, []);
  const second = await ev.importEvalset({ ...b, content: dataset('bravo') });
  assert.notEqual(second.revision, first.revision);
  await assert.rejects(ev.importEvalset({ ...a, content: dataset('new') }), {
    code: 'EVALSET_EXISTS', details: { id: 'support', name: 'support', version: 1, revision: first.revision },
  });
  const replace = host => host.importEvalset({ ...a, content: dataset('new'), expectedRevision: first.revision });
  const writes = await Promise.allSettled([replace(ev), replace(otherHost)]);
  assert.equal(writes.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(writes.find(r => r.status === 'rejected').reason.code, 'EVALSET_REVISION_CONFLICT');
  const [current] = (await otherHost.listEvalsets(a)).items;
  assert.equal(current.version, 2);
  assert.equal(current.cases, undefined);
  const detail = await otherHost.getEvalset(a);
  assert.equal(detail.cases[0].input, 'new');
  assert.deepEqual(detail.versions, [current, first]);
  assert.equal((await ev.getEvalset({ ...a, revision: first.revision })).cases[0].expectedOutput, 'alpha');
  await assert.rejects(ev.deleteEvalset({ ...a, expectedRevision: first.revision }), { code: 'EVALSET_REVISION_CONFLICT' });
  const copy = { sourceAgentId: 'A', targetAgentId: 'B', evalsetId: a.evalsetId, revision: first.revision };
  await assert.rejects(ev.copyEvalset(copy), { code: 'EVALSET_EXISTS' });
  const copied = await ev.copyEvalset({ ...copy, expectedRevision: second.revision });
  assert.equal(copied.agentId, 'B');
  assert.equal(copied.version, 2);
  assert.notEqual(copied.revision, first.revision);
  assert.equal((await ev.getEvalset({ ...b, revision: second.revision })).cases[0].input, 'bravo');
  await ev.deleteEvalset({ ...a, expectedRevision: current.revision });
  assert.deepEqual((await ev.listEvalsets(a)).items, []);
  await assert.rejects(ev.getEvalset({ ...a, revision: first.revision }), { code: 'EVALSET_NOT_FOUND' });
  assert.equal((await ev.getEvalset(b)).cases[0].input, 'alpha');
  const recreated = await ev.importEvalset({ ...a, content: dataset('new') });
  assert.notEqual(recreated.revision, current.revision);
  await assert.rejects(ev.deleteEvalset({ ...a, expectedRevision: current.revision }), { code: 'EVALSET_REVISION_CONFLICT' });
});

test('Agent libraries never expose standalone sets and historical reports keep their own samples', async t => {
  const storeDir = await makeStore();
  t.after(() => rm(storeDir, { recursive: true, force: true }));
  await mkdir(join(storeDir, 'evalsets'), { mode: 0o755 });
  const ev = createStudioEvaluation({ storeDir });
  const file = await ev.importEvalset({ content: dataset('original') });
  file.cases[0].expectedOutput = null; // File from before reference_output was recognized.
  delete file.cases[0].assertions;
  const path = join(storeDir, 'evalsets', file.id + '.json');
  await writeFile(path, JSON.stringify(file));
  const report = join(storeDir, 'runs', 'legacy.json');
  const run = { id: 'legacy', evalsetId: file.id, status: 'failed', caseResults: [
    { caseId: 'case-1', status: 'failed', sample: { ...file.cases[0], source: 'run' } },
  ] };
  await writeFile(report, JSON.stringify(run));
  const scope = { agentId: 'A', evalsetId: file.id };
  assert.deepEqual((await ev.listEvalsets(scope)).items, []);
  await assert.rejects(ev.getEvalset(scope), { code: 'EVALSET_NOT_FOUND' });
  await ev.importEvalset({ agentId: 'A', content: dataset('replacement') });
  assert.equal(await readFile(path, 'utf8'), JSON.stringify(file));
  const oldReport = await ev.getRun('legacy');
  assert.equal(oldReport.cases[0].sample.expectedOutput, 'original');
  assert.equal(oldReport.status, 'failed');
  assert.equal(await readFile(report, 'utf8'), JSON.stringify(run));
});

test('runs bind the selected version and preserve its samples through replacement and deletion', async t => {
  const storeDir = await makeStore();
  t.after(() => rm(storeDir, { recursive: true, force: true }));
  const release = Promise.withResolvers();
  const ev = createStudioEvaluation({ storeDir, runner: async ({ input }) => {
    await release.promise;
    return { output: input };
  } });
  const a = { agentId: 'A', evalsetId: 'support' };
  await ev.importEvalset({ content: dataset('legacy') });
  const old = await ev.importEvalset({ ...a, content: dataset('v1') });
  const latest = await ev.importEvalset({ ...a, content: dataset('v2'), expectedRevision: old.revision });
  const args = { ...a, target: 'target', evalsetRevision: old.revision, config: { evaluators: ['reference_match@v1'] } };
  await ev.importEvalset({ ...a, agentId: 'B', content: dataset('unrelated') });
  await assert.rejects(ev.createEvaluation({ ...args, agentId: 'B' }), { code: 'EVALSET_REVISION_CONFLICT' });
  const run = await ev.createEvaluation(args);
  try {
    await ev.deleteEvalset({ ...a, expectedRevision: latest.revision });
  } finally { release.resolve(); }
  const done = await waitForPublishedRun(ev, run.id);
  assert.equal(done.status, 'succeeded');
  assert.equal(done.evalset.version, 1);
  assert.equal(done.evalsetRevision, old.revision);
  assert.equal(done.cases[0].sample.input, 'v1');
  assert.equal(done.cases[0].sample.expectedOutput, 'v1');
  assert.equal((await ev.listRuns({ agentId: 'A', view: 'summary' })).items[0].evalsetVersion, 1);
  await assert.rejects(ev.createEvaluation(args), { code: 'EVALSET_NOT_FOUND' });
});

test('scoped evalsets validate identifiers, confirmation and references in studio_suite documents', async t => {
  const storeDir = await makeStore();
  t.after(() => rm(storeDir, { recursive: true, force: true }));
  const ev = createStudioEvaluation({ storeDir });
  const content = JSON.stringify({ kind: 'EvalSet', metadata: { name: 'suite' }, cases: [
    { input: 'first', expectedOutput: 'answer' }, { turns: [{ input: 'second', expected_output: false }] },
    { input: 'third', reference_output: 0 }, { turns: [{ input: 'last', expectedOutput: 'last' }], expectedOutput: 'ignore' },
  ] });
  const a = { agentId: 'A', evalsetId: 'suite' };
  const saved = await ev.importEvalset({ ...a, content });
  assert.deepEqual((await ev.getEvalset(a)).cases.map(c => c.expectedOutput), ['answer', false, 0, 'last']);
  await assert.rejects(ev.deleteEvalset(a), { code: 'EVALSET_REVISION_CONFLICT' });
  await assert.rejects(ev.importEvalset({ agentId: '../B', content }), { code: 'INVALID_AGENT_ID' });
  await assert.rejects(ev.getEvalset({ agentId: 'A', evalsetId: '../suite' }), { code: 'EVALSET_ID_INVALID' });
  await assert.rejects(ev.copyEvalset({ sourceAgentId: 'A', targetAgentId: 'A', evalsetId: 'suite', revision: saved.revision }));
  await assert.rejects(ev.copyEvalset({ sourceAgentId: 'A', targetAgentId: 'B', evalsetId: 'suite' }));
  assert.equal((await ev.getEvalset(a)).revision, saved.revision);
});

test('a symlink in the evalset path cannot redirect Agent storage', async t => {
  const storeDir = await makeStore();
  t.after(() => rm(storeDir, { recursive: true, force: true }));
  const outside = join(storeDir, 'elsewhere');
  await mkdir(outside);
  const link = join(storeDir, 'evalsets');
  await symlink(outside, link, 'junction');
  for (const path of [storeDir, link]) {
    const ev = createStudioEvaluation({ storeDir: path });
    await assert.rejects(ev.importEvalset({ agentId: 'A', content: dataset('private') }), { code: 'background_state_symlink' });
  }
  assert.deepEqual(await readdir(outside), []);
});
