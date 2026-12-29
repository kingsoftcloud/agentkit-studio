import { PLATFORM_VERSION_PREFIX, verifyCloudChatBootstrap, cloudChatError as chatError,
  cloudAgentIdFromSessionPreset, cloudRouteUnavailable } from '../../cloud-chat-contract.mjs';
import { isDshUserInput } from '../../providers/dsh-messages.mjs';
import { dshPresetId } from '../../agent-preset-admission.mjs';
import { deploymentSessionId } from '../../deployment-agents.mjs';

// Only expose bounded metadata. Gateway messages can contain caller data.
function bootstrapFailure(error) {
  const { code, status, requestId } = error || {};
  if (status === 401 || status === 403) {
    return chatError('CLOUD_CHAT_ACCESS_DENIED', '当前云端身份无权使用该 Agent 的对话，请核对登录账号和授权。', 'authorization', requestId);
  }
  const failure = (kind, message) => chatError(kind, message, 'routing', requestId);
  if (code === 'DEPLOYMENT_TLS_UNTRUSTED') return failure(code, '云端对话入口的证书校验失败，请联系管理员检查证书链。');
  if (code === 'SERVER_UNAVAILABLE') return failure('CLOUD_CHAT_CHECK_NETWORK', '未能连接云端对话服务，请检查网络后重试。');
  if (status === 429) return failure('CLOUD_CHAT_CHECK_RATE_LIMITED', '云端对话检查被限流，请稍后重试。');
  if (code === 'SERVER_INVALID_RESPONSE' && status === 200) return failure('CLOUD_CHAT_CHECK_INVALID_RESPONSE', '云端对话检查返回了无效响应。');
  if (Number.isInteger(status) && status >= 400 && status < 600) {
    return failure(`CLOUD_CHAT_CHECK_FAILED_${status}`, `云端对话检查失败（${status}），请核对实例状态后重试。`);
  }
  return failure('CLOUD_CHAT_CHECK_FAILED', '暂时无法核验云端 Agent 的对话能力，请检查连接后重试。');
}

