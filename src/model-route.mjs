import { DEFAULT_KSYUN_BASE_URL } from './model-endpoint.mjs';

export const DEFAULT_KSYUN_MODEL = 'deepseek-v4.1-flash-1214';
export const KSYUN_DEFAULT_ROUTE = 'agentkit-studio-ksyun-http-kspmas-ksyun-com-v1';
export const HARNESS_SERVICE_MODEL_PROVIDER = 'agentkit-studio-harness-service';
export const ROUTEMIND_PROVIDER = 'routemind-auto';
export const ROUTEMIND_MODEL = 'auto';

// Older drafts store resource objects or only a list. Keep the explicit
// primary first so publication and chat resolve the same connection.
export function boundModelIds(bindings = {}) {
  const list = Array.isArray(bindings?.modelProfileIds) ? bindings.modelProfileIds : [];
  return [...new Set([bindings?.modelProfileId, ...list].map(value =>
    typeof value === 'string' ? value : value?.resourceId || value?.id).filter(Boolean).map(String))];
}

// Legacy Agent bindings use "default" before native settings assign a stable ID.
// A real profile with this ID (including a disabled one) always owns that binding.
export function legacyKingsoftDefault(profiles) {
  if (profiles.some(item => item.id === 'default')) return;
  const kingsoft = profiles.filter(item => item.enabled !== false && item.dshProvider === KSYUN_DEFAULT_ROUTE);
  return kingsoft.find(item => item.default) || kingsoft.find(item => item.modelName === DEFAULT_KSYUN_MODEL);
}

export function providerCredentialRef(route) {
  return route.toUpperCase().replace(/[^A-Z0-9]+/g, '_') + '_API_KEY';
}

// nativeModelProfiles hashes [route, model] into this reserved identifier.
export function isNativeModelProfileId(value) {
  return /^dsh-[a-f0-9]{24}$/.test(value);
}

/**
 * The DSH route a model belongs to.
 *
 * DSH groups the model selector by route, so a route is a *provider*: every
 * model of one connection must share one route, or the same provider shows up
 * once per model. The connection id is the stable key; a profile without one
 * (legacy single-model configs) falls back to the provider+endpoint identity so
 * two models on the same gateway still land together.
 * @param {object} profile - a Studio model profile.
 * @param {number} [index] - position, for a profile with no identity at all.
 * @returns {string} the route name.
 */
export function dshModelRoute(profile = {}, index = 0) {
  if (profile?.dshProvider) return profile.dshProvider;
  const provider = String(profile?.provider || 'ksyun').trim() || 'ksyun';
  const connection = String(profile?.connectionId || '').trim();
  // The first-run profile keeps its installed route when its default endpoint moves to HTTPS.
  if (!connection && provider === 'ksyun' && profile?.id === 'default' && profile.baseUrl === DEFAULT_KSYUN_BASE_URL) return KSYUN_DEFAULT_ROUTE;
  const identity = connection || `${provider}|${String(profile?.baseUrl || '').trim()}`;
  const id = identity || `${provider}:model-${index + 1}`;
  return `agentkit-studio-${id.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`.slice(0, 64);
}
