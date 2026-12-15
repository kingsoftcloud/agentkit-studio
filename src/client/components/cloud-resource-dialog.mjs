import { BRAND } from '../theme.mjs';
import { externalLink } from './external-link.mjs';

export const cloudKinds = {
  'knowledge-base': { label: '知识库', provider: 'KCBase',
    tip: '使用 1 CU 基础版和智能索引。创建后，可在智能体编辑页绑定知识库。',
    impact: '知识库和其中的文档将被永久删除。引用它的智能体将无法再检索这些内容。' },
  'memory-instance': { label: 'KSMem 记忆库', provider: 'KSMem',
    tip: '使用基础版和通用记忆策略。创建后，可在智能体编辑页绑定这套记忆库。',
    impact: '记忆库和其中的记忆将被永久删除。引用它的智能体将无法再读写这些记忆。' },
  kcmem: { label: 'KCMem 记忆库', provider: 'KCMem',
    impact: '删除实例将清除其中的记忆，所有使用该实例的应用都会受到影响。' },
  'skill-space': { label: '技能空间', provider: 'AgentKit',
    tip: '技能空间用于管理云端 Skill。创建后，可在智能体编辑页绑定这个空间。',
    impact: '将删除云端技能空间，已绑定它的智能体可能无法加载其中的技能。本地安装的 Skill 会保留。' },
  mcp: { label: '云端 MCP', provider: 'AgentKit',
    tip: '使用当前地域的 KS3 代码包部署服务。默认启用 API Key，创建成功后由本机保存访问凭证。',
    impact: '云端服务及关联运行实例将被删除。所有引用该服务的智能体将无法继续调用。' },
};

export const kcmemConsole = h => externalLink(h, 'https://milvus.console.ksyun.com/#/memory/list', '前往控制台新建');

function dateLabel(value) {
  if (!value) return;
  const epoch = Number(value);
  const date = new Date(Number.isFinite(epoch) ? epoch * (epoch < 1e11 ? 1000 : 1) : value);
  if (!Number.isNaN(date.getTime())) return date.toLocaleString('zh-CN', { hour12: false });
}

const statusNames = { ready: '就绪', active: '运行中', running: '运行中', available: '可用',
  creating: '创建中', pending: '等待中', deleting: '删除中', error: '异常', failed: '失败', updating: '更新中' };

