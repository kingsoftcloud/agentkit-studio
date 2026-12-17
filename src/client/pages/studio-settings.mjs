import { readPromptPredictionEnabled, setPromptPredictionEnabled } from '../dsh/prompt-prediction.mjs';

export function createStudioSettingsRows({
  ui: { React: { createElement: h, useEffect, useState, useRef, useSyncExternalStore }, SettingsRow, StudioMark, buttonStyle },
  hostRemote, versions, Switch, icons, presetVisibility, window = globalThis.window,
}) {
  const { STUDIO_VERSION, STUDIO_PLUGIN_VERSION, DSH_VERSION } = versions;
  const desktopUpdates = window?.dshDesktop?.updates;

  function StudioPromptPrediction() {
    const [enabled, setEnabled] = useState(() => readPromptPredictionEnabled(window));
    return h('div', { 'data-studio-settings': true, 'data-studio-settings-row': true, className: 'studio-general-item' },
      h('div', null, h('div', { className: 'agentkit-check-label' }, '下一句提示'),
        h('div', { className: 'agentkit-form-note' }, '上一轮结束且输入框为空时建议下一句话。建议不会写入会话历史。')),
      h(Switch, { label: '下一句提示', checked: enabled, onChange: value => {
        setEnabled(value);
        setPromptPredictionEnabled(window, value);
      } }));
  }

  function StudioPrivacySettings() {
    const bridge = window.dshDesktop.telemetry;
    const [state, setState] = useState(undefined);
    const [busy, setBusy] = useState(false);
    const [preview, setPreview] = useState(null);
    const [error, setError] = useState(false);
    useEffect(() => {
      let active = true;
      bridge.status().then(result => { if (active) setState(result); })
        .catch(() => { if (active) setError(true); });
      return () => { active = false; };
    }, [bridge]);
    const run = async action => {
      setBusy(true);
      setError(false);
      try { await action(); }
      catch { setError(true); }
      finally { setBusy(false); }
    };
    const update = action => run(async () => {
      setPreview(null);
      setState(await action());
    });
    const showPreview = mode => run(async () => {
      setPreview({ mode, body: await bridge.preview(mode) });
    });
    const refresh = () => run(async () => setState(await bridge.status()));
    const action = (label, onClick) => h('button', {
      type: 'button', className: 'studio-privacy-action', disabled: busy, onClick,
    }, label);
    const switchRow = (key, label, detail) => h('div', { key, className: 'studio-privacy-row' },
      h('div', null, h('div', { className: 'agentkit-check-label' }, label),
        h('div', { className: 'agentkit-form-note' }, detail)),
      h(Switch, { checked: state.enabled[key], label, disabled: busy,
        onChange: enabled => void update(() => bridge.set(key, enabled)) }));
    const statusText = () => {
      if (error && state === undefined) return '读取失败';
      if (state === undefined) return '读取中…';
      if (!state) return '不可用';
      if (!state.endpoint) return '接收地址未配置';
      if (!state.available) return '已停用';
      const count = Object.values(state.enabled).filter(Boolean).length;
      return count ? `已开启 ${count} 项` : '未开启';
    };
    const diagnostics = state?.diagnostics;
    const needsDesktopUpdate = state?.noticePending && typeof bridge.notice === 'function';
    return h('details', { 'data-studio-settings': true, 'data-studio-privacy': true, className: 'studio-privacy' },
      h('summary', { className: 'studio-privacy-summary' }, h('span', null, '隐私与数据'),
        h('span', { className: 'studio-privacy-state' }, statusText())),
      h('div', { className: 'studio-privacy-body' },
        state === null ? h('p', { className: 'agentkit-form-note' }, '此版本无法使用遥测服务。') : null,
        state && !state.endpoint ? h('p', { className: 'agentkit-form-note' }, '当前安装包未配置接收地址。') : null,
        state?.endpoint && !state.available ? h('p', { className: 'agentkit-form-note' }, '当前桌面配置已停用上报。') : null,
        state ? h('details', { className: 'studio-privacy-details', open: state.noticePending || undefined },
          h('summary', { className: 'studio-privacy-summary' }, '数据与隐私说明'),
          h('p', { className: 'agentkit-form-note' }, '可随时开启或关闭各项统计。上报使用随机安装标识，凭证、会话内容和完整日志保留在本机。'),
          state.endpoint ? h('p', { className: 'agentkit-form-note' }, `接收方 ${state.endpoint}`) : null,
          state.endpoint && !state.selfHosted ? h('p', { className: 'agentkit-form-note' },
            '官方接收方保留事件 90 天。如需删除已上报的数据，可通过私密支持渠道提供「上报详情」中的安装标识。') : null) : null,
        needsDesktopUpdate ? h('p', { className: 'agentkit-form-note' }, '请更新桌面应用后在这里更改统计设置。') : null,
        state?.available && !needsDesktopUpdate ? [
          switchRow('basic', '基础运营统计', '打开次数、版本、启动和更新结果。'),
          switchRow('crash', '崩溃统计', '故障来源、阶段和错误类别。'),
          switchRow('run', '本地 Run 统计', '运行结果、时长和用量计数。'),
        ] : null,
        state ? h('details', { className: 'studio-privacy-details' },
          h('summary', { className: 'studio-privacy-summary' }, '上报详情'),
          state.installId ? h('p', { className: 'agentkit-form-note' }, `安装标识 ${state.installId}`) : null,
          diagnostics ? h('p', { className: 'agentkit-form-note' },
            `待发送 ${state.queued} · 发送失败 ${diagnostics.send_failed} · 队列丢弃 ${diagnostics.queue_drop} · 服务端拒收 ${diagnostics.rejected} · 存储错误 ${diagnostics.storage} · 发送器错误 ${diagnostics.export}`) : null,
          h('div', { className: 'studio-privacy-actions' },
            state.available ? action('查看待发送数据', () => void showPreview('queued')) : null,
            action('查看固定样例', () => void showPreview('example')),
            diagnostics ? action('刷新诊断', refresh) : null),
          preview ? h('div', { className: 'studio-privacy-preview', role: 'region',
            'aria-label': preview.mode === 'example' ? '本地固定样例' : '当前待发送数据' },
            h('pre', { tabIndex: 0 }, preview.body || '当前没有待发送数据。')) : null,
          state.available || state.installId ? h('div', { className: 'studio-privacy-actions studio-privacy-management' },
            action('停止所有遥测', () => void update(() => bridge.stop(false))),
            action('清除本地遥测数据', () => void update(() => bridge.stop(true)))) : null) : null,
        error ? h('div', { className: 'studio-privacy-row' },
          h('p', { role: 'status', className: 'agentkit-form-note' }, '无法读取或保存遥测设置。'),
          action('重试读取', refresh)) : null));
  }

  function StudioUpdate() {
    const [desktopUpdate, setDesktopUpdate] = useState({ phase: 'idle' });
    const updateLifetime = useRef({ active: false, revision: 0, opening: false });
    useEffect(() => {
      const bridge = desktopUpdates;
      if (!bridge) return undefined;
      const lifetime = updateLifetime.current;
      lifetime.active = true;
      const revision = lifetime.revision;
      const unsubscribe = bridge.subscribe(state => {
        lifetime.revision += 1;
        if (lifetime.active && state) setDesktopUpdate(state);
      });
      bridge.status().then(state => {
        if (lifetime.active && revision === lifetime.revision && state) setDesktopUpdate(state);
      }).catch(() => undefined);
      return () => { lifetime.active = false; lifetime.revision += 1; unsubscribe?.(); };
    }, [desktopUpdates]);
    const checkDesktopUpdate = async () => {
      const bridge = desktopUpdates;
      const lifetime = updateLifetime.current;
      if (!bridge || lifetime.opening || ['checking', 'downloading', 'verifying', 'installing'].includes(desktopUpdate.phase)) return;
      lifetime.opening = true;
      lifetime.revision += 1;
      setDesktopUpdate(current => ({ ...current, phase: 'checking' }));
      try {
        await bridge.open();
        const revision = lifetime.revision;
        const state = await bridge.status();
        if (lifetime.active && revision === lifetime.revision && state) setDesktopUpdate(state);
      } catch {
        if (lifetime.active) setDesktopUpdate({ phase: 'error', failure: 'check' });
      } finally { lifetime.opening = false; }
    };
    const updateButtonLabel = desktopUpdate.phase === 'checking' ? '检查中…'
      : desktopUpdate.phase === 'available' ? `发现 ${desktopUpdate.version || '新版本'}`
        : desktopUpdate.phase === 'ready' ? `安装 ${desktopUpdate.version || '新版本'}`
          : desktopUpdate.phase === 'error' ? '重试检查更新' : '检查更新';
    return h('div', { className: 'studio-update' },
      desktopUpdates && h('button', { type: 'button', onClick: checkDesktopUpdate,
        disabled: ['checking', 'downloading', 'verifying', 'installing'].includes(desktopUpdate.phase),
        style: buttonStyle() }, updateButtonLabel),
      desktopUpdate.phase === 'error' && h('div', { role: 'status', className: 'agentkit-form-note' }, '更新检查失败，可重试。'));
  }

  // Keep the Host's preset registration, editor, and session defaults intact.
  function usePresetsVisible() {
    return useSyncExternalStore(presetVisibility.subscribe, presetVisibility.getSnapshot) === true;
  }
  function StudioPresetIcon({ size, active }) {
    return usePresetsVisible() || active ? h(icons.IconAgentPresetOutlineMedium, { size })
      : h('span', { 'data-studio-hidden-preset': true });
  }
  function PresetPreference() {
    return h('div', { 'data-studio-settings-row': true },
      h('div', null, h('div', { className: 'agentkit-check-label' }, '显示 Agent 预设'),
        h('p', { className: 'agentkit-form-note' }, '在设置侧栏管理预设。隐藏入口不会更改现有会话或默认模式。')),
      h(Switch, { label: '显示 Agent 预设', checked: usePresetsVisible(), onChange: presetVisibility.set }));
  }

  function StudioAbout({ studioPresets }) {
    const [host, setHost] = useState(null);
    useEffect(() => {
      let active = true;
      hostRemote.settings().then(() => { if (active) setHost({ value: '已连接' }); })
        .catch(error => { if (active) setHost({ value: '连接失败', detail: error?.message || 'Studio Host 不可达' }); });
      return () => { active = false; };
    }, []);
    return h('section', { 'data-studio-settings': true, className: 'studio-about', 'aria-label': '关于 AgentKit Studio' },
      h('header', null, h(StudioMark, { size: 44, title: '' }),
        h('div', null, h('h2', null, 'AgentKit Studio'), h('span', null, STUDIO_VERSION)),
        desktopUpdates && h(StudioUpdate)),
      h('section', { className: 'studio-version-details' },
        h('h3', null, '组件与连接信息'),
        h('div', { className: 'studio-settings-panel' },
          h(SettingsRow, { label: 'Studio 插件版本', value: STUDIO_PLUGIN_VERSION }),
          h(SettingsRow, { label: 'DSH 宿主兼容版本', value: DSH_VERSION }),
          h(SettingsRow, { label: 'Studio Host', value: host?.value || '检查中…', detail: host?.detail,
            tone: host?.value === '已连接' ? 'success' : 'neutral' }))),
      studioPresets && h('details', { className: 'studio-settings-panel studio-advanced' },
        h('summary', { className: 'studio-privacy-summary' }, '高级设置'), h(PresetPreference)));
  }
  return { StudioPromptPrediction, StudioPrivacySettings, StudioAbout, StudioPresetIcon, StudioUpdate };
}
