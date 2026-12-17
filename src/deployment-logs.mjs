import { portableError } from './portable-resources.mjs';

const pageSize = 200;
const invalid = () => portableError('DEPLOYMENT_LOGS_INVALID', '实例日志的来源或分页信息无法核对');

export async function readDeploymentLogs(client, remote, instance, signal, release, range) {
  const agentId = remote.Basic.AgentId;
  const query = { LogType: 'Stdout', PageSize: pageSize, EndTime: Date.now(), ...(instance ? { Instance: instance } : {}) };
  if (range) {
    query.StartTime = range.startTime;
    query.EndTime = range.endTime;
  }
  if (release != null) {
    const { stepCode, startTime, endTime } = release;
    const validTime = value => Number.isSafeInteger(value) && value > 0;
    if (instance || (stepCode != null && (typeof stepCode !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(stepCode)))
      || (startTime != null && !validTime(startTime)) || (endTime != null && !validTime(endTime))
      || (startTime != null && endTime != null && startTime >= endTime) || (!stepCode && !startTime)) {
      throw portableError('INVALID_QUERY', '发布日志筛选条件无效');
    }
    if (stepCode) query.Keyword = stepCode;
    if (startTime) query.StartTime = startTime;
    if (endTime) query.EndTime = endTime;
  }
  async function page(number) {
    const { data } = await client.logs({ ...query, Page: number }, { signal });
    if (!Array.isArray(data?.Logs) || (data.AgentId && data.AgentId !== agentId) || (instance && data.Instance !== instance)
      || (data.Page != null && data.Page !== number) || !Number.isSafeInteger(data.Total) || data.Total < 0) throw invalid();
    return data;
  }
  const first = await page(1);
  const last = Math.ceil(first.Total / pageSize);
  let rows = first.Logs;
  if (last > 1) {
    const previous = first.Total % pageSize === 0 ? [] : last === 2 ? rows : (await page(last - 1)).Logs;
    rows = previous.concat((await page(last)).Logs);
  }
  const secrets = [remote.QuickAccess?.ApiKey, ...(remote.Advanced?.EnvironmentVariables || []).filter(row => row.IsSensitive).map(row => row.Value)]
    .filter(value => typeof value === 'string' && value.length >= 4).sort((a, b) => b.length - a.length);
  const lines = rows.slice(-pageSize).map(row => {
    let text = typeof row === 'string' ? row : String(row?.Content || row?.Message || row?.Log || '');
    for (const secret of secrets) text = text.split(secret).join('[已隐藏凭证]');
    return text.replace(/Bearer\s+[^\s"']+/gi, 'Bearer [已隐藏凭证]')
      .replace(/([?&](?:token|access_token|api_key|apiKey|key)=)[^&\s"'<>]+/gi, '$1[已隐藏凭证]').slice(0, 16000);
  });
  return { lines, total: first.Total, ...(range ? { range: { startTime: query.StartTime, endTime: query.EndTime } } : {}), ...(release ? { release: {
    stepCode: query.Keyword, startTime: query.StartTime, endTime: query.EndTime,
  } } : {}) };
}
