import { createFormKit } from '../components/form-kit.mjs';
import { deploymentLocationLabel } from '../state/deployment.mjs';
import { operationalDate } from '../state/operational-data.mjs';
import { createAgentPublicationLog, publicationStages as stages, publicationStepState } from './agent-publication-log.mjs';

const names = Object.fromEntries(stages.map(([id, name]) => [id, name]));
const publicationTone = { succeeded: 'success', failed: 'danger', unknown: 'signal' };
const statusText = item => item.state === 'succeeded' ? '发布成功'
  : item.state === 'failed' ? '发布失败'
    : item.state === 'unknown' ? '待核对云端结果' : `正在发布 · ${names[item.stage] || names.check}`;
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

export function createAgentPublication({ ui, hostRemote }) {
  const { React: { createElement: h, useEffect, useRef, useState }, Pill, ResourceDialog } = ui;
  const { Button, Note, Section, Select, Summary } = createFormKit(ui);
  const PublicationLog = createAgentPublicationLog({ ui, hostRemote });

  function PublicationComparison({ comparison }) {
    const { running, candidate } = comparison;
    const version = value => value && [value.versionId, value.revision ? `r${value.revision}` : null, value.buildId].filter(Boolean).join(' · ');
    const rows = [
      ['版本', version(running), version(candidate)],
      ['模型', running?.model, candidate.model],
      ['实例资源', resourceText(running?.resources), resourceText(candidate.resources)],
      ['MCP', listText(running?.bindings?.mcpServers), listText(candidate.bindings?.mcpServers)],
      ['技能', listText(running?.bindings?.skills), listText(candidate.bindings?.skills)],
      ['工具', listText(running?.bindings?.tools), listText(candidate.bindings?.tools)],
      ['平台资源', listText(running?.bindings?.platform), listText(candidate.bindings?.platform)],
      ['执行权限', permissionText(running?.permissions), permissionText(candidate.permissions)],
      ...(running?.permissions?.modelAuthorization || candidate.permissions?.modelAuthorization ? [
        ['模型授权方式', authorizationModes[running?.permissions?.modelAuthorization], authorizationModes[candidate.permissions?.modelAuthorization]],
      ] : []),
    ];
    return h('section', { 'aria-label': '发布前配置对比', className: 'ak-publication-comparison' },
      h('table', null,
        h('thead', null, h('tr', null, ['项目', '当前云端', '待发布'].map(label => h('th', { key: label, scope: 'col' }, label)))),
        h('tbody', null, rows.map(([label, before, after]) => h('tr', { key: label, 'data-changed': Boolean(before && after && before !== after) },
          h('th', { scope: 'row' }, label), h('td', null, before || (running ? '待核对' : '尚未部署')), h('td', null, after || '待核对'))))),
      h('p', null, '待发布的执行权限按镜像默认策略显示，实际部署权限以运行时回读为准。'));
  }

  function PublishConfirm({ agentId, agentName, revision, targets, initialTarget, onClose, onStarted }) {
    const [target, setTarget] = useState(initialTarget);
    const [result, setResult] = useState(null);
    const [acknowledged, setAcknowledged] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [retry, setRetry] = useState(0);
    const submitting = useRef(false);
    const requestId = useRef(null);
    const current = result && result.target === target && result.revision === revision && result.retry === retry ? result : null;

    useEffect(() => {
      if (target === '') return;
      const controller = new AbortController(), key = { target, revision, retry };
      hostRemote.preparePublication({ agentId, revision, deploymentId: target }, controller.signal)
        .then(preview => {
          if (preview?.agentId !== agentId || preview.revision !== revision || preview.deploymentId !== target || !preview.previewId) {
            throw new Error('发布检查结果与当前草稿或目标不一致');
          }
          if (!controller.signal.aborted) setResult({ ...key, preview });
        })
        .catch(reason => {
          if (!controller.signal.aborted) setResult({ ...key, error: reason?.message || '发布检查失败' });
        });
      return () => controller.abort();
    }, [agentId, target, revision, retry]);

    function select(next) {
      requestId.current = null;
      setTarget(next); setAcknowledged(false); setError('');
    }
    async function submit() {
      if (!current?.preview || !acknowledged || submitting.current) return;
      submitting.current = true;
      setBusy(true); setError('');
      requestId.current ||= globalThis.crypto.randomUUID();
      try {
        const operation = await hostRemote.publishAgent({
          agentId, revision, deploymentId: target, previewId: current.preview.previewId, requestId: requestId.current,
        });
        if (!operation?.id) throw new Error('发布提交结果待核对，请查看发布记录');
        onStarted(operation.id);
      } catch (reason) {
        setError(reason?.message || '发布提交结果待核对，请查看发布记录');
        if (reason?.code === 'PUBLICATION_PREVIEW_CHANGED') {
          requestId.current = null;
          setAcknowledged(false); setRetry(value => value + 1);
        }
      } finally {
        submitting.current = false;
        setBusy(false);
      }
    }
    const preview = current?.preview;
    const impact = target ? '我已知晓本次发布将原地更新所选云端实例' : '我已知晓本次发布将创建云端实例';
    return h(ResourceDialog, { title: '确认发布至云端', manageFocus: true, onClose: () => { if (!submitting.current) onClose(); } },
      h('div', { className: 'ak-workbench-delivery-review' },
        targets.length ? h('label', null, '目标实例', Select({ 'aria-label': '发布目标', value: target, disabled: busy,
          onChange: event => select(event.target.value) },
        h('option', { value: '', disabled: true }, '请选择目标实例'), targets.map(item => h('option', { key: item.id, value: item.id }, targetName(item))))) : null,
        Summary({ rows: [['Agent', agentName], ...(!preview?.comparison ? [['草稿版本', `r${revision}`]] : []),
          ...(preview ? [
            ['部署位置', deploymentLocationLabel(preview)],
            ['发布方式', target ? '原地全量更新' : '创建云端实例'],
            ...(!preview.comparison ? [
              ['实例规格', resourceText(preview.resources)],
              ...(preview.platformVersionId ? [['当前运行版本', preview.platformVersionId]] : []),
            ] : []),
          ] : [])] }),
        preview?.comparison ? h(PublicationComparison, { comparison: preview.comparison }) : null,
        target !== '' && !current ? Note({ role: 'status' }, '正在核对发布目标…') : null,
        preview ? Note({ tone: target ? 'warn' : undefined }, target ? '更新可能短暂影响正在运行的会话。此操作会保留所选实例。'
          : '发布会创建云端实例，资源费用以平台计费为准。') : null,
        current?.error || error ? Note({ role: 'alert', tone: 'danger' }, error || current.error) : null,
        preview ? h('label', { className: 'ak-publication-consent' },
          h('input', { type: 'checkbox', checked: acknowledged, disabled: busy, onChange: event => setAcknowledged(event.target.checked) }), impact) : null,
        h('div', { className: 'ak-workbench-row' },
          Button({ variant: 'outline', disabled: busy, onClick: onClose }, '取消'),
          current?.error ? Button({ variant: 'ghost', disabled: busy, onClick: () => setRetry(value => value + 1) }, '重新检查') : null,
          Button({ variant: 'primary', disabled: busy || !acknowledged || !preview, onClick: submit }, busy ? '正在提交…' : '确认发布'))));
  }

  function PublicationPanel({ agentId, revision, startedId, onComplete, onView, onPublish }) {
    const [result, setResult] = useState(null);
    const [logId, setLogId] = useState('');
    const [error, setError] = useState('');
    const [refresh, setRefresh] = useState(0);
    const [reconciling, setReconciling] = useState(false);
    const notified = useRef('');
    const rows = result?.agentId === agentId ? result.items : [];
    const latest = rows.find(item => item.id === startedId) || rows[0];
    useEffect(() => {
      const controller = new AbortController();
      let timer;
      const read = async () => {
        let interval = 3500;
        try {
          const { items } = await hostRemote.agentPublications(agentId, controller.signal);
          if (controller.signal.aborted) return;
          setResult({ agentId, items });
          if (items.some(item => item.state === 'running') || (startedId && !items.some(item => item.id === startedId))) interval = 850;
          setError('');
        } catch (reason) {
          if (!controller.signal.aborted) setError(reason?.message || '暂时无法读取发布记录');
        } finally {
          if (!controller.signal.aborted) timer = setTimeout(read, interval);
        }
      };
      void read();
      return () => { controller.abort(); clearTimeout(timer); };
    }, [agentId, startedId, refresh]);
    useEffect(() => {
      if (latest?.state !== 'succeeded' || notified.current === latest.id) return;
      notified.current = latest.id;
      onComplete?.();
    }, [latest, onComplete]);

    const log = rows.find(item => item.id === logId);
    const cursor = Math.max(0, stages.findIndex(([id]) => id === latest?.stage));
    const title = latest ? statusText(latest) : startedId ? '正在读取发布进度…' : '将当前草稿发布至云端';
    const successful = latest?.state === 'succeeded';
    const canPublish = (!latest && !startedId) || latest?.state === 'failed' || (successful && latest.revision !== revision);
    async function reconcile() {
      if (reconciling || !latest?.deploymentId) return;
      setReconciling(true); setError('');
      try {
        if (latest.deploymentState === 'CREATE_UNKNOWN') await hostRemote.reconcileDeployment(latest.deploymentId);
        else await hostRemote.refreshDeployment(latest.deploymentId);
        setRefresh(value => value + 1);
      } catch (reason) { setError(reason?.message || '暂未核对到云端结果'); }
      finally { setReconciling(false); }
    }

    return h('div', { className: 'ak-publication-sections' },
      Section({ title: '发布流程', className: 'ak-workbench-card', 'data-studio-publication': latest?.id || undefined,
        action: latest ? Button({ variant: 'outline', size: 'sm', onClick: () => setLogId(latest.id) }, '查看日志') : null },
        h('div', { className: 'ak-publication-flow' },
          h('div', { className: 'ak-publication-header' },
            h('strong', { role: 'status' }, title),
            successful && latest.cloudAgentId ? Button({ variant: 'outline', size: 'sm',
              onClick: () => onView({ ...latest, id: latest.deploymentId }) }, '查看云端部署') : null,
            latest?.state === 'unknown' && latest.deploymentId ? Button({ variant: 'outline', size: 'sm', onClick: reconcile, disabled: reconciling }, '核对部署结果') : null,
            canPublish
              ? Button({ variant: successful ? 'outline' : 'primary', size: 'sm', onClick: onPublish }, latest?.state === 'failed' ? '重新检查发布' : '发布至云端') : null),
          latest || startedId ? h('ol', { className: 'ak-publication-steps', 'aria-label': '发布阶段' }, stages.map(([id, name, detail], index) => {
            const step = publicationStepState(latest, index);
            return h('li', { key: id, 'data-stage': id, 'data-progress': step, 'aria-current': index === cursor && !successful ? 'step' : undefined },
              h('span', { className: 'ak-publication-node', 'aria-hidden': true }, step === 'done' ? '✓' : step === 'failed' ? '!' : step === 'unknown' ? '…' : step === 'running' ? h('span', { className: 'af-spinner' }) : index + 1),
              h('strong', null, name), h('small', null, detail));
          })) : null,
          latest?.failure?.message ? Note({ tone: latest.state === 'failed' ? 'danger' : 'warn' }, latest.failure.message) : null,
          error ? Note({ role: 'alert', tone: 'warn' }, error) : null)),
      rows.length ? Section({ title: '发布记录', className: 'ak-workbench-card', meta: `最近 ${rows.length} 条` },
        h('div', { className: 'studio-table-scroll' }, h('table', { className: 'studio-tbl', 'aria-label': '发布记录' },
          h('thead', null, h('tr', null, ['版本', '状态', '云端实例', '开始时间', '操作'].map(label => h('th', { key: label, scope: 'col' }, label)))),
          h('tbody', null, rows.map(item => h('tr', { key: item.id, 'data-publication-state': item.state },
            h('td', null, `r${item.revision}`, item.platformVersionId ? h('small', { className: 'ak-publication-version' }, `云端 ${item.platformVersionId}`) : null),
            h('td', null, h(Pill, { tone: publicationTone[item.state] }, statusText(item))), h('td', null, item.cloudAgentId || '—'),
            h('td', null, operationalDate(item.createdAt)), h('td', null, Button({ variant: 'ghost', size: 'sm', onClick: () => setLogId(item.id) }, '日志')))))))) : null,
      log ? h(PublicationLog, { key: log.id, log, status: statusText(log), onClose: () => setLogId('') }) : null);
  }

  return { PublishConfirm, PublicationPanel };
}
