import { MCP_AUTHORIZATION, readManagedAdmission } from './oauth-harness/managed.mjs';
/** AgentEngine metadata Actions over one installed DSH runtime. */
import { assertKsxcCatalogModel } from './providers/ksxc-runtime.mjs';
import { randomUUID } from 'node:crypto';
import { createManagedSessionRegistry, managedSessionKey } from './managed-session-registry.mjs';
import { managedIdentityHeaders, managedRuntimePrincipal } from './managed-runtime-identity.mjs';
import { createManagedDshRemote } from './managed-dsh-remote.mjs';
import { readManagedSessionMessages, readManagedSessionEvents } from './managed-session-history.mjs';
import { runtimeError } from './runtime-responses-contract.mjs';
import { isManagedRuntimeType } from './runtime-types.mjs';
import { managedRuntimeBootstrap } from './managed-runtime-capabilities.mjs';
import { businessInvocationId, normalizeBusinessInvocation } from './providers/business-invocation-context.mjs';

const BUSINESS_USER_INPUT = '__agentkit_business_user_id';
const BUSINESS_SESSION_INPUT = '__agentkit_business_session_id';
const TURN_STATUS_CONTRACT = 'agentengine.dsh-session-turn-status/v1';
const MAX_TURN_STATUS_SESSIONS = 50;
const MAX_TURN_STATUS_JOURNAL_BYTES = 256 * 1024;
const MAX_TURN_STATUS_JOURNAL_EVENTS = 2048;
const terminalTurnStatuses = new Map([
  ['completed', 'completed'], ['aborted', 'cancelled'], ['blocked', 'failed'], ['error', 'failed'],
  ['max-tokens', 'failed'], ['interrupted', 'failed'],
]);

/** Accept the Responses compatibility input for one approval decision. */
function approvalResponseItem(value) {
  if (!Array.isArray(value) || value.length !== 1 || !value[0] || typeof value[0] !== 'object') return null;
  const item = value[0];
  if (item.type !== 'mcp_approval_response') return null;
  const fields = Object.keys(item);
  if (fields.some(key => !['type', 'approval_request_id', 'approve'].includes(key))
    || typeof item.approval_request_id !== 'string' || !/^appr_[a-f0-9]{32}$/.test(item.approval_request_id)
    || typeof item.approve !== 'boolean') throw runtimeError('RESPONSES_APPROVAL_RESPONSE_INVALID');
  return { requestId: item.approval_request_id, approve: item.approve };
}

