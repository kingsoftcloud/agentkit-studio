import { breadcrumb } from '../components/breadcrumb.mjs';
import { publicErrorMessage, publicFailureContent, redactDiagnosticText, redactSensitiveText } from '../../diagnostic-text.mjs';
import { createAgentTableControls } from '../components/agent-table.mjs';
import { createFormKit } from '../components/form-kit.mjs';
import { operationalDate } from '../state/operational-data.mjs';

const states = { success: '发布成功', rolled: '已回滚', failed: '失败', publishing: '发布中', rolling: '回滚中' };
const sources = { studio: 'Studio', console: '控制台' };
const kinds = { text: '文本', json: '结构化配置', value: '配置值' };
const text = value => typeof value === 'string' || typeof value === 'number' ? String(value) : '';
const name = (labels, value) => Object.hasOwn(labels, value) ? labels[value] : text(value) || '—';
const recordObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const belongs = (data, agentId) => recordObject(data) && (!data.AgentId || data.AgentId === agentId);
const validPage = (data, page, size, field) => data?.Page === page && Number.isSafeInteger(data.Total) && data.Total >= 0
  && data.PageSize === size && Array.isArray(data[field]);

function displayValue(field, value, limit) {
  if (value === undefined) return '未提供';
  // A field path can name the credential even when Before/After are bare strings.
  const parts = field.match(/[\p{L}\p{N}_-]+/gu) || [field];
  if (parts.some(key => publicFailureContent({ [key]: true })[key] !== true)) return '[redacted]';
  const safe = publicFailureContent(value);
  const rendered = typeof safe === 'string' ? safe : JSON.stringify(safe, null, 2);
  return limit === undefined ? redactSensitiveText(rendered) : redactDiagnosticText(rendered, limit);
}

