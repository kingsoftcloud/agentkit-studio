export default String.raw`
.ak-cloud-turns, .ak-cloud-turn-drawer { display: grid; gap: 12px; min-width: 0; }
.ak-cloud-turn-toolbar, .ak-cloud-turn-pager, .ak-cloud-turn-facts { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 14px; }
.ak-cloud-turn-toolbar h3 { margin: 0 auto 0 0; font-size: 14px; font-weight: 500; }
.ak-cloud-turn-toolbar .af-input, .ak-cloud-turn-toolbar .af-select { width: min(250px, 100%); }
.ak-cloud-turn-pager { justify-content: flex-end; font-size: 12px; }
.ak-cloud-turn-table { min-width: 0; overflow: auto; border: 1px solid var(--workbench-divider); border-radius: 6px; }
.ak-cloud-turn-table table { min-width: 720px; }
.ak-cloud-turn-table td { overflow-wrap: anywhere; }
.ak-cloud-turn-table td:nth-last-child(1), .ak-cloud-turn-table td:nth-last-child(2) { white-space: nowrap; }
.ak-cloud-turn-facts code { overflow-wrap: anywhere; }
.ak-cloud-turn-table thead { background: var(--workbench-wash); }
.ak-cloud-turn-table code { color: var(--workbench-muted); font-size: 11px; overflow-wrap: anywhere; }
.ak-cloud-turn-table tr:last-child td { border-bottom: 0; }
.ak-cloud-turn-latest { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 8px; }
.ak-cloud-turn-status { display: inline-flex; color: var(--workbench-muted); border: 1px solid var(--workbench-divider); background: var(--workbench-wash); border-radius: 4px; padding: 1px 6px; font-size: 11px; }
.ak-cloud-turn-status[data-abnormal="true"] { color: light-dark(#a12c29, #ffa8a4); border-color: light-dark(#f2cbc5, #71433e); background: light-dark(#fff0ec, #3e2626); }
.ak-cloud-turn-drawer > div > p { margin: 0 0 12px; font-size: 13px; line-height: 1.6; }
.ak-cloud-turn-drawer .af-select { width: max-content; max-width: 100%; }
.ak-cloud-turn-events { padding: 0; margin: 12px 0 0; list-style: none; }
.ak-cloud-turn-events > li { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 10px; padding: 8px 0; border-top: 1px solid var(--observe-line); }
.ak-cloud-turn-events > li > time { margin-inline-start: auto; color: var(--observe-muted); font-size: 11px; }
.ak-cloud-turn-diagnosis-result { margin-top: 12px; }
.ak-cloud-turn-diagnosis-result h4 { margin: 12px 0 4px; font-size: 13px; font-weight: 600; }
.ak-cloud-turn-diagnosis-result p, .ak-cloud-turn-diagnosis-result ul { margin: 0 0 8px; line-height: 1.6; }
.ak-cloud-turn-diagnosis-result ul { padding-inline-start: 20px; }
.ak-observe,
[data-studio-dialog-placement="right"] {
  --observe-surface: var(--dsw-alias-bg-layer-1);
  --observe-page: var(--dsw-alias-bg-module-platform);
  --observe-line: var(--dsw-alias-border-l2);
  --observe-ink: var(--dsw-alias-label-primary);
  --observe-secondary: var(--dsw-alias-label-secondary);
  --observe-muted: var(--dsw-alias-label-tertiary);
  --observe-primary: var(--dsw-alias-button-primary-fill);
  --observe-primary-ink: var(--dsw-alias-label-primary);
  --observe-selection: var(--dsw-alias-interactive-bg-hover);
  --observe-selection-border: var(--dsw-alias-border-l3);
  color: var(--observe-ink);
}
.ak-observe { display: grid; min-width: 0; gap: 12px; }
.ak-observe-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-width: 0; }
.ak-observe[data-observe-source="local"] .ak-observe-toolbar,
.ak-observe-native {
  padding: 12px;
  border: 1px solid var(--observe-line);
  border-radius: 8px;
  background: var(--observe-surface);
}
.ak-observe-toolbar :is(input, select) {
  box-sizing: border-box;
  height: 32px;
  padding: 0 9px;
  border: 1px solid var(--observe-line);
  border-radius: 6px;
  background: var(--observe-surface);
  color: var(--observe-secondary);
  font: inherit;
  font-size: 12px;
}
.ak-observe-toolbar input { width: min(236px, 100%); }
.ak-observe-toolbar input::placeholder { color: var(--observe-muted); }
.ak-observe-source { margin-inline-start: auto; color: var(--observe-muted); font-size: 12px; white-space: nowrap; }
.ak-observe button.ak-observe-switch {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--observe-line);
  border-radius: 16px !important;
  background: var(--observe-surface);
  color: var(--observe-secondary);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.ak-observe button.ak-observe-switch[aria-checked="true"] { background: var(--observe-selection); color: var(--observe-primary-ink); border-color: var(--observe-selection-border); }
.ak-observe-switch > span { display: inline-flex; align-items: center; width: 22px; height: 12px; padding: 2px; box-sizing: border-box; border-radius: 8px; background: #a6acb7; }
.ak-observe-switch > span::before { content: ''; width: 8px; height: 8px; border-radius: 50%; background: #fff; }
.ak-observe-switch[aria-checked="true"] > span { justify-content: flex-end; background: var(--observe-primary); }
.ak-observe-switch[aria-checked="true"] > span::before { background: var(--dsw-alias-label-primary-foreground); }
.ak-observe :is(button, input, select):focus-visible,
[data-studio-dialog-placement="right"] button:focus-visible { outline: 2px solid var(--observe-primary); outline-offset: 2px; }

.ak-observe-metrics { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
.ak-observe-metrics article { padding: 12px 14px; border: 1px solid var(--observe-line); border-radius: 8px; background: var(--observe-surface); color: var(--observe-muted); font-size: 12px; }
.ak-observe-metrics strong { display: block; margin: 3px 0 2px; color: var(--observe-ink); font-size: 20px; line-height: 28px; font-weight: 500; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.ak-observe-metrics small { font-size: 11px; }
.ak-observe-table { min-width: 0; border: 1px solid var(--observe-line); border-radius: 8px; background: var(--observe-surface); overflow: hidden; }
.ak-observe .studio-operational-table { max-height: none !important; background: var(--observe-surface) !important; }
.ak-observe :is(.ak-observe-table, .ak-observe-native) .studio-tbl { font-size: 12px !important; }
.ak-observe .ak-observe-native .studio-tbl { min-width: 400px !important; }
.ak-observe-table .studio-tbl thead tr { background: var(--observe-page) !important; }
.ak-observe :is(.ak-observe-table, .ak-observe-native) .studio-tbl th { padding: 8px 12px !important; color: var(--observe-muted); }
.ak-observe :is(.ak-observe-table, .ak-observe-native) .studio-tbl td { vertical-align: middle !important; color: var(--observe-secondary) !important; }
.ak-observe-table .studio-tbl th,
.ak-observe :is(.ak-observe-table, .ak-observe-native) .studio-tbl tr { border-color: var(--observe-line) !important; }
.ak-observe :is(.ak-observe-table, .ak-observe-native) .studio-tbl tbody tr:last-child,
.ak-observe :is(.ak-observe-table, .ak-observe-native) .studio-tbl tbody tr:last-child td { border-bottom: 0 !important; }
.ak-observe-table code { color: var(--observe-ink); font: 11px/1.6 ui-monospace, SFMono-Regular, Menlo, monospace; overflow-wrap: anywhere; }
.ak-observe-notice { margin: 0; color: var(--observe-muted); font-size: 12px; }
.ak-observe div[data-studio-pager] { margin-top: 0 !important; }

.ak-observe-status { padding: 0 6px; border: 1px solid transparent; border-radius: 10px; font-size: 11px; line-height: 19px; }
.ak-observe-status[data-tone="ok"] { background: light-dark(#e9f9f0, #183528); border-color: light-dark(#bfe8ce, #326044); color: light-dark(#23784a, #9bdab0); }
.ak-observe-status[data-tone="err"] { background: light-dark(#fef0ef, #451f22); border-color: light-dark(#fbd1ce, #834044); color: light-dark(#b42318, #ffb0ab); }
.ak-observe-status[data-tone="warn"] { background: light-dark(#fff7e5, #392e17); border-color: light-dark(#f4dead, #685329); color: light-dark(#825804, #fad38a); }
.ak-observe-status[data-tone="run"] { background: var(--observe-selection); border-color: var(--observe-selection-border); color: var(--observe-primary-ink); }
.ak-observe-status[data-tone="neutral"] { background: var(--observe-page); border-color: var(--observe-line); color: var(--observe-muted); }
.ak-observe-status[data-tone]::before { background: currentColor; }

[data-studio-dialog-placement="right"] {
  display: flex;
  flex-direction: column;
  width: min(var(--observe-drawer-width, 920px), calc(100vw - 48px));
  max-height: 100%;
  min-height: 0;
  box-sizing: border-box;
  overflow: hidden;
  border: 0;
  border-radius: 0;
  background: var(--observe-surface);
  box-shadow: -8px 0 32px rgba(15, 23, 42, .17);
}
.ak-observe-workbench { --observe-drawer-width: 1120px; }
.ak-observe-drawer-header { display: flex; align-items: flex-start; justify-content: space-between; flex: none; gap: 10px; padding: 12px 20px; border-bottom: 1px solid var(--observe-line); }
.ak-observe-drawer-header > div { min-width: 0; }
.ak-observe-drawer-header h2 { margin: 0; color: var(--observe-ink); font-size: 16px; line-height: 23px; font-weight: 500; }
.ak-observe-drawer-header p { margin: 2px 0 0; color: var(--observe-muted); font: 11px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; overflow-wrap: anywhere; }
.ak-observe-drawer-header button { width: 32px; height: 32px; padding: 0; flex: none; border: 0; border-radius: var(--studio-button-radius, 6px) !important; background: transparent; color: var(--observe-muted); font-size: 21px; line-height: 1; cursor: pointer; }
.ak-observe-drawer-header button:hover { background: var(--observe-page); color: var(--observe-ink); }
html[data-windows-titlebar]:not([data-fullscreen]) .ak-observe-drawer-header {
  padding-top: calc(12px + max(40px, env(titlebar-area-height, 0px)));
}
.ak-turn-execution, .ak-run-failure-details { display: flex; flex-wrap: wrap; gap: 6px 10px; align-items: baseline; font-size: 12px; }
.ak-turn-execution { color: var(--dsw-alias-label-secondary, #525867); }
.ak-run-failure-details code { overflow-wrap: anywhere; }
.ak-run-failure-details button { margin-inline-start: 6px; }
.ak-observe-drawer-body { min-height: 0; overflow: auto; padding: 16px 20px; overscroll-behavior: contain; }
.ak-trace-toolbar, .ak-trace-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; min-width: 0; }
.ak-trace-actions { margin-inline-start: auto; justify-content: flex-end; }
:is(.ak-observe-drawer-layout, .ak-trace-toolbar) > .studio-tabs { display: flex; flex-wrap: wrap; justify-self: start; gap: 4px; padding: 0; margin: 0; background: transparent; }
:is(.ak-observe-drawer-layout, .ak-trace-toolbar) > .studio-tabs button { height: 26px; padding: 0 9px; border: 1px solid var(--observe-line); border-radius: var(--studio-button-radius, 6px) !important; background: var(--observe-surface); color: var(--observe-secondary); font-size: 12px; }
:is(.ak-observe-drawer-layout, .ak-trace-toolbar) > .studio-tabs button[aria-selected="true"] { color: var(--observe-primary-ink); border-color: var(--observe-selection-border); background: var(--observe-selection); box-shadow: none; }
.ak-observe-drawer-section { min-width: 0; padding: 14px 16px; border: 1px solid var(--observe-line); border-radius: 8px; font-size: 13px; }
.ak-observe-drawer-section h3 { margin: 0 0 12px; color: var(--observe-ink); font-size: 14px; font-weight: 500; }
.ak-observe-drawer-section .ak-observe-span[aria-pressed="true"] { background: var(--observe-selection) !important; border-color: var(--observe-selection-border) !important; }
.ak-observe-facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 190px), 1fr)); gap: 12px 20px; margin: 0; }
.ak-observe-facts dt { margin-bottom: 4px; color: var(--observe-muted); font-size: 11px; }
.ak-observe-facts dd { margin: 0; overflow-wrap: anywhere; color: var(--observe-secondary); line-height: 1.5; }
.ak-local-trace-summary { container-type: inline-size; color: var(--observe-ink); font-variant-numeric: tabular-nums; }
.ak-local-trace-summary dl, .ak-local-trace-summary dd, .ak-local-trace-summary h4 { margin: 0; }
.ak-summary-metrics { display: grid; grid-template-columns: 1fr 1fr 1.5fr; border-radius: 6px; background: var(--observe-page); padding: 14px 0; }
.ak-summary-metrics > div { min-width: 0; padding-inline: 16px; }
.ak-summary-metrics > div + div { border-inline-start: 1px solid var(--observe-line); }
.ak-summary-metrics dt, .ak-summary-details dt { color: var(--observe-muted); font-size: 12px; }
.ak-summary-metrics dd { margin-top: 4px; font-size: 14px; font-weight: 500; line-height: 20px; overflow-wrap: anywhere; }
.ak-summary-metrics .ak-workbench-status { display: flex; color: var(--observe-ink); font: inherit; }
.ak-summary-tokens { --input-color: light-dark(#526cce, #93abff); --output-color: light-dark(#bb6b24, #efb578); }
.ak-summary-token-bar { display: block; height: 6px; margin-block: 7px 8px; border-radius: 4px; overflow: hidden; background: var(--output-color); }
.ak-summary-token-bar i { display: block; height: 100%; background: var(--input-color); }
.ak-summary-token-breakdown { display: grid; gap: 4px; list-style: none; margin: 5px 0 0; padding: 0; font-size: 12px; font-weight: 400; line-height: 16px; }
.ak-summary-token-breakdown li { display: grid; grid-template-columns: 1fr auto; align-items: baseline; gap: 8px; }
.ak-summary-token-breakdown li:has(small) { grid-template-columns: 1fr auto 7ch; }
.ak-summary-token-breakdown li > span { color: var(--observe-secondary); white-space: nowrap; }
.ak-summary-token-breakdown li > span::before { content: ''; display: inline-block; width: 7px; height: 7px; margin-inline-end: 6px; border-radius: 2px; background: var(--input-color); }
.ak-summary-token-breakdown li[data-kind="output"] > span::before { background: var(--output-color); }
.ak-summary-token-breakdown b, .ak-summary-token-breakdown small { text-align: end; }
.ak-summary-token-breakdown b { font-weight: 600; }
.ak-summary-token-breakdown small { color: var(--observe-secondary); font-size: inherit; }
.ak-summary-details { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 3fr); gap: 16px 26px; margin-top: 20px; }
.ak-summary-details section { min-width: 0; }
.ak-summary-details h4 { padding-bottom: 8px; border-bottom: 1px solid var(--observe-line); font-size: 13px; font-weight: 600; }
.ak-summary-details dl > div { display: grid; grid-template-columns: 68px minmax(0, 1fr); align-items: baseline; gap: 8px; margin-top: 9px; line-height: 1.5; }
.ak-summary-details dd { min-width: 0; color: var(--observe-secondary); overflow-wrap: anywhere; }
.ak-summary-details code, .ak-summary-details time { font-size: 12px; }
@container (max-width: 660px) {
  .ak-summary-details { grid-template-columns: minmax(0, 1fr); }
  .ak-summary-metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); row-gap: 14px; }
  .ak-summary-metrics > div:last-child { grid-column: 1 / -1; border-inline-start: 0; }
}
@media (max-width: 800px) {
  .ak-observe-metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 760px) {
  [data-agentkit-studio="product-application"] [data-studio-dialog][data-studio-dialog-placement="right"] {
    width: calc(100vw - 48px) !important;
    max-height: 100% !important;
    padding: 0 !important;
  }
}
@media (max-width: 720px) {
  [data-agentkit-studio="product-application"] [data-studio-dialog][data-studio-dialog-placement="right"] { width: 100vw !important; }
  :is(.ak-observe-drawer-header, .ak-observe-drawer-body) { padding-inline: 12px; }
}

.ak-span-evidence { max-height: 32vh; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px; }
.ak-observe-count { cursor: help; position: relative; text-decoration: none; }
.ak-observe-count:focus-visible::after { content: attr(title); position: absolute; left: 0; top: 100%; z-index: 1; padding: 4px 8px; background: var(--dsw-alias-bg-layer-1,Canvas); color: var(--dsw-alias-label-primary,CanvasText); border: 1px solid; border-radius: 4px; font-size: 12px; }
`;
