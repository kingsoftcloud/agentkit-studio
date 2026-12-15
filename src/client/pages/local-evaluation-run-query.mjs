import { pageEvaluationRuns } from '../../evaluation-run-list.mjs';
import { operationalCollection, operationalId } from '../state/operational-data.mjs';

const initialQuery = { page: 1, pageSize: 20, q: '', status: 'all', order: 'desc' };

export function createLocalEvaluationRunQuery({ React: { useState, useEffect }, hostRemote, window, document }) {
  return function useLocalEvaluationRunQuery(agentId, targets) {
    const [query, setQuery] = useState(initialQuery);
    const [revision, setRevision] = useState(0);
    const [result, setResult] = useState(null);
    const [busy, setBusy] = useState(false);
    const [failure, setFailure] = useState(null);
    const base = new URLSearchParams({ agentId: agentId || '', view: 'summary' }).toString();
    const params = new URLSearchParams(base);
    params.set('page', query.page);
    params.set('pageSize', query.pageSize);
    params.set('order', query.order);
    if (query.q.trim()) params.set('q', query.q.trim());
    if (query.status !== 'all') params.set('status', query.status);
    const legacy = result?.agentId === agentId && result?.legacy;
    const key = legacy ? base : params.toString();

    useEffect(() => {
      if (!agentId) return;
      if (result?.key === key && result.revision === revision) {
        setBusy(false);
        setFailure(null);
        return;
      }
      const controller = new AbortController();
      setBusy(true);
      setFailure(null);
      async function read() {
        try {
          let payload = await hostRemote.evaluationRuns(key, controller.signal);
          if (controller.signal.aborted) return;
          const unpaged = !Number.isInteger(payload?.page);
          if (unpaged && !legacy && (params.has('q') || params.has('status'))) {
            payload = await hostRemote.evaluationRuns(base, controller.signal);
          }
          if (controller.signal.aborted) return;
          if (unpaged) {
            setResult({ agentId, key: base, payload, revision, legacy: true });
          } else {
            if (payload.items.some(row => row.agentId && row.agentId !== agentId)) throw new Error('运行记录与当前 Agent 不匹配。');
            params.set('page', payload.page);
            setResult({ agentId, key: params.toString(), payload, revision });
            if (payload.page !== query.page) setQuery(previous => previous === query ? { ...previous, page: payload.page } : previous);
          }
        } catch (error) {
          if (!controller.signal.aborted) setFailure({ key, message: error?.message || '运行记录读取失败。' });
        } finally {
          if (!controller.signal.aborted) setBusy(false);
        }
      }
      void read();
      return () => controller.abort();
    }, [agentId, key, revision]);

    const payload = result?.agentId === agentId ? result?.payload : null;
    const builds = new Set(targets.map(target => operationalId(target)));
    const owned = operationalCollection(payload, ['items', 'runs', 'evaluationRuns'])
      .filter(row => row.agentId ? row.agentId === agentId : builds.has(row.targetId || row.target?.id));
    // Older HTTP Hosts return the whole collection without page metadata.
    const data = legacy ? pageEvaluationRuns(owned, query) : payload;
    const current = result?.key === key;
    const active = data?.stats?.active || 0;
    const refresh = () => setRevision(n => n + 1);
    useEffect(() => {
      if (!agentId || busy || !active) return;
      const timer = window.setInterval(() => { if (!document.hidden) refresh(); }, 4000);
      return () => window.clearInterval(timer);
    }, [agentId, active, busy]);

    return {
      query, change: patch => setQuery(previous => ({ ...previous, page: 1, ...patch })),
      refresh, reset: () => { setQuery(initialQuery); refresh(); },
      rows: current ? (legacy ? data.items : owned) : [], page: current ? data?.page ?? query.page : query.page,
      total: data?.total ?? 0, stats: data?.stats, statuses: data?.statuses || [],
      loading: busy || (!current && failure?.key !== key), pendingPage: !current,
      error: failure?.key === key ? failure.message : '',
    };
  };
}
