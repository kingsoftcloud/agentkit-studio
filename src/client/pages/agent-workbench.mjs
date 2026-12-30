import { reportFailure } from '../components/action-error.mjs';
import { boundModelIds } from '../../model-route.mjs';
import { authoringResources } from './agent-authoring-resources.mjs';
import { createObservationSessions } from './observation-sessions.mjs';
import { expertPortrait } from '../components/template-symbols.mjs';
import { agentPublicationStatus, canChatWithExternalVersion, isDeploymentTarget, localPublicationStatus, requiresRestoreTarget, servingVersionChanged } from '../../agent-workbench-status.mjs';
import { isManagedRuntimeType } from '../../runtime-types.mjs';
import { ksxcUsesCloudAuth } from '../../ksxc-auth-env.mjs';
import { createExpandableText } from '../components/expandable-text.mjs';
import { agentStatus, agentIcon } from '../components/agent-table.mjs';
import { createFormKit } from '../components/form-kit.mjs';
import { refreshIcon } from '../components/refresh-icon.mjs';
import { deploymentEnvironmentLabel, deploymentLocationLabel, deploymentWatchKey, followDeployments } from '../state/deployment.mjs';
import { operationalDate } from '../state/operational-data.mjs';
import { createAgentBuildComparison } from './agent-build-comparison.mjs';
import { createAgentPublication } from './agent-publication.mjs';
import { createAgentPodLogs } from './agent-pod-logs.mjs';
import { DEPLOYMENT_STORAGE } from './delivery.mjs';
import { createCloudReleaseViews } from './cloud-release-history.mjs';
import { createCloudAgentVersions } from './cloud-agent-versions.mjs';
import { createCloudDraftRestore } from './cloud-draft-restore.mjs';
import { createCloudSessionTurns } from './cloud-session-turns.mjs';
import { createCloudTraceList } from './cloud-trace-list.mjs';
import { createAgentAvatar } from '../components/agent-avatar.mjs';

const localTabs = [
  { id: 'define', label: '定义' }, { id: 'delivery', label: '发布' }, { id: 'local-run', label: '本地运行' },
];
const localRunTabs = [
  { id: 'observe', label: '观测' }, { id: 'evaluation', label: '评测' },
];
const cloudTabs = [
  { id: 'overview', label: '概览' }, { id: 'versions', label: '版本管理' }, { id: 'cloud-run', label: '云端运行' }, { id: 'automation', label: '自动化' },
];
const versionTabs = [{ id: 'history', label: '发布记录' }, { id: 'definition', label: '版本信息' }];
const cloudLabels = { available: '已关联', linked: '已关联', 'not-linked': '未关联', 'selection-required': '待选部署目标', unknown: '状态未知' };
export const agentCloudLabel = status => cloudLabels[status] || cloudLabels.unknown;
const cloudBadges = {
  published: ['云端已发布', 'ok'], unpublished: ['云端未发布', 'neutral'], publishing: ['云端发布中', 'loading'],
  deleting: ['云端删除中', 'loading'], failed: ['云端发布失败', 'danger'], unknown: ['云端状态未知', 'neutral'],
};
const localBadges = {
  imported: ['已从云端导入', 'neutral'], pending: ['本地版本待确认', 'loading'], current: ['本地已发布', 'ok'], changed: ['本地有未发布变更', 'warn'], unknown: ['本地发布状态未知', 'neutral'], none: ['无本地草稿', 'neutral'],
};

const agentId = agent => agent?.metadata?.id || agent?.id || '';
const targetLabel = target => [deploymentLocationLabel(target), target.cloudAgentId || target.name || target.id].filter(Boolean).join(' · ');
const bindingLabel = item => typeof item === 'string' ? item : item?.name || item?.resourceId || item?.id;
const bindingSummary = items => (Array.isArray(items) ? items : []).map(bindingLabel).filter(Boolean).join('、');

const resourceId = item => typeof item === 'string' ? item : item?.resourceId || item?.id;
function resourceName(item, kind) {
  const labels = kind === 'skill' ? [item?.displayName, item?.name] : [item?.name, item?.displayName];
  return labels.find(value => typeof value === 'string' && value.trim() && value.trim() !== resourceId(item));
}
function resourceSummary(bindings, names, kind) {
  if (!Array.isArray(bindings) || !bindings.length) return '— —';
  const label = kind === 'skill' ? '技能' : '服务';
  return bindings.map(item => names?.get(resourceId(item)) || resourceName(item, kind)
    || (names ? `${label}名称暂不可用` : `正在加载${label}名称…`)).join('、');
}

export function confirmAgentDeletion(actions, local, target = '') {
  return actions.confirm({ title: '确定要删除该智能体吗？', detail: local
    ? '将删除此 Agent 的本地草稿，已有关联的云端实例会保留。'
    : `将删除当前云端托管实例${target ? `（${target}）` : ''}。实例和访问凭据都会失效。`, confirmLabel: '删除', danger: true });
}

