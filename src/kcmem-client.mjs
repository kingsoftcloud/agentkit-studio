/** KCMem has its own signed Milvus service. AICP DeleteMemory targets individual
 * KSMem entries and must never be used for these instances. */
import { randomUUID } from 'node:crypto';
import aws4 from 'aws4';
import { buildCloudHeaders, STUDIO_SOURCE_HEADERS } from './cloud-headers.mjs';
import { hostFetch } from './http-fetch.mjs';

const VERSION = '2026-03-14';
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };

export async function inspectKcmem({ fetchImpl = hostFetch, timeoutMs = 15000 }, policy, values, region, id, signal) {
  if (!values.cloudAccessKey || !values.cloudSecretKey) fail('CLOUD_CREDENTIALS_MISSING', '请先配置云端凭证');
  let origin = policy.publicMilvus;
  async function send(method, action, params) {
    const url = new URL('/memories', origin);
    url.search = new URLSearchParams({ Action: action, Version: VERSION, ...(method !== 'POST' && params) });
    const body = method === 'POST' ? JSON.stringify(params) : undefined;
    const headers = buildCloudHeaders({
      Accept: 'application/json', 'X-Ksc-Region': region, 'X-Ksc-Request-Id': randomUUID(),
      'X-Action': action, 'X-Version': VERSION, ...STUDIO_SOURCE_HEADERS,
      ...(body && { 'Content-Type': 'application/json' }),
    });
    if (values.cloudAccountId) headers['X-Ksc-Account-Id'] = values.cloudAccountId;
    if (values.cloudRegion?.toLowerCase() === 'pre-online') headers['X-KSC-CUSTOM-SOURCE'] = values.cloudCustomSource || 'pre';
    const signed = aws4.sign({ host: url.host, path: url.pathname + url.search, method, headers, region, service: 'milvus', body }, {
      accessKeyId: values.cloudAccessKey, secretAccessKey: values.cloudSecretKey, sessionToken: values.cloudSessionToken,
    });
    let response;
    let envelope;
    try {
      response = await fetchImpl(url, { method, headers: signed.headers, body, redirect: 'error',
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs) });
      envelope = await response.json();
    } catch {
      if (signal?.aborted) fail('REQUEST_CANCELLED', '请求已取消');
      fail('SERVER_UNAVAILABLE', method === 'GET' ? '未能读取 KCMem 详情' : '未收到 KCMem 回执，请先刷新核对');
    }
    // Only select the inner route on the read. Writes always use the route
    // that actually returned this account's exact instance and are never retried.
    if (method === 'GET' && origin === policy.publicMilvus && response.status === 403
      && envelope?.Error?.Code === 'InnerAccountCanOnlyAccessThroughIntranet') {
      if (!policy.innerMilvus) fail('CLOUD_ACCESS_DENIED', '当前账号需要内网访问。请为 Studio Host 配置 AGENTENGINE_INNER_MILVUS_URL 后重启。');
      origin = policy.innerMilvus;
      return send(method, action, params);
    }
    if (!response.ok || !envelope || envelope.Error || (envelope.Code != null && Number(envelope.Code) !== 0)) {
      if (response.status === 403) fail('CLOUD_ACCESS_DENIED', '当前账号没有此 KCMem 操作的权限');
      fail('SERVER_ACTION_FAILED', `KCMem 请求失败（${response.status}）`);
    }
    return envelope.Data ?? envelope;
  }

  const data = await send('GET', 'ListMemories', { MemoryId: id, Offset: 0, Limit: 1 });
  const row = data?.Memories?.[0];
  if (data?.Memories?.length !== 1 || row?.MemoryId !== id || (row.Region && row.Region !== region)) {
    fail('SERVER_INVALID_RESPONSE', '未在当前地域找到所选 KCMem 实例');
  }
  // The provider includes API keys and network configuration in this read.
  // Neither leaves this module.
  const record = {
    id, name: row.MemoryName, description: row.Description, status: row.StatusName || row.Status,
    region: row.Region, engine: row.Engine, version: row.EngineVersion, projectName: row.ProjectName,
    projectId: row.ProjectId, createdAt: row.MemoryCreateTime,
    agentCount: Array.isArray(row.AicpAgents) ? row.AicpAgents.length : undefined,
  };
  return { record, async save(operation, fields) {
    // The spelling of MemorieyIds and memorieyId is part of the 2026-03-14 wire contract.
    const result = operation === 'update'
      ? await send('POST', 'ModifyMemory', { MemoryId: id, ...fields })
      : await send('DELETE', 'DeleteMemory', { MemorieyIds: id });
    const item = result?.[0];
    if (result?.length !== 1 || (item?.MemoryId ?? item?.memorieyId) !== id
      || (item.Status ?? item.status) !== 'success') {
      fail('CLOUD_RESOURCE_UNCONFIRMED', '没有收到匹配的 KCMem 回执，请先刷新核对');
    }
  } };
}
