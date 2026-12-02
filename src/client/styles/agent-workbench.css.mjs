export default String.raw`
button[aria-current="page"]:has([data-studio-panel-id="studio-agents"]) { background: light-dark(#ecf4ff, #252e5e); color: light-dark(#3e58d2, #a7b7ff); }
button[aria-current="page"] [data-studio-panel-id="studio-agents"] { background: transparent !important; color: inherit !important; }
.ak-workbench {
  --workbench-ink: var(--dsw-alias-label-primary, #0b0b0f);
  --workbench-muted: light-dark(#6b7080, #aeb5c4);
  --workbench-surface: var(--ak-agent-surface, light-dark(#fff, #181a20));
  --workbench-line: var(--ak-agent-border, light-dark(#e5e8ee, #343845));
  --workbench-divider: light-dark(#eceff3, #2f333e);
  --workbench-wash: light-dark(#f5f6f8, #232631);
  --workbench-accent: var(--ak-agent-primary, #5370ff);
  --workbench-accent-ink: light-dark(#3e58d2, #a7b7ff);
  --workbench-selection: var(--ak-agent-selection, light-dark(#ecf4ff, #283450));
  --workbench-blue-border: var(--ak-agent-blue-border, light-dark(#c9daff, #4a5888));
  --dsw-alias-button-primary-fill: var(--workbench-accent);
  --dsw-alias-button-primary-hover: var(--ak-agent-primary-hover, #4261e8);
  --dsw-alias-label-primary-foreground: #fff;
  container: studio-agent-workbench / inline-size;
  min-width: 0;
  padding: 14px 28px 28px;
  border: 1px solid var(--workbench-divider);
  border-radius: 9px;
  background: var(--workbench-surface);
  box-shadow: 0 1px 6px rgba(17, 29, 55, .05);
}
.ak-workbench > .ak-workbench-back { margin: 0 0 6px; padding-inline: 0 8px; color: var(--workbench-muted); font-size: 12px; }
.ak-workbench-heading { display: flex; align-items: flex-start; gap: 12px; padding: 0 0 12px; border-bottom: 1px solid var(--workbench-divider); }
.ak-workbench-identity { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.ak-workbench-heading h2 { margin: 0; color: var(--workbench-ink); font-size: 20px; font-weight: 600; line-height: 26px; }
.ak-workbench-name, .ak-workbench-head-states, .ak-workbench-meta, .ak-workbench-row { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 8px; }
.ak-workbench-meta { color: var(--workbench-muted); font-size: 12px; line-height: 18px; }
.ak-workbench-meta > span + span::before { content: '·'; margin-right: 8px; color: var(--workbench-muted); }
.ak-workbench-id { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }
.ak-workbench-id code { color: inherit; font-size: 12px; overflow-wrap: anywhere; }
.ak-workbench-id .af-btn { min-height: 22px; height: 22px; padding-inline: 2px; color: var(--workbench-accent-ink); }
.ak-workbench-badge { display: inline-flex; align-items: center; box-sizing: border-box; min-height: 20px; padding: 1px 6px; border: 1px solid var(--workbench-line); border-radius: 4px; background: var(--workbench-wash); color: var(--workbench-muted); font-size: 11px; line-height: 16px; white-space: nowrap; }
.ak-workbench-badge[data-tone="ready"] { border-color: light-dark(#afe7c7, #275943); background: light-dark(#eaf9f0, #183729); color: light-dark(#137844, #86d8a8); }
.ak-workbench-badge[data-tone="pending"] { border-color: light-dark(#f3ddbc, #695537); background: light-dark(#fff4e7, #372b1a); color: light-dark(#8d5100, #efbb72); }
.ak-workbench-badge[data-tone="draft"] { border-color: var(--workbench-blue-border); background: var(--workbench-selection); color: var(--workbench-accent-ink); }
.ak-workbench-viewline { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 12px; margin: 12px 0 4px; padding: 9px 12px; border: 1px solid var(--workbench-divider); border-radius: 8px; background: var(--workbench-surface); }
.ak-workbench-viewline > .ak-segmented, .ak-workbench-subview > .ak-segmented { margin: 0; padding: 3px; border: 1px solid var(--workbench-divider); border-radius: 8px; background: var(--workbench-wash); }
.ak-workbench-viewline > nav > button, .ak-workbench-subview > nav > button { height: 29px; padding: 0 11px; border-radius: 5px; color: var(--workbench-muted); font-size: 12px; }
.ak-workbench :is(.ak-workbench-viewline, .ak-workbench-subview) > nav > button[aria-current="page"] { color: var(--workbench-accent-ink); background: var(--workbench-selection); box-shadow: inset 0 0 0 1px var(--workbench-blue-border); }
.ak-workbench-viewline > nav > button[aria-current="page"]::after { content: ''; display: inline-block; width: 6px; height: 4px; margin: 0 0 2px 7px; border: solid currentColor; border-width: 0 0 2px 2px; transform: rotate(-45deg); }
.ak-workbench-view-object { min-width: 0; padding-inline-start: 12px; border-inline-start: 1px solid var(--workbench-divider); color: var(--workbench-muted); font-size: 12px; }
.ak-workbench-view-object:empty { border: 0; padding: 0; }
.ak-workbench-view-object strong { color: var(--workbench-ink); font-size: 13px; font-weight: 500; }
.ak-workbench-target { width: min(100%, 360px); min-width: 0; }
.ak-workbench-viewline > .ak-workbench-row { justify-self: end; }
.ak-workbench > [role="tablist"] { display: flex; gap: 4px; margin: 0; padding: 0; border-bottom: 1px solid var(--workbench-divider); border-radius: 0; background: none; overflow-x: auto; }
.ak-workbench > [role="tablist"] > button { height: 42px; padding: 0 16px; border: 0; border-bottom: 2px solid transparent; border-radius: 0; color: var(--workbench-muted); font-size: 12px; }
.ak-workbench > [role="tablist"] > button[aria-selected="true"] { border-bottom-color: var(--workbench-accent); color: var(--workbench-ink); background: none; box-shadow: none; }
.ak-workbench :is(.af-btn,.af-select,nav > button):focus-visible { outline: 2px solid var(--workbench-accent); outline-offset: 1px; }
.ak-workbench .af-select { max-width: 100%; }
.ak-workbench .af-btn[data-variant="primary"] { border-radius: 5px; }
.ak-workbench-content { padding-top: 16px; min-width: 0; }
.ak-workbench-delivery-review { display: grid; gap: 12px; }
.ak-workbench-delivery-review > label:not(.af-switch,.ak-publication-consent) { display: grid; gap: 6px; font-size: 13px; }
.ak-workbench-delivery-review > .ak-workbench-row { justify-content: flex-end; }
.ak-workbench-recovery-banner { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px 14px; margin-top: 14px; padding: 10px 12px; border: 1px solid var(--workbench-blue-border); border-radius: 6px; background: var(--workbench-selection); color: var(--workbench-ink); font-size: 13px; }
.ak-workbench-subview > .ak-segmented { margin-bottom: 14px; }
.ak-workbench-definition-actions { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px; margin: 0 0 16px; padding: 8px 12px; border: 1px solid var(--workbench-divider); border-radius: 6px; background: var(--workbench-wash); color: var(--workbench-ink); font-size: 12px; }
.ak-workbench-draft-state { display: inline-flex; align-items: center; gap: 8px; }
.ak-workbench-draft-state::before { content: ''; width: 7px; height: 7px; border-radius: 50%; background: var(--workbench-accent); }
.ak-workbench-definition-actions[data-built="true"] .ak-workbench-draft-state::before { background: #16b45a; }
.ak-workbench-definition { display: grid; gap: 16px; max-width: 840px; margin-inline: auto; min-width: 0; }
.ak-workbench-card.af-section { min-width: 0; margin: 0; padding: 0; border: 1px solid var(--workbench-divider); border-radius: 10px; background: var(--workbench-surface); overflow: hidden; }
.ak-workbench-card > .af-section-head { margin: 0; padding: 15px 20px; border-bottom: 1px solid var(--workbench-divider); }
.ak-workbench-card > .af-section-head .af-section-title { color: var(--workbench-ink); font-size: 14px; }
.ak-workbench-card > :is(.ak-workbench-facts,.ak-workbench-fields,.ak-workbench-resource-grid) { margin: 0; padding: 8px 20px; }
.ak-workbench-card > :is(.ak-workbench-facts,.ak-workbench-resource-grid) { padding-block: 14px; }
.ak-workbench-fields > div { display: grid; grid-template-columns: minmax(105px, 1fr) minmax(0, 2fr); align-items: center; gap: 12px; padding: 13px 0; }
.ak-workbench-fields > div + div { border-top: 1px solid var(--workbench-divider); }
.ak-workbench-fields dt, .ak-workbench-fields dd { color: var(--workbench-ink); font-size: 12px; }
.ak-workbench-fields dt small { display: block; margin-top: 4px; color: var(--workbench-muted); font-size: 11px; }
.ak-workbench-fields dd { text-align: right; margin: 0; overflow-wrap: anywhere; white-space: pre-wrap; }
.ak-workbench-version-table :is(th,td) { padding-inline: 20px; vertical-align: top; }
.ak-workbench-version-table :is(th,small) { color: var(--workbench-muted); }
.ak-workbench-version-table small { display: block; overflow-wrap: anywhere; }
.ak-workbench-version-pagination { justify-content: flex-end; padding: 8px 20px; color: var(--workbench-muted); font-size: 12px; }
.ak-publication-review-summary { padding: 12px 16px 4px; border: 1px solid light-dark(#e8ebf0,#353947); border-radius: 8px; background: light-dark(#f5f6f8,#232631); }
.ak-publication-review-summary h3 { margin: 0; padding-block: 4px; font-size: 14px; }
.ak-publication-review-summary .af-summary { margin: 0; }
.ak-publication-consent { display: flex; align-items: center; gap: 8px; color: var(--dsw-alias-label-primary); font-size: 13px; }
.ak-publication-consent input { width: 16px; height: 16px; flex: none; margin: 0; accent-color: var(--ak-agent-primary, #5370ff); }
.ak-publication-sections { display: grid; gap: 14px; margin-bottom: 10px; }
.ak-publication-sections tr[data-publication-state="running"] { background: var(--workbench-selection); }
.ak-publication-status { display: inline-block; border-radius: 4px; padding: 3px 6px; color: var(--workbench-accent-ink); background: var(--workbench-selection); }
[data-publication-state="succeeded"] .ak-publication-status { color: light-dark(#147d51,#7bdcab); background: light-dark(#e6f7ef,#17352a); }
[data-publication-state="failed"] .ak-publication-status { color: light-dark(#bf3039,#ffa2a8); background: light-dark(#fff0f1,#44272b); }
[data-publication-state="unknown"] .ak-publication-status { color: light-dark(#926326,#f5c778); background: light-dark(#fff5e6,#44361f); }
.ak-publication-flow { padding: 16px 20px; min-width: 0; }
.ak-publication-header { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.ak-publication-header > strong { flex: 1 0 min(220px, 100%); color: var(--workbench-ink); }
.ak-publication-steps { margin: 20px 0 8px; padding: 0; list-style: none; display: grid; grid-template-columns: repeat(4,minmax(0,1fr)); }
.ak-publication-steps > li { --step-color: var(--workbench-muted); --step-surface: var(--workbench-wash); position: relative; display: grid; justify-items: center; align-content: start; gap: 6px; padding: 0 6px; text-align: center; font-size: 13px; }
.ak-publication-steps > li:not(:last-child)::after { content: ''; position: absolute; top: 13px; left: calc(50% + 22px); right: calc(-50% + 22px); height: 2px; background: var(--workbench-divider); transition: background-color 180ms ease; }
.ak-publication-steps > li[data-progress="done"] { --step-color: light-dark(#147d51,#7bdcab); --step-surface: light-dark(#e6f7ef,#17352a); }
.ak-publication-steps > li[data-progress="done"]::after { background: var(--step-color); }
.ak-publication-steps > li[data-progress="running"] { --step-color: var(--workbench-accent-ink); --step-surface: var(--workbench-selection); }
.ak-publication-steps > li[data-progress="failed"] { --step-color: light-dark(#bf3039,#ffa2a8); --step-surface: light-dark(#fff0f1,#44272b); }
.ak-publication-steps > li[data-progress="unknown"] { --step-color: light-dark(#926326,#f5c778); --step-surface: light-dark(#fff5e6,#44361f); }
.ak-publication-node { display: grid; place-items: center; width: 28px; height: 28px; border-radius: 50%; color: var(--step-color); background: var(--step-surface); transition: color 180ms ease, background-color 180ms ease; }
.ak-publication-node > .af-spinner { width: 14px; height: 14px; margin: 0; border: 2px solid color-mix(in srgb, var(--step-color) 25%, transparent); border-right-color: var(--step-color); }
.ak-publication-steps strong { color: var(--step-color); font-weight: 600; }
.ak-publication-steps small { color: var(--workbench-muted); font-size: 11px; line-height: 1.45; }
.ak-publication-log { display: grid; gap: 9px; padding-left: 20px; overflow-wrap: anywhere; }
@media (prefers-reduced-motion: reduce) {
  .ak-publication-node > .af-spinner { animation: none; }
  .ak-publication-node, .ak-publication-steps > li::after { transition: none; }
}
.ak-workbench-version-summary.af-section { max-width: 840px; margin-inline: auto; }
.ak-workbench-definition + .ak-workbench-version-summary, .ak-workbench-version-summary + .ak-workbench-definition { margin-top: 16px; }
.ak-workbench-context { display: grid; gap: 16px; }
.ak-workbench-context .af-summary, .ak-workbench-context .af-note { margin: 12px 16px; }
.ak-workbench-context-metrics .af-summary { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(150px, 100%), 1fr)); gap: 10px; border: 0; background: none; }
.ak-workbench-context-metrics .af-summary-row { flex-direction: column; align-items: flex-start; gap: 6px; padding: 12px; border: 1px solid var(--workbench-divider); border-radius: 6px; background: var(--workbench-wash); }
.ak-workbench-context-metrics .af-summary-row strong { font-size: 21px; line-height: 28px; text-align: start; }
.ak-workbench-view-hint { max-width: 840px; margin: 0 auto 12px; color: var(--workbench-muted); text-align: end; font-size: 12px; }
.ak-workbench-resource-grid { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(min(235px,100%), 1fr)); }
.ak-workbench-resource-grid > div { padding: 10px 12px; border: 1px solid var(--workbench-divider); border-radius: 6px; background: var(--workbench-wash); }
.ak-workbench-resource-grid h4 { margin: 0 0 8px; color: var(--workbench-ink); font-size: 13px; font-weight: 500; }
.ak-workbench-facts { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(175px,100%),1fr)); gap: 8px 16px; margin: 0; }
.ak-workbench-facts dt { color: var(--workbench-muted); font-size: 12px; line-height: 18px; }
.ak-workbench-facts dd { margin: 0; color: var(--workbench-ink); font-size: 13px; line-height: 20px; overflow-wrap: anywhere; white-space: pre-wrap; }
.ak-workbench-prompt pre { max-height: 250px; overflow: auto; margin: 14px 20px; padding: 12px; border: 1px solid var(--workbench-line); border-radius: 6px; background: var(--workbench-wash); color: var(--workbench-ink); font: inherit; font-size: 13px; line-height: 1.55; white-space: pre-wrap; overflow-wrap: anywhere; }
@container studio-agent-workbench (max-width: 650px) {
  .ak-workbench-viewline { grid-template-columns: minmax(0, 1fr) auto; gap: 8px; }
  .ak-workbench-viewline > nav { width: max-content; }
  .ak-workbench-view-object { grid-column: 1 / -1; grid-row: 2; border-inline-start: 0; padding-inline-start: 0; }
}
@container studio-agent-workbench (max-width: 440px) {
  .ak-workbench-heading { gap: 8px; }
  .ak-workbench-viewline { grid-template-columns: minmax(0, 1fr); }
  .ak-workbench-viewline > .ak-workbench-row { justify-self: start; }
  .ak-workbench-content .ak-workbench-card > .af-section-head { padding-inline: 12px; }
  .ak-workbench-card > :is(.ak-workbench-facts,.ak-workbench-fields,.ak-workbench-resource-grid) { padding-inline: 12px; }
  .ak-workbench-prompt pre { margin-inline: 12px; }
}
@media (max-width: 780px) {
  .ak-workbench { padding-inline: 15px; }
}
`;
