import { createFormKit } from '../components/form-kit.mjs';

export function createAgentPodLogs({ ui, hostRemote }) {
  const { createElement: h, useEffect, useState } = ui.React;
  const { Button, Note, Select } = createFormKit(ui);
  return function AgentPodLogs({ agentId, initialInstance = '' }) {
    const [instance, setInstance] = useState(initialInstance);
    const [following, setFollowing] = useState(true);
    const [refresh, setRefresh] = useState(0);
    const [result, setResult] = useState(null);
    const [error, setError] = useState('');
    useEffect(() => {
      const controller = new AbortController();
      let timer;
      async function read() {
        if (!globalThis.document?.hidden) {
          try {
            const value = await hostRemote.runtimeLogs(agentId, instance, controller.signal);
            if (value?.agentId !== agentId || value.instance !== instance || !Array.isArray(value.lines) || !Array.isArray(value.instances)) {
              throw new Error('日志与所选实例不一致');
            }
            if (!controller.signal.aborted) { setResult(value); setError(''); }
          } catch (reason) {
            if (!controller.signal.aborted) { setResult(null); setError(reason?.message || '实例日志暂不可读取'); }
          }
        }
        if (!controller.signal.aborted && following) timer = setTimeout(read, 5000);
      }
      void read();
      return () => { controller.abort(); clearTimeout(timer); };
    }, [agentId, instance, following, refresh]);
    const current = result?.agentId === agentId && result.instance === instance ? result : null;
    const instances = result?.agentId === agentId ? result.instances : [];
    return h('section', { className: 'ak-publication-instance-log', 'aria-label': 'Pod 日志' },
      h('div', { className: 'ak-workbench-row' },
        Select({ 'aria-label': '选择 Pod', value: instance, onChange: event => { setError(''); setInstance(event.target.value); } },
          h('option', { value: '' }, '全部 Pod'), instance && !instances.includes(instance) ? h('option', { value: instance, disabled: true }, instance) : null,
          instances.map(name => h('option', { key: name, value: name }, name))),
        Button({ variant: 'outline', size: 'sm', onClick: () => setFollowing(value => !value) }, following ? '暂停跟随' : '跟随日志'),
        Button({ variant: 'ghost', size: 'sm', onClick: () => setRefresh(value => value + 1) }, '刷新日志')),
      Note(null, following ? '最近 200 行标准输出，每 5 秒刷新。' : '最近 200 行标准输出，已暂停自动刷新。'),
      error ? Note({ role: 'alert', tone: 'warn' }, error) : current?.unavailable ? Note({ role: 'status' }, '所选 Pod 已退出，请选择其他 Pod。')
        : current?.lines.length ? h('pre', { tabIndex: 0, 'aria-label': '实例运行输出' }, current.lines.join('\n'))
          : Note({ role: 'status' }, current ? '当前没有可读取的日志。' : '正在读取实例日志…'));
  };
}
