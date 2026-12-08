import { normalizeModelEndpoint } from './model-endpoint.mjs';

/** An ep-* identifier is necessary for a custom endpoint. The operator
 * explicitly selects an endpoint whose routing strategy is set to balanced. */
export function isStarFlowInferenceEndpoint(profile) {
  if (typeof profile?.modelName !== 'string' || !/^ep-[a-z0-9-]+$/i.test(profile.modelName)) return false;
  try {
    const url = new URL(normalizeModelEndpoint(profile.baseUrl, profile.provider));
    return url.origin === 'https://kspmas.ksyun.com' && url.pathname === '/v1';
  } catch {
    return false;
  }
}


/** Direct role models use the same trusted StarFlow API and the Chat wire. */
export function isDirectStarFlowRole(profile) {
  try {
    const url = new URL(normalizeModelEndpoint(profile.baseUrl, profile.provider));
    return url.origin === 'https://kspmas.ksyun.com' && url.pathname === '/v1'
      && typeof profile.modelName === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,127}$/.test(profile.modelName)
      && !/^ep-/i.test(profile.modelName) && (!profile.protocol || profile.protocol === 'openai-chat');
  } catch {
    return false;
  }
}
