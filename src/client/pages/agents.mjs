import { createFormKit } from '../components/form-kit.mjs';
import { createAgentAvatar } from '../components/agent-avatar.mjs';
import { createHeaderAction } from '../components/header-action.mjs';
import { refreshIcon } from '../components/refresh-icon.mjs';
import { MANUAL_AGENT_CREATE_EVENT, consumeManualAgentCreate } from '../state/agent-create-intent.mjs';
import { createAgentWorkbenchPage } from './agent-workbench.mjs';

const filters = [['all', '全部'], ['linked', '已关联云端'], ['local-only', '仅本地']];
const columns = ['Agent 名称', '状态', '负责人', '最近更新时间'];
const agentIdOf = agent => agent?.metadata?.id || agent?.id || '';
const listDateFormat = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeStyle: 'medium', hourCycle: 'h23' });

function cloudStatus(row, stale) {
  if (stale || row.presence === 'unknown' || row.cloudStatus === 'unknown') return '状态未知';
  if (row.presence === 'cloud-only') return '云端存在';
  if (row.presence === 'linked') {
    const targets = row.deployments.filter(item => item.state !== 'DELETED').length;
    return targets > 1 ? `已关联 · ${targets} 个目标` : '已关联';
  }
  return '未关联';
}

function updatedAt(row) {
  const dates = [row.localAgent, row.cloudAgent, row.agent]
    .map(agent => Date.parse(agent?.metadata?.updatedAt || agent?.updatedAt))
    .filter(Number.isFinite);
  return dates.length ? new Date(Math.max(...dates)) : null;
}

