import { requestAgentDetail } from '../state/agent-detail-intent.mjs';
import { createHeaderAction } from '../components/header-action.mjs';
import { templateSymbol } from '../components/template-symbols.mjs';
import { createLibraryAction, actionLabel, labels } from '../components/library-action.mjs';
import { createLibraryDetail, glyph } from '../components/library-detail.mjs';
import libraryStyles from '../styles/library.css.mjs';

const kinds = Object.keys(labels);
const sections = { team: '精选专家团', agent: '推荐专家', mcp: '常用连接器', skill: '实用技能' };

function caption(item) {
  if (item.kind === 'team') return [item.roles?.length && item.roles.length + ' 位成员', item.topic].filter(Boolean).join(' · ');
  if (item.instantiated) return '已在我的专家中';
  if (item.installed) return item.installedStatus !== 'ready' ? '待配置' : item.kind === 'mcp' ? '已连接' : '已安装';
  if (item.kind === 'mcp') return item.requiresConfiguration ? '需要配置' : item.authType === 'none' ? '无需凭证' : item.topic || 'MCP';
  return item.topic || (typeof item.tags?.[0] === 'string' && item.tags[0]) || labels[item.kind];
}

export function createTemplateResourcePages(context) {
  const { ui, hostRemote, DshConnectorLinks } = context;
  const { createElement: h, useEffect, useRef, useState } = ui.React;
  const HeaderAction = createHeaderAction(ui);
  const LibraryDetail = createLibraryDetail(context);
  const useLibraryAction = createLibraryAction(context);

  function Card({ item, action }) {
    const busy = action.progress?.id === item.id;
    const available = item.instantiated || (item.installed && item.installedStatus === 'ready');
    const label = actionLabel(item) + ' · ' + item.name;
    return h('article', { className: 'ak-tile', 'data-template-kind': item.kind },
      h('button', { className: 'ak-tile-open', type: 'button', 'aria-label': '查看' + item.name + '详情',
        onClick: () => action.open(item) },
        templateSymbol(h, item),
        h('span', { className: 'ak-tile-body' },
          h('strong', { title: item.name }, item.name),
          h('span', null, item.description),
          h('span', { className: 'ak-tile-meta' }, caption(item)))),
      h('button', { type: 'button', className: 'ak-tile-add', 'aria-label': label, title: label,
        disabled: !!action.progress, 'aria-busy': busy, onClick: () => action.use(item) },
        busy ? h('span', { className: 'ak-spin' }) : glyph(h, available ? item.starter || item.instantiated ? 'chat' : 'check' : 'add', 17)));
  }

  function fetchPage(params) {
    if (params.kind === 'team') return hostRemote.teamTemplates('list', params);
    if (params.kind === 'agent') return hostRemote.templates(params);
    return hostRemote.templateResources({ ...params, configurableOnly: true });
  }

  function Shelf({ kind, action, overview, query, choose, changes, openMine }) {
    const [page, setPage] = useState(null);
    const [topic, setTopic] = useState('');
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(true);
    const more = useRef(null);
    const request = useRef(0);
    const loadingRef = useRef(false);

    async function load(cursor) {
      if (cursor && loadingRef.current) return;
      const current = ++request.current;
      loadingRef.current = true;
      setLoading(true);
      setError('');
      try {
        const next = await fetchPage({ kind, browse: true, query, topic, cursor, limit: overview ? 6 : 36 });
        if (current !== request.current) return;
        // Never append page N from a different signed release. Restart at its first page.
        if (cursor && page?.catalogId !== next.catalogId) return load();
        const items = next.items.map(item => ({ ...item, kind, catalogId: next.catalogId || item.catalogId }));
        setPage(previous => {
          if (!cursor) return { ...next, items };
          const seen = new Set(previous.items.map(item => item.id));
          return { ...next, items: [...previous.items, ...items.filter(item => !seen.has(item.id))] };
        });
      } catch (reason) {
        if (current === request.current) setError(reason.message || '暂时无法获取资源');
      } finally {
        if (current === request.current) { loadingRef.current = false; setLoading(false); }
      }
    }
    useEffect(() => {
      setPage(old => old && { topics: old.topics, items: [] });
      void load();
      return () => { request.current++; };
    }, [topic]);
    useEffect(() => {
      if (overview || loading || error || !page?.nextCursor || !more.current || !globalThis.IntersectionObserver) return;
      const observer = new IntersectionObserver(entries => {
        if (entries.some(row => row.isIntersecting)) void load(page.nextCursor);
      }, { rootMargin: '640px' });
      observer.observe(more.current);
      return () => observer.disconnect();
    }, [overview, page, loading, error]);

    if (overview && !page?.total && !error && !loading) return null;
    const title = query ? labels[kind] : sections[kind];
    const heading = overview ? h('button', { onClick: () => choose(kind), 'aria-label': '查看全部' + labels[kind] },
      title, glyph(h, 'next', 15)) : labels[kind];
    return h('section', { className: 'ak-shelf', 'aria-label': labels[kind] + '模板' },
      h('h2', null, heading,
        page?.total != null && (!overview || query) && h('span', { className: 'ak-size' }, page.total),
        openMine && (kind === 'agent' || kind === 'team') && h('button', { type: 'button',
          className: 'ak-to-mine', onClick: () => openMine(kind) }, '我的' + labels[kind], glyph(h, 'next', 14))),
      !overview && page?.topics?.length > 0 && h('div', { className: 'ak-topics', 'aria-label': '按场景筛选' },
        ['', ...page.topics].map(value => h('button', { key: value, 'aria-pressed': value === topic,
          onClick: () => setTopic(value) }, value || '全部'))),
      !overview && kind === 'mcp' && DshConnectorLinks && h(DshConnectorLinks),
      page?.offline && h('span', { className: 'ak-caption' }, page.notice),
      !page?.items.length && loading ? h('div', { className: 'ak-grid', 'aria-label': '正在读取' + labels[kind] },
        Array.from({ length: overview ? 6 : 9 }, (_, key) => h('div', { key, className: 'ak-placeholder' })))
        : h('div', { className: 'ak-grid', 'aria-busy': loading },
          page?.items.map(row => h(Card, { key: row.id, item: { ...row, ...changes[row.digest] }, action }))),
      !overview && !loading && !error && !page?.total &&
        h('p', { className: 'ak-caption' }, '没有找到匹配的' + labels[kind] + '，可以换个关键词。'),
      error && h('div', { className: 'ak-error', role: 'alert' }, error,
        h('button', { onClick: () => load(page?.nextCursor) }, '重试')),
      !overview && page?.nextCursor && !error && h('button', {
        ref: more, className: 'ak-more', disabled: loading, onClick: () => load(page.nextCursor),
      }, loading ? '加载中…' : '加载更多'));
  }

  function LibraryDiscovery({ initialKind = 'all', onManage, onTeamReady, dshModel, onNavigate,
    scoped, recommendations, onDiscover, onReturn, onCustomize }) {
    const [kind, setKind] = useState(initialKind);
    const [input, setInput] = useState('');
    const [query, setQuery] = useState('');
    const [changes, setChanges] = useState({});
    const root = useRef(null);
    const [seed, setSeed] = useState(null);
    const [created, setCreated] = useState(null);
    const action = useLibraryAction({ onTeamReady, onManage, onCustomize: onCustomize || setSeed,
      mark(item, fields) { setChanges(old => ({ ...old, [item.digest]: { ...old[item.digest], ...fields } })); },
    });
    const overview = kind === 'all' || recommendations;
    const openMine = scoped || recommendations ? undefined : type => onNavigate('agents', type === 'team' ? 'teams' : 'experts');
    function choose(next) {
      setKind(next);
      const frame = root.current?.closest('[data-studio-page-frame]');
      if (frame) frame.scrollTop = 0;
    }
    useEffect(() => {
      const timer = setTimeout(() => setQuery(input.trim()), input ? 150 : 0);
      return () => clearTimeout(timer);
    }, [input]);
    if (seed) return h(ui.AgentCreatePage, {
      creationSeed: seed, onBack: () => setSeed(null), onCreated(agent) { setSeed(null); setCreated(agent); },
    });
    return h('div', { className: 'ak-library', ref: root },
      h('style', null, libraryStyles),
      !recommendations && h(HeaderAction, null, h('div', { className: 'ak-library-tools' },
        scoped && h('button', { className: 'ak-return', onClick: onReturn }, glyph(h, 'back'), '返回' + scoped),
        h('label', { className: 'ak-search' }, glyph(h, 'search', 17),
          h('input', { type: 'search', placeholder: scoped ? '搜索' + labels[kind] + '模板' : '搜索全部资源',
            'aria-label': scoped ? '搜索' + labels[kind] + '模板' : '搜索所有资源', value: input,
            onChange: event => { setInput(event.target.value); choose(scoped ? kind : 'all'); },
            onKeyDown: event => { if (event.key === 'Escape') setInput(''); } })),
        !scoped && h('nav', { 'aria-label': '发现资源' },
          ['all', ...kinds].map(key => h('button', { key, type: 'button', 'aria-pressed': kind === key,
            'data-variant': kind === key ? 'primary' : undefined,
            onClick: () => choose(key) }, key === 'all' ? query ? '全部' : '推荐' : labels[key]))))),
      created && h('div', { className: 'ak-created', role: 'status' },
        h('span', null, `已创建「${created.name}」`),
        h('button', { className: 'ak-quiet', onClick: () => {
          requestAgentDetail({ metadata: { ...created, local: true } }, context.window);
          onNavigate('agents', scoped ? 'mine' : 'experts');
        } }, '查看已创建的智能体'),
        h('button', { className: 'ak-round', 'aria-label': '关闭提示', onClick: () => setCreated(null) }, '×')),
      h('div', { className: 'ak-shelves', key: kind + ':' + query },
        (kind === 'all' ? kinds : [kind]).map(type => h(Shelf, { key: type, kind: type, action, overview, query,
          choose: recommendations ? onDiscover : choose, changes, openMine })),
        overview && h('div', { className: 'ak-no-results' }, query ? '没有找到匹配的资源' : '暂无可用资源',
          query && h('button', { onClick: () => setInput('') }, '清空搜索'))),
      action.detail && h(LibraryDetail, { key: action.detail.id, item: action.detail, action, onManage, dshModel }),
      action.editor,
      !action.detail && !action.editor && (action.progress || action.notice) &&
        h('div', { className: 'ak-toast', role: 'status' }, action.progress?.label || action.notice,
          action.progress?.cancellable && h('button', { onClick: action.cancel }, '取消')));
  }
  return { LibraryDiscovery };
}
