export default String.raw`
@keyframes agentkitCredentialOnboardingIn { from { opacity: 0; } to { opacity: 1; } }
.agentkit-onboarding-dialog { position: fixed; inset: var(--dsh-frame-chrome-top, 0px) 0 0; width: 100%; height: calc(100% - var(--dsh-frame-chrome-top, 0px)); max-height: none; border-radius: 0; padding: 0; overflow: auto; background: #070a1b; }
.agentkit-onboarding-stage {
  position: relative;
  box-sizing: border-box;
  display: grid;
  grid-template: 1fr / 1fr;
  flex: 1 0 auto;
  min-height: 100%;
  width: 100%;
  isolation: isolate;
  background:
    radial-gradient(92% 108% at 50% 43%, #1a2152 0%, rgb(11 16 40 / .7) 48%, rgb(8 12 30 / 0) 78%),
    linear-gradient(125deg, #070a1a 0%, #0c112b 55%, #050713 100%);
}
.agentkit-onboarding-scene,
.agentkit-credential-onboarding-content { grid-area: 1 / 1; }
.agentkit-onboarding-scene {
  position: relative;
  z-index: 0;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  pointer-events: none;
}
.agentkit-onboarding-scrim {
  position: absolute;
  inset: 0;
  pointer-events: none;
  background:
    radial-gradient(118% 100% at 50% 47%, rgb(4 7 17 / .02) 0%, rgb(4 7 17 / .25) 48%, rgb(3 6 16 / .7) 100%),
    linear-gradient(180deg, rgb(4 7 17 / .08) 0%, rgb(4 7 17 / .26) 100%);
}
.agentkit-credential-onboarding-content {
  position: relative;
  z-index: 1;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  min-width: 0;
  margin: 0;
  padding: clamp(20px, 4vh, 44px) 40px;
  container-type: inline-size;
  font-family: inherit;
  color: #161b26;
  animation: agentkitCredentialOnboardingIn 180ms ease-out both;
}
/* The card is a 600px-wide design unit on a 760px-tall design canvas. Scale the
   whole card (type, controls, gaps, shadows) as one unit by the smaller of the
   available inline width and the available block height, so narrow windows
   never reflow rows or jump at a breakpoint and short windows never clip the
   taller custom form. Both onboarding tabs share this zoom, so switching tabs
   keeps the same card width and font scale. This is native CSS zoom: no resize
   listener, ResizeObserver or React state update runs during a window
   maximize/restore, so the card follows the window in the same paint. */
.agentkit-onboarding-card {
  position: relative;
  box-sizing: border-box;
  display: flex;
  flex: 0 0 auto;
  flex-direction: column;
  width: 600px;
  min-width: 0;
  zoom: min(1, calc(100cqw / 600px), calc((100dvh - var(--dsh-frame-chrome-top, 0px) - 2 * clamp(20px, 4vh, 44px)) / 760px));
  padding: clamp(28px, 4.2vh, 42px) 28px clamp(24px, 3.4vh, 34px);
  border-radius: 20px;
  background: #fff;
  color: #161b26;
  box-shadow: 0 34px 90px -38px rgb(0 0 0 / .78), 0 0 0 1px rgb(255 255 255 / .08);
  --dsw-alias-label-secondary: #868a9c;
  --dsw-alias-interactive-bg-hover: #f5f7fb;
  --dsw-alias-button-primary-fill: #5370ff;
  --dsw-alias-button-primary-hover: #4664f5;
  --dsw-alias-label-primary-foreground: #fff;
}
.agentkit-onboarding-card .studio-secret-input > button:disabled { opacity: 1 !important; }
.agentkit-onboarding-brand {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 9px;
  margin: 0 0 clamp(15px, 2.2vh, 20px);
  color: #1a2130;
  font-size: 20px;
  font-weight: 600;
  line-height: 28px;
  letter-spacing: -.02em;
}
.agentkit-onboarding-card-summary {
  align-items: center;
  padding-top: clamp(34px, 5vh, 48px);
  padding-bottom: clamp(30px, 4vh, 40px);
  text-align: center;
}
.agentkit-onboarding-summary-title {
  margin: 4px 0 0;
  color: #161b26;
  font-size: clamp(24px, 2.6vw, 28px);
  font-weight: 600;
  line-height: 1.3;
  letter-spacing: -.02em;
}
.agentkit-onboarding-intro {
  max-width: 460px;
  margin: 10px 0 0;
  color: #6b7485;
  font-size: 14px;
  line-height: 1.7;
  text-align: center;
  overflow-wrap: anywhere;
}
.agentkit-onboarding-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 8px;
  margin-top: 24px;
}
.agentkit-onboarding-card .agentkit-onboarding-actions .ako-btn-primary {
  flex: 0 0 auto;
  min-width: 120px;
}
.agentkit-onboarding-card-summary .agentkit-onboarding-brand { margin-bottom: clamp(14px, 2vh, 20px); }
.agentkit-onboarding-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}
/* The custom provider fills the 760px design canvas: two model rows fit without
   scrolling at every DSH-supported window size; from a third row the middle
   field region still scrolls and tabs/footer stay pinned. Width, 24px field
   gaps, font sizes and relative positions stay on the same 600px skeleton; the
   Kingsoft tab uses the same shared zoom and only its shorter content height.
   At a typical 1280×752 window the shared zoom is ~0.86 (custom card about
   515×652; Kingsoft card about 515×348). */
.agentkit-onboarding-card:has(.ako-panel[data-onboarding-tab="custom"]) {
  height: 760px;
}
.agentkit-onboarding-card .ako-tab:focus-visible,
.agentkit-onboarding-card .ako-add-model:focus-visible,
.agentkit-onboarding-card .ako-remove:focus-visible,
.agentkit-onboarding-card .studio-external-link:focus-visible {
  outline: 2px solid #5370ff;
  outline-offset: 2px;
  border-radius: 6px;
}
@media (prefers-reduced-motion: reduce) {
  .agentkit-credential-onboarding-content { animation: none; }
}
`;
