export const evaluationStates = {
  pending: ['等待中', 'warn'], queued: ['排队中', 'warn'], admitting: ['准备中', 'warn'],
  running: ['运行中', 'run'], succeeded: ['已完成', 'ok'], passed: ['已通过', 'ok'], completed: ['已完成', 'ok'],
  partial: ['部分通过', 'warn'], failed: ['失败', 'danger'], error: ['失败', 'danger'],
  skipped: ['已跳过', 'neutral'], interrupted: ['已中断', 'danger'], ready: ['可用', 'ok'],
};
const stateOf = row => String(row.status || '').toLowerCase();
export const evaluationActive = row => ['pending', 'queued', 'admitting', 'running'].includes(stateOf(row));
const startTime = row => Date.parse(row.startedAt) || Date.parse(row.createdAt) || 0;
const label = item => item?.metadata?.name || item?.name || item?.Name || item?.title || item?.Title || item?.displayName || item?.DisplayName;

function positiveInteger(value, fallback) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : fallback;
}

// The caller resolves Agent ownership before filtering or computing any totals.
export function pageEvaluationRuns(records, { page = 1, pageSize = 20, q, status, order, evalsetId } = {}) {
  const weekStart = new Date();
  weekStart.setHours(0, 0, 0, 0);
  weekStart.setDate(weekStart.getDate() - (weekStart.getDay() + 6) % 7);
  const stats = { total: records.length, thisWeek: 0, active: 0, failed: 0 };
  const statuses = new Set(), matching = [];
  const query = String(q || '').trim().toLowerCase(), filter = String(status || '').toLowerCase();
  for (const row of records) {
    const state = stateOf(row);
    if (state) statuses.add(state);
    if (Date.parse(row.createdAt) >= weekStart.getTime()) stats.thisWeek++;
    if (evaluationActive(row)) stats.active++;
    if (state === 'failed' || state === 'error') stats.failed++;
    if ((evalsetId && row.evalsetId !== evalsetId) || (filter && filter !== 'all' && state !== filter)) continue;
    if (query && ![row.id, row.runId, label(row), row.evalsetId, row.evalsetName, label(row.evalset), row.targetId,
      row.target?.id, label(row.target), row.sourceFormat, evaluationStates[state]?.[0], state, row.createdAt]
      .some(field => String(field ?? '').toLowerCase().includes(query))) continue;
    matching.push(row);
  }
  const direction = order === 'asc' ? 1 : -1;
  matching.sort((a, b) => direction * (startTime(a) - startTime(b) || String(a.id ?? a.runId).localeCompare(String(b.id ?? b.runId))));
  const size = Math.min(100, positiveInteger(pageSize, 20));
  const current = Math.min(positiveInteger(page, 1), Math.max(1, Math.ceil(matching.length / size)));
  return { items: matching.slice((current - 1) * size, current * size), total: matching.length, page: current,
    pageSize: size, stats, statuses: [...statuses].sort() };
}
