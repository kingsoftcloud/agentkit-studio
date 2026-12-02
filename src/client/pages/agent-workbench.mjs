import { createAgentAvatar, createAgentAvatarEditor } from '../components/agent-avatar.mjs';
import { createFormKit } from '../components/form-kit.mjs';
import { operationalDate } from '../state/operational-data.mjs';
import { createAgentBuildComparison } from './agent-build-comparison.mjs';
import { createAgentWorkbenchContext } from './agent-workbench-context.mjs';
import { createCloudDraftRestore } from './cloud-draft-restore.mjs';
import { createCloudReleaseHistory } from './cloud-release-history.mjs';
import { createCloudSessionTurns } from './cloud-session-turns.mjs';
import { createDeploymentVerificationPanel } from './deployment-verification.mjs';

const localTabs = [
  { id: 'define', label: '定义' }, { id: 'delivery', label: '发布' }, { id: 'local-run', label: '本地运行' }, { id: 'context', label: '上下文' },
];
const cloudTabs = [
  { id: 'overview', label: '概览' }, { id: 'versions', label: '版本管理' }, { id: 'cloud-run', label: '云端运行' }, { id: 'automation', label: '自动化' },
];
const versionTabs = [{ id: 'deployments', label: '部署记录' }, { id: 'definition', label: '版本信息' }];
const releaseVersionTabs = [{ id: 'releases', label: '发布记录' }, ...versionTabs];
const runTabs = [{ id: 'sessions', label: '云端会话' }, { id: 'receipts', label: '本机留存凭据' }];
const cloudLabels = { available: '已关联', linked: '已关联', 'not-linked': '未关联', 'selection-required': '待选部署目标', unknown: '状态未知' };
export const agentCloudLabel = status => cloudLabels[status] || cloudLabels.unknown;

const agentId = agent => agent?.metadata?.id || agent?.id || '';
const targetLabel = target => [target.environment, target.region, target.cloudAgentId || target.name || target.id].filter(Boolean).join(' · ');
const bindingLabel = item => typeof item === 'string' ? item : item?.name || item?.resourceId || item?.id;
const bindingSummary = items => (Array.isArray(items) ? items : []).map(bindingLabel).filter(Boolean).join('、');

