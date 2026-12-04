export default String.raw`
/* Agent Kit light/dark colors scoped to the list and detail in the DSH shell. */
[data-studio-page="agents"]:has([data-agent-workspace-view="list"], [data-agent-workspace-view="detail"]) {
  --agent-canvas: light-dark(#fff, #151517);
  --agent-panel: light-dark(#fff, #19191a);
  --agent-surface: light-dark(#f3f5f6, #232324);
  --agent-hover: light-dark(#f8f9fa, #232324);
  --agent-divider: light-dark(#f0f2f4, #323233);
  --agent-outline: light-dark(#e5e8ee, #4f4f50);
  --agent-heading: light-dark(#0b0b0f, #f8f9fa);
  --agent-body: light-dark(#3f3f51, #f0f2f4);
  --agent-caption: light-dark(#6e7184, #c2c2ca);
  --agent-blue: light-dark(#5370ff, #7596ff);
  --agent-blue-text: light-dark(#2a37d8, #9cbdff);
  --agent-blue-wash: light-dark(#ecf4ff, #263289);
  --agent-green-dot: light-dark(#23d464, #4fdd83);
  --agent-orange-dot: light-dark(#ff930f, #ffa63a);
  --agent-neutral-dot: light-dark(#a8a9b5, #868a9c);
  --agent-success-text: light-dark(#176b36, #4fdd83);
  --agent-warn-text: light-dark(#854900, #ffba65);
  --agent-danger-text: light-dark(#a72116, #fe8181);
  --dsw-alias-bg-base: var(--agent-canvas);
  --dsw-alias-bg-layer-1: var(--agent-panel);
  --dsw-alias-bg-layer-2: var(--agent-surface);
  --dsw-alias-bg-module-platform: var(--agent-surface);
  --dsw-alias-interactive-bg-hover: var(--agent-hover);
  --dsw-alias-border-l2: var(--agent-divider);
  --dsw-alias-border-l3: var(--agent-outline);
  --dsw-alias-border-l4: var(--agent-outline);
  --dsw-alias-label-primary: var(--agent-heading);
  --dsw-alias-label-secondary: var(--agent-body);
  --dsw-alias-label-tertiary: var(--agent-caption);
  --dsw-alias-brand-primary: var(--agent-blue);
  --dsw-alias-state-business-primary: var(--agent-blue);
  /* Keep the small action label readable on both blues. */
  --dsw-alias-button-primary-fill: light-dark(#455fe7, #7596ff);
  --dsw-alias-button-primary-hover: light-dark(#2a37d8, #9cbdff);
  --dsw-alias-label-primary-foreground: light-dark(#fff, #0b0b0f);
  --dsw-alias-state-success-primary: var(--agent-success-text);
  --dsw-alias-state-success-tertiary: light-dark(#ebfbf1, #0b401e);
  --dsw-alias-state-warn-primary: var(--agent-warn-text);
  --dsw-alias-state-warn-tertiary: light-dark(#fff4e7, #5c3200);
  --dsw-alias-state-error-primary: var(--agent-danger-text);
  --dsw-alias-state-error-tertiary: light-dark(#ffecec, #6b1c1c);
}

[data-studio-page="agents"]:has([data-agent-workspace-view="list"]) {
  --studio-page-max-width: 880px;
  --studio-page-title-size: 24px;
  --studio-page-title-line-height: 36px;
}
[data-studio-page="agents"]:has([data-agent-workspace-view="detail"]) {
  --studio-page-max-width: 1120px;
}
.ak-agent-list-actions {
  flex-wrap: wrap;
}
:is(.ak-agent-list-actions, .ak-agent-directory-page, .ak-workbench) :is(.af-btn, .af-input, .af-select) {
  border-radius: 8px;
}

:is([data-studio-page="agents"]:has([data-agent-workspace-view="list"]) .ak-agent-hub-navigation, .ak-workbench) .studio-tabs {
  border: 1px solid var(--agent-divider);
  border-radius: 9px;
  background: var(--agent-surface);
}
:is([data-studio-page="agents"]:has([data-agent-workspace-view="list"]) .ak-agent-hub-navigation, .ak-workbench) .studio-tabs > button {
  border-radius: 6px;
  font-size: 13px;
}
:is([data-studio-page="agents"]:has([data-agent-workspace-view="list"]) .ak-agent-hub-navigation, .ak-workbench) .studio-tabs > button:is([aria-selected="true"], [aria-current="page"]) {
  color: var(--agent-blue-text);
  background: var(--agent-panel);
  box-shadow: 0 0 0 1px var(--agent-outline);
}
.ak-agent-directory-page .ak-agents-toolbar {
  margin-block-end: 16px;
}
.ak-agent-directory-page .ak-agent-tools {
  flex-basis: 312px;
}
.ak-agent-directory-page .ak-agent-search {
  height: 32px;
}
.ak-agent-directory-page .ak-agent-filters > button[aria-pressed="true"] {
  color: var(--agent-blue-text);
  background: var(--agent-blue-wash);
  border-color: transparent;
}
.ak-agent-directory-page .ak-agent-directory-scroll {
  border: 1px solid var(--agent-outline);
  border-radius: 9px;
  background: var(--agent-canvas);
}
.ak-agent-directory :is(th, td) {
  padding-inline: 14px;
}
.ak-agent-directory th {
  padding-block: 10px;
  background: var(--agent-surface);
  font-size: 12px;
  line-height: 20px;
}
.ak-agent-directory td {
  padding-block: 11px;
}
.ak-agent-directory tr:last-child td {
  border-block-end: 0;
}
.ak-agent-directory .ak-agent-name strong {
  line-height: 20px;
}
.ak-agent-row-status > span {
  align-items: center;
}
.ak-agent-row-status > span .ak-agent-status-value {
  display: inline-flex;
  align-items: baseline;
  gap: 7px;
  flex: 1;
  color: var(--agent-body);
  font-size: 12px;
}
.ak-agent-status-value::before {
  content: "";
  inline-size: 7px;
  block-size: 7px;
  flex: none;
  align-self: center;
  border-radius: 50%;
  background: var(--status-dot, var(--agent-neutral-dot));
}
.ak-agent-row-status [data-tone="ok"] { --status-dot: var(--agent-green-dot); }
.ak-agent-row-status [data-tone="accent"] { --status-dot: var(--agent-blue); }
.ak-agent-row-status [data-tone="warn"] { --status-dot: var(--agent-orange-dot); }
.ak-agent-directory-page .ak-agent-directory-pager {
  margin-block-start: 12px;
  padding-inline: 1px;
  color: var(--agent-caption);
  font-size: 12px;
}
.ak-agent-directory-pager .ak-agent-page-size {
  width: auto;
  height: 30px;
  margin: 0;
  font-size: 12px;
}
.ak-agent-page-current {
  display: inline-grid;
  min-width: 34px;
  min-height: 25px;
  padding-inline: 6px;
  place-items: center;
  border-radius: 6px;
  background: var(--agent-blue-wash);
  color: var(--agent-blue-text);
  font-variant-numeric: tabular-nums;
}

.ak-workbench {
  --workbench-divider: var(--agent-outline);
  --workbench-wash: var(--agent-surface);
}
.ak-workbench .ak-workbench-back {
  color: var(--agent-caption);
}
.ak-workbench .ak-workbench-heading {
  margin-block-end: 12px;
  padding: 18px 20px;
  border: 1px solid var(--agent-outline);
  border-radius: 10px;
  background: var(--agent-panel);
}
.ak-workbench .ak-workbench-name {
  gap: 5px 10px;
}
.ak-workbench .ak-workbench-name h1 {
  font-size: 24px;
  line-height: 32px;
}
.ak-workbench .ak-workbench-meta {
  margin-block-start: 4px;
}
.ak-workbench .ak-workbench-viewline {
  margin-block-end: 16px;
  padding: 8px 10px;
  border: 1px solid var(--agent-outline);
  border-radius: 9px;
  background: var(--agent-panel);
}
.ak-workbench-definition,
.ak-workbench-sections {
  display: grid;
  gap: 12px;
}
.ak-workbench .ak-workbench-definition > .af-section {
  padding: 16px 18px;
  border: 1px solid var(--agent-outline);
  border-radius: 10px;
  background: var(--agent-panel);
}
.ak-workbench-definition > .af-section > .af-section-head {
  margin-block-end: 8px;
}
.ak-workbench-definition .ak-workbench-fields > div:first-child {
  padding-block-start: 4px;
}
.ak-workbench-definition .ak-workbench-fields > div:last-child {
  padding-block-end: 0;
}
.ak-workbench .ak-workbench-card,
.ak-workbench-definition .ak-workbench-prompt pre {
  border-radius: 10px;
}
.ak-workbench-card .studio-tbl th {
  background: var(--agent-surface);
}
.ak-workbench .ak-publication-steps > li[data-progress="running"] {
  --step-color: var(--agent-blue-text);
  --step-surface: var(--agent-blue-wash);
}
@container studio-agent-workbench (max-width: 600px) {
  .ak-workbench .ak-workbench-heading {
    padding: 14px;
  }
  .ak-workbench .ak-workbench-name h1 {
    font-size: 20px;
    line-height: 28px;
  }
}
@media (max-width: 580px) {
  .ak-agent-directory-page .ak-agent-tools {
    flex-basis: 100%;
  }
}
`;
