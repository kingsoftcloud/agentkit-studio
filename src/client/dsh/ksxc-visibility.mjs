import { KSXC_CHANGED } from '../pages/ksxc-settings.mjs';

export const KSXC_GATEWAY_POLL_MS = 15_000;

// Desktop also uses the AgentEngine control plane. Its environment API alone
// cannot establish that a local KSXC runtime is reachable.
export function ksxcAuthoringAccess(hostRemote, window) {
  const canConfigureKsxcEnvironment = window?.__AGENTKIT_STUDIO__?.controlPlane === 'agentengine-server'
    && Boolean(hostRemote.ksxcEnvironmentModels);
  return { canConfigureKsxcEnvironment, serverEnvironment: canConfigureKsxcEnvironment && !window.dshDesktop };
}

export function ksxcGatewayReachable(status, window) {
  return window?.navigator?.onLine !== false && status?.supported === true && status.gateway?.reachable === true;
}

export function createKsxcVisibility({ hostRemote, window, CustomEvent }) {
  // Start hidden. Only the enterprise gateway can establish availability.
  let visible = false;
  function apply(next) {
    if (next === visible) return;
    visible = next;
    window.dispatchEvent(new CustomEvent(KSXC_CHANGED));
  }

  function start() {
    if (!hostRemote.ksxcStatus) return () => {};
    let offline = window.navigator?.onLine === false;
    let pending;
    async function sync(refresh = false) {
      if (offline || pending) return;
      const controller = new AbortController();
      pending = controller;
      try {
        const status = await hostRemote.ksxcStatus(controller.signal, { gatewayOnly: true, refresh });
        if (!controller.signal.aborted) apply(ksxcGatewayReachable(status, window));
      } catch {
        if (!controller.signal.aborted) apply(false);
      } finally {
        if (pending === controller) pending = null;
      }
    }
    function disconnected() {
      offline = true;
      pending?.abort();
      pending = null;
      apply(false);
    }
    function reconnected() {
      offline = false;
      void sync(true);
    }
    void sync();
    const timer = window.setInterval(() => void sync(), KSXC_GATEWAY_POLL_MS);
    window.addEventListener('offline', disconnected);
    window.addEventListener('online', reconnected);
    return () => {
      pending?.abort();
      window.clearInterval(timer);
      window.removeEventListener('offline', disconnected);
      window.removeEventListener('online', reconnected);
    };
  }

  return {
    start,
    getSnapshot: () => visible,
    subscribe(listener) {
      window.addEventListener(KSXC_CHANGED, listener);
      return () => window.removeEventListener(KSXC_CHANGED, listener);
    },
  };
}
