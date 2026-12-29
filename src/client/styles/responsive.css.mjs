export default String.raw`
.ak-action-error {
  position: fixed; top: max(40px, calc(var(--dsh-frame-overlay-top, 0px) + 8px)); left: 50%;
  transform: translateX(-50%); z-index: 1200; -webkit-app-region: no-drag;
  display: flex; align-items: center; gap: 8px; box-sizing: border-box;
  width: max-content; max-width: min(480px, calc(100vw - 32px)); padding: 7px 8px 7px 12px;
  background: var(--dsw-alias-toast-bg, #252935); color: var(--dsw-alias-toast-label, #fff);
  border: 1px solid #ffffff20; border-radius: 10px; box-shadow: 0 4px 16px #0e142125;
  font-size: 13px; line-height: 19px; overflow-wrap: anywhere; text-align: start;
}
.ak-action-error::before {
  content: "!"; display: grid; place-items: center; flex: none; width: 13px; height: 13px;
  border: 1.5px solid currentColor; border-radius: 50%; color: #ffada3; font: 700 11px/1 sans-serif;
}
.ak-action-error > span { max-height: 25vh; overflow: auto; user-select: text; }
.ak-action-error > button {
  flex: none; width: 22px; height: 22px; display: grid; place-items: center;
  border: 0; border-radius: 5px; padding: 0; color: inherit; background: transparent;
  opacity: .8; font: 17px/1 sans-serif; cursor: pointer;
}
.ak-action-error > button:is(:hover, :focus-visible) { color: inherit; background: #ffffff24; opacity: 1; }
.agentkit-settings-anchor { flex: 1; min-width: 0; }
.agentkit-settings-menu[role="menu"] { width: min(216px, calc(100vw - 24px)); }
/* Keep the Host's settings seats and compact layout. Style the shared
   desktop rail through the accessible dialog and navigation landmarks. */
@media (min-width: 768px) {
  [role="dialog"][data-shortcut-modal="settings"] {
    --studio-settings-accent: #495fdf;
    --studio-settings-link: #4056d3;
    --dsw-specific-sidebar-nav-item-active: color-mix(in srgb, var(--studio-settings-accent) 10%, transparent);
    width: 914px; height: min(690px, calc(100vh - 2 * max(24px, var(--dsh-frame-overlay-top, 24px))));
    grid-template-columns: 182px minmax(0, 1fr);
    border-radius: 16px;
  }
  body[data-ds-dark-theme] [role="dialog"][data-shortcut-modal="settings"] {
    --studio-settings-link: #a2b2ff;
    --dsw-specific-sidebar-nav-item-active: color-mix(in srgb, var(--studio-settings-link) 12%, transparent);
  }
  [data-shortcut-modal="settings"] > nav {
    background: color-mix(in srgb, var(--dsw-alias-label-primary) 2.5%, transparent);
    border-inline-end: 1px solid var(--dsw-alias-border-l3); padding: 12px 10px;
  }
  [data-shortcut-modal="settings"] > nav button { height: 36px; border-radius: 8px; font-size: 13px; }
  [data-shortcut-modal="settings"] > nav button[aria-current="true"] { color: var(--studio-settings-link); font-weight: 500; }
}
.agentkit-settings-launcher[data-wide="true"] > svg:last-child { margin-inline-start: auto; color: var(--dsw-alias-label-tertiary); }
.agentkit-settings-launcher[data-wide="true"][aria-expanded="true"] > svg:last-child { transform: rotate(180deg); }
.agentkit-settings-launcher {
  flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px;
  height: 42px; padding: 0 10px 0 8px; margin: 0; box-sizing: border-box;
  border: 0; border-radius: var(--dsw-radius-md, 12px); background: transparent;
  color: var(--dsw-alias-label-primary); cursor: pointer; font: inherit; font-size: 14px;
}
.agentkit-settings-launcher:hover, .agentkit-settings-launcher[aria-expanded="true"] { background: var(--dsw-alias-interactive-bg-hover); }
.agentkit-settings-launcher:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #4b73e8); outline-offset: 2px; }
.agentkit-settings-launcher[data-wide="false"] { flex: none; width: 36px; height: 36px; padding: 0; gap: 0; justify-content: center; }
/* Secondary buttons keep their own label color on the neutral hover surface.
   Primary buttons are excluded here so their white label never lands on it.
   Switches are excluded too: their white knob would vanish on the same
   neutral surface, so they keep their own state colors and hover separately. */
:where([data-agentkit-studio="product-application"], [data-studio-model-settings], [data-studio-controls], .agentkit-credential-onboarding-content) button:not(:disabled):not([role="switch"]):not([style*="--dsw-alias-label-primary-foreground"]):not([style*="--dsw-alias-button-primary-fill"]):not([data-variant="primary"]):not(.sq-btn.primary):hover {
  background: var(--dsw-alias-interactive-bg-hover, #f0f0f0) !important;
}
/* Primary buttons (white label on a dark fill) keep a dark hover fill and the
   same label color. This must cover inline token styles, class-styled
   .sq-btn.primary buttons and the af-btn/ms-btn primary variants. */
:where([data-agentkit-studio="product-application"], [data-studio-model-settings], [data-studio-controls], .agentkit-credential-onboarding-content) button[style*="--dsw-alias-label-primary-foreground"]:not(:disabled):hover,
:where([data-agentkit-studio="product-application"], [data-studio-model-settings], [data-studio-controls], .agentkit-credential-onboarding-content) button[style*="--dsw-alias-button-primary-fill"]:not(:disabled):hover,
:where([data-agentkit-studio="product-application"], [data-studio-model-settings], [data-studio-controls], .agentkit-credential-onboarding-content) button[data-variant="primary"]:not(:disabled):hover,
:where([data-agentkit-studio="product-application"], [data-studio-model-settings], [data-studio-controls], .agentkit-credential-onboarding-content) button.sq-btn.primary:not(:disabled):hover {
  background: var(--dsw-alias-button-primary-hover, #303030) !important;
  color: var(--dsw-alias-label-primary-foreground, #ffffff) !important;
}
:where([data-agentkit-studio="product-application"], [data-studio-model-settings], [data-studio-controls], .agentkit-credential-onboarding-content) button[data-variant="primary"]:disabled {
  opacity: .4 !important;
  color: var(--dsw-alias-label-primary-foreground) !important;
  background: var(--dsw-alias-button-primary-fill) !important;
  border-color: transparent !important;
}
:where([data-agentkit-studio="product-application"], [data-studio-model-settings], [data-studio-controls], .agentkit-credential-onboarding-content) button:disabled { opacity: .4; cursor: not-allowed !important; }
:where([data-agentkit-studio="product-application"], [data-studio-model-settings], [data-studio-controls], .agentkit-credential-onboarding-content) :is(button, input, select, textarea):focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, #4b73e8); outline-offset: 2px; }
:where([data-agentkit-studio="product-application"], [data-studio-model-settings]) :is(input, select, textarea)::placeholder { color: var(--dsw-alias-label-secondary); opacity: 1; }
[data-agentkit-studio="product-application"] [data-studio-tabs] { overflow-x: auto; scrollbar-width: thin; }
[data-agentkit-studio="product-application"] [data-studio-tabs] > button { flex: 0 0 auto; white-space: nowrap; }
[data-agentkit-studio="product-application"] [data-studio-heading],
[data-agentkit-studio="product-application"] [data-studio-content-intro] { flex-wrap: wrap; align-items: flex-start; }
@media (max-width: 600px) {
  [data-agentkit-mobile-remote] [data-sidebar-opener] { min-inline-size: 44px; min-block-size: 44px; }
  [data-agentkit-mobile-remote] [data-composer-card] { border-radius: 18px; }
  [data-agentkit-mobile-remote] [data-message-bubble] { border-radius: 16px 5px 16px 16px; }
  [data-agentkit-mobile-remote] [data-conversation-scroll] { overscroll-behavior-y: contain; }
  /* The DSH control row follows the input. Leave attachments, overlays and the desktop composer alone. */
  [data-agentkit-mobile-remote] [data-composer-card] > [data-input-scroll] + :last-child {
    padding: 4px 10px 10px;
    gap: 8px;
  }
  [data-agentkit-mobile-remote] [data-composer-card] > [data-input-scroll] + :last-child button:not([role]) {
    min-block-size: 44px;
    min-inline-size: 44px;
    touch-action: manipulation;
  }
  [data-agentkit-mobile-remote] [data-composer-card] > [data-input-scroll] + :last-child button:has([data-model-id]) {
    max-inline-size: clamp(110px, calc(100vw - 235px), 190px);
    background: var(--dsw-specific-selector);
    border-radius: 14px;
    padding-inline: 9px;
    color: var(--dsw-alias-label-primary);
  }
  [data-agentkit-mobile-remote] [data-composer-card] [data-slot="conversation.input.permission"] button {
    background: var(--dsw-specific-selector);
    border-radius: 14px;
  }
  [data-agentkit-mobile-remote] [data-composer-card] > [data-input-scroll] + :last-child > div > button > svg {
    width: 20px;
    height: 20px;
  }
  [data-agentkit-mobile-remote] [data-conversation-scroll] [data-clock] button {
    min-block-size: 36px;
    min-inline-size: 36px;
    touch-action: manipulation;
  }
  [data-agentkit-mobile-remote] [data-conversation-scroll] [data-clock] {
    min-block-size: 36px;
    gap: 5px;
  }
  [data-agentkit-mobile-remote] [data-model-menu] {
    width: min(380px, calc(100vw - 24px));
    max-height: min(480px, calc(100dvh - 112px));
    right: 12px;
    border-radius: 16px;
    padding: 6px;
  }
  [data-agentkit-mobile-remote] [data-model-menu] button:is([role="menuitem"], [role="menuitemradio"]) {
    min-block-size: 44px;
    padding-inline: 10px;
    font-size: 14px;
  }
  [data-agentkit-mobile-remote] header[data-window-drag] :is([data-session-panel-toggle], button[data-context-menu-trigger], [data-sidebar-right-expand]) {
    min-inline-size: 38px;
    min-block-size: 38px;
  }
}
@supports (height: 100dvh) {
  .studio-dialog-backdrop { --studio-dialog-viewport: 100dvh; }
}
@media (max-width: 960px) {
  [data-agentkit-studio="product-application"] [style*="grid-template-columns"] { grid-template-columns: minmax(0, 1fr) !important; }
  [data-agentkit-studio="product-application"] [data-studio-agent-grid],
  [data-agentkit-studio="product-application"] [data-studio-resource-grid] { grid-template-columns: repeat(2, minmax(0, 1fr)) !important; }
  [data-agentkit-studio="product-application"] [data-studio-heading],
  [data-agentkit-studio="product-application"] [data-studio-content-intro] { align-items: flex-start; }
  [data-agentkit-studio="product-application"] [data-studio-header] { gap: 14px !important; }
  [data-agentkit-studio="product-application"] [data-studio-pager] { flex-wrap: wrap !important; }
}
@media (max-width: 760px) {
  [data-agentkit-studio="product-application"] > main { padding-inline: 20px !important; }
  [data-agentkit-studio="product-application"] [data-studio-header] { flex-wrap: wrap !important; gap: 12px !important; margin-bottom: 16px !important; }
  [data-agentkit-studio="product-application"] [data-studio-header] > div:last-child { width: 100%; justify-content: flex-start; }
  [data-agentkit-studio="product-application"] [style*="display: flex"] { flex-wrap: wrap !important; }
  [data-agentkit-studio="product-application"] [data-studio-pager] { align-items: flex-start !important; }
  [data-agentkit-studio="product-application"] [data-studio-pager] > div { width: 100%; justify-content: flex-start !important; flex-wrap: wrap !important; }
  [data-agentkit-studio="product-application"] [data-studio-pager] select { max-width: 100%; }
  .studio-dialog-backdrop { --studio-dialog-gutter: 12px; --studio-dialog-padding: 14px; }
  [data-agentkit-studio="product-application"] table { font-size: 11px !important; }
}
@media (max-width: 560px) {
  [data-agentkit-studio="product-application"] [data-studio-agent-grid],
  [data-agentkit-studio="product-application"] [data-studio-resource-grid] { grid-template-columns: minmax(0, 1fr) !important; }
}
`;
