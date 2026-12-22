import { createFormKit } from '../components/form-kit.mjs';
import { operationalDate } from '../state/operational-data.mjs';
import { createRunFailureDetails } from '../components/run-failure-details.mjs';
import { cloudTraceRunId, failureStageLabels, normalizeFailureStage, traceIdentifier } from '../../cloud-chat-contract.mjs';

const statusLabels = { failed: '失败', error: '错误', interrupted: '中断', aborted: '中止', resume_failed: '恢复失败', timed_out: '超时', timeout: '超时',
  cancelled: '已取消', canceled: '已取消', completed: '已完成', succeeded: '已完成', success: '已完成', running: '运行中',
  in_progress: '运行中', starting: '启动中', started: '已开始', resuming: '恢复中', pending: '等待中', queued: '排队中', paused: '已暂停',
  waiting: '等待中', awaiting_input: '等待输入', waiting_for_input: '等待输入', waiting_for_approval: '等待审批' };
const abnormal = new Set(['failed', 'error', 'interrupted', 'aborted', 'resume_failed', 'timed_out', 'timeout']);
const eventLabels = { run_status: '运行状态', tool_call: '工具调用', tool_result: '工具结果' };
const dataSources = { runtime: '云端运行时', control: '云端控制面', control_fallback: '云端控制面回退' };
const spanLabels = { run: '整轮运行', 'tool.started': '工具调用', 'tool.completed': '工具结果',
  'model.usage': '模型用量', 'resource.checked': '资源检查' };
const pageSize = 20;
const statusLabel = status => statusLabels[status] || '未知';
const hasLatestStatus = row => Object.hasOwn(statusLabels, row.latest?.status);
const matches = (keyword, sessionId, runId) => !keyword || [runId, sessionId].some(id => id?.toLowerCase().includes(keyword));
const failedEvent = turn => turn?.timeline?.findLast(event => abnormal.has(event.status));
const stageLabel = value => failureStageLabels[normalizeFailureStage(value)];

// Keep only the columns shown in the current directory page. Reopening a
// Turn always rechecks the session and fetches its events from AgentEngine.
function sessionRows(row, history) {
  const turns = history?.items || [];
  const latest = row.latest;
  const same = turns.find(item => item.runId === latest?.runId);
  const newer = same && Date.parse(same.updatedAt) > Date.parse(latest.updatedAt);
  const recent = same && hasLatestStatus(row) && !newer ? { ...same, ...latest } : same || latest;
  return [ ...(recent || !turns.length ? [{ sessionId: row.sessionId, turn: recent }] : []),
    ...turns.filter(item => item !== same).map(turn => ({ sessionId: row.sessionId, turn })) ];
}

