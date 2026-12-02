import { createFormKit } from '../components/form-kit.mjs';

export function createCloudReleaseComparison({ ui, hostRemote }) {
  const { React: { createElement: h, useEffect, useState } } = ui;
  const { Button, Note } = createFormKit(ui);

  function changeGroup(group, rows) {
    const columns = h('thead', { className: 'studio-sr-only' }, h('tr', null,
      h('th', { scope: 'col' }, '字段'), h('th', { scope: 'col' }, '发布前'), h('th', { scope: 'col' }, '本次')));
    const body = h('tbody', null, rows.map(({ label, before, after }, index) => h('tr', { key: `${label}:${index}` },
      h('th', { scope: 'row' }, label),
      h('td', null, before ?? '—'),
      h('td', null, h('span', { className: 'ak-release-comparison-arrow', 'aria-hidden': true }, '→'), h('strong', null, after ?? '—')))));
    return h('section', { key: group, className: 'ak-release-comparison-group' },
      h('h4', null, group), h('table', { 'aria-label': group }, columns, body));
  }

  function comparisonContent({ before, after, changes, deploymentDetailsIncomplete }) {
    const version = target => target.revision ? `r${target.revision}` : target.versionId;
    const groups = new Map();
    for (const change of before ? changes || [] : []) {
      if (!groups.has(change.group)) groups.set(change.group, []);
      groups.get(change.group).push(change);
    }
    return [
      h('dl', { key: 'context', className: 'ak-release-comparison-context' },
        h('div', null, h('dt', null, '发布前'), h('dd', null, before ? h('code', null, version(before)) : '无线上版本')),
        h('div', null, h('dt', null, '本次'), h('dd', null, h('code', null, version(after))))),
      !before ? Note({ key: 'state' }, '发布前尚无生效版本可供对比。')
        : changes === null ? Note({ key: 'state' }, '发布前或本次缺少冻结的 Agent 定义，无法比较。')
          : !changes.length ? Note({ key: 'state' }, '已记录的可对比配置一致。') : null,
      ...Array.from(groups, ([group, rows]) => changeGroup(group, rows)),
      before && changes !== null && deploymentDetailsIncomplete === true
        ? Note({ key: 'deployment' }, '部分历史版本缺少已核对的实例规格。') : null,
    ];
  }

  return function CloudReleaseComparison({ cloudAgentId, releaseId, generation, versionId }) {
    const [request, setRequest] = useState(null);
    const [result, setResult] = useState(null);
    const current = request && request.cloudAgentId === cloudAgentId && request.releaseId === releaseId
      && request.generation === generation && request.versionId === versionId ? request : null;
    const open = () => setRequest({ cloudAgentId, releaseId, generation, versionId });
    useEffect(() => {
      if (!current) return;
      const controller = new AbortController();
      async function read() {
        try {
          const value = await hostRemote.cloudReleaseComparison(current.cloudAgentId, current.releaseId, controller.signal);
          if (value?.releaseId !== current.releaseId || value?.generation !== current.generation
            || value.after?.releaseId !== current.releaseId || value.after?.generation !== current.generation
            || value.after?.versionId !== current.versionId
            || (value.before !== null && (!value.before?.versionId || value.before.generation >= current.generation))
            || (value.changes !== null && !Array.isArray(value.changes))) throw new Error('Release comparison mismatch');
          if (!controller.signal.aborted) setResult({ current, value });
        } catch {
          if (!controller.signal.aborted) setResult({ current, error: true });
        }
      }
      void read();
      return () => controller.abort();
    }, [current]);

    const status = current && result?.current === current ? result : null;
    const panelId = `studio-release-comparison-${cloudAgentId}-${releaseId}`;
    return h('div', { className: 'ak-release-comparison' },
      Button({ size: 'sm', variant: 'outline', 'aria-expanded': Boolean(current), 'aria-controls': panelId,
        onClick: () => current ? setRequest(null) : open() }, current ? '收起变更对比' : '变更对比'),
      h('div', { id: panelId, className: 'ak-release-comparison-content', hidden: !current },
        current && (!status ? Note({ role: 'status' }, '正在读取发布变更…')
          : status.error ? h('div', { className: 'ak-workbench-row' },
            Note({ role: 'alert', tone: 'warn' }, '暂时无法读取变更对比。'),
            Button({ size: 'sm', variant: 'ghost', onClick: open }, '重试'))
            : comparisonContent(status.value))));
  };
}
