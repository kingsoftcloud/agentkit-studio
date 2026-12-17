import { createFormKit } from '../components/form-kit.mjs';
import { createAgentTableControls } from '../components/agent-table.mjs';
import { createLogOutput } from '../components/log-output.mjs';
import { publicErrorMessage } from '../../diagnostic-text.mjs';
import { operationalDate } from '../state/operational-data.mjs';

export function createAgentPodLogs({ ui, hostRemote }) {
  const { createElement: h, useEffect, useState } = ui.React;
  const { Button, Note, Select } = createFormKit(ui);
  const { Search } = createAgentTableControls(ui);
  const LogOutput = createLogOutput(ui);
  return function AgentPodLogs({ agentId, initialInstance = '', release, onClose }) {
    const [instance, setInstance] = useState(initialInstance);
    const [following, setFollowing] = useState(!release);
    const [refresh, setRefresh] = useState(0);
    const [query, setQuery] = useState('');
    const [days, setDays] = useState(1);
    const [custom, setCustom] = useState(null);
    const [invalidRange, setInvalidRange] = useState(false);
    const [result, setResult] = useState(null);
    const [error, setError] = useState('');
    const live = following && days !== 0;
    useEffect(() => {
      if (!release && !days && !custom) return;
      const controller = new AbortController();
      let timer;
      async function read() {
        if (!globalThis.document?.hidden) {
          try {
            const now = Date.now();
            const range = release ? undefined : days ? { startTime: now - days * 86400000, endTime: now } : custom;
            const value = await hostRemote.runtimeLogs(agentId, instance, controller.signal, release, range);
            if (value?.agentId !== agentId || value.instance !== instance || !Array.isArray(value.lines)
              || !value.lines.every(line => typeof line === 'string') || !Array.isArray(value.instances)) {
              throw new Error('日志与所选实例不一致');
            }
            if (range && !value.unavailable && (value.range?.startTime !== range.startTime || value.range.endTime !== range.endTime)) {
              throw new Error('无法核对日志时间范围，请更新 Studio 后重试。');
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
        if (!controller.signal.aborted && live) timer = setTimeout(read, 5000);
      }
      void read();
      return () => { controller.abort(); clearTimeout(timer); };
    }, [agentId, instance, live, refresh, release, days, custom]);
    const current = result?.agentId === agentId && result.instance === instance ? result : null;
    const instances = result?.agentId === agentId ? result.instances : [];
    const needsRange = !release && !days && !custom;
    function chooseDays(value) {
      if (value === days) return;
      setDays(value); setCustom(null); setInvalidRange(false); setResult(null); setError('');
    }
    function applyRange(event) {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      const startTime = Date.parse(fields.get('from')), endTime = Date.parse(fields.get('to'));
      if (!(startTime > 0 && endTime > startTime)) { setInvalidRange(true); return; }
      setInvalidRange(false); setError(''); setResult(null); setCustom({ startTime, endTime });
    }
    return h('section', { className: 'ak-publication-instance-log', 'aria-label': release ? '发布日志' : 'Pod 日志' },
      h('div', { className: 'ak-workbench-row ak-log-toolbar' },
        release ? h('strong', null, release.stepCode || '全部步骤')
          : h('div', { className: 'ak-log-ranges', role: 'group', 'aria-label': '日志时间范围' },
            [[1, '近24小时'], [7, '近7天'], [30, '近30天'], [0, '自定义']].map(([value, label]) =>
              h('button', { key: value, type: 'button', 'aria-pressed': days === value, onClick: () => chooseDays(value) }, label))),
        Search({ label: '搜索当前日志', placeholder: '请输入日志关键词', value: query, onChange: event => setQuery(event.target.value),
          refreshLabel: '刷新日志', busy: needsRange, onRefresh: () => setRefresh(value => value + 1) })),
      !release && !days && h('form', { className: 'ak-workbench-row ak-log-custom', onSubmit: applyRange, onChange: () => {
        setInvalidRange(false); setCustom(null); setError(''); setResult(null);
      } },
        h('input', { type: 'datetime-local', required: true, name: 'from', className: 'af-input', 'aria-label': '开始时间' }),
        '至', h('input', { type: 'datetime-local', required: true, name: 'to', className: 'af-input', 'aria-label': '结束时间' }),
        Button({ type: 'submit', variant: 'outline', size: 'sm' }, '查询'),
        invalidRange && Note({ role: 'alert', tone: 'warn' }, '结束时间需晚于开始时间。')),
      h('div', { className: 'ak-workbench-row ak-log-context' },
        !release &&
        Select({ 'aria-label': '选择 Pod', value: instance, onChange: event => { setError(''); setInstance(event.target.value); } },
          h('option', { value: '' }, '全部 Pod'), instance && !instances.includes(instance) ? h('option', { value: instance, disabled: true }, instance) : null,
          instances.map(name => h('option', { key: name, value: name }, name))),
        !release && days > 0 && Button({ variant: 'outline', size: 'sm', onClick: () => setFollowing(value => !value) }, following ? '暂停跟随' : '跟随日志'),
        release && h('span', null, release.startTime ? operationalDate(release.startTime) + ' 至 ' + (release.endTime ? operationalDate(release.endTime) : '现在') : '未提供开始时间'),
        h('span', null, '仅搜索最近 200 行标准输出' + (live ? ' · 每 5 秒刷新' : ''))),
      needsRange ? Note({ role: 'status' }, '选择开始和结束时间后查询。')
        : error ? Note({ role: 'alert', tone: 'warn' }, error) : current?.unavailable ? Note({ role: 'status' }, '所选 Pod 已退出，请选择其他 Pod。')
          : current?.lines.length ? h(LogOutput, { lines: current.lines, query })
            : Note({ role: 'status' }, current ? (release ? '未找到符合筛选条件的日志。' : '当前没有可读取的日志。') : '正在读取实例日志…'),
      onClose && h('div', { className: 'ak-log-footer' }, Button({ variant: 'outline', onClick: onClose }, '关闭')));
  };
}