export function createCloudSessionTurns({ ui, hostRemote, navigator = globalThis.navigator }) {
  const { React: { createElement: h, useEffect, useRef, useState }, EmptyState, ResourceDialog } = ui;
  const { Button, Input, Note, Select, Switch } = createFormKit(ui);
  const FailureDetails = createRunFailureDetails({ React: ui.React, navigator });

  function LocalTrace({ agentId, sessionId, runId, summary }) {
    const [status, setStatus] = useState('idle');
    const [spans, setSpans] = useState([]);
    const active = useRef(false);
    useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
    async function openTrace() {
      if (status === 'loading') return;
      setStatus('loading');
      try {
        const trace = await hostRemote.trace(summary.traceId);
        if (!active.current) return;
        if (trace?.traceId !== summary.traceId || cloudTraceRunId(trace, agentId, sessionId) !== runId
          || !Array.isArray(trace?.spans)) { setStatus('error'); return; }
        // Never render raw attributes, tool content or unrecognised names here.
        setSpans(trace.spans.slice(0, 100).map(span => ({
          id: traceIdentifier(span?.spanId), parent: traceIdentifier(span?.parentSpanId),
          label: Object.hasOwn(spanLabels, span?.name) ? spanLabels[span.name] : '运行事件',
          duration: Number.isFinite(span?.durationMs) && span.durationMs >= 0 ? span.durationMs : null,
        })));
        setStatus('ready');
      } catch { if (active.current) setStatus('error'); }
    }
    return h('section', { className: 'ak-observe-drawer-section' }, h('h3', null, '本机留存 Trace'),
      summary ? h('div', { className: 'ak-cloud-turn-facts' }, h('code', null, summary.traceId),
        Number.isSafeInteger(summary.spanCount) ? h('span', null, summary.spanCount + ' 个 Span') : null,
        Number.isSafeInteger(summary.totalTokens) ? h('span', null, summary.totalTokens + ' Token') : null,
        hostRemote.trace && status !== 'ready' ? Button({ variant: 'outline', size: 'sm', disabled: status === 'loading', onClick: openTrace },
          status === 'loading' ? '正在读取…' : status === 'error' ? '重试读取' : '查看本机 Span') : null)
        : Note(null, '未匹配到本机 Trace。云端会话接口仅提供运行事件。'),
      status === 'error' ? Note({ role: 'alert', tone: 'warn' }, '本机 Trace 暂不可读取或与当前 Turn 不匹配。') : null,
      status === 'ready' ? h('div', null,
        Note(null, '仅显示本机记录的前 100 个 Span，云端完整调用链暂不可用。'),
        spans.length ? h('ol', { className: 'ak-cloud-turn-events' }, spans.map((span, index) =>
          h('li', { key: index }, span.label, span.id ? h('code', null, span.id) : null,
            span.parent ? h('small', null, '父 Span ' + span.parent) : null,
            span.duration != null ? h('span', null, span.duration + ' ms') : null))) : Note(null, '该 Trace 暂无 Span。')) : null);
  }

  function TurnDiagnosis({ agentId, sessionId, runId, previous, onResult, partial }) {
    const [diagnosis, setDiagnosis] = useState(previous || null);
    const [status, setStatus] = useState('idle');
    const [error, setError] = useState('');
    const request = useRef(null);
    useEffect(() => () => request.current?.abort(), []);

    function cancel() {
      request.current?.abort();
      request.current = null;
      setStatus('idle');
    }
    async function analyze() {
      if (request.current) return;
      const controller = new AbortController();
      request.current = controller;
      setStatus('loading');
      setError('');
      setDiagnosis(null);
      onResult(null);
      try {
        const result = await hostRemote.cloudTurnDiagnosis({ agentId, sessionId, runId }, controller.signal);
        if (controller.signal.aborted) return;
        const isTextList = items => Array.isArray(items) && items.every(item => typeof item === 'string');
        if (typeof result?.rootCause !== 'string' || !result.rootCause.trim() || !isTextList(result.evidence) || !isTextList(result.nextSteps)) {
          throw new Error('模型返回的诊断格式无法读取。');
        }
        setDiagnosis(result);
        setStatus('done');
        onResult(result);
      } catch (reason) {
        if (controller.signal.aborted) return;
        setError(reason?.message || 'AI 辅助诊断暂不可用，请重试。');
        setStatus('error');
      } finally {
        if (request.current === controller) request.current = null;
      }
    }
    const list = items => h('ul', null, items.map((item, index) => h('li', { key: index }, item)));
    return h('section', { className: 'ak-observe-drawer-section ak-cloud-turn-diagnosis', 'aria-label': 'AI 辅助诊断' },
      h('div', { className: 'ak-cloud-turn-toolbar' }, h('h3', null, 'AI 辅助诊断'),
        status === 'loading' ? Button({ variant: 'outline', size: 'sm', onClick: cancel }, '取消诊断')
          : Button({ variant: diagnosis ? 'outline' : 'primary', size: 'sm', onClick: analyze },
            status === 'error' ? '重试诊断' : diagnosis ? '重新分析' : 'AI 辅助诊断')),
      Note(null, '重新核对这一轮的云端状态，向 Studio 默认模型发送时间、状态和最近 24 条事件的类型及错误码。不会发送对话、工具内容、标识符或本机 Trace。'),
      partial || diagnosis?.partial ? Note({ tone: 'warn' }, '当前事件不完整，诊断可能缺少关键依据。') : null,
      status === 'loading' ? Note({ role: 'status' }, '正在生成诊断…') : null,
      error ? Note({ role: 'alert', tone: 'danger' }, error) : null,
      diagnosis ? h('div', { className: 'ak-cloud-turn-diagnosis-result' },
        h('h4', null, '疑似根因'), h('p', null, diagnosis.rootCause),
        h('h4', null, '判断依据'), list(diagnosis.evidence),
        h('h4', null, '排查建议'), list(diagnosis.nextSteps),
        Note(null, `AI 生成，仅供参考${diagnosis.generatedAt ? ` · ${operationalDate(diagnosis.generatedAt)}` : ''}`)) : null);
  }

  return function CloudSessionTurns({ agentId }) {
    const [page, setPage] = useState(1);
    const [reload, setReload] = useState(0);
    const [directory, setDirectory] = useState(null);
    const [onlyAbnormal, setOnlyAbnormal] = useState(true);
    const [showUnclassified, setShowUnclassified] = useState(false);
    const [query, setQuery] = useState('');
    const [copyStatus, setCopyStatus] = useState('');
    const [dialog, setDialog] = useState(null);
    const [report, setReport] = useState(null);
    const [selectedRunId, setSelectedRunId] = useState('');
    const diagnosisForTurns = useRef(new Map());
    const directoryKey = JSON.stringify([agentId, page, reload]);
    const directoryView = directory?.key === directoryKey ? directory : null;

    useEffect(() => {
      const controller = new AbortController();
      hostRemote.cloudSessions(agentId, page, pageSize, controller.signal).then(value => {
        if (controller.signal.aborted) return;
        if (value?.agentId !== agentId || !Array.isArray(value.items)) {
          setDirectory({ key: directoryKey, error: '云端返回的会话范围与当前 Agent 不一致。' });
          return;
        }
        setDirectory({ key: directoryKey, value, history: new Map() });
      }, error => {
        if (!controller.signal.aborted) setDirectory({ key: directoryKey, error: error?.message || '云端会话暂不可读取。' });
      });
      return () => controller.abort();
    }, [agentId, page, directoryKey]);

    const requestedSession = dialog?.requested && dialog.key === directoryKey ? dialog.sessionId : '';
    useEffect(() => {
      if (!requestedSession) return;
      const controller = new AbortController();
      const record = value => setDirectory(previous => {
        if (previous?.key !== directoryKey) return previous;
        const history = new Map(previous.history);
        if (value) history.set(requestedSession, { partial: value.partial,
          items: value.items.map(({ runId, status, updatedAt, startedAt, durationMs, failureStage, timeline }) => {
            const failure = failedEvent({ timeline });
            return { runId, status, updatedAt, startedAt, durationMs, stage: stageLabel(failureStage || failure?.failureStage),
              errorCode: failure?.errorCode };
          }) });
        else history.delete(requestedSession);
        return { ...previous, history };
      });
      hostRemote.cloudTurns(agentId, requestedSession, controller.signal).then(value => {
        if (controller.signal.aborted) return;
        if (value?.agentId !== agentId || value.sessionId !== requestedSession || !Array.isArray(value.items)
          || value.items.some(item => typeof item?.runId !== 'string' || !item.runId || !Array.isArray(item.timeline))) {
          record(null);
          setReport({ sessionId: requestedSession, error: '云端返回的运行事件与所选会话不一致。' });
          return;
        }
        record(value);
        if (dialog.history) {
          const match = value.items.find(item => (!dialog.onlyAbnormal || abnormal.has(item.status))
            && matches(dialog.keyword, requestedSession, item.runId));
          setSelectedRunId(match?.runId || '');
        }
        setReport({ sessionId: requestedSession, value });
      }, error => {
        if (!controller.signal.aborted) {
          record(null);
          setReport({ sessionId: requestedSession, error: error?.message || '云端运行事件暂不可读取。' });
        }
      });
      return () => controller.abort();
    }, [agentId, directoryKey, requestedSession]);

    const open = (sessionId, runId, history = false) => {
      setReport(null);
      diagnosisForTurns.current.clear();
      setSelectedRunId(runId || '');
      setDialog({ key: directoryKey, sessionId, history, onlyAbnormal, keyword, requested: directoryView.history.has(sessionId) });
    };
    const close = () => { setDialog(null); setReport(null); setSelectedRunId(''); diagnosisForTurns.current.clear(); };
    const copyRun = async runId => {
      try {
        await navigator.clipboard.writeText(runId);
        setCopyStatus('已复制 Turn ID');
      } catch {
        setCopyStatus('复制失败，请选中 Turn ID 手动复制。');
      }
    };
    const directoryItems = directoryView?.value?.items || [];
    const history = directoryView?.history;
    const rows = directoryItems.flatMap(row => sessionRows(row, history.get(row.sessionId)));
    const unclassifiedCount = rows.filter(row => !Object.hasOwn(statusLabels, row.turn?.status)).length;
    const keyword = query.trim().toLowerCase();
    const filtered = rows.filter(({ turn, sessionId }) => (!onlyAbnormal || abnormal.has(turn?.status)
      || (showUnclassified && !Object.hasOwn(statusLabels, turn?.status))) && matches(keyword, sessionId, turn?.runId));
    const historyOptions = directoryItems.filter(row => !onlyAbnormal || showUnclassified || hasLatestStatus(row) || history.has(row.sessionId));
    const emptyTitle = !directoryItems.length ? '暂无可读取的云端会话' : keyword ? '本页没有符合筛选条件的 Turn 或会话'
      : unclassifiedCount === directoryItems.length ? '本页运行状态待核对'
      : onlyAbnormal ? '已读取的 Turn 中未发现异常' : '本页暂无记录';
    const current = report?.sessionId === requestedSession ? report : null;
    const turns = current?.value?.items || [];
    const turn = turns.find(item => item.runId === selectedRunId);
    const failure = failedEvent(turn);
    const badge = status => h('span', { className: 'ak-cloud-turn-status', 'data-abnormal': abnormal.has(status) || undefined }, statusLabel(status));
    const diagnosisKey = JSON.stringify([agentId, requestedSession, selectedRunId]);
    const readOnlyDetail = turn ? h('div', { className: 'ak-cloud-turn-drawer' },
      h('section', { className: 'ak-observe-drawer-section' }, h('h3', null, '运行信息'),
        h('div', { className: 'ak-cloud-turn-facts' }, h('code', null, turn.runId), badge(turn.status),
        turn.startedAt ? h('span', null, '开始于 ' + operationalDate(turn.startedAt)) : null,
        Number.isFinite(turn.durationMs) ? h('span', null, `${turn.durationMs} ms`) : null),
        abnormal.has(turn.status) ? h(FailureDetails, { requestId: turn.requestId || failure?.requestId,
          failureStage: turn.failureStage || failure?.failureStage }) : null),
      h('section', { className: 'ak-observe-drawer-section' }, h('h3', null, '已读取的 Turn 事件'),
        Note(null, (dataSources[current.value.source] || '事件来源待核对') + ' · ' + turn.timeline.length + ' 条事件'),
        turn.timeline?.length ? h('ol', { className: 'ak-cloud-turn-events' }, turn.timeline.map((event, index) =>
          h('li', { key: index }, h('small', null, index + 1), h('span', null, eventLabels[event.kind] || '运行事件'),
            event.status ? h('span', null, statusLabel(event.status)) : null,
            stageLabel(event.failureStage) ? h('span', null, stageLabel(event.failureStage)) : null,
            event.errorCode ? h('code', null, event.errorCode) : null,
            event.at ? h('time', null, operationalDate(event.at)) : null))) : Note(null, '该 Turn 没有可展示的运行事件。')),
      h(LocalTrace, { key: 'trace-' + diagnosisKey, agentId, sessionId: requestedSession, runId: turn.runId, summary: turn.localTrace }),
      h('section', { className: 'ak-observe-drawer-section' }, h('h3', null, '云端官方诊断'), Note(null, '当前会话事件接口未提供官方诊断。')),
      abnormal.has(turn.status) && hostRemote.cloudTurnDiagnosis ? h(TurnDiagnosis, { key: diagnosisKey, agentId, sessionId: requestedSession,
        partial: current.value.partial || turn.timeline.length > 24,
        runId: turn.runId, previous: diagnosisForTurns.current.get(diagnosisKey), onResult: result => diagnosisForTurns.current.set(diagnosisKey, result) }) : null) : null;

    return h('div', { className: 'ak-cloud-turns' },
      h('div', { className: 'ak-cloud-turn-toolbar' },
        h('h3', null, '会话运行记录'),
        Switch({ label: '本页仅看异常 Turn', title: '依据运行状态筛选。云端暂未提供业务和质量异常标记。', checked: onlyAbnormal, onChange: event => setOnlyAbnormal(event.target.checked) }),
        Input({ type: 'search', placeholder: '搜索本页 Turn ID / Session ID', 'aria-label': '搜索本页 Turn ID 或 Session ID', value: query, onChange: event => setQuery(event.target.value) }),
        Button({ variant: 'outline', size: 'sm', onClick: () => setReload(value => value + 1) }, '刷新会话')),
      h('div', { className: 'ak-cloud-turn-toolbar' },
        historyOptions.length ? Select({ value: '', 'aria-label': '查看指定会话的历史 Turn', onChange: event => {
          const sessionId = event.target.value;
          if (historyOptions.some(row => row.sessionId === sessionId)) open(sessionId, '', true);
        } }, h('option', { value: '', disabled: true }, '按会话查看历史…'),
        historyOptions.map(row => h('option', { key: row.sessionId, value: row.sessionId },
          row.sessionId + (history.has(row.sessionId) ? ' · 已读取' : '')))) : null,
        Note(null, '搜索和筛选覆盖本页各会话的最近一轮及已读取的历史。更早的异常需按会话读取。'),
        history?.size ? Note({ role: 'status' }, '本页已读取 ' + history.size + ' 个会话的历史'
          + ([...history.values()].some(row => row.partial) ? '，其中有部分事件缺失。' : '。')) : null),
      unclassifiedCount > 0 ? h('div', { className: 'ak-cloud-turn-toolbar' },
        Note({ role: 'status' }, `本页有 ${unclassifiedCount} 个会话的最近运行状态待核对。`),
        onlyAbnormal ? Switch({ label: '查看待核对会话', checked: showUnclassified, onChange: event => setShowUnclassified(event.target.checked) }) : null) : null,
      copyStatus ? Note({ role: 'status' }, copyStatus) : null,
      !directoryView ? Note({ role: 'status' }, '正在读取云端会话…') : directoryView.error
        ? Note({ role: 'alert', tone: 'danger' }, directoryView.error)
        : filtered.length ? h('div', { className: 'ak-cloud-turn-table' }, h('table', { className: 'studio-tbl' },
          h('thead', null, h('tr', null, ['Turn ID', 'Session ID', '状态', '异常信息', '时间', '耗时', '操作'].map(label => h('th', { key: label, scope: 'col' }, label)))),
          h('tbody', null, filtered.map(({ sessionId, turn }) => h('tr', { key: JSON.stringify([sessionId, turn?.runId]) },
            h('td', null, turn?.runId ? h('div', { className: 'ak-cloud-turn-latest' },
              h('code', null, turn.runId), Button({ variant: 'ghost', size: 'sm', 'aria-label': `复制 Turn ID ${turn.runId}`,
                disabled: typeof navigator?.clipboard?.writeText !== 'function', onClick: () => copyRun(turn.runId) }, '复制')) : null),
            h('td', null, h('code', null, sessionId)),
            h('td', null, badge(turn?.status)),
            h('td', null, abnormal.has(turn?.status) ? [turn.stage, turn.errorCode].filter(Boolean).join(' · ') || '待核对' : '— —'),
            h('td', null, turn?.startedAt ? '开始 ' + operationalDate(turn.startedAt) : turn?.updatedAt ? '更新 ' + operationalDate(turn.updatedAt) : '— —'),
            h('td', null, Number.isFinite(turn?.durationMs) ? turn.durationMs + ' ms' : '— —'),
            h('td', null, Button({ variant: 'ghost', size: 'sm', onClick: () => open(sessionId, turn?.runId) }, abnormal.has(turn?.status) ? '查看异常 Turn' : '查看 Turn')))))))
          : h(EmptyState, { title: emptyTitle, action: directoryItems.length && (onlyAbnormal || keyword)
            ? Button({ variant: 'outline', onClick: () => { setOnlyAbnormal(false); setQuery(''); } }, '查看本页全部运行') : null }),
      directoryView?.value && (page > 1 || directoryView.value.hasMore)
        ? h('div', { className: 'ak-cloud-turn-pager' },
          Button({ size: 'sm', disabled: page === 1, onClick: () => setPage(value => value - 1) }, '上一页'),
          h('span', null, `第 ${page} 页`),
          Button({ size: 'sm', disabled: !directoryView.value.hasMore, onClick: () => setPage(value => value + 1) }, '下一页')) : null,
      dialog?.key === directoryKey ? h(ResourceDialog, { key: dialog.requested ? 'detail' : 'confirmation', title: dialog.requested ? '云端 Turn 详情' : '确认读取云端 Turn', detail: dialog.sessionId,
        placement: 'right', onClose: close }, h('div', { className: 'ak-cloud-turn-drawer' },
        !dialog.requested ? h('div', null,
          h('p', null, '从 AgentEngine 读取当前凭证有权访问的会话运行状态和事件，在 Studio 只读展示。'),
          h('p', null, '仅读取所选会话的最多 100 条运行和工具事件，并核对本机 Trace。关闭详情后，历史摘要保留至刷新或翻页。'),
          Button({ variant: 'outline', onClick: close }, '取消'), ' ',
          Button({ variant: 'primary', onClick: () => setDialog({ ...dialog, requested: true }) }, '读取并查看'))
          : !current ? Note({ role: 'status' }, '正在从云端读取运行事件…') : current.error ? Note({ role: 'alert', tone: 'danger' }, current.error)
            : h('div', { className: 'ak-cloud-turn-drawer' },
              current.value.partial ? Note({ tone: 'warn', role: 'status' }, '云端当前仅返回部分事件。') : null,
              dialog.history && !selectedRunId && turns.length ? Note({ role: 'status' }, '已读取的历史中没有符合当前筛选条件的 Turn。可手动选择其他轮次。') : null,
              turns.length ? Select({ value: selectedRunId, 'aria-label': '选择云端 Turn', onChange: event => setSelectedRunId(event.target.value) },
                h('option', { value: selectedRunId && !turn ? selectedRunId : '', disabled: true }, selectedRunId && !turn ? '当前 Turn 的事件不可读取' : '选择 Turn'),
                turns.map(item => h('option', { key: item.runId, value: item.runId }, `${statusLabel(item.status)} · ${item.runId}`)))
                : h(EmptyState, { title: '这个会话暂无可读取的 Turn 事件' }),
              readOnlyDetail))) : null);
  };
}
