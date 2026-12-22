import { redactDiagnosticText } from '../../diagnostic-text.mjs';
import { createCloudRollbackDialog } from './cloud-version-rollback.mjs';
import { createFormKit } from '../components/form-kit.mjs';
import { operationalDate } from '../state/operational-data.mjs';

export function cloudRollbackAvailability(version, { agentId, deployment, observedVersionId, onRollback, onCloudRollback, rollbackPending }) {
  if (version.VersionId === observedVersionId || version.Status === 'current') return { reason: '当前版本' };
  if (version.CanRollback !== true) return { reason: version.RollbackDisabledReason || '平台暂不允许回滚' };
  const receipt = deployment?.cloudAgentId === agentId && deployment.versions?.findLast(item => item.platformVersionId === version.VersionId);
  const trackedVersionId = receipt && receipt.id !== deployment.versionId && onRollback ? receipt.id : null;
  if (!trackedVersionId && !onCloudRollback) return { reason: '请在云端控制台回滚' };
  if (rollbackPending || !observedVersionId || (deployment && deployment.state !== 'READY')) return { reason: '等待云端部署就绪' };
  return { trackedVersionId };
}

export function createCloudAgentVersions({ ui, hostRemote, VersionDiff }) {
  const { React: { createElement: h, useEffect, useState }, EmptyState, ResourceDialog } = ui;
  const { Button, Note, Section } = createFormKit(ui);

  const CloudRollbackDialog = createCloudRollbackDialog({ ui, hostRemote });

  return function CloudAgentVersions({ agentId, cloud, observedVersionId, refreshKey, refreshAttempt, deployment, onRollback, onCloudRollback, rollbackPending, onRelease }) {
    const [page, setPage] = useState(1);
    const [attempt, setAttempt] = useState(0);
    const [review, setReview] = useState(null);
    const [baseline, setBaseline] = useState(null);
    const [comparison, setComparison] = useState(null);
    const [inspectedId, setInspectedId] = useState(null);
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
          if (data?.Page !== page || (data.AgentId && data.AgentId !== agentId) || !Number.isSafeInteger(data.TotalCount) || data.TotalCount < 0
            || !Number.isSafeInteger(data.PageSize) || data.PageSize < 1 || !Array.isArray(data.Versions)
            || !data.Versions.every(version => typeof version?.VersionId === 'string' && version.VersionId && (!version.AgentId || version.AgentId === agentId))) {
            throw new Error('平台返回的版本列表格式不完整');
          }
          setResult({ ...key, data });
        } catch (error) {
          if (!controller.signal.aborted) setResult({ ...key, error: error?.message || '读取云端版本失败' });
        }
      })();
      return () => controller.abort();
    }, [agentId, page, attempt, refreshKey, refreshAttempt, observedVersionId]);

    const { data, error } = current || {};
    const versions = data?.Versions || [];
    const pages = data ? Math.max(1, Math.ceil(data.TotalCount / data.PageSize)) : 1;
    const status = version => version.VersionId === observedVersionId ? '当前运行'
      : version.Status === 'current' ? '平台当前版本' : version.Status === 'historical' ? '历史版本' : '— —';
    const skills = cloud?.spec?.bindings?.plugins?.map(plugin => plugin.config?.binding?.resource)
      .filter(resource => resource?.kind === 'skill-space').map(resource => resource.name || resource.id);
    const inspected = versions.find(version => version.VersionId === inspectedId);
    function rollbackAction(version) {
      const label = version.VersionName || version.VersionId;
      const { reason, trackedVersionId } = cloudRollbackAvailability(version, {
        agentId, deployment, observedVersionId, onRollback, onCloudRollback, rollbackPending,
      });
      function reviewRollback() {
        setInspectedId(null);
        if (trackedVersionId) {
          onRollback({ deploymentId: deployment.id, cloudAgentId: agentId, versionId: trackedVersionId,
            platformVersionId: version.VersionId, expectedPlatformVersionId: observedVersionId, label });
        } else {
          setReview({ agentId, expectedVersionId: observedVersionId, targetVersionId: version.VersionId, page, label });
        }
      }
      return reason ? h('small', null, reason)
        : Button({ size: 'sm', variant: 'outline', 'aria-label': `回滚至 ${label}`, onClick: reviewRollback }, '回滚至该版本');
    }
    const rows = versions.map(version => {
      const label = version.VersionName || version.VersionId;
      return h('tr', { key: version.VersionId },
        h('td', null, h('strong', null, label),
          label !== version.VersionId ? h('small', null, version.VersionId) : null),
        h('td', null, version.Location || '— —'), h('td', null, version.Spec || '— —'), h('td', null, status(version)), h('td', null, operationalDate(version.CreatedAt)),
        h('td', null, Button({ size: 'sm', variant: 'ghost', onClick: () => setInspectedId(version.VersionId) }, '版本详情'),
          baseline && baseline.VersionId !== version.VersionId ? Button({ size: 'sm', variant: 'ghost', onClick: () => setComparison(version) }, '与基准对比') : null,
          rollbackAction(version)));
    });
    const table = h('div', { className: 'studio-table-scroll ak-workbench-version-table' },
      h('table', { className: 'studio-tbl', 'aria-label': '云端版本列表' },
        h('thead', null, h('tr', null, ['版本', '部署位置', '规格', '状态', '时间', '操作'].map(label => h('th', { scope: 'col', key: label }, label)))),
        h('tbody', null, rows)));
    return Section({ title: '云端版本', className: 'ak-workbench-card ak-workbench-version-card',
      meta: data ? `${data.TotalCount} 个版本` : null,
      action: error ? Button({ size: 'sm', variant: 'ghost', onClick: () => setAttempt(value => value + 1) }, '重试') : null },
    review && onCloudRollback && review.expectedVersionId === observedVersionId && !rollbackPending ? h(CloudRollbackDialog, { request: review,
      onClose: () => setReview(null), onSubmitted: result => { setReview(null); onCloudRollback(result); } }) : null,
    inspected && h(ResourceDialog, { title: '版本详情', manageFocus: true, onClose: () => setInspectedId(null) },
      h('dl', { className: 'ak-workbench-facts' }, [['版本名', inspected.VersionName], ['版本 ID', inspected.VersionId], ['状态', status(inspected)],
        ['构建状态', inspected.BuildStatus === 'built' ? '已构建' : inspected.BuildStatus], ['部署位置', inspected.Location], ['规格', inspected.Spec],
        ['标签', inspected.Tag], ['摘要', inspected.Summary], ['发布 ID', inspected.ReleaseId || '无'],
        ['当前模型', cloud?.spec?.model], ['当前技能空间', skills?.join('、')], ['父版本', inspected.ParentVersionId], ['创建时间', operationalDate(inspected.CreatedAt)]]
        .filter(([,value]) => typeof value === 'string' && value.length).map(([label, value]) => h('div', { key: label },
          h('dt', null, label), h('dd', null, redactDiagnosticText(value))))),
      h('div', { className: 'ak-workbench-row' },
        VersionDiff && Button({ size: 'sm', variant: 'outline', onClick: () => { setBaseline(inspected); setInspectedId(null); } }, '设为对比基准'),
        inspected.ReleaseId && onRelease ? Button({ size: 'sm', variant: 'outline', onClick: () => { setInspectedId(null); onRelease(inspected); } }, '查看发布详情') : null,
        rollbackAction(inspected))),
    baseline ? Note({ role: 'status' }, '基准版本：' + (baseline.VersionName || baseline.VersionId)) : null,
    baseline && comparison && VersionDiff ? h(VersionDiff, { key: comparison.VersionId, agentId, from: baseline.VersionId, to: comparison.VersionId, versions: [baseline, comparison],
      onClose: () => setComparison(null) }) : null,
    !current ? Note({ role: 'status' }, '正在读取云端版本…')
      : error ? Note({ role: 'alert', tone: 'warn' }, error)
        : rows.length ? table : h(EmptyState, { title: data.TotalCount ? '此页暂无版本' : '暂无云端版本' }),
    data && (pages > 1 || page > 1) ? h('div', { className: 'ak-workbench-row ak-workbench-version-pagination', 'aria-label': '云端版本分页' },
      Button({ size: 'sm', variant: 'ghost', onClick: () => setPage(page - 1), disabled: page === 1 }, '上一页'),
      h('span', null, `第 ${page} 页`),
      Button({ size: 'sm', variant: 'ghost', onClick: () => setPage(page + 1), disabled: page >= pages }, '下一页')) : null);
  };
}
