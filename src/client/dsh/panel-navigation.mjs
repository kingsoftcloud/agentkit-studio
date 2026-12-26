import { PANELS } from '../theme.mjs';

export const ACTIVE_PANEL_KEY = 'agentkit-studio:active-panel';

export function registerPanelNavigation(ctx, { window = globalThis.window, panels = PANELS, storageKey = ACTIVE_PANEL_KEY, setTimeout = globalThis.setTimeout, clearTimeout = globalThis.clearTimeout } = {}) {
  ctx.effect(() => {
    let restoring = true;
    let closed = false;
    // DSH does not change activePanelId when the current sidebar row is clicked.
    // Observe the row itself so keyboard activation works and deep links stay intact.
    const returnToAgents = event => {
      const button = event.target?.closest?.('button');
      if (!button || ctx.layout.panelInfo?.getSnapshot?.()?.activePanelId !== 'studio-agents') return;
      // Some hosts supply the icon themselves. The active panel row still
      // carries its registered label and aria-current inside the sidebar nav.
      const row = button.closest('nav') && button.getAttribute('aria-current') === 'page'
        && button.getAttribute('aria-label') === panels.find(panel => panel.id === 'studio-agents')?.label;
      if (row || button.querySelector('[data-studio-panel-id="studio-agents"]')) {
        window.dispatchEvent(new window.CustomEvent('agentkit-studio:agent-nav-reset'));
      }
    };
    window.document?.addEventListener('click', returnToAgents, true);
    const subscription = ctx.layout.panelInfo?.subscribe?.(() => {
      if (closed || restoring) return;
      try {
        const info = ctx.layout.panelInfo.getSnapshot?.();
        const id = String(info?.activePanelId || '');
        if (id) window.localStorage.setItem(storageKey, id);
        else window.localStorage.removeItem(storageKey);
      } catch { /* layout store unavailable */ }
    });
    const timer = setTimeout(() => {
      if (closed) return;
      try {
        const last = window.localStorage.getItem(storageKey);
        const next = panels.find(item => item.id === last);
        if (next) ctx.layout.selectPanel(next.id);
      } catch { /* private mode */ }
      finally { restoring = false; }
    }, 0);
    return () => {
      closed = true;
      clearTimeout(timer);
      window.document?.removeEventListener('click', returnToAgents, true);
      subscription?.unsubscribe?.();
    };
  }, 'agentkit-studio:active-panel-restore');
}
