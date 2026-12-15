import { AgentEngineError } from '../../server-client.mjs';

const traceFields = ['TraceId', 'SessionId', 'Name', 'StartedAt', 'DurationMs'];
const listFields = [...traceFields, 'RunStatus', 'AnomalyStatus', 'Version', 'VersionId', 'IsOnlineVersion'];
const nodeFields = ['ObservationId', 'ParentObservationId', 'Type', 'Name', 'StartedAt', 'EndedAt', 'Level', 'Model'];
const timeRanges = new Set(['LAST_HOUR', 'TODAY', 'YESTERDAY', 'LAST_7_DAYS', 'LAST_30_DAYS', 'CUSTOM']);
const nonempty = value => typeof value === 'string' && Boolean(value.trim());
const select = (record, fields) => Object.fromEntries(fields.map(field => [field, record[field]]));

function invalid() {
  throw new AgentEngineError('INVALID_ARGUMENT', '云端链路查询参数无效', { status: 400 });
}

function incompatible() {
  throw new AgentEngineError('SERVER_INVALID_RESPONSE', '云端观测数据与请求不匹配', { status: 502 });
}

// Go timestamps can carry nanoseconds. Keep the fractional tail when comparing
// a returned UTC window with the caller's original RFC 3339 offset.
function instant(value) {
  if (typeof value !== 'string') return null;
  const match = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.(\d{1,9}))?(?:Z|[+-]\d{2}:\d{2})$/.exec(value);
  const milliseconds = Date.parse(value);
  if (!match || !Number.isFinite(milliseconds)) return null;
  return BigInt(milliseconds) * 1000000n + BigInt((match[1] || '').padEnd(9, '0').slice(3));
}

function validWindow(start, end) {
  const from = instant(start);
  const to = instant(end);
  return from !== null && to !== null && from < to && to - from <= 31n * 86400n * 1000000000n;
}

function tokenUsage(value) {
  const usage = select(value, ['Input', 'Output', 'CacheRead', 'Total']);
  if (!Object.values(usage).every(n => Number.isSafeInteger(n) && n >= 0)) incompatible();
  return usage;
}

function requestParams(action, payload) {
  const { AgentId, Page = 1, PageSize = 20 } = payload || {};
  if (!nonempty(AgentId) || AgentId.startsWith('ar-local-') || !Number.isSafeInteger(Page) || Page < 1
      || !Number.isSafeInteger(PageSize) || PageSize < 1 || PageSize > 100) invalid();
  const params = { AgentId, Page, PageSize };
  if (action === 'ListAgentSessions') return params;
  if (action === 'GetAgentTrace') {
    const { TraceId, IncludeContent = false } = payload;
    if (!nonempty(TraceId) || typeof IncludeContent !== 'boolean') invalid();
    return { ...params, TraceId, IncludeContent };
  }
  const { TimeRange, OnlyAbnormal, SessionId, StartTime, EndTime } = payload;
  if (TimeRange !== undefined) {
    if (!timeRanges.has(TimeRange)) invalid();
    params.TimeRange = TimeRange;
  }
  for (const [field, allowed] of Object.entries({
    RunStatus: ['SUCCEEDED', 'FAILED', 'TIMEOUT', 'CANCELLED', 'RUNNING', 'QUEUED', 'UNKNOWN'],
    SortBy: ['DurationMs', 'StartedAt', 'EndedAt'], SortOrder: ['ASC', 'DESC'], IncludeUsage: [true, false],
  })) {
    if (payload[field] === undefined) continue;
    if (!allowed.includes(payload[field])) invalid();
    params[field] = payload[field];
  }
  if (OnlyAbnormal !== undefined) {
    if (typeof OnlyAbnormal !== 'boolean') invalid();
    params.OnlyAbnormal = OnlyAbnormal;
  }
  if (payload.TraceId !== undefined) {
    if (!nonempty(payload.TraceId)) invalid();
    params.TraceId = payload.TraceId;
  }
  if (SessionId !== undefined) {
    if (!nonempty(SessionId)) invalid();
    params.SessionId = SessionId;
  }
  if (TimeRange === 'CUSTOM' || StartTime !== undefined || EndTime !== undefined) {
    if ((TimeRange !== undefined && TimeRange !== 'CUSTOM') || !validWindow(StartTime, EndTime)) invalid();
    Object.assign(params, { StartTime, EndTime });
  }
  return params;
}

