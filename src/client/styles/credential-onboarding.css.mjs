export default String.raw`
@keyframes agentkitCredentialOnboardingIn { from { opacity: 0; } to { opacity: 1; } }
.agentkit-onboarding-dialog { position: fixed; inset: var(--dsh-frame-chrome-top, 0px) 0 0; width: 100%; height: calc(100% - var(--dsh-frame-chrome-top, 0px)); max-height: none; border-radius: 0; padding: 0; overflow: auto; background: var(--studio-theme-surface); }
.agentkit-credential-onboarding-content {
  box-sizing: border-box;
  display: grid;
  grid-template-columns: minmax(0, .85fr) minmax(0, 1.15fr);
  align-items: center;
  align-content: center;
  gap: clamp(32px, 6vw, 80px);
  width: min(100%, 1080px);
  min-height: 100%;
  margin-inline: auto;
  padding: clamp(32px, 5vw, 64px);
  font-family: inherit;
  color: var(--studio-theme-ink);
  animation: agentkitCredentialOnboardingIn 180ms ease-out both;
}
.agentkit-onboarding-copy { min-width: 0; }
.agentkit-onboarding-copy:only-child { grid-column: 1 / -1; justify-self: center; width: min(100%, 360px); }
.agentkit-onboarding-brand { display: flex; align-items: center; gap: 10px; margin-bottom: 26px; font-size: 14px; font-weight: 600; }
.agentkit-onboarding-copy h1 { margin: 0; font-size: clamp(26px, 2.6vw, 34px); line-height: 1.3; font-weight: 600; letter-spacing: -.025em; }
.agentkit-onboarding-intro { margin: 12px 0 0; font-size: 15px; line-height: 1.7; color: var(--studio-theme-inkMuted); }
.agentkit-onboarding-status { margin: 12px 0 0; font-size: 13px; line-height: 1.6; color: var(--studio-theme-inkMuted); }
.agentkit-onboarding-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 24px; }
.agentkit-onboarding-actions > .studio-inline-action:first-child { margin-inline-start: -8px; }
.agentkit-onboarding-actions .agentkit-onboarding-primary { height: 42px; border-radius: 10px; font-size: 14px; }
.agentkit-onboarding-form {
  box-sizing: border-box;
  min-width: 0;
  padding: clamp(20px, 2.6vw, 32px);
  border: 1px solid var(--dsw-alias-border-l2, var(--studio-theme-border));
  border-radius: 18px;
  background: var(--studio-theme-surface);
  box-shadow: 0 6px 24px -8px light-dark(rgb(22 32 54 / .13), rgb(0 0 0 / .32));
}
[data-studio-model-settings] .ms-quick-setup {
  display: grid;
  gap: 24px;
}
[data-studio-model-settings] .ms-quick-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px 12px;
}
[data-studio-model-settings] .ms-quick-heading h2 {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  line-height: 26px;
}
[data-studio-model-settings] .ms-provider-switch {
  background: var(--ms-fill);
}
[data-studio-model-settings] .ms-provider-switch::after {
  content: '';
  width: 5px;
  height: 5px;
  margin-inline: 2px;
  border: solid currentColor;
  border-width: 1.5px 1.5px 0 0;
  transform: rotate(45deg);
}
@container ms (max-width: 290px) {
  [data-studio-model-settings] .ms-quick-heading { column-gap: 8px; }
  [data-studio-model-settings] .ms-quick-heading h2 { font-size: 16px; }
  [data-studio-model-settings] .ms-provider-switch { padding-inline: 6px; font-size: 12px; }
}
[data-studio-model-settings] .ms-quick-setup .ms-field { gap: 8px; }
[data-studio-model-settings] .ms-quick-setup .ms-input { height: 42px; padding-inline-start: 12px; }
[data-studio-model-settings] .ms-form[data-quick-setup] { gap: 20px; }
[data-studio-model-settings] [data-quick-setup] .ms-footer {
  justify-content: space-between;
  padding: 0;
  border: 0;
}
[data-studio-model-settings] [data-quick-setup] .ms-footer-notes { flex-basis: 100%; }
[data-studio-model-settings] [data-quick-setup] .ms-footer-notes:empty { display: none; }
[data-studio-model-settings] [data-quick-setup] .ms-footer .studio-external-link { margin-inline-start: -8px; }
[data-studio-model-settings] [data-quick-setup] .ms-btn { min-height: 40px; padding-inline: 16px; }
@media (pointer: coarse) {
  [data-studio-model-settings] .ms-quick-setup .ms-input,
  [data-studio-model-settings] [data-quick-setup] .ms-btn { min-height: 44px; }
  [data-studio-model-settings] .ms-quick-setup .ms-input { font-size: 16px; }
}

.agentkit-credential-guide { display: flex; flex-direction: column; justify-content: center; gap: 24px; padding: 40px; background: var(--studio-theme-canvas); border-left: .5px solid var(--studio-theme-border); }
.agentkit-credential-guide ol { display: flex; gap: 16px; list-style: none; padding: 0; margin: 0; }
.agentkit-credential-guide li { flex: 1; }
.agentkit-guide-step { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; width: 100%; padding: 0; border: 0; background: transparent; color: var(--studio-theme-inkMuted); text-align: left; font: inherit; font-size: 12px; cursor: pointer; }
.agentkit-guide-step[aria-current=step] { color: var(--studio-theme-ink); }
.agentkit-guide-number { display: grid; place-items: center; width: 28px; height: 28px; border: 1px solid var(--studio-theme-border); border-radius: 50%; font-size: 12px; }
.agentkit-guide-step[aria-current=step] .agentkit-guide-number { border-color: var(--studio-theme-primaryFill); background: var(--studio-theme-primaryFill); color: var(--studio-theme-primaryText); }
.agentkit-guide-preview { padding: 0 16px; border: .5px solid var(--studio-theme-border); border-radius: 16px; background: var(--studio-theme-surface); }
.agentkit-guide-preview .studio-srow { display: grid; grid-template-columns: minmax(80px,1fr) minmax(0,2fr); align-items: center; gap: 16px; min-height: 56px; padding: 12px 0; border-bottom: .5px solid var(--studio-theme-border); }
.agentkit-guide-preview .studio-srow:last-child { border-bottom: 0; }
.agentkit-guide-preview .studio-srow label { margin: 0; font-size: 14px; font-weight: 500; }
.agentkit-guide-preview-header { display: flex; align-items: center; gap: 10px; font-size: 14px; font-weight: 500; padding: 16px 0; }
.agentkit-guide-preview label { display: block; font-size: 12px; color: var(--studio-theme-inkMuted); margin: 16px 0 8px; }
.agentkit-guide-field { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 38px; border: .5px solid var(--studio-theme-controlBorder); border-radius: 10px; padding: 0 12px; font-size: 13px; }
.agentkit-guide-field[data-active=true] { border-color: var(--dsw-alias-state-business-primary); outline: 2px solid var(--dsw-alias-state-business-tertiary); }
.agentkit-guide-caption { margin: 0; color: var(--studio-theme-inkMuted); font-size: 12px; line-height: 1.7; }
.agentkit-guide-next { align-self: flex-start; color: var(--studio-theme-ink); background: transparent; border: 0; padding: 0; font: inherit; font-size: 12px; cursor: pointer; }
.agentkit-onboarding-dialog button:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, #1858d6); outline-offset: 4px; }
@media (max-width: 760px) {
  .agentkit-credential-onboarding-content {
    grid-template-columns: minmax(0, 1fr);
    max-width: 560px;
    gap: 24px;
    padding: 32px clamp(16px, 4vw, 28px);
  }
  .agentkit-onboarding-brand { margin-bottom: 18px; }
  .agentkit-onboarding-actions { margin-top: 12px; }
  .agentkit-credential-guide { padding: 28px; border-left: 0; border-top: .5px solid var(--studio-theme-border); }
}
@media (prefers-reduced-motion: reduce) { .agentkit-credential-onboarding-content { animation: none; } }
`;