export function createCloudReleaseViews({ ui, hostRemote }) {
  const { React: { createElement: h, useState, useEffect }, ResourceDialog, EmptyState } = ui;
  const { Button, Note, Section } = createFormKit(ui);
  const { Pager, Filter } = createAgentTableControls(ui);
  function useRead(key, read, fallback) {
    const [result, setResult] = useState(null);
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
      if (!key) return;
      const controller = new AbortController();
      Promise.resolve().then(() => read(controller.signal)).catch(error => {
        if (!controller.signal.aborted && error?.code === 'SERVER_ACTION_NOT_REGISTERED' && fallback) return fallback(controller.signal);
        throw error;
      }).then(value => {
        if (!controller.signal.aborted) setResult({ key, attempt, value });
      }, error => {
        if (!controller.signal.aborted) setResult({ key, attempt, error: error?.code === 'SERVER_ACTION_NOT_REGISTERED'
          ? '当前云端环境尚未开放此接口。' : publicErrorMessage(error, '读取失败，请重试。') });
      });
      return () => controller.abort();
    }, [key, attempt]);
    const current = result?.key === key && result.attempt === attempt ? result : null;
    return { data: current?.value, message: !current ? Note({ role: 'status' }, '正在读取…') : current.error
      ? h('div', { className: 'ak-workbench-row' }, Note({ role: 'alert', tone: 'warn' }, current.error),
        Button({ size: 'sm', variant: 'outline', onClick: () => setAttempt(value => value + 1) }, '重试')) : null };
  }
  function usePage() {
    const [page, setPage] = useState(1);
    const [size, setSize] = useState(10);
    const pager = (total, label) => h(Pager, { label, page, total, pageSize: size, onChange: setPage,
      onSizeChange: next => { setSize(next); setPage(1); } });
    return { page, size, pager };
  }
  const table = (label, columns, rows) => h('div', { className: 'studio-table-scroll ak-workbench-version-table' },
    h('table', { className: 'studio-tbl', 'aria-label': label }, h('thead', null, h('tr', null,
      columns.map(col => h('th', { scope: 'col', key: col }, col)))), h('tbody', null, rows)));
  const facts = entries => h('dl', { className: 'ak-workbench-facts' }, entries.filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => h('div', { key: k }, h('dt', null, k), h('dd', null, v))));

  // Keep the shared prefix/suffix readable, including complete Unicode characters.
  function changedText(before, after) {
    const left = Array.from(before), right = Array.from(after);
    const total = Math.min(left.length, right.length);
    let start = 0, end = 0;
    while (start < total && left[start] === right[start]) start++;
    while (end < total - start && left[left.length - end - 1] === right[right.length - end - 1]) end++;
    return [left, right].map(parts => [parts.slice(0, start).join(''),
      h('mark', { key: 'change' }, parts.slice(start, parts.length - end).join('')), parts.slice(parts.length - end).join('')]);
  }
  function changeSection(row, index) {
    const before = displayValue(row.Field, row.Before), after = displayValue(row.Field, row.After);
    const sides = row.Kind === 'text' && typeof row.Before === 'string' && typeof row.After === 'string' && before !== after
      ? changedText(before, after) : [before, after];
    return Section({ key: row.Field + index, title: text(row.Label) || row.Field, meta: name(kinds, row.Kind) },
      h('div', { className: 'ak-workbench-resource-grid ak-release-diff' }, ['变更前', '变更后'].map((label, i) =>
        h('div', { key: label }, h('h4', null, label), h('pre', null, sides[i])))));
  }
  const versionFields = [['VersionName', '版本名'], ['Tag', '标签'], ['BuildStatus', '构建状态'], ['Location', '部署位置'],
    ['Spec', '规格'], ['Summary', '摘要'], ['ParentVersionId', '父版本'], ['ReleaseId', '发布 ID']];
  function VersionDiff({ agentId, from, to, versions, onClose }) {
    const { page, size, pager } = usePage();
    const { data, message } = useRead(JSON.stringify([agentId, from, to, page, size]), async signal => {
      const value = await hostRemote.cloudVersionDiff(agentId, from, to, page, size, signal);
      if (!belongs(value, agentId) || value.FromVersionId !== from || value.ToVersionId !== to || !validPage(value, page, size, 'Changes')
        || !value.Changes.every(row => typeof row?.Field === 'string' && row.Field)) throw Error('版本差异与所选版本或页码不符。');
      return value;
    }, versions && (() => {
      const [before, after] = versions;
      if (before?.VersionId !== from || after?.VersionId !== to || !versions.every(row => belongs(row, agentId))) {
        throw Error('版本摘要与所选版本不符。');
      }
      const Changes = versionFields.filter(([key]) => text(before[key]) !== text(after[key])).map(([Field, Label]) =>
        ({ Field, Label, Kind: 'value', Before: text(before[Field]) || '未提供', After: text(after[Field]) || '未提供' }));
      return { Changes, summaryOnly: true, FromVersionName: before.VersionName, ToVersionName: after.VersionName };
    }));
    return h(ResourceDialog, { title: '版本差异', manageFocus: true, wide: true, onClose },
      facts([['基准版本', data?.FromVersionName || from], ['目标版本', data?.ToVersionName || to]]), message,
      data?.summaryOnly && Note({ role: 'status' }, '云端未开放完整配置对比，以下仅对比版本列表中的摘要字段。'),
      data && (data.Changes.length ? data.Changes.map(changeSection) : h(EmptyState, { title: data.summaryOnly ? '版本摘要没有差异' : data.Total ? '此页暂无变更' : '所选版本没有配置差异' })),
      data && !data.summaryOnly && pager(data.Total, '差异'));
  }

  function ReleaseDetail({ agentId, record, onBack, onLogs }) {
    const [diff, setDiff] = useState(false);
    const { data, message } = useRead(JSON.stringify([agentId, record.ReleaseId]), async signal => {
      const value = await hostRemote.cloudReleaseDetail(agentId, record.ReleaseId, signal);
      const stages = [value?.Build, value?.Deploy, value?.Release].filter(phase => phase != null);
      if (!belongs(value, agentId) || [value.ReleaseId, value.Release?.ReleaseId].some(id => id && id !== record.ReleaseId)
        || !stages.length || !stages.every(phase => recordObject(phase) && (phase.Steps == null || Array.isArray(phase.Steps) && phase.Steps.every(recordObject)))) {
        throw Error('云端返回的发布详情与所选记录不符。');
      }
      return value;
    }, () => {
      if (!belongs(record, agentId)) throw Error('发布记录与所选 Agent 不符。');
      return { summaryOnly: true };
    });
    const from = data?.FromVersionId || data?.Release?.FromVersionId || record.FromVersionId;
    const to = data?.VersionId || data?.Release?.VersionId || record.VersionId;
    const distinct = typeof from === 'string' && typeof to === 'string' && from && to && from !== to;
    const stageFacts = stage => facts([['状态', text(stage.Status || stage.ReleaseState)], ['开始时间', stage.StartedAt && operationalDate(stage.StartedAt)],
      ['结束时间', stage.FinishedAt && operationalDate(stage.FinishedAt)], ['当前步骤', text(stage.CurrentStep)], ['失败步骤', text(stage.FailedStep)],
      ['失败子步骤', text(stage.FailedSubStep)], ['错误码', text(stage.ErrorCode)], ['摘要', redactDiagnosticText(stage.Message || stage.ErrorMessage)],
      ['耗时', Number.isFinite(stage.DurationMs) ? stage.DurationMs + ' ms' : null], ['构建版本', text(stage.VersionName)],
      ['部署策略', text(stage.Strategy)], ['发布流量', Number.isFinite(stage.TrafficPercentage) ? stage.TrafficPercentage + '%' : null],
      ['尝试次数', stage.Attempt], ['允许重试', typeof stage.Retryable === 'boolean' ? (stage.Retryable ? '是' : '否') : null]]);
    return h('div', { className: 'ak-workbench-subview' },
      breadcrumb(h, { parent: '云端发布记录', current: record.ReleaseId, onBack }),
      Section({ title: '发布详情', meta: record.ReleaseId }, facts([['目标版本', record.VersionName || to],
        ['来源', record.ReleaseSource && name(sources, record.ReleaseSource)], ['发布人', text(record.Publisher)], ['状态', record.ReleaseState && name(states, record.ReleaseState)],
        ['开始时间', record.StartAt && operationalDate(record.StartAt)], ['结束时间', record.EndAt && operationalDate(record.EndAt)]]), message),
      data?.summaryOnly && Note({ role: 'status' }, '云端未开放分阶段详情，仅展示已读取的记录摘要。'),
      data?.summaryOnly && facts(versionFields.slice(1, -1).map(([field, label]) => [label, redactDiagnosticText(text(record[field]))])),
      data && !data.summaryOnly && [['Build', '构建镜像'], ['Deploy', '部署实例'], ['Release', '发布版本']].map(([key, label]) => {
        const stage = data[key];
        return Section({ key, title: label }, stage ? stageFacts(stage) : Note(null, '暂无阶段记录'),
          Array.isArray(stage?.Steps) && stage.Steps.length ? h('ol', { className: 'ak-release-steps' }, stage.Steps.map((step, i) => h('li',
            { key: i }, h('strong', null, text(step.Title || step.Code) || `步骤 ${i + 1}`), stageFacts(step),
            step.ErrorDetail ? h('details', null, h('summary', null, '查看错误详情'), h('pre', null, displayValue('ErrorDetail', step.ErrorDetail, 8192))) : null))) : null);
      }),
      data && !data.summaryOnly && distinct ? Button({ variant: 'outline', onClick: () => setDiff(true) }, '查看此次发布的版本差异') : null,
      onLogs && Button({ variant: 'ghost', onClick: onLogs }, '查看当前 Pod 日志'),
      diff && distinct && h(VersionDiff, { key: JSON.stringify([agentId, from, to]), agentId, from, to, onClose: () => setDiff(false) }));
  }

  function ReleaseHistory({ agentId, selected, onSelect, onLogs, refreshKey }) {
    const { page, size, pager } = usePage();
    const [query, setQuery] = useState('');
    const [state, setState] = useState('all');
    const [source, setSource] = useState('all');
    const { data, message } = useRead(selected?.ReleaseId ? null : JSON.stringify([agentId, refreshKey, page, size]), async signal => {
      const value = await hostRemote.cloudReleaseHistory(agentId, page, size, signal);
      if (!belongs(value, agentId) || !validPage(value, page, size, 'Items') || !value.Items.every(item => belongs(item, agentId))) {
        throw Error('云端返回的发布记录与所选 Agent 或页码不符。');
      }
      return value;
    }, hostRemote.listCloudAgentVersions && (async signal => {
      const value = await hostRemote.listCloudAgentVersions(agentId, page, signal, size);
      if (!belongs(value, agentId) || value.Page !== page || value.PageSize !== size || !Number.isSafeInteger(value.TotalCount)
        || value.TotalCount < 0 || !Array.isArray(value.Versions)
        || !value.Versions.every(row => belongs(row, agentId) && typeof row.VersionId === 'string' && row.VersionId)) {
        throw Error('平台返回的版本摘要与当前 Agent 或页码不符。');
      }
      return { summaries: value.Versions, Total: value.TotalCount };
    }));
    if (selected?.ReleaseId) return h(ReleaseDetail, { key: selected.ReleaseId, agentId, record: selected, onBack: () => onSelect(null), onLogs });
    if (data?.summaries) return Section({ title: '版本摘要', className: 'ak-workbench-card ak-workbench-version-card' },
      Note({ role: 'status' }, '云端未开放发布历史，以下来自云端版本列表，不含失败尝试和完整回滚记录。'),
      data.summaries.length ? table('云端版本摘要', ['版本', '发布 ID', '创建时间', '摘要'], data.summaries.map(row =>
        h('tr', { key: row.VersionId }, h('td', null, text(row.VersionName) || row.VersionId),
          h('td', null, text(row.ReleaseId) || '—'), h('td', null, operationalDate(row.CreatedAt)),
          h('td', null, redactDiagnosticText(text(row.Summary)) || '—')))) : h(EmptyState, { title: '暂无云端版本' }),
      pager(data.Total, '版本摘要'));
    const needle = query.trim().toLocaleLowerCase();
    const rows = data?.Items.filter(row => (state === 'all' || state === row.ReleaseState) && (source === 'all' || source === row.ReleaseSource)
      && [row.ReleaseId, row.VersionId, row.VersionName, row.Publisher].some(value => text(value).toLocaleLowerCase().includes(needle))) || [];
    return Section({ title: '云端发布记录', className: 'ak-workbench-card ak-workbench-version-card' }, message,
      data && data.Items.length > 0 && h('div', { className: 'ak-workbench-row ak-release-filters' },
        h('input', { type: 'search', className: 'af-input', 'aria-label': '搜索本页发布记录', placeholder: '本页搜索发布 ID、版本或发布人',
          value: query, onChange: e => setQuery(e.target.value) }),
        Filter({ label: '本页发布状态', value: state, options: [['all', '全部状态'], ...Object.entries(states)], onChange: e => setState(e.target.value) }),
        Filter({ label: '本页发布来源', value: source, options: [['all', '全部来源'], ...Object.entries(sources)], onChange: e => setSource(e.target.value) })),
      data && (rows.length ? table('云端发布记录', ['发布 ID / 版本', '发布状态', '来源', '发布人', '开始 / 结束时间', '操作'], rows.map((row, i) =>
        h('tr', { key: row.ReleaseId || i },
          h('td', null, text(row.ReleaseId) || '—', h('small', null, text(row.VersionName || row.VersionId) || '—')),
          h('td', null, name(states, row.ReleaseState), h('small', null, text(row.FailedStep || row.CurrentStep || row.DeployStatus))),
          h('td', null, name(sources, row.ReleaseSource)), h('td', null, text(row.Publisher) || '—'),
          h('td', null, operationalDate(row.StartAt), h('small', null, operationalDate(row.EndAt))),
          h('td', null, row.ReleaseId ? Button({ size: 'sm', variant: 'ghost', onClick: () => onSelect(row) }, '查看发布详情') : '暂无发布详情'))))
        : h(EmptyState, { title: data.Items.length ? '本页没有匹配的发布记录' : data.Total ? '此页暂无发布记录' : '暂无云端发布记录' })),
      data && pager(data.Total, '发布记录'));
  }
  return { ReleaseHistory, VersionDiff };
}
