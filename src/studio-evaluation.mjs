/** Local evaluation framework for the Studio plugin Node host.
 *
 * Port of the legacy Studio evaluation stack: evalset parsing (native +
 * studio_suite/v0), local storage under ~/.agentkit/studio/evaluations,
 * run records with case results, and a pluggable case runner. Execution
 * against a built Agent needs a run contract (harness provider or a cloud
 * RunAgent Action); until then runs are recorded as pending and the runner
 * reports the gap.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, stat, writeFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import YAML from 'yaml';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import { pageEvaluationRuns } from './evaluation-run-list.mjs';
const jsonSchema = new AjvJsonSchemaValidator();

export class EvaluationError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'EvaluationError';
    this.code = code;
    this.details = details;
  }
}

const ASSERTION_TYPES = new Set([
  'response.contains', 'response.equals', 'response.notContains', 'response.jsonSchema',
  'response.startsWith', 'response.endsWith', 'response.matches',
  'runtime.maxLatencyMs', 'runtime.maxInputTokens', 'runtime.maxOutputTokens',
  'tool.called', 'tool.notCalled', 'tool.sequence',
]);
const STORAGE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const MAX_EVALSET_BYTES = 4 * 1024 * 1024;
const MAX_EVALSET_CASES = 1000;
const MAX_CASE_INPUT_CHARS = 1_000_000;
const MAX_CASE_OUTPUT_CHARS = 32_768;
const LEGACY_OUTPUT_LIMIT = 2048;

function storageId(value, code, label) {
  const id = String(value || '').trim();
  if (!STORAGE_ID_RE.test(id)) throw new EvaluationError(code, `${label} 标识无效`);
  return id;
}

function parseEvalsetSource(raw, fileName = '') {
  let value;
  const text = String(raw || '');
  if (Buffer.byteLength(text, 'utf8') > MAX_EVALSET_BYTES) throw new EvaluationError('EVALSET_TOO_LARGE', '评测集超过 4 MiB 大小上限');
  if (text.trim().startsWith('{') || text.trim().startsWith('[')) {
    try { value = JSON.parse(text); } catch { throw new EvaluationError('EVALSET_PARSE_FAILED', '评测集 JSON 解析失败'); }
  } else {
    try { value = YAML.parse(text); } catch { throw new EvaluationError('EVALSET_PARSE_FAILED', '评测集 YAML 解析失败'); }
  }
  if (!value || typeof value !== 'object') throw new EvaluationError('EVALSET_FORMAT_INVALID', '评测集根节点必须是对象');
  if (value.apiVersion || value.api_version || value.kind) {
    const cases = Array.isArray(value.cases) ? value.cases : [];
    return { evalsetId: String(value.metadata?.name || value.metadata?.id || fileName || `evalset-${randomUUID().slice(0, 8)}`), name: String(value.metadata?.name || value.metadata?.title || fileName || '未命名评测集'), description: String(value.metadata?.description || ''), sourceFormat: 'studio_suite/v0', cases: cases.map(normalizeStudioCase) };
  }
  if (Array.isArray(value)) return { evalsetId: fileName || `evalset-${randomUUID().slice(0, 8)}`, name: fileName || '未命名评测集', description: '', sourceFormat: 'native', cases: value.map(normalizeNativeCase) };
  if (Array.isArray(value.cases)) return { evalsetId: String(value.name || value.id || fileName || `evalset-${randomUUID().slice(0, 8)}`), name: String(value.name || value.title || fileName || '未命名评测集'), description: String(value.description || ''), sourceFormat: 'native', cases: value.cases.map(normalizeNativeCase) };
  throw new EvaluationError('EVALSET_FORMAT_INVALID', '无法识别的评测集格式', { hints: ['native: [{ id, input, assertions }]', 'studio_suite/v0: { apiVersion, metadata, cases }'] });
}

function normalizeNativeCase(raw, index) {
  const item = raw || {};
  const id = String(item.id || `case-${index + 1}`);
  const input = String(item.input || item.prompt || '');
  if (!input) throw new EvaluationError('EVALSET_CASE_INVALID', `用例 ${id} 缺少 input`, { caseId: id });
  if (input.length > MAX_CASE_INPUT_CHARS) throw new EvaluationError('EVALSET_CASE_TOO_LARGE', `用例 ${id} 的 input 过大`, { caseId: id });
  return { id, input, expectedOutput: item.expectedOutput ?? item.expected_output ?? null, assertions: normalizeAssertions(item.assertions || []), metadata: item.metadata || {}, raw: item };
}

function normalizeStudioCase(raw, index) {
  const item = raw || {};
  const id = String(item.id || `case-${index + 1}`);
  const turns = Array.isArray(item.turns) ? item.turns : [{ input: String(item.input || '') }];
  const input = turns.map(turn => String(turn.input || turn?.input || '')).join('\n') || String(item.input || '');
  if (!input) throw new EvaluationError('EVALSET_CASE_INVALID', `用例 ${id} 缺少 input`, { caseId: id });
  if (input.length > MAX_CASE_INPUT_CHARS) throw new EvaluationError('EVALSET_CASE_TOO_LARGE', `用例 ${id} 的 input 过大`, { caseId: id });
  return { id, input, expectedOutput: turns[turns.length - 1]?.expectedOutput || turns[turns.length - 1]?.expected_output || null, assertions: normalizeAssertions(item.assertions || []), metadata: item.metadata || {}, raw: item };
}

function normalizeAssertions(raw) {
  const items = Array.isArray(raw) ? raw : [];
  return items.map((item, index) => {
    if (typeof item === 'string') return { type: 'response.contains', value: item, required: true };
    const type = String(item.type || item.assertion || '');
    if (!ASSERTION_TYPES.has(type)) throw new EvaluationError('EVALSET_ASSERTION_INVALID', `不支持的断言类型 ${type}`, { type, index });
    return { type, value: item.value, required: item.required !== false };
  });
}

function evaluateAssertion(assertion, result) {
  const { type, value, required } = assertion;
  const output = String(result.output || '');
  const toolCalls = Array.isArray(result.toolCalls) ? result.toolCalls : [];
  if (type === 'response.contains') return output.includes(String(value));
  if (type === 'response.notContains') return !output.includes(String(value));
  if (type === 'response.equals') return output.trim() === String(value).trim();
  if (type === 'response.startsWith') return output.startsWith(String(value));
  if (type === 'response.endsWith') return output.endsWith(String(value));
  if (type === 'response.matches') { try { return new RegExp(String(value)).test(output); } catch { return false; } }
  if (type === 'response.jsonSchema') { try { const data = JSON.parse(output); return value === true ? true : value === false ? false : jsonSchema.getValidator(value)(data).valid; } catch { return false; } }
  if (type === 'runtime.maxLatencyMs') return Number.isFinite(result.latencyMs) && result.latencyMs <= Number(value);
  if (type === 'runtime.maxInputTokens') return Number.isFinite(result.tokenUsage?.inputTokens) && result.tokenUsage.inputTokens <= Number(value);
  if (type === 'runtime.maxOutputTokens') return Number.isFinite(result.tokenUsage?.outputTokens) && result.tokenUsage.outputTokens <= Number(value);
  if (type === 'tool.called') return toolCalls.some(call => String(call.name || call) === String(value));
  if (type === 'tool.notCalled') return !toolCalls.some(call => String(call.name || call) === String(value));
  if (type === 'tool.sequence') { const names = toolCalls.map(call => String(call.name || call)); return JSON.stringify(names) === JSON.stringify(value); }
  return required ? false : true;
}

function caseSample(item, sourceFormat, source) {
  const { input, expectedOutput, assertions, metadata, raw } = item;
  return { source, sourceFormat, input, expectedOutput, assertions, metadata, ...(raw !== undefined && { raw }) };
}

function executionIds(result) {
  if (!result) return {};
  const ids = {};
  for (const key of ['sessionId', 'runId', 'traceId', 'turnStartSeq']) {
    if (result[key] !== undefined) ids[key] = result[key];
  }
  return ids;
}

function observedOutput(result) {
  const text = String(result.output || '');
  let end = MAX_CASE_OUTPUT_CHARS;
  if (text.length > end && /[\uD800-\uDBFF]/u.test(text[end - 1])) end--;
  return { output: text.slice(0, end), outputChars: text.length, outputTruncated: text.length > end,
    toolCalls: result.toolCalls || [], tokenUsage: result.tokenUsage || {} };
}

function assertionMeasurement(type, result) {
  if (type.startsWith('tool.')) return Array.isArray(result.toolCalls) ? result.toolCalls.map(call => String(call?.name || call)) : [];
  const values = { 'runtime.maxLatencyMs': result.latencyMs, 'runtime.maxInputTokens': result.tokenUsage?.inputTokens,
    'runtime.maxOutputTokens': result.tokenUsage?.outputTokens };
  return Number.isFinite(values[type]) ? values[type] : undefined;
}

function matchesLegacyAssertions(sample, result, evaluators) {
  const authored = [...(sample.assertions || [])];
  if (evaluators?.includes('reference_match@v1') && sample.expectedOutput != null) {
    authored.push({ type: 'response.equals', required: true,
      value: typeof sample.expectedOutput === 'string' ? sample.expectedOutput : JSON.stringify(sample.expectedOutput) });
  }
  let next = 0;
  return (result.assertions || []).every(scored => {
    while (next < authored.length) {
      const rule = authored[next++];
      if (rule.type === scored.type && (rule.required !== false) === (scored.required !== false) && isDeepStrictEqual(rule.value, scored.value)) return true;
    }
    return false;
  });
}

function publicRun(record, currentSet) {
  // Old runs predate snapshots. A replacement import must never appear as the original sample.
  const byId = new Map();
  if (currentSet && Date.parse(currentSet.updatedAt) <= Date.parse(record.createdAt)) {
    for (const item of currentSet.cases) byId.set(item.id, byId.has(item.id) ? null : item);
  }
  const cases = (record.caseResults || record.cases || []).map(item => {
    const id = item.caseId || item.id, current = byId.get(id);
    return { ...item, id, name: item.caseId || item.name, durationMs: item.durationMs ?? item.latencyMs,
      ...(!item.sample && current && matchesLegacyAssertions(current, item, record.config?.evaluators)
        && { sample: caseSample(current, currentSet.sourceFormat, 'current-evalset') }),
      ...(item.outputChars === undefined && item.output?.length === LEGACY_OUTPUT_LIMIT && { outputMayBeTruncated: true }) };
  });
  const assertions = cases.flatMap(item => (item.assertions || []).map(assertion => ({ ...assertion, name: `${item.caseId || item.id} · ${assertion.type}`, caseId: item.caseId || item.id })));
  return { ...record, ...runMetrics(record), cases, assertions, trace: cases.map(item => ({ caseId: item.caseId, sessionId: item.sessionId, runId: item.runId, toolCalls: item.toolCalls || [] })) };
}

function runMetrics(record) {
  const summary = record.summary || {};
  const duration = record.completedAt ? Date.parse(record.completedAt) - Date.parse(record.createdAt) : null;
  return { durationMs: Number.isFinite(duration) ? Math.max(0, duration) : null, summary: {
    ...summary, totalCases: summary.totalCases ?? summary.total, passedCases: summary.passedCases ?? summary.passed,
    failedCases: summary.failedCases ?? summary.failed,
  } };
}

function runSummary(run) {
  const { id, agentId, target, targetId, evalset, evalsetId, evalsetName, status, startedAt, createdAt, completedAt, progress, score } = run;
  return { id: id || run.runId, agentId, target, targetId, evalset, evalsetId, evalsetName,
    status, startedAt, createdAt, completedAt, progress, score, ...runMetrics(run) };
}

export function createStudioEvaluation({ storeDir, runner, resolveTarget, listBuilds } = {}) {
  const evalsetsDir = join(storeDir, 'evalsets');
  const runsDir = join(storeDir, 'runs');
  const targetsDir = join(storeDir, 'targets');
  const summaryCache = new Map();

  const caseOutputFile = (runId, caseIndex) => join(storeDir, 'outputs', runId, caseIndex + '.json');

  async function publish(path, record) {
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(record, null, 2), { mode: 0o600, flag: 'wx' });
      await rename(temporary, path);
    } finally { await rm(temporary, { force: true }); }
  }

  async function ensureDirs() {
    await Promise.all([mkdir(evalsetsDir, { recursive: true, mode: 0o700 }), mkdir(runsDir, { recursive: true, mode: 0o700 }), mkdir(targetsDir, { recursive: true, mode: 0o700 })]);
  }

  async function importEvalset({ content, fileName }) {
    await ensureDirs();
    const parsed = parseEvalsetSource(content, fileName);
    const id = storageId(parsed.evalsetId, 'EVALSET_ID_INVALID', '评测集');
    if (parsed.cases.length > MAX_EVALSET_CASES) throw new EvaluationError('EVALSET_TOO_LARGE', `评测集最多支持 ${MAX_EVALSET_CASES} 个用例`);
    const record = { ...parsed, id, caseCount: parsed.cases.length, updatedAt: new Date().toISOString(), createdAt: new Date().toISOString() };
    await publish(join(evalsetsDir, `${id}.json`), record);
    return record;
  }

  async function listEvalsets() {
    await ensureDirs();
    let names;
    try { names = await readdir(evalsetsDir); } catch { return { items: [] }; }
    const items = [];
    for (const name of names.filter(item => item.endsWith('.json')).sort()) {
      try { items.push(JSON.parse(await readFile(join(evalsetsDir, name), 'utf8'))); } catch { /* skip corrupt */ }
    }
    return { items };
  }

  async function readEvalset(id) {
    if (!id || !STORAGE_ID_RE.test(id)) return null;
    try {
      const value = JSON.parse(await readFile(join(evalsetsDir, `${id}.json`), 'utf8'));
      return value?.id === id && Array.isArray(value.cases) ? value : null;
    } catch { return null; }
  }

  async function listTargets({ builds = [] } = {}) {
    // Targets are local Builds; the page shows them as evaluable targets.
    return { items: builds.map(build => ({ id: build.id, name: build.name || build.id, kind: 'studio_build', agentId: build.agentId, status: 'ready' })) };
  }

  async function readListSummary(file, name, signal) {
    // Run files are replaced atomically by Studio and can also change outside this Host.
    const info = await stat(file);
    const version = [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join(':');
    const cached = summaryCache.get(name);
    if (cached?.version === version) return cached.summary;
    const record = JSON.parse(await readFile(file, { encoding: 'utf8', signal }));
    const summary = record && runSummary(record);
    summaryCache.set(name, { version, summary });
    return summary;
  }

  async function listRuns(query = {}, signal) {
    const { agentId, evalsetId, status, view } = query;
    const paged = query.page != null, summaries = paged || view === 'summary';
    signal?.throwIfAborted();
    await ensureDirs();
    let names;
    try { names = await readdir(runsDir); } catch { names = []; }
    const files = new Set(names.filter(name => name.endsWith('.json')));
    for (const name of summaryCache.keys()) if (!files.has(name)) summaryCache.delete(name);
    const items = [];
    let legacyTargets;
    for (const name of paged ? files : [...files].sort().reverse()) {
      signal?.throwIfAborted();
      const file = join(runsDir, name);
      let run;
      try { run = summaries ? await readListSummary(file, name, signal) : JSON.parse(await readFile(file, { encoding: 'utf8', signal })); } catch { continue; }
      if (!run || (!paged && ((evalsetId && run.evalsetId !== evalsetId) || (status && run.status !== status)))) continue;
      if (agentId && !run.agentId && listBuilds) {
        legacyTargets ??= new Map((await listBuilds()).map(build => [build.id, build.agentId]));
        run = { ...run, agentId: legacyTargets.get(run.targetId || run.target?.id) };
      }
      if (agentId && agentId !== run.agentId) continue;
      items.push(summaries ? run : publicRun(run));
    }
    signal?.throwIfAborted();
    if (!summaries) return { items };
    return structuredClone(paged ? pageEvaluationRuns(items, query) : { items });
  }

  async function readRun(runId) {
    try { return JSON.parse(await readFile(join(runsDir, `${storageId(runId, 'EVALUATION_ID_INVALID', '评测运行')}.json`), 'utf8')); } catch { return null; }
  }

  async function getRun(runId) {
    const run = await readRun(runId);
    if (!run) return null;
    const needsSample = (run.caseResults || run.cases || []).some(item => !item.sample);
    const currentSet = needsSample ? await readEvalset(run.evalsetId) : null;
    return publicRun(run, currentSet);
  }

  async function saveCaseOutput(runId, index, text) {
    const file = caseOutputFile(runId, index);
    try {
      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      await publish(file, text);
      return true;
    } catch (error) {
      console.warn('[studio-evaluation] full output unavailable:', error?.code || 'WRITE_FAILED');
      return false;
    }
  }

  async function getCaseOutput(runId, caseIndex, agentId) {
    if (typeof agentId !== 'string' || !agentId || !Number.isSafeInteger(caseIndex) || caseIndex < 0) return null;
    const run = await readRun(runId);
    if (!run || run.id !== runId || run.agentId !== agentId) return null;
    const item = run.caseResults?.[caseIndex];
    if (item?.fullOutputAvailable !== true) return null;
    try {
      const output = JSON.parse(await readFile(caseOutputFile(run.id, caseIndex), 'utf8'));
      return typeof output === 'string' && output.length === item.outputChars && output.startsWith(item.output) ? { output } : null;
    } catch { return null; }
  }

  async function createEvaluation({ evalsetId, evalsetFile, target, agentId, config = {} }) {
    evalsetId ||= evalsetFile;
    if (typeof target === 'object' && target?.kind !== 'studio_build') throw new EvaluationError('EVALUATION_TARGET_UNSUPPORTED', '当前评测执行支持 Studio Build；A2A 和本地源码尚未接入运行合同');
    const targetId = typeof target === 'object' ? String(target.locator || '') : String(target || '');
    const resolved = resolveTarget ? await resolveTarget(targetId) : null;
    if (agentId && resolved?.agentId && agentId !== resolved.agentId)
      throw new EvaluationError('EVALUATION_TARGET_MISMATCH', '所选 Build 不属于当前 Agent');
    agentId = resolved?.agentId || agentId;
    await ensureDirs();
    const evalset = await readEvalset(evalsetId);
    if (!evalset) throw new EvaluationError('EVALSET_NOT_FOUND', '评测集不存在', { evalsetId });
    const runId = `eval_${randomUUID().replace(/-/g, '')}`;
    const run = {
      id: runId, evalsetId, evalsetName: evalset.name, evalset: { id: evalsetId, name: evalset.name }, target: { id: targetId, name: resolved?.name || targetId, kind: 'studio_build' }, targetId, agentId,
      status: 'pending', createdAt: new Date().toISOString(), completedAt: null,
      config: { timeoutSeconds: Number(config.timeoutSeconds || 120), failFast: Boolean(config.failFast), evaluators: Array.isArray(config.evaluators) ? config.evaluators : [] },
      caseResults: [], summary: { total: evalset.cases.length, passed: 0, failed: 0, skipped: 0 },
    };
    await publish(join(runsDir, `${runId}.json`), run);

    // Execute asynchronously if a runner is configured; otherwise record the
    // honest gap so the page shows a pending run, not a hidden failure.
    if (typeof runner === 'function') {
      const pending = structuredClone(run);
      setImmediate(() => void executeRun(pending, evalset, agentId));
    } else {
      const updated = { ...run, status: 'failed', completedAt: new Date().toISOString(), caseResults: evalset.cases.map(caseItem => ({ caseId: caseItem.id,
        sample: caseSample(caseItem, evalset.sourceFormat, 'run'), status: 'skipped', error: '评测执行需要 run 合同（harness provider 或云端 RunAgent Action）' })) };
      updated.summary.skipped = evalset.cases.length;
      await publish(join(runsDir, `${runId}.json`), updated);
    }
    return run;
  }

  async function executeRun(pending, evalset, agentId) {
    const run = { ...pending, status: 'running' };
    const runId = run.id;
    await publish(join(runsDir, `${runId}.json`), run);
    const caseResults = [];
    let nextProgressWrite = 0;
    for (const caseItem of evalset.cases) {
      const started = Date.now();
      const evidence = { caseId: caseItem.id, sample: caseSample(caseItem, evalset.sourceFormat, 'run') };
      let result;
      try {
        result = await runner({ input: caseItem.input, agentId, buildId: run.targetId, timeoutSeconds: run.config.timeoutSeconds });
        Object.assign(evidence, executionIds(result), observedOutput(result));
        const selectedEvaluators = run.config.evaluators;
        const enabledAssertions = caseItem.assertions.filter(assertion => !selectedEvaluators.length || selectedEvaluators.includes(assertion.type.startsWith('runtime.') ? 'runtime_budget@v1' : assertion.type.startsWith('tool.') ? 'tool_trajectory@v1' : 'response_contract@v1'));
        if (selectedEvaluators.includes('reference_match@v1')) {
          if (caseItem.expectedOutput === null) throw new EvaluationError('EVALUATION_REFERENCE_MISSING', '参考答案匹配需要 expectedOutput');
          enabledAssertions.push({ type: 'response.equals', value: typeof caseItem.expectedOutput === 'string' ? caseItem.expectedOutput : JSON.stringify(caseItem.expectedOutput), required: true });
        }
        if (!enabledAssertions.length) throw new EvaluationError('EVALUATION_ASSERTIONS_MISSING', '该用例未提供所选评估器的断言');
        const assertions = enabledAssertions.map(assertion => ({ type: assertion.type, value: assertion.value, required: assertion.required,
          passed: evaluateAssertion(assertion, result), measured: assertionMeasurement(assertion.type, result), message: '' }));
        const passed = assertions.every(item => item.required === false || item.passed);
        caseResults.push({ ...evidence, status: passed ? 'passed' : 'failed', durationMs: Date.now() - started, latencyMs: Date.now() - started, assertions });
      } catch (error) {
        caseResults.push({ ...(!result && executionIds(error?.evaluationTrace)), ...evidence, status: 'failed', error: String(error?.message || error).slice(0, 400), durationMs: Date.now() - started, latencyMs: Date.now() - started });
      }
      if (evidence.outputTruncated && run.agentId) {
        const index = caseResults.length - 1;
        caseResults[index].fullOutputAvailable = await saveCaseOutput(runId, index, String(result.output || ''));
      }
      if (run.config.failFast && caseResults.at(-1).status === 'failed') {
        for (const remaining of evalset.cases.slice(caseResults.length)) caseResults.push({ caseId: remaining.id,
          sample: caseSample(remaining, evalset.sourceFormat, 'run'), status: 'skipped', error: 'fail-fast 中止' });
        break;
      }
      // Publish progress between slow cases without rewriting large case outputs on each poll.
      if (caseResults.length < evalset.cases.length && Date.now() >= nextProgressWrite) {
        await publish(join(runsDir, `${runId}.json`), { ...run, progress: { current: caseResults.length, total: evalset.cases.length } });
        nextProgressWrite = Date.now() + 1000;
      }
    }
    const completed = { ...run, status: caseResults.every(item => item.status === 'passed') ? 'succeeded' : (caseResults.some(item => item.status === 'passed') ? 'partial' : 'failed'), completedAt: new Date().toISOString(), caseResults, summary: { total: evalset.cases.length, passed: caseResults.filter(item => item.status === 'passed').length, failed: caseResults.filter(item => item.status === 'failed').length, skipped: caseResults.filter(item => item.status === 'skipped').length } };
    await publish(join(runsDir, `${runId}.json`), completed);
  }

  return { importEvalset, listEvalsets, listTargets, listRuns, getRun, getCaseOutput, createEvaluation };
}
