import { createLocalTraceConversation } from './local-trace-conversation.mjs';
import { createLocalTraceFacts } from './local-trace-facts.mjs';

const rules = {
  'response.equals': '回复与目标文本相等（忽略首尾空白）', 'response.contains': '回复包含目标文本',
  'response.notContains': '回复不含目标文本', 'response.startsWith': '回复以目标文本开头',
  'response.endsWith': '回复以目标文本结尾', 'response.matches': '回复匹配正则表达式',
  'response.jsonSchema': '回复符合 JSON Schema', 'runtime.maxLatencyMs': '响应延迟不超过阈值（ms）',
  'runtime.maxInputTokens': '输入 Token 数不超过阈值', 'runtime.maxOutputTokens': '输出 Token 数不超过阈值',
  'tool.called': '调用了指定工具', 'tool.notCalled': '未调用指定工具', 'tool.sequence': '工具调用顺序一致',
};
const statuses = { passed: '通过', failed: '失败', skipped: '跳过', running: '运行中', pending: '等待中' };
const toolNames = calls => calls.map(call => typeof call === 'string' ? call : call?.name).filter(Boolean);
const pageSize = 20;
const detailTabs = [{ id: 'cases', label: '用例详情' }, { id: 'assertions', label: '断言' }, { id: 'trace', label: '执行轨迹' }];

function preview(value, missing) {
  if (value == null) return missing;
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > 320 ? text.slice(0, 320) + '…' : text || '（空字符串）';
}

function recordedInputs(trace, turn) {
  const messages = turn.conversation?.messages.filter(m => m.role === 'user') || [];
  return messages.length ? messages : (trace?.events || [])
    .filter(e => e.event_type === 'turn.input' && typeof e.payload?.text === 'string').map(e => e.payload);
}