export function createCloudResourceDialog({ ui, hostRemote }) {
  const { React: { createElement: h, useEffect, useRef, useState, Fragment }, ResourceDialog, buttonStyle, inputStyle } = ui;

  return function CloudResourceDialog({ kind, resource, initialMode, onClose, onSaved, onConfigure }) {
    const { label, provider, tip, impact } = cloudKinds[kind];
    const resourceId = resource?.resourceId || resource?.id;
    const [mode, setMode] = useState(initialMode);
    const [detail, setDetail] = useState(null);
    const [form, setForm] = useState({});
    const [confirmName, setConfirmName] = useState('');
    const [confirmCost, setConfirmCost] = useState(false);
    const [cycle, setCycle] = useState(0);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const submitting = useRef(false);
    const [needsRefresh, setNeedsRefresh] = useState(false);
    const [needsCredentials, setNeedsCredentials] = useState(false);

    useEffect(() => {
      const abort = new AbortController();
      setError(''); setDetail(null); setNeedsRefresh(false); setNeedsCredentials(false);
      hostRemote.manageCloudResource({ kind, operation: 'inspect', resourceId }, abort.signal).then(result => {
        if (abort.signal.aborted) return;
        setDetail(result);
        if (result.limited) setMode('inspect');
        if (result.record) setForm({ name: result.record.name, description: result.record.description || '' });
      }).catch(reason => {
        if (abort.signal.aborted) return;
        setError(reason?.message || '未能读取云端资源');
        setNeedsCredentials(['CLOUD_CREDENTIALS_MISSING', 'CLOUD_CONFIGURATION_REQUIRED'].includes(reason?.code));
        setNeedsRefresh(true);
      });
      return () => abort.abort();
    }, [kind, resourceId, cycle]);

    const record = detail?.record;
    const creating = mode === 'create';
    const deleting = mode === 'delete';
    const viewing = mode === 'inspect';
    const metered = creating && kind !== 'skill-space';
    const title = viewing ? (record?.name || resource?.displayName || resource?.name || label)
      : (creating ? '新建' : deleting ? '删除' : '编辑') + (label.startsWith('K') ? ' ' : '') + label;
    const scope = [viewing ? (kind === 'knowledge-base' ? 'KCBase 知识库' : label) : provider,
      detail && (detail.environment === 'pre-online' ? '预发' : '线上'), detail?.region].filter(Boolean).join(' · ');
    const changeMode = next => {
      setMode(next); setError(''); setConfirmName('');
      if (record) setForm({ name: record.name, description: record.description || '' });
    };
    const close = () => { if (!submitting.current) onClose(); };
    const canSubmit = Boolean(detail?.ref && !busy && !needsRefresh && (!metered || confirmCost)
      && (deleting ? confirmName === record?.name && !record?.agentCount
        : form.name?.trim() && (kind !== 'mcp' || !creating || form.packageUrl?.trim())));
    const submit = async event => {
      event.preventDefault();
      if (submitting.current || !canSubmit || viewing) return;
      submitting.current = true; setBusy(true); setError('');
      try {
        const receipt = await hostRemote.manageCloudResource({
          kind, operation: mode, ref: detail.ref, resourceId, ...(deleting ? { confirmName } : { form, confirmCost }),
        });
        onSaved(receipt, label);
      } catch (reason) {
        setError(reason?.message || '操作未完成，请刷新核对');
        if (reason?.code !== 'CLOUD_RESOURCE_INVALID') setNeedsRefresh(true);
      } finally {
        submitting.current = false; setBusy(false);
      }
    };

    const field = (key, name, placeholder, maxLength, multiline = false) => h('label', { className: 'resource-field' }, name,
      h(multiline ? 'textarea' : 'input', {
        name: key, value: form[key] || '', placeholder, maxLength, disabled: busy,
        autoComplete: 'off', onChange: event => setForm({ ...form, [key]: event.target.value }),
        style: { ...inputStyle(), ...(multiline && { minHeight: '80px', resize: 'vertical', padding: '8px' }) },
      }));
    const edit = () => h(Fragment, null,
      kind === 'mcp' && !creating ? h('strong', null, record.name)
        : field('name', '名称', kind === 'skill-space' ? '4 至 64 个字母、数字、下划线或短横线'
          : kind === 'mcp' ? '以字母开头，支持字母、数字和短横线' : '输入' + label + '名称',
        kind === 'skill-space' ? 64 : kind === 'mcp' ? 63 : 40),
      creating && kind === 'mcp' && field('packageUrl', 'KS3 代码包', 'ks3://bucket/path/service.zip', 1024),
      creating && ['knowledge-base', 'memory-instance'].includes(kind)
        && field('projectId', '项目 ID（选填）', '留空使用默认项目', 20),
      kind !== 'knowledge-base' && field('description', '描述（选填）', '简要说明用途', 200, true),
      creating && h('p', { className: 'resource-note' }, tip),
      metered && h('label', { className: 'resource-confirm' },
        h('input', { type: 'checkbox', checked: confirmCost, disabled: busy, onChange: e => setConfirmCost(e.target.checked) }),
        kind === 'mcp' ? '我了解部署和运行服务可能产生云端费用。' : '我了解此资源按小时计费，费用以云端账单为准。'));
    const confirm = () => h(Fragment, null,
      h('p', { className: 'resource-delete-note' }, impact),
      h('dl', { className: 'resource-properties' }, h('dt', null, '资源 ID'), h('dd', null, record.id)),
      record.agentCount > 0 ? h('p', { role: 'alert' }, '请先解绑正在使用该记忆库的智能体。')
        : h('label', { className: 'resource-field' }, '请输入 ', h('strong', null, record.name), ' 确认删除',
          h('input', { value: confirmName, disabled: busy, autoComplete: 'off', style: inputStyle(),
            onChange: e => setConfirmName(e.target.value) })));
    const properties = () => {
      const fields = [
        ['描述', record.description], ['状态', statusNames[String(record.status).toLowerCase()] || record.status],
        ['资源 ID', record.id], ['所属项目', record.projectName || record.projectId],
        ['计算单元', record.computeUnit && record.computeUnit + ' CU'], ['文档数', record.documentCount],
        ['检索方式', record.method === 'intelligence_search' ? '智能检索' : record.method],
        ['规格', ({ 1: '基础版', 2: '专业版', 3: '企业版' })[record.memoryType]],
        ['引擎', [record.engine, record.version].filter(Boolean).join(' ')], ['已绑定智能体', record.agentCount],
        ['工具数', record.toolCount], ['认证方式', record.authenticated == null ? undefined : record.authenticated ? 'API Key' : '未启用'],
        ['计费方式', record.chargeType === 'PrePaidByHourUsage' ? '按小时计费' : record.chargeType],
        ['创建时间', dateLabel(record.createdAt)], ['最近更新', dateLabel(record.updatedAt)],
      ];
      return h(Fragment, null,
        h('dl', { className: 'resource-properties' }, fields
          .filter(([, value]) => (typeof value === 'string' && value.trim()) || Number.isFinite(value))
          .map(([key, value]) => h(Fragment, { key }, h('dt', null, key), h('dd', null, value)))),
        kind === 'kcmem' && h('p', { className: 'resource-note' },
          'KCMem 使用 Mem0 接口。智能体编辑页的 KSMem 绑定仅适用于 KSMem 记忆库。'),
        kind === 'skill-space' && h('p', { className: 'resource-note' }, '可在智能体编辑页的「云端技能空间」中绑定此空间。'));
    };
    const button = (name, onClick, variant = 'outline', danger = false) => h('button', {
      type: 'button', style: { ...buttonStyle(variant), ...(danger && { color: BRAND.danger }) }, disabled: busy, onClick,
    }, name);
    return h(ResourceDialog, { title, detail: scope, manageFocus: true, onClose: close },
      h('form', { className: 'resource-cloud-form', onSubmit: submit },
        !detail && !error && h('p', { role: 'status' }, '正在读取云端信息…'),
        detail && (viewing ? properties() : deleting ? confirm() : edit()),
        error && h('p', { role: 'alert', style: { color: BRAND.danger } }, error),
        needsRefresh ? h('div', { className: 'resource-form-actions' },
          button('关闭', close),
          needsCredentials ? button('配置凭证', () => { close(); onConfigure(); }, 'primary')
            : button('重新读取', () => { setConfirmCost(false); setConfirmName(''); setCycle(cycle + 1); }, 'primary'))
          : detail && !detail.limited && h('div', { className: 'resource-form-actions' },
            viewing ? h(Fragment, null, button('删除', () => changeMode('delete'), 'ghost', true),
              h('span', { style: { flex: 1 } }), button('编辑', () => changeMode('update'), 'primary'))
              : h(Fragment, null, button('取消', !creating && initialMode === 'inspect' ? () => changeMode('inspect') : close),
                h('button', { type: 'submit', disabled: !canSubmit,
                  style: { ...buttonStyle('primary'), ...(deleting && { background: BRAND.danger, color: '#fff' }) } },
                busy ? '提交中…' : deleting ? '确认删除' : creating ? '创建' : '保存修改')))));
  };
}
