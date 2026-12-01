export default String.raw`
[data-studio-agent-form] { color: var(--dsw-alias-label-primary); font-size: 14px; line-height: 22px; container-type: inline-size; container-name: studio-agent-form; min-width: 0; }
[data-studio-agent-form] [data-studio-heading] { margin-bottom: 24px; align-items: center; }
.af-layout { display: grid; grid-template-columns: 184px minmax(0,640px); gap: 24px; align-items: start; }
[data-studio-agent-form] > [data-studio-heading],
[data-studio-agent-form] > .af-layout { max-width: 848px; margin-inline: 0; }
.af-page-heading { display: flex; align-items: center; gap: 12px; }
[data-studio-agent-form] .af-page-heading [data-studio-heading] { margin-bottom: 0; }
.af-page-heading h2 { font-size: 20px !important; line-height: 28px !important; font-weight: 500; }
[data-studio-agent-form] > .af-back { margin-bottom: 16px; padding-left: 0; }
.af-steps { display: flex; flex-direction: column; gap: 16px; position: sticky; top: 24px; }
.af-step { display: flex; align-items: center; gap: 8px; height: 32px; padding: 0; border: 0; background: transparent; color: var(--dsw-alias-label-tertiary); font: inherit; font-size: 14px; line-height: 22px; text-align: left; cursor: pointer; }
.af-step:disabled { cursor: default; color: var(--dsw-alias-label-tertiary); }
.af-step:not(:disabled):hover { color: var(--dsw-alias-label-primary); }
.af-step[aria-current="step"] { color: var(--dsw-alias-label-primary); font-weight: 500; }
.af-step-index { display: inline-grid; place-items: center; box-sizing: border-box; flex: none; width: 20px; height: 20px; border: .5px solid var(--dsw-alias-border-l3); border-radius: 999px; background: transparent; font-size: 12px; font-weight: 500; line-height: 1; }
.af-step[aria-current="step"] .af-step-index { background: var(--dsw-alias-button-primary-fill,#0b0b0d); color: var(--dsw-alias-label-primary-foreground,#fff); }
.af-body { min-width: 0; max-width: 640px; }
[data-studio-agent-form] .af-section { border-top: 0; padding: 0; margin-bottom: 24px; }
.af-config-panel { padding: 0 16px; }
.af-config-panel > .af-section { margin-top: 16px; }
.af-config-panel > .af-field, .af-config-panel > .af-choices, .af-config-panel > .af-grid-3, .af-config-panel > .af-details, .af-config-panel > .af-note, .af-config-panel > .af-empty, .af-config-panel > .af-summary { margin: 16px 0; }
.af-config-panel .studio-srow { box-sizing: border-box; min-height: 56px; padding: 12px 0; border-bottom: 0; }
[data-studio-agent-form] .af-note { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.af-field-label small { color: var(--dsw-alias-label-tertiary); font-size: 12px; font-weight: 400; margin-left: 8px; }
.af-runtime-options { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 10px; }
.af-btn.af-runtime-option { display: flex; flex-direction: column; align-items: flex-start; justify-content: flex-start; gap: 5px; height: auto; min-height: 72px; padding: 12px; white-space: normal; text-align: left; }
.af-btn.af-runtime-option[data-variant="primary"][aria-checked="true"] { --dsw-alias-button-primary-hover: #111318; border-color: #111318; background: #111318; color: #fff; opacity: 1; }
.af-runtime-option:disabled { opacity: 1; background: var(--dsw-alias-bg-module-platform); color: var(--dsw-alias-label-tertiary); }
.af-runtime-option small { max-width: 100%; overflow-wrap: anywhere; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
.af-runtime-option[aria-checked="true"] small { color: #d1d5db; }
.af-runtime-name { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; font-size: 13px; font-weight: 500; }
.af-runtime-tag { padding: 0 5px; border: .5px solid var(--dsw-alias-border-l3); border-radius: 4px; font-size: 11px; font-weight: 400; color: var(--dsw-alias-label-tertiary); }
.studio-focus-highlight { animation: studio-focus 1.5s ease-out; border-radius: 16px; }
@keyframes studio-focus { from { outline: 2px solid var(--dsw-alias-label-secondary); outline-offset: 4px; } to { outline: 2px solid transparent; outline-offset: 8px; } }
.af-section { padding: 20px 0; border-top: .5px solid var(--dsw-alias-border-l2); }
.af-section:first-child, .af-details-body > .af-section:first-child, .af-section-plain { padding-top: 0; border-top: 0; }
.af-section-plain { padding-bottom: 0; }
.af-section-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 12px; }
.af-section-title { display: inline-flex; align-items: center; gap: 6px; margin: 0; font-size: 14px; font-weight: 500; line-height: 22px; color: var(--dsw-alias-label-primary); }
.af-section-side { display: flex; align-items: center; gap: 8px; flex: none; }
.af-section-meta { font-size: 12px; color: var(--dsw-alias-label-tertiary); white-space: nowrap; }
.af-row { display: flex; align-items: center; justify-content: space-between; gap: 24px; padding: 12px 0; border-bottom: .5px solid var(--dsw-alias-border-l2); }
.af-row:last-child { border-bottom: 0; }
.af-row-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.af-row-title { display: inline-flex; align-items: center; gap: 6px; font-size: 14px; line-height: 22px; color: var(--dsw-alias-label-primary); }
.af-row-desc { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
.af-row-control { display: flex; align-items: center; justify-content: flex-end; gap: 12px; flex: none; max-width: 60%; }
.af-row-control .af-select, .af-row-control .af-input { width: auto; min-width: 200px; max-width: 100%; }
.af-row-with-footer { flex-wrap: wrap; }
.af-row-with-footer > .af-row-text { flex: 1 1 calc(100% - 320px); }
.af-row-with-footer > .af-progress { flex-basis: 100%; max-width: 360px; margin-top: 8px; }
.af-row[data-ksxc-authorization] { gap: 12px; }
.af-row[data-ksxc-authorization] > .af-row-control:empty { display: none; }
.af-ksxc-authorization { box-sizing: border-box; flex: 1 0 100%; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px 20px; padding: 16px; border: 1px solid color-mix(in srgb, #3978ed 24%, transparent); border-radius: 12px; background: color-mix(in srgb, #3978ed 6%, transparent); }
.af-ksxc-authorization-status { display: flex; align-items: center; gap: 12px; min-width: 0; }
.af-ksxc-authorization-status .af-spinner { flex: none; width: 20px; height: 20px; border-color: #3978ed; border-right-color: transparent; }
.af-ksxc-authorization-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.af-ksxc-authorization-link { --dsw-alias-button-primary-fill: #1761df; --dsw-alias-button-primary-hover: #124fb8; --dsw-alias-label-primary-foreground: #fff; text-decoration: none; }
.af-ksxc-authorization-actions .af-btn:focus-visible { outline: 2px solid #3978ed; outline-offset: 2px; }
.af-progress { height: 4px; border-radius: 2px; background: var(--dsw-alias-bg-module-platform, var(--dsw-alias-bg-layer-2,#f4f5f6)); overflow: hidden; }
.af-progress-bar { height: 100%; background: var(--dsw-alias-button-primary-fill,#0b0b0d); transition: width .2s ease; }
.af-progress[data-indeterminate] .af-progress-bar { width: 100% !important; background-image: linear-gradient(90deg, transparent 0, var(--dsw-alias-button-primary-fill,#0b0b0d) 50%, transparent 100%); background-size: 32px 100%; animation: af-progress-stripe .8s linear infinite; }
@keyframes af-progress-stripe { from { background-position: 0 0; } to { background-position: 32px 0; } }
.af-spinner { display: inline-block; box-sizing: border-box; width: 12px; height: 12px; border: 1.5px solid var(--dsw-alias-label-primary-foreground,#fff); border-right-color: transparent; border-radius: 50%; animation: af-spinner-rotate .8s linear infinite; vertical-align: -1px; }
.af-btn:not([data-variant="primary"]) .af-spinner { border-color: var(--dsw-alias-label-primary); border-right-color: transparent; }
@keyframes af-spinner-rotate { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .af-progress-bar, .af-spinner, .af-progress[data-indeterminate] .af-progress-bar { animation: none; transition: none; } }
.af-field { display: block; margin: 0 0 20px; min-width: 0; }
.af-field-label { display: inline-flex; align-items: center; gap: 6px; margin-bottom: 8px; font-size: 14px; font-weight: 500; line-height: 20px; color: var(--dsw-alias-label-primary); }
.af-field-hint { display: block; margin-top: 6px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
.af-grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0,1fr)); gap: 0 16px; }
.af-grid-3 { display: grid; grid-template-columns: repeat(3, minmax(0,1fr)); gap: 0 16px; }
.af-input, .af-textarea, .af-select { display: block; box-sizing: border-box; width: 100%; font: inherit; font-size: 14px; line-height: 22px; color: var(--dsw-alias-label-primary); border-radius: 10px; }
.af-input, .af-select { height: 36px; padding: 0 12px; }
.af-input, .af-textarea { border: .5px solid var(--dsw-alias-border-l3); background: var(--dsw-alias-bg-layer-1); }
.af-input:hover, .af-textarea:hover { border-color: var(--dsw-alias-border-l4); }
.af-textarea { min-height: 88px; padding: 8px 12px; resize: vertical; }
.af-textarea[data-mono] { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 13px; }
.af-select { appearance: none; -webkit-appearance: none; padding-right: 36px; border: 0; cursor: pointer; background: var(--dsw-alias-bg-module-platform, var(--dsw-alias-bg-layer-2,#f4f5f6)) url("data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 16 16' fill='none' stroke='%23676767' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m4 6 4 4 4-4'/%3E%3C/svg%3E") no-repeat right 12px center; }
.af-select:not(:disabled):hover { background-color: var(--dsw-alias-interactive-bg-hover); }
[data-studio-agent-form] .af-select { border: .5px solid var(--dsw-alias-border-l3); background-color: var(--dsw-alias-bg-layer-1); }
.af-input:disabled, .af-textarea:disabled, .af-select:disabled { color: var(--dsw-alias-label-tertiary); cursor: not-allowed; }
.af-input::placeholder, .af-textarea::placeholder { color: var(--dsw-alias-label-tertiary); }
.af-switch { display: inline-flex; align-items: center; gap: 10px; font-size: 14px; line-height: 22px; color: var(--dsw-alias-label-primary); cursor: pointer; }
.af-switch input { appearance: none; -webkit-appearance: none; position: relative; flex: none; width: 40px; height: 22px; margin: 0; border: 0; border-radius: 999px; background: var(--dsw-alias-border-l3,#d4d4d4); cursor: pointer; transition: background .15s; }
.af-switch input::after { content: ''; position: absolute; top: 2px; left: 2px; width: 18px; height: 18px; border-radius: 999px; background: #fff; box-shadow: 0 1px 2px rgba(0,0,0,.2); transition: transform .15s; }
.af-switch input:checked { background: var(--dsw-alias-button-primary-fill,#0b0b0d); }
.af-switch input:checked::after { transform: translateX(18px); }
.af-switch input:disabled { opacity: .5; cursor: not-allowed; }
.af-choices { display: grid; gap: 8px; grid-template-columns: repeat(auto-fill, minmax(200px,1fr)); }
.af-choices[data-columns="1"] { grid-template-columns: minmax(0,1fr); }
.af-choice, .af-check { display: flex; align-items: flex-start; gap: 10px; box-sizing: border-box; min-width: 0; padding: 10px 12px; border: .5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md,12px); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; text-align: left; cursor: pointer; }
.af-choice { width: 100%; }
.af-choice:hover, .af-check:hover { background: var(--dsw-alias-interactive-bg-hover); }
.af-choice[aria-pressed="true"], .af-check[data-checked] { border-color: var(--dsw-alias-label-primary); box-shadow: inset 0 0 0 .5px var(--dsw-alias-label-primary); }
.af-choice-text, .af-check-text { display: flex; flex: 1; flex-direction: column; gap: 2px; min-width: 0; }
.af-choice-title, .af-check-text > strong { font-size: 13px; font-weight: 500; line-height: 20px; }
.af-choice-desc, .af-check-desc { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); overflow-wrap: anywhere; }
.af-check-desc { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
.af-check input { appearance: none; -webkit-appearance: none; display: grid; place-items: center; flex: none; width: 16px; height: 16px; margin: 2px 0 0; border: 1px solid var(--dsw-alias-border-l4,#c8c8c8); border-radius: var(--dsw-radius-xs,4px); background: var(--dsw-alias-bg-layer-1); cursor: pointer; }
.af-check input:checked { border-color: var(--dsw-alias-button-primary-fill,#0b0b0d); background: var(--dsw-alias-button-primary-fill,#0b0b0d); }
.af-check input:checked::after { content: ''; width: 8px; height: 4px; border: solid var(--dsw-alias-label-primary-foreground,#fff); border-width: 0 0 1.5px 1.5px; transform: translateY(-1px) rotate(-45deg); }
.af-check input:disabled { opacity: .5; cursor: not-allowed; }
.af-check-inline { display: inline-flex; align-items: center; gap: 8px; font-size: 14px; line-height: 22px; cursor: pointer; }
.af-check-inline input { margin: 0; }
.af-details { margin: 0 0 16px; }
.af-details > summary { display: inline-flex; align-items: center; gap: 6px; padding: 4px 0; list-style: none; font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-secondary); cursor: pointer; user-select: none; }
.af-details > summary::-webkit-details-marker { display: none; }
.af-details > summary::before { content: ''; width: 5px; height: 5px; margin: 0 4px 2px 2px; border: solid currentColor; border-width: 0 1.5px 1.5px 0; transform: rotate(-45deg); transition: transform .15s; }
.af-details[open] > summary::before { transform: rotate(45deg); margin-bottom: 4px; }
.af-details > summary:hover { color: var(--dsw-alias-label-primary); }
.af-details-body { margin-top: 12px; }
.af-note { margin: 0 0 12px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
.af-note[data-tone="danger"] { color: var(--dsw-alias-state-error-primary,#b42318); }
.af-note[data-tone="warn"] { color: var(--dsw-alias-state-warn-primary,#946200); }
.af-summary-row { display: flex; justify-content: space-between; gap: 20px; padding: 10px 0; border-bottom: .5px solid var(--dsw-alias-border-l2); font-size: 13px; line-height: 20px; }
.af-summary-row > span { color: var(--dsw-alias-label-tertiary); flex: none; }
.af-summary-row > strong { font-weight: 500; text-align: right; overflow-wrap: anywhere; }
.af-help { display: inline-grid; place-items: center; flex: none; width: 15px; height: 15px; border: 1px solid var(--dsw-alias-border-l4,#c8c8c8); border-radius: 999px; color: var(--dsw-alias-label-tertiary); font-size: 10px; font-style: normal; font-weight: 600; line-height: 1; cursor: help; }
.af-help:hover { color: var(--dsw-alias-label-primary); border-color: var(--dsw-alias-label-secondary); }
.af-chips { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
.af-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; box-sizing: border-box; height: 32px; padding: 0 12px; border: .5px solid var(--dsw-alias-border-l3); border-radius: 12px; background: transparent; color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; font-weight: 400; line-height: 20px; white-space: nowrap; cursor: pointer; }
.af-btn:not(:disabled):hover { background: var(--dsw-alias-interactive-bg-hover); }
.af-btn:disabled { color: var(--dsw-alias-label-tertiary); cursor: not-allowed; }
.af-btn[data-variant="primary"] { border-color: transparent; background: var(--dsw-alias-button-primary-fill,#0b0b0d); color: var(--dsw-alias-label-primary-foreground,#fff); }
.af-btn[data-variant="primary"]:not(:disabled):hover { background: var(--dsw-alias-button-primary-hover, var(--dsw-alias-button-primary-fill)); }
.af-btn[data-variant="ghost"] { border-color: transparent; color: var(--dsw-alias-label-secondary); }
.af-btn[data-variant="primary"]:disabled { border-color: transparent; background: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-label-primary-foreground); opacity: .4; }
.af-btn[data-size="sm"] { height: 28px; padding: 0 10px; font-size: 12px; font-weight: 400; border-radius: 8px; }
.af-fieldset { margin: 0 0 12px; padding: 4px 16px 16px; border: .5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md,12px); }
.af-fieldset > legend { padding: 0 6px; font-size: 13px; font-weight: 500; color: var(--dsw-alias-label-secondary); }
.af-fieldset .af-row:last-of-type { border-bottom: 0; }
.af-empty { padding: 4px 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
.af-footer { display: flex; align-items: center; justify-content: flex-end; gap: 8px; margin-top: 24px; padding: 16px 0; border-top: .5px solid var(--dsw-alias-border-l2); position: sticky; bottom: 0; background: var(--dsw-alias-bg-base); z-index: 1; }
.af-footer .af-cancel { margin-right: auto; }
.af-footer .af-btn[data-variant="ghost"] { border: 0; background: transparent; }
.af-footer-actions { display: flex; align-items: center; gap: 8px; }
.af-stack > * + * { margin-top: 12px; }
[data-studio-agent-form] :is(.af-input,.af-textarea,.af-select,.af-btn,.af-choice,.af-step):focus-visible, [data-studio-agent-form] :is(.af-check,.af-switch) input:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)); outline-offset: 1px; }
/* Agent list entry page */
.ak-agent-hub {
  --ak-agent-primary: #5370ff;
  --ak-agent-primary-hover: #4261e8;
  --ak-agent-selection: light-dark(#ecf4ff, #252e5e);
  --ak-agent-blue-border: light-dark(#c9daff, #455eae);
  --ak-agent-page: light-dark(#f8f9fa, var(--dsw-alias-bg-base,#141417));
  --ak-agent-surface: light-dark(#fff, var(--dsw-alias-bg-layer-1,#202024));
  --ak-agent-line: light-dark(#f0f2f4, var(--dsw-alias-border-l2,#303038));
  --ak-agent-border: light-dark(#e5e8ee, var(--dsw-alias-border-l3,#383842));
  --ak-agent-table-head: light-dark(#f3f5f6, var(--dsw-alias-bg-layer-2,#26262c));
  --ak-agent-text: light-dark(#0b0b0f, var(--dsw-alias-label-primary,#f2f2f4));
  --ak-agent-text-secondary: light-dark(#3f3f51, var(--dsw-alias-label-secondary,#b8b8c2));
  --ak-agent-muted: light-dark(#6b7080, var(--dsw-alias-label-tertiary,#a1a1ad));
  --ak-agent-focus: 0 0 0 3px rgb(83 112 255 / 16%);
  height: 100%; min-width: 0; overflow: auto; background: var(--ak-agent-page); color: var(--ak-agent-text);
}
.ak-agent-hub-toolbar { box-sizing: border-box; min-height: 48px; padding: 6px 24px; border-bottom: 1px solid var(--ak-agent-line); background: var(--ak-agent-surface); }
.ak-agent-hub-nav { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
.ak-agent-hub-nav > .ak-segmented { margin: 0; padding: 3px; border-radius: 6px; background: var(--ak-agent-table-head); }
.ak-agent-hub-nav .ak-segmented > button { height: 26px; padding-inline: 8px; border-radius: 4px; font-size: 11px; }
.ak-agent-hub-nav .ak-segmented > button[aria-current="page"] { color: #fff; background: var(--ak-agent-primary); }
.ak-agent-hub-body { width: 100%; box-sizing: border-box; padding: 16px 24px 48px; }
.ak-agent-hub:has([data-agent-workspace-view]:not([data-agent-workspace-view="list"])) > .ak-agent-hub-toolbar { display: none; }
.ak-agent-list-card { padding: 24px 28px 40px; border-radius: 6px; background: var(--ak-agent-surface); box-shadow: 0 0 5px rgb(0 0 0 / 8%); }
.ak-agent-list-head { display: flex; align-items: flex-start; justify-content: space-between; flex-wrap: wrap; gap: 12px; min-height: 41px; margin-bottom: 20px; }
.ak-agent-list-head h1 { margin: 0; color: var(--ak-agent-text); font-size: 24px; line-height: 37px; font-weight: 500; }
.ak-agent-list-head .af-btn { height: 30px; padding-inline: 12px; border-radius: 4px; font-size: 12px; }
.ak-agent-list-head .af-btn[data-variant="primary"] { border-color: var(--ak-agent-primary); background: var(--ak-agent-primary); color: #fff; box-shadow: 0 0 5px rgb(0 0 0 / 8%); }
.ak-agent-list-head .af-btn[data-variant="primary"]:not(:disabled):hover { border-color: var(--ak-agent-primary-hover); background: var(--ak-agent-primary-hover); }
.ak-agent-list-head .af-btn[data-variant="outline"] { border-color: var(--ak-agent-border); background: var(--ak-agent-surface); color: var(--ak-agent-text-secondary); box-shadow: 0 0 5px rgb(0 0 0 / 8%); }
.ak-agent-list-head .af-btn[data-variant="outline"]:not(:disabled):hover { border-color: var(--ak-agent-blue-border); background: var(--ak-agent-selection); }
.ak-agent-list-head .af-btn[data-variant="outline"]:disabled { opacity: .5; }
.ak-agents-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 16px; }
.ak-agents-actions, .ak-agent-tools, .ak-agent-filters { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.ak-agents-actions { gap: 12px; }
.ak-agent-tools { flex: 0 1 260px; flex-wrap: nowrap; min-width: 0; margin-left: auto; }
.ak-agent-filters { gap: 4px; }
.ak-agent-filters .af-btn { height: 26px; padding-inline: 12px; border: 1px solid transparent; border-radius: 4px; color: var(--ak-agent-muted); font-size: 11px; }
.ak-agent-filters .af-btn:not([aria-pressed="true"]):hover { background: var(--ak-agent-table-head); }
.ak-agent-filters .af-btn[aria-pressed="true"] { border-color: var(--ak-agent-blue-border); color: light-dark(var(--ak-agent-primary-hover),#a8b7ff); background: var(--ak-agent-selection); box-shadow: 0 0 5px rgb(0 0 0 / 8%); }
.ak-agent-search { flex: 1; width: 220px; min-width: 0; height: 32px; margin: 0; padding-inline: 8px; border: 1px solid var(--ak-agent-border); border-radius: 4px; background: var(--ak-agent-surface); color: var(--ak-agent-text); font-size: 12px; box-shadow: 0 0 5px rgb(0 0 0 / 8%); }
.ak-agent-search::placeholder { color: var(--ak-agent-muted); }
.ak-agent-refresh { flex: none; height: 32px; width: 32px; padding: 0; border-color: var(--ak-agent-border); border-radius: 4px; }
.ak-segmented { display: inline-flex; gap: 2px; padding: 2px; border-radius: var(--dsw-radius-md,12px); background: var(--dsw-alias-bg-module-platform, var(--dsw-alias-bg-layer-2,#f4f5f6)); }
.ak-segmented > button { height: 32px; padding: 0 14px; border: 0; border-radius: var(--dsw-radius-sm,8px); background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 13px; line-height: 20px; cursor: pointer; white-space: nowrap; }
.ak-segmented > button:hover { color: var(--dsw-alias-label-primary); }
.ak-segmented > button[aria-current="page"] { background: var(--dsw-alias-bg-layer-1,#fff); color: var(--dsw-alias-label-primary); font-weight: 500; box-shadow: 0 1px 2px rgba(0,0,0,.08); }
.ak-segmented > button:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)); outline-offset: 1px; }
.ak-agent-hub-nav button:focus-visible, .ak-agent-list-card :is(.af-btn,.af-input,.ak-agent-name):focus-visible { outline: 1px solid var(--ak-agent-primary); outline-offset: 1px; box-shadow: var(--ak-agent-focus); }
.ak-agents-notice { margin: 0 0 12px; padding: 10px 12px; border-radius: var(--dsw-radius-md,12px); background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); font-size: 13px; line-height: 20px; }
.ak-agents-list { min-width: 0; }
.ak-agent-directory-scroll { overflow-x: auto; border: 1px solid var(--ak-agent-line); border-radius: 6px; }
.ak-agent-directory { min-width: 600px; width: 100%; table-layout: fixed; }
.ak-agent-directory col:nth-child(1) { width: 38%; }
.ak-agent-directory col:nth-child(2) { width: 25%; }
.ak-agent-directory col:nth-child(3) { width: 14%; }
.ak-agent-directory col:nth-child(4) { width: 23%; }
.ak-agent-directory :is(th, td) { box-sizing: border-box; }
.ak-agent-directory th { height: 34px; padding: 8px 16px; border-bottom: 1px solid var(--ak-agent-line); background: var(--ak-agent-table-head); color: var(--ak-agent-muted); font-size: 11px; font-weight: 400; white-space: nowrap; }
.ak-agent-directory td { height: 68px; padding: 12px 16px; border-bottom: 1px solid var(--ak-agent-line); }
.ak-agent-directory tbody tr[data-studio-agent-row] { cursor: pointer; }
.ak-agent-directory tbody tr[data-studio-agent-row]:is(:hover,:focus-within) { background: var(--ak-agent-page); }
.ak-agent-directory tbody tr:last-child td { border-bottom: 0; }
.ak-agent-name { display: flex; align-items: center; gap: 10px; width: 100%; min-width: 0; padding: 0; border: 0; border-radius: 4px; background: none; color: var(--ak-agent-text); cursor: pointer; text-align: left; }
.ak-agent-name > span:last-child { min-width: 0; }
.ak-agent-name strong, .ak-agent-byline { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ak-agent-name strong { font-size: 14px; font-weight: 500; }
.ak-agent-directory tbody tr:is(:hover,:focus-within) .ak-agent-name strong { color: light-dark(var(--ak-agent-primary-hover),#a8b7ff); }
.ak-agent-byline { margin-top: 4px; color: var(--ak-agent-muted); font: 11px/1.45 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.ak-agent-row-status { display: grid; gap: 4px; color: var(--ak-agent-muted); font-size: 12px; line-height: 20px; }
.ak-agent-row-status > span { display: flex; align-items: baseline; gap: 8px; }
.ak-agent-row-status > span > span { flex: none; width: 28px; color: var(--ak-agent-muted); font-size: 11px; font-weight: 400; }
.ak-agent-row-status [data-tone="ok"] { color: light-dark(#087940,var(--dsw-alias-state-success-primary,#71d499)); font-weight: 500; }
.ak-agent-row-status [data-tone="accent"] { color: light-dark(var(--ak-agent-primary-hover),#a8b7ff); font-weight: 500; }
.ak-agent-row-status [data-tone="warn"] { color: light-dark(#b25e09,var(--dsw-alias-state-warn-primary,#ffc177)); }
.ak-agent-owner, .ak-agent-updated { overflow: hidden; color: var(--ak-agent-text-secondary); font-size: 12px; white-space: nowrap; text-overflow: ellipsis; }
.ak-agent-updated { font-variant-numeric: tabular-nums; }
.ak-agent-skeleton { display: block; width: min(72%, 110px); height: 12px; margin: 8px 0; border-radius: 4px; background: var(--ak-agent-selection); }
.ak-agent-directory-pager, .ak-agent-directory-pager > div { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; }
.ak-agent-directory-pager { padding: 12px 2px 0; color: var(--ak-agent-muted); font-size: 12px; }
@media (max-width: 760px) {
  .ak-agent-hub-body { padding-inline: 12px; }
  .ak-agent-hub-toolbar { padding-inline: 12px; }
  .ak-agent-list-card { padding: 16px 12px 24px; }
  .ak-agent-list-head { margin-bottom: 16px; }
  .ak-agents-actions { gap: 6px; }
}
@container studio-agent-form (max-width: 720px) {
  .af-layout { grid-template-columns: minmax(0,1fr); gap: 16px; }
  .af-steps { position: static; flex-direction: row; flex-wrap: wrap; gap: 24px; }
  .af-step { width: auto; height: 32px; padding: 0; }
  .af-grid-2, .af-grid-3 { grid-template-columns: minmax(0,1fr); }
  .af-row { flex-wrap: wrap; gap: 6px; padding: 10px 0; }
  .af-row-control { width: 100%; max-width: 100%; justify-content: flex-start; }
  .af-row-control .af-select, .af-row-control .af-input { width: 100%; min-width: 0; }
  .af-section-head { flex-wrap: wrap; }
  .af-footer { flex-wrap: wrap; }
}
@container studio-agent-form (max-width: 460px) {
  .af-runtime-options { grid-template-columns: minmax(0,1fr); }
}
@container studio-agent-form (max-width: 640px) {
  .af-body { max-width: none; }
  .af-section { padding: 16px 0; }
  .af-step { height: 30px; padding: 0; font-size: 14px; }
  .af-btn { padding: 0 12px; }
}
`;
