import { createObservedSessionPage } from './cloud-trace-list.mjs';
import { agentPublicationStatus, isDeploymentTarget, localPublicationStatus, workbenchUpdatedAt } from '../../agent-workbench-status.mjs';
import { createFormKit } from '../components/form-kit.mjs';
import { createCloudTraceDetail } from '../components/cloud-trace-detail.mjs';
import { agentIcon, createAgentTableControls } from '../components/agent-table.mjs';
import { AGENT_DETAIL_EVENT, consumeAgentDetail, peekAgentDetail } from '../state/agent-detail-intent.mjs';
import { deploymentLocationLabel, deploymentWatchKey, followDeployments } from '../state/deployment.mjs';
import { MANUAL_AGENT_CREATE_EVENT, consumeManualAgentCreate } from '../state/agent-create-intent.mjs';
import { confirmAgentDeletion, createAgentWorkbenchPage } from './agent-workbench.mjs';
import { createCloudSessionPage } from './cloud-session.mjs';

const filters = [['all', '全部'], ['linked', '已关联云端'], ['local-only', '仅本地']];
const columns = ['Agent 名称 / ID', '状态', '负责人', '最近更新时间', '操作'];
const EMPTY_VALUE = '— —';
const agentIdOf = agent => agent?.metadata?.id || agent?.id || '';
const listDateFormat = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeStyle: 'medium', hourCycle: 'h23' });

const cloudStates = {
  published: ['已发布', 'ok'], unpublished: ['未发布', 'neutral'], publishing: ['发布中', 'loading'],
  deleting: ['删除中', 'loading'], failed: ['发布失败', 'danger'], unknown: ['状态未知', 'neutral'],
};
const localStates = {
  imported: ['已从云端导入', 'neutral'], pending: ['发布待确认', 'loading'], current: ['无未发布变更', 'neutral'], changed: ['有未发布变更', 'warn'], unknown: ['状态未知', 'neutral'], none: [EMPTY_VALUE, 'neutral'],
};

