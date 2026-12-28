export default String.raw`
.ak-empty-illustration {
  width: 120px; height: 120px; margin: 0 auto 12px;
  background: url('/agentkit/assets/agent-workbench/empty-states-light.png') 0 0 / 600px 120px no-repeat;
}
body[data-ds-dark-theme] .ak-empty-illustration { background-image: url('/agentkit/assets/agent-workbench/empty-states-dark.png'); }
.ak-empty-illustration[data-state="search"] { background-position-x: -120px; }
.ak-empty-illustration[data-state="permission"] { background-position-x: -240px; }
.ak-empty-illustration[data-state="load"] { background-position-x: -360px; }
.ak-empty-illustration[data-state="billing"] { background-position-x: -480px; }
[data-studio-dialog]:has(> .ak-publication-confirm) {
  --studio-dialog-title-size: 19px;
  --studio-dialog-padding: clamp(16px, 3vw, 24px);
  /* Reserve the final dialog bounds before the asynchronous preview arrives. */
  height: 760px;
  display: flex;
  flex-direction: column;
  overflow: hidden !important;
}
[data-studio-dialog]:has(> .ak-publication-confirm[data-first-publish]) { max-width: 665px; height: 412px; }
.ak-first-publication, .ak-publication-update { display: grid; min-width: 0; gap: 16px; }
.ak-first-publication { gap: 24px; font-size: 14px; line-height: 20px; }
.ak-first-publication strong { display: block; font-weight: 500; color: var(--agent-caption); }
.ak-first-publication > div > div {
  margin-top: 8px; padding: 10px 14px; border-radius: 6px;
  background: var(--agent-surface); color: var(--agent-body);
}
.ak-publication-confirm {
  display: grid;
  flex: 1;
  min-height: 0;
  grid-template-rows: minmax(0, 1fr) auto auto;
  grid-template-columns: minmax(0, 1fr);
  overflow-wrap: anywhere;
  color: var(--dsw-alias-label-primary);
}
.ak-publication-fields {
  min-height: 0;
  align-content: start;
  overflow: auto;
  overscroll-behavior: contain;
  padding: 2px 2px 8px;
}
.ak-publication-target {
  display: grid; gap: 6px; padding: 14px 16px; border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2);
  font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-secondary);
}
.ak-publication-target > div:first-child { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px 12px; }
.ak-publication-target strong { font-size: 16px; line-height: 24px; color: var(--dsw-alias-label-primary); }
.ak-publication-target span { color: var(--agent-blue-text); font-weight: 500; }
.ak-publication-confirm .af-summary:empty { display: none; }
.ak-publication-confirm .af-summary-row {
  display: grid; grid-template-columns: min(96px, 30%) minmax(0, 1fr);
  gap: 12px; padding: 7px 0; border: 0; font-size: 14px; line-height: 21px;
}
.ak-publication-confirm .af-summary-row > strong { text-align: left; font-weight: 400; }
.ak-publication-confirm .ak-workbench-row {
  justify-content: flex-end;
  margin: 16px 0 calc(-1 * var(--studio-dialog-padding)); padding: 16px 0 var(--studio-dialog-padding);
  background: var(--dsw-alias-bg-layer-1); border-top: 1px solid var(--dsw-alias-border-l2);
}
.ak-publication-confirm .ak-workbench-row .af-btn { min-height: 36px; padding-inline: 18px; font-size: 14px; }
.ak-publication-confirm .ak-publication-consent { padding-top: 12px; cursor: pointer; font-size: 14px; }
.ak-publication-confirm[data-first-publish] .ak-workbench-row {
  margin-inline: calc(-1 * var(--studio-dialog-padding));
  padding-inline: var(--studio-dialog-padding);
  background: var(--agent-surface);
}
.ak-publication-confirm[data-first-publish] .ak-publication-consent { align-items: flex-start; }
.ak-publication-comparison { overflow: auto; }
.ak-publication-comparison thead { background: var(--dsw-alias-bg-layer-2); }
.ak-publication-comparison table { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 13px; line-height: 20px; }
.ak-publication-comparison :is(th, td) { padding: 5px 8px; border-bottom: 1px solid var(--dsw-alias-border-l2, #e1e1e6); text-align: left; overflow-wrap: anywhere; }
.ak-publication-comparison th:first-child { width: 18%; }
.ak-publication-comparison tr[data-changed="true"] td:last-child { font-weight: 600; }
.ak-publication-comparison p { margin: 8px 0 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
[data-studio-shell-main]:has([data-agent-workspace-view="detail"], [data-agent-workspace-view="cloud-trace"]) > [data-studio-header] { display: none !important; }
.ak-workbench {
  --workbench-muted: var(--dsw-alias-label-tertiary);
  --workbench-divider: var(--dsw-alias-border-l2);
  --workbench-wash: var(--dsw-alias-bg-module-platform);
  container: studio-agent-workbench / inline-size;
  min-width: 0;
  padding-top: 28px;
}
[data-platform="darwin"] .ak-workbench { padding-top: calc(28px + var(--dsh-frame-top-clearance, 0px)); }
.studio-page-header.ak-workbench-heading { align-items: flex-start; flex-wrap: wrap; gap: 10px 16px; margin: 0 0 16px; }
.ak-workbench-title { flex: 1 1 280px; min-width: 0; overflow-wrap: anywhere; }
.ak-workbench-row, .ak-workbench-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 8px; }
.ak-workbench-meta { margin-top: 2px; color: var(--workbench-muted); font-size: 12px; line-height: 18px; }
.ak-workbench-id { display: inline-flex; align-items: center; gap: 3px; min-width: 0; }
.ak-workbench-id code { color: inherit; font-size: 12px; overflow-wrap: anywhere; }
.ak-workbench-id .af-btn { height: 22px; padding-inline: 4px; }
.ak-workbench-actions { flex-wrap: wrap; margin-inline-start: auto; }
.ak-workbench-viewline { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-bottom: 14px; }
/* Keep the hint inline with the local/cloud switch and action buttons. */
.ak-workbench-draft-hint { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.ak-workbench-draft-hint > * { max-width: 100%; overflow-wrap: anywhere; }
.ak-workbench-viewline .studio-tabs, .ak-workbench-subview .studio-tabs { margin-bottom: 0; }
.ak-workbench-subview > .studio-tabs { margin-bottom: 14px; }
.ak-workbench-target { width: auto; max-width: min(100%, 320px); min-width: 0; text-overflow: ellipsis; }
.ak-workbench-target-label { color: var(--dsw-alias-label-secondary); font-size: 12px; overflow-wrap: anywhere; }
.ak-workbench-refresh { margin-inline-start: auto; padding-inline: 7px; }
.ak-workbench > .studio-tabs { flex-wrap: wrap; margin-bottom: 16px; }
.ak-workbench :is(.af-btn,.af-select,nav > button):focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)); outline-offset: 1px; }
.ak-workbench-content { min-width: 0; }
.ak-workbench-delivery-review { display: grid; gap: 12px; }
.ak-workbench-delivery-review > label:not(.af-switch,.ak-publication-consent) { display: grid; gap: 6px; font-size: 13px; }
.ak-workbench-delivery-review > .ak-workbench-row { justify-content: flex-end; }
.ak-workbench-delivery-review > .af-note { margin: 0; }
.ak-workbench-recovery-banner { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px 14px; margin-bottom: 16px; padding: 10px 12px; border-radius: var(--dsw-radius-md,12px); background: var(--workbench-wash); color: var(--dsw-alias-label-primary); font-size: 13px; }
.ak-workbench-card.af-section { min-width: 0; margin: 0; padding: 0; border: .5px solid var(--workbench-divider); border-radius: var(--dsw-radius-xl,16px); background: var(--dsw-alias-bg-layer-1); overflow: hidden; }
.ak-workbench-card > .af-section-head { margin: 0; padding: 12px 16px; border-bottom: .5px solid var(--workbench-divider); }
.ak-workbench-card > .ak-workbench-facts { margin: 0; padding: 14px 16px; }
.ak-workbench-version-table :is(th,td) { vertical-align: top; }
.ak-workbench-version-table :is(th,small) { color: var(--workbench-muted); }
.ak-workbench-version-table small { display: block; overflow-wrap: anywhere; }
.ak-workbench-version-card > .af-note { margin: 12px 16px; overflow-wrap: anywhere; }
.ak-workbench-version-pagination { justify-content: flex-end; padding: 8px 16px; color: var(--workbench-muted); font-size: 12px; }
.ak-workbench-version-summary + .ak-workbench-definition { margin-top: 18px; }
.ak-workbench-view-hint { color: var(--workbench-muted); font-size: 12px; line-height: 18px; }
.ak-workbench-resource-grid { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(min(245px,100%), 1fr)); }
.ak-workbench-resource-grid > div { padding: 12px; border: .5px solid var(--workbench-divider); border-radius: var(--dsw-radius-md,12px); }
.ak-workbench-resource-grid h4 { margin: 0 0 10px; color: var(--dsw-alias-label-primary); font-size: 13px; font-weight: 500; }
.ak-workbench-facts { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(145px,100%),1fr)); gap: 8px 16px; margin: 0; }
.ak-workbench-facts dt { color: var(--workbench-muted); font-size: 12px; line-height: 18px; }
.ak-workbench-facts dd { margin: 0; color: var(--dsw-alias-label-primary); font-size: 13px; line-height: 20px; overflow-wrap: anywhere; white-space: pre-wrap; }
.ak-workbench-context { display: grid; gap: 16px; }
.ak-workbench-context .af-summary, .ak-workbench-context .af-note { margin: 12px 16px; }
.ak-workbench-context-metrics .af-summary { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(150px, 100%), 1fr)); gap: 10px; border: 0; }
.ak-workbench-context-metrics .af-summary-row { flex-direction: column; align-items: flex-start; gap: 6px; padding: 12px; border: .5px solid var(--workbench-divider); border-radius: var(--dsw-radius-md,12px); background: var(--workbench-wash); }
.ak-workbench-context-metrics .af-summary-row strong { font-size: 21px; line-height: 28px; text-align: start; }

.ak-publication-consent { display: flex; align-items: center; gap: 8px; color: var(--dsw-alias-label-primary); font-size: 13px; }
.ak-publication-consent input { width: 16px; height: 16px; flex: none; margin: 0; accent-color: var(--dsw-alias-button-primary-fill); }
.ak-publication-sections { display: grid; gap: 16px; margin-bottom: 12px; }
.ak-publication-sections .studio-tbl tr[data-publication-state="running"] { background: var(--workbench-wash); }
.ak-publication-sections .studio-tbl tbody tr:last-child td { border-bottom: 0; }
.ak-publication-version { display: block; color: var(--workbench-muted); font-size: 11px; }
.ak-publication-flow { padding: 16px; min-width: 0; }
.ak-publication-header { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.ak-publication-header > strong { flex: 1 0 min(220px, 100%); color: var(--dsw-alias-label-primary); font-size: 14px; font-weight: 500; }
.ak-publication-steps { margin: 20px 0 8px; padding: 0; list-style: none; display: grid; grid-template-columns: repeat(4,minmax(0,1fr)); }
.ak-publication-steps > li { --step-color: var(--workbench-muted); --step-surface: var(--workbench-wash); position: relative; display: grid; justify-items: center; align-content: start; gap: 6px; padding: 0 6px; text-align: center; font-size: 13px; }
.ak-publication-steps > li:not(:last-child)::after { content: ''; position: absolute; top: 13px; left: calc(50% + 22px); right: calc(-50% + 22px); height: 2px; background: var(--workbench-divider); transition: background-color 180ms ease; }
.ak-publication-steps > li[data-progress="done"] { --step-color: var(--dsw-alias-state-success-primary, #137844); --step-surface: var(--dsw-alias-state-success-tertiary, #eaf9f0); }
.ak-publication-steps > li[data-progress="done"]::after { background: var(--step-color); }
.ak-publication-steps > li[data-progress="running"] { --step-color: var(--dsw-alias-label-primary); }
.ak-publication-steps > li[data-progress="failed"] { --step-color: var(--dsw-alias-state-error-primary, #b42318); --step-surface: var(--dsw-alias-state-error-tertiary, #fff0f1); }
.ak-publication-steps > li[data-progress="unknown"] { --step-color: var(--dsw-alias-state-warn-primary, #946200); --step-surface: var(--dsw-alias-state-warn-tertiary, #fff3da); }
.ak-publication-node { display: grid; place-items: center; width: 28px; height: 28px; border-radius: 50%; color: var(--step-color); background: var(--step-surface); transition: color 180ms ease, background-color 180ms ease; }
.ak-publication-node > .af-spinner { width: 14px; height: 14px; margin: 0; border: 2px solid color-mix(in srgb, var(--step-color) 25%, transparent); border-right-color: var(--step-color); }
.ak-publication-steps strong { color: var(--dsw-alias-label-primary); font-weight: 500; }
.ak-publication-steps small { color: var(--workbench-muted); font-size: 12px; line-height: 1.45; }
.ak-publication-log { display: grid; gap: 14px; min-width: 0; overflow-wrap: anywhere; }
.ak-publication-log-title { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; }
.ak-publication-log-title code, .ak-publication-log time { color: var(--dsw-alias-label-tertiary); font-size: 12px; }
.ak-publication-log-grid { display: grid; grid-template-columns: 156px minmax(0, 1fr); gap: 14px; }
.ak-publication-log-grid .ak-publication-steps { margin: 0; grid-template-columns: 1fr; align-content: start; gap: 10px; }
.ak-publication-log-grid .ak-publication-steps > li { grid-template-columns: 28px minmax(0,1fr); text-align: start; justify-items: start; gap: 3px 10px; padding: 0; }
.ak-publication-log-grid .ak-publication-node { grid-row: span 2; align-self: center; }
.ak-publication-steps > li > button { display: grid; grid-template-columns: inherit; grid-column: 1 / -1; justify-items: inherit; gap: inherit; width: 100%; text-align: inherit; border: 0; padding: 0; background: transparent; font: inherit; color: inherit; cursor: pointer; }
.ak-publication-steps > li > button:is(:hover,[aria-current="step"]) strong { color: var(--agent-blue-text); text-decoration: underline; text-underline-offset: 4px; }
.ak-publication-steps > li > button:focus-visible { outline: 2px solid var(--agent-blue); outline-offset: 2px; }
.ak-publication-log-stage { display: grid; gap: 12px; min-width: 0; padding: 14px 16px; border: .5px solid var(--workbench-divider); border-radius: var(--dsw-radius-md,12px); }
.ak-publication-log-stage :is(h3,h4,.af-summary,.af-note) { margin: 0; }
.ak-publication-log-stage h3 { font-size: 14px; }
.ak-publication-log-stage h4 { font-size: 13px; }
.ak-publication-log-entries { display: grid; gap: 8px; list-style: none; padding: 0; margin: 0; }
.ak-publication-log-entries li { display: flex; flex-wrap: wrap; gap: 2px 12px; align-items: baseline; padding-block: 5px; font-size: 13px; }
.ak-publication-log-entries time { font-variant-numeric: tabular-nums; }
.ak-publication-instance-log {
  display: grid; grid-template-columns: minmax(0,1fr); gap: 12px; min-width: 0; padding-block-start: 16px;
  border-top: 1px solid var(--agent-divider); color: var(--agent-body); font-size: 12px; line-height: 18px;
}
[data-studio-dialog]:has(> .ak-publication-instance-log) {
  max-width: 800px; --studio-dialog-padding: clamp(12px, 3vw, 24px); --studio-dialog-title-size: 14px;
}
.ak-publication-instance-log .ak-log-toolbar { gap: 12px; overflow-wrap: anywhere; }
.ak-log-toolbar .ak-agent-tools { max-width: 100%; }
.ak-log-ranges { display: flex; flex-wrap: wrap; padding: 2px; border-radius: 6px; background: var(--agent-surface); }
.ak-log-ranges button {
  flex: auto; border: 0; border-radius: 5px; padding: 5px 14px; font: inherit; color: inherit; background: transparent; cursor: pointer;
}
.ak-log-ranges button:hover { color: var(--agent-blue-text); }
.ak-log-ranges button[aria-pressed="true"] { color: var(--agent-blue-text); background: var(--agent-panel); }
.ak-log-context { color: var(--agent-caption); }
.ak-log-context .af-select { max-width: min(100%, 320px); text-overflow: ellipsis; }
.ak-log-context .af-select, .ak-log-custom .af-input { width: auto; min-width: 0; height: 32px; font-size: 12px; }
.ak-log-context > span:last-child { margin-inline-start: auto; }
.ak-log-output { overflow: hidden; background: var(--agent-panel); border: 1px solid var(--agent-divider); border-radius: 8px; }
.ak-log-output-bar {
  display: flex; align-items: center; gap: 8px; min-height: 36px; padding-inline: 12px; background: var(--agent-surface); color: var(--agent-caption);
}
.ak-log-output-bar > span:first-child { margin-inline-end: auto; }
.ak-log-output-bar .af-btn { width: 28px; height: 28px; padding: 0; }
.ak-log-lines {
  margin: 0; padding: 12px 0; min-height: 96px; max-height: min(46vh, 460px); overflow: auto; list-style: none; overscroll-behavior: contain;
}
[data-studio-dialog] > .ak-publication-instance-log .ak-log-lines { min-height: clamp(120px, 100dvh - 420px, 420px); }
.ak-log-lines > li { display: flex; width: max-content; padding-inline-end: 16px; white-space: pre; font-size: 12px; line-height: 26px; }
.ak-log-lines > li::before {
  content: attr(data-line); position: sticky; left: 0; min-width: 3ch; padding-inline: 12px 16px; color: var(--agent-caption);
  text-align: right; font-variant-numeric: tabular-nums; user-select: none; background: var(--agent-panel);
}
.ak-log-output > .af-note { margin: 16px; }
.ak-log-footer { margin-block-start: 8px; padding-block-start: 16px; border-top: 1px solid var(--agent-divider); }
@media (max-width: 600px) {
  [data-studio-dialog] > .ak-publication-instance-log .ak-log-lines { min-height: 120px; max-height: max(120px, 100dvh - 530px); }
  .ak-log-custom .af-input { flex: 1 1 165px; }
  .ak-log-context > span:last-child { margin-inline-start: 0; }
}
@media (pointer: coarse) {
  .ak-log-ranges button, .ak-log-output-bar .af-btn { min-width: 44px; min-height: 44px; }
}
.ak-publication-log { container-type: inline-size; }
@container (max-width: 500px) {
  .ak-publication-log-grid { grid-template-columns: minmax(0, 1fr); }
  .ak-publication-log-grid .ak-publication-steps { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
}
@media (prefers-reduced-motion: reduce) {
  .ak-publication-node > .af-spinner { animation: none; }
  .ak-publication-node, .ak-publication-steps > li::after { transition: none; }
}
@container studio-agent-workbench (max-width: 600px) {
  .ak-workbench-actions { margin-inline-start: 0; }
}
@container studio-agent-workbench (max-width: 440px) {
  .ak-publication-steps { grid-template-columns: 1fr; gap: 12px; }
  .ak-publication-steps > li { grid-template-columns: 28px minmax(0, 1fr); justify-items: start; gap: 2px 10px; text-align: start; padding: 0; }
  .ak-publication-node { grid-row: span 2; align-self: center; }
  .ak-publication-steps > li:not(:last-child)::after { left: 13px; right: auto; top: 100%; width: 2px; height: 12px; }
}
`;
