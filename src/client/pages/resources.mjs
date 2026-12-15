import { createStatusText } from '../components/status-text.mjs';
import { resourceStatusPresentation } from '../state/resource-status.mjs';
import { BRAND as DEFAULT_BRAND } from '../theme.mjs';
import { templateSymbol } from '../components/template-symbols.mjs';
import { createCloudResourceDialog, cloudKinds, kcmemConsole } from '../components/cloud-resource-dialog.mjs';
import { createHeaderAction } from '../components/header-action.mjs';

export function createResourcePages({
  ui,
  hostRemote, actions, window = globalThis.window
}) {
  const { React: { createElement: h, useEffect, useRef, useState, Fragment }, Menu, MenuItemButton, ContentIntro, EmptyState, McpResourceDialog, McpToolsDialog, ModelResourceDialog, ResourceDialog, SkillDiscoveryDialog, SkillPreviewDialog, StudioPageTabs, buttonStyle, inputStyle, pagerButtonStyle, BRAND = DEFAULT_BRAND } = ui;
  const Pill = createStatusText(h);
  const HeaderAction = createHeaderAction(ui);
  const CloudResourceDialog = createCloudResourceDialog({ ui, hostRemote });
  const ghostButtonStyle = () => ({ ...buttonStyle(), border: 0, minHeight: '28px', padding: '0 8px', fontSize: '12px' });
  const primaryButtonStyle = () => ({ ...buttonStyle(), background: BRAND.primaryFill, color: BRAND.primaryText, borderColor: 'transparent' });
  function ResourcesPage({ initialKind = 'model', initialSource = 'all', onSelection, onDiscover } = {}) {
    const [resourceKind, setResourceKind] = useState(initialKind);
    const [sourceFilter, setSourceFilter] = useState(initialKind === 'memory-instance' && initialSource !== 'ksmem' ? 'kcmem' : initialSource);
    const [resources, setResources] = useState([]);
    const [platformCatalog, setPlatformCatalog] = useState(null);
    const [page, setPage] = useState(0);
    const [pageSize, setPageSize] = useState(20);
    const [cursorStack, setCursorStack] = useState([null]);
    const [nextCursor, setNextCursor] = useState(null);
    const [total, setTotal] = useState(0);
    const [query, setQuery] = useState('');
    const [submittedQuery, setSubmittedQuery] = useState('');
    const [status, setStatus] = useState('loading');
    const [message, setMessage] = useState('');
    const [error, setError] = useState('');
    const [mcpDialogOpen, setMcpDialogOpen] = useState(false);
    const [mcpEditing, setMcpEditing] = useState(null);
    const [mcpPreview, setMcpPreview] = useState(null);
    const [skillDialogOpen, setSkillDialogOpen] = useState(false);
    const [skillPreview, setSkillPreview] = useState(null);
    const [skillPreviewFile, setSkillPreviewFile] = useState(null);
    const [modelDialogOpen, setModelDialogOpen] = useState(false);
    const [resourcePreview, setResourcePreview] = useState(null);
    const [deleting, setDeleting] = useState(false);
    const [resourceMenu, setResourceMenu] = useState('');
    const [cloudDialog, setCloudDialog] = useState(null);
    const memory = resourceKind === 'memory-instance';
    const cloudKind = memory && sourceFilter !== 'ksmem' ? 'kcmem' : resourceKind === 'skill' ? 'skill-space' : resourceKind;
    const platformKinds = ['knowledge-base', 'memory-instance', 'skill-space'];
    const isPlatform = platformKinds.includes(resourceKind);
    const mixed = resourceKind === 'mcp' || resourceKind === 'skill';
    const cloudOnly = isPlatform || (mixed && sourceFilter === 'cloud');
    const cloudSettings = () => window.dispatchEvent(new CustomEvent('agentkit-studio:open-settings', {
      detail: 'agentkit-cloud-credentials',
    }));
    const requestSeq = useRef(0);
    const merged = useRef(null);
    const [warning, setWarning] = useState('');
    const keepMessage = useRef(false);
    const resourceKinds = [
      ['model', '模型'], ['mcp', 'MCP'], ['skill', 'Skill'],
      ['knowledge-base', '知识库'], ['memory-instance', '记忆库'],
      ['runtime-resources', '运行资源'],
    ];
    const label = resourceKinds.find(item => item[0] === resourceKind)?.[1] || '资源';
    const cloudSpaces = resourceKind === 'skill' && sourceFilter === 'cloud';
    const resourceLabel = cloudOnly ? cloudKinds[cloudKind]?.label || label : label;
    const isManaged = row => isPlatform || (mixed && row.source === 'agentengine-server');
    const openCloud = (resource, initialMode = 'inspect') => {
      setResourceMenu('');
      setCloudDialog({ kind: cloudKind, resource, initialMode });
    };
    const openDetail = resource => {
      if (isManaged(resource)) openCloud(resource);
      else { setResourceMenu(''); setResourcePreview(resource); }
    };

    const readPage = async (kind, cursor) => {
      if (kind === 'memory-instance' && cloudKind === 'kcmem') return hostRemote.manageCloudResource({ kind: 'kcmem', operation: 'list' });
      if (platformKinds.includes(kind)) return hostRemote.platformResources(kind);
      const source = mixed ? sourceFilter : 'all';
      const search = submittedQuery.trim();
      // Switching from 全部 to 云端 can share a pending read. 本地 never waits
      // for the network. Incomplete pages use the Host's scoped cursor.
      const previous = merged.current;
      if (!cursor && previous?.kind === kind && previous.search === search && previous.pageSize === pageSize) {
        const page = source === 'local' ? previous.page : await previous.read;
        if (page?.sourceTotals) {
          if (source === 'all') return page;
          const items = page.items.filter(item => (item.source === 'agentengine-server') === (source === 'cloud'));
          return { items, total: page.sourceTotals[source] };
        }
      }
      const read = hostRemote.resources({ kind, limit: pageSize, cursor, query: search, source });
      if (mixed && source === 'all' && !cursor) {
        const current = { kind, search, pageSize, read };
        merged.current = current;
        try { current.page = await read; }
        finally { if (!current.page?.sourceTotals && merged.current === current) merged.current = null; }
        return current.page;
      }
      return read;
    };
    const load = async (kind = resourceKind, cursor = null, resetPaging = true, preserveMessage = false) => {
      const seq = ++requestSeq.current;
      setStatus('loading'); setError(''); setWarning(''); if (!preserveMessage) setMessage('');
      if (resetPaging) { setPage(0); setCursorStack([null]); setNextCursor(null); }
      try {
        const result = await readPage(kind, cursor);
        if (seq !== requestSeq.current) return;
        if (platformKinds.includes(kind)) {
          setPlatformCatalog(result || { items: [] }); setResources([]); setNextCursor(null); setTotal(Number(result?.total) || (result?.items || []).length || 0);
        } else {
          setResources(Array.isArray(result?.items) ? result.items : []);
          setNextCursor(result?.nextCursor || null);
          setTotal(Number(result?.total) || 0);
          setPlatformCatalog(null);
          if (result?.warnings?.length) setWarning(result.warnings.map(item => item.message).join(' '));
        }
        setStatus('ready');
      } catch (reason) {
        if (seq !== requestSeq.current) return;
        if (cloudOnly && ['CLOUD_CREDENTIALS_MISSING', 'CLOUD_CONFIGURATION_REQUIRED'].includes(reason?.code)) {
          setStatus('unconfigured'); setPlatformCatalog(null);
        } else { setStatus('error'); setError(reason?.message || '资源目录不可用'); }
      }
    };
    useEffect(() => {
      if (isPlatform) return;
      const timer = setTimeout(() => setSubmittedQuery(query), 250);
      return () => clearTimeout(timer);
    }, [query, isPlatform]);
    useEffect(() => {
      if (resourceKind === 'runtime-resources') return;
      const refresh = () => void reloadCatalog();
      void load(resourceKind, null, true, keepMessage.current);
      keepMessage.current = false;
      if (resourceKind === 'model') window.addEventListener?.('agentkit-studio:model-credential-changed', refresh);
      window.addEventListener?.('agentkit-studio:cloud-credential-changed', refresh);
      return () => {
        requestSeq.current++;
        if (resourceKind === 'model') window.removeEventListener?.('agentkit-studio:model-credential-changed', refresh);
        window.removeEventListener?.('agentkit-studio:cloud-credential-changed', refresh);
      };
    }, [resourceKind, pageSize, submittedQuery, sourceFilter]);
    const reloadCatalog = (preserveMessage = false) => {
      merged.current = null;
      return load(resourceKind, null, true, preserveMessage === true);
    };
    const savedCloud = (receipt, title) => {
      setCloudDialog(null);
      merged.current = null;
      const action = { create: '已创建', update: '已更新', delete: '已删除' }[receipt.operation];
      setMessage(receipt.warning || title + action + '。');
      setQuery('');
      if (submittedQuery) { keepMessage.current = true; setSubmittedQuery(''); }
      else void reloadCatalog(true);
    };
    const openMcpCreate = () => { setMcpEditing(null); setMcpDialogOpen(true); };
    const openMcpEdit = resource => { setMcpEditing(resource); setMcpDialogOpen(true); };
    const closeMcpDialog = () => { setMcpDialogOpen(false); setMcpEditing(null); };
    const probeMcp = async resource => {
      const seq = requestSeq.current;
      setResourceMenu(''); setMessage(''); setError('');
      try {
        const result = await hostRemote.probeMcpResource(resource.resourceId);
        if (seq !== requestSeq.current) return;
        setMessage(`${resource.displayName || resource.name} 已探测，发现 ${result?.health?.toolCount || result?.toolCount || 0} 个 Tool。`);
        await reloadCatalog(true);
      } catch (reason) {
        if (seq !== requestSeq.current) return;
        await reloadCatalog(true);
        if (requestSeq.current === seq + 1) setError(reason?.message || 'MCP 探测失败');
      }
    };
    const previewInstalledSkill = async resource => {
      try {
        const files = await hostRemote.previewInstalledSkill(resource.resourceId);
        setSkillPreview({ title: resource.displayName || resource.name || resource.resourceId, files, resource });
        setSkillPreviewFile(null);
      } catch (reason) { setError(reason?.message || 'Skill 文件读取失败'); }
    };
    const loadSkillFile = async path => {
      if (!skillPreview?.resource) return;
      try { setSkillPreviewFile(await hostRemote.previewInstalledSkill(skillPreview.resource.resourceId, path)); }
      catch (reason) { setError(reason?.message || 'Skill 文件读取失败'); }
    };
    const remove = async resource => {
      if (deleting || isManaged(resource)) return;
      const seq = requestSeq.current;
      setResourceMenu('');
      const name = resource.displayName || resource.name || resource.resourceId;
      const skill = resourceKind === 'skill' && ['local-import', 'catalog-import'].includes(resource.source);
      const title = skill ? '移除本地 Skill' : '移除本地 MCP 配置';
      const detail = resource.source === 'catalog-import' && skill
        ? `从本机移除「${name}」？引用它的智能体可能无法继续使用此技能。你可以在「发现」里重新安装。`
        : skill ? `确定从资源库移除“${name}”的导入副本吗？可以再次从源目录导入，已引用它的 Agent 可在编辑页取消绑定。`
        : `确定移除“${name}”的本地连接配置吗？远端 MCP 服务会保留，引用此配置的 Agent 可能无法继续调用；已有 Revision 不会自动解除绑定。`;
      if (typeof window !== 'undefined' && !await actions.confirm({ title, detail, confirmLabel: skill ? title : '移除配置', danger: true })) return;
      if (seq !== requestSeq.current) return;
      setDeleting(true); setError(''); setMessage('');
      try {
        await hostRemote.deleteResource(resource.resourceId, 'local', skill ? 'skill' : undefined);
        if (seq !== requestSeq.current) return;
        setMessage(`${name} ${skill ? '已从资源库移除' : '的本地连接配置已移除'}。请在 Agent 编辑页更新相关绑定。`);
        await reloadCatalog(true);
      } catch (reason) { if (seq === requestSeq.current) setError(reason?.message || '资源删除失败'); }
      finally { setDeleting(false); }
    };
    const previousPage = async () => {
      if (page <= 0 || status === 'loading') return;
      const previous = page - 1;
      setPage(previous);
      await load(resourceKind, cursorStack[previous] || null, false);
    };
    const nextPage = async () => {
      if (!nextCursor || status === 'loading') return;
      const next = page + 1;
      setCursorStack(current => [...current.slice(0, next), nextCursor]);
      setPage(next);
      await load(resourceKind, nextCursor, false);
    };
    const pageCount = total ? Math.max(1, Math.ceil(total / pageSize)) : (nextCursor ? page + 2 : page + 1);
    const pager = h('div', { 'data-studio-pager': 'true', className: 'studio-list-footer' },
      h('div', { className: 'studio-toolbar-controls' }, h('span', null, `${total || resources.length} 项`),
        h('select', { className: 'af-select studio-pick-quiet', value: String(pageSize), onChange: event => setPageSize(Number(event.target.value)), 'aria-label': '每页显示数量' }, h('option', { value: '10' }, '每页 10 条'), h('option', { value: '20' }, '每页 20 条'), h('option', { value: '50' }, '每页 50 条'))),
      h('div', { className: 'studio-toolbar-controls' },
        h('button', { type: 'button', 'aria-label': '资源上一页', disabled: page <= 0 || status === 'loading', onClick: () => void previousPage(), style: pagerButtonStyle(page <= 0 || status === 'loading') }, '‹'),
        h('span', null, `${page + 1}/${pageCount}`),
        h('button', { type: 'button', 'aria-label': '资源下一页', disabled: !nextCursor || status === 'loading', onClick: () => void nextPage(), style: pagerButtonStyle(!nextCursor || status === 'loading') }, '›')));
    const sourceLabel = item => isPlatform ? cloudKinds[cloudKind].provider : ({ local: '本地配置', 'local-import': '本地导入', 'catalog-import': '本地安装', 'agentengine-server': 'AgentKit 云端' })[item.source] || item.source || item.provider || item.origin || '—';
    const kindDetail = item => resourceKind === 'skill' && item.source === 'agentengine-server' ? '技能空间'
      : item.contract?.model || item.contract?.entrypoint || item.contract?.transport || item.server?.transport?.toUpperCase() || item.region || item.version;
    const needle = query.trim().toLowerCase();
    const rows = isPlatform ? (platformCatalog?.items || []).filter(item => !needle ||
      [item.name, item.displayName, item.id, item.resourceId, item.region].some(value => value?.toLowerCase?.().includes(needle))) : resources;
    const icons = { model: 'robot', mcp: 'electric-plug', 'knowledge-base': 'books', 'memory-instance': 'database', 'skill-space': 'card-file-box' };
    const detailDialog = row => {
      const state = resourceStatusPresentation(row, resourceKind);
      const fields = [
        ['类型', label], ['来源', sourceLabel(row)], ['状态', state.label],
        ['资源 ID', row.resourceId || row.id], ['地域', row.region], ['版本', row.version],
        ['模型', row.contract?.model], ['连接方式', row.contract?.transport || row.server?.transport],
        ['文件数', row.fileCount], ['工具数', row.health?.toolCount ?? row.contract?.discoveredTools?.length],
        ['说明', row.description],
      ];
      return h(ResourceDialog, { title: row.displayName || row.name || row.resourceId || row.id,
        detail: state.detail, manageFocus: true, onClose: () => setResourcePreview(null) },
        h('dl', { className: 'resource-properties' }, fields
          .filter(([, value]) => (typeof value === 'string' && value.trim()) || Number.isFinite(value))
          .map(([key, value]) => h(Fragment, { key }, h('dt', null, key), h('dd', null, value)))),
        h('p', { className: 'resource-note' }, '要绑定或更换资源，请打开「智能体」，创建或编辑对应的智能体。'));
    };
    const tableRows = rows.map(resource => {
      const id = resource.resourceId || resource.id || resource.name;
      const name = resource.displayName || resource.name || id;
      const localMcp = resourceKind === 'mcp' && resource.source === 'local';
      const localSkill = resourceKind === 'skill' && ['local-import', 'catalog-import'].includes(resource.source);
      const managed = isManaged(resource);
      const displayStatus = resourceStatusPresentation(resource, resourceKind);
      const needsFix = displayStatus.tone === 'signal' || resource.status === 'credential-missing' || (resourceKind === 'mcp' && displayStatus.label === '已配置，未探测');
      const lifecycleItems = [
        managed && h(MenuItemButton, { key: 'detail', onSelect: () => openCloud(resource) }, '查看详情'),
        managed && h(MenuItemButton, { key: 'update', onSelect: () => openCloud(resource, 'update') }, '编辑'),
        localMcp && !needsFix ? h(MenuItemButton, { key: 'edit-credential', onSelect: () => openMcpEdit(resource) }, '编辑凭证') : null,
        resourceKind === 'mcp' && (!needsFix || localMcp) ? h(MenuItemButton, { key: 'reprobe', onSelect: () => void probeMcp(resource) }, '重新探测') : null,
        resourceKind === 'mcp' ? h(MenuItemButton, { key: 'tools', onSelect: () => setMcpPreview(resource) }, '查看工具') : null,
        localSkill ? h(MenuItemButton, { key: 'files', onSelect: () => void previewInstalledSkill(resource) }, '查看文件') : null,
        localSkill || localMcp ? h(MenuItemButton, { key: 'delete', disabled: deleting, danger: true, onSelect: () => void remove(resource) }, localSkill ? '移除本地 Skill' : '移除配置') : null,
        managed && h(MenuItemButton, { key: 'delete-cloud', danger: true, onSelect: () => openCloud(resource, 'delete') }, '删除' + cloudKinds[cloudKind].label),
      ].filter(Boolean);
      const menuItems = lifecycleItems.length ? lifecycleItems : [
        h(MenuItemButton, { key: 'detail', onSelect: () => openDetail(resource) }, '查看详情'),
        h(MenuItemButton, { key: 'refresh', onSelect: () => void reloadCatalog() }, '刷新目录'),
      ];
      return h('article', { key: id, 'data-studio-resource-card': id, title: displayStatus.detail, className: 'resource-row studio-row' },
        h('div', { 'aria-hidden': 'true', className: 'resource-row-icon studio-tile' },
          resourceKind === 'model' && /deepseek/i.test(resource.contract?.model || name)
            ? h('img', { alt: '', src: '/agentkit/assets/agent-workbench/deepseek.svg', width: 28, height: 28 })
            : templateSymbol(h, { name, logo: localMcp ? resource.logo : undefined,
              icon: resource.icon || icons[resourceKind] || (resource.source === 'agentengine-server' ? 'card-file-box' : undefined) }, resourceKind, 30)),
        h('div', { className: 'resource-row-main studio-row-main' },
          managed ? h('button', { type: 'button', className: 'resource-row-title resource-open studio-row-title', onClick: () => openCloud(resource) }, name)
            : h('strong', { className: 'resource-row-title studio-row-title' }, name),
          h('div', { className: 'resource-row-meta studio-row-meta' }, [sourceLabel(resource), kindDetail(resource), id].filter((part, i, parts) => part && part !== name && parts.indexOf(part) === i).join(' · '))),
        h('span', { className: 'resource-row-status studio-st', 'data-tone': needsFix ? 'warn' : displayStatus.tone === 'accent' ? 'ok' : 'neutral' }, displayStatus.label),
        h('div', { className: 'resource-row-actions studio-row-actions' },
          resourceKind === 'model' && resource.status === 'credential-missing' ? h('button', {
            type: 'button', className: 'af-btn', 'data-size': 'sm',
            onClick: () => window.dispatchEvent(new CustomEvent('agentkit-studio:open-settings', { detail: 'models' })),
          }, '配置模型凭证') : null,
          needsFix && localMcp ? h('button', { type: 'button', className: 'af-btn', 'data-size': 'sm', onClick: () => openMcpEdit(resource) }, '编辑凭证') : null,
          needsFix && resourceKind === 'mcp' && !localMcp ? h('button', { type: 'button', className: 'af-btn', 'data-size': 'sm', onClick: () => void probeMcp(resource) }, '重新探测') : null,
          lifecycleItems.length ? h('button', { type: 'button', className: 'studio-inline-action studio-hover-action', onClick: () => openDetail(resource) }, '查看') : null,
          h(Menu, { open: resourceMenu === id, onClose: () => setResourceMenu(''), align: 'end', portal: true, compact: true, listClassName: 'studio-menu', anchor: h('button', { type: 'button', className: 'studio-inline-action resource-more', 'aria-label': `更多资源操作 ${name}`, 'aria-haspopup': 'menu', 'aria-expanded': resourceMenu === id, onClick: () => setResourceMenu(resourceMenu === id ? '' : id) }, '⋯') }, menuItems)));
    });
    const table = rows.length ? h('div', { 'data-studio-resource-grid': resourceKind, className: 'resource-list', style: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 } }, tableRows) : null;
    const connect = h(EmptyState, { icon: '◈', title: '连接 AgentKit 云端', detail: `配置云端凭证后，即可查看${resourceLabel}。`, action:
      h('button', { type: 'button', onClick: cloudSettings, style: primaryButtonStyle() }, '配置凭证') });
    const platformTable = !platformCatalog?.connectionRef ? connect
      : table || h(EmptyState, { icon: '◈', title: needle ? '没有匹配的资源' : `暂无${resourceLabel}`,
        detail: needle ? '换个搜索词试试。' : '请确认账号和地域后刷新。' });
    const navigation = h(StudioPageTabs, { ariaLabel: '资源类型', value: resourceKind,
      onChange(next) {
        if (next === resourceKind) return;
        merged.current = null;
        if (next !== 'runtime-resources') setStatus('loading');
        if (resourceMenu) setResourceMenu('');
        if (query) setQuery('');
        if (submittedQuery) setSubmittedQuery('');
        const source = next === 'memory-instance' ? 'kcmem' : 'all';
        setSourceFilter(source);
        setResourceKind(next);
        onSelection?.({ kind: next, source });
      }, items: resourceKinds.map(([id, value]) => ({ id, label: value })) });
    const discover = h('button', { type: 'button', style: buttonStyle(),
      onClick: () => onDiscover(resourceKind) }, resourceKind === 'mcp' ? '发现连接器' : '发现技能');
    const credentials = h('button', { type: 'button', style: buttonStyle(), onClick: cloudSettings }, '云端凭证');
    if (resourceKind === 'runtime-resources') return h('div', null, h(HeaderAction, null, credentials), navigation, h(RuntimeResourcesPage));
    return h('div', { className: 'resource-library' },
      h(HeaderAction, null, credentials, mixed && !cloudOnly && discover,
        cloudOnly && (cloudKind === 'kcmem' ? kcmemConsole(h)
          : h('button', { type: 'button', onClick: () => status === 'unconfigured' ? cloudSettings() : openCloud(null, 'create'),
            style: primaryButtonStyle() }, cloudKind === 'memory-instance' ? '新建 KSMem 记忆库' : '新建' + cloudKinds[cloudKind].label)),
        resourceKind === 'model' ? h('button', { type: 'button', onClick: () => setModelDialogOpen(true), style: primaryButtonStyle() }, '添加模型') : null,
        resourceKind === 'mcp' && !cloudOnly ? h('button', { type: 'button', onClick: openMcpCreate, style: primaryButtonStyle() }, '添加 MCP') : null,
        resourceKind === 'skill' && !cloudOnly ? h('button', { type: 'button', onClick: () => setSkillDialogOpen(true), style: primaryButtonStyle() }, '扫描本地 Skill') : null),
      h('style', null, `
        .resource-cloud-form { display: grid; gap: 16px; color: var(--dsw-alias-label-primary); font-size: 14px; line-height: 1.6; }
        .resource-cloud-form :is(p,dl) { margin: 0; overflow-wrap: anywhere; }
        .resource-field { font-size: 14px; line-height: 1.5; overflow-wrap: anywhere; }
        .resource-confirm { display: flex; gap: 8px; align-items: flex-start; font-size: 13px; cursor: pointer; }
        .resource-confirm input { margin: 4px 0 0; accent-color: var(--dsw-alias-label-primary); }
        .resource-delete-note { color: var(--dsw-alias-state-error-primary, #b42318); }
        .resource-form-actions { display: flex; gap: 8px; align-items: center; justify-content: flex-end; padding-top: 6px; }
        .resource-form-actions button:disabled { opacity: .45; cursor: default !important; }
        .resource-library .resource-open { display: block; font: inherit; max-width: 100%; color: inherit; background: none; border: 0; padding: 0; text-align: left; cursor: pointer; }
        .resource-library .resource-open:hover { text-decoration: underline; text-underline-offset: 3px; }
        .resource-properties { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 13px 30px; font-size: 14px; line-height: 1.5; }
        .resource-properties dt, .resource-note { color: var(--dsw-alias-label-secondary, #676767); }
        .resource-properties dd { margin: 0; overflow-wrap: anywhere; user-select: text; }
        .resource-note { border-top: 1px solid var(--dsw-alias-border-l3, #eee); margin: 18px 0 0; padding-top: 14px; font-size: 13px; line-height: 1.6; }
        .resource-warning { color: var(--dsw-alias-label-secondary, #676767); font-size: 13px; margin: 0 0 16px; }
        .resource-scopes { display: flex; gap: 4px; align-items: center; }
        .resource-scopes button { border: none; color: var(--dsw-alias-label-secondary); background: transparent; font: inherit; font-size: 13px; border-radius: 8px; padding: 6px 10px; cursor: pointer; white-space: nowrap; }
        .resource-scopes button[aria-pressed="true"] { color: var(--dsw-alias-label-primary); font-weight: 500; background: var(--dsw-alias-interactive-bg-hover, #f4f4f5); }
        .resource-cloud-title { font-size: 14px; font-weight: 500; margin-right: auto; }
        .resource-library .resource-row { display: flex; align-items: center; gap: 14px; min-width: 0; padding: 8px; margin: 0 -8px; border-radius: var(--dsw-radius-xl, 16px); }
        .resource-library .resource-row:hover { background: var(--dsw-alias-interactive-bg-hover, #f0f0f0); }
        .resource-library .resource-row-icon { display: grid; place-items: center; width: 40px; height: 40px; flex: none; border: .5px solid var(--dsw-alias-border-l3, #d4d4d4); border-radius: var(--dsw-radius-lg, 12px); color: var(--dsw-alias-label-secondary, #676767); font-size: 18px; }
        .resource-library .resource-row-main { min-width: 0; flex: 1; }
        .resource-library .resource-row-title { display: block; font-size: 14px; line-height: 20px; font-weight: 500; overflow-wrap: anywhere; }
        .resource-library .resource-row-meta { margin-top: 4px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary, #676767); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .resource-library .resource-row-status { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary, #676767); white-space: nowrap; }
        .resource-library .resource-row-actions { display: flex; justify-content: flex-end; align-items: center; gap: 2px; flex-wrap: wrap; }
        .resource-library .resource-toolbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 16px; }
        .resource-library .resource-toolbar-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
        .resource-library .resource-toolbar [data-studio-content-intro] { margin: 0 !important; }
        @media (max-width: 760px) { .resource-library .resource-row { flex-wrap: wrap; gap: 8px; } .resource-library .resource-row-main { flex-basis: calc(100% - 56px); } .resource-library .resource-row-actions { margin-left: auto; } }
      `),
      navigation,
      h('div', { className: 'resource-toolbar' },
        (mixed || memory) && h('div', { className: 'resource-scopes', role: 'group', 'aria-label': label + ' 来源' },
          (memory ? [['kcmem', 'KCMem'], ['ksmem', 'KSMem']] : [['all', '全部'], ['local', '本地'], ['cloud', 'AgentKit 云端']]).map(([id, name]) =>
            h('button', { type: 'button', key: id, 'aria-pressed': id === sourceFilter, onClick: () => {
              if (id !== sourceFilter) { setStatus('loading'); setResourceMenu(''); setSourceFilter(id);
                onSelection?.({ kind: resourceKind, source: id }); }
            } }, name))),
        isPlatform && !memory && h('strong', { className: 'resource-cloud-title' }, resourceKind === 'knowledge-base' ? 'KCBase' : 'AgentKit 云端'),
        status === 'ready' && (!isPlatform || platformCatalog?.connectionRef) &&
          h('span', { className: 'resource-count' }, isPlatform ? `${rows.length} 项` : cloudSpaces ? `${total} 个技能空间` : `${total || resources.length} 项`),
        h('input', { type: 'search', value: query, onChange: event => setQuery(event.target.value), placeholder: `搜索${resourceLabel}`, 'aria-label': '搜索资源',
          style: { ...inputStyle(), marginTop: 0, marginLeft: 'auto', height: '32px', width: '220px', maxWidth: '100%' } }),
        h('div', { className: 'resource-toolbar-actions' },
          h('button', { type: 'button', 'aria-label': '刷新', title: '刷新', onClick: () => void reloadCatalog(), style: { ...ghostButtonStyle(), width: '32px', minHeight: '32px', borderRadius: '50%' } }, h('svg', { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, 'aria-hidden': 'true' }, h('path', { d: 'M20 7v5h-5M4 17v-5h5M6 7a7 7 0 0 1 12-1l2 6M4 12l2 6a7 7 0 0 0 12-1', strokeLinecap: 'round', strokeLinejoin: 'round' }))),
          null)),
      status === 'loading' ? h(EmptyState, { icon: '·', title: '正在读取资源目录', detail: cloudOnly ? `正在读取云端${resourceLabel}。` : '' }) : null,
      status === 'unconfigured' && connect,
      status === 'error' ? h(EmptyState, { icon: '!', title: '资源目录不可用', detail: error, action: h('button', { type: 'button', onClick: () => void reloadCatalog(), style: buttonStyle() }, '重新读取') }) : null,
      status === 'ready' ? h(Fragment, null,
        warning && h('div', { role: 'status', className: 'resource-warning' }, warning),
        !isPlatform ? h('section', { style: { display: 'grid', gap: '10px' } },
          table || h(EmptyState, { icon: '◈', title: submittedQuery.trim() ? '没有匹配的资源' : `暂无${warning && mixed ? '本地' : ''}${mixed && !cloudOnly ? ' ' : ''}${resourceLabel}`,
            detail: submittedQuery.trim() ? '可以换个搜索词或清空搜索。'
              : cloudOnly ? '请确认云端账号和地域后刷新。'
              : mixed ? '在「发现」里选择模板，或从右上角添加本地资源。' : '从右上角添加模型，或刷新已有配置。' })
        ) : platformTable,
        !isPlatform && (rows.length > 0 || page > 0) ? pager : null,
        message ? h('div', { role: 'status', style: { marginTop: '10px', color: BRAND.accentStrong, fontSize: '12px' } }, message) : null,
        error ? h('div', { role: 'alert', style: { marginTop: '10px', color: BRAND.danger, fontSize: '12px' } }, error) : null,
      ) : null,
      modelDialogOpen ? h(ModelResourceDialog, { onClose: () => setModelDialogOpen(false), onCreated: reloadCatalog }) : null,
      mcpDialogOpen ? h(McpResourceDialog, { resource: mcpEditing, onClose: closeMcpDialog, onCreated: reloadCatalog }) : null,
      mcpPreview ? h(McpToolsDialog, { resource: mcpPreview, onClose: () => setMcpPreview(null) }) : null,
      skillDialogOpen ? h(SkillDiscoveryDialog, { onClose: () => setSkillDialogOpen(false), onImported: reloadCatalog }) : null,
      skillPreview ? h(SkillPreviewDialog, { title: skillPreview.title, preview: skillPreview.files, file: skillPreviewFile, onClose: () => { setSkillPreview(null); setSkillPreviewFile(null); }, onSelect: loadSkillFile }) : null,
      cloudDialog && h(CloudResourceDialog, { ...cloudDialog, onClose: () => setCloudDialog(null), onSaved: savedCloud, onConfigure: cloudSettings }),
      resourcePreview ? detailDialog(resourcePreview) : null);
  }

  function RuntimeResourcesPage() {
    const [status, setStatus] = useState('loading');
    const [resources, setResources] = useState([]);
    const [warnings, setWarnings] = useState([]);
    const [query, setQuery] = useState('');
    const [error, setError] = useState('');
    const groups = [['model', '模型'], ['mcp', 'MCP'], ['skill', 'Skill'], ['knowledge-base', '知识库'], ['memory-instance', '记忆库']];
    const load = async () => {
      setStatus('loading'); setError('');
      try {
        const catalog = await hostRemote.resources({ limit: 200 });
        setResources(catalog?.items || []);
        setWarnings(catalog?.warnings || []);
        setStatus('ready');
      } catch (reason) { setStatus('error'); setError(reason?.message || '运行资源读取失败'); }
    };
    useEffect(() => { void load(); }, []);
    const normalized = query.trim().toLowerCase();
    const visible = resources.filter(item => !normalized || `${item.displayName || ''} ${item.name || ''} ${item.resourceId || ''}`.toLowerCase().includes(normalized));
    return h('div', null,
      h('div', { className: 'studio-page-header', title: '汇总当前 Host 可发现的模型、MCP、Skill、知识库和记忆库，用于检查资源来源与连接状态。Agent 实际使用哪些资源，以其绑定和会话工具记录为准。此处展示资源清单，不表示云端已部署或 Agent 已执行验证。DSH 会话动态加载的工具请在原生会话轨迹中查看。' },
        h('span', null, '运行资源'), h('div', { className: 'studio-page-actions' }, h(Pill, { tone: status === 'ready' && !warnings.length ? 'accent' : 'signal' }, status === 'ready' ? warnings.length ? '部分目录需处理' : '目录已读取' : '读取中'), h('button', { type: 'button', 'aria-label': '刷新', title: '刷新', onClick: () => void load(), style: ghostButtonStyle() }, '刷新'))),
      status === 'loading' ? h(EmptyState, { icon: '·', title: '正在读取运行资源', detail: '读取本地配置和各类云端资源目录。' }) : null,
      status === 'error' ? h(EmptyState, { icon: '!', title: '运行资源不可用', detail: error, action: h('button', { type: 'button', onClick: () => void load(), style: buttonStyle() }, '重新读取') }) : null,
      status === 'ready' ? h(Fragment, null,
        warnings.length ? h('div', { role: 'status', style: { color: BRAND.inkMuted, fontSize: '12px', lineHeight: 1.6, marginBottom: '14px' } }, warnings.map((warning, index) => h('div', { key: index }, `${groups.find(([kind]) => kind === warning.kind)?.[1] || warning.kind}：${warning.message}`))) : null,
        h('input', { type: 'search', value: query, onChange: event => setQuery(event.target.value), placeholder: '搜索运行资源', 'aria-label': '搜索运行资源', style: { ...inputStyle(), margin: '0 0 14px', maxWidth: '460px' } }),
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '12px' } }, groups.map(([kind, label]) => {
          const matches = visible.filter(item => item.kind === kind);
          return h('section', { key: kind, style: { border: '1px solid ' + BRAND.border, borderRadius: '12px', background: BRAND.surface, overflow: 'hidden' } },
            h('div', { style: { display: 'flex', justifyContent: 'space-between', padding: '13px 14px', borderBottom: '1px solid ' + BRAND.border } }, h('strong', { style: { color: BRAND.ink, fontSize: '13px' } }, label), h('span', { style: { color: BRAND.inkMuted, fontSize: '11px' } }, `${matches.length} 项${matches.length > 8 ? ' · 显示前 8 项' : ''}`)),
            matches.length ? h('div', { style: { display: 'grid' } }, matches.slice(0, 8).map(item => {
              const state = resourceStatusPresentation(item, kind);
              return h('div', { key: item.resourceId || item.id, title: state.detail, style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '9px', padding: '10px 14px', borderBottom: '1px solid ' + BRAND.border } }, h('div', { style: { minWidth: 0 } }, h('strong', { style: { display: 'block', color: BRAND.ink, fontSize: '12px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, item.displayName || item.name || item.resourceId), h('span', { style: { display: 'block', color: BRAND.inkMuted, fontSize: '10px', marginTop: '3px' } }, item.version || item.source || item.resourceId)), h(Pill, { tone: state.tone }, state.label));
            })) : h('div', { style: { padding: '20px 14px', color: BRAND.inkMuted, fontSize: '12px' } }, warnings.some(warning => warning.kind === kind) ? '目录未完整读取，请查看上方提示。' : normalized ? '没有匹配资源。' : '暂无资源。'));
        }))
      ) : null);
  }

  function UnsupportedStudioPage({ title, detail }) {
    return h('div', null,
      h(ContentIntro, { detail, action: h(Pill, { tone: 'signal' }, 'Host API 未接入') }),
      h(EmptyState, { icon: '·', title: title + '暂未接入', detail: '这个入口保留在产品信息架构中，但当前版本不会用假数据模拟。接入对应 Host 合同后再开放操作。' }));
  }

  function ResourceWorkspace({ initialKind, ...options } = {}) {
    const [tab] = useState(() => {
      try {
        const value = window.localStorage.getItem('agentkit-studio:resource-tab');
        if (value) window.localStorage.removeItem('agentkit-studio:resource-tab');
        return value === 'runtime-resources' ? value : 'models';
      } catch { return 'models'; }
    });
    return h('div', null,
      h(ResourcesPage, { ...options, initialKind: initialKind || (tab === 'runtime-resources' ? tab : 'model') }));
  }
  return { ResourcesPage, RuntimeResourcesPage, ResourceWorkspace };
}
