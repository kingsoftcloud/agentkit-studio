import { agentPublicationStatus, localPublicationStatus, workbenchUpdatedAt } from '../../agent-workbench-status.mjs';
import { createFormKit } from '../components/form-kit.mjs';
import { agentIcon, createAgentTableControls } from '../components/agent-table.mjs';
import { AGENT_DETAIL_EVENT, consumeAgentDetail, peekAgentDetail } from '../state/agent-detail-intent.mjs';
import { deploymentWatchKey, followDeployments } from '../state/deployment.mjs';
import { MANUAL_AGENT_CREATE_EVENT, consumeManualAgentCreate } from '../state/agent-create-intent.mjs';
import { confirmAgentDeletion, createAgentWorkbenchPage } from './agent-workbench.mjs';

const filters = [['all', '全部'], ['linked', '已关联云端'], ['local-only', '仅本地']];
const columns = ['Agent 名称 / ID', '状态', '负责人', '最近更新时间', '操作'];
const agentIdOf = agent => agent?.metadata?.id || agent?.id || '';
const listDateFormat = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeStyle: 'medium', hourCycle: 'h23' });

const cloudStates = {
  published: ['已发布', 'ok'], unpublished: ['未发布', 'neutral'], publishing: ['发布中', 'loading'],
  deleting: ['删除中', 'loading'], failed: ['发布失败', 'danger'], unknown: ['状态未知', 'neutral'],
};
const localStates = {
  pending: ['发布待确认', 'loading'], current: ['无未发布变更', 'neutral'], changed: ['有未发布变更', 'warn'], unknown: ['状态未知', 'neutral'], none: ['—', 'neutral'],
};

