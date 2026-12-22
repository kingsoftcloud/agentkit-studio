import { hostFetch } from '../http-fetch.mjs';

/** Reuse the managed resource workload channel; no user API keys or new service. */
export class ManagedOAuthClient {
  constructor({ runtime, env, fetchImpl = hostFetch }) {
    this.runtime = runtime; this.env = env; this.fetch = fetchImpl;
  }
  async call(operation, payload = {}) {
    const { agentId, versionId, manifestSha256 } = this.runtime.identity;
    const origin = new URL(this.env.AGENTENGINE_RESOURCE_SERVER_URL);
    if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password || origin.pathname !== '/')
      throw Error('MCP_BROKER_URL_INVALID');
    const response = await this.fetch(new URL(`/agentengine/internal/v1/dsh/agents/${encodeURIComponent(agentId)}/oauth/${operation}`, origin), {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + this.env.AGENTKIT_RUNTIME_TOKEN,
        'X-AgentEngine-Target-Version-Id': versionId, 'X-AgentEngine-Manifest-Sha256': manifestSha256 },
      body: JSON.stringify(payload),
    });
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error(data.ReasonCode || data.detail || 'MCP_BROKER_FAILED'),
      { code: data.ReasonCode || data.detail || 'MCP_BROKER_FAILED', status: response.status });
    return data;
  }
}
