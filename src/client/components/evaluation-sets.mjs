import { createAgentTableControls } from './agent-table.mjs';
import { createFormKit } from './form-kit.mjs';
import { createTraceContent } from './trace/trace-content.mjs';
import { createEvaluationExample } from './evaluation-example.mjs';
import { operationalDate, operationalId, operationalLabel } from '../state/operational-data.mjs';

export const versionLabel = row => row.version ? row.name + ' · v' + row.version : operationalLabel(row, row.id);

export function createEvaluationSets(ui, hostRemote, actions) {
  const { React: { createElement: h, Fragment, useState, useEffect, useRef }, ResourceDialog } = ui;
  const { Button, FileButton, Select, Field, Note, Spinner, Collapsible } = createFormKit(ui);
  const { Table, Pager } = createAgentTableControls(ui);
  const { valueBlock, fields } = createTraceContent(ui.React);
  const Example = createEvaluationExample(ui);
  const link = (text, onClick, disabled) => Button({ disabled, className: 'ak-agent-text-action', onClick, title: text }, text);
  const preview = value => h('span', { className: 'ak-eval-preview' },
    value == null ? '—' : typeof value === 'string' ? value : JSON.stringify(value));
  const alert = message => message && Note({ role: 'alert', tone: 'danger' }, message);

  function Samples({ cases }) {
    const [page, setPage] = useState(1);
    const [size, setSize] = useState(10);
    const [sample, setSample] = useState(null);
    if (sample) return h(Fragment, null,
      h('div', { className: 'ak-eval-case-heading' },
        Button({ variant: 'link', className: 'ak-eval-back', onClick: () => setSample(null) }, '返回样本列表'),
        h('strong', null, sample.id)),
      valueBlock('输入', sample.input, { className: 'ak-eval-value' }),
      valueBlock('参考答案', sample.expectedOutput, { className: 'ak-eval-value', missing: '未设置' }),
      h('div', { className: 'ak-eval-sample' }, h('h4', null, '断言'),
        sample.assertions.length ? fields(sample.assertions.map(rule =>
          [rule.type + (rule.required === false ? '（可选）' : ''), rule.value]), 'ak-eval-sample-fields ak-set-rules') : '未设置',
        Collapsible({ summary: '查看原始样本' }, h('pre', null, JSON.stringify(sample.raw ?? sample, null, 2)))));
    return h(Fragment, null,
      Table({ label: '评测样本', className: 'studio-tbl ak-eval-case-list', empty: '该版本暂无样本。',
        columns: [['样本 ID', row => Button({ variant: 'link', className: 'ak-eval-case-link', onClick: () => setSample(row) }, row.id)],
          ['输入', row => preview(row.input)], ['参考答案', row => preview(row.expectedOutput)],
          ['断言', row => row.assertions.length + ' 条']],
        rows: cases.slice((page - 1) * size, page * size), rowKey: row => cases.indexOf(row), onRowClick: setSample }),
      cases.length > 0 && Pager({ label: '评测样本', page, pageSize: size, total: cases.length,
        onChange: setPage, onSizeChange: value => { setSize(value); setPage(1); } }));
  }

  function Details({ row, onCreate, onCopy, onClose, busy, error }) {
    const [choices, setChoices] = useState([row]);
    const [choice, setChoice] = useState(row);
    const [detail, setDetail] = useState(null);
    const [failure, setFailure] = useState('');
    useEffect(() => {
      const controller = new AbortController();
      const { signal } = controller;
      hostRemote.evaluationSet({ agentId: row.agentId, evalsetId: row.id, revision: choice.revision }, signal)
        .then(result => {
          if (signal.aborted) return;
          setChoices(result.versions);
          setDetail(result);
        })
        .catch(reason => { if (!signal.aborted) setFailure(reason.message || '评测集读取失败'); });
      return () => controller.abort();
    }, [row.agentId, row.id, choice.revision]);
    return h(ResourceDialog, { title: '评测集详情', placement: 'right', wide: true, onClose, detail: row.name },
      h('div', { className: 'ak-local-eval-detail ak-eval-case' },
        h('div', { className: 'ak-eval-case-heading' },
          Select({ 'aria-label': '评测集版本', className: 'ak-set-choice', disabled: busy, value: choice.revision,
            onChange: event => {
              setDetail(null); setFailure('');
              setChoice(choices.find(item => item.revision === event.target.value));
            } }, choices.map(item => h('option', { key: item.revision, value: item.revision },
              'v' + item.version + ' · ' + operationalDate(item.updatedAt)))),
          detail && h('small', null, detail.caseCount + ' 条样本 · ' + detail.sourceFormat),
          Button({ variant: 'outline', disabled: !detail || busy, onClick: () => onCopy(choice) }, '复制到其他 Agent'),
          Button({ variant: 'primary', disabled: !detail || busy, onClick: () => onCreate(choice) }, '新建评测')),
        alert(error || failure),
        detail ? h(Fragment, null,
          detail.description && Note({}, detail.description), h(Samples, { key: detail.revision, cases: detail.cases }))
          : !failure && Spinner({ label: '正在读取评测集' })));
  }

  function CopyTarget({ agentId, row, onConfirm, onClose, busy, error }) {
    const [agents, setAgents] = useState(null);
    const [failure, setFailure] = useState('');
    const [target, setTarget] = useState('');
    useEffect(() => {
      let closed = false;
      async function read() {
        const candidates = [];
        for (let page = 1; !closed; page++) {
          const { items, total } = await hostRemote.agents({ source: 'local', page, pageSize: 100 });
          candidates.push(...items);
          if (!items.length || !(candidates.length < total)) break;
        }
        if (!closed) setAgents(candidates.filter(item => operationalId(item) !== agentId));
      }
      read().catch(reason => { if (!closed) setFailure(reason.message || 'Agent 列表读取失败'); });
      return () => { closed = true; };
    }, [agentId]);
    return h(ResourceDialog, { title: '复制评测集', detail: versionLabel(row), onClose, manageFocus: true },
      h('div', { className: 'ak-local-eval-form' },
        Field({ label: '目标 Agent', hint: '复制后，两份评测集可独立更新和删除。' },
          Select({ value: target, disabled: !agents?.length || busy, onChange: event => setTarget(event.target.value) },
            h('option', { value: '' }, !agents ? '正在读取…' : agents.length ? '选择本地 Agent' : '没有其他本地 Agent'),
            agents?.map(item => h('option', { key: operationalId(item), value: operationalId(item) },
              operationalLabel(item) + ' · ' + operationalId(item))))),
        alert(failure || error),
        h('div', { className: 'af-footer-actions' },
          Button({ variant: 'outline', disabled: busy, onClick: onClose }, '取消'),
          Button({ variant: 'primary', disabled: !target || busy, onClick: () => onConfirm(target) }, '确认复制'))));
  }

  return function useEvaluationSets({ agentId, onChanged, onCreate, onError, onStart }) {
    const [dialog, setDialog] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const saving = useRef(false);
    const open = (type, row) => {
      if (saving.current) return;
      setError(''); setDialog(type ? { type, row } : null);
    };
    const close = () => open(null);

    // Retry a conflicting write only against the exact version the user reviewed.
    async function write(action) {
      if (saving.current) return;
      saving.current = true;
      setBusy(true); setError(''); onStart();
      try {
        const result = await action.commit().catch(async reason => {
          if (reason.code !== 'EVALSET_EXISTS' || !reason.details?.revision) throw reason;
          const { name, revision, version } = reason.details;
          const confirmed = await actions.confirm({ title: '保存为新版本', confirmLabel: '保存新版本',
            detail: '目标 Agent 已有「' + name + '」v' + version + '。确认后将保存为 v' + (version + 1) + '，旧版本仍可查看和使用。' });
          if (confirmed) return action.commit(revision);
        });
        if (!result) return;
        setDialog(null);
        await onChanged(result, action.kind, action.target);
      } catch (reason) {
        (dialog ? setError : onError)(reason.message || '评测集操作失败');
      } finally { setBusy(false); saving.current = false; }
    }
    const importFile = file => {
      const body = new FormData();
      body.append('file', file);
      return write({ kind: 'import', commit: expectedRevision =>
        hostRemote.importEvaluationFile(body, agentId ? { agentId, expectedRevision } : undefined) });
    };
    const row = dialog?.row;
    const copy = target => write({ kind: 'copy', target, commit: expectedRevision =>
      hostRemote.copyEvaluationSet({ sourceAgentId: agentId, targetAgentId: target,
        evalsetId: row.id, revision: row.revision, expectedRevision }) });
    const props = { row, busy, error, onClose: close };
    async function remove(item) {
      const confirmed = await actions.confirm({ title: '删除评测集', confirmLabel: '确认删除', danger: true,
        detail: '将删除当前 Agent 下「' + item.name + '」的全部版本。历史评测记录和其他 Agent 的副本将保留。' });
      if (confirmed) await write({ kind: 'delete', commit: () =>
        hostRemote.deleteEvaluationSet({ agentId, evalsetId: item.id, expectedRevision: item.revision }) });
    }
    let modal;
    if (dialog?.type === 'example') modal = h(Example, { onClose: close });
    if (dialog?.type === 'detail') modal = h(Details, { ...props,
      onCreate: item => { close(); onCreate(item); },
      onCopy: item => open('copy', item) });
    if (dialog?.type === 'copy') modal = h(CopyTarget, { ...props, agentId, onConfirm: copy });
    return { busy, modal, importFile, open,
      tools: () => h('div', { className: 'ak-set-actions' },
        FileButton({ variant: 'primary', accept: '.yaml,.yml,.json', onFile: importFile, disabled: busy }, busy ? '处理中…' : '导入评测集'),
        link('数据示例', () => open('example'), busy)),
      actions: item => h('div', { className: 'ak-set-actions' },
        link('新建评测', () => onCreate(item), busy), link('复制', () => open('copy', item), busy), link('删除', () => remove(item), busy)),
    };
  };
}
