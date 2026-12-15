import { cloudAgentIdFromSessionPreset, isLocalSessionPreset } from '../state/conversation-agent.mjs';

// A cloud model or a remembered picker choice does not determine where the
// Agent runs. Read the binding stored with this specific session.
export function sessionLocation(presetId) {
  if (isLocalSessionPreset(presetId) || /^agentkit-studio-agent-team-role-[a-f0-9]{24}-r[1-9]\d*(?:-|$)/.test(presetId)) return 'local';
  return cloudAgentIdFromSessionPreset(presetId) ? 'cloud' : null;
}

const labels = { local: '本地智能体', cloud: '云端智能体' };

export function locationIcon(h, location, size = 14, decorative = false) {
  if (!location) return null;
  return h('svg', { viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor',
    strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', focusable: 'false',
    'data-studio-location': location, className: 'ak-session-location',
    ...(decorative ? { 'aria-hidden': true } : { role: 'img', 'aria-label': labels[location] }) },
  h('path', { d: location === 'cloud'
    ? 'M7 19a5 5 0 1 1-.26-10 6.5 6.5 0 0 1 12.6 1.6A4.25 4.25 0 0 1 18 19Z'
    : 'M5 4.5h14a1.5 1.5 0 0 1 1.5 1.5v10H3.5V6A1.5 1.5 0 0 1 5 4.5ZM2 19.5h20' }));
}

export function installSessionLocations(ctx, h) {
  // DSH already maintains the list projection. Reading it requires neither
  // opening individual sessions nor fetching the cloud catalog.
  for (const seat of ['trailing', 'hover']) {
    const name = 'sidebar.session.row.' + seat;
    ctx.slots.inject(name, () => ctx.slots.register({ name, id: 'agentkit-studio-location', order: 0 },
      function SessionLocation({ sessionId, useSessions }) {
        const presetId = useSessions(state => {
          const session = state.byId[sessionId];
          return session?.blank ? undefined : session?.projectionValues?.agentPreset;
        });
        const location = sessionLocation(presetId);
        if (!location) return null;
        return seat === 'trailing' ? locationIcon(h, location)
          : h('div', { className: 'ak-session-location-detail' }, locationIcon(h, location, 14, true), labels[location]);
      }));
  }
}
