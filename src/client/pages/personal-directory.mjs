import { reportFailure } from '../components/action-error.mjs';
import { createHeaderAction } from '../components/header-action.mjs';
import { expertPortrait } from '../components/template-symbols.mjs';
import { glyph } from '../components/library-detail.mjs';
import { agentIcon } from '../components/agent-table.mjs';

export function createPersonalDirectory({ ui, hostRemote, actions, window }) {
  const { createElement: h, useState, useEffect, useRef } = ui.React;
  const HeaderAction = createHeaderAction(ui);

  function PersonalDirectory({ team, query, onSearch, onNew, onConversation, onDiscover,
    total, loading, error, onRetry, children, recommendations }) {
    const label = team ? '专家团' : '专家';
    const empty = !total && !query && !loading && !error;
    const starters = [
      ['新建' + label, team ? '选择主理人，邀请已有专家分工协作' : '给专家起名，写下职责和擅长的事', team ? 'team' : 'edit', onNew],
      ...(team ? [] : [['对话创建', '描述需求，和 AI 一起完善配置', 'chat', onConversation]]),
      team && ui.agentPresetsUnavailable
        ? ['浏览专家团模板', '查看团队分工和任务示例', 'panels', onDiscover]
        : [team ? '从模板组建' : '从模板添加', team ? '沿用现成分工，按需调整团队成员' : '按场景找专家，自定义职责和能力', 'panels', onDiscover],
    ];
    return h('section', { className: 'ak-personal', 'aria-label': '我的' + label },
      !empty && total != null && h(HeaderAction, null, h('div', { className: 'ak-people-tools' },
        h('label', { className: 'ak-personal-search' }, glyph(h, 'search'),
          h('input', { type: 'search', 'aria-label': '搜索我的' + label, placeholder: '搜索我的' + label,
            value: query, onChange: e => onSearch(e.target.value) })),
        h('button', { type: 'button', onClick: onDiscover }, team && ui.agentPresetsUnavailable ? '浏览模板' : '从模板添加'),
        onConversation && h('button', { type: 'button', onClick: onConversation }, '对话创建'),
        h('button', { type: 'button', onClick: onNew, 'data-variant': 'primary' }, glyph(h, 'add'), '新建' + label))),
      empty && h('div', { className: 'ak-starters' + (team ? '' : ' ak-expert-starters') }, starters.map(([title, detail, icon, onClick]) =>
        h('button', { type: 'button', key: title, onClick, 'aria-label': title },
          h('span', { className: 'ak-starter-icon' }, glyph(h, icon, 22)),
          h('span', null, h('strong', null, title), h('small', null, detail)), glyph(h, 'next', 16)))),
      error && h('p', { role: 'alert', className: 'sq-error' }, error, ' ',
        h('button', { className: 'sq-btn', onClick: onRetry }, '重试')),
      loading && h('div', { role: 'status', className: 'ak-personal-loading' }, '正在读取' + label + '…'),
      !loading && !error && !total && query && h('p', { className: 'ak-personal-loading' },
        '没有匹配的' + label + '。', h('button', { className: 'sq-btn', onClick: () => onSearch('') }, '清空搜索')),
      children, empty && recommendations);
  }

  function PersonalMenu({ team, name, onEdit, onRemove, onOpen, onError }) {
    const [open, setOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const pending = useRef(false);
    const label = team ? '专家团' : '专家';
    async function remove() {
      if (pending.current) return;
      pending.current = true;
      setOpen(false);
      onError('');
      try {
        const confirmed = await actions.confirm({
          title: '删除' + label + '「' + name + '」？', danger: true, confirmLabel: '删除',
          detail: team ? '仅删除本机的团队配置。成员专家和已有的运行记录都会保留。'
            : '这也会删除「我的智能体」中对应的本地草稿。云端实例和历史会话保留。使用这位专家的团队需要重新选择成员。',
        });
        if (!confirmed) return;
        setBusy(true);
        await onRemove();
      } catch (error) {
        onError(error?.message || '删除' + label + '失败，请重试。');
      } finally { pending.current = false; setBusy(false); }
    }
    const select = fn => () => { setOpen(false); fn(); };
    return h(ui.Menu, { open, portal: true, compact: true, align: 'end', listClassName: 'studio-menu',
      onClose: () => setOpen(false),
      anchor: h('button', { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': open,
        'aria-label': '管理' + label + '「' + name + '」', disabled: busy, onClick: () => setOpen(value => !value) },
      busy ? '删除中…' : '管理', agentIcon(h, 'chevron')) },
    onOpen && h(ui.MenuItemButton, { onSelect: select(onOpen) }, '查看详情'),
    h(ui.MenuItemButton, { onSelect: select(onEdit) }, team ? '编辑团队' : '编辑专家'),
    h(ui.MenuItemButton, { danger: true, onSelect: remove }, '删除' + label));
  }

  function MyExperts({ visible, created, onOpen, onEdit, onDeleteExpert, onManualCreate, onSmartCreate, onOpenTemplates, dshModel, onCustomize }) {
    const [query, setQuery] = useState('');
    const [page, setPage] = useState(1);
    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [chat, setChat] = useState('');
    const [actionError, setActionError] = useState('');
    const [revision, setRevision] = useState(0);
    const pending = useRef(false);
    const refresh = () => setRevision(n => n + 1);
    const search = value => { setPage(1); setQuery(value); };
    useEffect(() => {
      if (!visible) return;
      window.addEventListener('agentkit-studio:local-agent-changed', refresh);
      return () => window.removeEventListener('agentkit-studio:local-agent-changed', refresh);
    }, [visible]);
    useEffect(() => {
      if (!visible) return;
      let active = true;
      setLoading(true);
      setError('');
      const read = async () => {
        try {
          const result = await hostRemote.agents({ source: 'local', includeAvatars: false, pageSize: 24, page, query });
          if (!active) return;
          const items = result.items || [];
          const total = result.total ?? items.length;
          if (page > 1 && !items.length) { setPage(Math.max(1, Math.ceil(total / 24))); return; }
          setData({ items, total });
        } catch (reason) {
          if (active) setError(reason.message || '无法读取本地专家');
        } finally { if (active) setLoading(false); }
      };
      const timer = window.setTimeout(read, query ? 160 : 0);
      return () => { active = false; window.clearTimeout(timer); };
    }, [visible, page, query, revision]);

    async function openChat(id) {
      if (pending.current) return;
      pending.current = true;
      setActionError(''); setChat(id);
      try { await actions.bindAgent({ agentId: id, throwOnError: true }); }
      catch (reason) { reportFailure(ui.showError, setActionError, reason.message || '暂时无法打开对话'); }
      finally { pending.current = false; setChat(''); }
    }

    if (!visible) return null;
    return h(PersonalDirectory, { query, onSearch: search, total: data?.total, loading, error, onRetry: refresh,
      onNew: () => { search(''); onManualCreate(); }, onConversation: onSmartCreate, onDiscover: onOpenTemplates,
      recommendations: h(ui.StudioTemplateSquare, { initialKind: 'agent', recommendations: true,
        onDiscover: onOpenTemplates, dshModel, onCustomize }) },
      created && !loading && data?.items.some(item => item.metadata.id === created.id) && h('p', { className: 'ak-saved', role: 'status' }, '已保存「' + created.name + '」'),
      actionError && h('p', { role: 'alert', className: 'sq-error' }, actionError),
      !loading && !error && data?.total > 0 && h('div', { className: 'ak-people-cards' }, data.items.map(agent => {
        const { id, name, description, updatedAt } = agent.metadata;
        const runtime = agent.spec?.runtime?.type;
        const about = agent.spec?.description || description;
        const updated = Date.parse(updatedAt);
        return h('article', { key: id, className: 'ak-person-card' },
          h('button', { className: 'ak-person-info', 'aria-label': '查看' + name + '详情', onClick: () => onOpen(agent) },
            expertPortrait(h, agent, 48),
            h('span', null, h('strong', null, name), h('small', null, ui.RUNTIME_LABELS[runtime] || runtime))),
          h('p', null, about && about !== '由 AgentKit Studio 本地创建' ? about
            : Number.isFinite(updated) ? '最近更新于 ' + new Date(updated).toLocaleDateString() : '本地专家'),
          h('div', { className: 'ak-person-actions' },
            h(PersonalMenu, { name, onOpen: () => onOpen(agent), onEdit: () => onEdit(agent),
              onRemove: () => onDeleteExpert(id), onError: message => reportFailure(ui.showError, setActionError, message) }),
            !ui.agentPresetsUnavailable && h('button', { onClick: () => openChat(id), disabled: !!chat }, glyph(h, 'chat', 15), chat === id ? '正在打开…' : '开始对话')));
      })),
      !loading && !error && data?.total > 24 && h('nav', { className: 'ak-people-pager', 'aria-label': '我的专家分页' },
        h('button', { disabled: page <= 1, onClick: () => setPage(page - 1) }, '上一页'),
        page + ' / ' + Math.ceil(data.total / 24),
        h('button', { disabled: page * 24 >= data.total, onClick: () => setPage(page + 1) }, '下一页')));
  }
  return { PersonalDirectory, PersonalMenu, MyExperts };
}
