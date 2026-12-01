import { createFormKit } from '../components/form-kit.mjs';
import { deliveryDate } from '../state/deployment.mjs';

const statuses = {
  pending: '等待核对', passed: '通过', failed: '未通过', unconfirmed: '结果待核对',
};

export function createDeploymentVerificationPanel({ ui, hostRemote }) {
  const { React: { createElement: h, useEffect, useRef, useState }, ResourceDialog } = ui;
  const { Button, Field, Note, Summary, TextArea } = createFormKit(ui);

  return function DeploymentVerificationPanel({ record, cloudAgentId = record?.cloudAgentId, disabled }) {
    const [open, setOpen] = useState(false);
    const [input, setInput] = useState('');
    const [expected, setExpected] = useState('');
    const [items, setItems] = useState([]);
    const [loading, setLoading] = useState(false);
    const [running, setRunning] = useState(false);
    const [error, setError] = useState('');
    const [cloudState, setCloudState] = useState(null);
    const request = useRef(null);
    useEffect(() => () => request.current?.abort(), []);

    const belongsToDeployment = item => item?.cloudAgentId === cloudAgentId && Object.hasOwn(statuses, item.status)
      && (record ? item.deploymentId === record.id : item.source === 'cloud');
    function close() {
      if (running) return;
      request.current?.abort();
      setOpen(false);
      setInput('');
      setExpected('');
    }

    async function load() {
      if (running) return;
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      setOpen(true);
      setLoading(true);
      setError('');
      try {
        const result = record ? await hostRemote.deploymentVerifications(record.id, controller.signal)
          : await hostRemote.cloudDeploymentVerifications(cloudAgentId, controller.signal);
        if (!controller.signal.aborted) {
          setItems((result?.items || []).filter(belongsToDeployment));
          setCloudState(result?.cloudUnavailable ? 'unavailable' : result?.cloudAvailable ? 'available' : 'unsupported');
        }
      } catch (reason) {
        if (!controller.signal.aborted) setError(reason?.message || '无法读取验证记录。');
      } finally {
        if (request.current === controller) { request.current = null; setLoading(false); }
      }
    }

    async function verify(event) {
      event.preventDefault();
      if (!record || disabled || request.current || cloudState === 'unavailable' || !input.trim() || !expected.trim()) return;
      const controller = new AbortController();
      request.current = controller;
      setRunning(true);
      setError('');
      try {
        const result = await hostRemote.verifyDeployment({ deploymentId: record.id, buildId: record.buildId, deploymentVersion: record.versionId,
          idempotencyKey: `studio-verification-${crypto.randomUUID()}`, input: input.trim(), expectedOutput: expected.trim(),
        }, controller.signal);
        if (controller.signal.aborted) return;
        if (!belongsToDeployment(result) || result.buildId !== record.buildId || result.deploymentVersion !== record.versionId) {
          setError('验证回执暂无法确认，请刷新记录核对。');
          return;
        }
        setItems(previous => [result, ...previous.filter(item => item.id !== result.id)]);
        setInput('');
        setExpected('');
      } catch (reason) {
        if (!controller.signal.aborted) setError(reason?.message || '验证结果暂无法确认，请刷新记录核对。');
      } finally {
        if (request.current === controller) { request.current = null; setRunning(false); }
      }
    }

    return h('div', null, Button({ size: 'sm', variant: 'ghost', disabled, onClick: load }, '业务验证'),
      open ? h(ResourceDialog, { title: '业务验证', placement: 'right', onClose: close },
        h('div', { className: 'ak-cloud-turn-drawer' },
          h('section', { className: 'ak-observe-drawer-section', 'aria-label': '验证目标' },
            Summary({ rows: [['云端 Agent', cloudAgentId], ...(record ? [['冻结构建', record.buildId], ['部署环境', record.environment]] : [])] }),
            record ? Note(null, '在当前版本运行一次独立会话。回复与期望文本一致时，验证通过。') : null,
            record ? h('form', { onSubmit: verify },
              Field({ label: '验证输入' }, TextArea({ value: input, maxLength: 2000, rows: 3, required: true, disabled: running, onChange: event => setInput(event.target.value) })),
              Field({ label: '期望回复' }, TextArea({ value: expected, maxLength: 2000, rows: 2, required: true, disabled: running, onChange: event => setExpected(event.target.value) })),
              h('div', { className: 'ak-cloud-turn-toolbar' },
                Button({ variant: 'outline', disabled: running, onClick: close }, '关闭'),
                Button({ type: 'submit', variant: 'primary', disabled: disabled || loading || running || cloudState === 'unavailable' || !input.trim() || !expected.trim() }, running ? '验证中…' : '开始一次验证'))) : null),
          error ? Note({ role: 'alert', tone: 'danger' }, error) : null,
          h('section', { className: 'ak-observe-drawer-section', 'aria-label': '验证记录' },
            h('div', { className: 'ak-cloud-turn-toolbar' }, h('h3', null, '验证记录'),
              Button({ size: 'sm', variant: 'ghost', onClick: load, disabled: loading || running }, '刷新记录')),
            loading ? Note({ role: 'status' }, '正在读取验证记录…') : null,
            !loading && cloudState === 'unavailable' ? Note({ tone: 'danger', role: 'status' }, '暂无法读取云端验证记录，请刷新后重试。') : null,
            !loading && cloudState === 'unsupported' && !error ? Note(null, record ? '当前环境的验证记录保存在本机。' : '当前环境尚未提供云端验证记录。') : null,
            !loading && !items.length && !error && cloudState !== 'unavailable' && (record || cloudState === 'available') ? Note(null, '暂无验证记录') : null,
            items.length ? h('ul', null, items.slice(0, 5).map(item => h('li', { key: item.id },
              h('strong', null, statuses[item.status]),
              h('span', null, ` · ${item.source === 'cloud' ? '云端' : '本机'} · ${item.current ? '当前版本' : item.versionId} · ${deliveryDate(item.completedAt || item.createdAt)}`),
              item.runId ? h('div', null, h('code', null, item.runId)) : null))) : null))) : null);
  };
}
