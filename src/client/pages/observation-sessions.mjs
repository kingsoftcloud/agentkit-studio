import { createAgentTableControls } from '../components/agent-table.mjs';
import { createFormKit } from '../components/form-kit.mjs';
import { cloudObservationError } from '../state/cloud-trace.mjs';
import { operationalDate } from '../state/operational-data.mjs';

export function createObservationSessions({ ui, hostRemote }) {
  const { React: { createElement: h, useState, useEffect }, OperationalTable } = ui;
  const { Table, Refresh, Pager } = createAgentTableControls(ui);
  const { Button } = createFormKit(ui);
  return function SessionPicker({ agentId, onSelect, onBack, onOpen, onTurns, navigation }) {
    const [query, setQuery] = useState({ Page: 1, PageSize: 20 });
    const [result, setResult] = useState(null);
    const current = result?.query === query ? result : null;
    const data = current?.data;
    useEffect(() => {
      const controller = new AbortController();
      async function load() {
        try {
          const page = await hostRemote.cloudAgentSessions({ AgentId: agentId, ...query }, controller.signal);
          if (controller.signal.aborted) return;
          if (page?.AgentId !== agentId || page.Page !== query.Page || page.PageSize !== query.PageSize || !Array.isArray(page.Sessions)) {
            throw new Error('返回的会话列表与当前查询不匹配。');
          }
          const last = Math.max(1, Math.ceil(page.Total / page.PageSize));
          if (page.Page > last) setQuery({ ...query, Page: last });
          else setResult({ query, data: page });
        } catch (error) {
          if (!controller.signal.aborted) setResult({ query, error: cloudObservationError(error, '无法读取云端会话。') });
        }
      }
      void load();
      return () => controller.abort();
    }, [agentId, query]);

    const refresh = () => setQuery({ ...query });
    const rows = data?.Sessions || [];
    const error = current?.error && h('div', { role: 'alert', className: 'ak-cloud-trace-message' }, current.error,
      Button({ variant: 'outline', size: 'sm', onClick: refresh }, '重试'));
    const pager = data && h(Pager, { page: data.Page, pageSize: data.PageSize, total: data.Total, label: onOpen ? '云端会话' : '观测会话',
      onChange: Page => setQuery({ ...query, Page }), onSizeChange: PageSize => setQuery({ Page: 1, PageSize }) });
    const sessionLink = row => h('button', { type: 'button', title: row.SessionId,
      className: onOpen ? 'ak-cloud-trace-link ak-cloud-session-title' : 'ak-cloud-trace-link',
      onClick: () => onOpen ? onOpen(row) : onSelect(row.SessionId) }, row.SessionId);
    const created = row => operationalDate(row.CreatedAt);
    const updated = row => operationalDate(row.UpdatedAt);
    if (onOpen) return h('div', { className: 'ak-observe ak-observe-workbench' },
      h('section', { className: 'ak-observe-native', 'aria-label': '云端会话列表' },
        h('div', { className: navigation ? 'ak-cloud-run-header' : 'ak-observe-workbench-toolbar' },
          navigation || h('h3', { style: { margin: 0, fontSize: '14px', flex: 1 } }, '云端会话列表'),
          onTurns && Button({ variant: 'outline', size: 'sm', onClick: onTurns }, '运行记录'),
          Refresh({ label: '刷新云端会话', onClick: refresh })),
        error || h(OperationalTable, { rows, empty: data ? '暂无云端会话' : '正在读取云端会话…', columns: [
          { id: 'session', label: '会话 ID', cell: sessionLink },
          { id: 'created', label: '创建时间', cell: created },
          { id: 'updated', label: '最近活动', cell: updated },
          { id: 'open', label: '操作', cell: row => Button({ variant: 'outline', size: 'sm',
            onClick: () => onOpen(row) }, '查看详情') },
        ] }), pager));
    return h('section', { className: 'ak-observe-table', 'aria-label': '选择观测会话' },
      h('div', { className: 'ak-observe-workbench-toolbar' },
        Button({ variant: 'outline', size: 'sm', onClick: onBack }, '返回链路列表'),
        h('span', { className: 'ak-cloud-session-hint' }, '选择会话，查看当前时间范围内的链路'),
        Refresh({ label: '刷新会话列表', onClick: refresh })),
      error || Table({ label: '观测会话列表', className: 'studio-tbl ak-cloud-session-table', rows, rowKey: row => row.SessionId,
        busy: !data, columns: [
          ['会话 ID', row => h(ui.React.Fragment, null, sessionLink(row), row.Title && h('small', { title: row.Title }, row.Title))],
          ['创建时间', created], ['最近更新', updated],
        ],
        empty: h('div', { className: 'ak-cloud-trace-message', role: 'status' }, data ? '暂无可查看的会话。' : '正在读取会话…') }),
      pager);
  };
}