export function createAgentWorkbenchPage({ ui, window, hostRemote, actions }) {
  const { React: { createElement: h, useEffect, useMemo, useRef, useState }, EmptyState, Pill, StudioSubnav, StudioPageTabs,
    RUNTIME_LABELS, DEPLOYMENT_LABELS, DeliveryPage, ObservabilityPage, AutomationPage, EvaluationPage, ResourceDialog } = ui;
  const { Button, Note, Section, Select, Summary, Switch } = createFormKit(ui);
  const AgentAvatar = createAgentAvatar(ui);
  const ExpandableText = createExpandableText(ui);
  const AgentBuildComparison = createAgentBuildComparison({ ui, hostRemote });
  const { ReleaseHistory, VersionDiff, CurrentVersion } = createCloudReleaseViews({ ui, hostRemote, window });
  const CloudAgentVersions = createCloudAgentVersions({ ui, hostRemote, VersionDiff });
  const CloudDraftRestore = createCloudDraftRestore({ ui, hostRemote });
  const Sessions = createObservationSessions({ ui, hostRemote });
  const hasSessionList = hostRemote.cloudAgentSessions && hostRemote.cloudAgentTraces && hostRemote.cloudAgentTrace;
  const hasTurns = hostRemote.cloudSessions && hostRemote.cloudTurns;
  const CloudSessionTurns = createCloudSessionTurns({ ui, hostRemote });
  const CloudTraceList = createCloudTraceList({ ui, hostRemote });
  const runTabs = [
    ...(hostRemote.cloudAgentTraces && hostRemote.cloudAgentTrace ? [{ id: 'traces', label: '观测' }] : []),
    ...(hasSessionList || hasTurns ? [{ id: 'sessions', label: '云端会话' }] : []),
    { id: 'receipts', label: '本机留存凭据' },
  ];
  const AgentPodLogs = createAgentPodLogs({ ui, hostRemote });
  const { PublishConfirm, PublicationPanel } = createAgentPublication({ ui, hostRemote });
  const oneClick = Boolean(hostRemote.preparePublication && hostRemote.publishAgent && hostRemote.agentPublications);
  const deliveryIntents = new Map();

  const facts = rows => h('dl', { className: 'ak-workbench-facts' }, rows.filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([label, value]) => h('div', { key: label }, h('dt', null, label), h('dd', null, value))));
  const fields = rows => h('dl', { className: 'ak-workbench-fields' }, rows.filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([label, value]) => h('div', { key: label }, h('dt', null, label), h('dd', null, value))));
  const badge = (status, title) => agentStatus(h, status, title);

  function useResourceNames(kind, bindings, { selection, refreshKey, retry, runtime }) {
    const key = Array.isArray(bindings) && bindings.length ? JSON.stringify(bindings.map(resourceId)) : '';
    const [catalog, setCatalog] = useState(null);
    useEffect(() => {
      if (!key) return;
      const controller = new AbortController();
      const finish = names => {
        if (!controller.signal.aborted) setCatalog({ key, selection, refreshKey, retry, runtime, names });
      };
      authoringResources(hostRemote, kind, runtime, controller.signal)
        .then(({ items }) => finish(new Map(items.map(item => [resourceId(item), resourceName(item, kind)]))))
        .catch(() => finish(new Map()));
      return () => controller.abort();
    }, [kind, key, selection, refreshKey, retry, runtime]);
    return catalog?.key === key && catalog.selection === selection && catalog.runtime === runtime
      && catalog.refreshKey === refreshKey && catalog.retry === retry ? catalog.names : null;
  }

  function Definition({ agent, target, modelResources, mcpNames, skillNames, runningVersion }) {
    const { metadata = {}, spec = {} } = agent;
    const bindings = spec.bindings || {};
    const runtime = spec.runtime?.type;
    const resources = (bindings.plugins || []).map(plugin => plugin.config?.binding?.resource).filter(Boolean);
    const [modelId] = boundModelIds(bindings);
    const modelResource = modelResources?.find(resource => resource.resourceId === modelId);
    const model = spec.model || modelResource?.contract?.model || modelResource?.name || modelId;
    const remote = metadata.local === false;
    const resourcesForDeploy = target?.resources || (metadata.local ? {
      cpu: 2, memoryGiB: 4, ...spec.studioDeployment, storageGiB: DEPLOYMENT_STORAGE.storageGiB,
    } : null);
    const prompts = [['系统提示词', spec.instructions?.system], ['任务提示词', spec.instructions?.task]]
      .filter(([, value]) => typeof value === 'string' && value.trim());
    return h('div', { className: 'ak-workbench-definition', 'aria-label': 'Agent 定义内容' },
      Section({ title: '基本信息' }, fields([
        ['运行时', RUNTIME_LABELS[runtime] || runtime], ['更新时间', metadata.updatedAt && operationalDate(metadata.updatedAt)],
        ['当前运行版本', runningVersion],
        ['描述', spec.description || metadata.description ? h(ExpandableText, { key: agentId(agent), text: spec.description || metadata.description, label: '描述' }) : '— —'],
      ])),
      prompts.map(([label, value]) => Section({ key: label, title: label, className: 'ak-workbench-prompt' },
        h(ExpandableText, { key: agentId(agent), text: value, label }))),
      Section({ title: '模型配置' }, fields([
        ['模型来源', modelResource?.source || (runtime === 'ksxc' ? 'KSXC 企业模型' : undefined)],
        ['配置引用', modelId && modelResource?.name !== modelId ? modelId : undefined],
        ['模型', h('span', { className: 'ak-workbench-model-label' },
          /deepseek/i.test(model || '') ? agentIcon(h, 'deepseek') : null, model || (remote ? '云端未返回' : '未配置'))],
      ])),
      Section({ title: '能力与资源' }, h('div', { className: 'ak-workbench-resource-grid' },
        h('div', null, h('h4', null, '本地资源与能力'), fields([
          ['Native 工具', runtime === 'dsh-native' ? '由运行时管理' : bindingSummary(bindings.tools) || '— —'],
          ['MCP 服务', resourceSummary(bindings.mcpServers, mcpNames, 'mcp')],
          ['本地技能', resourceSummary(bindings.skills, skillNames, 'skill')],
        ])),
        h('div', null, h('h4', null, '云端资源与能力'), fields([
          ['知识库', bindingSummary(resources.filter(resource => resource.kind === 'knowledge-base')) || '— —'],
          ['记忆库', bindingSummary(resources.filter(resource => resource.kind === 'memory-instance')) || '— —'],
          ['云端技能空间', bindingSummary(resources.filter(resource => resource.kind === 'skill-space')) || '— —'],
          ['跨会话记忆', remote && typeof spec.memory?.enabled !== 'boolean' ? '云端未返回' : spec.memory?.enabled ? '已开启' : '未开启'],
        ])))),
      target || resourcesForDeploy ? Section({ title: '云上部署' }, fields([
        ['实例规格', resourcesForDeploy?.cpu && resourcesForDeploy?.memoryGiB
          ? resourcesForDeploy.cpu + ' 核 · ' + resourcesForDeploy.memoryGiB + ' GB' : null],
        ['对话存储', resourcesForDeploy?.storageGiB ? resourcesForDeploy.storageGiB + ' GiB' : null],
        ['挂载路径', resourcesForDeploy?.storageGiB ? DEPLOYMENT_STORAGE.mountPath : null],
        ...(target ? [['部署环境', deploymentEnvironmentLabel(target.environment)], ['区域', target.region],
          target.cloudAgentId ? ['云端 Agent ID', target.cloudAgentId] : ['部署记录', target.name || target.id]] : []),
      ])) : null);
  }

  function AgentWorkbenchPage({ initialAgent, personal, refreshKey, onBack, onEdit, onDeleteLocal, onDeleteManaged, onRestored,
    deliveryAfterSave, onDeliveryAfterSaveConsumed, onPublicationStarted, publishOnOpen, onPublishOnOpenConsumed, initialTab, onOpenTrace, onOpenObservedSession, visible = true }) {
    const id = agentId(initialAgent);
    const initialCloud = !initialAgent?.metadata?.local;
    const [view, setView] = useState(initialCloud ? 'cloud' : 'local');
    const initialTabs = initialCloud ? cloudTabs : localTabs;
    const [tab, setTab] = useState(initialTabs.find(item => item.id === initialTab)?.id || initialTabs[0].id);
    const [versionTab, setVersionTab] = useState('history');
    const [release, setRelease] = useState(null);
    const [rollback, setRollback] = useState(null);
    const [turnsAgent, setTurnsAgent] = useState(null);
    const [runTab, setRunTab] = useState(runTabs[0].id);
    const [localRunTab, setLocalRunTab] = useState('observe');
    const [selection, setSelection] = useState({ agentId: id, deploymentId: initialAgent?.deployment?.id || '' });
    const [request, setRequest] = useState(null);
    const [retry, setRetry] = useState(0);
    const [backgroundRead, setBackgroundRead] = useState(0);
    const readingDetail = useRef(false);
    const opening = useRef({ selection, refreshKey, preferCached: !publishOnOpen && !deliveryAfterSave });
    const [deliveryIntent, setDeliveryIntent] = useState(deliveryIntents.get(initialCloud ? initialAgent?.deployment?.agentId : id) || null);
    const [deliveryReview, setDeliveryReview] = useState(null);
    const [publicationId, setPublicationId] = useState('');
    const publicationSelection = useRef(null);
    const refreshedPublication = useRef('');
    const [advancedDelivery, setAdvancedDelivery] = useState(false);
    const [completedBuild, setCompletedBuild] = useState(null);
    const consumedDeliverySave = useRef(null);
    const [binding, setBinding] = useState(false);
    const [copyStatus, setCopyStatus] = useState('');
    const [actionError, setActionError] = useState('');
    const [deleting, setDeleting] = useState(false);
    const deletion = useRef(false);
    const [modelResources, setModelResources] = useState(null);

    useEffect(() => {
      const controller = new AbortController();
      const { agentId, deploymentId } = selection;
      const query = { agentId, ...(deploymentId ? { deploymentId } : {}) };
      const current = { selection, refreshKey, retry };
      const preferCached = retry === 0 && backgroundRead === 0 && opening.current.selection === selection
        && opening.current.refreshKey === refreshKey && opening.current.preferCached;
      const { signal } = controller;
      async function load() {
        readingDetail.current = true;
        try {
          let value = await hostRemote.agentWorkbench(preferCached ? { ...query, preferCached } : query, signal);
          if (signal.aborted) return;
          if (value?.cached === true) {
            setRequest({ ...current, cached: true, value });
            value = await hostRemote.agentWorkbench({ ...query, recoverSnapshot: true }, signal);
          }
          if (!signal.aborted) setRequest(value?.stale ? { ...current, cached: true, value, error: '云端连接暂不可用。' } : { ...current, value });
        } catch (reason) {
          if (signal.aborted) return;
          setRequest({ ...current, error: reason?.message || '读取 Agent 详情失败' });
        } finally {
          if (!signal.aborted) readingDetail.current = false;
        }
      }
      void load();
      return () => controller.abort();
    }, [selection, refreshKey, retry, backgroundRead]);

    const isCurrent = request?.selection === selection && request?.refreshKey === refreshKey && request?.retry === retry;
    const cached = isCurrent && request.cached === true;
    const pending = !isCurrent || (cached && !request.error);
    const error = isCurrent ? request.error : '';
    const verified = !pending && !error;
    const detail = verified ? request.value : null;
    const local = detail?.localAgent;
    const localId = agentId(local);
    const targets = (detail?.deployments || []).filter(isDeploymentTarget);
    const selectedId = selection.deploymentId || (verified ? detail?.selectedDeploymentId : '') || '';
    const target = verified ? targets.find(item => item.id === detail?.selectedDeploymentId) : null;
    const cloud = verified && detail?.cloudStatus === 'available' ? detail.cloudAgent : null;
    const cloudId = agentId(cloud);
    const observedVersionId = cloud?.deployment?.observedVersionId;
    const versionChanged = servingVersionChanged(target, cloud);
    const snapshot = cached ? request.value : null;
    const displayLocal = snapshot?.localAgent || local;
    const displayCloud = snapshot?.cloudAgent || cloud;
    const displayTarget = snapshot?.deployments?.find(item => item.id === snapshot.selectedDeploymentId) || target;
    const displayedDeployments = displayTarget ? [displayTarget] : (snapshot || detail)?.deployments || [];
    const displayedCloudStatus = snapshot?.cloudStatus || (verified ? detail?.cloudStatus : 'unknown');
    const reportedState = agentPublicationStatus({ cloudAgent: displayCloud, deployments: displayedDeployments, cloudStatus: displayedCloudStatus,
      publicationFailed: (snapshot || detail)?.publicationFailed });
    // A previous publication failure is history. Only a failure of this target
    // or the instance itself ends an accepted rollback before it starts serving.
    const trackingRollback = rollback?.selection === selection && (!cloudId || rollback.agentId === cloudId);
    const rollbackFailed = trackingRollback && (cloud?.deployment?.failedVersionId === rollback.targetVersionId
      || cloud?.deployment?.state === 'FAILED' || cloud?.metadata?.status === 'FAILED');
    // The platform summary can advance before the full receipt is verified.
    const verifyingHistory = versionChanged && target.state === 'READY' && target.deploymentType === 'ManagedRuntime'
      && target.versions?.some(item => item.platformVersionId === observedVersionId);
    const awaitingRollback = trackingRollback && !rollbackFailed && reportedState !== 'deleting' && displayedCloudStatus !== 'not-linked'
      && (!observedVersionId || observedVersionId === rollback.from || (observedVersionId === rollback.targetVersionId && verifyingHistory));
    useEffect(() => {
      if (rollbackFailed) reportFailure(ui.showError, setActionError, '云端回滚失败，请检查目标版本的实例状态和启动日志。');
      if (rollback && !awaitingRollback) setRollback(null);
    }, [rollback, awaitingRollback, rollbackFailed]);
    const cloudState = awaitingRollback ? 'publishing' : reportedState;
    const displayFrozen = awaitingRollback || servingVersionChanged(displayTarget, displayCloud) ? null : (snapshot || detail)?.frozenAgent;
    const localState = localPublicationStatus(displayLocal, displayedDeployments, displayedCloudStatus, displayCloud);
    const missingDraft = view === 'local' && verified && !local && Boolean(cloud);
    const draftHint = localState === 'changed' ? ['本地有未发布变更', 'warn']
      : localState === 'pending' ? ['正在发布，待核对结果', 'loading']
      : localState === 'unknown' ? ['本地发布状态未知', 'neutral'] : null;
    const publishing = ['publishing', 'deleting'].includes(cloudState);
    const publishDisabled = !verified || deleting || localState === 'pending'
      || (targets.length <= 1 && (publishing || (targets.length === 1 && localState === 'current')));
    const cloudStatus = pending ? '正在核对' : cloud && !local ? '云端存在' : agentCloudLabel(error ? 'unknown' : detail?.cloudStatus);
    const builds = (local?.builds || []).filter(item => String(item.status).toUpperCase() === 'SUCCEEDED');
    const currentBuild = builds.find(item => Number(item.revision) === Number(local?.metadata?.revision));
    const displayId = ((view === 'cloud' || !displayLocal) && agentId(displayCloud)) || displayLocal?.metadata?.slug || agentId(displayLocal) || initialAgent?.metadata?.slug || id;
    const display = displayLocal || displayCloud || initialAgent;
    const runtime = (view === 'cloud' ? displayCloud?.spec?.runtime?.type : null) || display?.spec?.runtime?.type;
    const revision = local?.metadata?.revision;
    const reviewedBuildId = currentBuild?.id;
    const currentIntent = deliveryIntent?.guided?.revision === revision ? deliveryIntent : null;
    const requireTargetSelection = detail?.cloudStatus !== 'not-linked' || requiresRestoreTarget(local?.metadata?.restoreSource, detail.deployments || []);
    const localDelivery = useMemo(() => ({
      tab: 'delivery', agentId: localId, section: 'build', ...(requireTargetSelection ? { requireTargetSelection } : {}), ...(selectedId ? { deploymentId: selectedId } : {}), ...(currentIntent || {}),
    }), [localId, selectedId, currentIntent, requireTargetSelection]);
    const targetId = target?.id;
    const watchKey = deploymentWatchKey(targets);
    const pendingManagedRollout = target?.deploymentType === 'ManagedRuntime' && !['READY', 'AVAILABLE_UPDATING'].includes(target.state);
    const cloudOnlyKsxc = view === 'local' && runtime === 'ksxc' && ksxcUsesCloudAuth(displayLocal?.spec?.runtime?.authMode);
    const chatVersionReady = (!versionChanged && !pendingManagedRollout) || canChatWithExternalVersion(target, cloud);
    const canChat = verified && (view === 'local' ? localId && !cloudOnlyKsxc
      : cloudId && chatVersionReady && !publishing && cloud?.deployment?.available !== false);
    const watchCloud = awaitingRollback || Boolean(verified && cloud && publishing);
    useEffect(() => {
      if (!visible || (!verified && !watchCloud) || !hostRemote.refreshDeployment) return;
      return followDeployments(watchKey, { refresh: hostRemote.refreshDeployment, document: window?.document,
        watchCloud, reload: () => { if (!readingDetail.current) setBackgroundRead(value => value + 1); } });
    }, [visible, verified, watchKey, watchCloud, selection]);
    const localRun = useMemo(() => ({ tab: 'observability', section: 'observe', source: 'local', agentId: localId }), [localId]);
    const cloudRun = useMemo(() => ({ tab: 'observability', section: 'observe', source: 'cloud', agentId: cloudId }), [cloudId]);
    useEffect(() => {
      if (!localId || view !== 'local' || tab !== 'define') return;
      const load = runtime === 'codex' ? hostRemote.codexModels : runtime === 'ksxc' ? null
        : hostRemote.resources && (() => hostRemote.resources('model'));
      if (!load) return;
      let active = true;
      Promise.resolve().then(load).then(result => {
        if (active) setModelResources({ runtime, items: Array.isArray(result?.items) ? result.items : [] });
      }).catch(() => {});
      return () => { active = false; };
    }, [localId, runtime, view, tab, refreshKey]);

    // Resolve labels against the same catalog as the form, without changing stored bindings or the published snapshot.
    const definition = view === 'local' ? tab === 'define' && displayLocal
      : tab === 'overview' && displayCloud && (displayFrozen || displayCloud);
    const bindings = visible && definition?.spec?.bindings;
    const context = { selection, refreshKey, retry, runtime };
    const mcpNames = useResourceNames('mcp', bindings?.mcpServers, context);
    const skillNames = useResourceNames('skill', bindings?.skills, context);

    const pickView = next => {
      if (next === view) return;
      setView(next);
      setTab(next === 'local' ? 'define' : 'overview');
      setVersionTab('history');
      setRelease(null);
      setCopyStatus('');
    };
    const chooseTarget = event => {
      const selected = targets.find(item => item.id === event.target.value);
      if (selected) {
        setRelease(null);
        setSelection({ agentId: selected.agentId, deploymentId: selected.id });
      }
    };
    const chooseVersionTab = next => {
      if (next === versionTab) return;
      setRelease(null);
      setVersionTab(next);
    };
    const chat = async prompt => {
      const chatId = view === 'local' ? localId : cloudId;
      if (!canChat || binding || deleting) return;
      setBinding(true);
      try { await actions.bindAgent(prompt ? { agentId: chatId, prompt } : chatId); }
      finally { setBinding(false); }
    };
    const canReadPodLogs = Boolean(cloudId && hostRemote.runtimeLogs && (cloud.managedRuntime || target?.deploymentType === 'ManagedRuntime'));
    const openPodLogs = () => {
      pickView('cloud');
      setTab('cloud-run');
      setRunTab('logs');
    };
    const deliveryTargets = targets.filter(item => item.cloudAgentId);
    const chooseTab = next => {
      if (next === 'delivery') setDeliveryIntent(deliveryIntents.get(localId) || null);
      setTab(next);
    };
    const startDelivery = (deploymentId, buildId) => {
      const intentId = globalThis.crypto.randomUUID();
      const intent = { guided: { id: intentId, revision }, deploymentId,
        ...(buildId ? { section: 'deploy', buildId }
          : { section: 'build', startBuild: { revision, idempotencyKey: 'studio-build-' + intentId } }) };
      deliveryIntents.set(localId, intent);
      setDeliveryIntent(intent);
      setDeliveryReview(null);
      setView('local');
      setTab('delivery');
    };
    const prepareDelivery = () => {
      if (publishDisabled || !Number.isSafeInteger(revision)) return;
      const source = local?.metadata?.restoreSource;
      if (oneClick && !targets.length && cloudId && cloud?.managedRuntime
        && source?.kind === 'cloud-declaration' && source.cloudAgentId === cloudId) {
        setDeliveryReview({ revision, deploymentId: null, sourceCloudAgentId: cloudId });
        return;
      }
      if (!deliveryTargets.length && (requireTargetSelection || targets.length)) {
        reportFailure(ui.showError, setActionError, '当前无法确认原部署目标，请核对账号、区域和部署记录后再发布。');
        return;
      }
      if (oneClick) {
        const deploymentId = deliveryTargets.some(item => item.id === selectedId) ? selectedId
          : deliveryTargets.length === 1 ? deliveryTargets[0].id : deliveryTargets.length ? '' : null;
        setDeliveryReview({ revision, deploymentId });
        return;
      }
      if (currentIntent) { setView('local'); chooseTab('delivery'); return; }
      if (deliveryTargets.length) {
        const deploymentId = deliveryTargets.some(item => item.id === selectedId) ? selectedId
          : deliveryTargets.length === 1 ? deliveryTargets[0].id : '';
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
        reportFailure(ui.showError, setActionError, '保存后的草稿版本暂未核对，请刷新后重新发起交付。');
        return;
      }
      prepareDelivery();
    }, [deliveryAfterSave, pending, id, localId, revision, error]);
    useEffect(() => {
      if (!publishOnOpen || pending) return;
      onPublishOnOpenConsumed?.();
      if (error || !localId) {
        reportFailure(ui.showError, setActionError, error || '未找到可发布的本地草稿。');
        return;
      }
      prepareDelivery();
    }, [publishOnOpen, pending, localId, error, revision]);
    const deliveryLabel = oneClick ? '发布至云端' : currentIntent ? '继续交付' : reviewedBuildId ? '部署到云端' : '构建并部署';
    const publicationStarted = id => {
      onPublicationStarted?.(localId, id);
      publicationSelection.current = selection;
      setPublicationId(id);
      setDeliveryReview(null);
      setView('local');
      setTab('delivery');
    };
    const reviewTarget = deliveryTargets.find(item => item.id === deliveryReview?.deploymentId);
    const canConfirmDelivery = reviewTarget && deliveryReview?.revision === revision && deliveryReview.acknowledged && !pending && !error;
    const onBuildCompleted = built => {
      const saved = deliveryIntents.get(localId);
      if (built?.agentId === localId && built.revision === saved?.guided?.revision && built.buildId && saved.guided.id === currentIntent?.guided.id) {
        deliveryIntents.set(localId, { guided: saved.guided, deploymentId: saved.deploymentId, buildId: built.buildId, section: 'deploy' });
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
      setVersionTab('history');
      setTab('versions');
    };
    const onViewCloudPublications = record => {
      const next = record?.deploymentId && targets.find(item => item.id === record.deploymentId);
      if (record?.deploymentId && !next) {
        reportFailure(ui.showError, setActionError, '此发布的部署目标在当前范围内不可读取。');
        return;
      }
      if (next && next.id !== selectedId) setSelection({ agentId: localId, deploymentId: next.id });
      pickView('cloud');
      setRelease(null);
      setVersionTab('history');
      setTab('versions');
    };
    const openRelease = record => {
      setRelease(record ? { agentId: cloudId, record } : null);
      setVersionTab('history');
    };
    const onCloudRollback = result => {
      if (result?.agentId && result.agentId !== cloudId) return;
      if (result?.targetVersionId) setRollback({ selection, agentId: cloudId, from: observedVersionId, targetVersionId: result.targetVersionId });
      setRelease(null);
      setActionError('');
      setRetry(value => value + 1);
    };
    const copyId = async () => {
      try { await window.navigator.clipboard.writeText(displayId); setCopyStatus('已复制'); }
      catch { setCopyStatus('复制失败'); }
    };
    const deleteAgent = async (kind, remove, removeId) => {
      if (deletion.current) return;
      deletion.current = true;
      setActionError('');
      try {
        // #23859: the cloud confirm names the exact instance being removed.
        const targetRecord = kind === 'cloud' ? targets.find(item => item.cloudAgentId === removeId) : null;
        const targetText = targetRecord ? [deploymentLocationLabel(targetRecord), removeId].filter(Boolean).join(' · ') : removeId;
        if (!await confirmAgentDeletion(actions, kind === 'local', kind === 'cloud' ? targetText : '')) return;
        setDeleting(true);
        if ((await remove(removeId)) !== false) onBack();
      } catch (reason) {
        reportFailure(ui.showError, setActionError, reason?.message || '删除失败，请重试。');
      } finally {
        deletion.current = false;
        setDeleting(false);
      }
    };
    const regenerateFromCloud = async ({ deploymentId = null } = {}) => {
      if (!localId || !cloudId) return;
      if (!await actions.confirm({ title: '重新生成草稿', danger: true, confirmLabel: '重新生成',
        detail: '将删除当前本地草稿，并按云端当前版本重新生成本地草稿。本地修改会丢失，云端实例不受影响。' })) return;
      setActionError('');
      try {
        const preview = await hostRemote.previewCloudDraftRestore(cloudId, deploymentId);
        if (!preview?.proof) throw new Error('未能核对云端当前版本，请稍后重试。');
        if ((await hostRemote.deleteLocalAgent(localId)) === false) return;
        const restored = await hostRemote.restoreCloudDraft(cloudId, deploymentId, preview.proof);
        setDeliveryReview(null);
        if (restored?.localAgentId) onRestored?.({ localAgentId: restored.localAgentId });
      } catch (reason) {
        reportFailure(ui.showError, setActionError, reason?.message || '重新生成草稿失败，请重试。');
      }
    };
    // #23859/#23623: the cloud detail keeps only conversation and deletion —
    // the delete targets the currently selected cloud instance and names it in
    // its confirm dialog. Draft editing/publication stay on the local view.
    const cloudDelete = view === 'cloud' && !missingDraft && verified && cloudId && onDeleteManaged
      ? Button({ size: 'sm', variant: 'outline', disabled: deleting, onClick: () => deleteAgent('cloud', onDeleteManaged, cloudId) },
        deleting ? '删除中…' : '删除') : null;

    const cloudTarget = targets.length > 1 ? Select({
      'aria-label': '选择云端部署目标', className: 'ak-workbench-target', value: selectedId, onChange: chooseTarget,
    }, h('option', { value: '', disabled: true }, '选择部署目标'), targets.map(item => h('option', { key: item.id, value: item.id }, targetLabel(item)))) : null;
    const cloudFacts = facts([
      ['云端 Agent ID', agentId(displayCloud) || displayTarget?.cloudAgentId],
      ['创建来源', { studio: 'Studio', console: '控制台' }[displayCloud?.metadata?.creationSource]],
      ['云端对话存储', displayCloud?.storage?.sizeGiB != null ? displayCloud.storage.sizeGiB + ' GiB' : null],
      ['云端挂载路径', displayCloud?.storage?.mountPath],
      ['公网访问', typeof displayCloud?.network?.publicAccess === 'boolean' ? (displayCloud.network.publicAccess ? '已开启' : '已关闭') : null],
      ['专有网络', typeof displayCloud?.network?.vpcAccess === 'boolean' ? (displayCloud.network.vpcAccess ? displayCloud.network.vpcName || '已开启' : '已关闭') : null],
      ['子网', displayCloud?.network?.vpcAccess && displayCloud.network.subnetName || null],
      ['部署环境', deploymentEnvironmentLabel(displayTarget?.environment)], ['区域', displayTarget?.region || displayCloud?.region],
      ['实例状态', displayCloud?.metadata?.status && (DEPLOYMENT_LABELS[displayCloud.metadata.status] || displayCloud.metadata.status)],
      ['当前运行版本', displayCloud?.deployment?.observedVersionId],
      ['部署回执状态', displayTarget?.state && (DEPLOYMENT_LABELS[displayTarget.state] || displayTarget.state)],
      ['本地回执版本', displayTarget?.revision ? 'r' + displayTarget.revision + ' · ' + displayTarget.buildId : null],
      ['发布状态', displayCloud?.deployment?.observedVersionId ? undefined : '未知'],
    ]);
    const canPrepare = isCurrent && !error && detail?.cloudStatus === 'not-linked' && localId;
    const cloudEmpty = h(EmptyState, { title: targets.length > 1 && !selectedId
      ? '选择部署目标' : pending || error || detail?.cloudStatus === 'unknown' ? '云端状态暂不可确认' : '暂无关联的云端 Agent',
    detail: canPrepare ? '可先编辑本地草稿，再发布至云端。' : null,
    action: canPrepare ? h('div', { className: 'ak-workbench-row' },
      Button({ variant: 'outline', onClick: () => onEdit(localId) }, '前往本地编辑'),
      Button({ variant: 'primary', onClick: prepareDelivery }, deliveryLabel)) : null });
    const linkedDraftRestore = targetId && target?.cloudAgentId === cloudId;
    const declarationDraftRestore = !targetId && cloud?.managedRuntime && isManagedRuntimeType(cloud.spec?.runtime?.type);
    const restore = !local && cloudId && (linkedDraftRestore || declarationDraftRestore) && onRestored
      && hostRemote.previewCloudDraftRestore && hostRemote.restoreCloudDraft
      ? h(CloudDraftRestore, { key: `${cloudId}:${targetId || 'declaration'}`, cloudAgentId: cloudId, deploymentId: targetId || null, onRestored, recoveryView: missingDraft }) : null;

    let body;
    if (view === 'local') {
      if (missingDraft) body = h('section', { className: 'ak-draft-empty', 'aria-label': '本地草稿' },
        h('div', { className: 'ak-empty-illustration', 'aria-hidden': true }),
        h('div', null,
          h('h2', null, '抱歉，当前工作区没有本地草稿'),
          restore ? h('ul', null,
            h('li', null, '可从当前线上版本恢复到当前工作区，继续本地编辑与迭代。恢复不会影响云端部署、发布和运行记录。'),
            h('li', null, linkedDraftRestore
              ? '仅支持恢复当前线上版本对应的已发布构建，不支持历史版本、云端草稿或已构建但未发布的版本。'
              : '仅从当前线上版本导入名称、描述和系统提示词。模型和资源需在本地重新绑定。'))
            : h('p', null, '当前没有可验证的线上版本，请先查看发布记录和版本信息。'),
          restore && hostRemote.listCloudAgentVersions
            ? h(CurrentVersion, { agentId: cloudId, refreshKey: [refreshKey, retry, observedVersionId], recovery: true, observedVersionId })
            : restore && observedVersionId && h('p', { className: 'ak-draft-version' }, '恢复版本：' + observedVersionId + '（线上）'),
          restore || Button({ variant: 'outline', onClick: () => { pickView('cloud'); setTab('versions'); } }, '查看发布记录')));
      else if (tab === 'define' && displayLocal) body = h(Definition, { agent: displayLocal, mcpNames, skillNames, target: displayTarget, runningVersion: displayCloud?.deployment?.observedVersionId,
        modelResources: modelResources?.runtime === runtime ? modelResources?.items : null });
      else if (!local) body = h(EmptyState, { title: pending ? '正在读取本地定义' : '当前工作区没有此 Agent 的本地草稿' });
      else if (tab === 'delivery') {
        const tools = h('div', { className: 'ak-workbench-subview' },
          h(AgentBuildComparison, { agent: local, selectedBuildId: localDelivery.buildId
            || (currentIntent ? (completedBuild?.intentId === currentIntent.guided.id ? completedBuild.id : undefined) : reviewedBuildId) }),
          h(DeliveryPage, { focus: localDelivery, embedded: true, mode: 'delivery', onBuildCompleted, onBuildRetry, onViewDeployment }));
        body = oneClick ? h('div', { className: 'ak-workbench-subview' },
          h(PublicationPanel, { key: localId, agentId: localId, startedId: publicationId,
            onComplete: (id, deploymentId) => {
              if (refreshedPublication.current === id) return;
              refreshedPublication.current = id;
              // Preview can retire a deleted instance and switch to a new one.
              if (id === publicationId && publicationSelection.current === selection
                && deploymentId && selection.deploymentId && deploymentId !== selection.deploymentId) {
                setSelection({ agentId: localId, deploymentId });
              } else setBackgroundRead(value => value + 1);
            }, onView: onViewDeployment, onViewCloud: onViewCloudPublications,
            runningVersion: cloudId ? { cloudAgentId: cloudId, versionId: cloud.deployment?.observedVersionId } : null })) : tools;
      }
      else if (tab === 'local-run') {
        const panels = {
          observe: () => h(ObservabilityPage, { focus: localRun, embedded: true }),
          evaluation: () => localId ? h(EvaluationPage, { key: localId, agentId: localId }) : h(EmptyState, { title: '无法确定本地评测的 Agent' }),
        };
        body = h('div', { className: 'ak-workbench-run' },
          h(StudioSubnav, { items: localRunTabs, value: localRunTab, onChange: setLocalRunTab, ariaLabel: '本地运行功能' }),
          panels[localRunTab]());
      }
    } else if (tab === 'automation') {
      body = cloudId ? h(AutomationPage, { key: cloudId, agent: cloud, embedded: true, onBack,
        onNewChat: !ui.agentPresetsUnavailable && canChat ? chat : undefined, chatBusy: binding || deleting }) : cloudEmpty;
    } else if (tab === 'cloud-run') {
      const items = [...runTabs,
        ...(canReadPodLogs ? [{ id: 'logs', label: 'Pod 日志' }] : [])];
      const activeRunTab = items.some(item => item.id === runTab) ? runTab : items[0].id;
      const showDirectory = hasSessionList && onOpenObservedSession;
      body = !cloudId ? cloudEmpty : h('div', { className: 'ak-workbench-run' },
        items.length > 1 && h(StudioSubnav, { items, value: activeRunTab, onChange: setRunTab, ariaLabel: '云端运行记录来源' }),
        activeRunTab === 'traces' ? h(CloudTraceList, { key: cloudId, agentId: cloudId, agentName: cloud.metadata?.name || cloud.name, onOpenTrace, visible })
          : activeRunTab === 'sessions' ? showDirectory ? h('div', null,
            h('div', { hidden: turnsAgent === cloudId }, h(Sessions, { key: cloudId, agentId: cloudId,
              onOpen: session => onOpenObservedSession({ agentId: cloudId, agentName: cloud.metadata?.name || cloud.name, session }),
              onTurns: hasTurns ? () => setTurnsAgent(cloudId) : null })),
            turnsAgent === cloudId && h('div', null,
              Button({ variant: 'ghost', size: 'sm', onClick: () => setTurnsAgent(null) }, '← 返回会话列表'),
              h(CloudSessionTurns, { agentId: cloudId }))) : h(CloudSessionTurns, { key: cloudId, agentId: cloudId })
          : activeRunTab === 'logs' ? visible && h(AgentPodLogs, { key: cloudId, agentId: cloudId }) : h(ObservabilityPage, { focus: cloudRun, embedded: true }));
    } else if (tab === 'versions') {
      let content = cloudEmpty;
      if (cloudId && versionTab === 'history') {
        content = h(ReleaseHistory, { key: cloudId, agentId: cloudId, refreshKey: JSON.stringify([refreshKey, retry]),
          selected: release?.agentId === cloudId ? release.record : null, onSelect: openRelease,
          cloud, visible, onLogs: canReadPodLogs ? openPodLogs : null });
      } else if (cloud && hostRemote.listCloudAgentVersions) {
        content = h(CloudAgentVersions, { key: cloudId, agentId: cloudId, cloud,
          observedVersionId, refreshKey: JSON.stringify([refreshKey, retry]), refreshAttempt: retry,
          deployment: target || null, rollbackPending: publishing || pendingManagedRollout,
          onCloudRollback, onRelease: version => {
            if (!version?.ReleaseId) return;
            openRelease({ AgentId: cloudId, ReleaseId: version.ReleaseId, VersionId: version.VersionId,
              VersionName: version.VersionName });
          } });
      }
      body = h('div', { className: 'ak-workbench-subview' },
        h(StudioSubnav, { variant: 'segmented', items: versionTabs, value: versionTab, onChange: chooseVersionTab, ariaLabel: '版本管理' }), content);
    } else {
      body = h('div', { className: 'ak-workbench-sections' },
        displayCloud ? h('div', { className: 'ak-workbench-view-hint' }, displayFrozen && displayTarget?.revision ? `部署版本 r${displayTarget.revision} · 只读` : '当前云端定义 · 只读') : null,
        displayCloud ? h(Definition, { agent: displayFrozen || displayCloud, mcpNames, skillNames, target: displayTarget, runningVersion: displayCloud?.deployment?.observedVersionId }) : null,
        displayTarget || displayCloud ? Section({ title: '云端状态', meta: cloudStatus, className: 'ak-workbench-card ak-workbench-version-summary' }, cloudFacts) : cloudEmpty);
    }

    const draftActions = view === 'local' && (displayLocal || missingDraft);
    const draftDisabled = !localId || !verified || deleting;
    const displayName = display?.metadata?.name || displayId;
    return h('div', { className: 'ak-workbench', 'data-studio-agent-workbench': id, 'data-view': view, 'data-missing-draft': missingDraft || undefined, 'aria-busy': pending || undefined },
      h('nav', { className: 'ak-workbench-back', 'aria-label': '返回列表', 'data-studio-no-drag': true,
        style: { WebkitAppRegion: 'no-drag', pointerEvents: 'auto' } },
        Button({ variant: 'ghost', 'aria-label': personal ? '返回我的专家' : '返回智能体列表', onClick: onBack, autoFocus: true, 'data-studio-no-drag': true,
          style: { WebkitAppRegion: 'no-drag', pointerEvents: 'auto' } },
          agentIcon(h, 'back')), h('span', { 'aria-current': 'page' }, displayName)),
      h('header', { className: 'studio-page-header ak-workbench-heading' },
        expertPortrait(h, display, 56) || AgentAvatar({ agent: display || initialAgent, size: 56 }),
        h('div', { className: 'ak-workbench-title' },
          h('div', { className: 'ak-workbench-row ak-workbench-name' },
            h('h1', null, displayName),
            draftActions && localId && onEdit && Button({ variant: 'ghost', size: 'sm', 'aria-label': '编辑本地智能体', disabled: draftDisabled,
              onClick: () => onEdit(localId) }, agentIcon(h, 'edit')),
            (verified || cached) && badge(cloudBadges[cloudState], cloudStatus), (verified || cached) && badge(localBadges[localState], displayLocal?.metadata?.revision ? `本地草稿 r${displayLocal.metadata.revision}` : undefined)),
          h('div', { className: 'ak-workbench-meta' },
            h('span', { className: 'ak-workbench-id' }, h('code', null, displayId),
              Button({ size: 'sm', variant: 'ghost', onClick: copyId, 'aria-label': '复制 Agent ID', title: '复制 Agent ID' }, agentIcon(h, 'copy')),
              copyStatus ? h('span', { className: 'studio-toast', role: 'status' }, copyStatus) : null),
            !missingDraft && displayCloud?.metadata?.creationSource && h('span', null, { studio: 'Studio 创建', console: '控制台创建' }[displayCloud.metadata.creationSource]),
            !missingDraft && cloudId && hostRemote.listCloudAgentVersions && h(CurrentVersion, { agentId: cloudId, refreshKey: [refreshKey, retry, observedVersionId] }),
            local?.metadata?.restoreSource ? h(Pill, null, local.metadata.restoreSource.kind === 'cloud-declaration' ? '从云端定义导入' : '已从云端恢复') : null)),
        Button({ className: 'ak-workbench-refresh studio-refresh-control', size: 'sm', variant: 'ghost', disabled: pending, 'aria-label': '刷新 Agent 详情', title: '刷新',
          onClick: () => { setRetry(value => value + 1); } }, refreshIcon(h))),
      h('div', { className: 'ak-workbench-viewline' },
        h(StudioSubnav, { variant: 'segmented', items: [{ id: 'local', label: '本地 Agent' }, { id: 'cloud', label: '云端 Agent' }], value: view, onChange: pickView, ariaLabel: 'Agent 视角' }),
        cloudTarget || (view === 'cloud' && target ? h('span', { className: 'ak-workbench-target-label' }, deploymentLocationLabel(target)) : null),
        // #23857: an unpublished-change hint sits directly under the local/cloud
        // switch. It follows the real local state, so an unknown cloud status
        // never masquerades as "unpublished changes".
        !missingDraft && draftHint ? h('div', { className: 'ak-workbench-draft-hint', role: 'status' }, badge(draftHint)) : null,
        h('div', { className: 'studio-page-actions ak-workbench-actions' },
          cloudOnlyKsxc && h(Pill, null, '此 KSXC 认证仅支持云端对话，请发布后切换到云端 Agent。'),
          ui.agentPresetsUnavailable && canChat && h(Pill, null, '智能体对话需使用 Studio 桌面端'),
          !ui.agentPresetsUnavailable && Button({ size: 'sm', className: 'ak-workbench-chat-action', variant: draftActions ? 'outline' : 'primary', 'aria-label': view === 'local' ? '对话 · 本地 Agent' : undefined,
            disabled: !canChat || binding || deleting, onClick: () => chat() },
            agentIcon(h, 'chat'), binding ? '正在打开对话…' : view === 'local' ? '对话' : '对话 · 云端 Agent'),
          cloudDelete,
          view === 'local' && draftActions && onDeleteLocal ? Button({ size: 'sm', variant: 'outline', disabled: draftDisabled, onClick: () => deleteAgent('local', onDeleteLocal, localId) },
            deleting ? '删除中…' : '删除') : null,
          view === 'local' && draftActions ? Button({ size: 'sm', variant: 'outline', disabled: draftDisabled, onClick: () => onEdit(localId) }, '编辑') : null,
          view === 'local' && draftActions ? Button({ size: 'sm', variant: 'primary', disabled: draftDisabled || publishDisabled, title: localState === 'current' ? '当前草稿已发布' : undefined, onClick: prepareDelivery }, missingDraft ? '发布至云端' : deliveryLabel) : null)),
      !missingDraft && h(StudioPageTabs, { items: view === 'local' ? localTabs : cloudTabs, value: tab, onChange: chooseTab, ariaLabel: view === 'local' ? '本地 Agent 功能' : '云端 Agent 功能' }),
      error ? Note({ role: 'alert', tone: 'warn' }, cached ? `刷新失败，当前显示上次读取的详情。${error}` : error) : null,
      actionError ? Note({ role: 'alert', tone: 'danger' }, actionError) : null,
      pending ? Note({ role: 'status' }, cached ? '正在刷新 Agent 详情…' : '正在读取 Agent 详情…') : null,
      view === 'cloud' && isCurrent && !error ? detail?.warnings?.map(warning => Note({ key: warning.code || warning.message, tone: 'warn' }, warning.message)) : null,
      view === 'cloud' && cloud && !local ? h('div', { className: 'ak-workbench-recovery-banner' },
        h('span', null, restore ? (linkedDraftRestore ? '可从已验证部署恢复本地草稿。' : '可用当前云端定义生成本地草稿。')
          : '当前工作区没有本地草稿。'), restore) : null,
      missingDraft ? body : h('div', { className: 'ak-workbench-content', role: 'tabpanel', 'aria-label': (view === 'local' ? localTabs : cloudTabs).find(item => item.id === tab)?.label }, body),
      deliveryReview && oneClick ? h(PublishConfirm, { key: JSON.stringify([localId, deliveryReview.revision, deliveryReview.sourceCloudAgentId]), agentId: localId, agentName: display?.metadata?.name || localId,
        revision: deliveryReview.revision, targets: deliveryTargets, initialTarget: deliveryReview.deploymentId, sourceCloudAgentId: deliveryReview.sourceCloudAgentId,
        onStarted: publicationStarted, onClose: () => setDeliveryReview(null),
        ...(hostRemote.previewCloudDraftRestore && hostRemote.restoreCloudDraft && hostRemote.deleteLocalAgent ? { onRegenerateDraft: regenerateFromCloud } : {}) })
        : deliveryReview ? h(ResourceDialog, { title: '核对云端交付', manageFocus: true, onClose: () => setDeliveryReview(null) },
        h('div', { className: 'ak-workbench-delivery-review' },
          Summary({ rows: [['Agent', display?.metadata?.name || localId], ['草稿修订', `r${deliveryReview.revision}`],
            ['冻结构建', deliveryReview.buildId || '构建此修订'], ['后续步骤', '检查部署 → 更新所选实例 → 核对运行状态']] }),
          h('label', null, '目标实例', Select({ 'aria-label': '交付目标', value: deliveryReview.deploymentId,
            onChange: event => setDeliveryReview(previous => ({ ...previous, deploymentId: event.target.value, acknowledged: false })) },
          h('option', { value: '', disabled: true }, '请选择目标实例'), deliveryTargets.map(item => h('option', { key: item.id, value: item.id }, targetLabel(item))))),
          reviewTarget ? Note({ tone: 'warn' }, '交付会更新所选实例，可能影响正在运行的版本。检查完成后可核对实例和资源，再确认更新。') : null,
          reviewTarget ? Switch({ label: '我已知晓会更新所选实例', checked: deliveryReview.acknowledged,
            onChange: event => setDeliveryReview(previous => ({ ...previous, acknowledged: event.target.checked })) }) : null,
          deliveryReview.revision !== revision ? Note({ tone: 'warn' }, '草稿修订已变化，请关闭后重新核对。') : null,
          h('div', { className: 'ak-workbench-row' },
            Button({ variant: 'outline', onClick: () => setDeliveryReview(null) }, '取消'),
            Button({ variant: 'primary', disabled: !canConfirmDelivery, onClick: () => {
              if (canConfirmDelivery) startDelivery(deliveryReview.deploymentId, deliveryReview.buildId);
            } }, '开始交付')))) : null);
  }
  return AgentWorkbenchPage;
}
