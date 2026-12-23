import { agentFromSessionPreset } from '../state/conversation-agent.mjs';
import { locationIcon, sessionLocation } from './session-location.mjs';
import { RUNTIME_LABELS as DEFAULT_RUNTIME_LABELS } from '../theme.mjs';
import { isStudioPreset, restoreOrdinaryModel, scopeSessionModels } from './agent-model-scope.mjs';
import { selectSessionModel } from './session-entry.mjs';
import { createRunFailureDetails } from '../components/run-failure-details.mjs';

export function createWelcomeHeading({ React, window, readConversationAgentName }) {
  return function WelcomeHeading({ sessionId, t }) {
    const [name, setName] = React.useState(() => readConversationAgentName(sessionId));
    React.useEffect(() => {
      const changed = ({ detail }) => {
        if (detail?.sessionId === sessionId) setName(detail.name || '');
      };
      window.addEventListener('agentkit-studio:conversation-context-change', changed);
      setName(readConversationAgentName(sessionId));
      return () => window.removeEventListener('agentkit-studio:conversation-context-change', changed);
    }, [sessionId]);
    const label = name || '星源AgentKit';
    return React.createElement('h1', { className: 'ak-welcome-heading' },
      React.createElement('span', null, t('hero.taskPrefix')), ' ',
      React.createElement('span', { className: 'ak-welcome-name', title: label }, label), ' ',
      React.createElement('span', null, t('hero.taskSuffix')));
  };
}

const agentName = agent => agent?.metadata?.name || agent?.name;