export function createAgentPages({ ui, window = globalThis.window, hostRemote, actions }) {
  const { React: { createElement: h, useState, useEffect, useRef, Fragment }, Menu, MenuItemButton, RuntimeCatalogPage, EmptyState, RUNTIME_LABELS, AgentCreatePage, AgentEditPage } = ui;
  const { Button } = createFormKit(ui);
  const Avatar = createAgentAvatar(ui);
  const HeaderAction = createHeaderAction(ui);
  const AgentWorkbenchPage = createAgentWorkbenchPage({ ui, window, hostRemote, actions });
  const oneClickPublication = Boolean(hostRemote.preparePublication && hostRemote.publishAgent && hostRemote.agentPublications);

  function AgentWorkspace({ onNavigate }) {
    const [view, setView] = useState('list');
    const [created, setCreated] = useState(null);
    const [editingAgent, setEditingAgent] = useState(null);
    const [selectedAgent, setSelectedAgent] = useState(null);
    const [detailRefresh, setDetailRefresh] = useState(0);
    const [deliveryAfterSave, setDeliveryAfterSave] = useState(null);
    useEffect(() => {
      const openManualCreate = () => { consumeManualAgentCreate(); setSelectedAgent(null); setDeliveryAfterSave(null); setView('create'); };
      window.addEventListener(MANUAL_AGENT_CREATE_EVENT, openManualCreate);
      if (consumeManualAgentCreate()) setView('create');
      return () => window.removeEventListener(MANUAL_AGENT_CREATE_EVENT, openManualCreate);
    }, []);

    const list = () => { setSelectedAgent(null); setDeliveryAfterSave(null); setView('list'); };
    const edit = id => { setEditingAgent(id); setView('edit'); };
    const dispatch = (name, detail) => window.dispatchEvent(new (window.CustomEvent || globalThis.CustomEvent)(name, { detail }));
    const notifyChanged = agentId => {
      const scope = String(agentId).startsWith('ar-local-') ? 'local' : 'cloud';
      dispatch(`agentkit-studio:${scope}-agent-changed`, { agentId });
    };
    const deleteAgent = async (remove, agentId) => {
      const result = await remove(agentId);
      notifyChanged(agentId);
      return result;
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
        created, visible: view === 'list',
        onOpen: agent => { setSelectedAgent(agent); setView('detail'); },
        onSmartCreate: () => dispatch('agentkit-studio:open-authoring'),
        onManualCreate: () => { setCreated(null); setView('create'); },
        onOpenTemplates: () => onNavigate('experts'),
        onOpenRuntime: () => setView('runtime'),
      })),
      view === 'runtime' ? h(Fragment, null,
        Button({ variant: 'ghost', onClick: list }, '← 返回 Agent 列表'),
        h(RuntimeCatalogPage, { onNavigate })) : null,
      view === 'create' ? h(AgentCreatePage, {
        onBack: list,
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
        agentId: editingAgent,
        onBack: returnFromEdit,
        onSaved: savedDraft,
        oneClickPublication,
        onSavedForDelivery: selectedAgent ? agent => {
          setDeliveryAfterSave({ agentId: agent.id, revision: agent.revision });
          savedDraft(agent);
        } : undefined,
      }) : null,
      selectedAgent ? h('div', { hidden: view !== 'detail' }, h(AgentWorkbenchPage, {
        key: agentIdOf(selectedAgent), initialAgent: selectedAgent, refreshKey: detailRefresh, onBack: list, onEdit: edit, onEditManaged: edit, onNavigate,
        deliveryAfterSave,
        onDeliveryAfterSaveConsumed: consumed => setDeliveryAfterSave(pending => pending === consumed ? null : pending),
        onDeleteLocal: agentId => deleteAgent(id => hostRemote.deleteLocalAgent(id), agentId),
        onDeleteManaged: agentId => deleteAgent(id => hostRemote.deleteManagedAgent(id), agentId),
        onAvatarUpdated: ({ agentId } = {}) => notifyChanged(agentId || agentIdOf(selectedAgent)),
        onRestored: ({ localAgentId }) => {
          setSelectedAgent(previous => ({ ...previous, deployment: undefined, metadata: { ...previous.metadata, id: localAgentId, local: true } }));
          notifyChanged(localAgentId);
        },
      })) : null);
  }

  function AgentsPage({ created, visible = true, onOpen, onSmartCreate, onManualCreate, onOpenTemplates, onOpenRuntime }) {
    const [query, setQuery] = useState('');
    const [filter, setFilter] = useState('all');
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(20);
    const [catalog, setCatalog] = useState(null);
    const [request, setRequest] = useState(null);
    const [menuOpen, setMenuOpen] = useState(false);
    const active = useRef(null);
    const key = JSON.stringify([query, filter, page, pageSize]);
    const current = catalog?.key === key ? catalog : null;
    const status = request?.key === key ? request.status : 'loading';
    const rows = current?.items || [];
    const total = current?.total || 0;
    const warnings = current?.warnings || [];
    const pageCount = Math.max(1, Math.ceil(total / pageSize));

    async function load(background = false) {
      active.current?.abort();
      const controller = new AbortController();
      active.current = controller;
      const keepRows = Boolean(background && current);
      setRequest({ key, status: keepRows ? 'refreshing' : 'loading' });
      try {
        const result = await hostRemote.agentWorkbenchList({ source: 'all', filter, page, pageSize, query }, controller.signal);
        if (controller.signal.aborted) return;
        const items = Array.isArray(result?.items) ? result.items : [];
        const count = Number.isFinite(result?.total) ? result.total : items.length;
        const lastPage = Math.max(1, Math.ceil(count / pageSize));
        if (page > lastPage) { setPage(lastPage); return; }
        setCatalog({ key, items, total: count, warnings: result?.warnings || [] });
        setRequest({ key, status: 'ready' });
      } catch (reason) {
        if (!controller.signal.aborted) setRequest({ key, status: keepRows ? 'stale' : 'error', error: reason?.message || 'Agent 列表暂不可读取' });
      } finally {
        if (active.current === controller) active.current = null;
      }
    }

    useEffect(() => { void load(); return () => active.current?.abort(); }, [key]);
    useEffect(() => {
      const changed = () => { void load(true); };
      window.addEventListener('agentkit-studio:local-agent-changed', changed);
      window.addEventListener('agentkit-studio:cloud-agent-changed', changed);
      return () => { window.removeEventListener('agentkit-studio:local-agent-changed', changed); window.removeEventListener('agentkit-studio:cloud-agent-changed', changed); };
    }, [key, catalog]);

    const listRow = row => {
      const agent = row.agent;
      const metadata = agent?.metadata || {};
      const id = agentIdOf(agent);
      const runtime = agent?.spec?.runtime?.type;
      const runtimeName = RUNTIME_LABELS[runtime] || runtime;
      const cloud = cloudStatus(row, status === 'stale');
      const cloudTone = cloud === '状态未知' ? 'warn' : row.presence === 'linked' || row.presence === 'cloud-only' ? 'ok' : 'neutral';
      const local = row.localAgent?.metadata;
      const owner = [metadata.ownerName, metadata.owner].find(value => typeof value === 'string' && value.trim());
      const date = updatedAt(row);
      return h('tr', { key: id, 'data-studio-agent-row': id, onClick: () => onOpen(agent) },
        h('td', null, h('button', { type: 'button', className: 'ak-agent-name', title: runtimeName ? `${id} · ${runtimeName}` : id, 'data-studio-agent-card': id, onClick: event => { event.stopPropagation(); onOpen(agent); } },
          Avatar({ agent, size: 36 }),
          h('span', null, h('strong', null, metadata.name || id), h('span', { className: 'ak-agent-byline' }, id)))),
        h('td', null, h('div', { className: 'ak-agent-row-status' },
          h('span', { 'data-studio-agent-cloud-status': cloud === '状态未知' ? 'unknown' : row.cloudStatus, 'data-tone': cloudTone },
            h('span', null, '云端'), h('span', { className: 'ak-agent-status-value' }, cloud)),
          h('span', { 'data-tone': local ? 'accent' : 'neutral' },
            h('span', null, '本地'), h('span', { className: 'ak-agent-status-value' }, local ? (local.revision ? `定义 r${local.revision}` : '有本地定义') : '—')))),
        h('td', { className: 'ak-agent-owner' }, owner || '—'),
        h('td', { className: 'ak-agent-updated' }, date ? h('time', { dateTime: date.toISOString(), title: date.toLocaleString('zh-CN') }, listDateFormat.format(date)) : '—'));
    };
    const skeletons = [0, 1, 2].map(row => h('tr', { key: row, 'aria-hidden': true }, columns.map(column => h('td', { key: column }, h('span', { className: 'ak-agent-skeleton' })))));
    const ready = status === 'ready' || status === 'refreshing' || status === 'stale';
    const filtered = Boolean(query.trim() || filter !== 'all');
    const clear = () => { setQuery(''); setFilter('all'); setPage(1); };
    const emptyTitle = warnings.length ? '当前没有可显示的 Agent' : filtered ? '没有匹配的 Agent' : '还没有 Agent';
    const emptyAction = warnings.length ? Button({ onClick: () => void load(true) }, '重试') : filtered ? Button({ onClick: clear }, '清除搜索和筛选') : null;

    return h('div', { className: 'ak-agents-list ak-agent-directory-page' },
      visible ? h(HeaderAction, null,
        h('div', { className: 'studio-page-actions ak-agent-list-actions' },
          Button({ variant: 'primary', disabled: !current, onClick: onSmartCreate }, '智能创建 Agent'),
          Button({ variant: 'outline', disabled: !current, onClick: onManualCreate }, '手动创建 Agent'),
          h(Menu, { open: menuOpen, portal: true, compact: true, align: 'end', onClose: () => setMenuOpen(false),
            anchor: Button({ variant: 'ghost', 'aria-label': '更多 Agent 入口', 'aria-haspopup': 'menu', 'aria-expanded': menuOpen, onClick: () => setMenuOpen(value => !value) }, '⋯') },
            h(MenuItemButton, { onSelect: () => { setMenuOpen(false); onOpenTemplates(); } }, '从专家模板创建'),
            h(MenuItemButton, { onSelect: () => { setMenuOpen(false); onOpenRuntime(); } }, '运行目标')))) : null,
      h('div', { className: 'ak-agents-toolbar' },
        h('div', { className: 'studio-chips ak-agent-filters', role: 'group', 'aria-label': 'Agent 范围' }, filters.map(([value, label]) =>
          h('button', { key: value, type: 'button', 'aria-pressed': filter === value, onClick: () => { setFilter(value); setPage(1); } }, label))),
        h('div', { className: 'ak-agent-tools' },
          h('input', { type: 'search', className: 'af-input ak-agent-search', value: query, onChange: event => { setQuery(event.target.value); setPage(1); }, placeholder: '搜索名称或 ID', 'aria-label': '搜索 Agent' }),
          Button({ className: 'ak-agent-refresh', 'aria-label': '刷新 Agent', title: '刷新', disabled: status === 'refreshing', onClick: () => void load(true) }, refreshIcon(h)))),
      created ? h('div', { role: 'status', className: 'ak-agents-notice' }, `${created.updated ? '已保存' : '已创建'} ${created.name || created.id}（r${created.revision || 1}）`) : null,
      status === 'refreshing' ? h('p', { className: 'af-note', role: 'status' }, '正在刷新 Agent 列表…') : null,
      status === 'stale' ? h('p', { className: 'af-note', role: 'alert', 'data-tone': 'warn' }, `刷新失败，当前显示上次结果。${request.error}`) : null,
      warnings.length ? h('p', { className: 'af-note', role: 'status', 'data-tone': 'warn' }, warnings.map(item => item.message || item).join(' ')) : null,
      h('section', { 'data-studio-agent-list': 'true', 'aria-busy': status === 'loading' || status === 'refreshing' || undefined, className: 'ak-agents-list' },
        h('div', { 'data-studio-agent-grid': 'true', className: 'studio-table-scroll ak-agent-directory-scroll' },
          h('table', { className: 'studio-tbl ak-agent-directory' },
            h('colgroup', null, columns.map(column => h('col', { key: column }))),
            h('thead', null, h('tr', null, columns.map(column => h('th', { key: column, scope: 'col' }, column)))),
            h('tbody', null, status === 'loading' ? skeletons : ready ? rows.map(listRow) : null))),
        status === 'error' ? h(EmptyState, { icon: '!', title: 'Agent 列表读取失败', detail: request.error, action: Button({ onClick: () => void load() }, '重试') }) : null,
        status === 'ready' && !rows.length ? h(EmptyState, { title: emptyTitle, action: emptyAction }) : null,
        ready && total > 0 ? h('div', { className: 'studio-list-footer ak-agent-directory-pager', 'data-studio-pager': 'true' },
          h('span', null, `${total} 个 Agent`),
          h('div', null,
            h('select', { className: 'af-select ak-agent-page-size', value: String(pageSize), onChange: event => { setPageSize(Number(event.target.value)); setPage(1); }, 'aria-label': '每页显示数量' },
              [10, 20, 50].map(size => h('option', { value: size, key: size }, `每页 ${size} 条`))),
            Button({ size: 'sm', 'aria-label': 'Agent 上一页', disabled: page <= 1, onClick: () => setPage(page - 1) }, '‹'),
            h('span', { className: 'ak-agent-page-current', 'aria-current': 'page' }, `${page}/${pageCount}`),
            Button({ size: 'sm', 'aria-label': 'Agent 下一页', disabled: page >= pageCount, onClick: () => setPage(page + 1) }, '›'))) : null));
  }

  return { AgentWorkspace, AgentsPage };
}
