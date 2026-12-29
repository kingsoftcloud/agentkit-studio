export const DEPLOYMENT_LABELS = { PREPARED: '待提交', UPLOADING: '上传运行包', UPLOAD_UNKNOWN: '上传结果待核对', UPLOADED: '已上传', CREATING: '创建中', CREATE_UNKNOWN: '创建结果待核对', PROVISIONING: '准备实例', CONFIGURING: '配置访问令牌', TOKEN_PENDING: '等待配置生效', STARTING: '启动中', UPDATING: '切换版本 · 等待目标版本确认', UPDATE_UNKNOWN: '更新结果待核对', READY: '就绪', AVAILABLE_UPDATING: '实例可用 · 平台更新中', ACTION_REQUIRED: '需要处理', FAILED: '失败', DELETING: '删除中', DELETE_UNKNOWN: '删除结果待核对', DELETED: '已删除' };

export const DEPLOYMENT_POLL_STATES = new Set(['PREPARED', 'UPLOADING', 'UPLOADED', 'CREATING', 'PROVISIONING', 'CONFIGURING', 'TOKEN_PENDING', 'STARTING', 'UPDATING', 'UPDATE_UNKNOWN', 'AVAILABLE_UPDATING', 'DELETING', 'DELETE_UNKNOWN']);

export const LOCAL_SKILL_HOST_NOTICE = '请确认云端运行镜像支持加载本地技能。旧镜像即使发布成功，对话也可能无法使用这些技能。';

// Only reconcile managed receipts. Legacy container refresh can also configure access.
export function deploymentWatchKey(records) {
  return JSON.stringify(records.filter(item => item.deploymentType === 'ManagedRuntime' && DEPLOYMENT_POLL_STATES.has(item.state))
    .map(({ id, state }) => [id, state]).sort(([a], [b]) => a.localeCompare(b)));
}

export function followDeployments(key, { refresh, reload, document, watchCloud = false, submittedPublications, readPublications, onFailure }) {
  const records = JSON.parse(key);
  const hasWork = () => records.length || watchCloud || submittedPublications?.size;
  if (!hasWork()) return;
  const controller = new AbortController();
  const { signal } = controller;
  let timer;
  async function poll() {
    if (!document?.hidden) {
      // A publication can be building while the previous receipt still reports READY.
      // Keep following the submitted operation when returning to the list in that gap.
      const submissions = Array.from(submittedPublications || []);
      await Promise.all(submissions.map(async ([agentId, operationId]) => {
        try {
          const { items } = await readPublications(agentId, signal, 1);
          if (signal.aborted || submittedPublications.get(agentId) !== operationId) return;
          const latest = items.find(item => item.id === operationId);
          // The first list read can still show the previous operation. A missing
          // receipt is not a terminal result for the submission we are tracking.
          if (!latest || latest.state === 'running') return;
          submittedPublications.delete(agentId);
          if (latest.state === 'failed') onFailure?.(latest);
        } catch { /* Retry the read while the list remains visible. */ }
      }));
      const changes = await Promise.all(records.map(async ([id, state]) => {
        try {
          const current = await refresh(id, signal);
          return current?.id === id && current.state !== state;
        } catch { return false; }
      }));
      if (!signal.aborted && (changes.includes(true) || watchCloud || submissions.length)) await reload();
    }
    if (!signal.aborted && hasWork()) timer = setTimeout(poll, 5000);
  }
  if (records.length || submittedPublications?.size) void poll();
  else timer = setTimeout(poll, 5000);
  return () => { controller.abort(); clearTimeout(timer); };
}

export const DEPLOYMENT_ATTENTION_STATES = new Set(['CREATE_UNKNOWN', 'UPLOAD_UNKNOWN', 'UPDATE_UNKNOWN', 'DELETE_UNKNOWN', 'ACTION_REQUIRED', 'FAILED', 'TOKEN_PENDING']);

export function deploymentEnvironmentLabel(environment) {
  if (environment === 'pre-online') return '预发环境';
  if (environment === 'online') return '线上环境';
  return environment || '';
}

export const deploymentLocationLabel = ({ environment, region }) => [deploymentEnvironmentLabel(environment), region].filter(Boolean).join(' · ');

export function deliveryDate(value) {
  const date = new Date(value);
  return value && Number.isFinite(date.getTime()) ? date.toLocaleString(undefined, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '— —';
}
