import { createFormKit } from '../components/form-kit.mjs';
import { operationalDate } from '../state/operational-data.mjs';

export function createCloudAgentVersions({ ui, hostRemote }) {
  const { React: { createElement: h, useEffect, useState }, EmptyState } = ui;
  const { Button, Note, Section } = createFormKit(ui);

  return function CloudAgentVersions({ agentId, observedVersionId, refreshKey, refreshAttempt, deployment, onRollback }) {
    const [page, setPage] = useState(1);
    const [attempt, setAttempt] = useState(0);
    const [result, setResult] = useState(null);
    const current = result?.agentId === agentId && result.page === page && result.attempt === attempt && result.refreshKey === refreshKey
      && result.refreshAttempt === refreshAttempt ? result : null;
    useEffect(() => {
      const controller = new AbortController();
      const key = { agentId, page, attempt, refreshKey, refreshAttempt };
      (async () => {
        try {
          const data = await hostRemote.listCloudAgentVersions(agentId, page, controller.signal);
          if (controller.signal.aborted) return;
          if (data?.Page !== page || !Number.isSafeInteger(data.TotalCount) || data.TotalCount < 0
            || !Number.isSafeInteger(data.PageSize) || data.PageSize < 1 || !Array.isArray(data.Versions)
            || !data.Versions.every(version => typeof version?.VersionId === 'string' && version.VersionId)) {
            throw new Error('平台返回的版本列表格式不完整');
          }
          setResult({ ...key, data });
        } catch (error) {
          if (!controller.signal.aborted) setResult({ ...key, error: error?.message || '读取云端版本失败' });
        }
      })();
      return () => controller.abort();
    }, [agentId, page, attempt, refreshKey, refreshAttempt]);

    const { data, error } = current || {};
    const versions = data?.Versions || [];
    const pages = data ? Math.max(1, Math.ceil(data.TotalCount / data.PageSize)) : 1;
    const status = version => version.VersionId === observedVersionId ? '当前运行'
      : version.Status === 'current' ? '平台当前版本' : version.Status === 'historical' ? '历史版本' : '—';
    const rows = versions.map(version => {
      const label = version.VersionName || version.VersionId;
      const receipt = deployment?.cloudAgentId === agentId
        ? deployment.versions?.findLast(item => item.platformVersionId === version.VersionId) : null;
      let reason = '';
      if (version.VersionId === observedVersionId || version.Status === 'current' || (receipt && receipt.id === deployment.versionId)) {
        reason = '当前版本';
      } else if (version.CanRollback !== true) {
        reason = version.RollbackDisabledReason || '平台暂不允许回滚';
      } else if (!receipt || !onRollback) {
        reason = '请在云端控制台回滚';
      } else if (!observedVersionId || deployment.state !== 'READY') {
        reason = '等待云端部署就绪';
      }
      return h('tr', { key: version.VersionId },
        h('td', null, h('strong', null, label),
          label !== version.VersionId ? h('small', null, version.VersionId) : null),
        h('td', null, version.Tag || '—'), h('td', null, status(version)), h('td', null, operationalDate(version.CreatedAt)),
        h('td', null, reason ? h('small', null, reason)
          : Button({ size: 'sm', variant: 'outline', 'aria-label': `回滚至 ${label}`, onClick: () => onRollback({
            deploymentId: deployment.id, cloudAgentId: agentId, versionId: receipt.id,
            platformVersionId: version.VersionId, expectedPlatformVersionId: observedVersionId, label,
          }) }, '回滚至该版本')));
    });
    const table = h('div', { className: 'studio-table-scroll ak-workbench-version-table' },
      h('table', { className: 'studio-tbl', 'aria-label': '云端版本列表' },
        h('thead', null, h('tr', null, ['版本', '标签', '状态', '时间', '操作'].map(label => h('th', { scope: 'col', key: label }, label)))),
        h('tbody', null, rows)));
    return Section({ title: '云端版本', className: 'ak-workbench-card ak-workbench-version-card',
      meta: data ? `${data.TotalCount} 个版本` : null,
      action: error ? Button({ size: 'sm', variant: 'ghost', onClick: () => setAttempt(value => value + 1) }, '重试') : null },
    !current ? Note({ role: 'status' }, '正在读取云端版本…')
      : error ? Note({ role: 'alert', tone: 'warn' }, error)
        : rows.length ? table : h(EmptyState, { title: data.TotalCount ? '此页暂无版本' : '暂无云端版本' }),
    data && (pages > 1 || page > 1) ? h('div', { className: 'ak-workbench-row ak-workbench-version-pagination', 'aria-label': '云端版本分页' },
      Button({ size: 'sm', variant: 'ghost', onClick: () => setPage(page - 1), disabled: page === 1 }, '上一页'),
      h('span', null, `第 ${page} 页`),
      Button({ size: 'sm', variant: 'ghost', onClick: () => setPage(page + 1), disabled: page >= pages }, '下一页')) : null);
  };
}
