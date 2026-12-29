import { reportFailure } from '../components/action-error.mjs';
import { createFormKit } from '../components/form-kit.mjs';

const versionText = (label, id) => label && label !== id ? `${label} · ${id}` : id;

export function createCloudRollbackDialog({ ui, hostRemote }) {
  const { React: { createElement: h, useEffect, useRef, useState }, ResourceDialog } = ui;
  const { Button, Note, Summary } = createFormKit(ui);

  return function CloudRollbackDialog({ request, onClose, onSubmitted }) {
    const [preview, setPreview] = useState(null);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const submitting = useRef(false);
    const controller = useRef(null);
    useEffect(() => {
      const scope = new AbortController();
      controller.current = scope;
      hostRemote.prepareCloudRollback(request, scope.signal).then(result => {
        if (scope.signal.aborted) return;
        if (!result?.previewId || !result.requestId || result.agentId !== request.agentId
          || result.expectedVersionId !== request.expectedVersionId || result.targetVersionId !== request.targetVersionId) {
          throw new Error('回滚预览与所选版本不一致，请刷新后重试');
        }
        setPreview(result);
      }).catch(reason => { if (!scope.signal.aborted) setError(reason?.message || '暂时无法核验回滚权限和版本'); });
      return () => scope.abort();
    }, [request]);

    async function submit() {
      if (!preview || error || submitting.current) return;
      submitting.current = true;
      setBusy(true);
      const { signal } = controller.current;
      try {
        const receipt = await hostRemote.applyCloudRollback(preview, signal);
        if (signal.aborted) return;
        if (receipt?.agentId !== request.agentId || receipt.targetVersionId !== request.targetVersionId) {
          throw new Error('平台暂未确认回滚目标，请刷新版本核对');
        }
        onSubmitted({ ...receipt, label: preview.label });
      } catch (reason) {
        if (!signal.aborted) reportFailure(ui.showError, setError, reason?.message || '暂时无法确认回滚结果，请刷新版本核对');
      } finally {
        submitting.current = false;
        if (!signal.aborted) setBusy(false);
      }
    }

    return h(ResourceDialog, { title: '确认回滚云端版本', manageFocus: true, onClose: () => { if (!submitting.current) onClose(); } },
      h('div', { className: 'ak-workbench-delivery-review' },
        Summary({ rows: [['云端 Agent', request.agentId], ['当前运行版本', versionText(preview?.currentLabel, request.expectedVersionId)],
          ['回滚目标', versionText(preview?.label || request.label, request.targetVersionId)]] }),
        error ? Note({ role: 'alert', tone: 'warn' }, error)
          : Note({ role: 'status' }, preview ? '将切换到所选版本，部署期间服务可能中断。若部署失败，需要手动恢复服务。' : '正在核对云端权限和运行版本…'),
        h('div', { className: 'ak-workbench-row' },
          Button({ variant: 'outline', disabled: busy, onClick: onClose }, error ? '关闭' : '取消'),
          Button({ variant: 'primary', disabled: !preview || !!error || busy, onClick: submit }, busy ? '正在提交…' : '确认回滚'))));
  };
}
