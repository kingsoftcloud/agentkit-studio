import { reportFailure } from '../components/action-error.mjs';
import { createAgentTableControls } from '../components/agent-table.mjs';
import { createFormKit } from '../components/form-kit.mjs';
import { deploymentLocationLabel, LOCAL_SKILL_HOST_NOTICE } from '../state/deployment.mjs';
import { operationalDate } from '../state/operational-data.mjs';
import { createAgentPublicationLog, publicationStages as stages, publicationTrack } from './agent-publication-log.mjs';

import { publicationTitle, publicationStage } from './release-stages.mjs';

const names = Object.fromEntries(stages.map(([id, name]) => [id, name]));
const publicationTone = { succeeded: 'success', failed: 'danger', unknown: 'signal' };
const statusLabels = { running: '发布中', succeeded: '发布成功', failed: '发布失败', unknown: '待核对云端结果' };
const completedAt = item => item.confirmedAt || item.failedAt;
const versionLabel = item => item.platformVersionId || item.targetPlatformVersionId || `r${item.revision}`;
const statusText = item => item.state === 'succeeded' ? '发布成功'
  : item.state === 'failed' ? '发布失败'
    : item.state === 'unknown' ? '待核对云端结果' : `正在发布 · ${names[publicationStage(item)]}`;
const targetName = target => [deploymentLocationLabel(target), target.cloudAgentId].filter(Boolean).join(' · ');
const permissionModes = { 'read-only': '只读', 'workspace-write': '工作区内修改', 'danger-full-access': '完全访问' };
const authorizationModes = { 'cloud-wps': 'WPS 企业授权', environment: '实例凭证' };
const resourceText = value => value && [
  `${value.cpu} 核`, `${value.memoryGiB} GiB`, `${value.maxReplicas > value.replicas ? `${value.replicas}–${value.maxReplicas}` : value.replicas} 副本`,
  value.storageGiB ? `${value.storageGiB} GiB 云盘` : '临时存储',
].join(' · ');
const listText = values => values ? values.join('、') || '无' : undefined;
const permissionText = value => value?.execution && [
  permissionModes[value.execution], value.allowedModes?.length ? '可选 ' + value.allowedModes.map(mode => permissionModes[mode]).join(' / ') : '',
  value.approval ? (value.approval === 'never' ? '不等待人工审批' : '按策略审批') : '',
].filter(Boolean).join(' · ');

export function publicationJustSucceeded(previous, latest, startedId) {
  if (latest?.state !== 'succeeded') return false;
  if (previous?.id === latest.id) return previous.state === 'running' || previous.state === 'unknown';
  return latest.id === startedId;
}

