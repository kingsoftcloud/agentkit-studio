import { operationalCollection } from './operational-data.mjs';

const recentQuery = { source: 'all', sort: 'updated-desc', pageSize: 5, includeAvatars: false };

export async function readOverview(remote, signal, update) {
  const commit = patch => { if (!signal.aborted) update(patch); };
  async function read(readValue, success, failure) {
    try { commit(success(await readValue())); }
    catch (error) { commit(failure(error)); }
  }
  async function recentAgents() {
    const list = preferCached => remote.agentWorkbenchList({ ...recentQuery, preferCached }, signal);
    const show = (result, items) => commit({
      agentItems: items, agents: result?.total ?? items.length, catalogStatus: 'ready',
      warning: (result?.warnings || []).map(item => item.message).filter(Boolean).join(' '),
    });
    try {
      if (!remote.agentWorkbenchList) {
        const result = await remote.agents();
        show(result, result?.items || []);
        return;
      }
      let result = await list(true);
      show(result, result.items.map(row => row.agent));
      if (result.cached && !signal.aborted) {
        result = await list(false);
        show(result, result.items.map(row => row.agent));
      }
    } catch (error) {
      commit({ catalogStatus: 'error', warning: error?.message || 'Agent 列表暂不可读取' });
    }
  }
  await Promise.all([
    read(() => Promise.all([remote.health(signal), remote.bootstrap(signal)]), ([health, bootstrap]) => {
      const ready = health?.status === 'ok' && bootstrap?.workspaceReady !== false;
      return { status: ready ? 'ready' : 'error', error: ready ? '' : 'Host 工作区尚未就绪' };
    }, error => ({ status: 'error', error: error?.message || 'Host 不可达' })),
    recentAgents(),
    read(() => remote.runtimes(signal), result => ({ runtimeCatalog: result }), () => ({ runtimeError: true })),
    read(() => remote.tracesOverview('range=24h&includeCloudSummary=false', signal), traceOverview => ({ traceOverview, statsStatus: 'ready' }),
      () => ({ statsStatus: 'error' })),
    read(() => remote.traces('range=24h&limit=5', signal), result => ({ traces: operationalCollection(result, ['items', 'traces']), tracesStatus: 'ready' }),
      () => ({ tracesStatus: 'error' })),
    read(() => remote.schedules(undefined, 'local', signal), result => ({ schedules: operationalCollection(result), schedulesStatus: 'ready' }),
      () => ({ schedulesStatus: 'error' })),
  ]);
}