export function createAgentPages({ ui, window = globalThis.window, hostRemote, actions }) {
  const { React: { createElement: h, useState, useEffect, useRef }, Menu, MenuItemButton, RuntimeCatalogPage, EmptyState, RUNTIME_LABELS, AgentCreatePage, AgentEditPage } = ui;
  const { Button } = createFormKit(ui);
  const { Search, Sort, Pager } = createAgentTableControls(ui);
  const AgentWorkbenchPage = createAgentWorkbenchPage({ ui, window, hostRemote, actions });
  const ObservedSessionPage = createObservedSessionPage({ ui, hostRemote });
  const CloudTraceDetail = createCloudTraceDetail(ui, hostRemote);
  const CloudSessionPage = createCloudSessionPage({ ui, window, hostRemote, actions });
  const oneClickPublication = Boolean(hostRemote.preparePublication && hostRemote.publishAgent && hostRemote.agentPublications);

  function AgentWorkspace({ onNavigate, onOpenCatalog, directory: Directory = AgentsPage, dshModel, onCustomize }) {
    const incoming = peekAgentDetail(window);
    const submittedPublications = useRef(new Map()).current;
    const [{ view, tracePage, observedSession, presetRuntime, focusRuntime }, setPage] = useState({ view: incoming ? 'detail' : 'list' });
    const setView = view => setPage({ view });
    const [created, setCreated] = useState(null);
    const [editingAgent, setEditingAgent] = useState(null);
    const [selectedAgent, setSelectedAgent] = useState(incoming || null);
    const [sessionAgent, setSessionAgent] = useState(null);
    const [detailRefresh, setDetailRefresh] = useState(0);
    const [deliveryAfterSave, setDeliveryAfterSave] = useState(null);
    const [publishOnOpen, setPublishOnOpen] = useState(false);
    useEffect(() => {
      const openManualCreate = () => { consumeManualAgentCreate(); setSelectedAgent(null); setDeliveryAfterSave(null); setView('create'); };
      window.addEventListener(MANUAL_AGENT_CREATE_EVENT, openManualCreate);
      const showDetail = () => {
        const agent = consumeAgentDetail(window);
        if (agent) { setDeliveryAfterSave(null); open(agent); }
      };
      window.addEventListener(AGENT_DETAIL_EVENT, showDetail);
      if (consumeManualAgentCreate()) setView('create');
      showDetail();
      return () => {
        window.removeEventListener(MANUAL_AGENT_CREATE_EVENT, openManualCreate);
        window.removeEventListener(AGENT_DETAIL_EVENT, showDetail);
      };
    }, []);

    const list = () => { setSelectedAgent(null); setDeliveryAfterSave(null); setPublishOnOpen(false); setView('list'); };
    const open = (agent, publish = false) => { setSelectedAgent(agent); setPublishOnOpen(publish); setView('detail'); };
    const edit = id => { setEditingAgent(id); setView('edit'); };
    // #23919: selecting 「智能体」 in the sidebar returns the detail and its
    // drill-downs to the list (keeping list filters). Form views own their
    // unsaved-change protection and are left untouched.
    useEffect(() => {
      const reset = () => {
        if (!['detail', 'cloud-session', 'observed-session', 'cloud-trace'].includes(view)) return;
        list();
      };
      window.addEventListener('agentkit-studio:agent-nav-reset', reset);
      return () => window.removeEventListener('agentkit-studio:agent-nav-reset', reset);
    }, [view]);
    const dispatch = (name, detail) => window.dispatchEvent(new (window.CustomEvent || globalThis.CustomEvent)(name, { detail }));
    const notifyChanged = agentId => {
      const scope = String(agentId).startsWith('ar-local-') ? 'local' : 'cloud';
      dispatch(`agentkit-studio:${scope}-agent-changed`, { agentId });
    };
    const deleteAgent = async (remove, agentId) => {
      const result = await remove(agentId);
      if (result !== false) notifyChanged(agentId);
      return result;
    };
    const deleteFromList = async (row, allowCloud, onConfirmed) => {
      const id = agentIdOf(row.agent);
      const targets = allowCloud ? (row.deployments || []).filter(item => item.deploymentType === 'ManagedRuntime'
        && item.cloudAgentId && !['DELETED', 'DELETING', 'DELETE_UNKNOWN'].includes(item.state)) : [];
      const choices = [];
      if (row.localAgent) choices.push({ value: 'local', label: '本地草稿 · ' + (row.localAgent.metadata.slug || id) });
      for (const item of targets) choices.push({ value: item.id, label: [deploymentLocationLabel(item), item.cloudAgentId].filter(Boolean).join(' · ') });
      if (!row.localAgent && !row.deployments?.length && allowCloud && row.agent.managedRuntime) {
        choices.push({ value: 'cloud', label: '云端实例 · ' + id });
      }
      if (!choices.length) return false;
      const scope = choices.length > 1 ? await actions.confirm({ title: '删除智能体', danger: true, confirmLabel: '删除所选项',
        detail: '选择要删除的草稿或云端实例。删除云端实例后，其访问凭据也会失效。',
        choiceLabel: '删除范围', choices }) : await confirmAgentDeletion(actions, choices[0].value === 'local') && choices[0].value;
      if (!choices.some(item => item.value === scope)) return false;
      onConfirmed(scope === 'local' ? 'local' : 'cloud');
      if (scope === 'local') return deleteAgent(hostRemote.deleteLocalAgent, id);
      if (scope === 'cloud') return deleteAgent(hostRemote.deleteManagedAgent, id);
      const target = targets.find(item => item.id === scope);
      const receipt = await hostRemote.removeDeployment(target.id);
      notifyChanged(target.cloudAgentId);
      if (receipt?.state !== 'DELETED' && receipt?.state !== 'DELETING') throw Error('云端尚未确认删除，请刷新核对。');
      return receipt;
    };
    const renameDraft = async (id, revision, name) => {
      const result = await hostRemote.updateAgent(id, undefined, revision, name);
      if (result?.metadata?.id !== id || result.metadata.name !== name) throw Error('草稿名称尚未确认，请刷新核对。');
      notifyChanged(id);
    };
    const returnToAgent = () => setView(selectedAgent ? 'detail' : 'list');
    const openCloudSession = agent => { setSessionAgent(agent); setView('cloud-session'); };
    const savedDraft = agent => {
      setCreated({ ...agent, updated: true });
      setDetailRefresh(value => value + 1);
      returnToAgent();
      notifyChanged(agent.id);
    };

    return h('div', { 'data-agent-workspace-view': view },
      h('div', { hidden: view !== 'list' }, h(Directory, {
        dshModel, onNavigate, onCustomize,
        created, visible: view === 'list', submittedPublications, focusRuntime,
        onOpen: open,
        onEdit: agent => { setSelectedAgent(Directory === AgentsPage ? agent : null); edit(agentIdOf(agent)); },
        onDelete: deleteFromList, onRename: renameDraft,
        onDeleteExpert: id => deleteAgent(hostRemote.deleteLocalAgent, id),
        onPublish: agent => open(agent, true),
        onSmartCreate: () => dispatch('agentkit-studio:open-authoring'),
        onManualCreate: () => { setCreated(null); setView('create'); },
        onOpenTemplates: onOpenCatalog || (() => onNavigate('experts')),
        onOpenRuntime: () => setView('runtime'),
        onOpenNativeDsh: target => { setSelectedAgent(null); openCloudSession({ ...target, carrier: 'native-dev' }); },
      })),
      view === 'runtime' ? h(RuntimeCatalogPage, {
        onBack: () => setPage({ view: 'list', focusRuntime: true }),
        onCreate: runtime => { setCreated(null); setPage({ view: 'create', presetRuntime: runtime }); },
      }) : null,
      view === 'create' ? h(AgentCreatePage, {
        presetRuntime, onBack: presetRuntime ? () => setView('runtime') : list,
        layout: 'workbench', quickExpert: Directory !== AgentsPage, dshModel, ModelSettingsSection: ui.ModelSettingsSection,
        onCreated: agent => { setCreated(agent); list(); notifyChanged(agent.id); },
        oneClickPublication,
        onSavedForDelivery: oneClickPublication ? agent => {
          setCreated(agent);
          setDeliveryAfterSave({ agentId: agent.id, revision: agent.revision });
          setSelectedAgent({ metadata: { id: agent.id, name: agent.name, local: true, revision: agent.revision } });
          setView('detail');
          notifyChanged(agent.id);
        } : undefined,
      }) : null,
      view === 'edit' ? h(AgentEditPage, {
        key: editingAgent, agentId: editingAgent, layout: 'workbench',
        personalExpert: Directory !== AgentsPage && !selectedAgent,
        onBack: returnToAgent,
        onSaved: savedDraft,
        oneClickPublication,
        onSavedForDelivery: selectedAgent ? agent => {
          setDeliveryAfterSave({ agentId: agent.id, revision: agent.revision });
          savedDraft(agent);
        } : undefined,
      }) : null,
      view === 'cloud-session' && sessionAgent ? h(CloudSessionPage, {
        key: sessionAgent.id, agent: sessionAgent,
        onBack: () => { setSessionAgent(null); returnToAgent(); },
      }) : null,
      selectedAgent ? h('div', { hidden: view !== 'detail' }, h(AgentWorkbenchPage, {
        personal: Directory !== AgentsPage,
        key: agentIdOf(selectedAgent), initialAgent: selectedAgent, visible: view === 'detail', refreshKey: detailRefresh, onBack: list, onEdit: edit, onEditManaged: edit, onNavigate,
        onPublicationStarted: (agentId, operationId) => submittedPublications.set(agentId, operationId),
        onOpenObservedSession: target => setPage({ view: 'observed-session', observedSession: target }),
        onOpenTrace: target => setPage({ view: 'cloud-trace', tracePage: target }),
        publishOnOpen, onPublishOnOpenConsumed: () => setPublishOnOpen(false),
        deliveryAfterSave,
        onDeliveryAfterSaveConsumed: consumed => setDeliveryAfterSave(pending => pending === consumed ? null : pending),
        onDeleteLocal: agentId => deleteAgent(id => hostRemote.deleteLocalAgent(id), agentId),
        onDeleteManaged: agentId => deleteAgent(id => hostRemote.deleteManagedAgent(id), agentId),
        onOpenCloudSession: openCloudSession,
        onRestored: ({ localAgentId }) => {
          setSelectedAgent(previous => ({ ...previous, deployment: undefined, metadata: { ...previous.metadata, id: localAgentId, local: true } }));
          notifyChanged(localAgentId);
        },
      })) : null,
      observedSession && h('div', { hidden: view !== 'observed-session' }, h(ObservedSessionPage, {
        ...observedSession, visible: view === 'observed-session', onBack: () => setView('detail'),
        onOpenTrace: target => setPage({ view: 'cloud-trace', tracePage: target, observedSession }),
      })),
      view === 'cloud-trace' ? h(CloudTraceDetail, { ...tracePage,
        onBack: () => observedSession ? setPage({ view: 'observed-session', observedSession }) : setView('detail') }) : null);
  }

  function AgentsPage({ created, visible = true, submittedPublications, onOpen, onEdit, onDelete, onRename, onPublish, onSmartCreate, onManualCreate, onOpenTemplates, onOpenRuntime, focusRuntime, onOpenNativeDsh }) {
    const [query, setQuery] = useState('');
    const [filter, setFilter] = useState('all');
    const [publication, setPublication] = useState('all');
    const [sort, setSort] = useState('updated-desc');
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(20);
    const [catalog, setCatalog] = useState(null);
    const [request, setRequest] = useState(null);
    const [createMenuOpen, setCreateMenuOpen] = useState(false);
    const createMenuCloseTimer = useRef(null);
    const [feedback, setFeedback] = useState(null);
    const [renaming, setRenaming] = useState(null);
    const renamePending = useRef(false);
    const [filterDraft, setFilterDraft] = useState(null);
    const [deleting, setDeleting] = useState(null);
    const deletePending = useRef('');
    const [nativeTarget, setNativeTarget] = useState(null);
    const active = useRef(null);
    const key = JSON.stringify([query, filter, publication, sort, page, pageSize]);
    const current = catalog?.key === key ? catalog : null;
    const status = request?.key === key ? request.status : 'loading';
    const rows = current?.items || [];
    const total = current?.total || 0;
    const warnings = current?.warnings || [];

    const cancelCreateMenuClose = () => {
      if (createMenuCloseTimer.current !== null) {
        clearTimeout(createMenuCloseTimer.current);
        createMenuCloseTimer.current = null;
      }
    };
    const openCreateMenu = () => {
      cancelCreateMenuClose();
      setCreateMenuOpen(true);
    };
    const scheduleCreateMenuClose = () => {
      cancelCreateMenuClose();
      createMenuCloseTimer.current = setTimeout(() => {
        createMenuCloseTimer.current = null;
        setCreateMenuOpen(false);
      }, 220);
    };
    useEffect(() => () => cancelCreateMenuClose(), []);

    async function load(background = false) {
      active.current?.abort();
      const controller = new AbortController();
      active.current = controller;
      const keepRows = Boolean(background && current);
      setRequest({ key, status: keepRows ? 'refreshing' : 'loading' });
      try {
        const result = await hostRemote.agentWorkbenchList({ source: 'all', filter, publication, sort, page, pageSize, query, includeAvatars: false }, controller.signal);
        if (controller.signal.aborted) return;
        const items = Array.isArray(result?.items) ? result.items : [];
        const count = Number.isFinite(result?.total) ? result.total : items.length;
        const lastPage = Math.max(1, Math.ceil(count / pageSize));
        if (page > lastPage) { setPage(lastPage); return; }
        setCatalog({ key, items, total: count, warnings: result?.warnings || [], statusCounts: result?.statusCounts });
        setRequest({ key, status: 'ready' });
      } catch (reason) {
        if (!controller.signal.aborted) setRequest({ key, status: keepRows ? 'stale' : 'error', error: reason?.message || 'Agent 列表暂不可读取' });
      } finally {
        if (active.current === controller) active.current = null;
      }
    }

    useEffect(() => {
      if (!visible || !hostRemote.nativeDshTarget) return;
      const controller = new AbortController();
      hostRemote.nativeDshTarget(controller.signal).then(({ target } = {}) => {
        if (!controller.signal.aborted) setNativeTarget(typeof target?.id === 'string' && typeof target.sessionId === 'string' ? target : null);
      }).catch(() => { if (!controller.signal.aborted) setNativeTarget(null); });
      return () => controller.abort();
    }, [visible]);
    useEffect(() => {
      if (!visible) return;
      void load(Boolean(current));
      return () => active.current?.abort();
    }, [key, visible]);
    const watchKey = deploymentWatchKey(rows.flatMap(row => row.deployments || []));
    const watchCloud = rows.some(row => row.cloudAgent && ['publishing', 'deleting'].includes(agentPublicationStatus(row)));
    useEffect(() => {
      if (!visible || !hostRemote.refreshDeployment) return;
      return followDeployments(watchKey, { refresh: hostRemote.refreshDeployment, watchCloud,
        submittedPublications, readPublications: hostRemote.agentPublications,
        onFailure: item => setFeedback({ error: true, message: `${item.agentName || '智能体'}发布失败。${item.failure?.message || '请在发布记录中查看原因。'}` }),
        document: window.document, reload: () => load(true) });
    }, [key, visible, watchKey, watchCloud]);
    useEffect(() => {
      if (!visible) return;
      const changed = () => { void load(true); };
      window.addEventListener('agentkit-studio:local-agent-changed', changed);
      window.addEventListener('agentkit-studio:cloud-agent-changed', changed);
      return () => { window.removeEventListener('agentkit-studio:local-agent-changed', changed); window.removeEventListener('agentkit-studio:cloud-agent-changed', changed); };
    }, [key, catalog, visible]);

    async function remove(row) {
      if (deletePending.current) return;
      const id = agentIdOf(row.agent);
      deletePending.current = id;
      setFeedback(null);
      try {
        const result = await onDelete(row, status === 'ready', scope => setDeleting({ id, scope }));
        if (result !== false) setFeedback({ message: result?.state === 'DELETING' ? '云端正在删除' : '删除成功' });
      } catch (reason) {
        setFeedback({ error: true, message: reason?.message || '删除失败，请重试' });
      } finally {
        deletePending.current = '';
        setDeleting(null);
      }
    }
    async function saveName(event) {
      event.preventDefault();
      const name = renaming?.name.trim();
      if (!name || renamePending.current) return;
      renamePending.current = true;
      setRenaming({ ...renaming, saving: true });
      try {
        await onRename(renaming.id, renaming.revision, name);
        setRenaming(null);
        setFeedback({ message: '名称已保存' });
      } catch (error) {
        setRenaming({ ...renaming, saving: false });
        setFeedback({ error: true, message: error?.message || '名称保存失败' });
      } finally { renamePending.current = false; }
    }
    async function copy(value) {
      try {
        await window.navigator.clipboard.writeText(value);
        setFeedback({ message: '已复制' });
      } catch {
        setFeedback({ error: true, message: '复制失败' });
      }
    }
    const action = (label, handler, disabled, icon) => Button({ variant: 'ghost', size: 'sm', className: 'ak-agent-text-action', disabled,
      'aria-label': icon ? label : undefined, title: icon ? label : undefined, onClick: event => { event.stopPropagation(); void handler(); } },
    icon ? agentIcon(h, icon) : label);
    const stateLine = (label, [value, tone], cloudState) => h('span', { 'data-tone': tone, 'data-studio-agent-cloud-status': cloudState },
      h('span', null, label), tone === 'loading' ? agentIcon(h, 'loading') : h('i', { className: 'ak-agent-status-dot', 'aria-hidden': true }), value);

    const listRow = row => {
      const agent = row.agent;
      const metadata = agent?.metadata || {};
      const id = agentIdOf(agent);
      const displayId = row.localAgent?.metadata?.slug || id;
      const runtime = agent?.spec?.runtime?.type;
      const runtimeName = RUNTIME_LABELS[runtime] || runtime;
      const verifiedCloud = status === 'stale' ? 'unknown' : row.cloudStatus;
      const publicationState = deleting?.id === id && deleting.scope === 'cloud' ? 'deleting'
        : status === 'stale' ? 'unknown' : agentPublicationStatus(row);
      const localState = localPublicationStatus(row.localAgent, row.deployments, verifiedCloud, row.cloudAgent);
      const cloudOwner = row.cloudAgent?.metadata;
      const owner = [cloudOwner?.ownerName, cloudOwner?.owner, metadata.ownerName, metadata.owner]
        .find(value => typeof value === 'string' && value.trim());
      const timestamp = workbenchUpdatedAt(row);
      const date = timestamp ? new Date(timestamp) : null;
      const editable = row.localAgent || (row.presence === 'cloud-only' && agent.managedRuntime && !agent.deployment?.id && status !== 'stale');
      const linked = (row.deployments || []).filter(isDeploymentTarget);
      const canDelete = row.localAgent || (status === 'ready' && (editable ||
        linked.some(item => item.deploymentType === 'ManagedRuntime' && item.cloudAgentId && !['DELETING', 'DELETE_UNKNOWN'].includes(item.state))));
      const selected = row.localAgent && linked.length === 1 ? { ...row.localAgent, deployment: { id: linked[0].id } } : agent;
      return h('tr', { key: id, role: 'row', 'data-studio-agent-row': id, onClick: () => onOpen(selected) },
        h('td', { role: 'cell' }, h('div', { className: 'ak-agent-row-name' },
          renaming?.id === id ? h('form', { className: 'ak-agent-rename', onClick: event => event.stopPropagation(), onSubmit: saveName,
            onKeyDown: event => { if (event.key === 'Escape' && !renamePending.current) setRenaming(null); } },
            h('input', { autoFocus: true, required: true, maxLength: 128, className: 'af-input', 'aria-label': '智能体名称', value: renaming.name,
              disabled: renaming.saving, onChange: e => setRenaming({ ...renaming, name: e.target.value }) }),
            Button({ size: 'sm', type: 'submit', disabled: !renaming.name.trim() || renaming.saving }, '保存名称'),
            Button({ size: 'sm', disabled: renaming.saving, onClick: () => setRenaming(null) }, '取消')) : h('div', { className: 'ak-agent-name-line' },
            h('button', { type: 'button', className: 'ak-agent-name', title: runtimeName ? `${displayId} · ${runtimeName}` : displayId,
              'data-studio-agent-card': id, onClick: event => { event.stopPropagation(); onOpen(selected); } }, h('strong', null, metadata.name || id)),
            row.localAgent && onRename ? action('修改名称', () => setRenaming({ id, name: metadata.name || '', revision: metadata.revision }),
              !!deleting || !Number.isSafeInteger(metadata.revision), 'edit') : null,
            action('复制 Agent 名称', () => copy(metadata.name || id), false, 'copy')),
          h('div', { className: 'ak-agent-name-line' }, h('span', { className: 'ak-agent-byline', title: displayId }, displayId),
            action('复制 Agent ID', () => copy(displayId), false, 'copy')))),
        h('td', { role: 'cell' }, h('div', { className: 'ak-agent-row-status' },
          stateLine('云端', cloudStates[publicationState], verifiedCloud),
          stateLine('本地', deleting?.id === id && deleting.scope === 'local' ? ['删除中', 'loading'] : localStates[localState]))),
        h('td', { role: 'cell', className: 'ak-agent-owner' }, h('span', { className: 'ak-agent-mobile-label', 'aria-hidden': true }, '负责人'), owner || EMPTY_VALUE),
        h('td', { role: 'cell', className: 'ak-agent-updated' }, h('span', { className: 'ak-agent-mobile-label', 'aria-hidden': true }, '最近更新'),
          date ? h('time', { dateTime: date.toISOString(), title: date.toLocaleString('zh-CN') }, listDateFormat.format(date)) : EMPTY_VALUE),
        h('td', { role: 'cell' }, h('div', { className: 'ak-agent-row-actions' },
          editable && onEdit ? action('编辑', () => onEdit(selected), !!deleting) : null,
          canDelete && onDelete ? action('删除', () => remove(row), !!deleting) : null,
          // #23853: publication lives on the detail page; the list column no longer offers it.
          !editable && !canDelete ? EMPTY_VALUE : null)));
    };
    const skeletons = [0, 1, 2].map(row => h('tr', { key: row, 'aria-hidden': true }, columns.map(column => h('td', { key: column }, h('span', { className: 'ak-agent-skeleton' })))));
    const ready = status === 'ready' || status === 'refreshing' || status === 'stale';
    const filtered = Boolean(query.trim() || filter !== 'all' || publication !== 'all');
    const clear = () => { setQuery(''); setFilter('all'); setPublication('all'); setPage(1); };
    const emptyTitle = warnings.length ? '当前没有可显示的 Agent' : filtered ? '没有匹配的 Agent' : '还没有 Agent';
    const emptyAction = filtered ? Button({ onClick: clear }, '清除搜索和筛选') : warnings.length ? Button({ onClick: () => void load(true) }, '重试') : null;

    return h('div', { className: 'ak-agents-list ak-agent-directory-page' },
      warnings.length ? h('p', { className: 'ak-agent-directory-info', role: 'status' },
        agentIcon(h, 'information'), warnings.map(item => item.message || item).join(' ')) : null,
      h('div', { className: 'ak-agent-scope' },
        h('div', { className: 'studio-chips ak-agent-filters', role: 'group', 'aria-label': 'Agent 范围' }, filters.map(([value, label]) =>
          h('button', { key: value, type: 'button', 'aria-pressed': filter === value, onClick: () => { setFilter(value); setPage(1); } }, label))),
        visible ? Button({ variant: 'ghost', className: 'ak-agent-runtime-link', onClick: onOpenRuntime, autoFocus: focusRuntime },
          '运行目标', agentIcon(h, 'pager-chevron')) : null),
      h('div', { className: 'ak-agents-toolbar' },
        visible ? h(Menu, { open: createMenuOpen, portal: true, align: 'start',
          listClassName: 'studio-menu ak-agent-create-menu', onClose: () => { cancelCreateMenuClose(); setCreateMenuOpen(false); },
          anchor: Button({ variant: 'primary', className: 'ak-agent-create', 'aria-haspopup': 'menu',
            'aria-expanded': createMenuOpen, 'aria-label': '新建', title: '新建 Agent',
            onMouseEnter: openCreateMenu, onMouseLeave: scheduleCreateMenuClose, onFocus: openCreateMenu,
            onClick: () => { cancelCreateMenuClose(); setCreateMenuOpen(true); } }, agentIcon(h, 'add'), '新建') },
        [['智能新建', onSmartCreate], ['手动新建', onManualCreate], ['从专家模板创建', onOpenTemplates]].map(([label, run]) =>
          h(MenuItemButton, { key: label, onMouseEnter: cancelCreateMenuClose, onMouseLeave: scheduleCreateMenuClose,
            onSelect: () => { cancelCreateMenuClose(); setCreateMenuOpen(false); run?.(); } }, label))) : null,
        visible && nativeTarget && onOpenNativeDsh ? Button({ variant: 'ghost', onClick: () => onOpenNativeDsh(nativeTarget) }, '打开 DEV 原生 DSH 会话') : null,
        h('div', { className: 'ak-agent-directory-tools' },
          Search({ label: '搜索 Agent', placeholder: '请输入名称或 ID 关键词', value: query,
            onChange: event => { setQuery(event.target.value); setPage(1); }, refreshLabel: '刷新 Agent', busy: status === 'refreshing', onRefresh: () => void load(true) }))),
      created ? h('div', { role: 'status', className: 'ak-agents-notice' }, `${created.updated ? '已保存' : '已创建'} ${created.name || created.id}（r${created.revision || 1}）`) : null,
      feedback ? h('p', { className: 'ak-agents-notice', role: feedback.error ? 'alert' : 'status' }, feedback.message) : null,
      status === 'refreshing' ? h('p', { className: 'af-note', role: 'status' }, '正在刷新 Agent 列表…') : null,
      status === 'stale' ? h('p', { className: 'af-note', role: 'alert', 'data-tone': 'warn' }, `刷新失败，当前显示上次结果。${request.error}`) : null,
      h('section', { 'data-studio-agent-list': 'true', 'aria-busy': status === 'loading' || status === 'refreshing' || undefined, className: 'ak-agents-list' },
        h('div', { 'data-studio-agent-grid': 'true', className: 'studio-table-scroll ak-agent-directory-scroll' },
          h('table', { className: 'studio-tbl ak-agent-directory', role: 'table', 'aria-label': '智能体列表' },
            h('colgroup', null, columns.map(column => h('col', { key: column }))),
            h('thead', { role: 'rowgroup' }, h('tr', { role: 'row' }, columns.map((column, index) => h('th', { key: column, role: 'columnheader', scope: 'col',
              'aria-sort': index === 3 ? (sort === 'updated-asc' ? 'ascending' : 'descending') : undefined },
            h('div', { className: 'ak-agent-column-heading' }, column, index === 1 ? h(Menu, { open: filterDraft !== null && visible,
              portal: true, align: 'start', onClose: () => setFilterDraft(null),
              anchor: Button({ className: 'ak-agent-filter-trigger', size: 'sm', variant: 'ghost', 'aria-label': '筛选云端发布状态',
                'aria-haspopup': 'menu', 'aria-expanded': filterDraft !== null, 'data-active': publication !== 'all',
                onClick: () => setFilterDraft(filterDraft === null ? publication : null) }, agentIcon(h, 'status-filter')) },
              h('div', { className: 'ak-agent-filter-options' },
                [['all', '全部状态'], ...Object.entries(cloudStates).map(([id, [label]]) =>
                  [id, current?.statusCounts ? `${label}（${current.statusCounts[id] || 0}）` : label])].map(([id, label]) =>
                    h('label', { key: id }, h('input', { type: 'radio', name: 'studio-publication-filter', checked: filterDraft === id,
                      onChange: () => setFilterDraft(id) }), label)),
                h('div', { className: 'ak-workbench-row' }, Button({ size: 'sm', onClick: () => setFilterDraft(null) }, '取消'),
                  Button({ variant: 'primary', size: 'sm', onClick: () => { setPublication(filterDraft); setPage(1); setFilterDraft(null); } }, '确定')))) : index === 3 ? Sort({ label: '按最近更新时间排序', ascending: sort === 'updated-asc',
              onClick: () => { setSort(sort === 'updated-asc' ? 'updated-desc' : 'updated-asc'); setPage(1); } }) : null))))),
            h('tbody', { role: 'rowgroup' }, status === 'loading' ? skeletons : ready ? rows.map(listRow) : null))),
        status === 'error' ? h(EmptyState, { illustration: 'load', title: 'Agent 列表读取失败', detail: request.error, action: Button({ onClick: () => void load() }, '重试') }) : null,
        status === 'ready' && !rows.length ? h(EmptyState, { illustration: filtered ? 'search' : 'content', title: emptyTitle, action: emptyAction }) : null,
        ready && total > 0 ? Pager({ page, pageSize, total, label: 'Agent', onChange: setPage,
          onSizeChange: size => { setPageSize(size); setPage(1); } }) : null));
  }

  return { AgentWorkspace, AgentsPage };
}