export function createAgentPublication({ ui, hostRemote }) {
  const { React: { createElement: h, useEffect, useRef, useState }, Pill, ResourceDialog } = ui;
  const { Button, Note, Section, Select, Summary } = createFormKit(ui);
  const { Search, Filter, Sort, Pager } = createAgentTableControls(ui);
  const PublicationLog = createAgentPublicationLog({ ui, hostRemote });

  function PublicationComparison({ comparison }) {
    const { running, candidate } = comparison;
    const version = value => value && [value.versionId, value.revision ? `r${value.revision}` : null, value.buildId].filter(Boolean).join(' · ');
    const bindings = [
      ['MCP', 'mcpServers'], ['技能', 'skills'], ['工具', 'tools'], ['平台资源', 'platform'],
    ];
    const rows = [
      ['版本', version(running), version(candidate)],
      ['模型', running?.model, candidate.model],
      ['实例资源', resourceText(running?.resources), resourceText(candidate.resources)],
      ...bindings.map(([label, key]) => [label, listText(running?.bindings?.[key]), listText(candidate.bindings?.[key])]),
      ['执行权限', permissionText(running?.permissions), permissionText(candidate.permissions)],
      ...(running?.permissions?.modelAuthorization || candidate.permissions?.modelAuthorization ? [
        ['模型授权方式', authorizationModes[running?.permissions?.modelAuthorization], authorizationModes[candidate.permissions?.modelAuthorization]],
      ] : []),
    ];
    return h('section', { 'aria-label': '发布前配置对比', className: 'ak-publication-comparison' },
      h('table', null,
          h('thead', null, h('tr', null, ['项目', '当前云端', '待发布'].map(label => h('th', { key: label, scope: 'col' }, label)))),
          h('tbody', null, rows.map(([label, before, after]) => h('tr', { key: label, 'data-changed': Boolean(before && after && before !== after) },
            h('th', { scope: 'row' }, label), h('td', null, before || '待核对'), h('td', null, after || '待核对'))))),
      h('p', null, '执行权限按镜像默认策略展示，以部署后实际生效的权限为准。'));
  }

  function PublishConfirm({ agentId, agentName, revision, targets, initialTarget, sourceCloudAgentId, onClose, onStarted, onRegenerateDraft }) {
    const [target, setTarget] = useState(initialTarget);
    const imported = sourceCloudAgentId ? { sourceCloudAgentId } : {};
    const updating = Boolean(target || sourceCloudAgentId);
    const [result, setResult] = useState(null);
    const [acknowledged, setAcknowledged] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [fallbackMessage, setFallbackMessage] = useState('');
    const [retry, setRetry] = useState(0);
    const submitting = useRef(false);
    const requestId = useRef(null);
    const current = result && result.target === target && result.revision === revision && result.retry === retry ? result : null;

    useEffect(() => {
      if (target === '') return;
      const controller = new AbortController(), key = { target, revision, retry };
      hostRemote.preparePublication({ agentId, revision, deploymentId: target, ...imported }, controller.signal)
        .then(preview => {
          if (preview?.agentId !== agentId || preview.revision !== revision || preview.deploymentId !== target || (sourceCloudAgentId && preview.cloudAgentId !== sourceCloudAgentId) || !preview.previewId) {
            throw new Error('发布检查结果与当前草稿或目标不一致');
          }
          if (!controller.signal.aborted) { setResult({ ...key, preview }); setError(''); }
        })
        .catch(reason => {
          if (controller.signal.aborted) return;
          if (reason?.code === 'DEPLOYMENT_CLOUD_DELETED' && !sourceCloudAgentId) {
            setTarget(null);
            setFallbackMessage('原云端实例已不存在，已切换为创建新的云端实例，请确认后发布。');
            setError('');
            setRetry(value => value + 1);
            return;
          }
          const error = reason?.message || '发布检查失败';
          setResult({ ...key, error, errorCode: reason?.code });
          ui.showError?.(error);
        });
      return () => controller.abort();
    }, [agentId, target, revision, retry, sourceCloudAgentId]);

    function select(next) {
      requestId.current = null;
      setTarget(next); setAcknowledged(false); setError(''); setFallbackMessage('');
    }
    async function submit() {
      if (!current?.preview || !acknowledged || submitting.current) return;
      submitting.current = true;
      setBusy(true); setError('');
      requestId.current ||= globalThis.crypto.randomUUID();
      try {
        const operation = await hostRemote.publishAgent({
          agentId, revision, deploymentId: target, ...imported, previewId: current.preview.previewId, requestId: requestId.current,
        });
        if (!operation?.id) throw new Error('发布提交结果待核对，请查看发布记录');
        onStarted(operation.id);
      } catch (reason) {
        reportFailure(ui.showError, setError, reason?.message || '发布提交结果待核对，请查看发布记录');
        if (['DEPLOYMENT_PERMISSION_DENIED', 'DEPLOYMENT_PERMISSION_UNVERIFIED',
          'DEPLOYMENT_IAM_ROLE_MISSING', 'DEPLOYMENT_IAM_ROLE_CHECK_DENIED', 'DEPLOYMENT_IAM_ROLE_UNVERIFIED',
          'CLOUD_CREDENTIALS_INVALID', 'CLOUD_CREDENTIALS_MISSING', 'CLOUD_SUBACCOUNT_REQUIRED', 'CLOUD_IDENTITY_UNVERIFIED'].includes(reason?.code)) {
          setResult({ target, revision, retry, error: reason.message });
          setAcknowledged(false);
          requestId.current = null;
        } else if (reason?.code === 'PUBLICATION_PREVIEW_CHANGED') {
          requestId.current = null;
          setAcknowledged(false); setRetry(value => value + 1);
        }
      } finally {
        submitting.current = false;
        setBusy(false);
      }
    }
    const preview = current?.preview;
    const impact = updating ? '我已知晓本次发布将原地更新所选云端实例'
      : preview?.localModel ? '我同意将所选连接的 API Key 提交给云端，并知晓发布影响' : '我已阅读并知晓上述发布影响';
    const creating = target === null && !sourceCloudAgentId;
    const title = creating ? '服务发布确认：' + agentName : '确认发布至云端';
    return h(ResourceDialog, { title, manageFocus: true, onClose: () => { if (!submitting.current) onClose(); } },
      h('div', { className: 'ak-publication-confirm', 'data-first-publish': creating || undefined,
        'data-local-model': preview?.localModel ? true : undefined },
        h('div', { className: 'ak-workbench-delivery-review ak-publication-fields', 'aria-busy': target !== '' && !current },
          targets.length && target !== null ? h('label', null, '目标实例', Select({ 'aria-label': '发布目标', value: target, disabled: busy,
            onChange: event => select(event.target.value) },
          h('option', { value: '', disabled: true }, '请选择目标实例'), targets.map(item => h('option', { key: item.id, value: item.id }, targetName(item))))) : null,
          creating ? preview && h('div', { className: 'ak-first-publication' },
            [['部署位置', deploymentLocationLabel(preview)], ['实例资源', resourceText(preview.resources || preview.comparison?.candidate?.resources)],
              ...(preview.localModel ? [['模型连接', preview.localModel]] : [])]
              .map(([label, value]) => h('div', { key: label }, h('strong', null, label), h('div', null, value || '待核对'))))
            : h('div', { className: 'ak-publication-update' },
              h('div', { className: 'ak-publication-target' },
                h('div', null, h('strong', null, agentName), preview ? h('span', null, '原地全量更新') : null),
                preview ? h('div', null, deploymentLocationLabel(preview)) : null),
              Summary({ rows: [...(!preview?.comparison ? [['草稿版本', `r${revision}`]] : []),
                ...(preview ? [
                  ...(sourceCloudAgentId ? [['原云端实例', sourceCloudAgentId]] : []),
                  ...(preview.releaseId ? [['运行时版本', preview.releaseId]] : []),
                  ...(!preview.comparison ? [
                    ['实例规格', resourceText(preview.resources)],
                    ...(preview.platformVersionId ? [['当前运行版本', preview.platformVersionId]] : []),
                  ] : []),
                ] : [])] }),
              preview?.comparison ? h(PublicationComparison, { comparison: preview.comparison }) : null),
          target !== '' && !current ? Note({ role: 'status' }, '正在核对发布目标…') : null,
          preview?.comparison?.candidate?.bindings?.skills?.length > 0
            ? Note({ tone: 'warn' }, updating ? '原地更新沿用当前镜像。' : '', LOCAL_SKILL_HOST_NOTICE) : null,
          preview && sourceCloudAgentId ? Note({ tone: 'warn' }, '将按本地草稿全量更新原实例。云端定义未导入模型和资源绑定，请核对本地绑定，避免覆盖云端配置。')
            : preview ? Note({ tone: updating ? 'warn' : undefined }, updating ? '更新可能短暂影响正在运行的会话。此操作会保留所选实例。'
            : '发布会创建云端实例，资源费用以平台计费为准。') : null,
          current?.error || error ? Note({ role: 'alert', tone: 'danger' }, error || current.error) : null,
          fallbackMessage ? Note({ role: 'status', tone: 'warn' }, fallbackMessage) : null),
        h('label', { className: 'ak-publication-consent' },
          h('input', { type: 'checkbox', checked: acknowledged, disabled: busy || !preview, onChange: event => setAcknowledged(event.target.checked) }), impact),
        h('div', { className: 'ak-workbench-row' },
          Button({ variant: 'outline', disabled: busy, onClick: onClose }, '取消'),
          current?.error ? Button({ variant: 'ghost', disabled: busy, onClick: () => { setError(''); setRetry(value => value + 1); } }, '重新检查') : null,
          current?.errorCode === 'PUBLICATION_PREVIEW_CHANGED' && sourceCloudAgentId && onRegenerateDraft
            ? Button({ variant: 'outline', disabled: busy, onClick: () => onRegenerateDraft({ deploymentId: target || null }) }, '重新生成草稿') : null,
          Button({ variant: 'primary', disabled: busy || !acknowledged || !preview, onClick: submit }, busy ? '正在提交…' : '确认发布'))));
  }

  function PublicationPanel({ agentId, startedId, onComplete, onView, onViewCloud, runningVersion }) {
    const [result, setResult] = useState(null);
    const [logId, setLogId] = useState('');
    const [error, setError] = useState('');
    const [refresh, setRefresh] = useState(0);
    const [reconciling, setReconciling] = useState(false);
    const [query, setQuery] = useState('');
    const [statusFilter, setStatusFilter] = useState('all');
    const [versionFilter, setVersionFilter] = useState('all');
    const [sort, setSort] = useState({ key: 'started', ascending: false });
    const [pageSize, setPageSize] = useState(20);
    const [page, setPage] = useState(1);
    const previousPublication = useRef(null);
    const rows = result?.agentId === agentId ? result.items : [];
    const latest = startedId ? rows.find(item => item.id === startedId) : rows[0];
    useEffect(() => {
      const controller = new AbortController();
      let timer;
      const read = async () => {
        let interval;
        try {
          const { items, total } = await hostRemote.agentPublications(agentId, controller.signal, 100);
          if (controller.signal.aborted) return;
          setResult({ agentId, items, total });
          if (items.some(item => item.state === 'running') || (startedId && !items.some(item => item.id === startedId))) interval = 850;
          else if (items[0]?.state === 'unknown' && items[0].retryReadUntil > Date.now()) interval = 5000;
          setError('');
        } catch (reason) {
          if (!controller.signal.aborted) {
            setError(reason?.message || '暂时无法读取发布记录');
            if (startedId) interval = 3500;
          }
        } finally {
          if (!controller.signal.aborted && interval) timer = setTimeout(read, interval);
        }
      };
      void read();
      return () => { controller.abort(); clearTimeout(timer); };
    }, [agentId, startedId, refresh]);
    useEffect(() => {
      if (!latest) return;
      const previous = previousPublication.current;
      previousPublication.current = latest;
      if (publicationJustSucceeded(previous, latest, startedId)) onComplete?.(latest.id, latest.deploymentId);
      else if (latest.id === startedId && latest.state === 'failed'
        && (previous?.id !== latest.id || previous.state !== latest.state)) onComplete?.(latest.id);
    }, [latest, startedId, onComplete]);

    const log = rows.find(item => item.id === logId);
    const successful = latest?.state === 'succeeded';
    const versions = [...new Set(rows.map(versionLabel))];
    // #23858: "待核对云端结果" is surfaced inside "发布中" so stock records in
    // the internal unknown state stay findable; the state itself and the
    // 核对部署结果 action are untouched.
    const statusMatches = (item, filter) => filter === 'all'
      || (filter === 'running' ? item.state === 'running' || item.state === 'unknown' : item.state === filter);
    const filtered = rows.filter(item => item.id.toLowerCase().includes(query.trim().toLowerCase())
      && statusMatches(item, statusFilter)
      && (versionFilter === 'all' || versionLabel(item) === versionFilter));
    const dateFor = item => sort.key === 'ended' ? completedAt(item) : item.createdAt;
    const sorted = filtered.sort((a, b) => {
      const first = Date.parse(dateFor(a) || ''), second = Date.parse(dateFor(b) || '');
      if (!Number.isFinite(first)) return Number.isFinite(second) ? 1 : 0;
      if (!Number.isFinite(second)) return -1;
      return (first - second) * (sort.ascending ? 1 : -1);
    });
    const currentPage = Math.min(page, Math.max(1, Math.ceil(sorted.length / pageSize)));
    const timelineSort = (key, label) => Sort({ label, ascending: sort.key === key ? sort.ascending : undefined,
      onClick: () => { setSort({ key, ascending: sort.key === key ? !sort.ascending : false }); setPage(1); } });
    const cloudRecords = onViewCloud ? Button({ variant: 'outline', size: 'sm', onClick: () => onViewCloud(latest) }, '查看云端发布记录') : null;
    const recordColumns = [
      ['发布 ID'], ['状态', Filter({ label: '筛选发布状态', value: statusFilter,
        onChange: event => { setStatusFilter(event.target.value); setPage(1); },
        options: [['all', '全部状态'], ...Object.entries(statusLabels).filter(([id]) => id !== 'unknown')] })],
      ['发布来源'], ['目标版本', Filter({ label: '筛选目标版本', value: versionFilter,
        onChange: event => { setVersionFilter(event.target.value); setPage(1); }, options: [['all', '全部版本'], ...versions.map(version => [version, version])] })],
      ['历史版本'], ['开始时间', timelineSort('started', '按发布时间排序'), 'started'], ['结束时间', timelineSort('ended', '按结束时间排序'), 'ended'], ['发布人'],
    ];
    async function reconcile() {
      if (reconciling || !latest?.deploymentId) return;
      setReconciling(true); setError('');
      try {
        if (latest.deploymentState === 'CREATE_UNKNOWN') await hostRemote.reconcileDeployment(latest.deploymentId);
        else await hostRemote.refreshDeployment(latest.deploymentId);
        setRefresh(value => value + 1);
      } catch (reason) { reportFailure(ui.showError, setError, reason?.message || '暂未核对到云端结果'); }
      finally { setReconciling(false); }
    }

    return h('div', { className: 'ak-publication-sections' },
      Section({ title: publicationTitle(latest), className: 'ak-workbench-card ak-publication-flow-card', 'data-studio-publication': latest?.id || undefined,
        action: h('div', { className: 'ak-workbench-row' }, cloudRecords,
          latest ? Button({ variant: 'outline', size: 'sm', onClick: () => setLogId(latest.id) }, '查看日志') : null) },
        h('div', { className: 'ak-publication-flow' },
          latest || startedId ? h('div', { className: 'ak-publication-header' },
            h('strong', { role: 'status' }, latest ? statusText(latest) : '正在读取发布进度…'),
            successful && latest.cloudAgentId ? Button({ variant: 'outline', size: 'sm',
              onClick: () => onView({ ...latest, id: latest.deploymentId }) }, '查看云端部署') : null,
            latest?.state === 'unknown' && latest.deploymentId ? Button({ variant: 'outline', size: 'sm', onClick: reconcile, disabled: reconciling }, '核对部署结果') : null) : null,
          latest?.state === 'unknown' && latest.failure?.message ? Note({ role: 'status', tone: 'warn' }, latest.failure.message) : null,
          publicationTrack(ui, latest || (startedId ? { state: 'running', stage: 'check' } : null)),
          latest?.state !== 'unknown' && latest?.failure?.message ? Note({ tone: latest.state === 'failed' ? 'danger' : 'warn' }, latest.failure.message) : null,
          error ? Note({ role: 'alert', tone: 'warn' }, error) : null)),
      Section({ title: '发布记录', className: 'ak-workbench-card ak-publication-records',
        action: Search({ label: '搜索发布 ID', placeholder: '请输入发布 ID', value: query, refreshLabel: '刷新发布记录',
          onChange: event => { setQuery(event.target.value); setPage(1); }, onRefresh: () => setRefresh(value => value + 1) }) },
        h('div', { className: 'studio-table-scroll ak-workbench-table-scroll', tabIndex: 0, role: 'region', 'aria-label': '发布记录表格滚动区域' }, h('table', { className: 'studio-tbl', 'aria-label': '发布记录' },
          h('thead', null, h('tr', null, recordColumns.map(([label, control, key]) => h('th', { key: label, scope: 'col',
            'aria-sort': key && sort.key === key ? (sort.ascending ? 'ascending' : 'descending') : undefined },
          h('div', { className: 'ak-agent-column-heading' }, label, control))))),
          h('tbody', null, sorted.length ? sorted.slice((currentPage - 1) * pageSize, currentPage * pageSize).map(item =>
            h('tr', { key: item.id, 'data-publication-state': item.state },
              h('td', null, Button({ variant: 'ghost', size: 'sm', className: 'ak-agent-text-action ak-publication-id',
                title: item.id, onClick: () => setLogId(item.id) }, item.id)),
              h('td', null, h(Pill, { tone: publicationTone[item.state] }, statusLabels[item.state === 'unknown' ? 'running' : item.state])),
              h('td', null, h(Pill, { tone: 'accent' }, '本地发布')),
              h('td', null, versionLabel(item), runningVersion?.cloudAgentId === item.cloudAgentId && item.platformVersionId
                && runningVersion?.versionId === item.platformVersionId ? h('small', { className: 'ak-publication-version' }, '当前运行') : null),
              h('td', null, item.previousPlatformVersionId || '— —'), h('td', null, operationalDate(item.createdAt)),
              h('td', null, operationalDate(completedAt(item))), h('td', null, item.operator || '— —')))
            : h('tr', null, h('td', { colSpan: recordColumns.length, className: 'ak-agent-table-empty' },
              error && !result ? '发布记录暂不可读' : !result ? '正在读取发布记录…' : rows.length ? '没有匹配的发布记录' : '暂无发布记录'))))),
        result?.total > rows.length ? Note(null, `显示最近 ${rows.length} 条 Studio 发布记录`) : null,
        sorted.length ? Pager({ page: currentPage, pageSize, total: sorted.length, onChange: setPage,
          onSizeChange: size => { setPageSize(size); setPage(1); } }) : null),
      log ? h(PublicationLog, { key: log.id, log, status: statusText(log), onClose: () => setLogId('') }) : null);
  }

  return { PublishConfirm, PublicationPanel };
}
