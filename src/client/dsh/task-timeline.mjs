import { agentFromSessionPreset, cloudAgentIdFromSessionPreset } from '../state/conversation-agent.mjs';
import { HARNESS_SERVICE_PRESET_SUFFIX } from '../../harness-service-preset.mjs';
import { isNativeTurnRuntimeType, isStudioRuntimeType } from '../../runtime-types.mjs';

const deliveryUrl = params => 'api/agentkit.native-web-delivery?' + new URLSearchParams(params);

async function loadDeliveryEvidence(sessionId, seq, signal) {
  const response = await fetch(deliveryUrl({ sessionId, seq, mode: 'summary' }), { credentials: 'same-origin', signal });
  if (!response.ok) return null;
  const evidence = await response.json();
  return { ...evidence, screenshots: evidence.screenshots.map(path => ({
    path, href: deliveryUrl({ sessionId, seq, path, mode: 'image' }),
  })) };
}

async function resolveWebDelivery(ctx, sessionId, delivery, signal) {
  const href = deliveryUrl({ sessionId, seq: delivery.seq, path: delivery.path, ...(delivery.application ? { application: '1' } : {}) });
  const response = await fetch(href, { method: 'HEAD', credentials: 'same-origin', signal });
  if (!response.ok) return null;
  const browserUrl = async openSignal => {
    const response = await fetch(href + '&mode=sidebar', { credentials: 'same-origin', signal: openSignal });
    if (!response.ok) throw Error('无法打开交付网页');
    const { url } = await response.json();
    const preview = new URL(url);
    const validTarget = delivery.application
      ? preview.hostname === '127.0.0.1' && preview.port && preview.pathname === '/' && !preview.search && !preview.hash
      : /^preview-[a-f0-9]{24}\.localhost$/.test(preview.hostname) && /^\/[a-f0-9]{48}\//.test(preview.pathname);
    if (preview.protocol !== 'http:' || preview.username || preview.password || !validTarget)
      throw Error('交付网页地址无效');
    openSignal.throwIfAborted();
    return preview.href;
  };
  const openInSidebar = ctx.get('sidebarRightTabs')?.get('browser') === undefined ? undefined
    : async openSignal => ctx.sidebarRight.openTab('browser', { params: { url: await browserUrl(openSignal) } });
  return { href, browserUrl, ...(openInSidebar ? { openInSidebar } : {}) };
}

/** Select the signed UI as a unit before creating the timeline and child panel. */
export function compatibleHarnessUI(slots, module) {
  if (!module) return;
  const name = 'conversation.chat.presentation';
  const topology = slots?.snapshot?.(name) ?? [];
  if (topology.some(node => node.type === 'slot' && node.name === name && node.kind === 'single')) return module;
}

// The signed renderer registers a single presentation for every conversation.
// Only wrap that registration, leaving its session hooks and sidebar slots intact.
function timelineContext(ctx, React, hostPresets) {
  const slots = {
    inject: (...args) => ctx.slots.inject(...args),
    register(definition, View) {
      if (definition.name !== 'conversation.chat.presentation') return ctx.slots.register(definition, View);
      return ctx.slots.register(definition, function ConversationPresentation(props) {
        const open = props.useSession(session => session.openState === 'open');
        const ready = props.useSessions(state => state.projectionsBySession?.[props.sessionId]?.state === 'ready');
        const preset = props.useProjection('agentPreset');
        // Only trust the live preset of this retained session. List hints and
        // the UI's last selection can lag a revision or a session switch.
        if (open && ready && preset && (preset === 'standard'
          || hostPresets.get(ctx.sessions.binding(props.sessionId)) === preset)) return props.fallback;
        return React.createElement(View, props);
      });
    },
  };
  return Object.create(ctx, { slots: { value: slots } });
}

/** The active plugin owns its timeline; the Host's transcript is available without it. */
export function installTaskTimeline(ctx, options, installRenderer) {
  if (!installRenderer) return;
  const hostPresets = new WeakMap();
  installRenderer(timelineContext(ctx, options.ui.React, hostPresets), { ...options, loadDeliveryEvidence, resolveWebDelivery: (...args) => resolveWebDelivery(ctx, ...args),
    isIndependentPreset: presetId => typeof presetId === 'string' && presetId.endsWith(HARNESS_SERVICE_PRESET_SUFFIX),
    resolveAgentFromPreset: (presetId, agents) => {
      const id = agentFromSessionPreset(presetId, agents);
      if (id) return id;
      // Cloud history and per-run team roles have no local Agent catalog entry.
      if (cloudAgentIdFromSessionPreset(presetId) || /^agentkit-studio-agent-team-role-[a-f0-9]{24}-r\d+(?:-|$)/.test(presetId)) return null;
      if (typeof presetId === 'string' && presetId.startsWith('agentkit-studio-agent-'))
        throw Error('当前会话的智能体配置暂不可用，请重试读取');
      return null;
    } });
  // The Host already resolves the runtime when admitting a local or cloud
  // Agent. Forget that answer with the binding, including on history reopen.
  return (sessionId, { presetId, runtime }) => {
    const binding = ctx.sessions.binding(sessionId);
    if (!binding) return;
    if (isStudioRuntimeType(runtime) && !isNativeTurnRuntimeType(runtime)) hostPresets.set(binding, presetId);
    else hostPresets.delete(binding);
  };
}
