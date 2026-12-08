export const OPERATIONS_FOCUS_KEY = 'agentkit-studio:operations-focus';

export function readOperationsFocus(window) {
  try {
    const focus = JSON.parse(window.localStorage.getItem(OPERATIONS_FOCUS_KEY));
    if (!focus?.agentId || typeof focus.agentId !== 'string') return null;
    if (focus.tab === 'delivery' && ['build', 'deploy'].includes(focus.section)) return focus;
    if (focus.tab === 'observability' && focus.section === 'observe' && ['local', 'cloud'].includes(focus.source)) return focus;
    return null;
  } catch { return null; }
}

export function focusOperations({ window, agentId, section, source, buildId, deploymentId, onNavigate }) {
  const focus = section === 'observe'
    ? { tab: 'observability', agentId, section, source }
    : { tab: 'delivery', agentId, section, ...(buildId ? { buildId } : {}), ...(deploymentId ? { deploymentId } : {}) };
  try { window.localStorage.setItem(OPERATIONS_FOCUS_KEY, JSON.stringify(focus)); } catch { /* Navigation still works without browser storage. */ }
  window.dispatchEvent(new (window.CustomEvent || globalThis.CustomEvent)(OPERATIONS_FOCUS_KEY, { detail: focus }));
  onNavigate?.('studio-operations');
}

export function consumeOperationsFocus(window, focus) {
  const stored = readOperationsFocus(window);
  if (stored && ['tab', 'agentId', 'section', 'source', 'buildId', 'deploymentId'].every(key => stored[key] === focus?.[key])) {
    try { window.localStorage.removeItem(OPERATIONS_FOCUS_KEY); } catch { /* Browser storage can be disabled. */ }
  }
}
