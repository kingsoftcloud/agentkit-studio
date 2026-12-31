/** Native DSH presentation; frozen cloud runtime owns prompts, resources and tools. */
import { randomUUID } from 'node:crypto';
import { CLOUD_PROVIDER, deploymentSessionId } from './deployment-agents.mjs';
import { clampExecutionMode } from './execution-policy.mjs';
import { sha256, portableError } from './portable-resources.mjs';
import { cloudFrames } from './providers/dsh-runtime.mjs';
import { createResponsesToolRecorder } from './providers/codex-tool-events.mjs';
import { sanitizeResourceCheck } from './resource-checks.mjs';
import { hostedHarnessView, HOSTED_HARNESS_VIEW_EVENT, HOSTED_HARNESS_VIEW_PATH } from './harness-view-presentation.mjs';
import { ENGINE_VIEW_CONTRACT, NATIVE_ENGINE_EVENT } from './providers/native-engine-runtime.mjs';
import { fetchEngineServiceView } from './providers/engine-service-client.mjs';
import { cloudStreamGuard, traceIdentifier } from './cloud-chat-contract.mjs';
import { cloudDisconnectError } from './host/services/cloud-observability.mjs';
import { STUDIO_SOURCE_HEADERS } from './cloud-headers.mjs';

export function createDeploymentHarnessView({ agents, fetchImpl }) {
  return async (agentId, sha256) => {
    if (!/^ar-[A-Za-z0-9-]+$/.test(agentId)) return null;
    const { endpoint, token, capabilities } = await (await agents()).connect(agentId);
    if (!capabilities?.includes('harness-task-view')) return null;
    return fetchEngineServiceView(endpoint, token, sha256, fetchImpl, HOSTED_HARNESS_VIEW_PATH);
  };
}

async function ensureSignedCloudSession(signedClient, agentId, sessionId, signal) {
  try { await signedClient.action('GetSession', { SessionId: sessionId }, { signal }); }
  catch (error) {
    if (error?.status !== 404) throw error;
    await signedClient.action('CreateSession', { AgentId: agentId, SessionId: sessionId, Tags: { source: 'agentkit-studio' } }, { signal });
  }
}

