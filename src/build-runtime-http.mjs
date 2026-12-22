/** Authenticated transport for one frozen Build. DSH remains the runtime and history owner. */
import { CLOUD_EXECUTION_POLICY_CAPABILITY, executionModesUpTo, readExecutionMode, readExecutionPolicy } from './execution-policy.mjs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createHash, timingSafeEqual } from 'node:crypto';
import { createRuntimeResponsesContract } from './runtime-responses-contract.mjs';
import { createRuntimeResponsesStream } from './runtime-responses-stream.mjs';
import { ksxcChatChunks, ksxcChatCompletion, ksxcChatError, ksxcFailureStatus, parseKsxcChatCompletion } from './ksxc-chat-completions.mjs';
import { redactDiagnosticText } from './diagnostic-text.mjs';
import { HOSTED_HARNESS_VIEW_PATH } from './harness-view-presentation.mjs';
import { ENGINE_VIEW_HEADERS } from './host/routes/native-engine-view.mjs';
import { bindBusinessInvocation, runWithBusinessInvocation } from './providers/business-invocation-context.mjs';
import { registerManagedDshMux } from './managed-dsh-mux.mjs';

const hash = value => createHash('sha256').update(value).digest();
const identity = value => /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
const fail = (code, status = 400) => Object.assign(new Error(code), { code, status });
const CLIENT_ERROR_CODE = /^(?:RUNTIME|RESPONSES|HISTORY|RESOURCE|MODEL|MANAGED|KSXC)_[A-Z0-9_]{1,80}$/;
const DIAGNOSTIC_CODE = /^[A-Z][A-Z0-9_]{0,79}$/;
/** Client-facing codes stay inside the documented families. */
const safeClientCode = code => (typeof code === 'string' && CLIENT_ERROR_CODE.test(code) ? code : 'RUNTIME_RUN_FAILED');
/** Diagnostics may carry upstream codes, but only as inert uppercase tokens. */
/**
 * Name the source that aborted a run.
 *
 * A turn that ends with `turn/end {kind: 'aborted', reason: {kind: 'user'}}`
 * loses every trace of *who* cancelled it: the DSH loop records only the
 * cancellation cause, and the duration alone cannot distinguish a client
 * disconnect from a control RPC. Record the call site next to the reason so a
 * red run names its source instead of only its duration.
 * @param source - the internal call site aborting the run.
 * @param reason - the exact reason object handed to AbortController.abort.
 * @returns the same reason, so behaviour is unchanged.
 */
function logAbort(source, reason) {
  try {
    const stack = String(new Error().stack || '').split('\n').slice(1, 5)
      .map(line => line.trim().replace(/^at /, '').replace(/\(.*?([^/\\]+\.mjs:\d+)\)$/, '$1')).join(' <- ');
    console.error('[agentkit-studio] run abort', JSON.stringify({ source, code: reason?.code || '', status: reason?.status ?? null, stack }));
  } catch { /* diagnostics never abort a run */ }
  return reason;
}

const safeDiagnosticCode = code => (typeof code === 'string' && DIAGNOSTIC_CODE.test(code) ? code : 'RUNTIME_SETTLEMENT_FAILED');
// Managed Responses callers need the failure detail; credentials and control
// characters never leave the host, and the run log keeps only the code.
const safeClientMessage = value => redactDiagnosticText(value, 2000).trim();
/** A request may only select a mode inside the ceiling declared by this runtime. */
const PERMISSION_MODE_HEADER = 'x-agentkit-permission-mode';

function readRequestedExecutionMode(value) {
  if (value === undefined) return null;
  if (Array.isArray(value)) throw fail('RUNTIME_PERMISSION_MODE_INVALID');
  const mode = String(value).trim();
  if (!/^[a-z][a-z-]{0,31}$/.test(mode) || !readExecutionMode(mode)) throw fail('RUNTIME_PERMISSION_MODE_INVALID');
  return mode;
}

