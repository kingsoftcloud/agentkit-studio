export const name = 'agentkit-mobile-connection';
export const inject = ['studioMobileOrigin'];

// Cordis isolates these two aliases from the actual listener and browser.
// Keep existing Web and explicitly provisioned deployments unchanged.
export function apply(ctx) {
  const { desktop, startup, web } = ctx.studioMobileOrigin;
  ctx.provide('webStartup', desktop ? {
    ...startup, trustedHosts: [...startup.trustedHosts, new URL(desktop.hostOrigin).host],
  } : startup);
  ctx.provide('webApp', desktop ? { getAdvertisedUrl: () => desktop.hostOrigin + '/' } : web);
}
