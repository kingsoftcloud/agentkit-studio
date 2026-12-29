import { KSYUN_DEFAULT_ROUTE } from '../../model-route.mjs';
import { STUDIO_REASONING_LEVELS } from '../../model-reasoning.mjs';
import { newProvider, modelFromListing } from '../dsh/model-editor.mjs';
import modelsCss from '../styles/models.css.mjs';

const protocols = {
  'openai-completions': 'OpenAI Chat Completions',
  'openai-responses': 'OpenAI Responses',
  'anthropic-messages': 'Anthropic Messages',
};
const levels = { low: '低', medium: '中', high: '高', xhigh: '很高', max: '最高' };
const byId = (items, id) => items.find(item => item.id === id);
const active = (state, p, m) => state.current?.provider === p.route && (!m || state.current.model === m.id);
const disabled = (state, p, m) => state.registry?.user?.disabled?.[p.route]?.includes(m.id) || false;

export function createModelsPage({ React, Menu, Switch, SecretInput, KsxcSettings, settingsIcons: icons, showError }, editor, window, ksxc) {
  const { createElement: h, useState, useEffect } = React;
  const icon = (name, size = 15) => h(icons['Icon' + name + 'OutlineRegular'], { size, 'aria-hidden': true });
  const withIcon = (name, text) => h(React.Fragment, null, icon(name), text);
  const button = (text, onClick, className = '', attrs) => h('button', {
    type: 'button', className: 'ak-btn ' + className, onClick, ...attrs,
  }, text);
  const field = (label, control) => h('label', { className: 'ak-field' }, label, control);
  const input = (value, change, attrs) => h('input', { value: value ?? '', onChange: e => change(e.target.value), ...attrs });
  const select = (label, value, change, choices) => h('span', { className: 'ak-select' },
    h('select', { 'aria-label': label, value, onChange: e => change(e.target.value) },
      ...choices.map(([id, name]) => h('option', { key: id, value: id }, name))), icon('ChevronDown', 14));
  const toggle = (label, checked, onChange, locked = false) => h(Switch, {
    label, checked, onChange, disabled: locked, className: 'ak-switch', title: locked ? '请先切换默认模型' : label,
  });
  const line = (...children) => h('div', { className: 'ak-line' }, ...children);
  const hint = text => h('span', { className: 'ak-muted' }, text);
  const space = () => h('span', { className: 'ak-flex' });
  const segment = (label, value, choices, change) => h('div', { className: 'ak-segment', role: 'group', 'aria-label': label },
    ...choices.map(([id, name]) => button(name, () => change(id), '', { key: id, 'aria-pressed': value === id })));
  const modelOptions = (title, subtitle, control) => h('div', { className: 'ak-option' },
    h('div', { className: 'ak-flex' }, h('strong', null, title), subtitle && hint(subtitle)), control);

  function Advanced({ model, update, inline, reset }) {
    const efforts = model.reasoningEfforts;
    const remembered = React.useRef({ reasoningEfforts: { low: 'low', high: 'high' }, defaultReasoningEffort: 'high' });
    function setThinking(on) {
      if (on) return update(remembered.current);
      remembered.current = { reasoningEfforts: efforts, defaultReasoningEffort: model.defaultReasoningEffort };
      update({ reasoningEfforts: false, defaultReasoningEffort: undefined });
    }
    const picture = model.input?.includes('image');
    const limit = (label, name, values) => h('div', { className: 'ak-limit' },
      h('strong', null, label),
      line(segment(label, model[name], values.map(n => [n * 1024, n === 1024 ? '1M' : n + 'K']), n => update({ [name]: n })),
        space(), input(model[name], value => update({ [name]: value ? Number(value) : undefined }),
          { type: 'number', min: 1, placeholder: '自动', 'aria-label': label }), hint('Tokens')));
    function chooseEffort(level) {
      const next = { ...efforts };
      if (next[level]) delete next[level];
      else next[level] = level;
      const preferred = next[model.defaultReasoningEffort] ? model.defaultReasoningEffort : Object.keys(next)[0];
      update({ reasoningEfforts: preferred ? next : false, defaultReasoningEffort: preferred });
    }
    return h('div', { className: 'ak-detail' },
      h('div', { className: 'ak-grid' },
        !inline && field('模型 ID', h('input', { readOnly: true, value: model.id, title: model.id })),
        field('显示名称', input(model.name, name => update({ name }), { placeholder: model.id })),
        inline && button('恢复默认值', reset, 'ak-link')),
      limit('上下文窗口', 'contextWindow', [32, 64, 128, 256, 1024]),
      limit('最大输出长度', 'maxTokens', [4, 8, 16, 32, 64]),
      modelOptions('输入类型', '文本为必选项，可按需开启图片输入', line(
        button(withIcon('Check', '文本'), undefined, 'ak-chip', { disabled: true, 'aria-pressed': true }),
        button(picture ? withIcon('Check', '图片') : '图片', () => update({ input: picture ? ['text'] : ['text', 'image'] }),
          'ak-chip', { 'aria-pressed': picture }))),
      modelOptions('深度思考', '开启后可在对话中切换思考等级',
        toggle('深度思考', !!efforts, setThinking)),
      efforts && modelOptions('默认思考等级', '用于新会话', segment('默认思考等级', model.defaultReasoningEffort || '',
        [['', '自动'], ...STUDIO_REASONING_LEVELS.filter(id => efforts[id]).map(id => [id, levels[id]])],
        value => update({ defaultReasoningEffort: value || undefined }))),
      efforts && h('details', null, h('summary', null, '配置支持的思考等级'),
        line(...STUDIO_REASONING_LEVELS.map(id => h('label', { key: id },
          h('input', { type: 'checkbox', checked: !!efforts[id], onChange: () => chooseEffort(id) }), levels[id])))));
  }

  function Form({ state, draft, cancel, run, commit, busy, feedback }) {
    const { mode, provider, model } = draft;
    const [p, setProfile] = useState(provider || newProvider);
    const [secret, setSecret] = useState('');
    const [listed, setListed] = useState([]);
    const [manual, setManual] = useState('');
    const [selected, choose] = useState(model ? [model] : []);
    const [expanded, expand] = useState(model?.id);
    const old = state.providers.find(item => item.route === p.route);
    const connection = mode === 'provider' || !old;
    const adding = !model && (mode === 'add' || !old || p.seedOnly);
    const moved = old && (p.baseURL !== old.baseURL || p.api !== old.api);
    const key = secret.trim();
    const preset = p.route === KSYUN_DEFAULT_ROUTE && p.baseURL === state.ns.base?.providers?.[p.route]?.baseURL;
    const editable = state.providers.filter(item => !item.managed);
    const title = p.managed ? '配置密钥' : model ? '高级配置' : mode === 'add' ? '添加模型' : old ? '编辑提供商' : '添加提供商';
    const reset = profile => {
      setProfile(profile);
      setSecret('');
      choose([]);
      setListed([]);
      setManual('');
      expand(null);
    };
    const change = delta => setProfile({ ...p, ...delta });
    const list = () => run('正在获取模型…', async () => {
      const items = await editor.discover(state, p, key);
      setListed(items);
      if (!items.some(item => !byId(p.models, item.id))) throw new Error('可用模型已全部添加');
    });
    function pick(item) {
      if (byId(selected, item.id)) choose(selected.filter(m => m.id !== item.id));
      else choose([...selected, item]);
    }
    function manualItem() {
      const id = manual.trim();
      if (byId(p.models, id) || byId(selected, id)) throw new Error('此提供商下已存在相同的模型 ID');
      return byId(listed, id) || modelFromListing({ id, name: id }, p);
    }
    function save() {
      commit(async signal => {
        if (p.managed) return editor.save(state, p, key);
        if (!p.displayName.trim() || !p.baseURL.trim()) throw new Error('请填写提供商名称和服务地址');
        const items = manual.trim() ? [...selected, manualItem()] : selected;
        if (adding && !items.length) throw new Error('请选择模型或填写模型 ID');
        const clean = items.map(item => {
          if ([item.contextWindow, item.maxTokens].some(n => n != null && (!Number.isSafeInteger(n) || n <= 0)))
            throw new Error('Token 数须为正整数');
          if (item.maxTokens > item.contextWindow) throw new Error('最大输出不能超过上下文窗口');
          return { ...item, name: item.name?.trim() || item.id };
        });
        const models = model ? p.models.map(m => m.id === model.id ? clean[0] : m) : [...p.models, ...clean];
        const checks = adding ? clean : key || moved ? models.slice(0, 1) : [];
        for (const item of checks) {
          signal.throwIfAborted();
          await editor.check(state, p, key, item.id, signal);
        }
        if (!signal.aborted) await editor.save(state, { ...p, models }, key);
      }, true);
    }
    const directory = state.choices;
    const configured = old?.credential?.configured && !moved;
    const [query, search] = useState('');
    const updateItem = (item, next) => choose(selected.map(m => m.id === item.id ? next : m));
    const advanced = (item, inline) => h(Advanced, { model: item, inline, update: delta => updateItem(item, { ...item, ...delta }),
      reset: () => updateItem(item, byId(listed, item.id) || modelFromListing({ id: item.id, name: item.id }, p)) });
    const options = [...listed, ...selected.filter(item => !byId(listed, item.id))];
    const filtered = options.filter(item => (item.id + ' ' + item.name).toLowerCase().includes(query.trim().toLowerCase()));
    function option(item) {
      const installed = byId(p.models, item.id);
      const current = byId(selected, item.id);
      const open = current && expanded === item.id;
      return h('div', { key: item.id, className: 'ak-candidate' },
        line(h('label', { className: 'ak-flex' },
          h('input', { type: 'checkbox', checked: !!(current || installed), disabled: !!installed, onChange: () => pick(item) }),
          h('span', null, item.id), item.name !== item.id && hint(item.name)),
        installed ? hint('已添加') : current && button(h(React.Fragment, null, '高级配置', icon(open ? 'ChevronUp' : 'ChevronDown', 13)),
          () => expand(open ? null : item.id), 'ak-link', { 'aria-expanded': !!open })),
        open && advanced(current, true));
    }
    const titleRef = React.useRef(null);
    useEffect(() => { titleRef.current?.scrollIntoView({ block: 'start' }); }, []);
    function manualAdd() {
      run('', () => {
        const item = manualItem();
        pick(item);
        search('');
        setManual('');
        expand(item.id);
      });
    }
    return h('div', { className: 'ak-form' },
      h('div', { ref: titleRef, className: 'ak-line ak-header' },
        button(withIcon('ChevronLeft', '返回'), cancel, 'ak-back'), h('h2', null, title),
        model && hint(p.displayName)),
      h('div', { className: 'ak-form-body' },
        mode === 'add' && field('提供商', select('提供商', old?.route || '', route => {
          search(''); reset(editable.find(item => item.route === route) || newProvider());
        }, [...editable.map(item => [item.route, item.displayName]), ['', '＋ 自定义提供商']])),
        connection && !old && !!directory.length && field('使用提供商模板', select('使用提供商模板', p.template || '', route => {
          const item = directory.find(c => c.provider === route);
          reset({ ...newProvider(), ...(item && { template: route, displayName: item.displayName || route,
            baseURL: item.defaultBaseURL, api: item.api }) });
        }, [['', '自定义'], ...directory.map(item => [item.provider, item.displayName || item.provider])])),
        p.managed && line(h('strong', null, p.displayName), hint('服务地址和模型由 DSH 管理')),
        connection && !p.managed && h('div', { className: 'ak-grid' },
          field('提供商名称', input(p.displayName, displayName => change({ displayName }), { placeholder: '例如 团队网关' })),
          field('API 协议', preset ? h('input', { value: protocols[p.api], readOnly: true }) :
            select('API 协议', p.api, api => reset({ ...p, api }), Object.entries(protocols)))),
        connection && (!p.managed || p.baseURL) && field('服务地址', input(p.baseURL, baseURL => {
          change({ baseURL }); setListed([]); choose([]); setSecret('');
        }, { placeholder: 'https://api.example.com/v1', readOnly: preset || p.managed, spellCheck: false })),
        !connection && !model && line(icon('Link', 14), hint(p.baseURL), space(),
          configured && h('span', { className: 'ak-ready' }, withIcon('Check', p.headerAuth ? '使用认证请求头' : '已配置密钥'))),
        !model && connection && configured && p.headerAuth && hint('已配置认证请求头，可在配置文件中修改。'),
        !model && (!configured || (connection && !p.headerAuth)) && field('API Key', h(SecretInput, {
          value: secret, onChange: e => { setSecret(e.target.value); setListed([]); },
          placeholder: configured ? p.managed ? '输入新密钥' : '已配置，留空保留原密钥' : '输入 API Key',
        })),
        moved && hint('地址或协议已变更，请为新连接填写密钥，原连接的请求头不会带入。'),
        adding && h(React.Fragment, null,
          line(h('strong', null, '选择模型'), !old && hint('新提供商至少需要一个模型'), space(),
            button(withIcon('Refresh', '获取模型'), list, 'ak-link', { disabled: !p.baseURL || (!configured && !key) })),
          options.length > 6 && input(query, search, { placeholder: '搜索模型 ID 或名称', 'aria-label': '搜索模型' }),
          !!options.length && h('div', { className: 'ak-options' }, ...filtered.map(option), !filtered.length && hint('未找到匹配的模型')),
          line(input(manual, setManual, { 'aria-label': '模型 ID', placeholder: '手动输入模型 ID', spellCheck: false,
            onKeyDown: e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && manual.trim()) { e.preventDefault(); manualAdd(); } } }),
            button('添加到列表', manualAdd, '', { disabled: !manual.trim() }))),
        model && advanced(selected[0], false)),
      h('div', { className: 'ak-footer' }, feedback,
        line(adding && hint('已选 ' + selected.length + ' 个模型'),
          connection && !adding && !p.managed && button('测试连接', () => run('正在检查连接…',
            signal => editor.check(state, p, key, p.models[0].id, signal), '连接成功')),
          space(), button('取消', cancel), button(busy || (adding ? '验证并保存' : '保存'), save, 'ak-primary'))));
  }

  return function ModelsPage() {
    const ksxcVisible = React.useSyncExternalStore(ksxc.subscribe, ksxc.getSnapshot);
    const [local, setLocal] = useState(editor.snapshot);
    const [catalog, setCatalog] = useState();
    const state = local && catalog?.local === local ? catalog.value : local;
    const [tab, switchTab] = useState('models');
    const [route, filter] = useState('');
    const [draft, edit] = useState();
    const [menu, open] = useState('');
    const [confirm, ask] = useState();
    const [notice, notify] = useState();
    const [busy, setBusy] = useState('');
    const pending = React.useRef();
    useEffect(() => {
      if (!ksxcVisible && draft?.mode === 'ksxc') edit(undefined);
    }, [ksxcVisible, draft?.mode]);
    useEffect(() => {
      if (!local) return;
      // A login, a save or a remount can supersede a slow catalog request.
      // Never replace an open form or its revision with a background result.
      let generation = 0;
      const load = async (refresh = false) => {
        const current = ++generation;
        const visible = ksxc.getSnapshot();
        if (!visible) filter(previous => previous === 'ksxc' ? '' : previous);
        const value = await editor.readCatalog(local, visible, refresh).catch(() => null);
        if (generation !== current) return;
        setCatalog({ local, value: value || local, error: !value });
        if (!value?.ksxcModels?.length) filter(previous => previous === 'ksxc' ? '' : previous);
      };
      const unsubscribe = ksxc.subscribe(() => {
        setCatalog(undefined);
        void load(true);
      });
      void load();
      return () => { generation++; unsubscribe(); };
    }, [local]);
    async function run(label, task, success) {
      if (pending.current) return;
      const controller = new AbortController();
      pending.current = controller;
      notify(null);
      setBusy(label);
      try {
        await task(controller.signal);
        if (success) notify({ message: success });
      } catch (error) {
        if (!controller.signal.aborted) {
          notify({ error: true, message: error.message });
          showError?.(error.message);
        }
      } finally {
        if (pending.current === controller) {
          pending.current = null;
          setBusy('');
        }
      }
    }
    const refresh = () => run('加载中…', async signal => {
      const next = await editor.read();
      if (!signal.aborted) setLocal(next);
    });
    useEffect(() => {
      let active = true;
      if (!local) void refresh();
      else void editor.read().then(next => {
        if (active) setLocal(next);
      }, () => {
        if (active && !pending.current) notify({ error: true, message: '未能刷新模型设置，请重新加载' });
      });
      const reset = () => {
        active = false;
        pending.current?.abort();
        pending.current = null;
        show();
        setLocal(undefined);
        setCatalog(undefined);
        filter('');
        // The Host resets its settings mirror after dispatching this event.
        queueMicrotask(refresh);
      };
      window.addEventListener('agentkit-studio:connection-reset', reset);
      return () => {
        active = false;
        window.removeEventListener('agentkit-studio:connection-reset', reset);
        pending.current?.abort();
        pending.current = null;
      };
    }, []);
    function show(form) {
      edit(form && { ...form, state });
      open('');
      ask(null);
      notify(null);
    }
    function commit(task, saving) {
      run(saving ? '正在保存…' : '正在更新…', async signal => {
        editor.invalidate();
        await task(signal);
        if (signal.aborted) return;
        show();
        editor.invalidate();
        const next = await editor.read();
        if (signal.aborted) return;
        setLocal(next);
        if (saving || !next.providers.find(p => p.route === route)) filter('');
        window.dispatchEvent(new window.CustomEvent('agentkit-studio:model-credential-changed'));
      }, saving ? '已保存' : undefined);
    }
    const providers = state?.providers || [];
    const enterprise = { route: 'ksxc', displayName: 'KSXC', managed: true, models: ksxcVisible ? state?.ksxcModels || [] : [] };
    const sources = enterprise.models.length ? [...providers, enterprise] : providers;
    const viewingProviders = tab === 'providers';
    const rows = sources.filter(p => !route || route === p.route).flatMap(p => p.models.map(m => [p, m]))
      .sort(([a, x], [b, y]) => Number(active(state, b, y)) - Number(active(state, a, x)));
    const add = provider => show({ mode: 'add', provider });
    const manage = provider => show({ mode: 'provider', provider });
    function confirmAction(message, task) {
      open('');
      ask({ message, task });
    }
    function actions(id, name, choices) {
      const items = choices.filter(Boolean);
      if (!items.length) return null;
      const expanded = menu === id;
      return h(Menu, {
        open: expanded, portal: true, align: 'end', dense: true, autoFocus: true, listClassName: 'ak-model-menu',
        items: items.map(({ label, glyph, danger, disabled }) => ({ id: label, label, icon: icon(glyph), danger, disabled })),
        onClose: () => open(''),
        onSelect: label => { open(''); items.find(item => item.label === label).run(); },
        anchor: button(icon('Ellipsis', 18), () => open(expanded ? '' : id), 'ak-dots', {
          'aria-label': '管理 ' + name, 'aria-expanded': expanded, 'aria-haspopup': 'menu',
        }),
      });
    }
    function providerRow(p) {
      const removable = state.ns.user?.providers?.[p.route] && !state.ns.base?.providers?.[p.route];
      const clearable = p.credential?.source === 'file' && !p.sharedKey;
      const editable = !p.managed || !p.headerAuth;
      return h('div', { className: 'ak-row', key: p.route },
        h('div', { className: 'ak-flex' }, line(
          editable ? button(p.displayName, () => manage(p), 'ak-title') : h('strong', null, p.displayName),
          h('span', { className: p.credential?.configured ? 'ak-ready' : 'ak-muted' },
            p.credential?.configured ? '已配置' : '未配置')),
        h('div', { className: 'ak-url', title: p.baseURL }, p.baseURL || p.route)),
        hint(p.models.length + ' 个模型'), p.managed ? editable ? button('配置密钥', () => manage(p), 'ak-link') : hint('DSH 管理')
          : button('添加模型', () => add(p), 'ak-link'),
        actions(p.route, p.displayName, [
          !p.managed && { label: '编辑提供商', glyph: 'Edit', run: () => manage(p) },
          clearable && { label: '清除密钥', glyph: 'Shield', danger: true, run: () =>
            confirmAction('清除「' + p.displayName + '」保存在本机的密钥？', () => editor.clearKey(state, p)) },
          removable && { label: '删除提供商', glyph: 'Trash', danger: true, disabled: active(state, p), run: () =>
            confirmAction('删除「' + p.displayName + '」及其模型？凭证将保留在本机。', () => editor.remove(state, p.route)) },
        ]));
    }
    // The enterprise runtime owns its model catalog and WPS credentials.
    // Only the navigation is shared with editable DSH providers.
    const connect = () => show({ mode: 'ksxc' });
    function ksxcRow() {
      return h('div', { className: 'ak-row' },
        h('div', { className: 'ak-flex' },
          line(button('KSXC', connect, 'ak-title'), h('span', { className: 'ak-badge' }, '企业账号')),
          hint('通过 WPS 授权访问企业模型')),
        !!enterprise.models.length && hint(enterprise.models.length + ' 个模型'),
        button(h(React.Fragment, null, '管理连接', icon('ChevronRight')), connect, 'ak-link'));
    }
    function modelRow([p, m]) {
      const id = p.route + '/' + m.id;
      const current = active(state, p, m);
      const off = disabled(state, p, m);
      const name = m.name || m.id;
      const configure = () => show({ mode: 'edit', provider: p, model: m });
      return h('div', { key: id, className: 'ak-row', 'data-off': off },
        h('div', { className: 'ak-flex' },
          line(p.managed ? h('strong', null, name) : button(name, configure, 'ak-title', { title: m.id }),
            current && h('span', { className: 'ak-badge' }, '默认')),
          button(p.displayName + (!p.managed && !p.credential?.configured ? ' · 未配置' : ''),
            p === enterprise ? connect : () => manage(p), 'ak-provider', { disabled: p.managed && p.headerAuth })),
        p !== enterprise && actions(id, name, [
          !current && { label: '设为默认', glyph: 'CheckCircle', disabled: off || !p.credential?.configured,
            run: () => commit(() => editor.select(state, p.route, m)) },
          !p.managed && { label: '高级配置', glyph: 'Settings', run: configure },
          !p.managed && { label: '删除模型', glyph: 'Trash', danger: true, disabled: current || p.models.length === 1,
            run: () => confirmAction('从「' + p.displayName + '」删除模型「' + name + '」？',
              () => editor.save(state, { ...p, models: p.models.filter(item => item.id !== m.id) })) },
        ]),
        p.managed ? hint(p === enterprise ? '企业账号管理' : 'DSH 管理')
          : toggle('启用 ' + name, !off, enabled => commit(() => editor.toggle(state, p.route, m.id, enabled)), current));
    }
    const addModel = () => add(providers.find(p => !p.managed && p.route === route) || providers.find(p => !p.managed));
    const feedback = notice && h('div', { role: notice.error ? 'alert' : 'status', className: 'ak-feedback' },
      notice.message, notice.error && !draft && button('重新加载', refresh, 'ak-link'));
    return h('div', { className: 'ak-models', 'aria-busy': !!busy },
      h('style', null, modelsCss),
      state && h('fieldset', { disabled: !!busy },
        draft?.mode === 'ksxc' ? ksxcVisible && h('div', { className: 'ak-form' },
          h('div', { className: 'ak-line ak-header' },
            button(withIcon('ChevronLeft', '返回'), () => show(), 'ak-back'), h('h2', null, 'KSXC')),
          h('div', { className: 'ak-form-body' }, h(KsxcSettings)))
          : draft ? h(Form, { draft, state: draft.state, run, commit, busy, feedback, cancel: () => show() })
          : h(React.Fragment, null,
            h('div', { className: 'ak-line ak-header' },
              ...[['models', '模型'], ['providers', '提供商']].map(([key, label]) => button(label, () => {
                switchTab(key); show(); filter('');
              }, 'ak-tab', { key, 'aria-pressed': tab === key })),
              space(), route === 'ksxc' ? button('管理连接', connect, 'ak-primary')
                : button(withIcon('Plus', viewingProviders ? '添加提供商' : '添加模型'),
                  viewingProviders ? () => manage() : addModel, 'ak-primary')),
            !viewingProviders && h('div', { className: 'ak-line ak-filter' },
              select('按提供商筛选', route, value => { filter(value); show(); },
                [['', '全部提供商'], ...sources.map(p => [p.route, p.displayName])]), space(), hint(rows.length + ' 个模型')),
            h('div', { className: 'ak-list' }, viewingProviders && ksxcVisible && ksxcRow(),
              viewingProviders ? providers.map(providerRow) : rows.map(modelRow)),
            catalog?.local === local && catalog?.error && h('div', { className: 'ak-feedback', role: 'status' },
              '暂时无法获取运行时模型', button('重试', refresh, 'ak-link')),
            !viewingProviders && !rows.length && (catalog?.local !== local ? hint('正在获取运行时模型…')
              : !catalog.error && h('div', { className: 'ak-empty' },
              icon('Database', 30), h('strong', null, '还没有模型'), hint('选择已有提供商或接入自己的模型服务。'),
              button('添加模型', addModel))),
            !confirm && button('重新打开配置向导', () => window.dispatchEvent(new window.CustomEvent('agentkit-studio:credential-onboarding')), 'ak-guide'),
            confirm && h('div', { role: 'alertdialog', className: 'ak-confirm' }, confirm.message,
              line(button('取消', () => ask(null)), button('确认', () => commit(confirm.task), 'ak-primary'))))),
      !state && busy && hint(busy),
      !draft && feedback);
  };
}
