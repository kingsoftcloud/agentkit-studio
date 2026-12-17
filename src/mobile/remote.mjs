import { RemoteStreamMuxClient } from '@deepseek-ai/dsh-api-gateway/src/client/stream-client.ts';
import { cloudSessionListItem, cloudSessionPromptPreview, createCloudSessionRoutes } from '../cloud-session-operations.mjs';
import { EXECUTION_MODES } from '../execution-policy.mjs';
import { desktopHostOrigin, desktopHostPattern, mobileConfirmationPattern, mobilePairingCodePattern } from '../studio-relay/pairing-contract.mjs';

const api = '/agentengine/mobile/v1';
const identifier = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const studioId = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const readActions = new Set(['GetSession', 'ListSessions', 'ListSessionEvents', 'ListSessionMessages', 'GetExecutionPolicy']);

function readDeadline(signal) {
  const timeout = AbortSignal.timeout(10_000);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function error(status, code) {
  return Object.assign(new Error(code || `请求失败（${status}）`), { code, status });
}

function parseUrl(value) {
  try { return new URL(value); }
  catch { return null; }
}

// Runtime readiness can briefly lag while switching Agents. Restrict retries
// to the read-only policy lookup. Never retry a run or a decision here.
async function readExecutionPolicy(action, signal) {
  const delays = [650, 1800];
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    try { return await action('GetExecutionPolicy', {}, { signal }); }
    catch (err) {
      if (attempt >= delays.length || ![502, 503, 504].includes(err?.status)) throw err;
      signal?.throwIfAborted();
      await new Promise(resolve => {
        const onAbort = () => { clearTimeout(timer); resolve(); };
        const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, delays[attempt]);
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    }
  }
}

export function createMobileRemote({ origin = location.origin, doFetch = globalThis.fetch,
  openSocket = url => new WebSocket(url) } = {}) {
  const targets = new Set();
  const studios = new Map();

  function request(path, body, signal, accept = 'application/json') {
    return doFetch(new URL(api + path, origin), {
      method: 'POST', credentials: 'same-origin', redirect: 'error', signal,
      headers: { 'content-type': 'application/json', accept }, body: JSON.stringify(body),
    });
  }

  async function reply(response) {
    return response.json().catch(() => null);
  }

  async function value(response) {
    const data = await reply(response);
    if (!response.ok) throw error(response.status, data?.ReasonCode);
    if (!data || typeof data !== 'object') throw error(502, 'MOBILE_RESPONSE_INVALID');
    return data;
  }

  function agentPath(agentId) {
    if (!identifier.test(agentId) || !targets.has(agentId)) throw error(404, 'CLOUD_SESSION_NOT_FOUND');
    return '/agents/' + encodeURIComponent(agentId);
  }

  function cloud(agentId) {
    const path = agentPath(agentId);
    async function action(name, payload, { signal } = {}) {
      const response = await request(`${path}/actions/${name}`, { ...payload, AgentId: agentId },
        readActions.has(name) ? readDeadline(signal) : signal);
      const result = await value(response);
      if (result.Code !== 0 || !result.Data || typeof result.Data !== 'object') {
        throw error(result.Code || 502, result.ReasonCode);
      }
      return { data: result.Data };
    }

    return {
      getAgent: async () => ({ managedRuntime: true, spec: { runtime: { type: 'dsh-native' } } }),
      action,
      async streamAction(name, payload, { signal } = {}) {
        const response = await request(`${path}/actions/${name}`, { ...payload, AgentId: agentId }, signal, 'text/event-stream');
        if (response.ok && response.body && response.headers.get('content-type')?.startsWith('text/event-stream')) return response;
        const result = await reply(response);
        const policyDenied = Number(result?.Code) === 403 && result?.Message === 'RUNTIME_PERMISSION_MODE_DENIED';
        throw error(response.ok ? 502 : response.status, result?.ReasonCode || (policyDenied ? result.Message : undefined));
      },
    };
  }

  const operation = endpoint => async ({ carrier: _carrier, ...payload }, signal) => {
    const handler = createCloudSessionRoutes({ serverClientPromise: Promise.resolve(cloud(payload.agentId)) });
    return (await handler(endpoint, payload, signal)).value;
  };

  return {
    async claim(code, confirmationCode, signal) {
      if (typeof code !== 'string' || !mobilePairingCodePattern.test(code)
        || typeof confirmationCode !== 'string' || !mobileConfirmationPattern.test(confirmationCode)) throw error(400, '配对码无效');
      const response = await request('/pair', { code, confirmationCode }, signal);
      if (response.status !== 204) throw error(response.status);
    },
    async targets(signal) {
      const data = await value(await request('/targets', {}, readDeadline(signal)));
      if (!Array.isArray(data.targets)) throw error(502, 'MOBILE_RESPONSE_INVALID');
      targets.clear();
      studios.clear();
      return data.targets.filter(target => {
        if (typeof target?.id !== 'string') return false;
        if (target.kind === 'cloud' && identifier.test(target.id)) {
          targets.add(target.id);
          return true;
        }
        if (target.kind !== 'studio' || !studioId.test(target.id) || typeof target.origin !== 'string') return false;
        const entry = parseUrl(target.origin);
        if (!entry || entry.protocol !== 'https:' || entry.origin !== target.origin || entry.origin === origin) return false;
        if (desktopHostPattern.test(target.id) && entry.origin !== desktopHostOrigin(target.id, origin)) return false;
        studios.set(target.id, entry.origin);
        return true;
      });
    },
    async launchStudio(id, signal) {
      const expected = studios.get(id);
      if (!expected) throw error(404, 'STUDIO_HOST_UNAVAILABLE');
      const data = await value(await request(`/studios/${id}/launch`, {}, signal));
      const entry = typeof data.url === 'string' ? parseUrl(data.url) : null;
      if (!entry || entry.origin !== expected || entry.pathname !== '/_studio/launch' || entry.search
        || entry.username || entry.password || !mobilePairingCodePattern.test(entry.hash.slice(1))) {
        throw error(502, 'STUDIO_LAUNCH_INVALID');
      }
      return entry.href;
    },
    async signOut(signal) {
      const response = await request('/revoke', {}, signal);
      if (response.status !== 204) throw error(response.status);
      targets.clear();
      studios.clear();
    },
    async createCloudSession({ agentId }, signal) {
      const { data } = await cloud(agentId).action('CreateSession', {}, { signal });
      if (typeof data.Session?.SessionId !== 'string' || !identifier.test(data.Session.SessionId) || data.Session.AgentId !== agentId) {
        throw error(502, 'CLOUD_SESSION_CREATION_UNCONFIRMED');
      }
      return cloudSessionListItem(data.Session);
    },
    async cloudExecutionPolicy({ agentId }, signal) {
      const { data } = await readExecutionPolicy(cloud(agentId).action, signal);
      const policy = data.ExecutionPolicy;
      if (data.AgentId !== agentId || policy?.Format !== 'agentkit.execution-policy/v1' || !Array.isArray(policy.Modes)) return null;
      const modes = EXECUTION_MODES.filter(mode => policy.Modes.includes(mode));
      return modes.includes(policy.DefaultMode) ? { modes, defaultMode: policy.DefaultMode } : null;
    },
    managedCloudSessions: operation('agents/cloud-sessions'),
    async cloudSessionSummary({ agentId, sessionId }, signal) {
      if (typeof sessionId !== 'string' || !identifier.test(sessionId)) throw error(400, 'INVALID_SESSION_ID');
      const { data } = await cloud(agentId).action('GetSession', { SessionId: sessionId }, { signal });
      if (data.Session?.AgentId !== agentId || data.Session.SessionId !== sessionId) {
        throw error(404, 'CLOUD_SESSION_NOT_FOUND');
      }
      return cloudSessionListItem(data.Session);
    },
    async cloudSessionTitlePreview({ agentId, sessionId }, signal) {
      if (typeof sessionId !== 'string' || !identifier.test(sessionId)) throw error(400, 'INVALID_SESSION_ID');
      const { data } = await cloud(agentId).action('ListSessionMessages', { SessionId: sessionId, Limit: 6, AfterSeqId: 0,
        IncludeReasoning: false, IncludeToolEvents: false, IncludeAttachments: false }, { signal });
      if (data.SessionId !== sessionId || !Array.isArray(data.Messages)) throw error(502, 'CLOUD_SESSION_HISTORY_INVALID');
      const firstInput = data.Messages.find(row => row?.SessionId === sessionId && row.Role === 'user'
        && typeof row.Content?.text === 'string' && row.Content.text.trim());
      return cloudSessionPromptPreview(firstInput?.Content.text);
    },
    cloudSession: operation('agents/cloud-session'),
    sendCloudSession: operation('agents/cloud-session-send'),
    cancelCloudSession: operation('agents/cloud-session-cancel'),
    decideCloudSessionApproval: operation('agents/cloud-session-approval'),
    async observeCloudNativeDsh({ agentId, sessionId, after }, signal) {
      const path = agentPath(agentId);
      const response = await value(await request(`${path}/native/GetNativeDshAddress`, { AgentId: agentId, SessionId: sessionId }, readDeadline(signal)));
      const address = response.Data?.Address;
      if (response.Code !== 0 || response.Data?.SessionId !== sessionId || address?.kind !== 'session'
        || typeof address.sessionId !== 'string' || !identifier.test(address.sessionId)) {
        throw error(502, 'STUDIO_NATIVE_DSH_ADDRESS_INVALID');
      }
      const url = new URL(`${api}${path}/remote.mux`, origin);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      url.searchParams.set('session_id', sessionId);
      const mux = new RemoteStreamMuxClient(() => openSocket(url.href));
      const timeout = AbortSignal.timeout(8000);
      const observation = signal ? AbortSignal.any([signal, timeout]) : timeout;
      let latest;
      mux.start();
      try {
        for await (const item of mux.open('session/observeState', { args: { request: { sessionId: address.sessionId } } }, observation)) {
          if (!Number.isSafeInteger(item?.cursor) || item.cursor < -1 || typeof item.active !== 'boolean'
            || typeof item.running !== 'boolean') throw error(502, 'STUDIO_NATIVE_DSH_FRAME_INVALID');
          latest = { available: true, cursor: item.cursor, active: item.active, running: item.running };
          if (after !== item.cursor) return latest;
        }
      } catch (cause) {
        signal?.throwIfAborted();
        if (!timeout.aborted || !latest) throw cause;
      } finally {
        await mux.close();
      }
      if (!latest) throw error(502, 'STUDIO_NATIVE_DSH_OBSERVATION_UNAVAILABLE');
      return latest;
    },
  };
}