export function createDeploymentConversation({ agents, fetchImpl = fetch, observability, permissionModeFor }) {
  return async function* stream(options) {
    const studioTurn = options.studioTurn;
    let bootstrap;
    const { agent, endpoint, token, capabilities, allowedPermissionModes = [], executionModeSwitching, managedIdentity, signedClient } =
      await (await agents()).connect(options.agentId, { conversation: true, signal: options.signal,
        onVerified: info => { bootstrap = info; } });
    if ((options.cloudVersionId || 'initial') !== (agent.deployment.versionId || 'initial')) {
      throw portableError('DEPLOYMENT_SESSION_VERSION_CHANGED', '云端 Agent 已升级或回滚，请开启新会话使用当前版本；此会话历史仍保留');
    }
    const selected = options.studioSelectedModel || options.model;
    if (options.provider !== CLOUD_PROVIDER || !(agent.deployment.models || [agent.deployment.model]).includes(selected)) {
      throw portableError('DEPLOYMENT_MODEL_FROZEN', '请选择“云端部署”组中该冻结版本已绑定的模型；新增模型需修改 Agent 并构建后更新实例');
    }
    if (selected !== agent.deployment.model && capabilities && !capabilities.includes('bound-model-selection')) {
      throw portableError('DEPLOYMENT_MODEL_SWITCH_UNAVAILABLE', '当前云端镜像尚不支持切换绑定模型，请在构建与部署中更新原实例的镜像版本');
    }
    if (!options.sessionId || !options.userMessage?.id) throw portableError('DEPLOYMENT_SESSION_REQUIRED', '云端对话需要原生会话和消息标识');
    const request = { input: options.input, stream: true, model: selected,
      session_id: deploymentSessionId(options.sessionId),
      request_id: `message-${sha256(JSON.stringify([options.sessionId, options.userMessage.id])).slice(0, 40)}` };
    studioTurn?.request({ requestId: request.request_id });
    // The runtime owns the ceiling; a conversation may only select a mode the
    // frozen image declares. Old images ignore the absent header entirely.
    let permissionMode = null;
    if (executionModeSwitching && typeof permissionModeFor === 'function' && allowedPermissionModes.length) {
      const requested = await permissionModeFor(options.agentId);
      const clamped = requested ? clampExecutionMode(requested, allowedPermissionModes.at(-1)) : null;
      if (clamped && allowedPermissionModes.includes(clamped)) permissionMode = clamped;
    }
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'text/event-stream',
      ...(permissionMode ? { 'x-agentkit-permission-mode': permissionMode } : {}) };
    const ownView = capabilities?.includes('harness-task-view') === true;
    // The signed RunAgent Action is ownership-safe, but its response is held
    // until the run ends. Once a signed session exists, read the same RunAgent
    // stream through the public runtime endpoint with the deployment API key.
    const runtimeStream = Boolean(signedClient && endpoint && token && agent.deployment.environment !== 'pre-online');
    let responseId, verified = false, response, complete = false, exchange, dispatched = false, detached = false;
    const mismatch = () => portableError('DEPLOYMENT_RESPONSE_MISMATCH', '云端响应与当前 Agent 冻结版本不匹配');
    const verify = signedClient && cloudStreamGuard({ agentId: managedIdentity?.agentId || agent.deployment.agentId, sessionId: request.session_id,
      invocationId: request.request_id }, mismatch);
    const startedAt = new Date().toISOString(), events = [], resourceChecks = [];
    const bindings = agent.spec?.bindings || {}, ids = values => (values || []).map(item => typeof item === 'string' ? item : item.resourceId || item.id).filter(Boolean);
    const resourceBindings = { mcpServers: ids(bindings.mcpServers), skills: ids(bindings.skills),
      platform: (bindings.plugins || []).map(item => item.config?.binding?.resource).filter(Boolean).map(item => ({ kind: item.kind, id: item.id || item.resourceId })) };
    let status = 'failed';
    const recordEvent = (event_type, payload) => events.push({ event_type, at: new Date().toISOString(), session_id: options.sessionId, run_id: responseId, payload });
    const toolRecorder = createResponsesToolRecorder(options.session, recordEvent, { render: !ownView });
    const onEvent = event => {
      const type = event.type || event.event;
      // The legacy frozen runtime mirrors its native conversation handle
      // outside the signed response, which carries the public session label.
      const mirrored = !managedIdentity && event.session_id === event.response?.conversation?.id
        && event.response?.session_id === request.session_id;
      verify?.(mirrored ? { ...event, session_id: request.session_id } : event);
      if (['response.created', 'response.in_progress', 'response.completed'].includes(type)) {
        const current = event.response || event, identity = current.metadata?.agentkit;
        const identityMatches = managedIdentity
          ? identity?.agentId === managedIdentity.agentId && identity.versionId === managedIdentity.versionId
            && identity.manifestSha256 === managedIdentity.manifestSha256
          : identity?.agentId === agent.deployment.agentId && identity.buildId === agent.deployment.buildId;
        if (!identityMatches || (signedClient && current.session_id !== request.session_id)
          || !/^resp_[a-f0-9]{32}_[a-f0-9]{32}_[a-f0-9]{32}$/.test(current.id || '')
          || (responseId && current.id !== responseId) || (current.model && current.model !== request.model)) {
          throw mismatch();
        }
        responseId = current.id; verified = true;
        studioTurn?.cloud({ runId: responseId });
        if (type === 'response.completed') {
          complete = true; status = 'completed'; recordEvent('run.completed', { usage: current.usage });
          for (const value of identity.resourceChecks || []) {
            const check = sanitizeResourceCheck(value);
            if (check && !resourceChecks.some(item => JSON.stringify(item) === JSON.stringify(check))) {
              resourceChecks.push(check); recordEvent('resource.checked', check);
            }
          }
        }
        else if (type === 'response.created') recordEvent('run.started', { cloudAgentId: options.agentId, buildId: agent.deployment.buildId, model: request.model, responseId });
      }
      if (!verified) throw portableError('DEPLOYMENT_RESPONSE_UNVERIFIED', '云端流未返回可核验的 Agent 身份');
      exchange?.observe(event);
      if (type === HOSTED_HARNESS_VIEW_EVENT) {
        const frame = event.harness_view;
        if (ownView && frame?.contract === ENGINE_VIEW_CONTRACT) {
          const view = hostedHarnessView({ type: NATIVE_ENGINE_EVENT, data: { view: frame.sha256, event: frame.event } });
          if (view) options.session?.append?.(NATIVE_ENGINE_EVENT, {
            runId: responseId, view: view.sha256, event: view.event, deploymentAgentId: options.agentId,
          }, { ignorable: true });
        }
        return true;
      }
      if (type === 'response.resource_check') {
        const check = sanitizeResourceCheck(event.check);
        if (check) {
          resourceChecks.push(check); recordEvent('resource.checked', check);
        }
        return false;
      }
      if (type === 'response.output_item.done' && event.item?.status === 'incomplete'
        && !['function_call', 'mcp_approval_request', 'mcp_user_question'].includes(event.item.type)) {
        throw portableError('CLOUD_STREAM_INCOMPLETE', '云端推理尝试未完成，请检查运行结果');
      }
      return toolRecorder.observe(event);
    };
    try {
      studioTurn?.stage('dispatch');
      if (signedClient) exchange = await studioTurn?.beginCloud?.({ agentId: options.agentId, wireSessionId: request.session_id,
        invocationId: request.request_id, bootstrap });
      options.signal?.throwIfAborted();
      dispatched = true;
      if (runtimeStream) await ensureSignedCloudSession(signedClient, options.agentId, request.session_id, options.signal);
      const runPayload = {
        AgentId: options.agentId, SessionId: request.session_id, InvocationId: request.request_id,
        ApiFormat: 'responses', Stream: true, Model: selected, ResponsesInput: request.input,
        ...(permissionMode || exchange?.approvalMode ? { Metadata: { agentengine: {
          ...(permissionMode ? { permission_mode: permissionMode } : {}),
          ...(exchange?.approvalMode ? { tool_approval_mode: exchange.approvalMode } : {}),
        } } } : {}),
      };
      response = runtimeStream
        ? await fetchImpl(`${endpoint}/agentengine/api/v1/RunAgent`, {
          method: 'POST',
          headers: { ...headers, ...STUDIO_SOURCE_HEADERS, 'X-Ksc-Request-Id': randomUUID(), 'X-Ksc-Region': agent.deployment.region || 'cn-beijing-6' },
          body: JSON.stringify(runPayload),
          redirect: 'error', signal: options.signal,
        })
        : signedClient
        ? await signedClient.streamAction('RunAgent', runPayload, { signal: options.signal })
        : await fetchImpl(`${endpoint}/v1/responses`, { method: 'POST', headers, body: JSON.stringify(request), redirect: 'error', signal: options.signal });
      studioTurn?.request({ requestId: traceIdentifier(response.headers.get('x-request-id')) });
      if (!response.ok || !response.headers.get('content-type')?.includes('text/event-stream')) {
        if ([401, 403].includes(response.status)) studioTurn?.stage('authorization');
        throw portableError(response.status === 401 ? 'DEPLOYMENT_ACCESS_REJECTED' : 'DEPLOYMENT_RUN_FAILED',
          `云端对话请求未成功（HTTP ${response.status}），请在该智能体详情的「云端 Agent」下查看运行状态`);
      }
      studioTurn?.stage('stream');
      yield* cloudFrames(response.body, options.signal, { onEvent });
    } catch (error) {
      detached = !options.signal?.aborted;
      status = options.signal?.aborted ? 'canceled' : 'failed';
      recordEvent(`run.${status}`, { code: error?.code || 'DEPLOYMENT_CONNECTION_FAILED' });
      if (options.signal?.aborted) throw portableError('CLOUD_RUN_CANCELLED', '云端运行已取消');
      const transportLost = error?.code === 'SERVER_UNAVAILABLE' && (signedClient || verified);
      if (dispatched && (transportLost || (!error?.code && verified))) {
        throw await cloudDisconnectError(signedClient, { agentId: options.agentId,
          sessionId: request.session_id, invocationId: request.request_id, accepted: verified }, options.signal);
      }
      if (error?.code) throw error;
      throw portableError('DEPLOYMENT_CONNECTION_FAILED', '云端对话连接失败，请检查网络和运行状态');
    } finally {
      exchange?.close();
      if (signedClient && dispatched && !complete && !detached && (response || options.signal?.aborted)) {
        await signedClient.action('CancelRun', { AgentId: options.agentId, SessionId: request.session_id,
          InvocationId: request.request_id }, { signal: AbortSignal.timeout(5000) }).catch(() => {});
      }
      toolRecorder.close();
      if (verified) await (studioTurn || observability)?.syncTrace({ traceId: `cloud_${sha256(JSON.stringify([options.agentId, responseId]))}`, sessionId: options.sessionId,
        agentId: options.agentId, agentName: agent.metadata?.name, executionLocation: 'cloud', status, startedAt,
        completedAt: new Date().toISOString(), events, provenance: { cloudAgentId: options.agentId, agentId: agent.deployment.agentId,
          ...(signedClient ? { cloudSessionId: request.session_id, cloudInvocationId: request.request_id } : {}),
          buildId: agent.deployment.buildId, versionId: agent.deployment.versionId || 'initial', responseId, model: request.model, resourceChecks,
          ...(managedIdentity ? { runtimeVersionId: managedIdentity.versionId, manifestSha256: managedIdentity.manifestSha256 } : {}),
          revision: agent.metadata?.revision, models: agent.deployment.models || [agent.deployment.model], resourceBindings,
          environment: agent.deployment.environment, region: agent.deployment.region } }).catch(() => {});
      if (!complete) {
        await response?.body?.cancel().catch(() => {});
        if (!signedClient && responseId) await fetchImpl(`${endpoint}/v1/responses/${responseId}/cancel`, { method: 'POST', headers,
          redirect: 'error', signal: AbortSignal.timeout(5000) }).then(reply => reply.body?.cancel()).catch(() => {});
      }
    }
  };
}
