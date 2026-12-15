import { createFormKit } from '../components/form-kit.mjs';

export function createCloudDraftRestore({ ui, hostRemote }) {
  const { React: { createElement: h, useEffect, useRef, useState }, ResourceDialog } = ui;
  const { Button, Note, Summary } = createFormKit(ui);

  return function CloudDraftRestore({ cloudAgentId, deploymentId, onRestored, recoveryView }) {
    const [dialog, setDialog] = useState(null);
    const request = useRef(null);
    useEffect(() => () => request.current?.abort(), []);

    async function run(task, status, accept) {
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      setDialog(previous => ({ preview: status === 'saving' ? previous?.preview : null, status, error: null, existingId: '' }));
      try {
        const result = await task(controller.signal);
        if (!controller.signal.aborted) accept(result);
      } catch (error) {
        if (!controller.signal.aborted) setDialog(previous => ({ ...previous, status: 'error',
          error: error?.message || '无法恢复草稿，请重新核对来源。',
          existingId: error?.code === 'AGENT_RESTORE_DRAFT_EXISTS' && typeof error.details?.agentId === 'string' ? error.details.agentId : '',
          ...(error?.code === 'AGENT_RESTORE_SOURCE_CHANGED' ? { preview: null } : {}),
        }));
      } finally {
        if (request.current === controller) request.current = null;
      }
    }
    const preview = () => run(signal => hostRemote.previewCloudDraftRestore(cloudAgentId, deploymentId, signal), 'checking', value => {
      if (value?.cloudAgentId !== cloudAgentId || value.deploymentId !== deploymentId || !value.proof) {
        setDialog({ status: 'error', error: '恢复来源与当前云端 Agent 不一致。' });
        return;
      }
      setDialog({ status: 'ready', preview: value });
    });
    const restore = () => run(signal => hostRemote.restoreCloudDraft(cloudAgentId, deploymentId, dialog.preview.proof, signal), 'saving', value => {
      if (value?.cloudAgentId !== cloudAgentId || value.deploymentId !== deploymentId || value.localAgentId !== dialog.preview.localAgentId) {
        setDialog({ status: 'error', error: '恢复结果暂无法确认，请刷新 Agent 后核对。' });
        return;
      }
      setDialog(null);
      onRestored(value);
    });
    const close = () => {
      if (dialog?.status === 'saving') return;
      request.current?.abort(); setDialog(null);
    };
    const source = dialog?.preview;
    const fromDeclaration = deploymentId == null || source?.kind === 'cloud-declaration';
    return h('div', { className: 'ak-cloud-draft-restore' }, Button({ variant: 'primary', size: 'sm', onClick: preview }, !recoveryView && deploymentId == null ? '生成本地草稿' : '从云端恢复'),
      dialog ? h(ResourceDialog, { title: fromDeclaration ? '从云端生成本地草稿' : '从云端恢复本地草稿', placement: 'right', onClose: close },
        h('div', { className: 'ak-cloud-turn-drawer' },
          dialog.status === 'checking' ? Note({ role: 'status' }, '正在核对云端运行版本…') : null,
          dialog.error ? Note({ role: 'alert', tone: 'danger' }, dialog.error) : null,
          source ? h('section', { className: 'ak-observe-drawer-section' },
            h('h3', null, '当前已验证部署'),
            Summary({ rows: [['Agent', source.agentName || cloudAgentId], ['云端 Agent ID', cloudAgentId],
              ['平台部署版本', source.cloudVersionId], ...(!fromDeclaration ? [['冻结构建', source.buildId]] : []), ['目标', '当前 Studio 工作区']] }),
            Note(null, fromDeclaration ? '草稿包含名称、描述和系统提示词。运行前请在本地绑定模型与所需资源。'
              : '恢复后沿用原 Agent 关联，并打开可编辑的本地草稿。')) : null,
          h('div', { className: 'ak-cloud-turn-toolbar' },
            Button({ variant: 'outline', disabled: dialog.status === 'saving', onClick: close }, '取消'),
            dialog.existingId ? Button({ variant: 'primary', onClick: () => { close(); onRestored({ localAgentId: dialog.existingId }); } }, '打开现有草稿') : null,
            dialog.status === 'error' && !dialog.existingId ? Button({ variant: 'ghost', onClick: preview }, '重新核对') : null,
            source && dialog.status !== 'error' ? Button({ variant: 'primary', disabled: dialog.status === 'saving', onClick: restore },
              dialog.status === 'saving' ? '正在保存草稿…' : fromDeclaration ? '生成到当前工作区' : '恢复到当前工作区') : null))) : null);
  };
}
