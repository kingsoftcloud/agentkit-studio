import { agentStatus, createAgentTableControls, agentIcon } from '../components/agent-table.mjs';
import { createFormKit } from '../components/form-kit.mjs';
import { versionLabel } from '../components/evaluation-sets.mjs';
import { localRunCount, localRunMetrics } from '../components/local-run-metrics.mjs';
import { operationalDate, operationalId, operationalLabel } from '../state/operational-data.mjs';
import { evaluationStates as states } from '../../evaluation-run-list.mjs';

const tabs = [
  { id: 'runs', label: '运行记录' }, { id: 'sets', label: '评测集' }, { id: 'targets', label: '评测目标' },
];
const stateOf = row => String(row?.status || '').toLowerCase();
const runStates = Object.keys(states).filter(id => id !== 'ready'); // ready 仅用于评测目标
const filterLabels = { succeeded: '执行成功', error: '执行错误' };
const setName = row => row.evalset?.version ? versionLabel(row.evalset) : operationalLabel(row.evalset, row.evalsetName || row.evalsetId);
const targetName = row => operationalLabel(row.target, row.targetId || row.target?.id);
const caseCount = row => row.caseCount ?? row.cases?.length;
const totalCases = row => row.summary?.totalCases ?? row.summary?.total ?? row.progress?.total;
const missing = '— —';

function progress(row) {
  const sum = row.summary || {};
  const done = row.progress?.current ?? (sum.passedCases ?? sum.passed ?? 0) + (sum.failedCases ?? sum.failed ?? 0) + (sum.skipped ?? 0);
  return Number.isFinite(totalCases(row)) ? `${done}/${totalCases(row)}` : missing;
}

function score(row) {
  if (Number.isFinite(row.score ?? row.summary?.score)) return row.score ?? row.summary.score;
  const passed = row.summary?.passedCases ?? row.summary?.passed;
  if (!['succeeded', 'passed', 'completed', 'partial', 'failed'].includes(stateOf(row)) || !Number.isFinite(passed) || !totalCases(row)) return missing;
  return (100 * passed / totalCases(row)).toFixed(1);
}

