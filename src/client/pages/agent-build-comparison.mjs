import { createFormKit } from '../components/form-kit.mjs';

const fields = [
  ['name', '名称'], ['description', '描述'], ['runtime', '运行时'],
  ['systemPrompt', '系统提示词'], ['taskPrompt', '任务提示词'], ['models', '模型'],
  ['mcpServers', 'MCP 服务'], ['skills', '技能'], ['tools', '工具'],
  ['resources', '云端资源'], ['memoryEnabled', '跨会话记忆'],
];
const label = build => `r${build.revision} · ${build.id}`;
const content = value => typeof value === 'string' ? value : JSON.stringify(value, null, 2);
const grid = { display: 'grid', gap: '12px', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 260px), 1fr))' };

export function createAgentBuildComparison({ ui, hostRemote }) {
  const { React: { createElement: h, useEffect, useState, Fragment }, ResourceDialog } = ui;
  const { Button, Field, Note, Select } = createFormKit(ui);

  return function AgentBuildComparison({ agent, selectedBuildId }) {
    const agentId = agent?.metadata?.id;
    const builds = (Array.isArray(agent?.builds) ? agent.builds : []).filter(build => String(build?.status || '').toUpperCase() === 'SUCCEEDED'
      && typeof build.id === 'string' && build.id && Number.isSafeInteger(build.revision) && build.revision > 0
      && (!build.agentId || build.agentId === agentId));
    const owner = JSON.stringify([agentId, selectedBuildId]);
    const [selection, setSelection] = useState(null);
    const [result, setResult] = useState(null);
    const open = selection?.owner === owner;
    const from = open && builds.find(build => build.id === selection.from);
    const to = open && builds.find(build => build.id === selection.to);
    const requestKey = from && to && from.id !== to.id ? JSON.stringify([owner, from.id, from.revision, to.id, to.revision]) : '';

    useEffect(() => {
      if (!requestKey) return;
      const controller = new AbortController();
      const read = async build => {
        const value = await hostRemote.buildDefinition(agentId, build.id, controller.signal);
        if (value?.agentId !== agentId || value.buildId !== build.id || value.revision !== build.revision
          || !value.definition || typeof value.definition !== 'object' || Array.isArray(value.definition)) {
          throw new Error('冻结定义与所选构建不一致。');
        }
        return value.definition;
      };
      setResult(null);
      Promise.all([read(from), read(to)]).then(([before, after]) => {
        if (!controller.signal.aborted) setResult({ requestKey, changes: fields.filter(([key]) => JSON.stringify(before[key]) !== JSON.stringify(after[key]))
          .map(([key, title]) => ({ title, before: before[key], after: after[key] })) });
      }, error => {
        if (!controller.signal.aborted) setResult({ requestKey, error: error?.message || '冻结定义暂不可读取。' });
      });
      return () => controller.abort();
    }, [requestKey]);

    if (!agentId || new Set(builds.map(build => build.id)).size < 2) return null;
    const openDialog = () => {
      const initialTo = selectedBuildId ? builds.find(build => build.id === selectedBuildId) : builds[0];
      setResult(null);
      setSelection({ owner, from: builds.find(build => build.id !== initialTo?.id)?.id, to: initialTo?.id });
    };
    const closeDialog = () => { setSelection(null); setResult(null); };
    const picker = (side, title, build, opposite) => Field({ label: title }, Select({
      'aria-label': title, value: build?.id || '', onChange: event => { setResult(null); setSelection({ ...selection, [side]: event.target.value }); },
    }, h('option', { value: '', disabled: true }, '选择构建'), builds.map(item => h('option', { key: item.id, value: item.id, disabled: item.id === opposite?.id }, label(item)))));
    const visible = result?.requestKey === requestKey ? result : null;
    return h(Fragment, null, Button({ variant: 'outline', size: 'sm', onClick: openDialog }, '对比构建定义'),
      open ? h(ResourceDialog, { title: '对比构建定义', wide: true, onClose: closeDialog },
        h('div', { style: grid }, picker('from', '基准构建', from, to), picker('to', '目标构建', to, from)),
        !requestKey ? Note(null, '请选择同一 Agent 的两个不同构建。') : null,
        requestKey && !visible ? Note({ role: 'status' }, '正在读取冻结定义…') : null,
        visible?.error ? Note({ role: 'alert', tone: 'danger' }, visible.error) : null,
        visible?.changes?.length === 0 ? Note({ role: 'status' }, '所选构建的可对比定义一致。') : null,
        visible?.changes?.map(change => h('section', { className: 'af-section', key: change.title },
          h('h3', { className: 'af-section-title' }, change.title),
          h('div', { style: grid }, [['基准', change.before], ['目标', change.after]].map(([side, value]) => h('div', { key: side },
            h('h4', null, side), h('pre', { style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, content(value) ?? '未记录'))))))) : null);
  };
}
