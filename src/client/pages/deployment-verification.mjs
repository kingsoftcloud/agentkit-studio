import { createFormKit } from '../components/form-kit.mjs';
import { deliveryDate } from '../state/deployment.mjs';

const statuses = {
  pending: '等待核对', passed: '通过', failed: '未通过', unconfirmed: '结果待核对',
};
const hasValue = value => typeof value === 'string' && value.length > 0;
const manifestDigest = /^[a-f0-9]{64}$/;

export function createDeploymentVerificationPanel({ ui, hostRemote }) {
  const { React: { createElement: h, useEffect, useRef, useState }, ResourceDialog } = ui;
  const { Button, CheckCard, Field, Note, Summary, TextArea } = createFormKit(ui);

  return function DeploymentVerificationPanel({ record, cloudAgentId = record?.cloudAgentId, logicalAgentId = record?.formalReleaseLogicalAgentId,
    releaseSubmissionEnabled, onViewRelease, disabled }) {
    const rollbackToReleaseId = record?.rollbackToReleaseId;
    const [open, setOpen] = useState(false);
    const [input, setInput] = useState('');
    const [expected, setExpected] = useState('');
    const [items, setItems] = useState([]);
    const [loading, setLoading] = useState(false);
    const [running, setRunning] = useState(false);
    const [error, setError] = useState('');
    const [cloudState, setCloudState] = useState(null);
    const [releaseCapability, setReleaseCapability] = useState(null);
    const [release, setRelease] = useState(null);
    const [acknowledged, setAcknowledged] = useState(false);
    const scope = JSON.stringify([cloudAgentId, logicalAgentId, rollbackToReleaseId, record?.id, record?.buildId, record?.versionId, record?.environment,
      record?.state, releaseSubmissionEnabled === true]);
    const selectedScope = useRef(scope);
    const request = useRef(null);
    const activePreview = useRef(null);
    useEffect(() => {
      if (selectedScope.current !== scope) {
        selectedScope.current = scope;
        setOpen(false);
        setInput('');
        setExpected('');
        setItems([]);
        setLoading(false);
        setRunning(false);
        setError('');
        setCloudState(null);
        setReleaseCapability(null);
        setRelease(null);
        setAcknowledged(false);
      }
      return () => {
        request.current?.controller.abort();
        request.current = null;
        activePreview.current = null;
      };
    }, [scope]);

    const belongsToDeployment = item => item && item.cloudAgentId === cloudAgentId && Object.hasOwn(statuses, item.status)
      && (record ? item.deploymentId === record.id : item.source === 'cloud');
    const releaseAgentId = logicalAgentId || cloudAgentId;
    const canCheckRelease = record?.state === 'READY' && releaseSubmissionEnabled === true
      && typeof hostRemote.cloudReleaseHistory === 'function'
      && typeof hostRemote.previewDeploymentRelease === 'function' && typeof hostRemote.submitDeploymentRelease === 'function';
    const releaseEligible = item => Boolean(canCheckRelease && releaseCapability === 'available'
      && cloudState === 'available' && belongsToDeployment(item) && item.status === 'passed'
      && item.source === 'cloud' && item.current === true && item.buildId === record.buildId
      && item.deploymentVersion === record.versionId && item.environment === record.environment
      && hasValue(item.id) && hasValue(item.runId) && hasValue(item.versionId) && manifestDigest.test(item.manifestSha256));
    const evidence = items.slice(0, 5).find(releaseEligible);
    const releasing = ['checking', 'submitting'].includes(release?.status);
    const writeInFlight = () => ['verify', 'submit-release'].includes(request.current?.kind);
    function startRequest(kind) {
      request.current?.controller.abort();
      const operation = { kind, controller: new AbortController() };
      request.current = operation;
      return operation;
    }
    function endRequest(operation) {
      if (request.current !== operation) return false;
      request.current = null;
      return true;
    }
    function close() {
      if (writeInFlight()) return;
      request.current?.controller.abort();
      setOpen(false);
      setInput('');
      setExpected('');
      setRelease(null);
      setAcknowledged(false);
      activePreview.current = null;
    }

    async function checkReleaseCapability(signal) {
      try {
        const history = await hostRemote.cloudReleaseHistory(releaseAgentId, signal);
        if (history?.agentId !== releaseAgentId) return 'unavailable';
        if (history.promotionPaused === true && !rollbackToReleaseId) return 'paused';
        return history.routeSubmissionEnabled === true ? 'available' : 'unsupported';
      } catch { return 'unavailable'; }
    }

    async function load() {
      if (writeInFlight() || selectedScope.current !== scope) return;
      const operation = startRequest('history');
      const { controller } = operation;
      setOpen(true);
      setLoading(true);
      setError('');
      setCloudState(null);
      setReleaseCapability(null);
      setRelease(null);
      setAcknowledged(false);
      activePreview.current = null;
      try {
        const [result, capability] = await Promise.all([
          record ? hostRemote.deploymentVerifications(record.id, controller.signal)
            : hostRemote.cloudDeploymentVerifications(cloudAgentId, controller.signal),
          canCheckRelease ? checkReleaseCapability(controller.signal) : null,
        ]);
        if (!controller.signal.aborted) {
          setItems((result?.items || []).filter(belongsToDeployment));
          setCloudState(result?.cloudUnavailable ? 'unavailable' : result?.cloudAvailable ? 'available' : 'unsupported');
          setReleaseCapability(capability);
        }
      } catch (reason) {
        if (!controller.signal.aborted) setError(reason?.message || '无法读取验证记录。');
      } finally {
        if (endRequest(operation)) setLoading(false);
      }
    }

    async function verify(event) {
      event.preventDefault();
      if (!record || disabled || request.current || selectedScope.current !== scope
        || cloudState === 'unavailable' || !input.trim() || !expected.trim()) return;
      const operation = startRequest('verify');
      const { controller } = operation;
      setRunning(true);
      setError('');
      try {
        const result = await hostRemote.verifyDeployment({ deploymentId: record.id, buildId: record.buildId, deploymentVersion: record.versionId,
          idempotencyKey: `studio-verification-${crypto.randomUUID()}`, input: input.trim(), expectedOutput: expected.trim(),
        }, controller.signal);
        if (controller.signal.aborted) return;
        if (!belongsToDeployment(result) || result.buildId !== record.buildId || result.deploymentVersion !== record.versionId) {
          setError('验证回执暂无法确认，请刷新记录核对。');
          return;
        }
        setItems(previous => [result, ...previous.filter(item => item.id !== result.id)]);
        setInput('');
        setExpected('');
      } catch (reason) {
        if (!controller.signal.aborted) setError(reason?.message || '验证结果暂无法确认，请刷新记录核对。');
      } finally {
        if (endRequest(operation)) setRunning(false);
      }
    }

    function releaseRequest(item) {
      return { deploymentId: record.id, ...(logicalAgentId ? { logicalAgentId } : {}), verificationId: item.id,
        ...(rollbackToReleaseId ? { rollbackToReleaseId } : {}) };
    }
    function matchesRelease(result, item) {
      return result?.deploymentId === record.id && result.logicalAgentId === releaseAgentId
        && (result.rollbackToReleaseId || undefined) === (rollbackToReleaseId || undefined)
        && result.candidateAgentId === cloudAgentId && result.buildId === item.buildId && result.versionId === item.versionId
        && result.manifestSha256 === item.manifestSha256 && result.environment === item.environment && result.verificationId === item.id
        && Number.isSafeInteger(result.expectedGeneration) && result.expectedGeneration >= (rollbackToReleaseId ? 1 : 0) && result.weight === 100
        && Number.isSafeInteger(result.generation) && result.generation > result.expectedGeneration
        && (result.state === 'ready' ? hasValue(result.proof)
          : hasValue(result.releaseId) && (['pending', 'applied'].includes(result.state)
            || (result.state === 'failed' && result.failureCode === 'RELEASE_ROUTE_FENCED' && hasValue(result.failedAt))));
    }
    async function publish(item, preview, retryAfterReleaseId = preview?.retryAfterReleaseId) {
      if (disabled || loading || request.current || selectedScope.current !== scope || !releaseEligible(item)
        || (preview && (preview !== activePreview.current || (preview.expectedGeneration > 0 && !acknowledged)))) return;
      const operation = startRequest(preview ? 'submit-release' : 'preview-release');
      const { signal } = operation.controller;
      activePreview.current = null;
      setAcknowledged(false);
      setRelease({ status: preview ? 'submitting' : 'checking', item, preview });
      try {
        const payload = { ...releaseRequest(item), ...(retryAfterReleaseId ? { retryAfterReleaseId } : {}) };
        const result = await (preview
          ? hostRemote.submitDeploymentRelease({ ...payload, proof: preview.proof }, signal)
          : hostRemote.previewDeploymentRelease(payload, signal));
        if (signal.aborted) return;
        if (!matchesRelease(result, item)
          || result.retryAfterReleaseId !== retryAfterReleaseId
          || (preview && (result.state === 'ready' || result.generation !== preview.generation
            || result.expectedGeneration !== preview.expectedGeneration))) {
          setRelease({ status: 'error', item, message: '发布结果暂无法确认，请重新核对当前状态。' });
          return;
        }
        if (result.state === 'ready') activePreview.current = result;
        setRelease({ status: result.state, item, preview: result });
      } catch (reason) {
        if (!signal.aborted) setRelease({ status: 'error', item, message: reason?.message || '暂无法核对发布，请稍后重试。' });
      } finally {
        endRequest(operation);
      }
    }
    const releaseDetails = release?.preview;
    const releaseRecorded = ['pending', 'applied', 'failed'].includes(release?.status);
    const releaseAction = rollbackToReleaseId ? '回滚' : '发布';
    const releaseSection = (release || evidence) ? h('section', { className: 'ak-observe-drawer-section', 'aria-label': '确认' + releaseAction },
      h('h3', null, releaseAction),
      release?.status === 'checking' ? Note({ role: 'status' }, '正在核对部署与发布状态…') : null,
      release?.status === 'submitting' ? Note({ role: 'status' }, '正在提交' + releaseAction + '…') : null,
      release?.status === 'pending' ? Note({ role: 'status' }, releaseAction + '已提交，正在等待云端确认切流。') : null,
      release?.status === 'applied' ? Note({ role: 'status' }, releaseAction + '已生效，候选版本承接 100% 流量。') : null,
      release?.status === 'failed' ? Note({ role: 'alert', tone: 'danger' }, '云端已确认这次切流失败，线上流量保持原分配。') : null,
      release?.message ? Note({ role: 'alert', tone: 'danger' }, release.message) : null,
      releaseDetails ? Summary({ rows: [
        ['逻辑 Agent', releaseDetails.logicalAgentId], ['候选实例', releaseDetails.candidateAgentId],
        ['部署环境', releaseDetails.environment], ...(record.region ? [['区域', record.region]] : []),
        ['部署版本', releaseDetails.versionId],
        ['冻结构建', releaseDetails.buildId], ['验证 Run', release.item.runId],
        ['发布代次', String(releaseDetails.generation)],
        ...(rollbackToReleaseId ? [['回滚至历史发布', rollbackToReleaseId]] : []),
        ['目标流量', rollbackToReleaseId ? '100%（回滚）' : '100%（全量发布）'],
        ...(releaseDetails.releaseId ? [['发布记录', releaseDetails.releaseId]] : []),
      ] }) : null,
      release?.status === 'ready' && releaseDetails.expectedGeneration > 0
        ? CheckCard({ checked: acknowledged, title: '我已知晓候选版本生效后将承接全部流量',
          onChange: event => setAcknowledged(event.target.checked) }) : null,
      h('div', { className: 'ak-cloud-turn-toolbar' },
        !release && evidence ? Button({ variant: 'primary', disabled: disabled || loading || running,
          onClick: () => publish(evidence) }, '核对' + releaseAction) : null,
        release?.status === 'ready' ? Button({ variant: 'primary', disabled: disabled || running || (releaseDetails.expectedGeneration > 0 && !acknowledged),
          onClick: () => publish(release.item, releaseDetails) }, '确认' + releaseAction) : null,
        release?.status === 'error' || release?.status === 'pending' ? Button({ variant: 'outline', disabled: disabled || running,
          onClick: () => publish(release.item) }, releaseRecorded ? '刷新' + releaseAction + '状态' : '重新核对' + releaseAction) : null,
        release?.status === 'failed' ? Button({ variant: 'outline', disabled: disabled || running,
          onClick: () => publish(release.item, undefined, releaseDetails.releaseId) }, '核对重试' + releaseAction) : null,
        releaseRecorded && onViewRelease ? Button({ variant: 'ghost', onClick: () => onViewRelease(record, releaseDetails) }, '查看云端发布记录') : null)) : null;

    return h('div', null, Button({ size: 'sm', variant: 'ghost', disabled, onClick: load }, '业务验证'),
      open && selectedScope.current === scope ? h(ResourceDialog, { title: '业务验证', placement: 'right', onClose: close },
        h('div', { className: 'ak-cloud-turn-drawer' },
          h('section', { className: 'ak-observe-drawer-section', 'aria-label': '验证目标' },
            Summary({ rows: [['云端 Agent', cloudAgentId], ...(record ? [['冻结构建', record.buildId], ['部署环境', record.environment]] : [])] }),
            record ? Note(null, '在当前版本运行一次独立会话。回复与期望文本一致时，验证通过。') : null,
            record ? h('form', { onSubmit: verify },
              Field({ label: '验证输入' }, TextArea({ value: input, maxLength: 2000, rows: 3, required: true, disabled: running || releasing, onChange: event => setInput(event.target.value) })),
              Field({ label: '期望回复' }, TextArea({ value: expected, maxLength: 2000, rows: 2, required: true, disabled: running || releasing, onChange: event => setExpected(event.target.value) })),
              h('div', { className: 'ak-cloud-turn-toolbar' },
                Button({ variant: 'outline', disabled: running || release?.status === 'submitting', onClick: close }, '关闭'),
                Button({ type: 'submit', variant: 'primary', disabled: disabled || loading || running || releasing
                  || cloudState === 'unavailable' || !input.trim() || !expected.trim() }, running ? '验证中…' : '开始一次验证'))) : null),
          error ? Note({ role: 'alert', tone: 'danger' }, error) : null,
          h('section', { className: 'ak-observe-drawer-section', 'aria-label': '验证记录' },
            h('div', { className: 'ak-cloud-turn-toolbar' }, h('h3', null, '验证记录'),
              Button({ size: 'sm', variant: 'ghost', onClick: load, disabled: loading || running || releasing }, '刷新记录')),
            loading ? Note({ role: 'status' }, '正在读取验证记录…') : null,
            !loading && cloudState === 'unavailable' ? Note({ tone: 'danger', role: 'status' }, '暂无法读取云端验证记录，请刷新后重试。') : null,
            !loading && releaseCapability === 'unavailable' ? Note({ tone: 'warn', role: 'status' }, '暂无法核对发布能力，请刷新记录后重试。') : null,
            !loading && releaseCapability === 'paused' ? Note({ tone: 'warn', role: 'status' }, '云端灰度放量已暂停，恢复后可刷新记录并核对发布。') : null,
            !loading && cloudState === 'unsupported' && !error ? Note(null, record ? '当前环境的验证记录保存在本机。' : '当前环境尚未提供云端验证记录。') : null,
            !loading && !items.length && !error && cloudState !== 'unavailable' && (record || cloudState === 'available') ? Note(null, '暂无验证记录') : null,
            items.length ? h('ul', null, items.slice(0, 5).map(item => h('li', { key: item.id },
              h('strong', null, statuses[item.status]),
              h('span', null, ` · ${item.source === 'cloud' ? '云端' : '本机'} · ${item.current ? '当前版本' : item.versionId} · ${deliveryDate(item.completedAt || item.createdAt)}`),
              item.runId ? h('div', null, h('code', null, item.runId)) : null))) : null),
          releaseSection)) : null);
  };
}
