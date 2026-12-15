import { createFormKit } from '../components/form-kit.mjs';
import { publicErrorMessage } from '../../diagnostic-text.mjs';
import { operationalDate } from '../state/operational-data.mjs';

export function createAgentPodLogs({ ui, hostRemote }) {
  const { createElement: h, useEffect, useState } = ui.React;
  const { Button, Note, Select } = createFormKit(ui);
  return function AgentPodLogs({ agentId, initialInstance = '', release }) {
    const [instance, setInstance] = useState(initialInstance);
    const [following, setFollowing] = useState(!release);
    const [refresh, setRefresh] = useState(0);
    const [result, setResult] = useState(null);
    const [error, setError] = useState('');
    useEffect(() => {
      const controller = new AbortController();
      let timer;
      async function read() {
        if (!globalThis.document?.hidden) {
          try {
            const value = await hostRemote.runtimeLogs(agentId, instance, controller.signal, release);
            if (value?.agentId !== agentId || value.instance !== instance || !Array.isArray(value.lines) || !Array.isArray(value.instances)) {
              throw new Error('日志与所选实例不一致');
            }
            if (release && (!value.release || value.release.stepCode !== release.stepCode
              || value.release.startTime !== release.startTime || (release.endTime && value.release.endTime !== release.endTime))) {
              throw new Error('无法核对发布日志的筛选范围，请更新 Studio 后重试。');
            }
            if (!controller.signal.aborted) { setResult(value); setError(''); }
          } catch (reason) {
            if (!controller.signal.aborted) { setResult(null); setError(publicErrorMessage(reason, '实例日志暂不可读取')); }
          }
        }
        if (!controller.signal.aborted && following) timer = setTimeout(read, 5000);
      }
      void read();
      return () => { controller.abort(); clearTimeout(timer); };
    }, [agentId, instance, following, refresh, release]);
    const current = result?.agentId === agentId && result.instance === instance ? result : null;
    const instances = result?.agentId === agentId ? result.instances : [];
    return h('section', { className: 'ak-publication-instance-log', 'aria-label': release ? '发布日志' : 'Pod 日志' },
      h('div', { className: 'ak-workbench-row' },
        release ? h('strong', null, release.stepCode || '全部步骤') :
        Select({ 'aria-label': '选择 Pod', value: instance, onChange: event => { setError(''); setInstance(event.target.value); } },
          h('option', { value: '' }, '全部 Pod'), instance && !instances.includes(instance) ? h('option', { value: instance, disabled: true }, instance) : null,
          instances.map(name => h('option', { key: name, value: name }, name))),
        !release && Button({ variant: 'outline', size: 'sm', onClick: () => setFollowing(value => !value) }, following ? '暂停跟随' : '跟随日志'),
        Button({ variant: 'ghost', size: 'sm', onClick: () => setRefresh(value => value + 1) }, '刷新日志')),
      Note(null, release ? [release.startTime ? operationalDate(release.startTime) + ' 至 ' + (release.endTime ? operationalDate(release.endTime) : '现在') : '未提供开始时间',
        '最多显示最近 200 行匹配的标准输出。'].join(' · ') : following ? '最近 200 行标准输出，每 5 秒刷新。' : '最近 200 行标准输出，已暂停自动刷新。'),
      error ? Note({ role: 'alert', tone: 'warn' }, error) : current?.unavailable ? Note({ role: 'status' }, '所选 Pod 已退出，请选择其他 Pod。')
        : current?.lines.length ? h('pre', { tabIndex: 0, 'aria-label': '实例运行输出' }, current.lines.join('\n'))
          : Note({ role: 'status' }, current ? (release ? '未找到符合筛选条件的日志。' : '当前没有可读取的日志。') : '正在读取实例日志…'));
  };
}
