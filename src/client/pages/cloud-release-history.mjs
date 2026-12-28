import { cloudVersionPages } from '../state/cloud-version-pages.mjs';
import { createAgentPodLogs } from './agent-pod-logs.mjs';
import { breadcrumb } from '../components/breadcrumb.mjs';
import { publicErrorMessage, publicFailureContent, redactDiagnosticText, redactSensitiveText } from '../../diagnostic-text.mjs';
import { agentIcon, agentStatus, createAgentTableControls } from '../components/agent-table.mjs';
import { createFormKit } from '../components/form-kit.mjs';
import { operationalDate } from '../state/operational-data.mjs';

import { cloudStages, pipelineTitle } from './release-stages.mjs';

const states = { success: '发布成功', rolled: '已回滚', failed: '发布失败', publishing: '发布中', rolling: '回滚中', pending: '等待中' };
const statusLabels = { ...states, failed: '失败', succeeded: '成功', running: '进行中', skipped: '已跳过', built: '已构建' };
const instanceLabels = { running: '运行中', stopped: '已停止', failed: '失败', pending: '等待中', terminating: '停止中' };
// #23868: the source column speaks in product terms — Studio-initiated
// releases are 本地发布, console-initiated ones are 云端发布.
const sources = { studio: '本地发布', console: '云端发布' };
const kinds = { text: '文本', json: '结构化配置', value: '配置值' };
const text = value => typeof value === 'string' || typeof value === 'number' ? String(value) : '';
const duration = ms => !Number.isFinite(ms) ? null : ms < 1000 ? ms + ' ms' : ms / 1000 + 's';
const name = (labels, value) => Object.hasOwn(labels, value) ? labels[value] : text(value) || '— —';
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

