import { createFormKit } from '../components/form-kit.mjs';
import { createLocalEvaluationView } from './local-evaluation-view.mjs';
import { createLocalEvaluationRunQuery } from './local-evaluation-run-query.mjs';
import { evaluationActive } from '../../evaluation-run-list.mjs';
import { createLocalEvaluationCases } from '../components/local-evaluation-cases.mjs';
import { createStatusText } from '../components/status-text.mjs';
import { operationalCollection, operationalDate, operationalId, operationalLabel } from '../state/operational-data.mjs';
import { BRAND as DEFAULT_BRAND } from '../theme.mjs';

export function createEvaluationPage({
  ui, hostRemote, window = globalThis.window, document = globalThis.document
}) {
  const { React: { createElement: h, useEffect, useState, useRef, Fragment }, EmptyState, Metric, OperationalPageHeading, OperationalPager, OperationalTable, OperationalToolbar, ResourceDialog, StudioPageTabs, buttonStyle, inputStyle, operationalStatus, BRAND = DEFAULT_BRAND } = ui;
  const { Button, Select, Input, CheckCard, Switch } = createFormKit(ui);
  const LocalEvaluationView = createLocalEvaluationView(ui);
  const useLocalRunQuery = createLocalEvaluationRunQuery({ React: ui.React, hostRemote, window, document });
  const LocalEvaluationCases = createLocalEvaluationCases(ui, hostRemote);
  const Pill = createStatusText(h);
  function EvaluationPage({ agentId } = {}) {
    const [status, setStatus] = useState('loading');
    const [error, setError] = useState('');
    const [targets, setTargets] = useState([]);
    const [evalsets, setEvalsets] = useState([]);
    const [runs, setRuns] = useState([]);
    const localRuns = useLocalRunQuery(agentId, targets);
    const [tab, setTab] = useState('runs');
    const [filter, setFilter] = useState('');
    const [page, setPage] = useState(0);
    const [evalsetPage, setEvalsetPage] = useState(0);
    const [targetPage, setTargetPage] = useState(0);
    const [selected, setSelected] = useState(null);
    const [detailTab, setDetailTab] = useState('summary');
    const [detailLoading, setDetailLoading] = useState(false);
    const [createOpen, setCreateOpen] = useState(false);
    const [evalsetFile, setEvalsetFile] = useState('');
    const [target, setTarget] = useState('');
    const [targetKind, setTargetKind] = useState('studio_build');
    const [timeoutSeconds, setTimeoutSeconds] = useState('120');
    const [failFast, setFailFast] = useState(false);
    const [evaluators, setEvaluators] = useState(['response_contract@v1', 'runtime_budget@v1', 'tool_trajectory@v1']);
    const [creating, setCreating] = useState(false);
    const [message, setMessage] = useState('');
    const [createdRunId, setCreatedRunId] = useState('');
    const [evalsetUploading, setEvalsetUploading] = useState(false);
    const [runFilter, setRunFilter] = useState('all');
    const [unavailable, setUnavailable] = useState(['runs', 'sets', 'targets']);
    const [busy, setBusy] = useState(true);
    const [formError, setFormError] = useState('');
    const [detailError, setDetailError] = useState('');
    const listRequest = useRef(0);
    const detailRequest = useRef(0);
    const pageSize = 12;

    const load = async (background = false) => {
      const request = ++listRequest.current;
      if (!agentId && !background) setStatus('loading');
      setBusy(true); if (!background) setError('');
      const result = await Promise.allSettled([
        hostRemote.evaluationTargets(),
        hostRemote.evaluationSets(),
        ...(!agentId ? [hostRemote.evaluationRuns('limit=200')] : []),
      ]);
      if (request !== listRequest.current) return;
      setBusy(false);
      setUnavailable(['targets', 'sets', 'runs'].filter((_, index) => result[index]?.status === 'rejected'));
      const firstError = result.find(item => item.status === 'rejected');
      if (firstError && result.every(item => item.status === 'rejected')) {
        if (!background) setStatus('error');
        setError(firstError.reason?.message || '评测 Host 不可用'); return;
      }
      const targetPayload = result[0].status === 'fulfilled' ? result[0].value : {};
      const evalPayload = result[1].status === 'fulfilled' ? result[1].value : {};
      const scopedTargets = operationalCollection(targetPayload, ['items', 'builds', 'targets'])
        .filter(item => !agentId || item.agentId === agentId);
      setTargets(scopedTargets);
      setEvalsets(operationalCollection(evalPayload, ['items', 'evalsets', 'evaluationSets']));
      if (!agentId) setRuns(operationalCollection(result[2]?.value, ['items', 'runs', 'evaluationRuns']));
      setStatus('ready');
      setError(firstError ? '部分评测目录暂不可用，已展示可读取的数据。' : '');
    };
    useEffect(() => {
      setPage(0); setEvalsetPage(0); setTargetPage(0); setSelected(null);
      void load();
      return () => { listRequest.current++; detailRequest.current++; };
    }, [agentId]);
    useEffect(() => {
      if (agentId || busy || status !== 'ready' || !runs.some(evaluationActive)) return undefined;
      const timer = window.setInterval(() => { if (!document.hidden) void load(true); }, 4000);
      return () => window.clearInterval(timer);
    }, [agentId, status, runs, busy]);
    const filteredRuns = runs.filter(run => {
      const haystack = [operationalId(run), operationalLabel(run?.evalset), operationalLabel(run?.target), run?.status, run?.createdAt].join(' ').toLowerCase();
      const state = String(run?.status || '').toUpperCase();
      const stateMatch = runFilter === 'active' ? ['RUNNING', 'PENDING', 'QUEUED', 'ADMITTING'].includes(state) : runFilter === 'passed' ? ['PASSED', 'SUCCEEDED', 'COMPLETED'].includes(state) : runFilter === 'attention' ? ['PARTIAL', 'FAILED', 'ERROR', 'INTERRUPTED', 'UNAVAILABLE'].includes(state) : true;
      return stateMatch && (!filter.trim() || haystack.includes(filter.trim().toLowerCase()));
    });
    useEffect(() => {
      const clamp = total => current => Math.min(current, Math.max(0, Math.ceil(total / pageSize) - 1));
      setPage(clamp(filteredRuns.length)); setEvalsetPage(clamp(evalsets.length)); setTargetPage(clamp(targets.length));
    }, [filteredRuns.length, evalsets.length, targets.length]);
    const rows = filteredRuns.slice(page * pageSize, (page + 1) * pageSize);
    const visibleEvalsets = evalsets.slice(evalsetPage * pageSize, (evalsetPage + 1) * pageSize);
    const visibleTargets = targets.slice(targetPage * pageSize, (targetPage + 1) * pageSize);
    const selectedId = selected && operationalId(selected);
    const listedRun = agentId && selectedId ? localRuns.rows.find(row => operationalId(row) === selectedId) : null;
    const ownedTarget = agentId && selected?.agentId === agentId ? selected.targetId || selected.target?.id : null;
    const pollSelectedRun = agentId && selected && evaluationActive(selected) && !listedRun;
    useEffect(() => {
      if (!selectedId) return;
      const request = ++detailRequest.current;
      setDetailError('');
      let reading = false;
      const read = async () => {
        if (reading) return;
        reading = true;
        try {
          let detail;
          try { detail = await hostRemote.evaluationRun(selectedId); }
          catch { if (request !== detailRequest.current) return; detail = await hostRemote.evaluation(selectedId); }
          const detailTarget = detail?.targetId || detail?.target?.id;
          if (!detail || operationalId(detail) !== selectedId || (agentId && (detail.agentId ? detail.agentId !== agentId
            : !detailTarget || (detailTarget !== ownedTarget && !targets.some(item => operationalId(item) === detailTarget))))) throw new Error('该评测记录暂不可用');
          if (request === detailRequest.current) {
            setSelected(agentId && !detail.agentId ? { ...detail, agentId } : detail);
            setDetailError('');
          }
        } catch (reason) {
          if (request === detailRequest.current) setDetailError(reason?.message || '评测详情读取失败');
        } finally { reading = false; if (request === detailRequest.current) setDetailLoading(false); }
      };
      void read();
      const timer = pollSelectedRun && window.setInterval(() => { if (!document.hidden) void read(); }, 4000);
      return () => { if (timer) window.clearInterval(timer); detailRequest.current++; };
    }, [selectedId, agentId, listedRun?.status, listedRun?.progress?.current, pollSelectedRun]);
    const openRun = run => {
      setSelected(run); setDetailTab('summary'); setDetailLoading(true); setDetailError('');
    };
    const startCreate = async event => {
      event.preventDefault();
      if (!evalsetFile.trim() || !target.trim() || creating) return;
      if (agentId && !targets.some(item => operationalId(item) === target && item.agentId === agentId)) return;
      setCreating(true); setMessage(''); setFormError('');
      try {
        if (!evaluators.length) throw new Error('至少选择一个评估器');
        const created = await hostRemote.createEvaluation({
          evalsetFile: evalsetFile.trim(),
          target: { kind: targetKind, locator: target.trim() },
          ...(agentId ? { agentId } : {}),
          config: {
            timeoutSeconds: Math.max(1, Number(timeoutSeconds) || 120),
            failFast,
            dataPolicy: 'local_only',
            evaluators,
          },
        }, `studio-evaluation-${Date.now()}`);
        setCreateOpen(false);
        if (agentId) { setCreatedRunId(operationalId(created)); localRuns.reset(); }
        setMessage(agentId ? '评测已提交。' : '评测已提交，正在读取运行记录。');
        await load();
      } catch (reason) { (agentId ? setFormError : setError)(reason?.message || '评测创建失败'); }
      finally { setCreating(false); }
    };
    const importEvalset = async event => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (!file || evalsetUploading) return;
      setEvalsetUploading(true); setFormError('');
      try {
        const body = new FormData();
        body.append('file', file);
        const payload = await hostRemote.importEvaluationFile(body);
        const path = payload?.evalsetId || payload?.id || payload?.path || payload?.file?.path || payload?.locator;
        if (!path) throw new Error('Host 未返回 EvalSet 标识');
        setEvalsetFile(path); setMessage(`已导入 EvalSet：${path}`); void load();
      } catch (reason) { (agentId ? setFormError : setError)(reason?.message || 'EvalSet 文件导入失败'); }
      finally { setEvalsetUploading(false); }
    };
    const evaluatorOptions = [
      ['response_contract@v1', '响应契约'],
      ['runtime_budget@v1', '运行预算'],
      ['tool_trajectory@v1', '工具轨迹'],
      ['reference_match@v1', '参考答案匹配'],
    ];
    const targetKindLabel = targetKind === 'a2a' ? 'Agent 地址' : targetKind === 'local_source' ? 'Agent 源码目录' : 'Build';
    const selectedRunSummary = selected?.summary || selected?.report?.summary || {};
    const localFacts = selected && agentId && h('dl', { className: 'ak-eval-run-facts' }, [
      ['评测集', operationalLabel(selected.evalset, selected.evalsetName || selected.evalsetId)], ['评测目标', operationalLabel(selected.target, selected.targetId)],
      ['结束时间', operationalDate(selected.completedAt)], ['Build ID', selected.targetId || selected.target?.id],
      ['评估器', selected.config?.evaluators?.map(id => evaluatorOptions.find(([key]) => key === id)?.[1] || id).join('、')],
    ].map(([key, value]) => h('div', { key }, h('dt', null, key), h('dd', null, value || '— —'))));
    const metricValues = selected && [['总用例', selectedRunSummary.totalCases ?? selected.cases?.length ?? '— —'], ['通过', selectedRunSummary.passedCases ?? '— —'],
      ['失败', selectedRunSummary.failedCases ?? '— —'], ['耗时', selected.durationMs == null ? '— —' : `${selected.durationMs} ms`]];
    const runMetrics = selected && (agentId ? h('dl', { className: 'ak-eval-run-metrics' },
      metricValues.map(([label, value]) => h('div', { key: label }, h('dt', null, label), h('dd', null, value))))
      : h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: '8px', marginBottom: '12px' } },
        metricValues.map(([label, value]) => h('div', { key: label, style: { padding: '10px 11px', borderRadius: '9px', background: BRAND.canvas, border: '.5px solid ' + BRAND.border } }, h('div', { style: { color: BRAND.inkMuted, fontSize: '10px' } }, label), h('strong', { style: { display: 'block', color: BRAND.ink, marginTop: '4px', fontSize: '15px' } }, String(value))))));
    const selectedDetail = selected ? h(ResourceDialog, { manageFocus: true, title: `评测详情 · ${operationalId(selected)}`, detail: `${operationalDate(selected.createdAt)} · ${String(selected.status || 'unknown').toLowerCase()}`, wide: true, placement: agentId ? 'right' : undefined, onClose: () => setSelected(null) },
      h('div', agentId ? { className: 'ak-local-eval-detail' } : { style: { padding: '2px 0', maxHeight: 'min(64vh, 620px)', overflow: 'auto' } },
        !agentId && detailError && h('p', { role: 'status' }, '详情暂不可用，当前展示列表摘要。'),
        agentId && detailError ? h('p', { role: 'alert' }, detailError) : detailLoading ? h('p', { style: { color: BRAND.inkMuted } }, '正在读取运行详情…')
        : agentId ? h(LocalEvaluationCases, { key: selectedId, run: selected, agentId, runSummary: h(Fragment, null, runMetrics, localFacts) }) : h(Fragment, null,
          h('div', { style: { display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap', marginBottom: '10px' } }, operationalStatus(selected.status), h('span', { style: { color: BRAND.inkMuted, fontSize: '11px' } }, operationalDate(selected.createdAt))),
          runMetrics,
          h(StudioPageTabs, { value: detailTab, onChange: setDetailTab, items: [{ id: 'summary', label: '摘要' }, { id: 'cases', label: `用例 ${selected?.cases?.length || 0}` }, { id: 'assertions', label: `断言 ${selected?.assertions?.length || 0}` }, { id: 'trace', label: '执行轨迹' }], ariaLabel: '评测运行详情视图' }),
          detailTab === 'summary' ? h('pre', { style: { margin: '12px 0 0', whiteSpace: 'pre-wrap', color: BRAND.ink, fontSize: '11px', lineHeight: 1.55 } }, JSON.stringify(selected.report || selected.error || selected, null, 2)) : null,
          detailTab === 'cases' ? h(OperationalTable, { columns: [{ id: 'name', label: '用例', cell: row => h('strong', null, operationalLabel(row, operationalId(row))) }, { id: 'status', label: '状态', cell: row => operationalStatus(row?.status || row?.result) }, { id: 'duration', label: '耗时', cell: row => row?.durationMs == null ? '— —' : `${row.durationMs} ms` }, { id: 'error', label: '错误', cell: row => row?.error || row?.message || '— —' }], rows: operationalCollection(selected.cases || selected.caseResults || selected.results), empty: '运行详情未返回用例结果。' }) : null,
          detailTab === 'assertions' ? h(OperationalTable, { columns: [{ id: 'name', label: '断言', cell: row => h('strong', null, operationalLabel(row, row?.path || '— —')) }, { id: 'status', label: '状态', cell: row => operationalStatus(row?.status || (row?.passed ? 'passed' : 'failed')) }, { id: 'message', label: '说明', cell: row => row?.message || row?.detail || '— —' }], rows: operationalCollection(selected.assertions || selected.evaluatorResults), empty: '运行详情未返回断言结果。' }) : null,
          detailTab === 'trace' ? h('pre', { style: { margin: '12px 0 0', whiteSpace: 'pre-wrap', color: BRAND.ink, fontSize: '11px', lineHeight: 1.55 } }, JSON.stringify(selected.trace || selected.trajectory || selected.events || [], null, 2)) : null))) : null;

    const createDialog = createOpen ? h(ResourceDialog, { manageFocus: true, title: '新建评测', detail: '选择 EvalSet、目标和评估器，提交后由 Host 在后台执行。', onClose: () => { if (!creating && !evalsetUploading) setCreateOpen(false); } }, h('form', { className: agentId ? 'ak-local-eval-form' : undefined, onSubmit: startCreate, style: { display: 'grid', gap: '14px' } },
          h('div', { className: agentId ? 'ak-local-eval-form-row' : undefined, style: agentId ? undefined : { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))', gap: '12px' } },
            h('label', { style: { color: BRAND.inkMuted, fontSize: '11px', fontWeight: 500 } }, agentId ? '评测集' : 'EvalSet 文件', agentId ? Select({ 'aria-label': '选择评测集', value: evalsetFile, onChange: event => setEvalsetFile(event.target.value), style: agentId ? undefined : inputStyle(), required: true },
              h('option', { value: '' }, '选择已导入的评测集'), evalsets.map(item => h('option', { key: operationalId(item), value: operationalId(item) }, operationalLabel(item, operationalId(item))))) : Input({ value: evalsetFile, onChange: event => setEvalsetFile(event.target.value), placeholder: '.agentkit/evaluations/example.yaml', style: agentId ? undefined : inputStyle(), required: true }), h('input', { type: 'file', 'aria-label': agentId ? '导入评测集文件' : undefined, accept: '.yaml,.yml,.json', onChange: importEvalset, disabled: evalsetUploading, style: { ...inputStyle(), marginTop: '6px', padding: '6px' } }), evalsetUploading ? h('span', { style: { color: BRAND.inkMuted, fontSize: '10px' } }, '正在导入…') : null),
            h('label', { style: { color: BRAND.inkMuted, fontSize: '11px', fontWeight: 500 } }, '评测目标类型', Select({ value: targetKind, onChange: event => { setTargetKind(event.target.value); setTarget(''); }, style: agentId ? undefined : inputStyle() }, h('option', { value: 'studio_build' }, 'Studio Build'), h('option', { value: 'a2a', disabled: true }, 'A2A Agent（尚未接入）'), h('option', { value: 'local_source', disabled: true }, '本地源码（尚未接入）')))),
          h('div', { className: agentId ? 'ak-local-eval-form-row' : undefined, style: agentId ? undefined : { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 150px), 1fr))', gap: '12px', alignItems: 'end' } },
            h('label', { style: { color: BRAND.inkMuted, fontSize: '11px', fontWeight: 500 } }, targetKindLabel, targetKind === 'studio_build'
              ? Select({ value: target, onChange: event => setTarget(event.target.value), style: agentId ? undefined : inputStyle(), required: true }, h('option', { value: '' }, '选择可用 Build'), targets.map(item => h('option', { key: operationalId(item), value: operationalId(item) }, `${operationalLabel(item, operationalId(item))} · ${operationalId(item)}`)))
              : Input({ value: target, onChange: event => setTarget(event.target.value), placeholder: targetKind === 'a2a' ? 'https://agent.example.test/a2a' : '.', style: agentId ? undefined : inputStyle(), required: true })),
            h('label', { style: { color: BRAND.inkMuted, fontSize: '11px', fontWeight: 500 } }, '超时（秒）', Input({ type: 'number', min: 1, max: 3600, value: timeoutSeconds, onChange: event => setTimeoutSeconds(event.target.value), style: agentId ? undefined : inputStyle(), required: true })),
            Switch({ label: '失败时停止', checked: failFast, onChange: event => setFailFast(event.target.checked) })),
          agentId && !targets.length ? h('p', { role: 'status' }, '当前 Agent 没有可用于评测的本地 Build，请先完成本地构建。') : null,
          formError ? h('p', { role: 'alert', style: { color: BRAND.danger } }, formError) : null,
          h('fieldset', { style: { border: '.5px solid ' + BRAND.border, borderRadius: '10px', padding: '10px 12px', margin: 0 } },
            h('legend', { style: { padding: '0 5px', color: BRAND.inkMuted, fontSize: '11px', fontWeight: 500 } }, '评估器（至少选择一个）'),
            h('div', { style: { display: 'flex', gap: '10px 18px', flexWrap: 'wrap' } }, evaluatorOptions.map(([id, label]) =>
              CheckCard({ key: id, title: label, checked: evaluators.includes(id),
                onChange: event => {
                  const checked = event.target.checked;
                  setEvaluators(current => checked ? [...new Set([...current, id])] : current.filter(item => item !== id));
                } })))),
          h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px' } },
            Button({ variant: 'outline', onClick: () => setCreateOpen(false), disabled: creating || evalsetUploading,
              style: agentId ? undefined : { ...buttonStyle(), background: BRAND.surface } }, '取消'),
            Button({ type: 'submit', variant: 'primary', disabled: creating || evalsetUploading || !evaluators.length || (agentId && (!target || !evalsetFile)),
              style: agentId ? undefined : { ...buttonStyle(), background: BRAND.primaryFill, color: BRAND.primaryText, borderColor: 'transparent' } }, creating ? '提交中…' : '开始评测')))) : null;

    if (agentId) return h(LocalEvaluationView, { key: createdRunId, runList: localRuns, evalsets, targets, unavailable, busy, error, message, refresh: load, onOpen: openRun,
      onCreate: () => {
        setFormError(''); setMessage('');
        if (!targets.some(item => operationalId(item) === target)) setTarget(targets.length === 1 ? operationalId(targets[0]) : '');
        if (!evalsets.some(item => operationalId(item) === evalsetFile)) setEvalsetFile(evalsets.length === 1 ? operationalId(evalsets[0]) : '');
        setCreateOpen(true);
      },
      dialogs: h(Fragment, null, createDialog, selectedDetail),
    });
    const summary = [
      ['运行记录', runs.length, '真实 Host evaluation-runs'],
      ['评测集', evalsets.length, '已导入的 EvalSet'],
      ['可用目标', targets.length, 'Build / A2A / 本地目标'],
      ['进行中', runs.filter(item => ['RUNNING', 'PENDING', 'QUEUED', 'ADMITTING'].includes(String(item?.status || '').toUpperCase())).length, '后台执行'],
    ];
    const runColumns = [
      { id: 'name', label: '评测任务', cell: row => h('div', null, h('strong', null, operationalLabel(row?.evalset, operationalId(row))), h('div', { style: { color: BRAND.inkMuted, fontSize: '10px', marginTop: '3px', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' } }, operationalId(row))) },
      { id: 'target', label: '目标', cell: row => operationalLabel(row?.target, row?.target?.kind || '— —') },
      { id: 'status', label: '状态', cell: row => operationalStatus(row?.status) },
      { id: 'progress', label: '结果', cell: row => row?.summary ? `${row.summary.passedCases ?? 0} / ${row.summary.totalCases ?? 0} 通过` : row?.progress ? `${row.progress.current ?? 0} / ${row.progress.total ?? 0}` : '等待开始' },
      { id: 'duration', label: '耗时', cell: row => row?.durationMs == null ? '— —' : `${row.durationMs} ms` },
      { id: 'createdAt', label: '创建时间', cell: row => operationalDate(row?.createdAt) },
    ];
    return h('div', { className: 'studio-operational-surface' },
      h(OperationalPageHeading, { title: '评测', detail: '评测集、目标、运行记录和详情都来自 Host；页面负责筛选、分页和结果投影。', action: h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } }, h(Pill, { tone: status === 'ready' ? 'accent' : 'signal' }, status === 'ready' ? 'Host 已连接' : '读取中'), h('button', { type: 'button', onClick: () => setCreateOpen(value => !value), style: { ...buttonStyle(), background: BRAND.primaryFill, color: BRAND.primaryText, borderColor: 'transparent' } }, '新建评测')) }),
      status === 'loading' ? h(EmptyState, { icon: '·', title: '正在读取评测数据', detail: '读取评测目标、评测集和运行记录。' }) : null,
      status === 'error' ? h(EmptyState, { icon: '!', title: '评测暂不可用', detail: error, action: h('button', { type: 'button', onClick: () => void load(), style: buttonStyle() }, '重新读取') }) : null,
      status === 'ready' ? h(Fragment, null,
        h('div', { className: 'studio-stats studio-panel', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '10px', marginBottom: '14px' } }, summary.map(item => h(Metric, { key: item[0], label: item[0], value: String(item[1]), detail: item[2] }))),
        createDialog,
        h(StudioPageTabs, { value: tab, onChange: next => { setTab(next); setPage(0); if (next === 'sets') setEvalsetPage(0); if (next === 'targets') setTargetPage(0); }, items: [{ id: 'runs', label: '运行记录' }, { id: 'sets', label: `评测集 ${evalsets.length}` }, { id: 'targets', label: `评测目标 ${targets.length}` }], ariaLabel: '评测视图' }),
        tab === 'runs' ? h(Fragment, null,
          h(OperationalToolbar, { onRefresh: () => void load(), busy: status === 'loading' }, h('input', { value: filter, onChange: event => { setFilter(event.target.value); setPage(0); }, placeholder: '搜索任务、目标或状态', 'aria-label': '搜索评测运行', style: { ...inputStyle(), maxWidth: '280px' } }), h('select', { value: runFilter, onChange: event => { setRunFilter(event.target.value); setPage(0); }, 'aria-label': '评测状态筛选', style: { ...inputStyle(), width: '120px' } }, h('option', { value: 'all' }, '全部状态'), h('option', { value: 'active' }, '进行中'), h('option', { value: 'passed' }, '已通过'), h('option', { value: 'attention' }, '需关注')), h(Pill, { tone: 'neutral' }, `${filteredRuns.length} 条运行`)),
          h(OperationalTable, { columns: runColumns, rows, empty: '还没有评测运行，点击“新建评测”提交一个真实任务。', onRowClick: openRun }),
          h(OperationalPager, { page, pageSize, total: filteredRuns.length, onChange: setPage }),
          message ? h('div', { role: 'status', style: { marginTop: '10px', color: BRAND.accentStrong, fontSize: '12px' } }, message) : null) : null,
        tab === 'sets' ? h(Fragment, null, h(OperationalTable, { layout: 'rows', columns: [{ id: 'name', label: '评测集', cell: row => h('strong', null, operationalLabel(row)) }, { id: 'source', label: '来源', cell: row => row?.sourceFormat || row?.source || 'Host' }, { id: 'cases', label: '用例数', cell: row => row?.caseCount ?? row?.cases?.length ?? '— —' }, { id: 'updatedAt', label: '更新时间', cell: row => operationalDate(row?.updatedAt || row?.createdAt) }], rows: visibleEvalsets, empty: '暂无已导入评测集。' }), h(OperationalPager, { page: evalsetPage, pageSize, total: evalsets.length, onChange: setEvalsetPage })) : null,
        tab === 'targets' ? h(Fragment, null, h(OperationalTable, { layout: 'rows', columns: [{ id: 'name', label: '目标', cell: row => h('strong', null, operationalLabel(row, operationalId(row))) }, { id: 'kind', label: '类型', cell: row => row?.kind || row?.runtime || row?.type || 'Build' }, { id: 'agentId', label: 'Agent', cell: row => row?.agentId || row?.agent?.id || '— —' }, { id: 'status', label: '状态', cell: row => operationalStatus(row?.status || 'ready') }], rows: visibleTargets, empty: '暂无可评测目标，请先完成 Agent Build。' }), h(OperationalPager, { page: targetPage, pageSize, total: targets.length, onChange: setTargetPage })) : null,
        error ? h('div', { role: 'alert', style: { color: BRAND.danger, marginTop: '10px', fontSize: '12px' } }, error) : null,
        selectedDetail) : null);
  }
  return EvaluationPage;
}