export function createAgentSelector({
  ui: { React: { createElement: h, useEffect, useLayoutEffect, useRef, useState }, IconChevronDownOutlineRegular, IconPlusOutlineRegular, IconCloseOutlineRegular, Menu, RUNTIME_LABELS = DEFAULT_RUNTIME_LABELS },
  hostRemote, authoring, readConversationAgent, writeConversationAgent
}) {
  const FailureDetails = createRunFailureDetails({ React: { createElement: h, useState } });
  function AgentContextSelector({ sessionId, session, studioRemote, inputActions, directory, onPresetAdmitted } = {}) {
    const ordinaryModel = useRef(null);
    const [agents, setAgents] = useState([]);
    const [selected, setSelected] = useState(() => readConversationAgent(sessionId));
    const [busy, setBusy] = useState(false);
    const [open, setOpen] = useState(false);
    const [search, setSearch] = useState('');
    const [loading, setLoading] = useState(true);
    const [notice, setNotice] = useState('');
    const [bindingFailure, setBindingFailure] = useState(null);
    const presetId = session?.projectionValues?.agentPreset;
    const started = Boolean(session && session.blank === false);
    const resourceBound = agent => {
      const bindings = agent?.spec?.bindings || agent?.bindings || {};
      return ['tools', 'mcpServers', 'skills', 'plugins'].some(key => Array.isArray(bindings[key]) ? bindings[key].length > 0 : Boolean(bindings[key]));
    };
    const setAgentPermission = async targetSessionId => {
      try {
        const result = await studioRemote?.commands?.execute?.(targetSessionId, '/permission workspace-write', []);
        if (result && result.ok === false) console.warn('[agentkit-studio] Agent permission default was not applied:', result.error?.message || result.error);
      } catch (error) {
        // Older DSH profiles may not expose the permission command. The
        // Agent binding remains valid because runtime context is already
        // disabled in the Studio persona configuration.
        console.warn('[agentkit-studio] Agent permission default unavailable:', error?.message || error);
      }
    };

    useEffect(() => {
      let alive = true;
      const selectedAgent = readConversationAgent(sessionId);
      setSelected(selectedAgent);
      setNotice('');
      setBindingFailure(null);
      setOpen(false);
      setLoading(true);
      (async () => {
        const first = await hostRemote.agents({ source: 'all', includeAvatars: false, pageSize: 100 });
        const items = [...(first?.items || [])];
        for (let page = 2; alive && items.length < Number(first?.total || 0); page += 1) {
          const next = await hostRemote.agents({ source: 'all', includeAvatars: false, pageSize: 100, page });
          if (!next?.items?.length) break;
          items.push(...next.items);
        }
        return { items };
      })().then(result => {
        if (!alive) return;
        const items = Array.isArray(result?.items) ? result.items : [];
        setAgents(items);
        if (typeof presetId === 'string') {
          const actualAgent = agentFromSessionPreset(presetId, items);
          setSelected(actualAgent);
          const record = items.find(agent => (agent?.metadata?.id || agent?.id) === actualAgent);
          writeConversationAgent(actualAgent, sessionId, agentName(record));
        }
      }).catch(error => { if (alive) setNotice(error?.message || 'Agent 目录暂不可读取'); }).finally(() => { if (alive) setLoading(false); });
      return () => { alive = false; };
    }, [sessionId, presetId]);

    const select = async value => {
      value = value || null;
      setOpen(false);
      setNotice('');
      setBindingFailure(null);
      if (!value) {
        if (started || !sessionId || typeof studioRemote?.agentPresets?.select !== 'function') {
          setSelected(null);
          writeConversationAgent(null, sessionId);
          if (started) setNotice('会话已开始，Agent 不能中途切换');
          return;
        }
        setBusy(true);
        try {
          // DSH's public registry has no "unbind" operation. Selecting its
          // published default preset is the official way to restore the
          // native DSH composition before the first turn.
          const roster = await studioRemote.agentPresets.list?.();
          const presets = roster?.value?.presets || roster?.presets || [];
          const fallback = presets.find(preset => preset?.isDefault)?.id || 'standard';
          const restored = await studioRemote.agentPresets.select(sessionId, fallback);
          if (restored === undefined || restored === null
            || (typeof restored === 'object' && restored.ok === false)) {
            throw new Error(restored?.error?.message || 'DSH 默认 preset 恢复失败');
          }
          setSelected(null);
          writeConversationAgent(null, sessionId);
          if (directory) await restoreOrdinaryModel(studioRemote, sessionId, ordinaryModel.current);
          setNotice('已恢复 DSH 原生会话');
        } catch (error) {
          setNotice(error?.message || 'DSH 默认会话恢复失败');
        } finally {
          setBusy(false);
        }
        return;
      }
      if (started) {
        setNotice('会话已开始，Agent 不能中途切换');
        return;
      }
      if (!sessionId) {
        setNotice('请先打开一个空白会话再绑定 Agent');
        return;
      }
      const selectedRecord = agents.find(agent => (agent?.metadata?.id || agent?.id) === value);
      if (typeof studioRemote?.agentPresets?.select !== 'function') {
        // Never present a localStorage value as a successful binding when
        // the official DSH Remote is absent. The profile must mount the
        // public agent-preset service, otherwise the choice has no effect.
        setNotice('DSH Agent preset 服务未启用，当前选择未生效');
        return;
      }
      setBusy(true);
      try {
        if (!isStudioPreset(presetId)) ordinaryModel.current = directory?.store.getSnapshot().current;
        const admission = await hostRemote.ensureDshPreset(value, '', undefined, session?.cwd ?? null);
        const selectedPreset = await studioRemote.agentPresets.select(sessionId, admission.presetId);
        // The public DSH Remote returns {ok,value}; direct registry
        // adapters return the selected preset id. Accept both contracts.
        if (selectedPreset === undefined || selectedPreset === null
          || (typeof selectedPreset === 'object' && selectedPreset.ok === false)) {
          const refusal = new Error(selectedPreset?.error?.message || 'DSH 拒绝绑定该 Agent');
          refusal.code = selectedPreset?.error?.code || 'DSH_PRESET_SELECT_FAILED';
          refusal.details = selectedPreset?.error?.details;
          throw refusal;
        }
        onPresetAdmitted?.(sessionId, admission);
        if (admission.modelSelection) {
          const selectedModel = await selectSessionModel(studioRemote, { sessionId, ...admission.modelSelection, saveDefault: false });
          if (!selectedModel?.ok) throw new Error(selectedModel?.error?.message || 'Agent 绑定的模型不可用');
        }
        await setAgentPermission(sessionId);
        setSelected(admission.agentId || value);
        writeConversationAgent(admission.agentId || value, sessionId, agentName(selectedRecord));
        setNotice(resourceBound(selectedRecord) ? '已绑定原生会话适配器' : '已绑定当前会话');
      } catch (error) {
        setNotice(error?.message || 'Agent 尚未具备可用的 DSH provider');
        setBindingFailure(error?.details);
      } finally {
        setBusy(false);
      }
    };
    const selectedAgent = agents.find(agent => (agent?.metadata?.id || agent?.id) === selected);
    const query = search.trim().toLowerCase();
    const items = agents.filter(agent => [agent.metadata?.name, agent.metadata?.id, agent.name, agent.id]
      .some(value => typeof value === 'string' && value.toLowerCase().includes(query))).map(agent => {
      const id = agent.metadata?.id || agent.id;
      const label = agentName(agent) || id;
      const cloud = agent.metadata?.local === false || agent.deployment;
      return {
        id, disabled: agent.deployment?.available === false,
        label: h('span', { className: 'ak-agent-choice', title: label + (cloud ? ' · 云端' : ' · 本地') },
          locationIcon(h, cloud ? 'cloud' : 'local'), h('span', null, label)),
      };
    });
    const name = agentName(selectedAgent) || (selected ? '已绑定 Agent' : '星源');
    const runtime = selectedAgent?.spec?.runtime?.type;
    return h('div', { className: 'ak-welcome-agent' },
      h(Menu, {
        open: open && !busy && !started,
        portal: true, listClassName: 'studio-agent-picker', maxVisibleRows: 7,
        search: { label: '搜索 Agent', clearLabel: search ? '清空搜索' : undefined, value: search, onChange: setSearch, skipAutoFocusOnTouch: true,
          emptyMessage: loading ? '正在加载…' : query ? '没有匹配的 Agent' : '暂无可选 Agent' },
        items, selectedId: selected || undefined,
        footer: [{ id: 'create', icon: h(IconPlusOutlineRegular, { size: 14 }), label: '创建 Agent', disabled: !inputActions }],
        onSelect: id => {
          if (id !== 'create') return select(id);
          setOpen(false);
          authoring.request();
        },
        onClose: () => setOpen(false),
        anchor: h('button', {
          type: 'button', className: 'studio-agent-trigger', 'data-studio-session-id': sessionId, 'aria-label': '选择当前会话智能体',
          'aria-haspopup': 'menu', 'aria-expanded': open, disabled: busy || started,
          title: started ? '会话已开始，Agent 已锁定' : runtime ? name + ' · ' + (RUNTIME_LABELS[runtime] || runtime) : name,
          onClick: () => { setSearch(''); setOpen(current => !current); },
        }, h('span', null, busy ? '正在绑定…' : name),
        !started && !busy ? locationIcon(h, sessionLocation(presetId)) : null,
        h(IconChevronDownOutlineRegular, { size: 12 })),
      }),
      selected && !started ? h('button', {
        type: 'button', className: 'ak-agent-clear', 'aria-label': '取消绑定智能体', title: '取消绑定，切回星源',
        disabled: busy, onClick: () => select(null),
      }, h(IconCloseOutlineRegular, { size: 12 })) : null,
      notice && !notice.startsWith('已') ? h('div', { className: 'ak-welcome-agent-notice', role: 'status' },
        notice, bindingFailure ? h(FailureDetails, bindingFailure) : null) : null);
  }
  return function WelcomeAgentPicker(props) {
    const session = props.useSessions(state => state?.byId?.[props.sessionId]);
    const preset = session?.projectionValues?.agentPreset;
    const directory = session && props.modelDirectories?.directoryFor(props.sessionId);
    useLayoutEffect(() => scopeSessionModels(directory, hostRemote, preset, session?.cwd), [directory, preset, session?.cwd]);
    return session?.blank === true ? h(AgentContextSelector, { ...props, session, directory, key: props.sessionId }) : null;
  };
}