export async function startBuildRuntimeHttp({ agentId, buildId, managedIdentity, platformActions, oauth, withResourceContext, bundleSha256 = '', deploymentVersion = 'initial', token, runner, executionPolicy, executionPolicyMax, validatePrevious, hosted, approval, responseProjection, harnessView, allowImages = false, model = '', models = [model], host = '127.0.0.1', port = 8080, maxActive = 16, observability, agentSystemPrompt, runLog = entry => console.info(JSON.stringify(entry)) } = {}) {
  const managed = !buildId && managedIdentity?.agentId === agentId && identity(managedIdentity?.versionId || '') && /^[a-f0-9]{64}$/.test(managedIdentity?.manifestSha256 || '');
  if (!agentId || (managedIdentity ? !managed : !/^build_[0-9a-f]{20}$/.test(buildId || '')) || String(token || '').length < 24 || typeof runner !== 'function') throw fail('RUNTIME_CONFIG_INVALID');
  const declaredPolicy = readExecutionPolicy(executionPolicy);
  const ceiling = readExecutionMode(executionPolicyMax) || declaredPolicy?.permissionMode || 'read-only';
  const allowedPermissionModes = executionModesUpTo(ceiling);
  const scope = managed ? JSON.stringify([managedIdentity.versionId, managedIdentity.manifestSha256]) : buildId;
  const tokenHash = hash(token);
  const ksxc = managedIdentity?.runtimeName === 'ksxc';
  const acceptImages = allowImages || ksxc;
  const responses = createRuntimeResponsesContract({ agentId, buildId, definitionId: managedIdentity?.manifestSha256, versionId: managedIdentity?.versionId, token, model, models, dynamicModels: ksxc, allowImages: acceptImages });
  const active = new Map();
  platformActions?.setRunControl({ cancelRun: (runId, sessionId, principalDigest) => {
    const target = active.get(runId);
    if (!target || target.sessionId !== sessionId || target.principalDigest !== principalDigest) return false;
    target.abort.abort(logAbort('control-cancel', fail('RUNTIME_CANCELLED', 409))); return true;
  }, cancelSession: sessionId => {
    for (const target of active.values()) if (target.sessionId === sessionId) target.abort.abort(logAbort('session-cancel', fail('RUNTIME_CANCELLED', 409)));
  }, readActiveRun: (sessionId, principalDigest) => {
    for (const [runId, target] of active) {
      if (target.sessionId !== sessionId) continue;
      if (target.principalDigest !== principalDigest || target.abort.signal.aborted || !target.invocationId) return { status: 'unknown' };
      return { runId, invocationId: target.invocationId };
    }
  } });
  let closing = false;
  function authenticate(headers) {
    const bearer = /^Bearer (.+)$/i.exec(String(headers.authorization || ''));
    if (headers.origin || !bearer || !timingSafeEqual(hash(bearer[1]), tokenHash)) throw fail('RUNTIME_UNAUTHORIZED', 401);
    if (closing) throw fail('RUNTIME_STOPPING', 503);
  }
  function verifyTarget(headers) {
    if (managed && (headers['x-agentengine-target-version-id'] !== managedIdentity.versionId
      || headers['x-agentengine-manifest-sha256'] !== managedIdentity.manifestSha256)) throw fail('RUNTIME_DEPLOYMENT_CHANGED', 409);
  }
  const json = (res, status, value) => { if (!res.destroyed) { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(value)); } };
  const server = createServer(async (req, res) => {
    let runId, abort, heartbeat, projection, approvalRun, action, input, runStartedAt, logIdentity, observationSessionId, terminalLogged = false;
    let isChat = false, includeChatUsage = false, chatUserText;
    // Stdout is the existing cloud collector's input. Log only correlation and
    // outcomes: never prompts, model output, tool arguments or upstream errors.
    const logRun = (event, code, extra = {}) => {
      if (!logIdentity || terminalLogged) return;
      terminalLogged = event !== 'runtime.run.started';
      const { settlementCode: rawSettlementCode, ...extraFields } = extra;
      const entry = { at: new Date().toISOString(), event, ...logIdentity,
        ...(event === 'runtime.run.started' ? {} : { durationMs: Math.max(0, Math.round(performance.now() - runStartedAt)) }),
        ...(code ? { code: safeClientCode(code) } : {}),
        ...(rawSettlementCode !== undefined ? { settlementCode: safeDiagnosticCode(rawSettlementCode) } : {}),
        ...extraFields };
      try { runLog(entry)?.catch?.(() => {}); } catch { /* Logging cannot change a run's outcome. */ }
    };
    // Trace identity is best-effort: a broken exporter never changes a run's outcome.
    const observe = (method, ...args) => { try { observability?.[method]?.(...args); } catch { /* keep the run unaffected */ } };
    try {
      const url = new URL(req.url, 'http://runtime');
      if (req.method === 'GET' && url.pathname === '/health') { json(res, closing ? 503 : 200, { status: closing ? 'stopping' : 'ready' }); return; }
      if (oauth && !req.headers.origin && req.method==='POST' && url.pathname==='/agent-kernel/extensions/mcp-authorization/v1/resolve') {
        let size=0; const chunks=[];
        for await (const chunk of req) {size+=chunk.length;if(size>32768) throw fail('RUNTIME_INPUT_TOO_LARGE',413);chunks.push(chunk);}
        let envelope;
        try { envelope=JSON.parse(Buffer.concat(chunks).toString()); } catch { throw fail('RUNTIME_INVALID_JSON',400); }
        try { json(res,200,await oauth.accept(envelope)); }
        catch { throw fail('MCP_COMPLETION_REJECTED',403); }
        return;
      }
      authenticate(req.headers);
      if (req.method === 'GET' && url.pathname === '/v1/agentkit/runtime') {
        const owner = managed ? { format: 'agentengine.managed-runtime/v1', ...managedIdentity }
          : { format: 'agentkit.runtime-identity/v1', agentId, buildId, bundleSha256, deploymentVersion };
        json(res, 200, { ...owner, status: 'ready', ...(ksxc ? {} : { model, models }), ...(declaredPolicy ? { executionPolicy: declaredPolicy } : {}), ...(declaredPolicy && allowedPermissionModes.length ? { allowedPermissionModes } : {}), capabilities: ['bound-model-selection', 'resource-checks', ...(harnessView ? ['harness-task-view'] : []), ...(declaredPolicy && allowedPermissionModes.length ? [CLOUD_EXECUTION_POLICY_CAPABILITY] : [])] }); return;
      }
      verifyTarget(req.headers);
      if (ksxc && platformActions && req.method === 'GET') {
        const signal = AbortSignal.timeout(30000);
        if (url.pathname === '/v1/models') {
          const models = await platformActions.directModels(req.headers, signal);
          json(res, 200, { object: 'list', data: models.map(({ id }) => ({ id, object: 'model', created: 0, owned_by: 'ksxc' })) });
          return;
        }
        const responseId = /^\/v1\/responses\/([^/]+)$/.exec(url.pathname)?.[1];
        if (responseId) {
          const identity = await platformActions.locateResponse(responseId, req.headers, responses, signal);
          const response = active.has(identity.runId) ? null : await responseProjection?.retrieve(identity, signal);
          if (!response) throw fail('RESPONSES_NOT_FOUND', 404);
          json(res, 200, response); return;
        }
      }
      if (harnessView && ['GET', 'HEAD'].includes(req.method)
        && url.pathname.startsWith(HOSTED_HARNESS_VIEW_PATH + '/')) {
        const sha256 = url.pathname.slice(HOSTED_HARNESS_VIEW_PATH.length + 1);
        if (!/^[a-f0-9]{64}$/.test(sha256)) throw fail('RUNTIME_HARNESS_VIEW_NOT_FOUND', 404);
        let html;
        try { html = await harnessView(sha256); }
        catch { throw fail('RUNTIME_HARNESS_VIEW_UNAVAILABLE', 502); }
        if (html === null) throw fail('RUNTIME_HARNESS_VIEW_NOT_FOUND', 404);
        res.writeHead(200, ENGINE_VIEW_HEADERS);
        res.end(req.method === 'HEAD' ? undefined : html);
        return;
      }
      const cancel = /^\/runs\/(run_[0-9a-f]{32})\/cancel$/.exec(url.pathname);
      const cancelResponse = /^\/v1\/responses\/([^/]+)\/cancel$/.exec(url.pathname);
      if (req.method === 'POST' && (cancel || cancelResponse)) {
        const targetId = cancel ? cancel[1] : responses.cancellation(cancelResponse[1]);
        const target = active.get(targetId);
        if (!target || (cancelResponse && target.responseId !== cancelResponse[1])) throw fail('RUNTIME_RUN_NOT_ACTIVE', 404);
        await platformActions?.authorizeCancel(req.headers, target, AbortSignal.timeout(30000), { directResponses: Boolean(cancelResponse) });
        target.abort.abort(logAbort('replaced-run-cancel', fail('RUNTIME_CANCELLED', 409)));
        json(res, 202, { runId: targetId, ...(cancelResponse ? { id: cancelResponse[1] } : {}), cancellationRequested: true }); return;
      }
      action = /^\/agentengine\/api\/v1\/([A-Za-z]+)$/.exec(url.pathname)?.[1];
      const isHostedRun = action === 'RunAgent' && hosted;
      const isManagedRun = action === 'RunAgent' && platformActions;
      isChat = Boolean(ksxc && platformActions && url.pathname === '/v1/chat/completions');
      const isResponses = isChat || url.pathname === '/v1/responses' || isHostedRun || isManagedRun || (platformActions && url.pathname === '/runs');
      if (req.method !== 'POST' || (!isResponses && url.pathname !== '/runs' && !isHostedRun && !isManagedRun && !(action && platformActions) && !(action && hosted))) throw fail('RUNTIME_ROUTE_NOT_FOUND', 404);
      const requestedMode = readRequestedExecutionMode(req.headers[PERMISSION_MODE_HEADER]);
      if (requestedMode && !allowedPermissionModes.includes(requestedMode)) throw fail('RUNTIME_PERMISSION_MODE_DENIED', 403);
      if (isResponses && req.headers['last-event-id']) throw fail('RESPONSES_STREAM_REPLAY_UNSUPPORTED');
      if (!String(req.headers['content-type'] || '').startsWith('application/json')) throw fail('RUNTIME_JSON_REQUIRED', 415);
      const chunks = []; let bytes = 0;
      const bodyLimit = acceptImages && isResponses ? 8 * 1024 * 1024 : 256 * 1024;
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        bytes += chunk.length;
        if (bytes > bodyLimit) { req.resume(); throw fail('RUNTIME_INPUT_TOO_LARGE', 413); }
        chunks.push(chunk);
      }
      try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw fail('RUNTIME_INVALID_JSON'); }
      // An explicit read-only request must survive the trusted gateway hop.
      // Body metadata can reject a mismatch, never grant an execution mode.
      if (isManagedRun && input?.Metadata?.agentengine?.permission_mode === 'read-only' && requestedMode !== 'read-only') {
        throw fail('RUNTIME_PERMISSION_MODE_DENIED', 403);
      }
      if (isChat) ({ input, includeUsage: includeChatUsage, lastUserText: chatUserText } = parseKsxcChatCompletion(input));
      if (action && !isResponses) {
        if (hosted && !isHostedRun) {
          const data = await hosted.dispatch(action, input, req.headers, AbortSignal.timeout(15000));
          json(res, 200, { Code: 0, Message: 'Success', Action: action, Data: data }); return;
        }
        if (platformActions) {
          if (!input || typeof input !== 'object' || Array.isArray(input)) throw fail('RUNTIME_INPUT_INVALID');
          if (action === 'ObserveNativeDshState') {
            const disconnected = new AbortController();
            const cancel = () => disconnected.abort();
            res.on('close', cancel);
            const signal = AbortSignal.any([disconnected.signal, AbortSignal.timeout(55_000)]);
            try {
              const states = await platformActions.observeNativeDsh(input, req.headers, signal);
              for await (const state of states) {
                signal.throwIfAborted();
                if (!res.headersSent) res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
                if (!res.write(`event: native-dsh.state\ndata: ${JSON.stringify({ SessionId: input.SessionId, ...state })}\n\n`)) {
                  await once(res, 'drain', { signal });
                }
              }
              if (!res.headersSent && !signal.aborted) throw fail('RUNTIME_DSH_REMOTE_OBSERVATION_EMPTY', 502);
              if (!res.destroyed) res.end();
            } catch (error) {
              if (!signal.aborted) throw error;
              if (!res.destroyed) res.end();
            } finally { res.off('close', cancel); }
            return;
          }
          const data = await platformActions.dispatch(action, input, req.headers, responses, AbortSignal.timeout(30000));
          json(res, 200, { Code: 0, Message: 'Success', RequestId: String(req.headers['x-ksc-request-id'] || ''), Action: action, Data: data }); return;
        }
      }
      if (action === 'RunAgent' && platformActions) input = platformActions.responsesInput(input);
      else if (platformActions && url.pathname === '/runs') {
        if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['input', 'sessionId', 'requestId', 'stream'].includes(key))) throw fail('RUNTIME_INPUT_INVALID');
        input = { input: input.input, session_id: input.sessionId, request_id: input.requestId, stream: input.stream };
      }
      if (!isResponses && (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['input', 'sessionId', 'requestId', 'stream'].includes(key))
        || typeof input.input !== 'string' || !input.input.trim() || typeof input.requestId !== 'string' || !identity(input.requestId)
        || (input.sessionId !== undefined && (typeof input.sessionId !== 'string' || !identity(input.sessionId)))
        || (input.stream !== undefined && typeof input.stream !== 'boolean'))) throw fail('RUNTIME_INPUT_INVALID');
      if (ksxc && bytes > 256 * 1024) {
        // The larger budget is only for inline bytes, not arbitrary text or
        // additional fields. Account for the original JSON framing as well.
        const parts = Array.isArray(input?.input) && input.input.length === 1 && input.input[0]?.content;
        const encoded = Array.isArray(parts) ? parts.reduce((sum, part) => sum + (part?.type === 'input_image'
          && typeof part.image_url === 'string' ? part.image_url.length : 0), 0) : 0;
        if (bytes - encoded > 256 * 1024) throw fail('RUNTIME_INPUT_TOO_LARGE', 413);
      }
      if (isResponses) {
        if (isHostedRun) input = await hosted.responsesInput(input, req.headers);
        else if (platformActions) input = await platformActions.parseResponses(input, req.headers, responses, AbortSignal.timeout(30000),
          { runAgent: action === 'RunAgent', directResponses: isChat || url.pathname === '/v1/responses' });
        else input = responses.parse(input, req.headers);
      }
      if (input.hosted && hosted) await hosted.prepareRun(input);
      if ((action === 'RunAgent' || input.agentKeyCaller) && input.platformSession) input.publicSessionId = input.platformSession.sessionId;
      if (isResponses && input.approval) {
        // Responses compatibility path: one mcp_approval_response input settles
        // an already-presented interaction; it starts no model turn.
        if (!approval) throw fail('RUNTIME_APPROVAL_RESUME_UNAVAILABLE', 503);
        if (!input.stream) throw fail('RUNTIME_APPROVAL_STREAM_REQUIRED', 400);
        const receipt = approval.resolveInput({ sessionId: input.platformSession.sessionId,
          nativeSessionId: input.platformSession.nativeSessionId,
          interactionId: input.approval.requestId, approve: input.approval.approve });
        projection = createRuntimeResponsesStream(input, (event, data) => {
          res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        });
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
        projection.start();
        projection.approvalSettled(input.approval.requestId, receipt.decision, receipt.revision);
        projection.complete({ output: '' });
        res.end('data: [DONE]\n\n');
        return;
      }
      const sessionId = isResponses ? input.sessionId : `runtime-${hash(`${agentId}\0${scope}\0${input.sessionId || input.requestId}`).toString('hex').slice(0, 32)}`;
      runId = isResponses ? input.runId : `run_${hash(`${sessionId}\0${input.requestId}`).toString('hex').slice(0, 32)}`;
      if (active.has(runId)) throw fail('RUNTIME_RUN_ACTIVE', 409);
      if (platformActions && [...active.values()].some(target => target.sessionId === sessionId)) throw fail('RUNTIME_SESSION_BUSY', 409);
      if (active.size >= maxActive) throw fail('RUNTIME_BUSY', 429);
      abort = new AbortController();
      const activeRun = { abort, responseId: input.responseId, sessionId, principalDigest: input.principalDigest };
      active.set(runId, activeRun);
      res.on('close', () => { if (!res.writableEnded && !oauth?.isWaiting(runId)) abort.abort(logAbort('client-disconnect', fail('RUNTIME_CLIENT_DISCONNECTED', 499))); });
      const emit = (event, data) => {
        if (res.destroyed || !input.stream) return;
        const line = isChat ? ksxcChatChunks(event, data, includeChatUsage).map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('')
          : `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
        if (!line) return;
        if (res.writableLength + Buffer.byteLength(line) > 4 * 1024 * 1024) { abort.abort(logAbort('slow-consumer', fail('RUNTIME_SLOW_CONSUMER'))); res.destroy(); return; }
        res.write(line);
      };
      if (platformActions) { await platformActions.checkRun(input); abort.signal.throwIfAborted(); }
      if (input.previous) {
        if (!validatePrevious) throw fail('RESPONSES_CONTINUATION_UNAVAILABLE', 503);
        await validatePrevious(input.previous, abort.signal);
        abort.signal.throwIfAborted();
      }
      runStartedAt = performance.now();
      logIdentity = { agentId, ...(managed ? { versionId: managedIdentity.versionId,
        runtimeName: managedIdentity.runtimeName } : { buildId, deploymentVersion }),
        sessionId: input.platformSession?.sessionId || input.sessionLabel || input.sessionId || sessionId,
        invocationId: input.requestId, runId };
      // The exporter keys spans by the DSH native session id the runner receives
      // and uses the platform session/invocation for Langfuse correlation.
      observationSessionId = sessionId;
      observe('setRunIdentity', { nativeSessionId: sessionId, userId: input.businessInvocation?.userId,
        platformSessionId: input.platformSession?.sessionId || input.publicSessionId,
        invocationId: input.requestId, runId, agentId,
        versionId: managedIdentity?.versionId, runtimeName: managedIdentity?.runtimeName },
      managed ? { user: isChat ? chatUserText : input.input, system: agentSystemPrompt } : undefined);
      logRun('runtime.run.started');
      // A managed runtime is identified by VersionId + manifest digest and has
      // no Build id, so never fabricate an absent identity field here.
      const projectionRequest = isResponses ? { ...input, agentId, ...(buildId === undefined ? {} : { buildId }) } : null;
      const savedProjection = isResponses && responseProjection ? await responseProjection.load(projectionRequest, abort.signal) : null;
      const savedResponse = savedProjection?.response;
      if (savedResponse) input.createdAt = savedResponse.created_at;
      if (isResponses) projection = createRuntimeResponsesStream(input, emit);
      // Approval is a managed Host surface; a frozen Build keeps its existing
      // headless policy even when a caller sends the managed metadata field.
      const approvalMode = approval ? input.metadata?.agentengine?.tool_approval_mode : undefined;
      if (approvalMode !== undefined && (typeof approvalMode !== 'string' || !['ask', 'risk'].includes(approvalMode))) {
        throw fail('RUNTIME_APPROVAL_MODE_UNSUPPORTED');
      }
      if (approvalMode !== undefined && !input.stream) throw fail('RUNTIME_APPROVAL_STREAM_REQUIRED');
      // Questions are a separate channel: an interactive stream needs a
      // presentation seat even when the run waives tool approvals.
      const interactiveSeat = input.stream === true;
      const recovered = ksxc ? oauth?.recoveryApprovals?.(input) : undefined;
      approvalRun = (approvalMode === undefined && !interactiveSeat) ? null : approval?.begin({ runId,
        sessionId: input.platformSession?.sessionId || sessionId, nativeSessionId: input.sessionId,
        mode: approvalMode ?? 'question-only', signal: abort.signal,
        // Two independent presentation channels: tool approvals and agent
        // questions. The item type decides which projection renders it.
        publish: item => {
          if (item?.type === 'mcp_user_question') return projection?.question(item);
          recovered?.requested(item);
          projection?.approval(item);
        },
        publishDone: (interactionId, decision, revision, meta) => {
          if (meta?.kind === 'question') return projection?.questionSettled(interactionId, meta.answers, revision);
          recovered?.settled(interactionId, decision, revision);
          projection?.approvalSettled(interactionId, decision, revision);
        } });
      if (approvalMode !== undefined && !approvalRun) throw fail('RUNTIME_APPROVAL_UNAVAILABLE', 503);
      if (input.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
        if (projection) projection.start();
        else emit('run.started', { runId, sessionId, agentId, buildId, requestId: input.requestId });
        heartbeat = setInterval(() => { if (!res.destroyed && !abort.signal.aborted) res.write(': keepalive\n\n'); }, 15000); heartbeat.unref();
      }
      const invoke = () => {
        if (!savedResponse) activeRun.invocationId = input.requestId;
        return runner({ agentId, buildId, sessionId, occurrenceId: runId, input: input.input,
          ...(input.images?.length ? { images: input.images } : {}),
          ...(input.businessInvocation ? { businessInvocation: input.businessInvocation } : {}),
          ...(savedResponse ? { requireReplay: true } : {}), ...(isResponses ? { model: input.model } : {}),
          ...(approvalRun ? { approvalPolicy: approvalRun.policy } : {}),
          signal: abort.signal,
          ...(requestedMode || declaredPolicy?.permissionMode ? { permissionMode: requestedMode || declaredPolicy.permissionMode } : {}),
          ...(input.stream || projection ? { onFrame: frame => { if (!abort.signal.aborted && !savedResponse) { if (projection) projection.frame(frame); else emit(frame.kind === 'assistant' ? 'dsh.assistant' : 'dsh.event', frame.value); } } } : {}) });
      };
      // Business caller identity is a private Runtime context. It is not part
      // of the DSH prompt, persisted user message, model options, or response
      // body. MCP uses the bound context, and managed spans carry the business user ID.
      const invokeWithBusinessIdentity = () => runWithBusinessInvocation(input.businessInvocation,
        () => oauth ? oauth.run(input, invoke, emit, req.headers, abort.signal, withResourceContext,
          () => abort.abort(logAbort('oauth-cancel', fail('RUNTIME_CANCELLED', 409)))) : invoke());
      // The independent engine calls back for MCP tools over its own HTTP
      // request, which does not inherit this async context. Bind the turn's
      // business identity to its Session for exactly the duration of the run.
      const releaseBusinessBinding = bindBusinessInvocation(sessionId, input.businessInvocation);
      let result;
      try {
        result = withResourceContext
          ? await withResourceContext({ headers: req.headers, subjectDigest: input.permitSubjectDigest ?? input.principalDigest, signal: abort.signal,
            ...(input.agentKeyCaller ? { agentKeyCaller: true, storageSubjectDigest: input.principalDigest } : {}) }, invokeWithBusinessIdentity)
          : await invokeWithBusinessIdentity();
      } finally {
        activeRun.invocationId = undefined;
        // The engine may fail or be cancelled before the runner resolves. The
        // Session registry must never outlive this turn in either case.
        releaseBusinessBinding();
      }
      if (abort.signal.aborted) throw abort.signal.reason;
      await platformActions?.flushRun(input);
      abort.signal.throwIfAborted();
      const value = { ...result, requestId: input.requestId, runtimeRunId: runId, buildId };
      if (projection) {
        if (input.hosted) await hosted.flushRun(input);
        const prepared = savedResponse || projection.prepare(result);
        const persisted = responseProjection ? await responseProjection.save(projectionRequest, prepared,
          savedProjection?.events ?? projection.snapshot(), abort.signal) : null;
        const response = persisted?.response ?? prepared;
        abort.signal.throwIfAborted();
        if (savedResponse) projection.replay(response, persisted.events); else projection.publish(response);
        logRun('runtime.run.completed');
        if (input.stream) res.end('data: [DONE]\n\n'); else json(res, 200, isChat ? ksxcChatCompletion(response)
          : action ? { Code: 0, Message: 'Success', Action: action, RequestId: String(req.headers['x-ksc-request-id'] || ''), Data: response } : response);
      } else {
        logRun('runtime.run.completed');
        if (input.stream) { emit('run.completed', value); res.end(); } else json(res, 200, value);
      }
    } catch (error) {
      // Managed terminal acknowledgement follows native writer settlement,
      // including cancellation. A failed durability barrier is not success,
      // but it must not replace the failure that actually ended the run:
      // keep the original code for callers and record settlement separately.
      // A run that dies without a code loses its cause: `safeDiagnosticCode`
      // only keeps string codes, so a DOMException TimeoutError (code 23) reports
      // the inert fallback and the duration is the only surviving clue. Record
      // the raw name, message and call site before anything normalizes them.
      try {
        console.error('[agentkit-studio] run error', JSON.stringify(ksxc ? {
          code: safeClientCode(error?.code), status: error?.status,
        } : {
          name: String(error?.name || ''),
          code: typeof error?.code === 'number' ? error.code : String(error?.code || ''),
          message: String(error?.message || '').slice(0, 300),
          stack: String(error?.stack || '').split('\n').slice(0, 6)
            .map(line => line.trim().replace(/^at /, '')).join(' <- '),
        }));
      } catch { /* diagnostics never replace the failure */ }
      let settlementFailure;
      if (abort && platformActions) {
        try { await platformActions.settleRun(input); }
        catch (settlement) { settlementFailure = settlement; }
      }
      const code = error?.code || 'RUNTIME_RUN_FAILED';
      const status = ksxc ? ksxcFailureStatus(error) : error?.status || 500;
      // Client-facing codes stay inside the documented families, so an upstream
      // family such as CODEX_TURN_FAILED would collapse to RUNTIME_RUN_FAILED.
      // Keep the inert diagnostic token in the run log; it carries no message.
      const diagnosticCode = code === safeClientCode(code) ? '' : safeDiagnosticCode(code);
      // Only the managed Responses stream carries detail; the internal build
      // endpoints keep the code-only contract (see the credential test).
      const detail = ksxc || safeClientMessage(error?.message) === code ? '' : safeClientMessage(error?.message);
      logRun(['RUNTIME_CANCELLED', 'RUNTIME_CLIENT_DISCONNECTED'].includes(code) ? 'runtime.run.cancelled' : 'runtime.run.failed', code,
        { ...(settlementFailure ? { settlementCode: settlementFailure?.code || 'RUNTIME_SETTLEMENT_FAILED' } : {}),
          ...(diagnosticCode ? { diagnosticCode } : {}) });
      if (res.headersSent && !res.destroyed) {
        if (isChat) res.end(`data: ${JSON.stringify(ksxcChatError(safeClientCode(code), status))}\n\ndata: [DONE]\n\n`);
        else if (projection) { projection.fail(code, detail); res.end('data: [DONE]\n\n'); }
        else res.end(`event: run.failed\ndata: ${JSON.stringify({ runId, error: { code } })}\n\n`);
      }
      else if (!res.destroyed) json(res, status, action ? { Code: status, ReasonCode: code, Message: code, Action: action,
        RequestId: String(req.headers['x-ksc-request-id'] || ''), Data: { ReasonCode: code, Error: { Code: code } } }
        : isChat ? ksxcChatError(safeClientCode(code), status) : { error: { code } });
    } finally {
      clearInterval(heartbeat); approvalRun?.close();
      if (observationSessionId) observe('clearRunIdentity', observationSessionId);
      if (abort && active.get(runId)?.abort === abort) active.delete(runId);
    }
  });
  const closeMux = managed && typeof platformActions?.openNativeDshMux === 'function'
    ? registerManagedDshMux(server, (req, signal) => {
      authenticate(req.headers);
      verifyTarget(req.headers);
      return platformActions.openNativeDshMux(req.headers, signal);
    }) : undefined;
  server.requestTimeout = 30000;
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, () => { server.off('error', reject); resolve(); }); });
  oauth?.startRecovery(`http://127.0.0.1:${server.address().port}`);
  return {
    address: server.address(),
    close: async () => {
      closing = true;
      closeMux?.();
      for (const { abort } of active.values()) abort.abort(logAbort('runtime-stopping', fail('RUNTIME_STOPPING', 503)));
      const closed = new Promise(resolve => server.close(resolve));
      server.closeAllConnections();
      await closed;
    },
  };
}