export function createAgentPages({ ui, window = globalThis.window, hostRemote, actions }) {
  const { React: { createElement: h, useState, useEffect, useRef, Fragment }, Menu, MenuItemButton, RuntimeCatalogPage, EmptyState, RUNTIME_LABELS, AgentCreatePage, AgentEditPage } = ui;
  const { Button } = createFormKit(ui);
  const { Search, Filter, Sort, Pager } = createAgentTableControls(ui);
  const AgentWorkbenchPage = createAgentWorkbenchPage({ ui, window, hostRemote, actions });
  const oneClickPublication = Boolean(hostRemote.preparePublication && hostRemote.publishAgent && hostRemote.agentPublications);

  function AgentWorkspace({ onNavigate, onOpenCatalog }) {
    const incoming = peekAgentDetail(window);
    const submittedPublications = useRef(new Map()).current;
    const [view, setView] = useState(incoming ? 'detail' : 'list');
    const [created, setCreated] = useState(null);
    const [editingAgent, setEditingAgent] = useState(null);
    const [selectedAgent, setSelectedAgent] = useState(incoming || null);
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
    const deleteFromList = async (id, local, onConfirmed) => {
      if (!await confirmAgentDeletion(actions, local)) return false;
      onConfirmed();
      return deleteAgent(local ? hostRemote.deleteLocalAgent : hostRemote.deleteManagedAgent, id);
    };
    const returnFromEdit = () => setView(selectedAgent ? 'detail' : 'list');
    const savedDraft = agent => {
      setCreated({ ...agent, updated: true });
      setDetailRefresh(value => value + 1);
      returnFromEdit();
      notifyChanged(agent.id);
    };

    return h('div', { 'data-agent-workspace-view': view },
      h('div', { hidden: view !== 'list' }, h(AgentsPage, {
        created, visible: view === 'list', submittedPublications,
        onOpen: open,
        onEdit: agent => { setSelectedAgent(agent); edit(agentIdOf(agent)); },
        onDelete: deleteFromList,
        onPublish: agent => open(agent, true),
        onSmartCreate: () => dispatch('agentkit-studio:open-authoring'),
        onManualCreate: () => { setCreated(null); setView('create'); },
        onOpenTemplates: onOpenCatalog || (() => onNavigate('experts')),
        onOpenRuntime: () => setView('runtime'),
      })),
      view === 'runtime' ? h(Fragment, null,
        Button({ variant: 'ghost', onClick: list }, '← 返回 Agent 列表'),
        h(RuntimeCatalogPage, { onNavigate })) : null,
      view === 'create' ? h(AgentCreatePage, {
        onBack: list, layout: 'workbench',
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
        onBack: returnFromEdit,
        onSaved: savedDraft,
        oneClickPublication,
        onSavedForDelivery: selectedAgent ? agent => {
          setDeliveryAfterSave({ agentId: agent.id, revision: agent.revision });
          savedDraft(agent);
        } : undefined,
      }) : null,
      selectedAgent ? h('div', { hidden: view !== 'detail' }, h(AgentWorkbenchPage, {
        key: agentIdOf(selectedAgent), initialAgent: selectedAgent, visible: view === 'detail', refreshKey: detailRefresh, onBack: list, onEdit: edit, onEditManaged: edit, onNavigate,
        onPublicationStarted: (agentId, operationId) => submittedPublications.set(agentId, operationId),
        publishOnOpen, onPublishOnOpenConsumed: () => setPublishOnOpen(false),
        deliveryAfterSave,
        onDeliveryAfterSaveConsumed: consumed => setDeliveryAfterSave(pending => pending === consumed ? null : pending),
        onDeleteLocal: agentId => deleteAgent(id => hostRemote.deleteLocalAgent(id), agentId),
        onDeleteManaged: agentId => deleteAgent(id => hostRemote.deleteManagedAgent(id), agentId),
        onRestored: ({ localAgentId }) => {
          setSelectedAgent(previous => ({ ...previous, deployment: undefined, metadata: { ...previous.metadata, id: localAgentId, local: true } }));
          notifyChanged(localAgentId);
        },
      })) : null);
  }

  function AgentsPage({ created, visible = true, submittedPublications, onOpen, onEdit, onDelete, onPublish, onSmartCreate, onManualCreate, onOpenTemplates, onOpenRuntime }) {
    const [query, setQuery] = useState('');
    const [filter, setFilter] = useState('all');
    const [publication, setPublication] = useState('all');
    const [sort, setSort] = useState('updated-desc');
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(20);
    const [catalog, setCatalog] = useState(null);
    const [request, setRequest] = useState(null);
    const [createMenuOpen, setCreateMenuOpen] = useState(false);
    const [feedback, setFeedback] = useState(null);
    const [deleting, setDeleting] = useState('');
    const deletePending = useRef('');
    const active = useRef(null);
    const key = JSON.stringify([query, filter, publication, sort, page, pageSize]);
    const current = catalog?.key === key ? catalog : null;
    const status = request?.key === key ? request.status : 'loading';
    const rows = current?.items || [];
    const total = current?.total || 0;
    const warnings = current?.warnings || [];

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
      if (!visible) return;
      void load(Boolean(current));
      return () => active.current?.abort();
    }, [key, visible]);
    const watchKey = deploymentWatchKey(rows.flatMap(row => row.deployments || []));
    const watchCloud = rows.some(row => !row.deployments?.length && ['publishing', 'deleting'].includes(agentPublicationStatus(row)));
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
        if ((await onDelete(id, Boolean(row.localAgent), () => setDeleting(id))) !== false) setFeedback({ message: '删除成功' });
      } catch (reason) {
        setFeedback({ error: true, message: reason?.message || '删除失败，请重试' });
      } finally {
        deletePending.current = '';
        setDeleting('');
      }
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
      const publicationState = deleting === id && !row.localAgent ? 'deleting'
        : status === 'stale' ? 'unknown' : agentPublicationStatus(row);
      const localState = localPublicationStatus(row.localAgent, row.deployments, verifiedCloud);
      const owner = [metadata.ownerName, metadata.owner].find(value => typeof value === 'string' && value.trim());
      const timestamp = workbenchUpdatedAt(row);
      const date = timestamp ? new Date(timestamp) : null;
      const editable = row.localAgent || (row.presence === 'cloud-only' && agent.managedRuntime && !agent.deployment?.id && status !== 'stale');
      const linked = (row.deployments || []).filter(record => record.state !== 'DELETED');
      const selected = row.localAgent && linked.length === 1 ? { ...row.localAgent, deployment: { id: linked[0].id } } : agent;
      return h('tr', { key: id, role: 'row', 'data-studio-agent-row': id, onClick: () => onOpen(selected) },
        h('td', { role: 'cell' }, h('div', { className: 'ak-agent-row-name' },
          h('div', { className: 'ak-agent-name-line' },
            h('button', { type: 'button', className: 'ak-agent-name', title: runtimeName ? `${displayId} · ${runtimeName}` : displayId,
              'data-studio-agent-card': id, onClick: event => { event.stopPropagation(); onOpen(selected); } }, h('strong', null, metadata.name || id)),
            editable && onEdit ? action('编辑智能体', () => onEdit(selected), !!deleting, 'edit') : null,
            action('复制 Agent 名称', () => copy(metadata.name || id), false, 'copy')),
          h('div', { className: 'ak-agent-name-line' }, h('span', { className: 'ak-agent-byline', title: displayId }, displayId),
            action('复制 Agent ID', () => copy(displayId), false, 'copy')))),
        h('td', { role: 'cell' }, h('div', { className: 'ak-agent-row-status' },
          stateLine('云端', cloudStates[publicationState], verifiedCloud),
          stateLine('本地', deleting === id && row.localAgent ? ['删除中', 'loading'] : localStates[localState]))),
        h('td', { role: 'cell', className: 'ak-agent-owner' }, h('span', { className: 'ak-agent-mobile-label', 'aria-hidden': true }, '负责人'), owner || '—'),
        h('td', { role: 'cell', className: 'ak-agent-updated' }, h('span', { className: 'ak-agent-mobile-label', 'aria-hidden': true }, '最近更新'),
          date ? h('time', { dateTime: date.toISOString(), title: date.toLocaleString('zh-CN') }, listDateFormat.format(date)) : '—'),
        h('td', { role: 'cell' }, h('div', { className: 'ak-agent-row-actions' },
          editable && onEdit ? action('编辑', () => onEdit(selected), !!deleting) : null,
          editable && onDelete ? action('删除', () => remove(row), !!deleting) : null,
          row.localAgent && onPublish ? action('发布云端', () => onPublish(selected), !!deleting || localState === 'pending' || ['publishing', 'deleting'].includes(publicationState)) : null,
          !editable ? '—' : null)));
    };
    const skeletons = [0, 1, 2].map(row => h('tr', { key: row, 'aria-hidden': true }, columns.map(column => h('td', { key: column }, h('span', { className: 'ak-agent-skeleton' })))));
    const ready = status === 'ready' || status === 'refreshing' || status === 'stale';
    const filtered = Boolean(query.trim() || filter !== 'all' || publication !== 'all');
    const clear = () => { setQuery(''); setFilter('all'); setPublication('all'); setPage(1); };
    const emptyTitle = warnings.length ? '当前没有可显示的 Agent' : filtered ? '没有匹配的 Agent' : '还没有 Agent';
    const emptyAction = warnings.length ? Button({ onClick: () => void load(true) }, '重试') : filtered ? Button({ onClick: clear }, '清除搜索和筛选') : null;

    return h('div', { className: 'ak-agents-list ak-agent-directory-page' },
      warnings.length ? h('p', { className: 'ak-agent-directory-info', role: 'status' },
        agentIcon(h, 'information'), warnings.map(item => item.message || item).join(' ')) : null,
      h('div', { className: 'studio-chips ak-agent-filters', role: 'group', 'aria-label': 'Agent 范围' }, filters.map(([value, label]) =>
        h('button', { key: value, type: 'button', 'aria-pressed': filter === value, onClick: () => { setFilter(value); setPage(1); } }, label))),
      h('div', { className: 'ak-agents-toolbar' },
        visible ? h(Menu, { open: createMenuOpen, portal: true, align: 'start',
          listClassName: 'studio-menu ak-agent-create-menu', onClose: () => setCreateMenuOpen(false),
          anchor: Button({ variant: 'primary', className: 'ak-agent-create', 'aria-haspopup': 'menu',
            'aria-expanded': createMenuOpen, onClick: () => setCreateMenuOpen(open => !open) }, agentIcon(h, 'add'), '新建') },
        [['智能新建', onSmartCreate], ['手动新建', onManualCreate], ['从专家模板创建', onOpenTemplates]].map(([label, run]) =>
          h(MenuItemButton, { key: label, onSelect: () => { setCreateMenuOpen(false); run?.(); } }, label))) : null,
        h('div', { className: 'ak-agent-directory-tools' },
          Search({ label: '搜索 Agent', placeholder: '请输入名称或 ID 关键词', value: query,
            onChange: event => { setQuery(event.target.value); setPage(1); }, refreshLabel: '刷新 Agent', busy: status === 'refreshing', onRefresh: () => void load(true) }),
          visible ? Button({ variant: 'ghost', className: 'ak-agent-runtime-link', onClick: onOpenRuntime }, '运行目标') : null)),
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
            h('div', { className: 'ak-agent-column-heading' }, column, index === 1 ? Filter({
              label: '筛选云端发布状态', value: publication, onChange: event => { setPublication(event.target.value); setPage(1); },
              options: [['all', '全部状态'], ...Object.entries(cloudStates).map(([id, [label]]) =>
                [id, current?.statusCounts ? `${label}（${current.statusCounts[id] || 0}）` : label])],
            }) : index === 3 ? Sort({ label: '按最近更新时间排序', ascending: sort === 'updated-asc',
              onClick: () => { setSort(sort === 'updated-asc' ? 'updated-desc' : 'updated-asc'); setPage(1); } }) : null))))),
            h('tbody', { role: 'rowgroup' }, status === 'loading' ? skeletons : ready ? rows.map(listRow) : null))),
        status === 'error' ? h(EmptyState, { icon: '!', title: 'Agent 列表读取失败', detail: request.error, action: Button({ onClick: () => void load() }, '重试') }) : null,
        status === 'ready' && !rows.length ? h(EmptyState, { title: emptyTitle, action: emptyAction }) : null,
        ready && total > 0 ? Pager({ page, pageSize, total, label: 'Agent', onChange: setPage,
          onSizeChange: size => { setPageSize(size); setPage(1); } }) : null));
  }

  return { AgentWorkspace, AgentsPage };
}
