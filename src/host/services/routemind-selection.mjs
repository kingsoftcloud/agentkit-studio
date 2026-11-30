import { normalizeModelEndpoint } from '../../model-endpoint.mjs';
import { modelCategory } from '../../model-cards.mjs';

const routingError = (code, message, status) => Object.assign(new Error(message), { code, status });

function isStarFlow(profile) {
  try { return new URL(normalizeModelEndpoint(profile.baseUrl, profile.provider)).hostname === 'kspmas.ksyun.com'; }
  catch { return false; }
}

export async function selectRouteMindModel({ input, signal, gateway, profiles, resolveProfile, readCatalog, fetchImpl }) {
  const enabled = profiles.filter(profile => profile.enabled !== false && isStarFlow(profile));
  const resolved = (await Promise.allSettled(enabled.map(profile => resolveProfile(profile.id))))
    .filter(item => item.status === 'fulfilled').map(item => item.value);
  const byModel = new Map(resolved.map(profile => [profile.modelName, profile]));
  const disabled = new Set(profiles.filter(profile => profile.enabled === false && isStarFlow(profile)).map(profile => profile.modelName));
  // One credentialed directory read per connection. Every candidate is bound to
  // the concrete connection that supplied it, including models not saved individually.
  const connections = new Map();
  for (const profile of resolved) {
    const key = profile.connectionId || profile.baseUrl + '\0' + profile.credentialName;
    if (!connections.has(key) || profile.default) connections.set(key, profile);
  }
  const catalogs = await Promise.all([...connections.values()].map(async profile => ({
    profile, snapshot: await readCatalog(profile).catch(() => null),
  })));
  for (const { profile, snapshot } of catalogs) {
    for (const item of snapshot?.raw ?? []) {
      if (byModel.has(item.id) || disabled.has(item.id) || modelCategory(item.id, item.output_modalities) !== 'chat') continue;
      // A sibling model inherits the connection and credentials. Per-model
      // effort, parameter and output overrides belong to the saved selection.
      byModel.set(item.id, { modelName: item.id, provider: profile.provider, baseUrl: profile.baseUrl,
        apiKey: profile.apiKey, headers: profile.headers, requestTimeoutMs: profile.requestTimeoutMs });
    }
  }
  signal?.throwIfAborted();
  if (!byModel.size) throw routingError('ROUTEMIND_NO_CANDIDATES', '请先在「模型与凭证」配置可用的星流模型。', 409);

  const serialized = JSON.stringify([input.messages ?? input.input ?? [], input.instructions ?? '', input.tools ?? []]);
  const output = input.max_completion_tokens ?? input.max_output_tokens ?? input.max_tokens;
  const payload = { currency: 'CNY', candidateIds: [...byModel.keys()].sort().slice(0, 128),
    minimumScores: input.tools?.length ? { toolUse: 55 } : { toolAssistedReasoning: 40 },
    estimatedTokens: { input: Math.max(1, Math.ceil(serialized.length / 3)),
      output: Number.isSafeInteger(output) && output > 0 ? output : 2048 } };

  const timeout = AbortSignal.timeout(8000);
  let result;
  try {
    const response = await fetchImpl(gateway.baseUrl + '/route', {
      method: 'POST', redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { 'Content-Type': 'application/json', ...(gateway.apiKey ? { Authorization: 'Bearer ' + gateway.apiKey } : {}) },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('RouteMind decision request failed');
    }
    result = await response.json();
  } catch {
    signal?.throwIfAborted();
    throw routingError('ROUTEMIND_DECISION_UNAVAILABLE', 'RouteMind 选模服务暂不可用，请检查 /v1/route 连接。', 502);
  }
  if (result?.status === 'no-eligible-model') {
    throw routingError('ROUTEMIND_NO_ELIGIBLE_MODEL', '当前可用的星流模型未达到这次任务的能力要求。', 422);
  }
  if (result?.status !== 'selected' || !payload.candidateIds.includes(result.modelId)) {
    throw routingError('ROUTEMIND_DECISION_INVALID', 'RouteMind 返回了不可用的模型。', 502);
  }
  return byModel.get(result.modelId);
}
