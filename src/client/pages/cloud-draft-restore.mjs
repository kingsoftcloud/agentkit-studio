import { createFormKit } from '../components/form-kit.mjs';

export function createCloudDraftRestore({ ui, hostRemote }) {
  const { React: { createElement: h, useEffect, useRef, useState }, ResourceDialog } = ui;
  const { Button, Note, Summary } = createFormKit(ui);

  return function CloudDraftRestore({ cloudAgentId, deploymentId, sourceType, onRestored }) {
    const fromRelease = sourceType === 'release';
    const [dialog, setDialog] = useState(null);
    const [releaseAvailable, setReleaseAvailable] = useState(false);
    const request = useRef(null);
    const readPreview = signal => fromRelease ? hostRemote.previewReleaseDraftRestore(cloudAgentId, signal)
      : hostRemote.previewCloudDraftRestore(cloudAgentId, deploymentId, signal);
    const matchesCloud = value => value?.cloudAgentId === cloudAgentId && (fromRelease
      ? value.type === 'release' && typeof value.releaseId === 'string' && Number.isSafeInteger(value.releaseGeneration) && value.releaseGeneration > 0
      : value.deploymentId === deploymentId);
    useEffect(() => () => request.current?.abort(), []);
    useEffect(() => {
      if (!fromRelease) return;
      const controller = new AbortController();
      setReleaseAvailable(false);
      void readPreview(controller.signal).then(value => {
        if (!controller.signal.aborted && matchesCloud(value) && value.proof) setReleaseAvailable(true);
      }).catch(() => {});
      return () => controller.abort();
    }, [fromRelease, cloudAgentId]);

    async function run(task, status, accept) {
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      setDialog(previous => ({ ...previous, status, error: null, existingId: '' }));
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
    const preview = () => run(readPreview, 'checking', value => {
      if (!matchesCloud(value) || !value.proof) {
        setDialog({ status: 'error', error: '恢复来源与当前云端 Agent 不一致。' });
        return;
      }
      setDialog({ status: 'ready', preview: value });
    });
    const restore = () => run(signal => fromRelease ? hostRemote.restoreReleaseDraft(cloudAgentId, dialog.preview.proof, signal)
      : hostRemote.restoreCloudDraft(cloudAgentId, deploymentId, dialog.preview.proof, signal), 'saving', value => {
      if (!matchesCloud(value) || value.localAgentId !== dialog.preview.localAgentId
        || (fromRelease && (value.releaseId !== dialog.preview.releaseId || value.releaseGeneration !== dialog.preview.releaseGeneration))) {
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
    if (fromRelease && !releaseAvailable) return null;
    return h('div', { className: 'ak-cloud-draft-restore' }, Button({ variant: 'primary', size: 'sm', onClick: preview }, fromRelease ? '从已发布版本恢复' : '从云端恢复'),
      dialog ? h(ResourceDialog, { title: '从云端恢复本地草稿', placement: 'right', onClose: close },
        h('div', { className: 'ak-cloud-turn-drawer' },
          dialog.status === 'checking' ? Note({ role: 'status' }, fromRelease ? '正在核对生效发布与冻结构建…' : '正在核对云端部署与冻结构建…') : null,
          dialog.error ? Note({ role: 'alert', tone: 'danger' }, dialog.error) : null,
          source ? h('section', { className: 'ak-observe-drawer-section' },
            h('h3', null, fromRelease ? '当前生效发布' : '当前已验证部署'),
            Summary({ rows: [['Agent', source.agentName || cloudAgentId], ['云端 Agent ID', cloudAgentId],
              ...(fromRelease ? [['发布版本', source.releaseId], ['发布代次', '第 ' + source.releaseGeneration + ' 代'], ['部署环境', source.environment]] : []),
              ['平台部署版本', source.cloudVersionId], ['冻结构建', source.buildId], ['目标', '当前 Studio 工作区']] }),
            Note(null, fromRelease ? '恢复后会打开可编辑的本地草稿。可以在草稿中重新绑定本机凭据和资源。'
              : '恢复后沿用原 Agent 关联，并打开可编辑的本地草稿。')) : null,
          h('div', { className: 'ak-cloud-turn-toolbar' },
            Button({ variant: 'outline', disabled: dialog.status === 'saving', onClick: close }, '取消'),
            dialog.existingId ? Button({ variant: 'primary', onClick: () => { close(); onRestored({ localAgentId: dialog.existingId }); } }, '打开现有草稿') : null,
            dialog.status === 'error' && !dialog.existingId ? Button({ variant: 'ghost', onClick: preview }, '重新核对') : null,
            source && dialog.status !== 'error' ? Button({ variant: 'primary', disabled: dialog.status === 'saving', onClick: restore },
              dialog.status === 'saving' ? '正在恢复草稿…' : '恢复到当前工作区') : null))) : null);
  };
}
