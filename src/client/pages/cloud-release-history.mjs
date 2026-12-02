import { createFormKit } from '../components/form-kit.mjs';
import { operationalDate } from '../state/operational-data.mjs';
import { createCloudReleaseComparison } from './cloud-release-comparison.mjs';

export function createCloudReleaseHistory({ ui, hostRemote }) {
  const { React: { createElement: h, useEffect, useState }, EmptyState } = ui;
  const { Button, Collapsible, Note, Section, Summary } = createFormKit(ui);
  const CloudReleaseComparison = createCloudReleaseComparison({ ui, hostRemote });

  return function CloudReleaseHistory({ cloudAgentId, refreshToken, readDeployments, prepareRollback, rollbackChecking }) {
    const [result, setResult] = useState(null);
    const [attempt, setAttempt] = useState(0);
    const [expanded, setExpanded] = useState(null);
    useEffect(() => {
      const controller = new AbortController();
      hostRemote.cloudReleaseHistory(cloudAgentId, controller.signal).then(value => {
        if (!controller.signal.aborted) setResult({ cloudAgentId, refreshToken, attempt, value });
      }, () => {
        if (!controller.signal.aborted) setResult({ cloudAgentId, refreshToken, attempt, error: true });
      });
      return () => controller.abort();
    }, [cloudAgentId, refreshToken, attempt]);
    const status = result?.cloudAgentId === cloudAgentId && result.refreshToken === refreshToken && result.attempt === attempt ? result : null;
    if (!status) return Note({ role: 'status' }, '正在读取云端发布记录…');
    if (status.error) return h(EmptyState, { title: '云端发布记录暂不可读取',
      action: h('div', { className: 'ak-workbench-row' },
        Button({ variant: 'outline', onClick: () => setAttempt(value => value + 1) }, '重试'),
        Button({ variant: 'ghost', onClick: readDeployments }, '查看部署记录')) });
    const { generation, effectiveReleaseId, pendingReleaseId, promotionPaused, routeSubmissionEnabled, releases, comparisonSupported } = status.value;
    if (!releases.length) return h(EmptyState, { title: '此 Agent 暂无发布记录',
      action: Button({ variant: 'outline', onClick: readDeployments }, '查看部署记录') });
    const canCompare = comparisonSupported === true && typeof hostRemote.cloudReleaseComparison === 'function';
    const openRows = expanded?.status === status ? expanded.ids : [];
    const effective = releases.find(row => row.id === effectiveReleaseId);
    const isCurrentFullBuild = row => effective?.targets.length === 1 && effective.buildId === row.buildId
      && effective.candidate.manifestSha256 === row.candidate.manifestSha256;
    function releaseStatus(row) {
      if (row.id === pendingReleaseId) return '待切流';
      if (row.status === 'failed') return '发布失败';
      if (row.id !== effectiveReleaseId) return '曾生效';
      if (row.pausedAt) return '已暂停放量';
      return row.targets.length === 2 ? '灰度中' : '已全量';
    }
    return h('div', { className: 'ak-workbench-sections ak-workbench-releases', 'aria-label': '云端发布记录' },
      Section({ title: promotionPaused ? '线上流量' : '当前线上', className: 'ak-workbench-card' },
        Summary({ rows: [
          ['生效的 Release', effectiveReleaseId || '尚未发布'],
          ['已生效代次', effectiveReleaseId ? String(generation) : '—'],
          ['待切流的 Release', pendingReleaseId || '—'],
        ] }),
        promotionPaused ? Note(null, '灰度放量已暂停，线上流量保持原分配。恢复放量后可读取当前发布定义。') : null),
      Section({ title: '发布记录', className: 'ak-workbench-card', meta: '最近 ' + releases.length + ' 条' },
        releases.map(row => Collapsible({ key: row.id,
          ...(canCompare ? { onToggle: event => {
            if (event.currentTarget !== event.target) return;
            const open = event.currentTarget.open;
            setExpanded(previous => {
              const ids = previous?.status === status ? previous.ids : [];
              if (open === ids.includes(row.id)) return previous;
              return { status, ids: open ? [...ids, row.id] : ids.filter(id => id !== row.id) };
            });
          } } : {}),
          summary: h('span', { className: 'ak-workbench-release-heading' },
            h('span', { className: 'ak-workbench-badge', 'data-tone': row.id === pendingReleaseId ? 'pending'
              : row.id === effectiveReleaseId ? (row.pausedAt ? 'pending' : 'ready') : row.status === 'failed' ? 'danger' : 'neutral' }, releaseStatus(row)),
            h('code', null, row.id), h('time', { dateTime: row.createdAt }, operationalDate(row.createdAt))) },
          Summary({ rows: [
            ['发布代次', String(row.generation)],
            ['候选版本', row.candidate.versionId],
            ...(row.buildId ? [['冻结构建', row.buildId]] : []),
            ...(row.origin ? [['发布来源', row.origin === 'studio' ? 'Studio' : 'Web']] : []),
            ...(row.createdBy ? [['操作人 ID', row.createdBy]] : []),
            row.status === 'failed' ? ['失败时间', operationalDate(row.failedAt)] : ['生效时间', operationalDate(row.appliedAt)],
            ...(row.pausedAt ? [['暂停放量时间', operationalDate(row.pausedAt)]] : []),
            ...(row.rollbackToReleaseId ? [['回滚来源', row.rollbackToReleaseId]] : []),
          ] }),
          h('strong', null, row.id === pendingReleaseId || row.status === 'failed' ? '计划流量分配' : '该次发布的流量分配'),
          h('ul', null, row.targets.map(target => h('li', { key: target.agentId },
            h('code', null, target.versionId), ' · ', target.weight + '%', ' · ', target.agentId))),
          canCompare && openRows.includes(row.id) ? h(CloudReleaseComparison, { cloudAgentId,
            releaseId: row.id, generation: row.generation, versionId: row.candidate.versionId }) : null,
          prepareRollback && routeSubmissionEnabled === true && effectiveReleaseId && !pendingReleaseId && row.status === 'applied'
            && row.generation < generation && row.id !== effectiveReleaseId && row.buildId && !isCurrentFullBuild(row)
            && row.targets.length === 1 && row.targets[0].weight === 100
            ? Button({ variant: 'outline', disabled: Boolean(rollbackChecking), onClick: () => prepareRollback(row) },
              rollbackChecking === row.id ? '正在核对回滚来源…' : '准备回滚到此版本') : null))));
  };
}