export function createLocalEvaluationCases(ui, hostRemote) {
  const { React: { createElement: h, Fragment, useState, useEffect, useRef, useId }, StudioPageTabs, OperationalPager } = ui;
  const { useTraceConversation } = createLocalTraceConversation(ui.React, hostRemote);
  const { TraceTrajectory } = createLocalTraceFacts(ui, hostRemote);
  const note = value => h('p', { className: 'ak-eval-note' }, value);
  const tokenCount = n => Number.isSafeInteger(n) && n >= 0 ? n.toLocaleString('zh-CN') : '—';

  function valueBlock(label, value, missing = '未记录', detail) {
    const text = typeof value === 'string' ? value || '（空字符串）' : JSON.stringify(value, null, 2);
    return h('section', { className: 'ak-eval-value', 'aria-label': label }, h('h4', null, label),
      value == null ? note(missing) : h('pre', null, text), detail && note(detail));
  }

  function Output({ row, request }) {
    const [expanded, setExpanded] = useState(false), [full, setFull] = useState(null);
    const [attempt, setAttempt] = useState(0);
    const { runId, agentId, caseIndex } = request;
    useEffect(() => {
      if (!expanded || full?.text !== undefined) return;
      const controller = new AbortController();
      async function load() {
        try {
          const result = await hostRemote.evaluationCaseOutput({ runId, agentId, caseIndex }, controller.signal);
          if (typeof result?.output !== 'string') throw new Error();
          if (!controller.signal.aborted) setFull({ text: result.output });
        } catch {
          if (!controller.signal.aborted) setFull({ error: true });
        }
      }
      void load();
      return () => controller.abort();
    }, [expanded, attempt, runId, agentId, caseIndex]);
    const text = expanded ? full?.text ?? row.output : row.output;
    const notice = row.outputTruncated && !(expanded && full?.text !== undefined)
      ? '当前显示 ' + tokenCount(row.output?.length) + ' / ' + tokenCount(row.outputChars) + ' 字符。'
      : row.outputMayBeTruncated ? '旧运行最多保留 2,048 个字符，这段输出可能已截断。' : null;
    return h('div', { className: 'ak-eval-output' },
      valueBlock('实际输出', text, row.status === 'skipped' ? '用例已跳过。' : '本次运行未记录输出。', notice),
      row.fullOutputAvailable && h('button', { type: 'button', 'aria-expanded': expanded, onClick: () => setExpanded(!expanded) },
        expanded ? '收起全文' : '查看完整输出'),
      expanded && !full && h('span', { role: 'status' }, '正在读取全文…'),
      expanded && full?.error && h('span', { role: 'alert' }, '完整输出读取失败。 ',
        h('button', { type: 'button', onClick: () => { setFull(null); setAttempt(n => n + 1); } }, '重试')));
  }

  function Sample({ row, run }) {
    const [showRaw, setShowRaw] = useState(false);
    const sample = row.sample;
    if (!sample) return h('section', { className: 'ak-eval-sample', 'aria-label': '评测样本' }, h('h3', null, '评测样本'), note('这条历史记录没有可核对的评测集样本。'));
    const archived = sample.source === 'run';
    const turns = Array.isArray(sample.raw?.turns) ? sample.raw.turns : [];
    const original = sample.raw ?? { id: row.caseId, input: sample.input, expectedOutput: sample.expectedOutput,
      assertions: sample.assertions, metadata: sample.metadata };
    return h('section', { className: 'ak-eval-sample', 'aria-label': '评测样本' },
      h('header', null, h('h3', null, '评测样本'), h('span', null, archived ? '运行时样本' : '当前评测集'), sample.sourceFormat && h('code', null, sample.sourceFormat)),
      !archived && note('旧运行没有保存样本快照。这里展示当前评测集中的同名用例。'),
      h('dl', { className: 'ak-eval-sample-fields' }, [
        ['评测集', run.evalsetName || run.evalsetId], ['样本 ID', row.caseId || row.id],
        ['断言配置', sample.assertions?.map(item => item.type).join('、')],
        ...Object.entries(sample.metadata || {}),
      ].filter(([, v]) => v != null && v !== '').map(([k, v], i) => h('div', { key: i },
        h('dt', null, k), h('dd', null, typeof v === 'string' ? v : JSON.stringify(v))))),
      !archived && valueBlock('当前样本输入', sample.input),
      turns.length > 1 && h('details', null, h('summary', null, '样本轮次 · ' + turns.length),
        note('本地评测将这些轮次的输入按顺序合并为一次请求。'),
        h('ol', null, turns.map((turn, i) => h('li', { key: i }, valueBlock('第 ' + (i + 1) + ' 轮输入', turn?.input),
          (turn?.expectedOutput ?? turn?.expected_output) != null && valueBlock('该轮参考答案', turn.expectedOutput ?? turn.expected_output))))),
      h('details', { onToggle: e => setShowRaw(e.currentTarget.open) }, h('summary', null, sample.raw ? '查看原始样本' : '查看样本字段'),
        showRaw && h('pre', null, JSON.stringify(original, null, 2))));
  }

  function assertionMeasured(assertion, row) {
    if (Object.hasOwn(assertion, 'measured')) return assertion.measured;
    if (assertion.type?.startsWith('tool.') && Array.isArray(row.toolCalls)) return toolNames(row.toolCalls);
    if (assertion.type === 'runtime.maxInputTokens') return row.tokenUsage?.inputTokens;
    if (assertion.type === 'runtime.maxOutputTokens') return row.tokenUsage?.outputTokens;
  }

  function Assertion({ item, row, request, expanded }) {
    const [open, setOpen] = useState(expanded);
    return h('details', { open, onToggle: event => setOpen(event.currentTarget.open) },
      h('summary', null, h('strong', null, Object.hasOwn(rules, item.type) ? rules[item.type] : item.type),
        h('small', null, item.required === false ? '可选' : '必需'),
        h('span', { className: 'ak-eval-outcome', 'data-status': item.passed === true ? 'passed' : item.passed === false ? 'failed' : undefined },
          item.passed === true ? '通过' : item.passed === false ? '失败' : '未记录')),
      open && h(Fragment, null, h('code', null, item.type), h('div', { className: 'ak-eval-comparison' },
        valueBlock('断言目标', item.value), item.type?.startsWith('response.') ? h(Output, { row, request })
          : valueBlock('实际值', assertionMeasured(item, row))), item.message && note(item.message)));
  }

  function AssertionResults({ row, request, expanded = false }) {
    const assertions = row.assertions || [];
    return h('section', { className: 'ak-eval-checks', 'aria-label': '断言结果' },
      h('header', null, h('h3', null, '断言结果'), assertions.length > 0 && h('span', null,
        assertions.filter(item => item.passed === true).length + ' / ' + assertions.length + ' 通过')),
      assertions.length === 0 ? note(row.status === 'skipped' ? '该用例已跳过。' : '本次运行没有断言结果。')
        : assertions.map((item, i) => h(Assertion, { key: i, item, row, request, expanded })));
  }

  function useCaseTrace(run, row, caseIndex, agentId, needsTrace) {
    const [lookup, setLookup] = useState(null), [attempt, setAttempt] = useState(0);
    const canRead = Boolean(row.sessionId && (row.runId || row.traceId));
    useEffect(() => {
      if (!needsTrace || !canRead || lookup?.attempt === attempt) return;
      const controller = new AbortController();
      async function load() {
        try {
          const trace = await hostRemote.evaluationCaseTrace({ runId: run.id, agentId, caseIndex }, controller.signal);
          if (trace && (trace.agentId !== agentId || trace.sessionId !== row.sessionId)) throw new Error();
          if (!controller.signal.aborted) setLookup({ trace, attempt });
        } catch {
          if (!controller.signal.aborted) setLookup({ error: true, attempt });
        }
      }
      void load();
      return () => controller.abort();
    }, [needsTrace, canRead, run.id, agentId, caseIndex, row.sessionId, attempt, lookup]);
    const trace = lookup?.trace;
    const turn = useTraceConversation(trace?.traceId, agentId, Boolean(trace && needsTrace));
    return { trace, turn, loading: canRead && lookup?.attempt !== attempt, failed: lookup?.error, retry: () => setAttempt(n => n + 1) };
  }

  function CaseContent({ run, row, caseIndex, agentId, tab }) {
    const request = { runId: run.id, agentId, caseIndex };
    const archived = row.sample?.source === 'run';
    const { trace, turn, loading, failed, retry } = useCaseTrace(run, row, caseIndex, agentId, tab === 'trace' || (tab === 'cases' && !archived));
    const problem = loading ? h('p', { role: 'status' }, '正在读取用例轨迹…') : failed
      ? h('p', { role: 'alert' }, '用例轨迹读取失败。 ', h('button', { type: 'button', onClick: retry }, '重试')) : null;
    if (tab === 'trace') return h('section', { 'aria-label': '用例执行轨迹', className: 'ak-eval-trace' },
      h('header', null, h('h3', null, '执行轨迹'), trace?.traceId && h('code', { title: trace.traceId }, trace.traceId)),
      problem || (trace ? h(TraceTrajectory, { trace, turn })
        : h(Fragment, null, note(row.status === 'skipped' ? '该用例已跳过，没有执行轨迹。' : '本机没有可关联到本次用例的 Trace。'),
          row.toolCalls?.length > 0 && h(Fragment, null, h('h4', null, '已记录的工具调用'),
            h('ol', null, toolNames(row.toolCalls).map((name, i) => h('li', { key: i }, name)))))));
    if (tab === 'assertions') return h(AssertionResults, { row, request, expanded: true });

    const inputs = recordedInputs(trace, turn);
    const oldInput = inputs.length ? inputs.map((m, i) => h('div', { key: m.seq ?? i },
      valueBlock('用例输入', m.text, undefined, m.truncated ? '已显示正文预览。' : undefined)))
      : problem || (trace && !turn.conversation && !turn.failed ? note('正在读取本轮输入…') : turn.failed
        ? h('p', null, '本轮输入读取失败。 ', h('button', { type: 'button', onClick: turn.retry }, '重试'))
        : valueBlock('用例输入', null, '本机没有可核对的本次执行输入。'));
    return h(Fragment, null,
      row.error && h('p', { className: 'ak-eval-error' }, row.error),
      h('section', { className: 'ak-eval-io', 'aria-label': '输入与输出' },
        h('div', { className: 'ak-eval-input' }, archived ? valueBlock('用例输入', row.sample.input) : oldInput),
        h('div', { className: 'ak-eval-comparison' }, valueBlock(archived ? '参考答案' : '当前样本参考答案', row.sample?.expectedOutput,
          row.sample ? '样本未设置参考答案。' : '未留存参考答案。'), h(Output, { row, request }))),
      h(Sample, { row, run }));
  }

  function HistoricalInput({ run, row, index, agentId }) {
    const { trace, turn, loading, failed } = useCaseTrace(run, row, index, agentId, true);
    const messages = recordedInputs(trace, turn);
    if (messages.length) return preview(messages.map(m => m.text).join('\n'), '未记录输入');
    if (failed || turn.failed) return '输入读取失败';
    return loading || (trace && !turn.conversation) ? '正在读取输入…' : '未记录输入';
  }

  function CaseRow({ run, row, index, agentId, onOpen, buttonRef }) {
    const input = row.sample?.input;
    const inputId = useId();
    return h('tr', { onClick: event => {
      if (!event.target.closest('button') && !window.getSelection()?.toString()) onOpen(index);
    } }, h('td', null,
      h('button', { type: 'button', ref: buttonRef, className: 'ak-eval-case-link', 'aria-label': '查看第 ' + (index + 1) + ' 条用例',
        'aria-describedby': inputId, onClick: () => onOpen(index) }, h('span', { id: inputId, className: 'ak-eval-preview' }, input != null ? preview(input)
          : h(HistoricalInput, { run, row, index, agentId }))),
      input != null && row.sample.source === 'current-evalset' && h('small', { className: 'ak-eval-source' }, '当前评测集')),
      h('td', null, h('span', { className: 'ak-eval-preview' }, preview(row.output, row.status === 'skipped' ? '已跳过' : '未记录输出'))));
  }

  return function LocalEvaluationCases({ run, agentId, runSummary }) {
    const [index, setIndex] = useState(null), [tab, setTab] = useState('cases'), [page, setPage] = useState(0);
    const focusTarget = useRef(null), lastOpened = useRef(null);
    const cases = run.cases || [], row = index == null ? null : cases[index];
    const currentPage = Math.min(page, Math.max(0, Math.ceil(cases.length / pageSize) - 1));
    const start = currentPage * pageSize;
    useEffect(() => {
      if (lastOpened.current != null) focusTarget.current?.focus();
    }, [index]);
    const open = i => { lastOpened.current = i; setTab('cases'); setIndex(i); };
    if (row) return h('div', { className: 'ak-eval-case' },
      h('div', { className: 'ak-eval-case-heading' },
        h('button', { ref: focusTarget, type: 'button', className: 'ak-eval-back', onClick: () => { setIndex(null); setTab('cases'); } }, '返回用例列表'),
        h('strong', null, row.caseId || row.id || '用例 ' + (index + 1)),
        h('span', { className: 'ak-eval-outcome', 'data-status': row.status }, statuses[row.status] || row.status),
        Number.isFinite(row.durationMs) && h('small', null, tokenCount(row.durationMs) + ' ms')),
      h(StudioPageTabs, { items: detailTabs, value: tab, onChange: setTab, ariaLabel: '用例详情视图' }),
      h(CaseContent, { key: JSON.stringify([index, row.runId, row.status]), run, row, caseIndex: index, agentId, tab }));
    return h('div', { className: 'ak-eval-case' },
      runSummary && h('section', { className: 'ak-eval-run-summary', 'aria-label': '运行摘要' },
        h('h3', null, '运行摘要'), runSummary),
      h('section', { className: 'ak-eval-case-results', 'aria-label': '用例列表' }, h('h3', null, '用例列表'),
        !cases.length ? note('暂无用例执行结果。') :
        h('table', { className: 'ak-eval-case-list', 'aria-label': '评测用例列表' },
          h('thead', null, h('tr', null, h('th', { scope: 'col' }, '输入'), h('th', { scope: 'col' }, '实际输出'))),
          h('tbody', null, cases.slice(start, start + pageSize).map((item, offset) => {
            const i = start + offset;
            return h(CaseRow, { key: JSON.stringify([i, item.runId, item.sessionId]), run, row: item, index: i, agentId,
              onOpen: open, buttonRef: lastOpened.current === i ? focusTarget : undefined });
          }))),
        cases.length > pageSize && h(OperationalPager, { page: currentPage, pageSize, total: cases.length, onChange: setPage })));
  };
}
