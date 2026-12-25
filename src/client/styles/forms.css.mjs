export default String.raw`
[data-agentkit-studio="product-application"] {
  --studio-page-max-width: 960px;
  --studio-page-inline-padding: clamp(24px, 4vw, 48px);
  --studio-page-title-size: 20px;
  --studio-page-title-line-height: 28px;
  --studio-page-top-inset: 28px;
  --studio-page-header-gap: 16px;
  --studio-page-header-bottom: 24px;
  --studio-page-body-gap: 32px;
  --studio-page-bottom-padding: 48px;
}
.studio-group-title { margin: 28px 0 12px; font-size: 14px; line-height: 22px; font-weight: 500; color: var(--dsw-alias-label-secondary); }
.studio-inline-action, .studio-external-link {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-height: 32px;
  padding: 3px 8px;
  border: 0;
  border-radius: 7px;
  appearance: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #61666b);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  text-decoration: none;
  cursor: pointer;
}
.studio-inline-action:hover { background: var(--dsw-alias-interactive-bg-hover, light-dark(#eff1f4, #303238)); color: var(--dsw-alias-label-primary); }
.studio-external-link { justify-self: start; max-width: 100%; color: light-dark(#2f5ccc, #9dbcf5); overflow-wrap: anywhere; }
.studio-external-link svg { flex: none; }
.studio-external-link:hover { text-decoration: underline; text-underline-offset: 3px; }
:is(.studio-inline-action, .studio-external-link):focus-visible { outline: 2px solid var(--dsw-focus-ring-color, #4272db); outline-offset: 2px; }
.resource-more { min-width: 32px; font-size: 18px; }
.studio-secret-input > button .kpc-font { display: inline-block; font-size: 18px; line-height: 1; }
@media (pointer: coarse) {
  .studio-inline-action, .studio-external-link { min-height: 44px; }
  .resource-more { min-width: 44px; }
  .studio-secret-input > input, .studio-secret-input > button { min-height: 44px; }
  .studio-secret-input > button { min-width: 44px; }
}

.studio-stats { display: grid !important; grid-template-columns: repeat(4,minmax(0,1fr)) !important; gap: 0 !important; overflow: hidden; margin-bottom: 24px; }
.studio-stats > * { display: grid; gap: 8px; min-width: 0; padding: 20px !important; border: 0 !important; border-right: .5px solid var(--dsw-alias-border-l2) !important; border-radius: 0 !important; background: transparent !important; color: var(--dsw-alias-label-primary); text-align: left; box-shadow: none !important; font: inherit; }
.studio-stats > :last-child { border-right: 0 !important; }
.studio-stats > button { cursor: pointer; }
.studio-stats > button:hover { background: var(--dsw-alias-interactive-bg-hover) !important; }
.studio-stats small { color: var(--dsw-alias-label-tertiary); font-size: 12px; }
.studio-stats strong { font-size: 18px; line-height: 26px; font-weight: 500; }
.studio-hover-action { opacity: 1; }
@media (hover: hover) and (pointer: fine) { .studio-hover-action { opacity: 0; } }
.studio-row:hover .studio-hover-action, .studio-row:focus-within .studio-hover-action { opacity: 1; }
.studio-operational-surface .studio-tabs { flex-wrap: wrap; gap: 4px; padding: 0; background: transparent; }
.studio-operational-surface .studio-tabs > button { height: 28px; padding: 0 10px; border-radius: 8px; font-size: 13px; color: var(--dsw-alias-label-tertiary); }
.studio-operational-surface .studio-tabs > button[aria-selected=true] { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-module-platform); box-shadow: none; }
.studio-operational-surface select { height: 32px; max-width: 360px; text-overflow: ellipsis; border-radius: 8px; border-width: .5px; }
.studio-table-scroll { min-width: 0; max-width: 100%; overflow: auto; }
.studio-table-scroll > .studio-tbl { width: 100%; min-width: 460px; }
.studio-task-row { flex-wrap: wrap; }
.studio-task-history { flex-basis: 100%; min-width: 0; }
.studio-schedule-actions { display: flex; flex-wrap: wrap; gap: 6px; margin: 8px 0; }
.studio-schedule-transcript { max-height: 340px; overflow: auto; overflow-wrap: anywhere; white-space: normal; border-inline-start: 2px solid var(--dsw-alias-border-l2); padding: 4px 12px; margin: 8px 0; line-height: 1.6; }
.studio-schedule-transcript p { white-space: pre-wrap; margin: 4px 0 12px; }
.studio-schedule-question { background: var(--dsw-alias-button-secondary-fill); padding: 10px 12px; border-radius: 8px; margin-bottom: 12px; }
.studio-schedule-question ul { margin: 4px 0 0; padding-inline-start: 18px; list-style: disc; }
.studio-schedule-question p { margin-bottom: 0; }
.studio-task-switch { position: relative; width: 30px; height: 18px; flex: none; border: 0; border-radius: 12px; background: var(--dsw-alias-label-dimmed); cursor: pointer; }
.studio-task-switch::after { content: ''; position: absolute; left: 2px; top: 2px; width: 14px; height: 14px; border-radius: 50%; background: var(--dsw-alias-label-primary-foreground); }
.studio-task-switch[aria-checked=true] { background: var(--dsw-alias-button-primary-fill); }
.studio-task-switch[aria-checked=true]::after { left: 14px; }
/* The shared neutral hover rule is excluded for switches, so give them their
   own affordance that never repaints the track under the white knob. */
.studio-task-switch:not(:disabled):hover { opacity: .85; }
.studio-sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.resource-library .resource-toolbar > [data-studio-pager] { order: -1; }
.resource-library .resource-toolbar > input[type=search] { margin-left: auto; }
.sq-modal .studio-srow { display: grid; grid-template-columns: minmax(110px,1fr) minmax(0,2fr); align-items: center; gap: 12px; border-bottom: .5px solid var(--dsw-alias-border-l2); padding: 12px 0; margin: 0; font-size: 14px; font-weight: 500; }
.sq-modal .studio-srow :is(input,select,textarea) { margin: 0; }
.studio-plugin-row > :last-child { margin-left: auto; }
.studio-row-cell { min-width: 0; color: var(--dsw-alias-label-secondary); font-size: 13px; }
.studio-row-cell, .studio-row-actions { overflow-wrap: anywhere; }
.studio-plugin-row strong { font-weight: 500; }
.studio-row-main strong { font-weight: 500; }
@media (max-width: 700px) { .studio-stats { grid-template-columns: repeat(2,minmax(0,1fr)) !important; } .studio-stats > :nth-child(2) { border-right: 0 !important; } .studio-stats > :nth-child(-n+2) { border-bottom: .5px solid var(--dsw-alias-border-l2) !important; } .studio-hover-action { opacity: 1; } .sq-modal .studio-srow { grid-template-columns: 1fr; } }
[data-agentkit-studio="product-application"] [data-studio-header] { padding-top: var(--studio-page-top-inset, 28px); }
[data-platform="darwin"] [data-agentkit-studio="product-application"] [data-studio-header] { padding-top: calc(var(--studio-page-top-inset, 28px) + var(--dsh-frame-top-clearance, 0px)); }
.studio-host-status { display: inline-flex; align-items: center; gap: 6px; color: var(--dsw-alias-label-secondary, #676767); font-size: 12px; line-height: 20px; white-space: nowrap; }
.studio-status-dot { width: 6px; height: 6px; border-radius: 50%; flex: none; }
.studio-page-actions { display: flex; align-items: center; gap: 8px; }
[data-library-view] { --studio-page-max-width: 960px; --studio-page-inline-padding: clamp(24px, 4vw, 48px); }
[data-library-view] [data-studio-header] { flex-wrap: wrap; }
.ak-library-switch { display: flex; flex: none; gap: 24px; align-items: center; }
.ak-library-switch button { appearance: none; position: relative; background: none; border: none; cursor: pointer;
  font: inherit; font-size: 18px; line-height: 30px; font-weight: 500; color: var(--dsw-alias-label-secondary, #737373); padding: 0; }
.ak-library-switch button:hover, .ak-library-switch button[aria-pressed="true"] { color: var(--dsw-alias-label-primary, #191919); }
.ak-library-switch button[aria-pressed="true"] { font-weight: 600; }
.ak-library-switch button[aria-pressed="true"]::after { position: absolute; content: ''; height: 2px; bottom: -5px;
  left: 50%; width: 22px; transform: translateX(-50%); background: currentColor; border-radius: 2px; }

.studio-list-footer { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 12px; padding-top: 12px; border-top: .5px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-secondary); font-size: 12px; }
.studio-page-header { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 24px; }
.studio-page-header h1 { margin: 0; font-size: 20px; line-height: 28px; font-weight: 500; color: var(--dsw-alias-label-primary); }
.studio-toolbar-controls { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.studio-toolbar-controls > button { width: 32px; border: 0; padding: 0; }
.studio-refresh-control {
  display: inline-grid;
  place-items: center;
  width: 32px;
  min-width: 32px;
  height: 32px;
  min-height: 32px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #61666b);
}
.studio-refresh-control:not(:disabled):hover { background: var(--dsw-alias-interactive-bg-hover, light-dark(#eff1f4, #303238)); }
.studio-refresh-control:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, #4272db); outline-offset: 1px; }
.studio-pick-quiet { width: auto !important; height: 32px !important; margin: 0 !important; border: 0 !important; box-shadow: none !important; background-color: transparent !important; color: var(--dsw-alias-label-secondary); font-size: 13px; }
.resource-library .resource-toolbar-actions { margin-left: 0 !important; }
.resource-library .resource-toolbar { position: relative; }
.studio-operational-surface > [data-studio-heading] { margin-bottom: 0 !important; }
.studio-operational-surface > [data-studio-heading] > div:first-child { display: none; }
.af-binding-picker { position: relative; flex: none; margin: 0; }
.af-binding-picker.af-details > summary { padding: 4px 10px; border: .5px solid var(--dsw-alias-border-l3); border-radius: 8px; white-space: nowrap; }
.af-binding-picker.af-details > summary::before { content: '+'; border: 0; width: auto; height: auto; transform: none; }
.af-binding-picker > .af-details-body { position: absolute; top: 100%; right: 0; z-index: 5; width: 280px; max-width: 70vw; max-height: 280px; overflow: auto; padding: 12px; border: .5px solid var(--dsw-alias-border-l3); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); box-shadow: 0 6px 20px color-mix(in srgb,var(--dsw-alias-label-primary) 8%,transparent); }
.af-binding-picker .af-choices { grid-template-columns: minmax(0,1fr); overflow-wrap: anywhere; }
.af-selected-chips { display: flex; flex-wrap: wrap; gap: 4px; min-width: 0; overflow-wrap: anywhere; }
.af-config-panel .af-row-desc { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.af-config-panel .studio-srow + .studio-srow { border-top: .5px solid var(--dsw-alias-border-l2); }
.ad-record-header-actions { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; }
.ad-record-header-actions .studio-tabs { margin-bottom: 0 !important; }
.studio-tabs, .ak-segmented.studio-tabs { display: inline-flex; max-width: 100%; box-sizing: border-box; gap: 2px; padding: 2px; margin-bottom: 24px; border: 0; border-radius: 14px; background: var(--dsw-alias-bg-module-platform); }
.studio-tabs > button, .ak-segmented.studio-tabs > button { flex: none; height: 30px; border: 0; border-radius: 12px; padding: 0 14px; color: var(--dsw-alias-label-secondary); background: transparent; font: inherit; font-size: 14px; font-weight: 400; white-space: nowrap; cursor: pointer; }
.studio-tabs > button:hover { color: var(--dsw-alias-label-primary); }
.ak-segmented.studio-tabs > button:disabled { color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary)); opacity: .6; cursor: not-allowed; }
.studio-tabs > button:is([aria-selected="true"],[aria-current="page"]), .ak-segmented.studio-tabs > button[aria-current="page"] { background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font-weight: 500; box-shadow: 0 0 0 .5px var(--dsw-alias-border-l3); }
.studio-chips { display: flex; flex-wrap: wrap; gap: 4px; margin-bottom: 16px; }
.studio-chips > button { height: 28px; padding: 0 10px; border: 0; border-radius: 8px; background: transparent; color: var(--dsw-alias-label-tertiary); font: inherit; font-size: 13px; cursor: pointer; }
.studio-chips > button:hover { color: var(--dsw-alias-label-primary); }
.studio-chips > button:is([aria-current="page"],[aria-selected="true"]) { background: var(--dsw-alias-bg-module-platform); color: var(--dsw-alias-label-primary); font-weight: 500; }
.studio-st { display: inline-flex; align-items: center; gap: 6px; color: var(--dsw-alias-label-secondary); font-size: 13px; white-space: nowrap; }
.studio-st::before { content: ''; width: 6px; height: 6px; flex: none; border-radius: 50%; background: var(--dsw-alias-label-dimmed); }
.studio-st[data-tone="ok"]::before { background: var(--dsw-alias-state-success-primary); }
.studio-st[data-tone="warn"]::before { background: var(--dsw-alias-state-warn-primary); }
.studio-st[data-tone="err"]::before { background: var(--dsw-alias-state-error-primary); }
.studio-st[data-tone="run"]::before { background: var(--dsw-alias-state-business-primary); }
.studio-rows { display: flex; flex-direction: column; gap: 2px; }
.studio-row { display: flex; align-items: center; gap: 14px; margin: 0 -8px; padding: 10px 8px; border-radius: 16px; }
.studio-row:hover { background: var(--dsw-alias-interactive-bg-hover); }
.studio-tile { display: grid; place-items: center; flex: none; width: 40px; height: 40px; border: .5px solid var(--dsw-alias-border-l3); border-radius: 12px; color: var(--dsw-alias-label-secondary); }
.studio-row-main { flex: 1; min-width: 0; }
.studio-row-title { display: flex; align-items: center; gap: 8px; font-size: 14px; line-height: 20px; font-weight: 500; }
.studio-row-id { font: 400 12px/18px ui-monospace, SFMono-Regular, Consolas, monospace; color: var(--dsw-alias-label-tertiary); }
.studio-row-meta { margin-top: 2px; font-size: 13px; line-height: 18px; color: var(--dsw-alias-label-tertiary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.studio-row-actions { display: flex; align-items: center; gap: 2px; flex: none; }
.studio-panel { border: .5px solid var(--dsw-alias-border-l3); border-radius: 16px; background: var(--dsw-alias-bg-layer-1); }
.studio-panel-padded { padding: 16px; }
.studio-srow { display: flex; align-items: center; gap: 16px; min-height: 56px; padding: 12px 16px; box-sizing: border-box; }
.studio-srow + .studio-srow, .studio-panel > .studio-cfoot { border-top: .5px solid var(--dsw-alias-border-l2); }
.studio-srow-label { flex: 1; min-width: 0; font-size: 14px; line-height: 20px; }
.studio-srow-detail { margin-top: 2px; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
.studio-srow-control { display: flex; align-items: center; justify-content: flex-end; gap: 8px; max-width: 55%; font-size: 13px; color: var(--dsw-alias-label-secondary); }
.studio-cfoot { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 16px; font-size: 13px; color: var(--dsw-alias-label-tertiary); }
.studio-tbl { width: 100%; border-collapse: collapse; font-size: 13px; }
.studio-tbl th, .studio-tbl td { padding: 11px 12px; text-align: left; border-bottom: .5px solid var(--dsw-alias-border-l2); }
.studio-tbl th { color: var(--dsw-alias-label-tertiary); font-weight: 400; }
.studio-menu, .studio-toast { padding: 4px; border: .5px solid var(--dsw-alias-border-l2); border-radius: 14px; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-1); box-shadow: var(--dsw-alias-shadow-l2, 0 3px 16px var(--dsw-alias-border-l2)); }
.studio-menu button { display: flex; width: 100%; padding: 8px 10px; border: 0; border-radius: 10px; background: transparent; color: inherit; font: inherit; font-size: 13px; text-align: left; }
.studio-menu button:not(:disabled):hover { background: var(--dsw-alias-interactive-bg-hover); }
.studio-toast { padding: 12px 16px; font-size: 13px; }
.studio-help { display: inline-grid; place-items: center; width: 16px; height: 16px; flex: none; border: .5px solid var(--dsw-alias-border-l3, #d4d4d4); border-radius: 50%; color: var(--dsw-alias-label-tertiary, #999); font-size: 11px; line-height: 1; font-style: normal; cursor: help; }
.studio-operational-surface { min-width: 0; color: var(--dsw-alias-label-primary); font-size: 14px; line-height: 22px; }
.studio-operational-surface form:where(:not(.ak-local-eval-form)) label { font-size: 14px !important; font-weight: 500 !important; }
.studio-operational-surface form:where(:not(.ak-local-eval-form)) :is(input:not([type=checkbox]):not([type=radio]),select,textarea) { border-radius: 10px !important; border-width: .5px !important; margin-top: 8px !important; }
.studio-operational-surface button, .studio-operational-table button { border-radius: var(--studio-button-radius, 12px) !important; font-weight: 400; }
.studio-operational-table tbody tr:hover { background: var(--dsw-alias-interactive-bg-hover); }
.studio-task-row.studio-row:hover, .studio-plugin-row:hover { background: var(--dsw-alias-interactive-bg-hover) !important; }
.studio-task-row > .studio-row-actions > button:not([role="switch"]) { background: transparent !important; height: 28px !important; padding: 0 8px !important; }
.studio-automation-surface .studio-tbl td { vertical-align: top; }
[data-studio-settings] .agentkit-form-heading > div, .sq-toolbar > div { display: flex; align-items: center; gap: 8px; }
:where([data-studio-settings], [data-studio-model-settings], [data-studio-agent-form], .agentkit-start-checks) {
  color: var(--dsw-alias-label-primary); font: inherit; font-size: 14px; line-height: 22px;
  container-type: inline-size; min-width: 0;
}
.agentkit-form-heading { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 16px; }
.agentkit-form-heading h3 { margin: 0; font-size: 16px; line-height: 24px; font-weight: 600; }
.agentkit-form-heading p, .agentkit-form-note { margin: 4px 0 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
.studio-settings-panel { padding: 0 16px; border: .5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-xl,16px); }
.studio-general-item[data-studio-settings-row] { border-bottom: 0; }
.studio-privacy > .studio-privacy-summary { min-height: 56px; }
/* DSH owns the preset section. Hide only the nav button carrying our icon slot. */
nav button:has([data-studio-hidden-preset]) { display: none; }
.studio-about { display: grid; gap: 24px; padding: 8px 0; grid-template-columns: minmax(0, 1fr); }
.studio-about header { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; }
.studio-about header > div:first-of-type { flex: 1 1 160px; min-width: 0; }
.studio-about header span { color: var(--dsw-alias-label-secondary); font-size: 13px; overflow-wrap: anywhere; }
.studio-about h2 { margin: 0; font-size: 18px; line-height: 28px; font-weight: 600; }
.studio-about h3 { margin: 0 0 10px; font-size: 13px; line-height: 22px; font-weight: 500; }
.studio-about .studio-settings-panel { background: var(--dsw-alias-settings-card-fill); border-color: var(--dsw-alias-settings-card-stroke); }
.studio-about [data-studio-settings-row]:last-child { border-bottom: none; }
.studio-version-details [data-tone="success"]::before { content: ""; display: inline-block; width: 7px; height: 7px; margin-right: 6px; border-radius: 50%; background: var(--dsw-alias-state-success-primary, #21ba69); }
.studio-update { display: flex; align-items: center; gap: 8px; padding: 10px 0; flex-wrap: wrap; }
.studio-about .studio-update { padding: 0; }
.studio-advanced > summary.studio-privacy-summary { min-height: 52px; justify-content: space-between; }
.studio-advanced[open] > summary { border-bottom: .5px solid var(--dsw-alias-border-l2); }
.studio-privacy-summary {
  display: flex; align-items: center; gap: 8px; min-height: 44px;
  list-style: none; cursor: pointer;
}
.studio-privacy-summary::-webkit-details-marker { display: none; }
.studio-privacy-summary::after {
  content: ""; flex: none; width: 6px; height: 6px; margin-inline: 2px 3px;
  border-right: 1.5px solid currentColor; border-bottom: 1.5px solid currentColor; transform: rotate(-45deg);
}
details[open] > .studio-privacy-summary::after { transform: rotate(45deg); }
.studio-privacy-state { margin-inline-start: auto; }
.studio-privacy-state, .studio-privacy-details > summary { color: var(--dsw-alias-label-secondary); font-size: 12px; }
.studio-privacy-body { padding: 4px 0 10px; border-top: .5px solid var(--dsw-alias-border-l2); }
.studio-privacy-body > .agentkit-form-note { margin: 8px 0 0; }
.studio-privacy-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 8px 0; }
.studio-privacy-row > div { min-width: 0; }
.studio-privacy-row .agentkit-form-note { margin-top: 1px; }
.studio-privacy-details > summary { justify-content: space-between; min-height: 34px; }
.studio-privacy-details > p { overflow-wrap: anywhere; }
.studio-privacy-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; margin: 6px -6px 0; }
.studio-privacy-management { padding-top: 6px; }
.studio-privacy .studio-privacy-action {
  flex: none; min-height: 28px; padding: 0 6px; border: 0; border-radius: 6px;
  background: transparent; color: var(--dsw-alias-label-secondary); font-size: 12px; cursor: pointer;
}
.studio-privacy .studio-privacy-action:disabled { opacity: .5; cursor: default; }
.studio-privacy-preview pre {
  max-height: 156px; overflow: auto; margin: 4px 0 0; padding: 8px;
  border-radius: 8px; background: var(--dsw-alias-bg-layer-2); white-space: pre-wrap; overflow-wrap: anywhere;
  font-size: 11px; line-height: 16px;
}
.studio-privacy-summary:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: 2px; border-radius: 4px;
}
.studio-automation-surface > [data-studio-heading] { justify-content: flex-end !important; gap: 8px !important; }
.studio-automation-surface > [data-studio-heading] h2 { display: none; }
[data-studio-settings-row] { display: flex; align-items: center; justify-content: space-between; gap: 24px; padding: 16px 0; border-bottom: .5px solid var(--dsw-alias-border-l2); }
[data-studio-settings-row] > div { flex: 1; min-width: 0; }
[data-studio-settings-row] .agentkit-check-label { font-size: 14px; font-weight: 400; line-height: 22px; }
[data-studio-settings-row] > span { max-width: 55%; text-align: right; overflow-wrap: anywhere; color: var(--dsw-alias-label-secondary); font-size: 13px; }
:where([data-studio-settings], [data-studio-model-settings], [data-studio-agent-form], .agentkit-start-checks) button { font: inherit; }
:where([data-studio-settings], .agentkit-start-checks) button:not(:disabled):not([role="switch"]):hover { background: var(--dsw-alias-interactive-bg-hover); }
:where([data-studio-settings], [data-studio-agent-form], .agentkit-start-checks) :is(button,input,select,textarea):focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: 2px; }
/* The model settings surface owns its layout, control and chip styles in
   styles/model-settings.css.mjs; keep this sheet free of overrides for it. */
/* The Agent form owns its layout and controls in styles/agent-form.css.mjs. */
.agentkit-check-toggle { display: flex; justify-content: flex-end; margin-top: 12px; }
.agentkit-check-toggle button { font-size: 12px; padding: 5px 10px !important; }
.agentkit-start-checks { margin: 12px 0; padding: 18px 20px; border: .5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md,12px); background: var(--dsw-alias-bg-layer-3); }
.agentkit-check-row { display: flex; justify-content: space-between; align-items: center; gap: 16px; padding: 12px 0; border-top: .5px solid var(--dsw-alias-border-l2); }
.agentkit-check-row > div:first-child { min-width: 0; }
.agentkit-check-label { font-size: 14px; line-height: 22px; }
.agentkit-check-actions { display: flex; align-items: center; gap: 12px; flex-shrink: 0; }
.agentkit-check-state { font-size: 12px; color: var(--dsw-alias-label-tertiary); white-space: nowrap; }
[data-check-state=confirmed] .agentkit-check-state { color: var(--dsw-alias-state-success-primary,var(--dsw-alias-label-secondary)); }
[data-check-state=missing] .agentkit-check-state { color: var(--dsw-alias-state-warn-primary); }
.studio-cloud-session, .studio-cloud-conversation { min-width: 0; display: grid; gap: 14px; }
.studio-cloud-session-meta { min-width: 0; flex: 1; overflow-wrap: anywhere; display: grid; gap: 3px; }
.studio-cloud-session-meta h2 { margin: 0; font-size: 17px; }
.studio-cloud-session-meta :is(span, code) { color: var(--dsw-alias-label-secondary); font-size: 12px; }
.studio-cloud-session-actions, .studio-cloud-session-picker { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.studio-cloud-session-picker { align-items: end; }
.studio-cloud-session-picker .af-field { flex: 1 1 min(100%, 240px); min-width: 0; }
.studio-cloud-session-picker select { width: 100%; }
.studio-cloud-session-history { min-width: 0; max-height: min(48vh, 480px); overflow: auto; border: .5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md, 12px); padding: 0 14px; }
.studio-cloud-session-history:empty { display: none; }
.studio-cloud-session-message { padding: 12px 0; overflow-wrap: anywhere; }
.studio-cloud-session-message + .studio-cloud-session-message { border-top: .5px solid var(--dsw-alias-border-l2); }
.studio-cloud-session-message strong { font-size: 12px; color: var(--dsw-alias-label-secondary); }
.studio-cloud-session-message p { margin: 4px 0 0; white-space: pre-wrap; }
.studio-cloud-tool-approval { min-width: 0; display: grid; justify-items: start; gap: 10px; padding: 12px 14px; border: .5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md, 12px); }
.studio-cloud-tool-approval h3 { margin: 0; font-size: 14px; }
.studio-cloud-tool-approval .af-note { margin: 0; }
.studio-cloud-tool-details { width: 100%; min-width: 0; }
.studio-cloud-tool-details p { margin: 0 0 6px; font-size: 12px; overflow-wrap: anywhere; }
.studio-cloud-tool-details code { white-space: pre-wrap; overflow-wrap: anywhere; }
.studio-cloud-tool-details pre { margin: 0; padding: 8px; white-space: pre-wrap; overflow-wrap: anywhere; border: .5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md, 12px); }
.studio-cloud-session-send { display: grid; gap: 10px; min-width: 0; }
.studio-cloud-session-send textarea { width: 100%; min-width: 0; resize: vertical; }
.studio-cloud-session-send-actions { display: flex; justify-content: space-between; align-items: center; gap: 10px; }
.studio-cloud-session-option { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; }
@container (max-width: 320px) {
  [data-studio-settings-row] { flex-wrap: wrap; gap: 8px; }
  [data-studio-settings-row] > div { flex-basis: 100%; }
  [data-studio-settings-row] > span { max-width: 100%; text-align: left; }
}
@container (max-width: 540px) {
  .agentkit-check-row { flex-wrap: wrap; gap: 8px; }
  .agentkit-form-heading { flex-wrap: wrap; gap: 8px; }
  .agentkit-check-actions { flex-wrap: wrap; }
}
@media (max-width: 640px) {
  .studio-row, .studio-srow, .studio-cfoot { flex-wrap: wrap; }
  .studio-row-main { flex-basis: calc(100% - 56px); }
  .studio-srow-label { flex-basis: 100%; }
  .studio-srow-control { max-width: 100%; flex-wrap: wrap; }
  .studio-cloud-session-actions .studio-cloud-session-meta { flex-basis: 100%; }
  .studio-cloud-session-send-actions { flex-direction: column; align-items: stretch; }
}

/* The built-in plugin slot supplies a summary. Place its toggle in the
   card action position used by the installed and experimental plugins. */
[data-plugin-item="agentkit-star-harness"] .studio-star-harness-summary:has(.studio-star-harness-toggle) {
  padding-inline-end: 44px;
}
[data-plugin-item="agentkit-star-harness"] .studio-star-harness-toggle {
  position: absolute;
  inset-inline-end: 8px;
  top: 50%;
  transform: translateY(-50%);
  z-index: 1;
}
.remote-pairing-invitation {
  display: grid; justify-items: start; gap: 12px; margin-block: 12px; padding: 14px;
  border: 1px solid var(--dsw-alias-border-l2, var(--line)); border-radius: var(--dsw-radius-md, 12px);
}
.remote-pairing-credentials { display: flex; flex-wrap: wrap; align-items: center; gap: 16px; max-width: 100%; }
.remote-pairing-invitation img { display: block; max-width: 100%; height: auto; }
.remote-pairing-instructions { flex: 1 1 150px; min-width: 0; }
.remote-pairing-instructions p { margin: 4px 0 0; color: var(--dsw-alias-label-secondary, var(--muted)); font-size: 13px; }
.remote-pairing-confirmation { display: block; margin-block: 4px 8px; font-size: 28px; font-weight: 600; letter-spacing: .15em; font-variant-numeric: tabular-nums; }
.studio-mobile-remote > h3 { font-size: 14px; margin: 0 0 10px; }
.studio-mobile-remote > .studio-settings-panel { padding-block: 14px; font-size: 14px; line-height: 1.6; }
.studio-mobile-remote > .studio-settings-panel > p { margin: 0; color: var(--dsw-alias-label-secondary, var(--muted)); }
.studio-mobile-toggle { display: flex; gap: 20px; align-items: center; justify-content: space-between; }
.studio-mobile-toggle p { margin: 4px 0 0; color: var(--dsw-alias-label-secondary, var(--muted)); font-size: 13px; }
.studio-mobile-toggle + div { margin-top: 16px; }
.studio-mobile-remote .remote-pairing-records { padding-top: 16px; border-top: 1px solid var(--dsw-alias-border-l2, var(--line)); }
.remote-pairing-records { margin-block-start: 16px; }
.remote-pairing-records h3 { margin-block: 0 8px; font-size: 14px; }
.remote-pairing-records ul { display: grid; gap: 6px; padding: 0; list-style: none; }
.remote-pairing-record { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
.remote-pairing-record p { margin-block: 3px; }
`;
