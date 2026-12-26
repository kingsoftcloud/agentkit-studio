import { ALLOWED_RUNTIME_TYPES as DEFAULT_ALLOWED_RUNTIME_TYPES, RUNTIME_LABELS as DEFAULT_RUNTIME_LABELS } from '../theme.mjs';
import { createHeaderAction } from '../components/header-action.mjs';
import { requestManualAgentCreate } from '../state/agent-create-intent.mjs';
import { operationalId } from '../state/operational-data.mjs';
import { readOverview } from '../state/overview-data.mjs';
import { requestAgentDetail } from '../state/agent-detail-intent.mjs';
import { ksxcUsesCloudAuth } from '../../ksxc-auth-env.mjs';

function agentIdentity(agent) {
  return String(agent?.metadata?.id || agent?.id || '');
}

function formatDate(value) {
  if (!value) return '— —';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '— —' : date.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
}

function formatDuration(value) {
  const duration = Number(value);
  if (!Number.isFinite(duration)) return '— —';
  return duration < 1000 ? `${Math.round(duration)} ms` : `${(duration / 1000).toFixed(1)} s`;
}

function runStatus(value) {
  const status = String(value || 'unknown').toUpperCase();
  if (['SUCCEEDED', 'SUCCESS', 'COMPLETED', 'PASSED'].includes(status)) return ['已完成', 'ok'];
  if (['FAILED', 'ERROR', 'CANCELLED', 'REJECTED'].includes(status)) return ['失败', 'err'];
  if (['RUNNING', 'ACTIVE', 'IN_PROGRESS'].includes(status)) return ['运行中', 'run'];
  if (['PENDING', 'QUEUED', 'WAITING'].includes(status)) return ['等待中', 'warn'];
  if (status === 'INTERRUPTED') return ['已中断', 'warn'];
  return ['状态未知', 'neutral'];
}

function hasUsableModel(settings) {
  if (settings?.nativeModelProviders?.length || !Array.isArray(settings?.modelProfiles)) return true;
  return settings.modelProfiles.some(profile => profile?.enabled !== false && String(profile?.modelName || '').trim());
}

const initial = { status: 'loading', catalogStatus: 'loading', statsStatus: 'loading', tracesStatus: 'loading', schedulesStatus: 'loading',
  agentItems: [], traces: [], schedules: [], issues: [] };

const paths = {
  chat: 'M7 19 3 21l1.4-4.5A9 9 0 1 1 7 19ZM8 10h8m-8 4h5',
  edit: 'M14 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-9M17 3a2.8 2.8 0 0 1 4 4L11 17l-5 1 1-5Z',
  grid: 'M4 4h6v6H4zm10 0h6v6h-6zM4 14h6v6H4zm10 0h6v6h-6z',
  agent: 'm10 3 2.2 6L18 11l-5.8 2L10 19l-2-6-6-2 6-2Zm9 12v6m-3-3h6',
  run: 'M4 10a8 8 0 1 1 .8 6M4 5v5h5m3-3v5l3 2',
  calendar: 'M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2ZM7 3v4m10-4v4M3 10h18M8 15h3',
  cloud: 'M7 18a5 5 0 0 1-.6-10 6.5 6.5 0 0 1 12 2A4 4 0 0 1 18 18H7Z',
  next: 'm9 6 6 6-6 6',
};

