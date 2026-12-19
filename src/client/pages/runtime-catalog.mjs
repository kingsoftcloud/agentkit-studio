import { KSXC_CHANGED } from './ksxc-settings.mjs';
import { STAR_HARNESS_CHANGED } from './star-harness.mjs';
import { agentIcon, agentStatus, createAgentTableControls } from '../components/agent-table.mjs';
import { createFormKit } from '../components/form-kit.mjs';
import { ksxcAuthoringAccess, ksxcGatewayReachable } from '../dsh/ksxc-visibility.mjs';
import { ALLOWED_RUNTIME_TYPES, RUNTIME_DESCRIPTIONS, RUNTIME_LABELS } from '../theme.mjs';

export function createRuntimeCatalogPage({ ui, icons = {}, hostRemote, window = globalThis.window, CustomEvent = globalThis.CustomEvent }) {
  const { React: { createElement: h, useEffect, useState, useRef }, EmptyState } = ui;
  const { Button } = createFormKit(ui);
  const { Refresh } = createAgentTableControls(ui);
  const symbols = {
    'dsh-native': icons.IconLayersOutlineRegular, harness: icons.IconUsersOutlineRegular,
    codex: icons.IconTerminalOutlineRegular, ksxc: icons.IconDatabaseOutlineRegular,
  };

  function RuntimeCatalogPage({ onBack, onCreate }) {
    const { serverEnvironment } = ksxcAuthoringAccess(hostRemote, window);
    const [catalog, setCatalog] = useState({ status: 'loading' });
    const pending = useRef(null);
    const load = async (refresh = false) => {
      pending.current?.abort();
      const request = new AbortController();
      pending.current = request;
      const { signal } = request;
      const update = fields => {
        if (!signal.aborted) setCatalog(previous => ({ ...previous, ...fields }));
      };
      setCatalog({ status: 'loading' });
      try {
        // Neither an enterprise gateway timeout nor a plugin check should block local creation.
        const checkStar = async () => {
          const star = await hostRemote.starHarnessStatus?.({ includeWorkspaces: false }, signal).catch(() => null);
          update({ starReady: star?.canCreate === true });
        };
        const checkKsxc = async () => {
          const ksxc = serverEnvironment || window.navigator?.onLine === false
            ? null : await hostRemote.ksxcStatus?.(signal, { refresh }).catch(() => null);
          update({ ksxcVisible: serverEnvironment || ksxcGatewayReachable(ksxc, window),
            ksxcReady: serverEnvironment || (ksxc?.release?.ready === true && ksxc.connection?.connected === true) });
        };
        void checkStar();
        void checkKsxc();
        const [result, plugins] = await Promise.all([
          hostRemote.runtimes(signal),
          hostRemote.dshPlugins?.().catch(() => null),
        ]);

        // In DSH the catalog reports the native session runtime only. Studio owns
        // the other authoring choices, including its built-in Codex adapter.
        const types = (ui.ALLOWED_RUNTIME_TYPES || ALLOWED_RUNTIME_TYPES).filter(type =>
          type !== 'ksxc' && (result?.source === 'dsh' || result?.items?.some(item => item.runtimeType === type)));
        const codex = plugins?.items?.find(item => String(item.pluginId || item.id || item.name).includes('subagent-codex'));
        update({ status: 'ready', types, codexReady: !plugins || Boolean(codex?.installed && codex.enabled !== false) });
      } catch (error) {
        update({ status: 'error', error: error?.message || '无法连接工作区' });
      }
    };
    useEffect(() => {
      const reload = () => void load();
      reload();
      window.addEventListener(STAR_HARNESS_CHANGED, reload);
      window.addEventListener(KSXC_CHANGED, reload);
      return () => {
        pending.current?.abort();
        window.removeEventListener(STAR_HARNESS_CHANGED, reload);
        window.removeEventListener(KSXC_CHANGED, reload);
      };
    }, []);

    const types = catalog.ksxcVisible ? [...(catalog.types || []), 'ksxc'] : catalog.types || [];
    const loading = catalog.status === 'loading'
      || (catalog.status === 'ready' && !types.length && catalog.ksxcVisible === undefined);
    const retry = () => load(true);
    const openPlugins = () => window.dispatchEvent(new CustomEvent('agentkit-studio:open-plugin-center'));
    const openModels = () => window.dispatchEvent(new CustomEvent('agentkit-studio:open-settings', { detail: 'models' }));
    function row(type) {
      const name = RUNTIME_LABELS[type];
      const Icon = symbols[type];
      const checking = type === 'harness' && catalog.starReady === undefined;
      const plugins = (type === 'harness' && !catalog.starReady) || (type === 'codex' && !catalog.codexReady);
      const configure = type === 'ksxc' && !catalog.ksxcReady;
      const setup = plugins || configure;
      const detail = configure ? '在模型设置的「提供商」中安装 KSXC 并连接企业账号。' : RUNTIME_DESCRIPTIONS[type];
      const action = plugins ? '打开插件中心' : configure ? '模型设置' : '新建智能体';
      return h('article', { key: type, className: 'ak-runtime-row', 'data-runtime': type, 'aria-label': name },
        h('span', { className: 'ak-runtime-icon', 'aria-hidden': true }, Icon && h(Icon, { size: 21 })),
        h('div', { className: 'ak-runtime-info' },
          h('h2', null, name), h('p', null, detail)),
        agentStatus(h, checking ? ['检查中', 'loading'] : setup ? [configure ? '待配置' : '未启用', 'warn'] : ['可选', 'ok']),
        Button({ variant: 'outline', disabled: checking, onClick: plugins ? openPlugins : configure ? openModels : () => onCreate(type),
          'aria-label': setup ? name + ' · ' + action : '使用 ' + name + ' 新建智能体' }, action));
    }

    return h('section', { className: 'ak-runtime-catalog', 'aria-label': '运行目标',
      onKeyDown: event => {
        if (event.key === 'Escape' && !event.defaultPrevented) {
          event.preventDefault();
          onBack();
        }
      } },
      h('nav', { className: 'ak-runtime-nav', 'aria-label': '返回列表' },
        Button({ variant: 'ghost', autoFocus: true, 'data-studio-no-drag': true, 'aria-label': '返回智能体列表', onClick: onBack },
          agentIcon(h, 'back'), '我的智能体')),
      h('header', null, h('h1', null, '运行目标'), Refresh({ label: '刷新运行目标', disabled: loading, onClick: retry })),
      h('p', null, '为新智能体选择运行时，创建后不可更改。'),
      loading ? h(EmptyState, { icon: agentIcon(h, 'loading'), title: '正在读取运行目标' }) : null,
      catalog.status === 'error' ? h(EmptyState, { icon: '!', title: '运行目标不可用', detail: catalog.error,
        action: Button({ onClick: retry }, '重新读取') }) : null,
      catalog.status === 'ready' && !loading && !types.length ? h(EmptyState, { icon: agentIcon(h, 'information'),
        title: '没有可用运行目标', detail: '当前工作区暂时没有可选的运行时。', action: Button({ onClick: retry }, '重新读取') }) : null,
      catalog.status === 'ready' && types.length ? h('div', { className: 'ak-runtime-list' }, types.map(row)) : null);
  }
  return RuntimeCatalogPage;
}