export async function readCloudAgentTracePage(clientPromise, action, payload, signal) {
  signal?.throwIfAborted();
  const params = requestParams(action, payload);
  const client = await clientPromise;
  signal?.throwIfAborted();
  if (!client) throw new AgentEngineError('CLOUD_OBSERVATION_UNAVAILABLE', '当前 Host 无法读取云端链路');
  const { data } = await client.action(action, params, { signal });
  signal?.throwIfAborted();
  if (data?.AgentId !== params.AgentId || data.Page !== params.Page || data.PageSize !== params.PageSize ||
      !Number.isSafeInteger(data.Total) || data.Total < 0 ||
      data.NextPage !== (data.Page < Math.ceil(data.Total / data.PageSize) ? data.Page + 1 : null)) incompatible();
  const page = select(data, ['AgentId', 'Page', 'PageSize', 'Total', 'NextPage']);
  if (action === 'ListAgentSessions') {
    const { Sessions } = data;
    if (!Array.isArray(Sessions) || Sessions.length > page.PageSize ||
        Sessions.some(row => !nonempty(row?.SessionId) || (row.Title !== null && typeof row.Title !== 'string')
          || instant(row.CreatedAt) === null || instant(row.UpdatedAt) === null)) incompatible();
    return { ...page, Sessions: Sessions.map(row => select(row, ['SessionId', 'Title', 'CreatedAt', 'UpdatedAt'])) };
  }
  if (action === 'ListAgentTraces') {
    const { StartTime, EndTime, Traces } = data;
    if (!validWindow(StartTime, EndTime) || (params.StartTime &&
        (instant(params.StartTime) !== instant(StartTime) || instant(params.EndTime) !== instant(EndTime))) ||
        !Array.isArray(Traces) || Traces.length > page.PageSize ||
        Traces.some(row => !nonempty(row?.TraceId) || (params.TraceId && row.TraceId !== params.TraceId)
          || (params.SessionId && row.SessionId !== params.SessionId))) incompatible();
    return { ...page, StartTime, EndTime, Traces: Traces.map(row => {
      const item = select(row, listFields);
      if (params.IncludeUsage && row.TokenUsage != null) item.TokenUsage = tokenUsage(row.TokenUsage);
      return item;
    }) };
  }
  const { Trace, Observations, ContentIncluded } = data;
  if (Trace?.TraceId !== params.TraceId || ContentIncluded !== params.IncludeContent ||
      !Array.isArray(Observations) || Observations.length > page.PageSize ||
      Observations.some(node => !nonempty(node?.ObservationId))) incompatible();
  // A structural read cannot carry content, including diagnostics which can
  // repeat model or tool output. Only an authorized content response can.
  const content = record => ({
    Input: ContentIncluded ? record.Input ?? null : null,
    Output: ContentIncluded ? record.Output ?? null : null,
  });
  return { ...page, ContentIncluded, Trace: { ...select(Trace, [...traceFields, 'InvocationId']), ...content(Trace) },
    Observations: Observations.map(node => {
      const item = select(node, nodeFields);
      for (const key of ['TurnNumber', 'StepNumber']) {
        if (Number.isSafeInteger(node[key]) && node[key] >= 0) item[key] = node[key];
      }
      if (node.TokenUsage != null) item.TokenUsage = tokenUsage(node.TokenUsage);
      return { ...item, StatusMessage: ContentIncluded ? node.StatusMessage ?? null : null, ...content(node) };
    }) };
}