export function createOverviewPage({ ui, hostRemote, actions, window = globalThis.window, CustomEvent = globalThis.CustomEvent }) {
  const { React: { createElement: h, useEffect, useState }, EmptyState, StartChecks, buttonStyle,
    ALLOWED_RUNTIME_TYPES = DEFAULT_ALLOWED_RUNTIME_TYPES, RUNTIME_LABELS = DEFAULT_RUNTIME_LABELS } = ui;
  const HeaderAction = createHeaderAction(ui);
  const icon = (name, size = 16) => h('svg', { 'aria-hidden': true, width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
    stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' }, h('path', { d: paths[name] }));
  const openSettings = detail => window.dispatchEvent(new CustomEvent('agentkit-studio:open-settings', { detail }));
  const cloudSettings = () => openSettings('agentkit-cloud-credentials');
  const modelSettings = () => openSettings('models');
  const link = (label, onClick) => h('button', { type: 'button', className: 'studio-overview-link', onClick }, label, icon('next', 14));
  const state = (label, tone) => h('span', { className: 'studio-st', 'data-tone': tone }, label);
  const panel = (title, action, ...children) => h('section', { className: 'studio-overview-panel', 'aria-label': title },
    h('div', { className: 'studio-overview-panel-heading' }, h('h2', null, title), action), ...children);
  const empty = (message, action) => h('div', { className: 'studio-overview-compact-empty' }, message, action);
  const row = (label, value) => h('div', { className: 'studio-overview-health-row' }, h('span', null, label), value);

  function cloudGuide(connection, configured, reload, onNavigate) {
    const { issues = [], catalogStatus } = connection;
    const guide = (title, detail, label, action) => h('div', { role: 'status', className: 'studio-overview-cloud' },
      h('strong', null, icon('cloud', 19), title), h('p', null, detail), link(label, action));
    if (issues.includes('CLOUD_CREDENTIALS_INVALID'))
      return guide('云端凭证验证失败', '请检查访问密钥是否正确或已过期。', '更新云端凭证', cloudSettings);
    if (issues.includes('CLOUD_ACCESS_DENIED'))
      return guide('云端访问受限', '当前账号没有查看权限。可切换账号，或联系管理员授权。', '管理云端凭证', cloudSettings);
    if (issues.some(code => ['CLOUD_CREDENTIALS_MISSING', 'CLOUD_CONFIGURATION_REQUIRED'].includes(code))
      || (configured === false && issues.includes('DEPLOYMENT_SCOPE_UNAVAILABLE')))
      return guide('连接 AgentKit 云端', '配置凭证后，可查看云端智能体和部署记录。本地功能可继续使用。', '配置云端凭证', cloudSettings);
    if (issues.includes('DEPLOYMENT_LINK_AMBIGUOUS'))
      return guide('部分部署尚未关联', '请在智能体详情中确认对应的云端部署。', '查看智能体', () => onNavigate?.('agents'));
    if (catalogStatus === 'error')
      return guide('智能体列表更新失败', '暂时无法获取最新数据，请稍后重试。', '重新加载', reload);
    if (issues.length)
      return guide('部分云端数据暂不可用', '智能体或部署记录可能不完整，请稍后重试。', '重新加载', reload);
    return row('云端凭证', link(configured ? '已配置' : configured === false ? '配置云端凭证' : '查看设置', cloudSettings));
  }

  return function OverviewPage({ onNavigate }) {
    const directServerMode = window.__AGENTKIT_STUDIO__?.controlPlane === 'agentengine-server';
    const [connection, setConnection] = useState(initial);
    const [credential, setCredential] = useState({ status: 'loading' });
    const [bindingAgent, setBindingAgent] = useState('');
    const [attempt, setAttempt] = useState(0);
    const reload = () => setAttempt(value => value + 1);
    useEffect(() => {
      const controller = new AbortController();
      const { signal } = controller;
      void readOverview(hostRemote, signal, patch => setConnection(current => ({ ...current, ...patch })));
      const reset = () => { setConnection(initial); setCredential({ status: 'loading' }); reload(); };
      const events = ['agentkit-studio:connection-reset', 'agentkit-studio:cloud-credential-changed', 'agentkit-studio:model-credential-changed'];
      for (const event of events) window.addEventListener(event, reset);
      Promise.allSettled([hostRemote.modelCredentialStatus(signal), hostRemote.settings(signal)]).then(([model, settings]) => {
        if (signal.aborted) return;
        const config = settings.status === 'fulfilled' ? settings.value : undefined;
        setCredential({ status: model.status === 'fulfilled' ? 'ready' : 'error', configured: model.value?.configured === true,
          modelConfigured: hasUsableModel(config), cloudConfigured: config?.cloudAccountConfigured });
      });
      return () => {
        controller.abort();
        for (const event of events) window.removeEventListener(event, reset);
      };
    }, [attempt]);

    if (connection.status === 'loading') return h(EmptyState, { icon: '·', title: '正在读取工作区…' });
    if (connection.status === 'error') return h(EmptyState, { icon: '!', title: directServerMode ? 'AgentEngine Server 不可达' : 'DSH Host 尚未连接',
      detail: connection.error, action: h('button', { type: 'button', onClick: reload, style: buttonStyle() }, '重新连接') });

    const catalogReady = !['loading', 'error'].includes(connection.catalogStatus);
    const runtimeResult = connection.runtimeCatalog;
    const runtimes = runtimeResult?.source === 'dsh' ? 1 : runtimeResult?.items?.filter(item => ALLOWED_RUNTIME_TYPES.includes(item.runtimeType)).length;
    const runtimeLabel = runtimeResult?.source === 'dsh' ? 'DSH 原生' : runtimes == null ? (connection.runtimeError ? '暂不可用' : '读取中') : `${runtimes} 个可用`;
    const recentAgents = hostRemote.agentWorkbenchList ? connection.agentItems : [...connection.agentItems].sort((a, b) => {
      const updated = item => item?.metadata?.updatedAt || item?.updatedAt || item?.metadata?.createdAt || item?.createdAt || '';
      return String(updated(b)).localeCompare(String(updated(a)));
    }).slice(0, 5);
    const agentNames = new Map(connection.agentItems.map(agent => [agentIdentity(agent), agent?.metadata?.name || agent?.name]));
    const recentTraces = (connection.traces || []).slice(0, 5);
    const upcoming = (connection.schedules || []).filter(task => task?.enabled !== false && task?.nextRunAt)
      .sort((a, b) => String(a.nextRunAt).localeCompare(String(b.nextRunAt))).slice(0, 4);
    const runTotal = connection.traceOverview?.total ?? connection.traceOverview?.totalRuns;
    const successRate = connection.traceOverview?.successRate;
    const onboarding = catalogReady && connection.agents === 0 && !runTotal && !recentTraces.length && !upcoming.length;
    const partial = connection.issues?.length || !catalogReady;
    const bindAgent = async id => {
      if (!id || bindingAgent) return;
      setBindingAgent(id);
      try { await actions?.bindAgent?.(id); } finally { setBindingAgent(''); }
    };

    const create = [
      ['chat', '对话创建', '告诉 AI 你希望它做什么', () => window.dispatchEvent(new CustomEvent('agentkit-studio:open-authoring'))],
      ['edit', '手动配置', '选择模型、运行环境与工具', () => { onNavigate?.('agents'); requestManualAgentCreate(window); }],
      ['grid', '从模板开始', '浏览专家和专家团', () => onNavigate?.('experts')],
    ];
    const creation = onboarding ? h('section', { className: 'studio-overview-onboarding' },
      h('h2', null, '创建你的第一个智能体'),
      h('div', { className: 'studio-start-cards' }, create.map(([key, label, hint, onClick]) =>
        h('button', { key, type: 'button', className: 'studio-start-card', onClick },
          h('span', { 'aria-hidden': true }, icon(key, 20)), h('strong', null, label), h('small', null, hint), icon('next')))))
      : h(HeaderAction, null, h('div', { className: 'studio-overview-actions', role: 'group', 'aria-label': '创建智能体' },
        create.slice().reverse().map(([key, label, , onClick]) => h('button', { key, type: 'button',
          'data-primary': key === 'chat' || undefined, onClick }, icon(key), label))));

    const metrics = [
      [partial ? '已加载智能体' : '智能体', connection.agents ?? '— —'],
      ['可用运行时', runtimes ?? '— —'],
      ['近 24 小时运行', runTotal ?? '— —'],
      ['运行完成率', successRate != null ? `${Math.round(Number(successRate) * 100)}%` : runTotal === 0 ? '暂无' : '— —'],
    ];
    const stats = h('section', { className: 'studio-overview-metrics', 'aria-label': '工作区统计' },
      metrics.map(([label, value], index) => h(index ? 'article' : 'button', index ? { key: label }
        : { key: label, type: 'button', onClick: () => onNavigate?.('agents') },
      h('span', null, label, index === 0 && icon('next', 13)), h('strong', null, String(value)))));

    const modelReady = credential.status === 'ready';
    const modelMissing = modelReady && (!credential.configured || credential.modelConfigured === false);
    const workspace = panel('工作区状态', onNavigate && link('运行工具', () => onNavigate('operations')),
      row('本地服务', state('已连接', 'ok')),
      modelMissing ? h('div', { role: 'status', className: 'studio-overview-health-row' },
        h('span', null, !credential.configured ? '模型凭证未配置' : '还没有可用的模型'), link('配置模型', modelSettings))
        : row('模型配置', modelReady ? state('已配置', 'ok') : credential.status === 'loading' ? '检查中' : link('检查设置', modelSettings)),
      row('运行环境', runtimeLabel),
      (ui.agentPresetsUnavailable || ui.harnessPresentationUnavailable) && h('div', { className: 'studio-overview-native', role: 'status' },
        h('strong', null, '当前使用 DSH 原生会话'),
        h('p', null, ui.agentPresetsUnavailable
          ? '可浏览模板、管理资源。运行专家或自动化任务请使用 Studio 桌面端。'
          : '在 AgentKit Studio 桌面端可查看星源任务时间线。')),
      cloudGuide(connection, credential.cloudConfigured, reload, onNavigate),
      h('details', { className: 'studio-start-checks' }, h('summary', null, '查看启动检查', icon('next', 14)), h(StartChecks)));

    const guide = panel('开始使用', null, h('ol', { className: 'studio-overview-guide-list' }, [
      ['描述需求', '明确智能体的任务和预期结果。'],
      ['配置能力', '选择运行环境，按需添加技能、连接器和知识库。'],
      ['试用与部署', '先在本地验证效果，准备好后再部署到云端。'],
    ].map(([title, detail], index) => h('li', { key: title },
      h('span', { className: 'studio-overview-guide-number' }, index + 1),
      h('div', null, h('strong', null, title), h('p', null, detail))))));

    const agents = panel('最近智能体', link('查看全部', () => onNavigate?.('agents')),
      recentAgents.length ? h('div', { className: 'studio-overview-agent-list' }, recentAgents.map(agent => {
        const metadata = agent?.metadata || agent || {};
        const id = agentIdentity(agent);
        const runtime = agent?.spec?.runtime?.type || agent?.runtime?.type || 'harness';
        const cloudOnly = runtime === 'ksxc' && metadata.local !== false && ksxcUsesCloudAuth(agent.spec?.runtime?.authMode);
        const revision = Number(metadata.revision || 1);
        const built = agent?.builds?.some(build => String(build?.status || '').toUpperCase() === 'SUCCEEDED' && Number(build?.revision || 1) === revision);
        return h('article', { key: id, className: 'studio-overview-agent-row', 'data-overview-agent': id },
          h('button', { type: 'button', className: 'studio-overview-agent-detail', disabled: !id, 'aria-label': `查看 ${metadata.name || id} 的详情`,
            onClick: () => { requestAgentDetail(agent, window); onNavigate?.('agents'); } },
            h('span', { className: 'studio-overview-row-icon' }, icon('agent', 20)),
            h('span', { className: 'studio-overview-row-main' },
              h('strong', null, metadata.name || '未命名智能体'),
              h('span', { className: 'studio-overview-row-meta' }, `${RUNTIME_LABELS[runtime] || runtime} · r${revision} · ${formatDate(metadata.updatedAt || agent?.updatedAt || metadata.createdAt || agent?.createdAt)}`))),
          state(built ? '已构建' : '配置中', built ? 'ok' : 'neutral'),
          !ui.agentPresetsUnavailable && h('button', { type: 'button', className: 'studio-overview-row-action', disabled: !id || cloudOnly || Boolean(bindingAgent),
            title: cloudOnly ? '请在智能体详情中切换到已发布的云端 Agent 对话。' : undefined,
            onClick: () => void bindAgent(id) }, bindingAgent === id ? '绑定中…' : '对话'));
      })) : empty(connection.catalogStatus === 'loading' ? '正在读取智能体…' : !catalogReady ? '暂时无法读取智能体'
        : partial ? '暂时没有可显示的智能体' : '还没有创建智能体', catalogReady && link('浏览模板', () => onNavigate?.('experts'))));

    const runs = panel('最近运行', h('span', { className: 'studio-overview-period' }, '近 24 小时'),
      recentTraces.length ? recentTraces.map((trace, index) => {
        const [statusLabel, tone] = runStatus(trace?.status);
        const agentName = trace?.agentName || agentNames.get(trace?.agentId || trace?.AgentId);
        const title = agentName || trace?.name;
        const fallback = trace?.executionLocation === 'cloud' ? '云端会话' : '本地会话';
        return h('article', { key: operationalId(trace, String(index)), className: 'studio-overview-activity-row' },
          h('span', { className: 'studio-overview-row-icon' }, icon('run', 18)),
          h('div', { className: 'studio-overview-row-main' },
            h('strong', null, title && !/^dsh_[a-f0-9]{64}$/i.test(title) ? title : fallback),
            h('span', { className: 'studio-overview-row-meta' }, `${formatDate(trace?.startedAt || trace?.startTime || trace?.createdAt)} · ${formatDuration(trace?.durationMs)}`)),
          state(statusLabel, tone));
      }) : empty(connection.tracesStatus === 'loading' ? '正在读取运行记录…' : connection.tracesStatus === 'error' ? '运行记录暂时无法读取' : '近 24 小时还没有运行记录'));

    const schedules = panel('本地计划', onNavigate && link('管理本地计划', () => onNavigate('schedules')),
      upcoming.length ? upcoming.map(task => h('article', { key: task.taskId, className: 'studio-overview-activity-row' },
        h('span', { className: 'studio-overview-row-icon' }, icon('calendar', 18)),
        h('div', { className: 'studio-overview-row-main' }, h('strong', null, task.displayName || '未命名计划'),
          h('span', { className: 'studio-overview-row-meta' }, agentNames.get(task?.target?.agentId) || '本地任务')),
        h('time', { className: 'studio-overview-schedule-time', dateTime: task.nextRunAt }, formatDate(task.nextRunAt))))
        : empty(connection.schedulesStatus === 'loading' ? '正在读取本地计划…' : connection.schedulesStatus === 'error' ? '本地计划暂时无法读取' : '暂无待执行任务'));

    return h('div', { className: 'studio-overview' }, creation, !onboarding && stats,
      h('div', { className: 'studio-overview-grid' },
        h('div', { className: 'studio-overview-column' }, onboarding ? guide : agents, !onboarding && runs),
        h('div', { className: 'studio-overview-column' }, workspace, !onboarding && schedules)));
  };
}
