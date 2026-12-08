import { createFormKit } from '../components/form-kit.mjs';
import { operationalDate } from '../state/operational-data.mjs';
import { createRunFailureDetails } from '../components/run-failure-details.mjs';

const statusLabels = { failed: '失败', error: '错误', interrupted: '中断', aborted: '中止', resume_failed: '恢复失败', timed_out: '超时', timeout: '超时',
  cancelled: '已取消', canceled: '已取消', completed: '已完成', succeeded: '已完成', success: '已完成', running: '运行中',
  in_progress: '运行中', starting: '启动中', started: '已开始', resuming: '恢复中', pending: '等待中', queued: '排队中', paused: '已暂停',
  waiting: '等待中', awaiting_input: '等待输入', waiting_for_input: '等待输入', waiting_for_approval: '等待审批' };
const abnormal = new Set(['failed', 'error', 'interrupted', 'aborted', 'resume_failed', 'timed_out', 'timeout']);
const eventLabels = { run_status: '运行状态', tool_call: '工具调用', tool_result: '工具结果' };
const pageSize = 20;
const statusLabel = status => statusLabels[status] || '未知';
const hasLatestStatus = row => Object.hasOwn(statusLabels, row.latest?.status);

export function createCloudSessionTurns({ ui, hostRemote, navigator = globalThis.navigator }) {
  const { React: { createElement: h, useEffect, useRef, useState }, EmptyState, ResourceDialog } = ui;
  const { Button, Input, Note, Select, Switch } = createFormKit(ui);
  const FailureDetails = createRunFailureDetails({ React: ui.React, navigator });

  function TurnDiagnosis({ agentId, sessionId, runId, previous, onResult }) {
    const [diagnosis, setDiagnosis] = useState(previous || null);
    const [status, setStatus] = useState('idle');
    const [error, setError] = useState('');
    const request = useRef(null);
    useEffect(() => () => request.current?.abort(), []);

    async function analyze() {
      if (request.current) return;
      const controller = new AbortController();
      request.current = controller;
      setStatus('loading');
      setError('');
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
        Button({ variant: diagnosis ? 'outline' : 'primary', size: 'sm', 'aria-disabled': status === 'loading' || undefined, onClick: analyze },
          status === 'loading' ? '正在分析…' : status === 'error' ? '重试诊断' : diagnosis ? '重新分析' : 'AI 辅助诊断')),
      Note(null, '将本次可读取的运行状态、时间、工具事件类型和错误码发送给 Studio 默认模型。'),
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
    const permitted = useRef(new Set());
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
        setDirectory({ key: directoryKey, value });
      }, error => {
        if (!controller.signal.aborted) setDirectory({ key: directoryKey, error: error?.message || '云端会话暂不可读取。' });
      });
      return () => controller.abort();
    }, [agentId, page, directoryKey]);

    const requestedSession = dialog?.requested ? dialog.sessionId : '';
    useEffect(() => {
      if (!requestedSession) return;
      const controller = new AbortController();
      hostRemote.cloudTurns(agentId, requestedSession, controller.signal).then(value => {
        if (controller.signal.aborted) return;
        if (value?.agentId !== agentId || value.sessionId !== requestedSession || !Array.isArray(value.items)) {
          setReport({ sessionId: requestedSession, error: '云端返回的运行事件与所选会话不一致。' });
          return;
        }
        permitted.current.add(requestedSession);
        setReport({ sessionId: requestedSession, value });
      }, error => {
        if (!controller.signal.aborted) {
          permitted.current.delete(requestedSession);
          setReport({ sessionId: requestedSession, error: error?.message || '云端运行事件暂不可读取。' });
        }
      });
      return () => controller.abort();
    }, [agentId, requestedSession]);

    const open = row => {
      setReport(null);
      setSelectedRunId(row.latest?.runId || '');
      setDialog({ sessionId: row.sessionId, requested: permitted.current.has(row.sessionId) });
    };
    const close = () => { setDialog(null); setReport(null); setSelectedRunId(''); };
    const copyRun = async runId => {
      try {
        await navigator.clipboard.writeText(runId);
        setCopyStatus('已复制 Turn ID');
      } catch {
        setCopyStatus('复制失败，请选中 Turn ID 手动复制。');
      }
    };
    const directoryItems = directoryView?.value?.items || [];
    const unclassifiedCount = directoryItems.filter(row => !hasLatestStatus(row)).length;
    const keyword = query.trim().toLowerCase();
    const filtered = directoryItems.filter(row => (!onlyAbnormal || abnormal.has(row.latest?.status) || (showUnclassified && !hasLatestStatus(row)))
      && (!keyword || [row.latest?.runId, row.sessionId].some(id => id?.toLowerCase().includes(keyword))));
    const emptyTitle = !directoryItems.length ? '暂无可读取的云端会话' : keyword ? '本页没有符合筛选条件的 Turn 或会话'
      : unclassifiedCount === directoryItems.length ? '本页运行状态待核对'
      : onlyAbnormal ? '本页已知状态中未发现异常 Turn' : '本页暂无记录';
    const current = report?.sessionId === requestedSession ? report : null;
    const turns = current?.value?.items || [];
    const turn = turns.find(item => item.runId === selectedRunId);
    const failure = turn?.timeline?.findLast(event => abnormal.has(event.status));
    const badge = status => h('span', { className: 'ak-cloud-turn-status', 'data-abnormal': abnormal.has(status) || undefined }, statusLabel(status));
    const diagnosisKey = JSON.stringify([requestedSession, selectedRunId]);
    const readOnlyDetail = turn ? h('div', { className: 'ak-cloud-turn-drawer' },
      h('section', { className: 'ak-observe-drawer-section' }, h('h3', null, '运行信息'),
        h('div', { className: 'ak-cloud-turn-facts' }, h('code', null, turn.runId), badge(turn.status),
        turn.startedAt ? h('span', null, '开始于 ' + operationalDate(turn.startedAt)) : null,
        Number.isFinite(turn.durationMs) ? h('span', null, `${turn.durationMs} ms`) : null),
        abnormal.has(turn.status) ? h(FailureDetails, { requestId: turn.requestId || failure?.requestId,
          failureStage: turn.failureStage || failure?.failureStage }) : null),
      h('section', { className: 'ak-observe-drawer-section' }, h('h3', null, '已读取的 Turn 事件'),
        turn.timeline?.length ? h('ol', { className: 'ak-cloud-turn-events' }, turn.timeline.map((event, index) =>
          h('li', { key: index }, h('span', null, eventLabels[event.kind] || '运行事件'),
            event.status ? h('span', null, statusLabel(event.status)) : null,
            event.errorCode ? h('code', null, event.errorCode) : null,
            event.at ? h('time', null, operationalDate(event.at)) : null))) : Note(null, '该 Turn 没有可展示的运行事件。')),
      h('section', { className: 'ak-observe-drawer-section' }, h('h3', null, '云端官方诊断'), Note(null, '当前会话事件接口未提供官方诊断。')),
      abnormal.has(turn.status) && hostRemote.cloudTurnDiagnosis ? h(TurnDiagnosis, { key: diagnosisKey, agentId, sessionId: requestedSession,
        runId: turn.runId, previous: diagnosisForTurns.current.get(diagnosisKey), onResult: result => diagnosisForTurns.current.set(diagnosisKey, result) }) : null) : null;

    return h('div', { className: 'ak-cloud-turns' },
      h('div', { className: 'ak-cloud-turn-toolbar' },
        h('h3', null, '会话最近运行'),
        Switch({ label: '本页仅看异常 Turn', checked: onlyAbnormal, onChange: event => setOnlyAbnormal(event.target.checked) }),
        Input({ type: 'search', placeholder: '搜索本页 Turn ID / Session ID', 'aria-label': '搜索本页 Turn ID 或 Session ID', value: query, onChange: event => setQuery(event.target.value) }),
        Button({ variant: 'outline', size: 'sm', onClick: () => setReload(value => value + 1) }, '刷新会话')),
      Note(null, '每页最多读取 20 个会话，展示云端目录返回的最近 Turn。搜索和筛选仅作用于本页。'),
      unclassifiedCount > 0 ? h('div', { className: 'ak-cloud-turn-toolbar' },
        Note({ role: 'status' }, `本页有 ${unclassifiedCount} 个会话的最近运行状态待核对。`),
        onlyAbnormal ? Switch({ label: '查看待核对会话', checked: showUnclassified, onChange: event => setShowUnclassified(event.target.checked) }) : null) : null,
      copyStatus ? Note({ role: 'status' }, copyStatus) : null,
      !directoryView ? Note({ role: 'status' }, '正在读取云端会话…') : directoryView.error
        ? Note({ role: 'alert', tone: 'danger' }, directoryView.error)
        : filtered.length ? h('div', { className: 'ak-cloud-turn-table' }, h('table', { className: 'studio-tbl' },
          h('thead', null, h('tr', null, ['Turn ID', 'Session ID', '状态', 'Turn 更新时间', '操作'].map(label => h('th', { key: label, scope: 'col' }, label)))),
          h('tbody', null, filtered.map(row => h('tr', { key: row.sessionId },
            h('td', null, row.latest?.runId ? h('div', { className: 'ak-cloud-turn-latest' },
              h('code', null, row.latest.runId), Button({ variant: 'ghost', size: 'sm', 'aria-label': `复制 Turn ID ${row.latest.runId}`,
                disabled: typeof navigator?.clipboard?.writeText !== 'function', onClick: () => copyRun(row.latest.runId) }, '复制')) : null),
            h('td', null, h('code', null, row.sessionId)),
            h('td', null, badge(row.latest?.status)),
            h('td', null, operationalDate(row.latest?.updatedAt)),
            h('td', null, Button({ variant: 'ghost', size: 'sm', onClick: () => open(row) }, abnormal.has(row.latest?.status) ? '查看异常 Turn' : '查看 Turn')))))))
          : h(EmptyState, { title: emptyTitle }),
      directoryView?.value && (page > 1 || directoryView.value.hasMore)
        ? h('div', { className: 'ak-cloud-turn-pager' },
          Button({ size: 'sm', disabled: page === 1, onClick: () => setPage(value => value - 1) }, '上一页'),
          h('span', null, `第 ${page} 页`),
          Button({ size: 'sm', disabled: !directoryView.value.hasMore, onClick: () => setPage(value => value + 1) }, '下一页')) : null,
      dialog ? h(ResourceDialog, { key: dialog.requested ? 'detail' : 'confirmation', title: dialog.requested ? '云端 Turn 详情' : '确认读取云端 Turn', detail: dialog.sessionId,
        placement: 'right', onClose: close }, h('div', { className: 'ak-cloud-turn-drawer' },
        !dialog.requested ? h('div', null,
          h('p', null, '从 AgentEngine 读取当前凭证有权访问的会话运行状态和事件，在 Studio 只读展示。'),
          h('p', null, '事件视图包含时间、状态和错误码。'),
          Button({ variant: 'outline', onClick: close }, '取消'), ' ',
          Button({ variant: 'primary', onClick: () => setDialog({ ...dialog, requested: true }) }, '读取并查看'))
          : !current ? Note({ role: 'status' }, '正在从云端读取运行事件…') : current.error ? Note({ role: 'alert', tone: 'danger' }, current.error)
            : h('div', { className: 'ak-cloud-turn-drawer' },
              current.value.partial ? Note({ tone: 'warn', role: 'status' }, '云端当前仅返回部分事件。') : null,
              turns.length ? Select({ value: selectedRunId, 'aria-label': '选择云端 Turn', onChange: event => setSelectedRunId(event.target.value) },
                h('option', { value: selectedRunId && !turn ? selectedRunId : '', disabled: true }, selectedRunId && !turn ? '当前 Turn 的事件不可读取' : '选择 Turn'),
                turns.map(item => h('option', { key: item.runId, value: item.runId }, `${statusLabel(item.status)} · ${item.runId}`)))
                : h(EmptyState, { title: '这个会话暂无可读取的 Turn 事件' }),
              readOnlyDetail))) : null);
  };
}