export function createLocalEvaluationView(ui) {
  const { React: { createElement: h, useState }, StudioSubnav, EmptyState } = ui;
  const { Button } = createFormKit(ui);
  const { Table, Search, Filter, Sort, Pager } = createAgentTableControls(ui);
  const status = row => agentStatus(h, states[stateOf(row)] || [row.status || missing, 'neutral']);

  return function LocalEvaluationView({ runList, evalsets, sets, targets, unavailable, busy, error, message, refresh, onCreate, onOpen, dialogs }) {
    const [tab, setTab] = useState('runs');
    const [catalogSearch, setCatalogSearch] = useState('');
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(20);
    const isRuns = tab === 'runs';
    const label = tabs.find(item => item.id === tab).label;
    const { status: state, order } = runList.query;
    const availableStates = new Set([...runStates, ...runList.statuses]);
    if (state !== 'all') availableStates.add(state);
    const statusOptions = Array.from(availableStates, id => [id, filterLabels[id] || states[id]?.[0] || id]);
    const ascending = order === 'asc';
    const columns = {
      runs: [
        ['评测 ID', row => Button({ className: 'ak-agent-text-action', title: operationalId(row), onClick: () => onOpen(row) }, operationalId(row))],
        ['评测集', setName], ['评测目标', targetName],
        ['状态', status, { control: Filter({ label: '评测状态', value: state, options: [['all', '全部状态'], ...statusOptions],
          onChange: event => runList.change({ status: event.target.value }) }) }],
        ['得分', score, { hint: '优先显示评测记录的得分。本地断言评测按通过用例数占总用例数的百分比计分。' }],
        ['用例', progress, { hint: '已结束用例数 / 总用例数，含跳过的用例。' }],
        ['开始时间', row => operationalDate(row.startedAt || row.createdAt), { ascending,
          control: Sort({ label: '按开始时间排序', ascending, onClick: () => runList.change({ order: ascending ? 'desc' : 'asc' }) }) }],
      ],
      sets: [
        ['评测集', row => Button({ className: 'ak-agent-text-action', title: row.name, onClick: () => sets.open('detail', row) }, row.name)],
        ['版本', row => 'v' + row.version],
        ['用例数', row => caseCount(row) ?? missing], ['更新时间', row => operationalDate(row.updatedAt || row.createdAt)],
        ['操作', row => sets.actions(row)],
      ],
      targets: [
        ['评测目标', row => operationalLabel(row, operationalId(row))], ['Build ID', row => operationalId(row)],
        ['类型', () => '本地 Build'], ['状态', status],
      ],
    }[tab];
    const query = isRuns ? runList.query.q : catalogSearch;
    const search = query.trim().toLowerCase();
    const filtered = isRuns ? [] : (tab === 'sets' ? evalsets : targets).filter(row =>
      !search || [operationalId(row), operationalLabel(row), setName(row), targetName(row), row.sourceFormat, states[stateOf(row)]?.[0], row.status]
        .some(value => String(value || '').toLowerCase().includes(search)));
    const total = isRuns ? runList.total : filtered.length;
    const current = isRuns ? runList.page : Math.min(page, Math.max(1, Math.ceil(total / pageSize)));
    const rows = isRuns ? runList.rows : filtered.slice((current - 1) * pageSize, current * pageSize);
    const stats = runList.stats;
    const metrics = [
      ['运行记录', stats?.total, '本周 ' + localRunCount(stats?.thisWeek), 'runs'],
      ['评测集', evalsets.length, '用例 ' + (evalsets.every(row => Number.isFinite(caseCount(row))) ? evalsets.reduce((n, row) => n + caseCount(row), 0) : missing), 'sets'],
      ['可用目标', targets.length, '本地 Build', 'targets'],
      ['进行中', stats?.active, '失败 ' + localRunCount(stats?.failed), 'runs'],
    ].map(([name, value, detail, key]) => (key === 'runs' ? !stats : unavailable.includes(key))
      ? [name, missing, (key === 'runs' ? runList.loading : busy) ? '读取中…' : '暂不可用'] : [name, localRunCount(value), detail, value]);
    const empty = { runs: '暂无评测记录，可点击“新建评测”开始。', sets: '当前 Agent 暂无评测集，可导入 YAML 或 JSON 文件。', targets: '暂无可用目标，请先为当前 Agent 完成本地构建。' };

    return h('section', { className: 'studio-operational-surface ak-observe ak-observe-workbench ak-local-evaluation', 'aria-label': '本地评测' },
      localRunMetrics(h, '评测指标', metrics),
      h('section', { className: 'ak-observe-table', 'aria-label': '评测目录' },
        h(StudioSubnav, { variant: 'segmented', items: tabs, value: tab, ariaLabel: '本地评测视图',
          onChange: next => { setTab(next); setCatalogSearch(''); setPage(1); } }),
        h('div', { className: 'ak-observe-workbench-toolbar' },
          tab === 'sets' ? sets.tools() : Button({ variant: 'primary', 'aria-label': '新建评测', onClick: () => onCreate(), disabled: unavailable.includes('targets') }, agentIcon(h, 'add'), '新建'),
          Search({ label: '搜索' + label, placeholder: '请输入关键词', value: query, busy: isRuns ? runList.loading : busy,
            onChange: event => { if (isRuns) runList.change({ q: event.target.value }); else { setCatalogSearch(event.target.value); setPage(1); } },
            refreshLabel: '刷新评测', onRefresh: isRuns ? runList.refresh : refresh })),
        !isRuns && unavailable.includes(tab) ? h(EmptyState, { title: busy ? '正在读取' + label : label + '暂不可用' })
          : Table({ label, columns, rows, rowKey: operationalId, busy: isRuns && runList.loading,
            empty: isRuns && runList.error ? '运行记录暂不可用。' : isRuns && runList.pendingPage ? '正在读取运行记录…'
              : search || (isRuns && state !== 'all') ? '没有符合条件的记录。' : empty[tab] }),
        (isRuns || !unavailable.includes(tab)) && total > 0 ? Pager({ page: current, pageSize: isRuns ? runList.query.pageSize : pageSize, total, label,
          onChange: isRuns ? next => runList.change({ page: next }) : setPage,
          onSizeChange: size => { if (isRuns) runList.change({ pageSize: size }); else { setPageSize(size); setPage(1); } } }) : null,
        isRuns && runList.error ? h('p', { role: 'alert', className: 'ak-observe-notice' }, runList.error) : null,
        error ? h('p', { role: 'alert', className: 'ak-observe-notice' }, error) : null,
        message ? h('p', { role: 'status', className: 'ak-observe-notice' }, message) : null),
      dialogs);
  };
}