export function createCloudChatReadiness({ registry, sessions, sessionQuery, agents, deploymentAgents, serverClient, compatible, restorePreset, onFailure, turnObservation }) {
  const checkedTurns = new WeakSet();
  const presetFor = session => session && (registry()?.presetForSession?.(session) ?? session.header?.agentPreset);
  const cloudAgentIdForSession = id => cloudAgentIdFromSessionPreset(presetFor(sessions()?.get(id)));

  async function check({ agentId, presetId, liveAgent, signal, restoreMissing = false, hasImage = false, onVerified }) {
    signal?.throwIfAborted();
    compatible();
    if (cloudAgentIdFromSessionPreset(presetId) !== agentId) throw cloudRouteUnavailable();
    const presets = registry();
    let entry = await presets?.resolve(presetId).catch(() => null);
    if (!entry && presets && restoreMissing && restorePreset) {
      await restorePreset(presetId);
      signal?.throwIfAborted();
      entry = await presets.resolve(presetId).catch(() => null);
    }
    if (entry?.id !== presetId || entry.broken || liveAgent && presets.composedPreset(liveAgent.ctx) !== presetId) throw cloudRouteUnavailable();
    const plugins = await presets.pluginsFor(presetId).catch(() => []);
    const route = plugins.find(plugin => plugin.id === 'studio-runtime' && plugin.name === '@kingsoftcloud/agentkit-studio/dsh-runtime-plugin');
    if (route?.config?.agentId !== agentId || route.config.local !== false) throw cloudRouteUnavailable();

    const deployments = await deploymentAgents();
    const external = route.config.source === 'agentengine-managed-runtime'
      && typeof route.config.cloudVersionId === 'string' && route.config.cloudVersionId.startsWith(PLATFORM_VERSION_PREFIX);
    let linked;
    try { linked = await deployments.get(agentId, { conversation: external, signal }); }
    catch (error) {
      if (error?.code === 'DEPLOYMENT_ACCOUNT_CHANGED') throw chatError(error.code, error.message, 'authorization', error.requestId);
      if (error?.code !== 'DEPLOYMENT_AGENT_NOT_FOUND') throw error;
    }
    if (external && (!linked?.managedRuntime || linked.source !== route.config.source
      || linked.deployment?.versionId !== route.config.cloudVersionId || linked.spec?.runtime?.type !== route.config.runtime)) throw cloudRouteUnavailable();
    if (linked) {
      const version = linked.deployment?.versionId;
      const expected = dshPresetId(agentId, linked.metadata?.revision, version === 'initial' ? '' : version);
      if (linked.metadata?.id !== agentId || presetId !== expected || linked.deployment?.available !== true) throw cloudRouteUnavailable();
      // Studio deployments own a separate runtime credential and read back
      // the running identity. KSXC still executes through the RunAgent Action.
      if (!external && linked.spec?.runtime?.type !== 'ksxc') {
        let connection, bootstrap;
        try { connection = await deployments.connect(agentId, { conversation: true, signal, onVerified: info => { bootstrap = info; } }); }
        catch (error) {
          signal?.throwIfAborted();
          if (error?.failureStage) throw error;
          if (error?.action === 'GetAgentUiBootstrap') throw bootstrapFailure(error);
          if ([error, error?.cause].some(item => /^(CERT_|ERR_TLS_|UNABLE_TO_(GET|VERIFY)_|SELF_SIGNED_CERT|DEPTH_ZERO_SELF_SIGNED_CERT)/.test(item?.code || '')))
            throw chatError('DEPLOYMENT_TLS_UNTRUSTED', '云端对话入口的证书校验失败，请检查证书链或联系管理员。', 'routing', error?.requestId);
          const denied = [401, 403].includes(error?.status) || /DENIED|ACCESS|CREDENTIAL|AUTH/.test(error?.code || '');
          throw chatError(error?.code || 'CLOUD_CHAT_CHECK_FAILED',
            denied ? '当前身份无法取得该部署的对话授权，请核对连接和授权。' : '暂时无法连接该云端部署，请检查运行状态。',
            denied ? 'authorization' : 'routing', error?.requestId);
        }
        if (connection.agent?.metadata?.id !== agentId || connection.agent?.deployment?.versionId !== version) throw cloudRouteUnavailable();
        signal?.throwIfAborted();
        if (connection.signedClient && bootstrap) onVerified?.(bootstrap, deploymentSessionId);
        return { agentId, presetId };
      }
    }

    // This is the Server's authenticated, read-only conversation admission.
    // It covers the live chat surface for the current caller, including the
    // KSXC account catalog. RunAgent still makes the per-request decision.
    let result;
    try { result = await (await serverClient()).action('GetAgentUiBootstrap', { AgentId: agentId }, { signal }); }
    catch (error) {
      signal?.throwIfAborted();
      throw bootstrapFailure(error);
    }
    const info = verifyCloudChatBootstrap(result, agentId);
    if (hasImage && (linked?.spec?.runtime?.type ?? route.config.runtime) === 'ksxc'
      && !(Array.isArray(info.Models) && info.Models.some(model => Array.isArray(model?.inputModalities)
        && model.inputModalities.includes('image')))) {
      throw chatError('CLOUD_IMAGE_INPUT_UNAVAILABLE', '当前云端 KSXC 尚未开放图片输入，请更新托管镜像和服务端，或先发送文字。', 'routing', result?.requestId);
    }
    signal?.throwIfAborted();
    onVerified?.(info);
    return { agentId, presetId };
  }

  async function forSession(sessionId, signal, { recover = false, interaction } = {}) {
    const session = sessions()?.get(sessionId);
    let presetId = presetFor(session);
    // History is readable before DSH activates a cold Session. Verify the
    // preset in its durable projection without starting an Agent or a turn.
    if (!session && sessionQuery) {
      const observation = await sessionQuery()?.observeSession(sessionId, { signal }).catch(() => null);
      try {
        if (observation?.header.id === sessionId) presetId = observation.projections?.values.agentPreset;
      } finally {
        observation?.[Symbol.dispose]();
      }
    }
    signal?.throwIfAborted();
    const agentId = cloudAgentIdFromSessionPreset(presetId);
    if (!agentId) throw cloudRouteUnavailable();
    let info, wireSessionId = sessionId;
    const admission = await check({ agentId, presetId, liveAgent: agents()?.get(sessionId), signal, restoreMissing: true,
      onVerified: (value, mapSession) => { info = value; if (mapSession) wireSessionId = mapSession(sessionId); } });
    if (interaction && (!turnObservation || !info || interaction.agentId !== agentId || interaction.presetId !== presetId
      || !session)) throw cloudRouteUnavailable();
    const checkBinding = () => {
      signal?.throwIfAborted();
      const current = sessions()?.get(sessionId);
      if (session && current !== session || current && presetFor(current) !== presetId) throw cloudRouteUnavailable();
    };
    if (interaction || recover && turnObservation && info) {
      const binding = { sessionId, wireSessionId, agentId, info, signal, server: await serverClient() };
      checkBinding();
      if (interaction) return turnObservation.submit(binding, interaction);
      const recovery = await turnObservation.recover(binding);
      checkBinding();
      return { ...admission, sessionId, recovery };
    }
    return admission;
  }

  async function beforeStep({ agent, messages, signal }, next) {
    const presetId = presetFor(agent?.session), agentId = cloudAgentIdFromSessionPreset(presetId);
    if (agentId && !checkedTurns.has(signal)) {
      const user = messages?.findLast(isDshUserInput);
      const hasImage = Array.isArray(user?.content) && user.content.some(part => part?.type === 'image' && part.offloaded !== true);
      try { await check({ agentId, presetId, liveAgent: agent, signal, hasImage,
        onVerified: (info, mapSession) => turnObservation?.authorize(agent.session, info, mapSession?.(agent.session.id)) }); }
      catch (error) {
        onFailure?.(agent.session.id, error, user?.source?.rpcId);
        throw error;
      }
      if (signal) checkedTurns.add(signal);
    }
    return next();
  }

  return { check, forSession, beforeStep, cloudAgentIdForSession };
}