export function createAgentWorkbenchPage({ ui, window, hostRemote, actions, document = globalThis.document }) {
  const { React: { createElement: h, useEffect, useMemo, useRef, useState }, EmptyState, StudioSubnav, StudioPageTabs,
    RUNTIME_LABELS, DEPLOYMENT_LABELS, Menu, MenuItemButton, DeliveryPage, ObservabilityPage, AutomationPage, ResourceDialog } = ui;
  const { Button, Note, Section, Select, Summary, Switch } = createFormKit(ui);
  const AgentAvatar = createAgentAvatar(ui);
  const AgentAvatarEditor = createAgentAvatarEditor({ ui, hostRemote, document });
  const AgentBuildComparison = createAgentBuildComparison({ ui, hostRemote });
  const AgentWorkbenchContext = createAgentWorkbenchContext({ ui, hostRemote });
  const CloudDraftRestore = createCloudDraftRestore({ ui, hostRemote });
  const CloudReleaseHistory = createCloudReleaseHistory({ ui, hostRemote });
  const CloudSessionTurns = createCloudSessionTurns({ ui, hostRemote });
  const DeploymentVerification = ResourceDialog && hostRemote.cloudDeploymentVerifications
    ? createDeploymentVerificationPanel({ ui, hostRemote }) : null;
  const deliveryIntents = new Map();

  const facts = rows => h('dl', { className: 'ak-workbench-facts' }, rows.filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([label, value]) => h('div', { key: label }, h('dt', null, label), h('dd', null, value))));
  const fields = rows => h('dl', { className: 'ak-workbench-fields' }, rows.filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([label, value, hint]) => h('div', { key: label }, h('dt', null, label, hint ? h('small', null, hint) : null), h('dd', null, value))));

  function Definition({ agent, target }) {
    const { metadata = {}, spec = {} } = agent;
    const bindings = spec.bindings || {};
    const runtime = spec.runtime?.type;
    const resources = (bindings.plugins || []).map(plugin => plugin.config?.binding?.resource).filter(Boolean);
    const model = bindingSummary(bindings.modelProfileIds?.length ? bindings.modelProfileIds : [bindings.modelProfileId]);
    const prompts = [['系统提示词', spec.instructions?.system], ['任务提示词', spec.instructions?.task]]
      .filter(([, value]) => typeof value === 'string' && value.trim());
    return h('div', { className: 'ak-workbench-definition', 'aria-label': 'Agent 定义内容' },
      Section({ title: '基本信息', className: 'ak-workbench-card' }, fields([
        ['名称', metadata.name, 'Agent 显示名称'], ['运行时', RUNTIME_LABELS[runtime] || runtime, '执行 Agent 的运行时'],
        ['描述', spec.description || metadata.description, 'Agent 的用途说明'],
      ])),
      prompts.map(([label, value]) => Section({ key: label, title: label, className: 'ak-workbench-card ak-workbench-prompt' }, h('pre', null, value))),
      Section({ title: '模型配置', className: 'ak-workbench-card' }, fields([['模型', model || '未配置']])),
      Section({ title: '能力与资源', className: 'ak-workbench-card' }, h('div', { className: 'ak-workbench-resource-grid' },
        h('div', null, h('h4', null, '本地资源与能力'), facts([
          ['MCP 服务', bindingSummary(bindings.mcpServers) || '—'], ['本地技能', bindingSummary(bindings.skills) || '—'],
          ['工具', bindingSummary(bindings.tools) || '—'],
        ])),
        h('div', null, h('h4', null, '云端资源与能力'), facts([
          ['知识库', bindingSummary(resources.filter(resource => resource.kind === 'knowledge-base')) || '—'],
          ['记忆库', bindingSummary(resources.filter(resource => resource.kind === 'memory-instance')) || '—'],
          ['云端技能空间', bindingSummary(resources.filter(resource => resource.kind === 'skill-space')) || '—'],
          ['跨会话记忆', spec.memory?.enabled ? '已开启' : '未开启'],
        ])))),
      target ? Section({ title: '云上部署', className: 'ak-workbench-card' }, facts([
        ['目标', targetLabel(target)], ['实例规格', target.resources?.cpu && target.resources?.memoryGiB
          ? target.resources.cpu + ' 核 · ' + target.resources.memoryGiB + ' GB' : null],
        ['对话存储', target.resources?.storageGiB ? target.resources.storageGiB + ' GiB' : null],
      ])) : null);
  }

  function AgentWorkbenchPage({ initialAgent, refreshKey, onBack, onEdit, onEditManaged, onDeleteLocal, onDeleteManaged, onAvatarUpdated, onRestored,
    deliveryAfterSave, onDeliveryAfterSaveConsumed, initialTab }) {
    const id = agentId(initialAgent);
    const initialCloud = !initialAgent?.metadata?.local;
    const [view, setView] = useState(initialCloud ? 'cloud' : 'local');
    const [tab, setTab] = useState(initialTab || (initialCloud ? 'overview' : 'define'));
    const [versionTab, setVersionTab] = useState(null);
    const [runTab, setRunTab] = useState('sessions');
    const [selection, setSelection] = useState({ agentId: id, deploymentId: initialAgent?.deployment?.id || '' });
    const [detail, setDetail] = useState(null);
    const [request, setRequest] = useState(null);
    const [retry, setRetry] = useState(0);
    const [menuOpen, setMenuOpen] = useState(false);
    const [avatar, setAvatar] = useState(null);
    const [deliveryIntent, setDeliveryIntent] = useState(deliveryIntents.get(initialCloud ? initialAgent?.deployment?.agentId : id) || null);
    const [deliveryReview, setDeliveryReview] = useState(null);
    const [reviewRoute, setReviewRoute] = useState(null);
    const [reviewRetry, setReviewRetry] = useState(0);
    const [completedBuild, setCompletedBuild] = useState(null);
    const [rollback, setRollback] = useState(null);
    const rollbackRequest = useRef(null);
    const consumedDeliverySave = useRef(null);
    const [binding, setBinding] = useState(false);
    const [copyStatus, setCopyStatus] = useState('');
    const [actionError, setActionError] = useState('');

    useEffect(() => {
      const controller = new AbortController();
      const { agentId, deploymentId } = selection;
      hostRemote.agentWorkbench({ agentId, ...(deploymentId ? { deploymentId } : {}) }, controller.signal)
        .then(value => {
          if (controller.signal.aborted) return;
          setDetail(value);
          setRequest({ selection, refreshKey, retry });
        }, reason => {
          if (controller.signal.aborted) return;
          setRequest({ selection, refreshKey, retry, error: reason?.message || '读取 Agent 详情失败' });
        });
      return () => controller.abort();
    }, [selection, refreshKey, retry]);

    const isCurrent = request?.selection === selection && request?.refreshKey === refreshKey && request?.retry === retry;
    const pending = !isCurrent;
    const error = isCurrent ? request.error : '';
    const local = detail?.localAgent;
    const localId = agentId(local);
    const targets = (detail?.deployments || []).filter(item => item.state !== 'DELETED');
    const selectedId = selection.deploymentId || (isCurrent && !error ? detail?.selectedDeploymentId : '') || '';
    const target = isCurrent && !error ? targets.find(item => item.id === detail?.selectedDeploymentId) : null;
    const cloud = isCurrent && !error && detail?.cloudStatus === 'available' ? detail.cloudAgent : null;
    const cloudId = agentId(cloud);
    const frozen = isCurrent && !error ? detail?.frozenAgent : null;
    const cloudStatus = pending ? '正在核对' : cloud && !local ? '云端存在' : agentCloudLabel(error ? 'unknown' : detail?.cloudStatus);
    const builds = (local?.builds || []).filter(item => String(item.status).toUpperCase() === 'SUCCEEDED');
    const currentBuild = builds.find(item => Number(item.revision) === Number(local?.metadata?.revision));
    const displayId = view === 'cloud' && cloudId ? cloudId : localId || id;
    const display = local || cloud || initialAgent;
    const avatarId = localId || target?.agentId || initialAgent?.deployment?.agentId || id;
    const avatarOwner = localId || cloudId;
    const avatarAgent = avatar?.agentId === avatarOwner ? { ...display, avatarUrl: avatar.avatarUrl } : display;
    const runtime = (view === 'cloud' ? cloud?.spec?.runtime?.type : null) || display?.spec?.runtime?.type;
    const revision = local?.metadata?.revision;
    const reviewedBuildId = currentBuild?.id;
    const releaseRestoreSource = local?.metadata?.restoreSource?.type === 'release' ? local.metadata.restoreSource : null;
    const observedRestoreTarget = detail?.restoredReleaseTarget;
    const restoreTarget = releaseRestoreSource && observedRestoreTarget?.cloudAgentId && observedRestoreTarget.environment
      && observedRestoreTarget.cloudAgentId === releaseRestoreSource.cloudAgentId
      && observedRestoreTarget.environment === releaseRestoreSource.environment ? observedRestoreTarget : null;
    const keepsRestoredTarget = !releaseRestoreSource || (restoreTarget && deliveryIntent?.formalReleaseLogicalAgentId === restoreTarget.cloudAgentId);
    const currentIntent = keepsRestoredTarget && deliveryIntent?.guided?.revision === revision ? deliveryIntent : null;
    const localDelivery = useMemo(() => ({
      tab: 'delivery', agentId: localId, section: 'build', ...(currentIntent || {}),
    }), [localId, currentIntent]);
    const targetId = target?.id;
    const ownerId = target?.agentId;
    const deployedBuildId = target?.buildId;
    const cloudDelivery = useMemo(() => ({
      tab: 'delivery', agentId: ownerId, section: 'deploy', deploymentId: targetId, buildId: deployedBuildId,
    }), [ownerId, targetId, deployedBuildId]);
    const localRun = useMemo(() => ({ tab: 'observability', section: 'observe', source: 'local', agentId: localId }), [localId]);
    const cloudRun = useMemo(() => ({ tab: 'observability', section: 'observe', source: 'cloud', agentId: cloudId }), [cloudId]);

    const pickView = next => {
      if (next === view) return;
      setView(next);
      setTab(next === 'local' ? 'define' : 'overview');
      setVersionTab(null);
      setCopyStatus('');
    };
    const chooseTarget = event => {
      const selected = targets.find(item => item.id === event.target.value);
      if (selected) setSelection({ agentId: selected.agentId, deploymentId: selected.id });
    };
    const chat = async () => {
      const chatId = view === 'local' ? localId : cloudId;
      if (!chatId || binding) return;
      setBinding(true);
      try { await actions.bindAgent(chatId); }
      finally { setBinding(false); }
    };
    const deliveryTargets = targets.filter(item => item.cloudAgentId && !item.formalReleaseLogicalAgentId);
    const chooseTab = next => {
      if (next === 'delivery') setDeliveryIntent(deliveryIntents.get(localId) || null);
      setTab(next);
    };
    const startDelivery = (deploymentId, buildId, formalReleaseLogicalAgentId) => {
      const intentId = globalThis.crypto.randomUUID();
      const intent = { guided: { id: intentId, revision }, deploymentId,
        ...(formalReleaseLogicalAgentId ? { formalReleaseLogicalAgentId } : {}),
        ...(buildId ? { section: 'deploy', buildId }
          : { section: 'build', startBuild: { revision, idempotencyKey: 'studio-build-' + intentId } }) };
      deliveryIntents.set(localId, intent);
      setDeliveryIntent(intent);
      setDeliveryReview(null);
      setView('local');
      setTab('delivery');
    };
    const prepareDelivery = () => {
      if (pending || error || !Number.isSafeInteger(revision)) return;
      if (currentIntent) { setView('local'); chooseTab('delivery'); return; }
      if (releaseRestoreSource) {
        if (!restoreTarget) {
          setActionError('暂无法核对原云端 Agent。请切回恢复草稿时使用的云端账号与环境，再刷新核对。');
          return;
        }
        setActionError('');
        setReviewRoute(null);
        setDeliveryReview({ revision, buildId: reviewedBuildId, restoredCloudAgentId: restoreTarget.cloudAgentId, acknowledged: false });
        return;
      }
      if (deliveryTargets.length) {
        const deploymentId = deliveryTargets.some(item => item.id === selectedId) ? selectedId
          : deliveryTargets.length === 1 ? deliveryTargets[0].id : '';
        setReviewRoute(null);
        setDeliveryReview({ revision, buildId: reviewedBuildId, deploymentId, acknowledged: false });
        return;
      }
      startDelivery(undefined, reviewedBuildId);
    };
    useEffect(() => {
      if (!deliveryAfterSave || pending || deliveryAfterSave.agentId !== (localId || id) || consumedDeliverySave.current === deliveryAfterSave) return;
      consumedDeliverySave.current = deliveryAfterSave;
      onDeliveryAfterSaveConsumed?.(deliveryAfterSave);
      if (error || deliveryAfterSave.revision !== revision) {
        setActionError('保存后的草稿版本暂未核对，请刷新后重新发起交付。');
        return;
      }
      prepareDelivery();
    }, [deliveryAfterSave, pending, id, localId, revision, error]);
    const deliveryLabel = currentIntent ? '继续交付' : releaseRestoreSource ? '核对发布目标' : reviewedBuildId ? '部署到云端' : '构建并部署';
    const reviewedRestoredCloudId = deliveryReview?.restoredCloudAgentId;
    const restoredReviewTarget = reviewedRestoredCloudId && restoreTarget?.cloudAgentId === reviewedRestoredCloudId ? restoreTarget : null;
    const reviewTarget = deliveryTargets.find(item => item.id === deliveryReview?.deploymentId);
    const ordinaryReviewCloudId = reviewTarget?.runtime === 'dsh-native' && reviewTarget.deploymentType === 'ManagedRuntime'
      && hostRemote.cloudReleaseHistory ? reviewTarget.cloudAgentId : '';
    const reviewCloudId = reviewedRestoredCloudId ? restoredReviewTarget?.cloudAgentId || '' : ordinaryReviewCloudId;
    const reviewedEnvironment = restoredReviewTarget?.environment || reviewTarget?.environment;
    useEffect(() => {
      if (!reviewCloudId || !hostRemote.cloudReleaseHistory || !isCurrent || error) return;
      const controller = new AbortController();
      hostRemote.cloudReleaseHistory(reviewCloudId, controller.signal).then(result => {
        if (controller.signal.aborted) return;
        const scopeMatches = result?.agentId === reviewCloudId && (!reviewedEnvironment || result.environment === reviewedEnvironment);
        if (!scopeMatches) {
          setReviewRoute({ id: reviewCloudId, request, mode: 'unavailable' });
          return;
        }
        const { effectiveReleaseId: effective, pendingReleaseId: pending, routeSubmissionEnabled } = result;
        const mode = routeSubmissionEnabled === true ? 'formal' : effective || pending ? 'disabled' : 'legacy';
        setReviewRoute({ id: reviewCloudId, request, mode, effective, pending });
      }, reason => {
        if (!controller.signal.aborted) setReviewRoute({ id: reviewCloudId, request,
          mode: reason?.code === 'CLOUD_RELEASE_HISTORY_UNSUPPORTED' ? 'legacy' : 'unavailable' });
      });
      return () => controller.abort();
    }, [reviewCloudId, reviewedEnvironment, reviewRetry, request, isCurrent, error]);
    const hasCurrentReview = isCurrent && reviewRoute?.id === reviewCloudId && reviewRoute?.request === request;
    const reviewChecking = reviewCloudId && hostRemote.cloudReleaseHistory && !hasCurrentReview;
    const reviewMode = hasCurrentReview ? reviewRoute.mode : null;
    const formalReview = reviewMode === 'formal';
    const canStartFormalDelivery = Boolean(formalReview && reviewRoute.effective && !reviewRoute.pending);
    const canStartLegacyDelivery = Boolean(reviewTarget && (!reviewCloudId || reviewMode === 'legacy'));
    const deliveryConsent = canStartFormalDelivery || canStartLegacyDelivery ? (reviewCloudId ? reviewRoute : reviewTarget) : null;
    const deliveryAcknowledged = deliveryConsent && deliveryReview?.acknowledged === deliveryConsent;
    const canConfirmDelivery = deliveryAcknowledged && deliveryReview.revision === revision && !pending && !error;
    const canRetryReview = reviewCloudId && !reviewChecking && (reviewMode === 'unavailable' || reviewMode === 'disabled'
      || (reviewedRestoredCloudId && !canStartFormalDelivery));
    const onBuildCompleted = built => {
      const saved = deliveryIntents.get(localId);
      if (built?.agentId === localId && built.revision === saved?.guided?.revision && built.buildId && saved.guided.id === currentIntent?.guided.id) {
        deliveryIntents.set(localId, { ...saved, startBuild: undefined, buildId: built.buildId, section: 'deploy' });
        setCompletedBuild({ intentId: saved.guided.id, id: built.buildId });
      }
      setRetry(value => value + 1);
    };
    const onBuildRetry = next => {
      const saved = deliveryIntents.get(localId);
      if (next.agentId === localId && next.revision === saved?.guided?.revision && saved.guided.id === currentIntent?.guided.id && saved.startBuild) {
        deliveryIntents.set(localId, { ...saved, startBuild: { revision: next.revision, idempotencyKey: next.idempotencyKey } });
      }
    };
    const onViewDeployment = record => {
      if (record?.agentId !== localId || !record.id || !record.cloudAgentId) return;
      setSelection({ agentId: localId, deploymentId: record.id });
      setView('cloud');
      setVersionTab('deployments');
      setTab('versions');
    };
    const openReleaseHistory = nextSelection => {
      setDeliveryReview(null);
      setSelection(nextSelection);
      setView('cloud');
      setVersionTab('releases');
      setTab('versions');
    };
    const viewRestoredReleases = () => {
      if (!pending && !error && restoreTarget) openReleaseHistory({ agentId: restoreTarget.cloudAgentId, deploymentId: '' });
    };
    const onViewRelease = (record, status) => {
      if (record?.agentId !== localId || !status?.releaseId || status.candidateAgentId !== record.cloudAgentId) return;
      if (restoreTarget && status.logicalAgentId === restoreTarget.cloudAgentId && record.formalReleaseLogicalAgentId === status.logicalAgentId) {
        viewRestoredReleases();
        return;
      }
      const logical = targets.find(item => item.cloudAgentId === status.logicalAgentId && !item.formalReleaseLogicalAgentId);
      const receipt = logical || (record.cloudAgentId === status.logicalAgentId && !record.formalReleaseLogicalAgentId ? record : null);
      if (receipt) openReleaseHistory({ agentId: localId, deploymentId: receipt.id });
    };
    const copyId = async () => {
      try { await window.navigator.clipboard.writeText(displayId); setCopyStatus('已复制'); }
      catch { setCopyStatus('复制失败'); }
    };
    const saveAvatar = result => {
      setAvatar(result);
      onAvatarUpdated?.(result);
    };
    const deleteAgent = async (kind, remove, removeId) => {
      setMenuOpen(false);
      setActionError('');
      const title = kind === 'local' ? '删除本地草稿' : '删除云端 Agent';
      const confirmed = await actions.confirm({ title, detail: kind === 'local'
        ? '将删除这个 Agent 的本地草稿。云端实例仍可由云端管理。'
        : '将删除当前云端托管实例。实例和访问凭据都会失效。', confirmLabel: title, danger: true });
      if (!confirmed) return;
      try {
        if ((await remove(removeId)) !== false) onBack();
      } catch (reason) {
        setActionError(reason?.message || '删除失败，请重试。');
      }
    };
    const options = [
      localId && onDeleteLocal ? h(MenuItemButton, { key: 'local-delete', onSelect: () => deleteAgent('local', onDeleteLocal, localId) }, '删除本地草稿') : null,
      cloud?.managedRuntime && !target && onEditManaged ? h(MenuItemButton, { key: 'cloud-config', onSelect: () => { setMenuOpen(false); onEditManaged(cloudId); } }, '管理托管配置') : null,
      cloud?.managedRuntime && !target && onDeleteManaged ? h(MenuItemButton, { key: 'cloud-delete', onSelect: () => deleteAgent('cloud', onDeleteManaged, cloudId) }, '删除云端 Agent') : null,
    ].filter(Boolean);

    const cloudTarget = view === 'cloud' && targets.length > 1 ? Select({
      'aria-label': '选择云端部署目标', className: 'ak-workbench-target', value: selectedId, onChange: chooseTarget,
    }, h('option', { value: '', disabled: true }, '选择部署目标'), targets.map(item => h('option', { key: item.id, value: item.id }, targetLabel(item)))) : null;
    const canReadReleaseHistory = Boolean(hostRemote.cloudReleaseHistory && cloudId && cloud.managedRuntime
      && cloud.spec?.runtime?.type === 'dsh-native');
    const cloudFacts = facts([
      ['云端 Agent ID', cloudId || target?.cloudAgentId], ['部署目标', target && targetLabel(target)],
      ['区域', target ? undefined : cloud?.region],
      ['实例状态', cloud?.metadata?.status && (DEPLOYMENT_LABELS[cloud.metadata.status] || cloud.metadata.status)],
      ['部署回执状态', target?.state && (DEPLOYMENT_LABELS[target.state] || target.state)],
      ['本地回执版本', target?.revision ? 'r' + target.revision + ' · ' + target.buildId : null],
      ['发布状态', canReadReleaseHistory ? undefined : '未知'],
    ]);
    const canPrepare = isCurrent && !error && detail?.cloudStatus === 'not-linked' && localId;
    const cloudEmpty = h(EmptyState, { title: targets.length > 1 && !selectedId
      ? '选择部署目标' : pending || error || detail?.cloudStatus === 'unknown' ? '云端状态暂不可确认' : '暂无关联的云端 Agent',
    action: canPrepare ? Button({ variant: 'primary', onClick: prepareDelivery }, deliveryLabel) : null });
    const restoreLegacyDeployment = !local && cloudId && targetId && target?.cloudAgentId === cloudId && !target.formalReleaseLogicalAgentId && onRestored
      && hostRemote.previewCloudDraftRestore && hostRemote.restoreCloudDraft
      ? targetId : undefined;
    const restoreFromRelease = !local && cloudId && cloud.managedRuntime && cloud.spec?.runtime?.type === 'dsh-native' && onRestored
      && hostRemote.previewReleaseDraftRestore && hostRemote.restoreReleaseDraft;
    const restoreCloudId = (restoreFromRelease && target?.formalReleaseLogicalAgentId) || cloudId;
    const restore = restoreFromRelease || restoreLegacyDeployment ? h(CloudDraftRestore, {
      key: `${restoreCloudId}:${restoreLegacyDeployment || 'release'}`, cloudAgentId: restoreCloudId,
      deploymentId: restoreLegacyDeployment, ...(restoreFromRelease ? { sourceType: 'release' } : {}), onRestored,
    }) : null;
    const showCloudSessionTurns = hostRemote.cloudSessions && hostRemote.cloudTurns;
    const cloudVerifications = DeploymentVerification && cloudId && cloud.managedRuntime && runtime === 'dsh-native'
      ? h(DeploymentVerification, { key: cloudId, cloudAgentId: cloudId }) : null;
    const availableVersionTabs = canReadReleaseHistory ? releaseVersionTabs : versionTabs;
    const currentVersionTab = availableVersionTabs.some(item => item.id === versionTab) ? versionTab : availableVersionTabs[0].id;
    const activeRollback = rollback?.cloudAgentId === cloudId ? rollback : null;
    useEffect(() => () => rollbackRequest.current?.abort(), [cloudId, view, tab, currentVersionTab]);

    const prepareRollback = async row => {
      rollbackRequest.current?.abort();
      const controller = new AbortController();
      rollbackRequest.current = controller;
      setRollback({ cloudAgentId: cloudId, checking: row.id });
      try {
        const source = await hostRemote.previewRollbackSource({ cloudAgentId: cloudId, releaseId: row.id }, controller.signal);
        if (controller.signal.aborted) return;
        if (source?.cloudAgentId !== cloudId || source.releaseId !== row.id || source.buildId !== row.buildId
          || source.cloudVersionId !== row.candidate.versionId || source.manifestSha256 !== row.candidate.manifestSha256
          || !/^ar-local-[a-f0-9]{16}$/.test(source.agentId || '') || !Number.isSafeInteger(source.revision) || source.revision < 1) {
          throw new Error('所选历史发布与冻结构建不一致，请重新核对回滚来源。');
        }
        setRollback({ cloudAgentId: cloudId, focus: {
          tab: 'delivery', agentId: source.agentId, section: 'deploy', buildId: source.buildId,
          guided: { id: globalThis.crypto.randomUUID(), revision: source.revision },
          formalReleaseLogicalAgentId: cloudId, rollbackToReleaseId: row.id,
        } });
      } catch (reason) {
        if (!controller.signal.aborted) setRollback({ cloudAgentId: cloudId, error: reason?.message || '暂无法读取所选发布的本地冻结构建。' });
      }
    };
    const closeRollback = () => {
      rollbackRequest.current?.abort();
      setRollback(null);
    };

    let body;
    if (view === 'local') {
      if (!local) body = h(EmptyState, { title: pending ? '正在读取本地定义' : '当前工作区没有此 Agent 的本地草稿',
        action: cloud ? h('div', { className: 'ak-workbench-row' }, restore,
          !restoreLegacyDeployment ? Button({ variant: 'outline', onClick: () => { pickView('cloud'); setTab('versions'); setVersionTab('definition'); } }, '查看云端版本') : null) : null });
      else if (tab === 'delivery' && releaseRestoreSource && !currentIntent) body = h(EmptyState, {
        title: restoreTarget ? '交付到原云端 Agent' : '暂无法核对原云端 Agent',
        detail: restoreTarget ? restoreTarget.cloudAgentId : '请切回恢复草稿时使用的云端账号与环境，再刷新核对。',
        action: restoreTarget
          ? h('div', { className: 'ak-workbench-row' }, Button({ variant: 'primary', disabled: pending || !!error, onClick: prepareDelivery }, '核对发布目标'),
            hostRemote.cloudReleaseHistory ? Button({ variant: 'outline', disabled: pending || !!error, onClick: viewRestoredReleases }, '查看云端发布记录') : null)
          : Button({ variant: 'outline', disabled: pending, onClick: () => setRetry(value => value + 1) }, '重新核对'),
      });
      else if (tab === 'delivery') body = h('div', { className: 'ak-workbench-subview' },
        h(AgentBuildComparison, { agent: local, selectedBuildId: localDelivery.buildId
          || (currentIntent ? (completedBuild?.intentId === currentIntent.guided.id ? completedBuild.id : undefined) : reviewedBuildId) }),
        h(DeliveryPage, { focus: localDelivery, embedded: true, mode: 'delivery', onBuildCompleted, onBuildRetry, onViewDeployment,
          ...(hostRemote.previewDeploymentRelease ? { onViewRelease } : {}) }));
      else if (tab === 'local-run') body = h(ObservabilityPage, { focus: localRun, embedded: true });
      else if (tab === 'context') body = h(AgentWorkbenchContext, { agent: local, onEdit });
      else body = h('div', { className: 'ak-workbench-sections' },
        h('div', { className: 'ak-workbench-definition-actions', 'data-built': Boolean(currentBuild) },
          h('div', { className: 'ak-workbench-row' },
            h('span', { className: 'ak-workbench-draft-state' }, currentBuild ? '当前草稿已构建' : '当前草稿待构建'),
            local.metadata?.restoreSource ? h('span', { className: 'ak-workbench-badge', 'data-tone': 'draft',
              title: local.metadata.restoreSource.cloudVersionId }, '已从云端恢复') : null),
          h('div', { className: 'ak-workbench-row' },
            Button({ variant: 'outline', onClick: () => onEdit(localId) }, '编辑草稿'),
            Button({ variant: 'primary', disabled: pending || !!error, onClick: prepareDelivery }, deliveryLabel))),
        h(Definition, { agent: local, target }));
    } else if (tab === 'automation') {
      body = cloudId ? h(AutomationPage, { key: cloudId, agent: cloud, embedded: true }) : cloudEmpty;
    } else if (tab === 'cloud-run') {
      body = !cloudId ? cloudEmpty : showCloudSessionTurns ? h('div', { className: 'ak-workbench-subview' },
        h(StudioSubnav, { variant: 'segmented', items: runTabs, value: runTab, onChange: setRunTab, ariaLabel: '云端运行记录来源' }),
        runTab === 'sessions' ? h(CloudSessionTurns, { key: cloudId, agentId: cloudId }) : h(ObservabilityPage, { focus: cloudRun, embedded: true }))
        : h(ObservabilityPage, { focus: cloudRun, embedded: true });
    } else if (tab === 'versions') {
      body = h('div', { className: 'ak-workbench-subview' },
        h(StudioSubnav, { variant: 'segmented', items: availableVersionTabs, value: currentVersionTab, onChange: setVersionTab, ariaLabel: '云端版本管理' }),
        currentVersionTab === 'releases' ? activeRollback?.focus
          ? h('div', { className: 'ak-workbench-sections' },
            h('div', { className: 'ak-workbench-row' }, Button({ variant: 'outline', onClick: closeRollback }, '返回发布记录')),
            h(DeliveryPage, { focus: activeRollback.focus, embedded: true, mode: 'delivery',
              onViewRelease: closeRollback }))
          : h('div', null, activeRollback?.error ? Note({ role: 'alert', tone: 'danger' }, activeRollback.error) : null,
            h(CloudReleaseHistory, { key: cloudId, cloudAgentId: cloudId, refreshToken: request,
              readDeployments: () => setVersionTab('deployments'),
              rollbackChecking: !rollbackRequest.current?.signal.aborted ? activeRollback?.checking : undefined,
              ...(hostRemote.previewRollbackSource ? { prepareRollback } : {}) }))
          : currentVersionTab === 'deployments'
          ? targetId && cloudId && ownerId
            ? h(DeliveryPage, { focus: cloudDelivery, embedded: true, mode: 'deployments' })
            : cloudId ? h(EmptyState, { title: '暂无可读取的 Studio 部署版本', action: cloudVerifications }) : cloudEmpty
          : cloud ? h('div', { className: 'ak-workbench-sections' },
            Section({ title: frozen ? '部署使用的冻结定义' : '当前云端定义', className: 'ak-workbench-card ak-workbench-version-summary',
              action: frozen && local ? h(AgentBuildComparison, { agent: local, selectedBuildId: target?.buildId }) : null }, cloudFacts),
            h(Definition, { agent: frozen || cloud, target })) : cloudEmpty);
    } else {
      body = h('div', { className: 'ak-workbench-sections' },
        cloud ? h('div', { className: 'ak-workbench-view-hint' }, frozen && target?.revision ? `部署版本 r${target.revision} · 只读` : '当前云端定义 · 只读') : null,
        cloud ? h(Definition, { agent: frozen || cloud, target }) : null,
        target || cloud ? Section({ title: '云端状态', meta: cloudStatus, className: 'ak-workbench-card ak-workbench-version-summary' }, cloudFacts) : cloudEmpty);
    }

    const canChat = view === 'local' ? localId : cloudId && cloud?.deployment?.available !== false;
    const currentViewAgent = view === 'local' ? local : cloud;
    const viewTone = view === 'local' ? 'local' : 'cloud';
    const cloudTone = cloud ? 'ready' : detail?.cloudStatus === 'selection-required' || detail?.cloudStatus === 'unknown' || error ? 'pending' : 'neutral';
    const localTone = local && !currentBuild ? 'draft' : 'neutral';
    return h('div', { className: 'ak-workbench', 'data-studio-agent-workbench': id, 'data-view': view, 'aria-busy': pending || undefined },
      Button({ variant: 'ghost', size: 'sm', className: 'ak-workbench-back', onClick: onBack, autoFocus: true }, '← 返回 Agent 列表'),
      h('div', { className: 'ak-workbench-heading' },
        avatarOwner && hostRemote.setAgentAvatar ? h(AgentAvatarEditor, { agent: avatarAgent, agentId: avatarOwner, avatarId, size: 42, onUpdated: saveAvatar })
          : h(AgentAvatar, { agent: avatarAgent, avatarId, size: 42 }),
        h('div', { className: 'ak-workbench-identity' },
          h('div', { className: 'ak-workbench-name' },
            h('h2', null, display?.metadata?.name || displayId),
            h('div', { className: 'ak-workbench-head-states' },
              h('span', { className: 'ak-workbench-badge', 'data-tone': cloudTone }, '云端 · ' + cloudStatus),
              h('span', { className: 'ak-workbench-badge', 'data-tone': localTone }, '本地 · ' + (local ? (currentBuild ? '已构建' : '草稿') : '—')))),
          h('div', { className: 'ak-workbench-meta' },
            h('span', { className: 'ak-workbench-id' }, 'Agent ID', h('code', null, displayId),
              Button({ size: 'sm', variant: 'ghost', onClick: copyId, 'aria-label': '复制 Agent ID' }, copyStatus || '复制')),
            runtime ? h('span', null, RUNTIME_LABELS[runtime] || runtime) : null,
            display?.metadata?.updatedAt ? h('span', null, '更新于 ' + operationalDate(display.metadata.updatedAt)) : null)),
        options.length ? h(Menu, { open: menuOpen, align: 'end', portal: true, compact: true, onClose: () => setMenuOpen(false),
          anchor: Button({ variant: 'outline', 'aria-label': '更多操作', 'aria-haspopup': 'menu', 'aria-expanded': menuOpen, onClick: () => setMenuOpen(!menuOpen) }, '···') }, options) : null),
      h('div', { className: 'ak-workbench-viewline' },
        h(StudioSubnav, { variant: 'segmented', items: [{ id: 'local', label: '本地 Agent' }, { id: 'cloud', label: '云端 Agent' }], value: view, onChange: pickView, ariaLabel: 'Agent 视角' }),
        h('div', { className: 'ak-workbench-view-object' }, cloudTarget || (currentViewAgent ? h('div', { className: 'ak-workbench-row' },
          h('strong', null, view === 'local' ? '本地草稿' : '云端 Agent'),
          h('span', { className: 'ak-workbench-badge', 'data-tone': viewTone }, view === 'local' ? '可编辑' : '定义只读'),
          view === 'local' && revision ? h('span', null, `r${revision}`) : null) : null)),
        h('div', { className: 'ak-workbench-row' },
          Button({ size: 'sm', variant: 'ghost', disabled: pending, onClick: () => setRetry(value => value + 1) }, '刷新'),
          Button({ size: 'sm', variant: 'primary', disabled: !canChat || binding, onClick: chat }, binding ? '正在打开对话…' : (view === 'local' ? '对话 · 本地 Agent' : '对话 · 云端 Agent')))),
      h(StudioPageTabs, { items: view === 'local' ? localTabs : cloudTabs, value: tab, onChange: chooseTab, ariaLabel: view === 'local' ? '本地 Agent 功能' : '云端 Agent 功能' }),
      error ? Note({ role: 'alert', tone: 'warn' }, error) : null,
      actionError ? Note({ role: 'alert', tone: 'danger' }, actionError) : null,
      pending ? Note({ role: 'status' }, '正在读取 Agent 详情…') : null,
      view === 'cloud' && isCurrent && !error ? detail?.warnings?.map(warning => Note({ key: warning.code || warning.message, tone: 'warn' }, warning.message)) : null,
      view === 'cloud' && cloud && !local ? h('div', { className: 'ak-workbench-recovery-banner' },
        h('span', null, '当前工作区没有本地草稿。'), restore) : null,
      h('div', { className: 'ak-workbench-content', role: 'tabpanel', 'aria-label': (view === 'local' ? localTabs : cloudTabs).find(item => item.id === tab)?.label }, body),
      deliveryReview ? h(ResourceDialog, { title: '核对云端交付', manageFocus: true, onClose: () => setDeliveryReview(null) },
        h('div', { className: 'ak-workbench-delivery-review' },
          Summary({ rows: [['Agent', display?.metadata?.name || localId], ['草稿修订', `r${deliveryReview.revision}`],
            ['冻结构建', deliveryReview.buildId || '构建此修订'],
            ...(reviewedRestoredCloudId ? [['原云端 Agent', reviewedRestoredCloudId], ...(reviewedEnvironment ? [['部署环境', reviewedEnvironment]] : [])] : []),
            ...(formalReview || reviewedRestoredCloudId ? [['后续步骤', '发布检查 → 构建 → 部署独立候选 → 业务验证 → 发布服务']]
              : canStartLegacyDelivery ? [['后续步骤', '检查部署 → 更新所选实例 → 核对运行状态']] : [])] }),
          !reviewedRestoredCloudId ? h('label', null, '目标实例', Select({ 'aria-label': '交付目标', value: deliveryReview.deploymentId,
            onChange: event => setDeliveryReview(previous => ({ ...previous, deploymentId: event.target.value, acknowledged: false })) },
          h('option', { value: '', disabled: true }, '请选择目标实例'), deliveryTargets.map(item => h('option', { key: item.id, value: item.id }, targetLabel(item))))) : null,
          reviewChecking ? Note({ role: 'status' }, '正在核对所选 Agent 的正式发布状态…') : null,
          reviewedRestoredCloudId && !reviewChecking && !formalReview
            ? Note({ tone: 'warn' }, '当前无法确认原 Agent 可接收正式发布。请重新核对发布状态。') : null,
          !reviewedRestoredCloudId && reviewMode === 'unavailable' ? Note({ tone: 'warn' }, '暂无法核对所选 Agent 的发布状态，请重新核对。') : null,
          !reviewedRestoredCloudId && reviewMode === 'disabled' ? Note({ tone: 'warn' }, '该 Agent 由正式 Release 管理，当前环境的发布路由暂不可用。') : null,
          formalReview && !reviewRoute.effective ? Note({ tone: 'warn' }, reviewedRestoredCloudId
            ? '原 Agent 暂无可用于交付的线上发布，请先核对云端发布记录。'
            : '该 Agent 尚未登记生效的发布，请先在当前已部署版本完成首次发布。') : null,
          formalReview && reviewRoute.pending ? Note({ tone: 'warn' }, '该 Agent 有一条发布等待切流，请先查看发布记录。') : null,
          canStartLegacyDelivery ? Note({ tone: 'warn' }, '交付会更新所选实例，可能影响正在运行的版本。检查完成后可核对实例和资源，再确认更新。') : null,
          deliveryConsent ? Switch({ label: formalReview ? '我确认部署独立候选实例' : '我已知晓会更新所选实例', checked: deliveryAcknowledged,
            onChange: event => setDeliveryReview(previous => ({ ...previous, acknowledged: event.target.checked ? deliveryConsent : null })) }) : null,
          deliveryReview.revision !== revision ? Note({ tone: 'warn' }, '草稿修订已变化，请关闭后重新核对。') : null,
          h('div', { className: 'ak-workbench-row' },
            Button({ variant: 'outline', onClick: () => setDeliveryReview(null) }, '取消'),
            reviewedRestoredCloudId && restoreTarget && hostRemote.cloudReleaseHistory
              ? Button({ variant: 'outline', disabled: pending || !!error, onClick: viewRestoredReleases }, '查看云端发布记录') : null,
            canRetryReview
              ? Button({ variant: 'ghost', disabled: pending || !!error, onClick: () => { setReviewRoute(null); setReviewRetry(value => value + 1); } }, '重新核对发布状态') : null,
            Button({ variant: 'primary', disabled: !canConfirmDelivery, onClick: () => {
              if (canConfirmDelivery) startDelivery(formalReview ? undefined : deliveryReview.deploymentId, deliveryReview.buildId,
                formalReview ? reviewCloudId : undefined);
            } }, '开始交付')))) : null);
  }
  return AgentWorkbenchPage;
}