export async function createManagedRuntimeActions({ ctx, runtime, admit, model, models, ksxcRuntime, managedResourceContext, directory, approval, executionPolicy, allowedPermissionModes, oauth, env = process.env }) {
  const ksxc = runtime.identity.runtimeName === 'ksxc';
  const registry = await createManagedSessionRegistry(directory);
  const controller = ctx.get('sessionController'), sessions = ctx.get('sessions'), persistence = ctx.get('sessionPersistence');
  if (!controller || !sessions || !persistence) throw runtimeError('RUNTIME_SESSION_PERSISTENCE_REQUIRED', 503);
  const nativeDsh = runtime.identity.runtimeName === 'dsh-native' && env.AGENTKIT_MANAGED_DSH_REMOTE === '1'
    ? createManagedDshRemote(ctx) : null;
  const retiring = new Set();
  const declaredMcp = runtime.declaration?.resources?.mcp_servers;
  // A deployment can require business user attribution for its MCP bindings.
  // BusinessSessionId is optional and never participates in session routing.
  const requiresBusinessIdentity = Array.isArray(declaredMcp) && declaredMcp.length > 0
    && /^(?:1|true|yes|on|require|required)$/i.test(String(env?.AGENTKIT_MCP_BUSINESS_IDENTITY ?? '').trim());
  let cancelSession = () => {}, cancelRun = () => false, readActiveRun = () => undefined;
  function principal(headers, input = {}) {
    if ((input.AgentId && input.AgentId !== runtime.identity.agentId) || (headers['x-auth-agent-id'] && headers['x-auth-agent-id'] !== runtime.identity.agentId)) throw runtimeError('RUNTIME_AGENT_NOT_FOUND', 404);
    return managedRuntimePrincipal(headers);
  }
  function isKsxcAgentKeyCaller(owner, { direct = false, action = false } = {}) {
    if (!ksxc || owner.subjectType === 'user') return false;
    if (owner.subjectType === 'account' && (
      (direct && owner.identityNamespace === 'kscloud-iam' && owner.subjectId === owner.tenantId)
      || (action && owner.identityNamespace === 'agentengine-ksxc-agent-key' && owner.subjectId === runtime.identity.agentId)
    )) return true;
    throw runtimeError('KSXC_CALLER_REQUIRED', 401);
  }
  function sessionOwner(caller, headers, agentKeyCaller) {
    if (!agentKeyCaller || caller.identityNamespace !== 'agentengine-ksxc-agent-key') return caller;
    // Both Agent Key ingresses own the same native account sessions. Keep the
    // canonical Action identity as the authority for its signed model permit.
    return managedRuntimePrincipal({ ...headers, [managedIdentityHeaders.identity_namespace]: 'kscloud-iam',
      [managedIdentityHeaders.subject_id]: caller.tenantId });
  }
  async function withKsxcPermit(owner, headers, signal, agentKeyCaller, read) {
    if (!ksxcRuntime || (agentKeyCaller && !managedResourceContext)) throw runtimeError('KSXC_HOST_UNAVAILABLE', 503);
    try { return await (managedResourceContext ? managedResourceContext.run({ headers, subjectDigest: owner.digest, signal, agentKeyCaller }, read) : read()); }
    catch (error) {
      if (['KSXC_CONNECTION_REQUIRED', 'KSXC_CONNECTION_EXPIRED', 'KSXC_EXPLICIT_AUTH_REQUIRED', 'KSXC_EXPLICIT_AUTH_REJECTED', 'KSXC_MODEL_FORBIDDEN', 'KSXC_CALLER_REQUIRED',
        'KSXC_CALLER_PERMIT_REQUIRED', 'KSXC_CALLER_PERMIT_STALE', 'KSXC_RELEASE_DISABLED', 'KSXC_TARGET_VERSION_UNAVAILABLE'].includes(error?.code)) {
        throw runtimeError(error.code, error.status || 403);
      }
      throw runtimeError('KSXC_CATALOG_UNAVAILABLE', 503);
    }
  }
  function ksxcModels(owner, headers, signal, agentKeyCaller) {
    return withKsxcPermit(owner, headers, signal, agentKeyCaller,
      () => ksxcRuntime.listModels({ userId: owner.userId, signal }));
  }
  async function authorizeAgentKey(owner, headers, signal) {
    if (!ksxcRuntime?.authorizeConnection) throw runtimeError('KSXC_HOST_UNAVAILABLE', 503);
    await withKsxcPermit(owner, headers, signal, true,
      () => ksxcRuntime.authorizeConnection({ userId: owner.userId, signal }));
  }
  async function requireSession(id, owner, { deleting = false } = {}) {
    const record = await registry.read(id);
    // Session identity is Agent-scoped, not Version-scoped: an accepted
    // UpdateAgent mints a new VersionId while the DSH transcript and this
    // registry stay on the same Agent state root. The Hosted UI must keep
    // listing and opening sessions recorded by an earlier version.
    if (!record || record.owner !== owner.digest) throw runtimeError('RUNTIME_SESSION_NOT_FOUND', 404);
    if (record.phase === 'deleted') throw runtimeError('RUNTIME_SESSION_NOT_FOUND', 404);
    if (!deleting && (retiring.has(record.nativeSessionId) || record.phase !== 'ready')) throw runtimeError('RUNTIME_SESSION_UNAVAILABLE', 409);
    return record;
  }
  async function requireNativeDshSession(request, headers, fields = []) {
    if (!nativeDsh) throw runtimeError('RUNTIME_ACTION_UNSUPPORTED', 404);
    if (!request || typeof request !== 'object' || Array.isArray(request)
      || Object.keys(request).some(key => !['AgentId', 'SessionId', ...fields].includes(key))
      || request.AgentId !== runtime.identity.agentId || !managedSessionKey(request.SessionId)) {
      throw runtimeError('RUNTIME_ACTION_INPUT_UNSUPPORTED');
    }
    return requireSession(request.SessionId, principal(headers, request));
  }
  async function ownedNativeSessionId(nativeId, owner) {
    return (await registry.list()).find(item => item.nativeSessionId === nativeId && item.owner === owner.digest)?.sessionId;
  }
  function parseForOwner(responses, input, headers, owner) {
    return responses.parseManaged(input, headers, { principal: owner.key, findNativeSession: async label => {
      const record = await registry.read(label);
      return record?.owner === owner.digest ? record.nativeSessionId : undefined;
    } });
  }
  async function flush(nativeId) {
    const live = sessions.get(nativeId);
    if (live && !await sessions.flush(live)) throw runtimeError('RUNTIME_SESSION_PERSISTENCE_REQUIRED', 503);
  }
  async function settle(nativeId) {
    const agent = ctx.get('agents').list().find(item => item.session.id === nativeId);
    if (agent) {
      let timer;
      try { await Promise.race([agent.whenIdle(), new Promise((_, reject) => {
        timer = setTimeout(() => reject(runtimeError('RUNTIME_TERMINAL_UNCONFIRMED', 503)), 20000); timer.unref();
      })]); } finally { clearTimeout(timer); }
    }
    await flush(nativeId);
  }
  async function ensure(id, nativeId, owner, signal, { businessUserId, businessSessionId, requireBusinessUser = false } = {}) {
    return registry.serial(id, async () => {
      let record = await registry.read(id);
      if (record && (record.owner !== owner.digest || record.nativeSessionId !== nativeId)) throw runtimeError('RUNTIME_SESSION_NOT_FOUND', 404);
      if (requireBusinessUser && !businessUserId && !record?.businessUserId) throw runtimeError('RUNTIME_BUSINESS_ID_REQUIRED');
      if (record) {
        if ((businessUserId && record.businessUserId && record.businessUserId !== businessUserId)
          || (businessSessionId && record.explicitBusinessSessionId && record.explicitBusinessSessionId !== businessSessionId)) {
          throw runtimeError('RUNTIME_BUSINESS_SESSION_CONFLICT', 409);
        }
        if (record.phase === 'deleted' || record.phase === 'deleting' || retiring.has(nativeId)) throw runtimeError('RUNTIME_SESSION_UNAVAILABLE', 409);
        // The legacy businessSessionId on disk was a copy of the platform
        // SessionId. Only an explicit BusinessSessionId can establish a binding.
        if ((businessUserId && !record.businessUserId) || (businessSessionId && !record.explicitBusinessSessionId)) {
          record = { ...record,
            ...(businessUserId && !record.businessUserId ? { businessUserId } : {}),
            ...(businessSessionId && !record.explicitBusinessSessionId ? { explicitBusinessSessionId: businessSessionId } : {}) };
          await registry.write(record);
        }
        if (record.versionId !== runtime.identity.versionId) {
          // Keep the immutable session identity, refresh only the version that
          // currently serves it so later payloads describe the running Host.
          record = { ...record, versionId: runtime.identity.versionId };
          await registry.write(record);
        }
      } else {
        if (await controller.projections({ sessionId: nativeId }, signal)) throw runtimeError('RUNTIME_SESSION_METADATA_UNAVAILABLE', 503);
        record = { format: 'agentengine.dsh-session/v1', sessionId: id, nativeSessionId: nativeId,
          versionId: runtime.identity.versionId, owner: owner.digest, userId: owner.userId,
          ...(businessUserId ? { businessUserId } : {}),
          ...(businessSessionId ? { explicitBusinessSessionId: businessSessionId } : {}),
          epoch: randomUUID(), phase: 'creating', createdAt: new Date().toISOString() };
        await registry.write(record);
      }
      const projection = await controller.projections({ sessionId: nativeId }, signal);
      if (!projection && record.phase === 'ready') throw runtimeError('RUNTIME_SESSION_HISTORY_UNAVAILABLE', 503);
      if (!projection) await ctx.get('agents').withoutInitiator(async () => {
        const admission = await admit(runtime.identity.agentId, runtime.agent);
        const created = await controller.create({ sessionId: nativeId, agentPreset: admission.presetId });
        if (created.sessionId !== nativeId) throw runtimeError('RUNTIME_SESSION_ID_CONFLICT', 409);
        if (!ksxc && admission.modelSelection) await controller.selectModel({ sessionId: nativeId, ...admission.modelSelection, saveDefault: false });
      });
      await flush(nativeId);
      const stat = await persistence.stat(nativeId, { signal });
      if (!stat) throw runtimeError('RUNTIME_SESSION_PERSISTENCE_REQUIRED', 503);
      const nativeCreatedAt = new Date(stat.header.createdAt).toISOString();
      if (record.phase === 'ready' && record.nativeCreatedAt !== nativeCreatedAt) throw runtimeError('HISTORY_RELOAD_REQUIRED', 409);
      if (record.phase !== 'ready') { record = { ...record, phase: 'ready', nativeCreatedAt }; await registry.write(record); }
      return record;
    });
  }
  async function liveState(record, signal) {
    // Reserve the session while admission, replay or settlement is underway,
    // but publish an InvocationId only for an admitted, executing run.
    const active = () => readActiveRun(record.nativeSessionId, record.owner);
    let run = active();
    let state;
    if (!run) {
      try {
        state = await controller.state?.({ sessionId: record.nativeSessionId }, signal);
      } catch {
        signal.throwIfAborted();
      }
      run = active();
    }
    if (run?.invocationId) {
      const pending = approval?.pendingForRun?.({ sessionId: record.sessionId, nativeSessionId: record.nativeSessionId, runId: run.runId }) ?? [];
      return { ActiveRunStatus: pending.length ? 'waiting' : 'running', ActiveInvocationId: run.invocationId,
        PendingInteractions: pending };
    }
    const idle = !run && state?.running === false && Array.isArray(state.pendingInput) && state.pendingInput.length === 0
      && (state.active === false || state.active === true && Array.isArray(state.queue) && state.queue.length === 0);
    return { ActiveRunStatus: idle ? 'idle' : 'unknown' };
  }
  async function sessionPayload(record, signal, includeLiveState = false) {
    const projection = await controller.projections({ sessionId: record.nativeSessionId }, signal);
    if (!projection || projection.kind === 'migration-required') throw runtimeError('RUNTIME_SESSION_HISTORY_UNAVAILABLE', 503);
    const title = projection.values?.title;
    const updatedAt = projection.values?.sessionListMetadata?.lastPromptAt ?? record.createdAt;
    return { SessionId: record.sessionId, AgentId: runtime.identity.agentId, UserId: record.userId,
      VersionId: runtime.identity.versionId, Version: 1, CreatedAt: record.createdAt, UpdatedAt: new Date(updatedAt).toISOString(),
      Title: typeof title === 'string' ? title : '', TitleSource: title ? 'runtime' : '', RuntimeSync: 'synced',
      State: {}, Continuity: { Level: 'runtime', Path: 'native-session', Runtime: runtime.identity.runtimeName },
      ...(includeLiveState ? await liveState(record, signal) : {}) };
  }
  async function history(record, request, signal, events = false) {
    await flush(record.nativeSessionId);
    let observation;
    try {
      observation = await ctx.get('sessionQuery').observeSession(record.nativeSessionId, { signal, projectionMode: 'none' });
    } catch {
      signal?.throwIfAborted();
      throw runtimeError('RUNTIME_SESSION_HISTORY_UNAVAILABLE', 503);
    }
    try {
      if (new Date(observation.header.createdAt).toISOString() !== record.nativeCreatedAt) throw runtimeError('HISTORY_RELOAD_REQUIRED', 409);
      // A cold DSH observation includes native interrupted-turn closers that
      // are absent from disk. Read events and their cursor from this same view.
      const handle = { read: async (offset, length) => ({ events: observation.events.slice(offset, offset + length) }) };
      return await (events ? readManagedSessionEvents : readManagedSessionMessages)({ handle, session: record, latestSeq: observation.cursor + 1, request: {...request, _managedOAuthPending: oauth?.pendingRequestIds() || []},
        invocationId: registry.invocationId, signal });
    } finally { observation[Symbol.dispose](); }
  }
  async function latestPersistedTurn(record, signal) {
    const nativeId = record.nativeSessionId;
    const snapshot = await persistence.stat(nativeId, { signal });
    if (snapshot?.header.id !== nativeId || new Date(snapshot.header.createdAt).toISOString() !== record.nativeCreatedAt) return;
    // Native JSONL decodes the physical journal before returning a slice. This
    // list hint only reads small, current journals and never opens a migration.
    if (snapshot.formatStatus !== 'current' || !Number.isSafeInteger(snapshot.sizeBytes)
      || snapshot.sizeBytes < 1 || snapshot.sizeBytes > MAX_TURN_STATUS_JOURNAL_BYTES) return null;
    const handle = await persistence.open(nativeId, 'read', { signal });
    try {
      if (handle.header.id !== nativeId || new Date(handle.header.createdAt).toISOString() !== record.nativeCreatedAt) return;
      const { events } = await handle.read(0, MAX_TURN_STATUS_JOURNAL_EVENTS + 1, { signal });
      if (events.length > MAX_TURN_STATUS_JOURNAL_EVENTS) return null;
      const start = events.findLastIndex(event => event.type === 'turn/start');
      if (start < (handle.inheritedEventCount ?? 0)) return null;
      const turnNumber = events[start].data?.turn;
      const turn = events.slice(start + 1);
      const end = turn.findIndex(event => event.type === 'turn/end');
      if (end < 0 || turn.findLastIndex(event => event.type === 'turn/end') !== end
        || !Number.isSafeInteger(turnNumber) || turn[end].data?.turn !== turnNumber) return null;
      const status = terminalTurnStatuses.get(turn[end].data?.reason?.kind);
      const user = turn.slice(0, end).find(event => event.type === 'user/message' && event.data?.source?.rpcId);
      if (!status || !user || !Number.isSafeInteger(turn[end].time)) return null;
      try {
        const invocation = await registry.invocationId(nativeId, user.data.source.rpcId);
        // A newer accepted native event may still be in the live write buffer.
        // Keep the hint unknown while the physical journal trails that prefix.
        if (sessions.get(nativeId)?.seq > events.length) return null;
        return { InvocationId: invocation, Status: status, UpdatedAt: new Date(turn[end].time).toISOString() };
      } catch { return null; }
    } finally { await handle.close(); }
  }
  async function listSessionTurnStatuses(request, owner, signal) {
    if (!isManagedRuntimeType(runtime.identity.runtimeName)) throw runtimeError('RUNTIME_ACTION_UNSUPPORTED', 404);
    if (ksxc && owner.subjectType !== 'user') throw runtimeError('KSXC_CALLER_REQUIRED', 401);
    if (request.AgentId !== runtime.identity.agentId) throw runtimeError('RUNTIME_AGENT_NOT_FOUND', 404);
    const ids = request.TurnStatusSessionIds;
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > MAX_TURN_STATUS_SESSIONS
      || ids.some(id => !managedSessionKey(id)) || new Set(ids).size !== ids.length) {
      throw runtimeError('RUNTIME_ACTION_INPUT_UNSUPPORTED');
    }
    const results = [];
    for (const id of ids) {
      signal?.throwIfAborted();
      const current = await registry.serial(id, async () => {
        const record = await registry.read(id);
        if (record?.owner !== owner.digest || record.phase !== 'ready' || retiring.has(record.nativeSessionId)) return;
        try { return await latestPersistedTurn(record, signal); }
        catch { signal?.throwIfAborted(); }
      });
      if (current !== undefined) results.push({ SessionId: id, LatestTurn: current });
    }
    return { Contract: TURN_STATUS_CONTRACT, AgentId: runtime.identity.agentId, Sessions: results };
  }
  return {
    async openNativeDshMux(headers, signal) {
      const scope = { AgentId: headers['x-auth-agent-id'], SessionId: headers['x-agentkit-dsh-session-id'] };
      const { nativeSessionId } = await requireNativeDshSession(scope, headers);
      return nativeDsh.mux(nativeSessionId, signal);
    },
    async observeNativeDsh(input, headers, signal) {
      const { nativeSessionId } = await requireNativeDshSession(input, headers);
      return nativeDsh.observe(nativeSessionId, signal);
    },
    setRunControl: value => {
      cancelSession = value.cancelSession;
      cancelRun = value.cancelRun;
      readActiveRun = value.readActiveRun;
    },
    async parseResponses(payload, headers, responses, signal, { runAgent = false, directResponses = false } = {}) {
      const caller = principal(headers);
      const agentKeyCaller = isKsxcAgentKeyCaller(caller, { direct: directResponses, action: runAgent });
      const owner = sessionOwner(caller, headers, agentKeyCaller);
      // Business identity is Host authority: `responsesInput()` mints these
      // private fields for the RunAgent action only. A direct `/v1/responses`
      // caller cannot claim a business user or session, and the public
      // `session_id` is never relabelled as a business session.
      const rawBusinessUserId = runAgent && !agentKeyCaller ? payload?.[BUSINESS_USER_INPUT] : undefined;
      const businessUserId = rawBusinessUserId === undefined ? undefined : businessInvocationId(rawBusinessUserId);
      if (rawBusinessUserId !== undefined && !businessUserId) throw runtimeError('RUNTIME_BUSINESS_USER_ID_INVALID');
      const rawBusinessSessionId = runAgent && !agentKeyCaller ? payload?.[BUSINESS_SESSION_INPUT] : undefined;
      const businessSessionId = rawBusinessSessionId === undefined ? undefined : businessInvocationId(rawBusinessSessionId);
      if (rawBusinessSessionId !== undefined && !businessSessionId) throw runtimeError('RUNTIME_BUSINESS_SESSION_ID_INVALID');
      const publicPayload = payload && typeof payload === 'object'
        ? Object.fromEntries(Object.entries(payload).filter(([key]) => key !== BUSINESS_USER_INPUT && key !== BUSINESS_SESSION_INPUT))
        : payload;
      const inputPayload = publicPayload;
      const admission = runAgent ? readManagedAdmission(payload?.[MCP_AUTHORIZATION], runtime, inputPayload) : undefined;
      const approvalInput = approvalResponseItem(inputPayload?.input);
      if (approvalInput) {
        if (agentKeyCaller) await authorizeAgentKey(caller, headers, signal);
        const platformId = inputPayload?.session_id ?? inputPayload?.conversation;
        if (typeof platformId !== 'string' || !managedSessionKey(platformId)) throw runtimeError('RUNTIME_SESSION_NOT_FOUND', 404);
        const record = await requireSession(platformId, owner);
        const decided = await parseForOwner(responses, { input: 'approval decision', stream: inputPayload.stream,
          session_id: record.sessionId, request_id: inputPayload.request_id ?? `approval-${approvalInput.requestId}`,
          ...(inputPayload.model === undefined ? {} : { model: inputPayload.model }) }, headers, owner);
        // Resume replays the binding the original RunAgent established and omits
        // business attribution that call never named. The invocation id is a
        // platform correlation id, so it is always present.
        const businessInvocation = normalizeBusinessInvocation({
          userId: record.businessUserId, sessionId: record.explicitBusinessSessionId, requestId: decided.requestId,
          agentId: runtime.identity.agentId, nativeSessionId: record.nativeSessionId,
        });
        if (requiresBusinessIdentity && !businessInvocation?.userId) throw runtimeError('RUNTIME_BUSINESS_ID_REQUIRED');
        return { ...decided, input: '', approval: approvalInput, platformSession: record, principalDigest: owner.digest, businessInvocation };
      }
      const input = await parseForOwner(responses, inputPayload, headers, owner);
      if (ksxc) {
        const catalog = await ksxcModels(caller, headers, signal, agentKeyCaller);
        if (inputPayload.model === undefined) input.model = catalog[0]?.id;
        try { assertKsxcCatalogModel(catalog, input.model); }
        catch (error) { throw runtimeError(error.code, 403); }
      }
      const attribution = { businessUserId, businessSessionId, requireBusinessUser: requiresBusinessIdentity };
      let record;
      if (input.previous || input.sessionLabel.startsWith('conv_')) {
        record = (await registry.list()).find(item => item.nativeSessionId === input.sessionId && item.owner === owner.digest);
        if (!record) throw runtimeError('RUNTIME_SESSION_NOT_FOUND', 404);
        record = await requireSession(record.sessionId, owner);
        if (businessUserId || businessSessionId) record = await ensure(record.sessionId, input.sessionId, owner, signal, attribution);
      } else {
        record = await ensure(input.sessionLabel, input.sessionId, owner, signal, attribution);
      }
      if (requiresBusinessIdentity && !record.businessUserId) throw runtimeError('RUNTIME_BUSINESS_ID_REQUIRED');
      const businessInvocation = normalizeBusinessInvocation({
        userId: record.businessUserId, sessionId: record.explicitBusinessSessionId,
        requestId: input.requestId, agentId: runtime.identity.agentId, nativeSessionId: record.nativeSessionId,
      });
      if (!businessInvocation) throw runtimeError('RUNTIME_BUSINESS_INVOCATION_INVALID');
      await registry.request(record, input.runId, input.requestId);
      return { ...input, platformSession: record, principalDigest: owner.digest, businessInvocation,
        ...(admission ? { [MCP_AUTHORIZATION]: admission } : {}),
        ...(agentKeyCaller ? { agentKeyCaller: true, permitSubjectDigest: caller.digest } : {}) };
    },
    async checkRun(input) {
      const record = await requireSession(input.platformSession.sessionId, { digest: input.principalDigest });
      if (requiresBusinessIdentity && !input.businessInvocation?.userId) throw runtimeError('RUNTIME_BUSINESS_ID_REQUIRED');
      if ((input.businessInvocation?.userId && record.businessUserId !== input.businessInvocation.userId)
        || (input.businessInvocation?.sessionId && record.explicitBusinessSessionId !== input.businessInvocation.sessionId)) {
        throw runtimeError('RUNTIME_BUSINESS_SESSION_CONFLICT', 409);
      }
    },
    async authorizeCancel(headers, target, signal, { directResponses = false } = {}) {
      const caller = principal(headers);
      const agentKeyCaller = isKsxcAgentKeyCaller(caller, { direct: directResponses });
      const owner = sessionOwner(caller, headers, agentKeyCaller);
      if (owner.digest !== target.principalDigest) throw runtimeError('RUNTIME_RUN_NOT_ACTIVE', 404);
      if (agentKeyCaller) await authorizeAgentKey(caller, headers, signal);
    },
    async directModels(headers, signal) {
      const owner = principal(headers);
      return ksxcModels(owner, headers, signal, isKsxcAgentKeyCaller(owner, { direct: true }));
    },
    async locateResponse(responseId, headers, responses, signal) {
      const owner = principal(headers);
      if (isKsxcAgentKeyCaller(owner, { direct: true })) await authorizeAgentKey(owner, headers, signal);
      const identity = responses.retrieval(responseId, owner.key);
      const id = await ownedNativeSessionId(identity.sessionId, owner);
      if (!id) throw runtimeError('RESPONSES_HANDLE_INVALID', 404);
      const current = await requireSession(id, owner);
      return { ...identity, nativeCreatedAt: current.nativeCreatedAt, publicSessionId: current.sessionId };
    },
    responsesInput(request) {
      const allowed = ['AgentId', 'SessionId', 'UserId', 'BusinessSessionId', 'AccountId', 'Messages', 'ResponsesInput', 'PreviousResponseId', 'InvocationId', 'Stream', 'ApiFormat', 'Metadata', 'Model', 'Background', 'McpAuthorizationPermit'];
      if (!request || typeof request !== 'object' || Array.isArray(request) || Object.keys(request).some(key => !allowed.includes(key))
        || (request.AgentId && request.AgentId !== runtime.identity.agentId) || (request.ApiFormat && request.ApiFormat !== 'responses') || request.Background === true) throw runtimeError('RUNTIME_RUN_INPUT_UNSUPPORTED');
      return { input: request.ResponsesInput ?? request.Messages, session_id: request.SessionId, previous_response_id: request.PreviousResponseId,
        ...(request.McpAuthorizationPermit ? { [MCP_AUTHORIZATION]: request.McpAuthorizationPermit } : {}),
        request_id: request.InvocationId, stream: request.Stream, model: request.Model, metadata: request.Metadata,
        ...(request.UserId === undefined ? {} : { [BUSINESS_USER_INPUT]: request.UserId }),
        ...(request.BusinessSessionId === undefined ? {} : { [BUSINESS_SESSION_INPUT]: request.BusinessSessionId }) };
    },
    async dispatch(action, request, headers, responses, signal) {
      if (action === 'GetNativeDshAddress') {
        const record = await requireNativeDshSession(request, headers);
        return { SessionId: record.sessionId, Address: { kind: 'session', sessionId: record.nativeSessionId } };
      }
      if (action === 'GetNativeDshState') {
        const record = await requireNativeDshSession(request, headers);
        return { SessionId: record.sessionId, ...await nativeDsh.state(record.nativeSessionId, signal) };
      }
      if (action === 'ListNativeDshMessages') {
        const record = await requireNativeDshSession(request, headers, ['ThroughSeq', 'BeforeSeq', 'MaxMessages']);
        const { ThroughSeq, BeforeSeq, MaxMessages = 20 } = request;
        if ((ThroughSeq !== undefined && !(Number.isSafeInteger(ThroughSeq) && ThroughSeq >= -1))
          || (BeforeSeq !== undefined && !(Number.isSafeInteger(BeforeSeq) && BeforeSeq >= 0 && ThroughSeq !== undefined))
          || !Number.isSafeInteger(MaxMessages) || MaxMessages < 1 || MaxMessages > 50) throw runtimeError('RUNTIME_DSH_REMOTE_CURSOR_INVALID');
        return { SessionId: record.sessionId, ...await nativeDsh.history(record.nativeSessionId,
          { throughSeq: ThroughSeq, beforeSeq: BeforeSeq, maxMessages: MaxMessages }, signal) };
      }
      const caller = principal(headers, request);
      // Internal bulk summary over the existing Runtime Gateway action. It
      // cannot be combined with normal ListSessionEvents history parameters.
      if (action === 'ListSessionEvents' && Object.hasOwn(request, 'TurnStatusSessionIds')) {
        if (Object.keys(request).some(key => !['AgentId', 'UserId', 'TurnStatusSessionIds'].includes(key))) {
          throw runtimeError('RUNTIME_ACTION_INPUT_UNSUPPORTED');
        }
        return listSessionTurnStatuses(request, caller, signal);
      }
      const fields = {
        GetAgentUiBootstrap: ['Name', 'SessionId'], ListAgentModels: ['Name'], CreateSession: ['SessionId'],
        GetSession: ['SessionId'], DeleteSession: ['SessionId'], ListSessions: ['Page', 'PageSize'],
        CancelRun: ['SessionId', 'InvocationId', 'ResponseId', 'ClientToken'],
        SubmitInteraction: ['SessionId', 'RunId', 'InteractionId', 'ExpectedRevision', 'Action', 'Response', 'IdempotencyKey'],
        ListSessionMessages: ['SessionId', 'Limit', 'AfterSeqId', 'BeforeSeqId', 'HistoryEpoch', 'SnapshotSeqId', 'CursorSource', 'IncludeReasoning', 'IncludeToolEvents', 'IncludeAttachments'],
        ListSessionEvents: ['SessionId', 'Limit', 'AfterSeqId', 'BeforeSeqId', 'HistoryEpoch', 'SnapshotSeqId', 'CursorSource', 'EventTypes', 'EventOrder', 'Offset', 'CheckpointIds'],
      }[action];
      if (!fields) throw runtimeError('RUNTIME_ACTION_UNSUPPORTED', 404);
      if (Object.keys(request).some(key => !['AgentId', 'UserId', ...fields].includes(key))) throw runtimeError('RUNTIME_ACTION_INPUT_UNSUPPORTED');
      const agentKeyCaller = isKsxcAgentKeyCaller(caller, { action: true });
      const owner = sessionOwner(caller, headers, agentKeyCaller);
      if (ksxc && (action === 'GetAgentUiBootstrap' || action === 'ListAgentModels')) {
        if (action === 'GetAgentUiBootstrap' && request.SessionId) await requireSession(request.SessionId, owner);
        let entries, connectionStatus = 'connected';
        try { entries = await ksxcModels(caller, headers, signal, agentKeyCaller); }
        catch (error) {
          if (action !== 'GetAgentUiBootstrap' || !['KSXC_CALLER_REQUIRED', 'KSXC_CONNECTION_REQUIRED', 'KSXC_CONNECTION_EXPIRED'].includes(error.code)) throw error;
          entries = [];
          connectionStatus = 'required';
        }
        // All managed KSXC turns use the CLI's image description endpoint.
        // Older images omit this capability and remain usable for text.
        entries = entries.map(entry => ({ ...entry, inputModalities: ['text', 'image'] }));
        const current = entries.find(item => item.id === model) || null;
        if (action === 'ListAgentModels') return { Models: entries, Current: current?.id ?? null, Source: 'ksxc' };
        return { ...managedRuntimeBootstrap(runtime, model, { executionPolicy, allowedPermissionModes, oauth: Boolean(oauth) }),
          Model: current, Models: entries, ModelConnection: { Status: connectionStatus, Provider: 'ksxc' } };
      }
      if (agentKeyCaller) await authorizeAgentKey(caller, headers, signal);
      if (action === 'GetAgentUiBootstrap') return managedRuntimeBootstrap(runtime, model, { executionPolicy, allowedPermissionModes, oauth: Boolean(oauth) });
      if (action === 'ListAgentModels') return { Models: models.map(name => ({ id: name, name, source: 'managed-manifest' })), Current: model, Source: 'managed-manifest' };
      if (action === 'CreateSession') {
        const id = request.SessionId || `sess-${randomUUID()}`;
        if (!managedSessionKey(id)) throw runtimeError('RUNTIME_SESSION_ID_INVALID');
        const parsed = await parseForOwner(responses, { input: 'session creation', session_id: id, request_id: 'session-create' }, {}, owner);
        return { Session: await sessionPayload(await ensure(id, parsed.sessionId, owner, signal), signal), RuntimeSync: 'synced' };
      }
      if (action === 'ListSessions') {
        const page = request.Page ?? 1, size = request.PageSize ?? 20;
        if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(size) || size < 1 || size > 1000) throw runtimeError('RUNTIME_SESSION_PAGE_INVALID');
        const rows = (await registry.list()).filter(item => item.owner === owner.digest && item.phase === 'ready');
        const payloads = await Promise.all(rows.map(record => sessionPayload(record, signal)));
        payloads.sort((a, b) => b.UpdatedAt.localeCompare(a.UpdatedAt) || a.SessionId.localeCompare(b.SessionId));
        return { Sessions: payloads.slice((page - 1) * size, page * size), Total: rows.length,
          Page: page, PageSize: size, DataSource: 'runtime', Degraded: false, SessionContractVersion: 2 };
      }
      if (action === 'DeleteSession') return registry.serial(request.SessionId, async () => {
        const record = await registry.read(request.SessionId);
        if (!record || record.owner !== owner.digest) throw runtimeError('RUNTIME_SESSION_NOT_FOUND', 404);
        if (record.phase === 'deleted') return { Deleted: true, RuntimeSync: 'synced', RetainedNativeHistory: true };
        retiring.add(record.nativeSessionId);
        await nativeDsh?.revokeMux(record.nativeSessionId);
        await registry.write({ ...record, phase: 'deleting' });
        cancelSession(record.nativeSessionId);
        controller.cancel({ sessionId: record.nativeSessionId });
        await settle(record.nativeSessionId);
        await registry.write({ ...record, phase: 'deleted' });
        return { Deleted: true, RuntimeSync: 'synced', RetainedNativeHistory: true };
      });
      let sessionId = request.SessionId;
      if (agentKeyCaller && action === 'GetSession' && typeof sessionId === 'string' && /^conv_[a-f0-9]{32}_[a-f0-9]{32}$/.test(sessionId)
        && (await registry.read(sessionId))?.owner !== owner.digest) {
        sessionId = await ownedNativeSessionId(responses.nativeSessionForHandle(sessionId, owner.key), owner);
        if (!sessionId) throw runtimeError('RUNTIME_SESSION_NOT_FOUND', 404);
      }
      const record = await requireSession(sessionId, owner);
      if (action === 'SubmitInteraction') {
        if (typeof request.RunId !== 'string' || typeof request.InteractionId !== 'string'
          || typeof request.Action !== 'string' || !Number.isSafeInteger(request.ExpectedRevision)
          || typeof request.IdempotencyKey !== 'string' || !request.IdempotencyKey || request.IdempotencyKey.length > 256
          || (request.Response !== undefined && (typeof request.Response !== 'object' || request.Response === null || Array.isArray(request.Response)))) {
          throw runtimeError('RUNTIME_ACTION_INPUT_UNSUPPORTED');
        }
        if (!approval) throw runtimeError('RUNTIME_INTERACTION_UNAVAILABLE', 409);
        return approval.resolve({ sessionId: record.sessionId, nativeSessionId: record.nativeSessionId,
          runId: request.RunId, interactionId: request.InteractionId, expectedRevision: request.ExpectedRevision,
          action: request.Action, response: request.Response, idempotencyKey: request.IdempotencyKey });
      }
      if (action === 'CancelRun') {
        if (!managedSessionKey(request.InvocationId)) throw runtimeError('RUNTIME_REQUEST_ID_INVALID');
        const parsed = await parseForOwner(responses, { input: 'cancellation', session_id: record.sessionId, request_id: request.InvocationId }, {}, owner);
        if (request.ResponseId && request.ResponseId !== parsed.responseId) throw runtimeError('RUNTIME_RUN_NOT_ACTIVE', 404);
        if (!cancelRun(parsed.runId, record.nativeSessionId, owner.digest)) throw runtimeError('RUNTIME_RUN_NOT_ACTIVE', 404);
        return { SessionId: record.sessionId, InvocationId: request.InvocationId, Cancelled: true, CancellationRequested: true };
      }
      if (action === 'GetSession') return { Session: await sessionPayload(record, signal, true) };
      if (action === 'ListSessionMessages') return history(record, request, signal);
      if (action === 'ListSessionEvents') {
        if ((request.EventOrder === 'session_seq' && request.Offset !== undefined && request.Offset !== 0) || (request.EventOrder && request.EventOrder !== 'session_seq')
          || (request.CheckpointIds !== undefined && (!Array.isArray(request.CheckpointIds) || request.CheckpointIds.length))
          || (request.EventTypes !== undefined && (!Array.isArray(request.EventTypes) || request.EventTypes.some(type => typeof type !== 'string')))) throw runtimeError('RUNTIME_HISTORY_INPUT_UNSUPPORTED');
        const page = await history(record, request, signal, true);
        return { ...page, ...await liveState(record, signal) };
      }
      throw runtimeError('RUNTIME_ACTION_UNSUPPORTED', 404);
    },
    flushRun: input => flush(input.sessionId),
    settleRun: input => settle(input.sessionId),
  };
}