export function createCloudReleaseViews({ ui, hostRemote, window = globalThis.window }) {
  const { React: { createElement: h, useState, useEffect }, ResourceDialog, EmptyState } = ui;
  const { Button, Note, Section } = createFormKit(ui);
  const { Filter, Pager, Sort } = createAgentTableControls(ui);
  function useRead(key, read, fallback, refreshKey) {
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
    }, [key, attempt, refreshKey]);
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
  const table = (label, columns, rows) => h('div', { className: 'studio-table-scroll ak-workbench-version-table ak-workbench-table-scroll' },
    h('table', { className: 'studio-tbl', 'aria-label': label }, h('thead', null, h('tr', null,
      columns.map((col, index) => h('th', { scope: 'col', key: typeof col === 'object' ? index : col }, col)))), h('tbody', null, rows)));
  const facts = (entries, className = 'ak-workbench-facts') => h('dl', { className }, entries.filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => h('div', { key: k }, h('dt', null, k), h('dd', null, v))));
  function statusBadge(value, labels = statusLabels) {
    const state = text(value).toLowerCase();
    const tone = ['success', 'succeeded', 'built', 'rolled'].includes(state) || (state === 'running' && labels === instanceLabels)
      ? 'ok' : state === 'failed' ? 'danger' : ['running', 'publishing', 'rolling'].includes(state) ? 'run' : 'neutral';
    return agentStatus(h, [Object.hasOwn(labels, state) ? labels[state] : text(value) || '— —', tone]);
  }
  const traffic = value => Number.isFinite(value) ? h('span', { className: 'ak-release-traffic' },
    value >= 0 && value <= 100 && h('progress', { value, max: 100, 'aria-label': '发布流量' }), value + '%') : null;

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

  async function findVersion(agentId, match, signal) {
    for await (const versions of cloudVersionPages(hostRemote, agentId, signal)) {
      const version = versions.find(match);
      if (version) return version;
    }
  }
  function CurrentVersion({ agentId, refreshKey, recovery, observedVersionId }) {
    const { data } = useRead(JSON.stringify([agentId, refreshKey]), signal => findVersion(agentId, row => row.Status === 'current', signal));
    if (recovery) {
      const versionId = observedVersionId || data?.VersionId;
      const label = data?.VersionId === versionId && text(data?.VersionName);
      return versionId ? h('p', { className: 'ak-draft-version' }, '恢复版本：' +
        (label && label !== versionId ? label + ' · ' : '') + versionId + '（线上）') : null;
    }
    return data ? h('span', { title: data.VersionId }, '当前版本 ' + (text(data.VersionName) || data.VersionId)) : null;
  }

  const PodLogs = createAgentPodLogs({ ui, hostRemote });
  function Instances({ agentId }) {
    const [instance, setInstance] = useState(null);
    const [statusFilter, setStatusFilter] = useState('all');
    const { data, message } = useRead(agentId, async signal => {
      const value = await hostRemote.runtimeInstances(agentId, signal);
      if (value?.agentId !== agentId || !Array.isArray(value.records) || !value.records.every(row => typeof row?.name === 'string' && row.name)) {
        throw Error('实例记录与所选智能体不符。');
      }
      return value.records;
    });
    const [ascending, setAscending] = useState(false);
    const records = data || [];
    const statuses = [...new Set([...Object.keys(instanceLabels), ...records.map(row => text(row.Status).toLowerCase()).filter(Boolean)])];
    const filtered = records.filter(row => statusFilter === 'all' || text(row.Status).toLowerCase() === statusFilter)
      .sort((a, b) => ((Date.parse(a.CreatedAt) || 0) - (Date.parse(b.CreatedAt) || 0)) * (ascending ? 1 : -1));
    const hasVersion = records.some(row => text(row.Version));
    return Section({ title: '实例记录', className: 'ak-release-instances', meta: '仅显示当前运行环境' }, message,
      data && table('实例记录', [
        '实例名称',
        h('div', { className: 'ak-agent-column-heading' }, '状态', Filter({ label: '筛选实例状态', value: statusFilter,
          onChange: event => setStatusFilter(event.target.value),
          options: [['all', '全部状态'], ...statuses.map(value => [value, name(instanceLabels, value)])] })),
        ...(hasVersion ? ['版本'] : []),
        h('div', { className: 'ak-agent-column-heading' }, '开始时间', Sort({ label: '按实例开始时间排序', ascending,
          onClick: () => setAscending(value => !value) })), '操作'], filtered.length ? filtered.map(row =>
        h('tr', { key: row.name }, h('td', null, row.name), h('td', null, statusBadge(row.Status, instanceLabels)),
          hasVersion && h('td', null, text(row.Version) || '— —'), h('td', null, operationalDate(row.CreatedAt)),
          h('td', null, Button({ className: 'ak-agent-text-action', size: 'sm', variant: 'ghost', onClick: () => setInstance(row.name) }, '日志'))))
        : h('tr', null, h('td', { colSpan: hasVersion ? 5 : 4, className: 'ak-agent-table-empty' }, statusFilter === 'all'
          ? '暂无实例记录' : '没有匹配的实例', statusFilter !== 'all' &&
          Button({ className: 'ak-agent-text-action', variant: 'ghost', size: 'sm', onClick: () => setStatusFilter('all') }, '清空筛选')))),
      instance && h(ResourceDialog, { title: '实例日志', manageFocus: true, wide: true, onClose: () => setInstance(null) },
        h(PodLogs, { agentId, initialInstance: instance, onClose: () => setInstance(null) })));
  }

  function pipelineView({ stages, elapsed, expanded, setExpanded, showLogs, hasWindow, onLogs, timeline }) {
    // Keep a failed sub-step visible without expanding every later failed stage.
    const status = item => item.Status || item.ReleaseState || 'pending';
    const active = expanded ?? stages.findIndex(stage => status(stage) === 'failed');
    const stage = stages[active];
    const steps = stage?.SubSteps || stage?.Steps || [];
    const stageFacts = item => facts([
      ['开始时间', item.StartedAt && operationalDate(item.StartedAt)], ['结束时间', item.FinishedAt && operationalDate(item.FinishedAt)],
      ['耗时', duration(item.DurationMs)],
      ['当前步骤', text(item.CurrentStep)], ['失败步骤', text(item.FailedStep)],
      ['失败原因', redactDiagnosticText(item.Message || item.ErrorMessage)], ['错误码', redactDiagnosticText(text(item.ErrorCode))],
      ['错误详情', item.FailedSubStep || item.Detail ? displayValue('Detail', item.FailedSubStep || item.Detail, 2048) : null],
      ['构建版本', text(item.VersionName)], ['部署策略', text(item.Strategy)],
      ['发布流量', traffic(item.TrafficPercentage)],
      ['尝试次数', item.Attempt], ['允许重试', typeof item.Retryable === 'boolean' ? (item.Retryable ? '是' : '否') : null],
    ]);
    const detail = stage && !stage.missing && h('section', { className: 'ak-release-stage-detail', 'aria-label': text(stage.Title) + '详情' },
      h('div', { className: 'ak-workbench-row' }, h('strong', null, text(stage.Title)),
        statusBadge(status(stage)), text(stage.Description)),
      stageFacts(stage),
      steps.length > 0 && h('ol', { className: 'ak-release-steps' }, steps.map((step, i) => h('li',
        { key: step.Code || i }, h('div', { className: 'ak-workbench-row' },
          h('strong', null, text(step.Title || step.Code) || '步骤 ' + (i + 1)),
          statusBadge(status(step)),
          step.Status === 'failed' && showLogs && step.Code && Button({ size: 'sm', variant: 'outline',
            'aria-label': '查看日志 · ' + text(step.Title || step.Code), onClick: () => showLogs(step) }, '查看日志')),
        stageFacts(step),
        step.ErrorDetail ? h('details', null, h('summary', null, '查看错误详情'),
          h('pre', null, displayValue('ErrorDetail', step.ErrorDetail, 8192))) : null))),
      !showLogs && onLogs && status(stage) === 'failed' && Button({ size: 'sm', variant: 'outline', onClick: onLogs }, '查看当前运行日志'));
    return h('section', { 'aria-label': '发布流程', className: 'ak-release-pipeline', 'data-timeline': timeline || undefined },
      h('div', { className: 'ak-release-toolbar' },
        h('h3', null, pipelineTitle(elapsed)),
        hasWindow && showLogs && Button({ size: 'sm', variant: 'outline', onClick: () => showLogs() }, '查看日志')),
      h('ol', { className: 'ak-release-track' }, stages.map((item, index) => {
        const progress = item.Progress;
        const state = status(item);
        const title = text(item.Title);
        const current = ['running', 'publishing', 'rolling', 'failed'].includes(state)
          && Number.isSafeInteger(progress?.Index) && Number.isSafeInteger(progress?.Total)
          && progress.Index > 0 && progress.Index <= progress.Total && text(progress.Title);
        const caption = current ? progress.Index + '/' + progress.Total + ' · ' + current : text(item.Description);
        const symbol = ['succeeded', 'success', 'rolled', 'built'].includes(state) ? '✓'
          : state === 'failed' ? '×' : state === 'skipped' ? '–' : ['running', 'publishing', 'rolling'].includes(state) ? '' : index + 1;
        const canExpand = !item.missing && (!timeline || item.SubSteps?.length > 0 || item.Steps?.length > 0 || state === 'failed');
        const stageControl = canExpand ? { type: 'button', className: 'ak-release-stage',
          'aria-label': title + ' · ' + name(statusLabels, state),
          'aria-expanded': index === active, onClick: () => setExpanded(index === active ? -1 : index) }
          : { className: 'ak-release-stage' };
        return h('li', { key: item.Code || index, 'data-status': state },
          h(canExpand ? 'button' : 'div', stageControl,
          h('span', { className: 'ak-release-marker', 'aria-hidden': true }, symbol),
          h('strong', null, title), timeline && !item.missing && statusBadge(state),
          (!timeline || item.missing || caption) && h('span', { className: 'ak-release-caption' }, item.missing ? '暂无阶段记录'
            : !timeline && state === 'skipped' ? '已跳过' : caption || name(statusLabels, state))));
      })),
      detail);
  }

  function ReleaseDetail({ agentId, record, onBack, onLogs, cloud, refreshKey, visible }) {
    const [diff, setDiff] = useState(false);
    const [detailTab, setDetailTab] = useState('instances');
    const [expanded, setExpanded] = useState(null);
    const [logs, setLogs] = useState(null);
    const [poll, setPoll] = useState(0);
    const { data, message } = useRead(JSON.stringify([agentId, record.ReleaseId]), async signal => {
      const value = await hostRemote.cloudReleaseDetail(agentId, record.ReleaseId, signal);
      const legacy = [value?.Build, value?.Deploy, value?.Release].filter(phase => phase != null);
      const stepsValid = steps => steps == null || Array.isArray(steps) && steps.every(recordObject);
      const pipeline = value?.Stages;
      // Activation IDs identify operations. Older delivery rows use pub_<version> and are shared across rollbacks.
      const versionScoped = value?.ReleaseId !== record.ReleaseId && value?.AgentId === agentId && Boolean(record.VersionId)
        && value.VersionId === record.VersionId && value.ReleaseId === 'pub_' + record.VersionId;
      if (!belongs(value, agentId) || (!legacy.length && (value.AgentId !== agentId || !value.ReleaseId || !value.VersionId))
        || (value.ReleaseId && value.ReleaseId !== record.ReleaseId && !versionScoped)
        || (value.Release?.ReleaseId && value.Release.ReleaseId !== record.ReleaseId)
        || (record.VersionId && [value.VersionId, value.Build?.VersionId, value.Release?.VersionId].some(id => id && id !== record.VersionId))
        || (!legacy.length && !pipeline?.length) || !legacy.every(phase => recordObject(phase) && stepsValid(phase.Steps))
        || (pipeline != null && (!Array.isArray(pipeline) || !pipeline.every(stage => recordObject(stage) && text(stage.Title) && stepsValid(stage.SubSteps) && stepsValid(stage.Steps))))) {
        throw Error('云端返回的发布详情与所选记录不符。');
      }
      return { ...value, versionScoped };
    }, () => {
      if (!belongs(record, agentId)) throw Error('发布记录与所选 Agent 不符。');
      return { summaryOnly: true };
    }, JSON.stringify([refreshKey, poll]));
    // Only a matching activation may override the selected row. Release-scoped
    // status and actor can change while the user is viewing the history table.
    const event = data?.ReleaseId === record.ReleaseId ? data : null;
    const previous = event?.FromVersionId || event?.Release?.FromVersionId || record.FromVersionId;
    const state = event?.Status || record.ReleaseState || event?.Release?.Status;
    useEffect(() => {
      if (!visible || !event || !['pending', 'publishing', 'rolling'].includes(state)) return;
      let timer;
      const refresh = () => {
        if (globalThis.document?.hidden) timer = setTimeout(refresh, 5000);
        else setPoll(n => n + 1);
      };
      timer = setTimeout(refresh, 5000);
      return () => clearTimeout(timer);
    }, [visible, event, state]);
    const started = event?.StartedAt || record.StartAt || event?.Release?.StartedAt;
    const ended = event?.Status ? event.FinishedAt : record.EndAt || event?.Release?.FinishedAt;
    const to = data?.VersionId || data?.Release?.VersionId || record.VersionId;
    const lookup = data && !data.summaryOnly && to && hostRemote.listCloudAgentVersions;
    const version = useRead(lookup ? JSON.stringify([agentId, to]) : null, signal => findVersion(agentId, row => row.VersionId === to, signal));
    // A revision parent is not necessarily the previous live version of a release.
    const from = previous || version.data?.ParentVersionId;
    const distinct = typeof from === 'string' && typeof to === 'string' && from && to && from !== to;
    const stages = cloudStages(data);
    // The activation header can be exact even when the server picks the latest
    // deployment by VersionId. A retry must not change a past event's outcome.
    const stepFailed = stages.some(stage => stage.Status === 'failed');
    const versionSteps = data?.versionScoped || (version.data?.ReleaseId && version.data.ReleaseId !== record.ReleaseId)
      || (stepFailed && ['success', 'rolled', 'publishing', 'rolling'].includes(state));
    const failed = state === 'failed' || (stepFailed && !versionSteps);
    const elapsed = !versionSteps && Number.isFinite(event?.DurationMs) && event.DurationMs >= 0 ? event.DurationMs : null;
    const showLogs = onLogs && hostRemote.runtimeLogs && event && !versionSteps ? step => {
      // KLog searches by Keyword and time range. A build can predate the activation,
      // and short steps can have identical, second-resolution start and end times.
      const starts = [started, step?.StartedAt].map(Date.parse).filter(Number.isFinite);
      const ends = [ended, step?.FinishedAt].map(Date.parse).filter(Number.isFinite);
      const startTime = starts.length ? Math.min(...starts) : undefined;
      const endTime = ends.length ? Math.max(...ends) : undefined;
      setLogs({ title: step ? '发布日志 · ' + text(step.Title || step.Code) : '发布日志',
        filter: { stepCode: step?.Code, startTime, endTime: endTime && endTime === startTime ? endTime + 1000 : endTime } });
    } : null;
    // Keep the compact progress strip during polling. Settled records also show each phase's facts.
    const pipeline = data && !data.summaryOnly && pipelineView({ stages, elapsed, expanded, setExpanded, showLogs,
      timeline: !data.Stages?.length || !['pending', 'publishing', 'rolling', 'running'].includes(state),
      hasWindow: Number.isFinite(Date.parse(started)), onLogs });
    const comparison = data && !data.summaryOnly && distinct
      ? Button({ variant: 'outline', onClick: () => setDiff(true) }, previous ? '查看此次发布的版本差异' : '与前序版本对比') : null;
    const environment = !data ? [] : data.summaryOnly
      ? versionFields.slice(1, -1).map(([field, label]) => [label, redactDiagnosticText(text(record[field]))])
      : [['部署位置', text(version.data?.Location)], ['规格', text(version.data?.Spec)],
        ['对话存储', cloud?.storage?.sizeGiB != null ? cloud.storage.sizeGiB + ' GiB' : null],
        ['公网访问', typeof cloud?.network?.publicAccess === 'boolean' ? (cloud.network.publicAccess ? '已开启' : '已关闭') : null],
        ['专有网络', cloud?.network?.vpcName], ['子网', cloud?.network?.subnetName],
        ['发布流量', data.Stages?.length ? traffic(data.Release?.TrafficPercentage) : null]];
    return h('div', { className: 'ak-workbench-subview ak-release-detail' },
      h('div', { className: 'ak-workbench-row ak-release-heading' },
        breadcrumb(h, { parent: '发布记录', current: record.ReleaseId, onBack }),
        state && statusBadge(state)),
      Section({ title: '基本信息', 'aria-label': '发布详情', action: comparison }, facts([
        ['目标版本', record.VersionName || to], ['开始时间', started && operationalDate(started)],
        ['发布人', text(event?.Actor || record.Publisher || event?.Release?.Actor)], ['结束时间', ended && operationalDate(ended)],
        ['发布来源', record.ReleaseSource && name(sources, record.ReleaseSource)], ['耗时', duration(elapsed)],
        ['版本 ID', record.VersionName && record.VersionName !== to ? to : null],
        ['原版本', record.FromVersionName || previous], ...environment,
      ], 'ak-workbench-fields'), message, lookup && version.message,
      data?.summaryOnly && Note({ role: 'status' }, '云端未开放分阶段详情，仅展示已读取的记录摘要。')),
      failed && Note({ role: 'alert', tone: 'warn', className: 'ak-release-warning' }, '本次发布失败。当前服务状态请查看「云端运行」。'),
      logs && h(ResourceDialog, { title: logs.title, manageFocus: true, wide: true, onClose: () => setLogs(null) },
        h(PodLogs, { agentId, release: logs.filter, onClose: () => setLogs(null) })),
      pipeline && versionSteps ? h('details', { className: 'ak-version-steps' },
        h('summary', null, '查看目标版本的部署步骤'),
        Note({ role: 'status' }, '平台按版本返回部署步骤，可能来自另一次发布。请以本页上方的发布状态和时间为准。'),
        pipeline) : pipeline,
      h('nav', { className: 'studio-tabs ak-release-detail-tabs', role: 'tablist', 'aria-label': '发布详情' },
        h('button', { type: 'button', role: 'tab', 'aria-selected': detailTab === 'instances',
          onClick: () => setDetailTab('instances') }, '实例记录'),
        h('button', { type: 'button', role: 'tab', 'aria-selected': detailTab === 'diff',
          disabled: !distinct, onClick: () => { setDetailTab('diff'); if (distinct) setDiff(true); } }, '变更对比')),
      detailTab === 'instances' && onLogs && (data && hostRemote.runtimeInstances ? h(Instances, { agentId })
        : Button({ variant: 'ghost', onClick: onLogs }, '查看当前 Pod 日志')),
      detailTab === 'diff' && !distinct && Note({ role: 'status' }, '当前版本没有可用的变更对比。'),
      diff && distinct && h(VersionDiff, { key: JSON.stringify([agentId, from, to]), agentId, from, to,
        onClose: () => { setDiff(false); setDetailTab('instances'); } }));
  }

  function ReleaseHistory({ agentId, selected, onSelect, onLogs, refreshKey, cloud, visible = true }) {
    const { page, size, pager } = usePage();
    const [query, setQuery] = useState('');
    const [state, setState] = useState('all');
    const [source, setSource] = useState('all');
    const [sort, setSort] = useState(null);
    const [copyStatus, setCopyStatus] = useState('');
    useEffect(() => {
      if (!copyStatus) return;
      const timer = setTimeout(() => setCopyStatus(''), 1800);
      return () => clearTimeout(timer);
    }, [copyStatus]);
    const copyId = async id => {
      try { await window.navigator.clipboard.writeText(id); setCopyStatus('发布 ID 已复制'); }
      catch { setCopyStatus('复制失败，请手动复制发布 ID'); }
    };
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
    if (selected?.ReleaseId) return h(ReleaseDetail, { key: selected.ReleaseId, agentId, record: selected, onBack: () => onSelect(null), onLogs, cloud, refreshKey, visible });
    if (data?.summaries) return Section({ title: '版本摘要', className: 'ak-workbench-card ak-workbench-version-card' },
      Note({ role: 'status' }, '云端未开放发布历史，以下来自云端版本列表，不含失败尝试和完整回滚记录。'),
      data.summaries.length ? table('云端版本摘要', ['版本', '发布 ID', '创建时间', '摘要'], data.summaries.map(row =>
        h('tr', { key: row.VersionId }, h('td', null, text(row.VersionName) || row.VersionId),
          h('td', null, text(row.ReleaseId) || '— —'), h('td', null, operationalDate(row.CreatedAt)),
          h('td', null, redactDiagnosticText(text(row.Summary)) || '— —')))) : h(EmptyState, { title: '暂无云端版本' }),
      pager(data.Total, '版本摘要'));
    const needle = query.trim().toLocaleLowerCase();
    const rows = data?.Items.filter(row => (state === 'all' || state === row.ReleaseState) && (source === 'all' || source === row.ReleaseSource)
      && [row.ReleaseId, row.VersionId, row.VersionName, row.Publisher].some(value => text(value).toLocaleLowerCase().includes(needle))) || [];
    const filter = (title, label, all, choices, value, update) => h('div', { className: 'ak-agent-column-heading' }, title,
      Filter({ label, value, onChange: e => update(e.target.value), options: [['all', all], ...Object.entries(choices)] }));
    if (sort) rows.sort((a, b) => {
      const left = Date.parse(a[sort.key]), right = Date.parse(b[sort.key]);
      if (!Number.isFinite(left) || !Number.isFinite(right)) return Number.isFinite(right) - Number.isFinite(left);
      return sort.ascending ? left - right : right - left;
    });
    const timeColumn = (title, key) => h('div', { className: 'ak-agent-column-heading' }, title,
      Sort({ label: '按' + title + '排序', ascending: sort?.key === key ? sort.ascending : undefined,
        onClick: () => setSort(current => current?.key !== key ? { key, ascending: true } : current.ascending ? { key, ascending: false } : null) }));
    const columns = ['发布 ID', filter('状态', '本页发布状态', '全部状态', states, state, setState),
      filter('发布来源', '本页发布来源', '全部来源', sources, source, setSource),
      '目标版本', '发布人', timeColumn('开始时间', 'StartAt'), timeColumn('结束时间', 'EndAt')];
    const empty = h('tr', { key: 'empty' }, h('td', { colSpan: columns.length, className: 'ak-agent-table-empty' },
      data?.Items.length ? '本页没有匹配的发布记录' : data?.Total ? '此页暂无发布记录' : '暂无云端发布记录'));
    return Section({ title: '云端发布记录', className: 'ak-release-history',
      action: data && data.Items.length > 0 && h('div', { className: 'ak-workbench-row ak-release-filters' },
        h('label', { className: 'ak-agent-search-box' },
          h('input', { type: 'search', className: 'af-input ak-agent-search', 'aria-label': '搜索本页发布记录', placeholder: '本页搜索发布 ID、版本或发布人',
            value: query, onChange: e => setQuery(e.target.value) }),
          agentIcon(h, 'search'))) }, message,
      copyStatus && h('span', { className: 'studio-toast', role: 'status' }, copyStatus),
      data && table('云端发布记录', columns, rows.length ? rows.map((row, i) =>
        h('tr', { key: row.ReleaseId || i },
          h('td', null, row.ReleaseId ? h('div', { className: 'ak-release-identity' },
            Button({ className: 'ak-agent-text-action ak-publication-id', size: 'sm', variant: 'ghost', onClick: () => onSelect(row), title: text(row.ReleaseId) }, text(row.ReleaseId)),
            Button({ size: 'sm', variant: 'ghost', 'aria-label': '复制发布 ID ' + row.ReleaseId, title: '复制发布 ID',
              onClick: () => copyId(text(row.ReleaseId)) }, agentIcon(h, 'copy')))
            : '— —'),
          h('td', null, statusBadge(row.ReleaseState, states)),
          h('td', null, h('span', { className: 'ak-release-origin', 'data-source': row.ReleaseSource }, name(sources, row.ReleaseSource))),
          h('td', { title: text(row.VersionId) }, text(row.VersionName || row.VersionId) || '— —',
            row.VersionId && row.VersionId === cloud?.deployment?.observedVersionId && h('span', { className: 'ak-release-live' }, '线上')),
          h('td', null, text(row.Publisher) || '— —'),
          h('td', null, operationalDate(row.StartAt)), h('td', null, operationalDate(row.EndAt)))) : [empty]),
      data && pager(data.Total, '发布记录'));
  }
  return { ReleaseHistory, VersionDiff, CurrentVersion };
}
