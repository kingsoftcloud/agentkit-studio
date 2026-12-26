export default String.raw`
/* Detached drawers and dialogs share the Agent workbench action radius. */
:is([data-studio-page="agents"], .ak-observe, .ak-observe-drawer-body, .ak-observe-drawer-header, .ak-span-dialog) {
  --studio-button-radius: 6px;
}
/* Agent Kit light/dark colors for the Agent workspace within the DSH shell. */
[data-studio-page="agents"], [data-studio-page="overview"],
.ak-local-eval-form, .ak-local-eval-detail, .ak-observe-drawer-layout, .ak-span-dialog {
  --agent-canvas: light-dark(#fff, #151517);
  --agent-panel: var(--studio-agent-panel, light-dark(#fff, #19191a));
  --agent-surface: light-dark(#f3f5f6, #232324);
  --agent-hover: light-dark(#f3f5f6, #232324);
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
  --dsw-alias-button-primary-fill: light-dark(#5370ff, #7596ff);
  --dsw-alias-button-primary-hover: light-dark(#2a37d8, #9cbdff);
  --dsw-alias-label-primary-foreground: light-dark(#fff, #0b0b0f);
  --dsw-alias-state-success-primary: var(--agent-success-text);
  --dsw-alias-state-success-tertiary: light-dark(#ebfbf1, #0b401e);
  --dsw-alias-state-warn-primary: var(--agent-warn-text);
  --dsw-alias-state-warn-tertiary: light-dark(#fff4e7, #5c3200);
  --dsw-alias-state-error-primary: var(--agent-danger-text);
  --dsw-alias-state-error-tertiary: light-dark(#ffecec, #6b1c1c);
}


[data-studio-page="agents"] {
  container: studio-agent-panel / inline-size;
  --studio-page-max-width: 960px;
  --studio-page-inline-padding: clamp(24px, 4vw, 48px);
  --studio-page-title-size: 20px;
  --studio-page-title-line-height: 28px;
}
[data-studio-page-frame],
[data-studio-page="agents"] [data-agent-workspace-view] {
  scrollbar-gutter: stable;
  animation: none !important;
  transition: none !important;
  transform: none !important;
  will-change: auto !important;
}
[data-studio-page="agents"] [data-agent-workspace-view] {
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
}
[data-studio-shell-main]:has([data-agent-workspace-view="detail"]) .ak-workbench {
  width: 100%;
  max-width: var(--studio-page-max-width, 960px);
  margin-inline: auto;
  min-height: calc(100% - 12px);
  padding: 0 0 24px;
  border: 0;
  border-radius: 12px;
  background: var(--agent-canvas);
}
[data-studio-shell-main]:has([data-agent-workspace-view="detail"]) .ak-workbench > .ak-workbench-back {
  top: 0;
  margin: 0 0 24px;
  padding: 10px 0;
}
[data-studio-page="agents"] [data-agent-workspace-view] > div {
  animation: none !important;
  transition: none !important;
  transform: none !important;
}
[data-studio-page="agents"] [data-studio-header] .studio-host-status { display: none; }
[data-studio-shell-main]:has(.ak-agent-form-workbench) > [data-studio-header] { display: none !important; }
.ak-workbench-subview > .studio-tabs { border-radius: var(--studio-button-radius, 6px); }
.ak-workbench-subview > .studio-tabs > button { border-radius: 5px; }
.ak-agent-hub-navigation .studio-tabs, .ak-workbench-viewline .studio-tabs {
  margin: 0;
  border-radius: 6px;
  background: var(--agent-surface);
}
.ak-agent-hub-navigation .studio-tabs > button, .ak-workbench-viewline .studio-tabs > button {
  height: 28px;
  border-radius: 5px;
  font-size: 12px;
}
.ak-agent-hub-navigation .studio-tabs > button[aria-current="page"], .ak-workbench-viewline .studio-tabs > button[aria-current="page"] {
  color: var(--agent-blue-text);
  background: var(--agent-panel);
}
:is(.ak-agent-directory-page, .ak-workbench, .ak-agent-form-workbench) :is(.af-input, .af-select, .af-textarea) { border-radius: 6px; }

.ak-agent-icon {
  position: relative;
  display: inline-grid;
  inline-size: 16px;
  block-size: 16px;
  flex: none;
  place-items: center;
  vertical-align: middle;
}
.ak-agent-icon > img { max-inline-size: none; }
.ak-agent-icon[data-icon="back"] { transform: none; }
.ak-agent-icon:is([data-icon="add"],[data-icon="refresh"],[data-icon="edit"]) > img { position: absolute; }
.ak-agent-icon[data-icon="add"] > img:first-child { inset: 3.31px auto auto 7.49px; }
.ak-agent-icon[data-icon="add"] > img:last-child { inset: 7.48px auto auto 3.38px; }
.ak-agent-icon[data-icon="refresh"] > img:first-child { inset: 2.31px auto auto 2.81px; }
.ak-agent-icon[data-icon="refresh"] > img:last-child { inset: 9.44px auto auto 2.63px; transform: rotate(180deg); }
.ak-agent-icon[data-icon="edit"] > img:first-child { inset: 2px auto auto 2px; }
.ak-agent-icon[data-icon="edit"] > img:last-child { inset: 1.83px 1.82px auto auto; }
.ak-agent-icon[data-icon="loading"] { animation: af-spinner-rotate .9s linear infinite; }
@media (prefers-reduced-motion: reduce) {
  .ak-agent-icon[data-icon="loading"] { animation: none; }
}

.ak-agent-directory-page { container: studio-agent-directory / inline-size; }
.ak-agent-scope { display: flex; align-items: center; flex-wrap: wrap; justify-content: space-between; gap: 4px; margin-bottom: 16px; }
.ak-agent-directory-page .ak-agent-filters { margin: 0; }
.ak-agent-directory-page .ak-agent-filters > button { height: 32px; padding-inline: 16px; border-radius: 6px; font-size: 12px; }
.ak-agent-directory-page .ak-agent-filters > button[aria-pressed="true"] { background: var(--agent-surface); color: var(--agent-body); }
.ak-agent-directory-page .ak-agents-toolbar { margin-block-end: 16px; }
.ak-agent-create { height: 32px; min-width: 80px; padding-inline: 14px; font-size: 12px; }
.studio-menu.ak-agent-create-menu { min-inline-size: 180px; max-inline-size: calc(100vw - 24px); }
.ak-agent-create-menu button { min-block-size: 44px; }
.ak-agent-directory-tools { flex: 0 1 320px; min-width: 0; margin-inline-start: auto; }
.ak-agent-directory-tools .ak-agent-tools { gap: 16px; margin: 0; }
.ak-agent-runtime-link { flex: none; height: 32px; padding-inline: 6px; font-size: 12px; color: var(--agent-caption); }
.ak-agent-directory-info {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 32px;
  margin: 0 0 16px;
  padding: 6px 14px;
  border-radius: 6px;
  background: var(--agent-blue-wash);
  color: var(--agent-body);
  font-size: 12px;
  line-height: 18px;
}
.ak-agent-tools { flex: 0 1 320px; gap: 12px; }
.ak-agent-search-box { position: relative; display: block; flex: 1; min-width: 0; margin: 0; }
.ak-agent-search-box .ak-agent-search { height: 32px; padding-inline: 12px 33px; font-size: 12px; }
.ak-agent-search-box > .ak-agent-icon { position: absolute; inset: 8px 12px auto auto; pointer-events: none; }
.ak-agent-search::-webkit-search-cancel-button { margin-right: 0; }
.ak-agent-tools .ak-agent-refresh { width: 28px; flex: none; padding: 0; }
.ak-agent-directory-tools .ak-agent-refresh { width: 24px; height: 32px; }
.ak-agent-directory-page .ak-agent-directory-scroll, .ak-workbench-table-scroll {
  border: 1px solid var(--agent-outline);
  border-radius: 12px;
  background: var(--agent-panel);
}
.ak-workbench-table-scroll { overscroll-behavior-inline: contain; }
.ak-agent-directory-scroll > .ak-agent-directory { min-width: 700px; }
.ak-agent-directory col:nth-child(1) { width: 21%; }
.ak-agent-directory col:nth-child(2) { width: 21%; }
.ak-agent-directory col:nth-child(3) { width: 14%; }
.ak-agent-directory col:nth-child(4) { width: 22%; }
.ak-agent-directory col:nth-child(5) { width: 22%; }
.ak-agent-directory :is(th, td), .ak-workbench-table-scroll :is(th, td) {
  padding-inline: 12px;
  color: var(--agent-body);
  font-size: 12px;
  line-height: 18px;
}
.ak-agent-directory th, .ak-workbench-table-scroll th {
  padding-block: 8px;
  color: var(--agent-caption);
  background: var(--agent-surface);
}
.ak-agent-column-heading { position: relative; display: flex; align-items: center; gap: 5px; white-space: nowrap; }
th:not(:last-child) > .ak-agent-column-heading::after {
  position: absolute;
  inset: 1px -12px 1px auto;
  width: 1px;
  background: var(--agent-outline);
  content: "";
}
.ak-agent-table-filter { display: inline-grid; position: relative; place-items: center; width: 20px; height: 22px; cursor: pointer; }
.ak-agent-icon[data-icon="status-filter"] > img:last-child { position: absolute; transform: rotate(90deg); }
.ak-agent-table-filter[data-active], .ak-agent-table-filter:focus-within { border-radius: 4px; outline: 1px solid var(--agent-blue); }
.ak-agent-table-filter select { position: absolute; inset: 0; opacity: 0; width: 100%; height: 100%; cursor: pointer; }
.af-btn.ak-agent-table-sort { width: 19px; height: 22px; padding: 0; }
.ak-agent-table-sort[data-ascending="true"] .ak-agent-icon img { filter: drop-shadow(0 -0.5px 0 var(--agent-blue)); }
.ak-agent-table-sort[data-ascending="false"] .ak-agent-icon img { filter: drop-shadow(0 0.5px 0 var(--agent-blue)); }
.ak-agent-directory th { box-sizing: border-box; height: 40px; padding-block: 5px; }
.ak-agent-directory td { box-sizing: border-box; height: 62px; padding-block: 8px; vertical-align: middle; }
.ak-agent-mobile-label { display: none; }
:is(.ak-agent-directory,.ak-workbench-table-scroll) tr:last-child td { border-block-end: 0; }
.ak-workbench-heading > .ak-portraits { border-radius: 25%; }
.ak-agent-name-line { display: flex; align-items: center; gap: 4px; min-width: 0; }
.ak-agent-name { width: auto; min-width: 0; border-radius: 4px; }
.ak-agent-directory .ak-agent-name strong { color: var(--agent-body); font-size: 12px; font-weight: 500; line-height: 18px; }
.ak-agent-byline { margin-top: 0; font: inherit; font-size: 12px; color: var(--agent-caption); }
.ak-agent-name-line > button[aria-label] { opacity: 0; }
tr:is(:hover,:focus-within) .ak-agent-name-line > button[aria-label] { opacity: 1; }
.af-btn.ak-agent-text-action { width: auto; max-width: 100%; min-width: 0; height: auto; min-height: 30px; padding: 2px 6px; color: var(--agent-blue-text); font-size: 12px; line-height: 18px; }
.af-btn.ak-agent-text-action:disabled { color: var(--agent-caption); }
.ak-agent-name-line > .ak-agent-text-action { width: 22px; min-height: 22px; padding: 0; flex: none; }
.ak-agent-row-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 3px 4px; }
.ak-agent-row-status { gap: 4px; }
.ak-agent-row-status > span[data-tone] { align-items: center; gap: 7px; color: var(--agent-body); font-weight: 400; }
.ak-agent-row-status > span > span:first-child { min-width: 26px; font-size: 12px; color: var(--agent-caption); }
.ak-agent-status-dot {
  display: inline-block;
  inline-size: 7px;
  block-size: 7px;
  flex: none;
  border-radius: 50%;
  background: var(--status-dot, var(--agent-neutral-dot));
}
.ak-workbench-status[data-tone="active"] { --status-dot: var(--agent-blue); }
:is(.ak-agent-row-status, .ak-workbench-status)[data-tone="ok"], .ak-agent-row-status [data-tone="ok"] { --status-dot: var(--agent-green-dot); }
:is(.ak-agent-row-status, .ak-workbench-status)[data-tone="warn"], .ak-agent-row-status [data-tone="warn"] { --status-dot: var(--agent-orange-dot); }
:is(.ak-agent-row-status, .ak-workbench-status)[data-tone="danger"], .ak-agent-row-status [data-tone="danger"] { --status-dot: var(--agent-danger-text); }
.ak-agent-directory-pager { margin-block-start: 12px; padding: 0 1px; border: 0; color: var(--agent-body); font-size: 12px; }
.ak-agent-directory-pager > div { gap: 4px; }
.ak-agent-page-option { display: inline-flex; align-items: center; gap: 4px; }
.ak-agent-directory-pager .af-btn { min-width: 24px; height: 24px; padding: 0 4px; }
.ak-agent-directory-pager .af-btn[aria-current="page"] { border-color: var(--agent-blue); background: var(--agent-blue-wash); color: var(--agent-blue-text); }
.ak-agent-page-arrow[data-direction="previous"] .ak-agent-icon { transform: rotate(180deg); }
.ak-agent-directory-pager .ak-agent-page-size, .ak-agent-page-jump .af-input {
  width: auto;
  height: 24px;
  margin: 0;
  border: 1px solid var(--agent-outline);
  background-color: var(--agent-panel);
  font-size: 12px;
}
.ak-agent-page-jump label { display: flex; align-items: center; gap: 6px; margin-inline-start: 6px; }
.ak-agent-page-jump .af-input { width: 45px; padding-inline: 5px; text-align: center; }
.ak-agent-page-jump input::-webkit-inner-spin-button { appearance: none; }
.ak-agent-table-empty { padding-block: 24px; text-align: center !important; color: var(--agent-caption) !important; }

.ak-workbench {
  --workbench-divider: var(--agent-divider);
  --workbench-wash: var(--agent-surface);
  padding-top: var(--studio-page-top-inset, 28px);
}
[data-platform="darwin"] .ak-workbench { padding-top: calc(var(--studio-page-top-inset, 28px) + var(--dsh-frame-top-clearance, 0px)); }
[data-studio-shell-main]:has([data-agent-workspace-view="detail"] .ak-workbench[data-missing-draft]) {
  --studio-page-max-width: 960px;
  --studio-page-inline-padding: clamp(24px, 4vw, 48px);
}
.ak-workbench > .ak-workbench-back {
  position: sticky; z-index: 20; top: 0; align-self: flex-start;
  display: flex; align-items: center; gap: 8px; margin: 0 0 40px; padding: 8px 0;
  color: var(--agent-heading); font-size: var(--studio-page-title-size, 20px); line-height: var(--studio-page-title-line-height, 28px);
  font-weight: 500; overflow-wrap: anywhere;
  background: color-mix(in srgb, var(--agent-canvas) 94%, transparent);
  backdrop-filter: blur(8px);
}
.ak-workbench-back .af-btn { width: 28px; height: 32px; padding: 0; }
.ak-workbench-cloud-icon {
  display: grid; place-items: center; width: 56px; height: 56px; border-radius: 8px;
  border: 1px solid var(--agent-divider); box-sizing: border-box;
}
.ak-workbench[data-missing-draft] > :is(.ak-workbench-heading, .ak-workbench-viewline) { width: min(100%, 800px); margin-inline: auto; }
.ak-workbench:has(.ak-workbench-definition, .ak-release-detail) { max-width: 800px; margin-inline: auto; }
.ak-workbench:has(.ak-release-history, .ak-workbench-version-card, .ak-publication-sections) { max-width: 960px; margin-inline: auto; }
[data-studio-shell-main]:has(.ak-release-detail) {
  --studio-page-max-width: 1200px;
  --studio-page-inline-padding: clamp(24px, 3vw, 40px);
}
[data-studio-shell-main]:has(.ak-release-detail) .ak-workbench:has(.ak-release-detail) { max-width: none; }
.ak-workbench .ak-workbench-heading {
  align-items: center;
  box-sizing: border-box;
  min-height: 102px;
  margin-block-end: 16px;
  padding: 24px;
  border: 1px solid var(--agent-divider);
  border-radius: 12px;
  background: var(--agent-panel);
}
.ak-workbench .ak-workbench-name { gap: 5px 12px; }
.ak-workbench .ak-workbench-name .af-btn { width: 20px; height: 20px; padding: 0; margin-inline-start: -6px; }
.ak-workbench .ak-workbench-name h1 { font-size: 14px; line-height: 20px; }
.ak-workbench .ak-workbench-meta { margin-block-start: 6px; }
.ak-workbench .ak-workbench-id code { font: inherit; }
.ak-workbench-status { display: inline-flex; align-items: center; gap: 6px; min-height: 18px; color: var(--agent-body); font-size: 12px; }
.ak-workbench .ak-workbench-actions .af-btn { height: 32px; padding-inline: 14px; }
.ak-workbench .ak-workbench-chat-action { gap: 0; }
.ak-workbench .ak-workbench-viewline { margin-block-end: 16px; gap: 10px; }
.ak-workbench-viewline > :is(.studio-tabs,.ak-workbench-actions) { margin-block: 0; }
.ak-draft-empty {
  display: flex; align-items: center; justify-content: center; gap: 24px; padding-block: 32px;
  min-height: max(300px, calc(100dvh - 284px)); box-sizing: border-box;
  font-size: 12px; line-height: 18px; color: var(--agent-body);
}
.ak-draft-empty .ak-empty-illustration { flex: none; margin: 0; }
.ak-draft-empty > div:last-child { max-width: 472px; min-width: 0; overflow-wrap: anywhere; }
.ak-draft-empty h2 { margin: 0; font-size: 14px; font-weight: 600; color: var(--agent-heading); }
.ak-draft-empty ul { margin: 10px 0; padding-inline-start: 18px; }
.ak-draft-empty .ak-draft-version { margin: 10px 0 0; color: light-dark(#b05400, #ffba65); }
.ak-draft-empty .ak-cloud-draft-restore { margin-block-start: 16px; }
.ak-draft-empty .af-btn { height: 32px; padding-inline: 16px; }
.ak-workbench > .studio-tabs { padding: 0; margin-block-end: 16px; border: 0; background: transparent; }
.ak-workbench > .studio-tabs > button { min-height: 32px; border-radius: 6px; padding-inline: 16px; font-size: 12px; }
.ak-workbench > .studio-tabs > button[aria-selected="true"] { background: var(--agent-surface); color: var(--agent-body); box-shadow: none; }
.ak-workbench-run { min-width: 0; }
.ak-workbench-run > .studio-chips > button {
  height: 24px;
  padding-inline: 8px;
  border-radius: 6px;
  color: light-dark(#868a9c, var(--agent-caption));
  font-size: 12px;
  line-height: 18px;
}
.ak-workbench-run > .studio-chips > button:hover { background: var(--agent-hover); }
.ak-workbench-run > .studio-chips > button[aria-current="page"] { color: var(--agent-heading); }
.ak-workbench-definition, .ak-workbench-sections, .ak-release-detail { display: grid; grid-template-columns: minmax(0,1fr); gap: 16px; }
.ak-workbench-definition, .ak-release-detail { min-width: 0; font-size: 12px; line-height: 18px; color: var(--agent-body); }
.ak-workbench :is(.ak-workbench-definition,.ak-release-detail) > .af-section, .ak-release-pipeline, .ak-workbench .ak-release-history {
  min-width: 0;
  padding: 24px;
  border: 1px solid var(--agent-divider);
  border-radius: 12px;
  background: var(--agent-panel);
}
:is(.ak-workbench-definition,.ak-release-detail) > .af-section > .af-section-head, .ak-release-history > .af-section-head { margin-block-end: 16px; flex-wrap: wrap; }
:is(.ak-workbench-definition,.ak-release-detail,.ak-release-history) .af-section-title, .ak-release-toolbar h3 {
  margin: 0; font-size: 14px; line-height: 20px; font-weight: 500; color: var(--agent-heading);
}
.ak-workbench-fields { margin: 0; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 40px; }
.ak-workbench-fields > div { display: flex; align-items: baseline; gap: 16px; min-height: 24px; padding-block: 3px; box-sizing: border-box; }
.ak-workbench-fields dt { color: var(--agent-caption); flex: none; }
.ak-workbench-fields dd { min-width: 0; margin: 0; overflow-wrap: anywhere; white-space: pre-wrap; }
.ak-release-detail .ak-workbench-fields { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px 48px; }
.ak-workbench-model-label { display: inline-flex; max-width: 100%; align-items: center; gap: 6px; }
.ak-workbench-definition .ak-workbench-resource-grid { grid-template-columns: minmax(0, 1fr); gap: 24px; }
.ak-workbench-definition .ak-workbench-resource-grid > div { border: 0; padding: 0; }
.ak-workbench-definition .ak-workbench-resource-grid h4 { font-size: 12px; line-height: 18px; margin-bottom: 12px; }
.ak-expandable-text { min-width: 0; font-size: 12px; line-height: 18px; color: var(--agent-body); }
.ak-expandable-body { white-space: pre-wrap; overflow-wrap: anywhere; }
.ak-expandable-body:not([data-expanded="true"]) { overflow: hidden; max-height: 2lh; }
.ak-expandable-text > button {
  min-height: 18px; margin-block-start: 8px; padding: 0; gap: 10px; font: inherit; color: var(--agent-blue-text);
}
.ak-expandable-text > button::after {
  content: ""; width: 6px; height: 6px; border: solid currentColor; border-width: 0 1px 1px 0; transform: translateY(-2px) rotate(45deg);
}
.ak-expandable-text > button[aria-expanded="true"]::after { transform: translateY(2px) rotate(225deg); }
.ak-workbench-card .studio-tbl th { background: var(--agent-surface); }

.ak-workbench :is(.ak-publication-flow-card,.ak-publication-records) { padding: 24px; border-radius: 12px; }
:is(.ak-publication-flow-card,.ak-publication-records) > .af-section-head { border: 0; padding: 0; margin-bottom: 16px; flex-wrap: wrap; }
.ak-publication-records .af-section-side { flex: 1 1 270px; min-width: 0; }
.ak-publication-records .ak-workbench-table-scroll table { min-width: 668px; }
.ak-publication-records :is(th,td) { padding-inline: 9px; vertical-align: middle; }
.ak-publication-records .ak-publication-id { justify-content: flex-start; white-space: normal; overflow-wrap: anywhere; text-align: left; }
.ak-publication-flow-card .ak-publication-flow { padding: 0; }
/* 发布状态与动作按钮同行对齐：状态文本、查看部署/核对结果按钮共享一行，
   窄窗或长文本时按钮整组换行，不再各自散落。 */
.ak-publication-header { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 10px; }
.ak-publication-header > strong { font-size: 12px; color: var(--agent-caption); }
.ak-publication-header > .af-btn { flex: none; }
.ak-publication-steps > li { grid-template-columns: 32px minmax(0, 1fr); gap: 4px 12px; padding: 0 8px 0 0; text-align: start; justify-items: start; }
.ak-publication-steps > li:not(:last-child)::after { top: 15px; left: 83%; right: 3%; }
.ak-publication-steps .ak-publication-node { grid-row: span 2; width: 32px; height: 32px; font-size: 16px; border: 1px solid var(--agent-outline); background: var(--agent-panel); }
.ak-publication-steps > li:is([data-progress="running"],[data-progress="done"]) { --step-color: var(--agent-blue-text); }
.ak-publication-steps > li:is([data-progress="running"],[data-progress="done"]) .ak-publication-node { border-color: var(--agent-blue); }
.ak-publication-steps > li[data-progress="running"] .ak-publication-node { background: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-label-primary-foreground); }
.ak-publication-steps > li[data-progress="waiting"] strong { color: var(--agent-caption); }
.ak-publication-steps .af-progress { width: min(100%, 80px); margin-top: 3px; }

/* Agent Kit Button (24:40). Keep icon controls and pagination at their own sizes. */
:is(.ak-observe, .ak-observed-session, .ak-local-eval-form, .ak-local-eval-detail, .ak-observe-drawer-layout, .ak-span-dialog) {
  --studio-button-radius: 6px;
  --dsw-alias-button-primary-fill: var(--agent-blue);
  --dsw-alias-button-primary-hover: light-dark(#7596ff, #9cbdff);
  --observe-primary: var(--agent-blue);
  --observe-primary-ink: var(--agent-blue-text);
  --observe-ink: var(--agent-heading);
  --observe-secondary: var(--agent-body);
  --observe-muted: var(--agent-caption);
  --observe-line: var(--agent-divider);
  --observe-page: var(--agent-surface);
  --observe-surface: var(--agent-panel);
  --observe-selection: var(--agent-blue-wash);
  --observe-selection-border: var(--agent-outline);
}
:is(.ak-observe, .ak-observed-session, .ak-local-eval-form, .ak-local-eval-detail, .ak-observe-drawer-layout, .ak-span-dialog) .af-btn:is([data-variant="primary"], [data-variant="outline"]) {
  height: 32px;
  padding-inline: 16px;
  font-size: 12px;
  line-height: 18px;
  &[data-size="sm"] { height: 24px; padding-inline: 8px; }
  &[data-variant="primary"]:enabled:active { background: var(--agent-blue-text); }
  &[data-variant="primary"]:disabled { background: light-dark(#c2d8ff, #354679); color: light-dark(#fff, #c2c2ca); opacity: 1; }
  &[data-variant="outline"] {
    border: 1px solid var(--agent-outline);
    color: var(--agent-body);
    background: var(--agent-panel);
    &:enabled:is(:hover, :active) { border-color: var(--agent-blue); color: var(--agent-blue); background: var(--agent-panel); }
    &:enabled:active { background: var(--agent-blue-wash); }
    &:disabled { color: light-dark(#c2c2ca, #868a9c); background: var(--agent-divider); }
  }
}
.ak-observe .ak-agent-text-action:enabled { color: var(--agent-blue); }
.ak-observe .ak-agent-text-action:enabled:hover { color: var(--dsw-alias-button-primary-hover); }

.ak-observe-workbench { gap: 16px; }
.ak-observe-workbench .ak-observe-metrics { gap: 16px; }
.ak-observe-workbench .ak-observe-metrics article { display: grid; align-content: center; gap: 8px; box-sizing: border-box; min-height: 114px; line-height: 18px; padding: 16px 8px; text-align: center; border-color: var(--agent-outline); border-radius: 6px; }
.ak-observe-workbench .ak-observe-metrics strong { margin: 0; font-size: 24px; line-height: 30px; }
.ak-observe-workbench > .ak-observe-table { padding: 24px; border-color: var(--agent-divider); border-radius: 12px; }
.ak-observe-workbench .ak-observe-workbench-toolbar { display: flex; align-items: center; flex-wrap: wrap; gap: 10px 16px; margin-bottom: 16px; }
.ak-observe-workbench .ak-observe-table .ak-agent-text-action { border: 0; background: transparent; padding-inline: 0; }
.ak-observe-workbench .ak-observe-table [data-studio-pager] { margin-top: 16px !important; }
.ak-observe-workbench .ak-observe-table .studio-tbl { min-width: 400px; }
.ak-observe-workbench .ak-segmented { gap: 2px; margin-bottom: 16px; padding: 2px; border-radius: 6px; background: var(--agent-surface); }
.ak-observe-workbench .ak-segmented > button[aria-current="page"] { color: var(--agent-blue-text); background: var(--agent-panel); }
.ak-observe-workbench .ak-segmented > button { height: 28px; padding-inline: 16px; border-radius: 5px !important; font-size: 12px; }
.ak-observe-workbench-toolbar .ak-segmented { margin-bottom: 0; }
.ak-local-evaluation .ak-workbench-table-scroll { overflow-x: auto; }
.ak-local-evaluation .ak-observe-table table[aria-label="运行记录"] { min-width: 650px; table-layout: fixed; width: 100%; }
.ak-local-evaluation .ak-observe-table th { height: 40px; box-sizing: border-box; }
.ak-local-evaluation .ak-observe-table td { height: 58px; overflow-wrap: anywhere; box-sizing: border-box; }
.ak-local-evaluation .ak-agent-text-action { display: inline-block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ak-local-evaluation .ak-observe-notice { margin-top: 12px; }
.ak-local-eval-form { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; container-type: inline-size; }
.ak-local-eval-form :is(.af-field, .af-note, .af-fieldset) { min-width: 0; margin: 0; overflow-wrap: anywhere; }
.ak-local-eval-form .af-select { max-width: 100%; }
.ak-local-eval-import { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: end; gap: 12px; }
.ak-local-eval-form-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 2fr); align-items: end; gap: 16px; }
.ak-local-eval-form-row .af-switch { min-height: 32px; justify-self: start; }
.ak-local-eval-form .af-fieldset { padding-inline: 12px; }
.ak-local-eval-form .af-choices { grid-template-columns: repeat(4, minmax(0, 1fr)); margin-top: 8px; }
.ak-local-eval-form .af-footer-actions { justify-content: flex-end; }
@container (max-width: 580px) {
  .ak-local-eval-form .af-choices { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@container (max-width: 460px) {
  .ak-local-eval-form-row { grid-template-columns: minmax(0, 1fr); }
}
@container (max-width: 295px) {
  .ak-local-eval-import, .ak-local-eval-form .af-choices { grid-template-columns: minmax(0, 1fr); }
}


[data-studio-agent-form].ak-agent-form-workbench {
  padding-block-start: calc(var(--studio-page-top-inset, 28px) + var(--dsh-frame-top-clearance, 0px));
}
.ak-agent-form-back {
  position: sticky; z-index: 20; top: 0; align-self: flex-start;
  margin: 0 0 24px; padding: 8px 0;
  background: color-mix(in srgb, var(--agent-canvas) 94%, transparent);
  backdrop-filter: blur(8px);
}
.ak-agent-form-back .af-btn { font-size: 15px; font-weight: 500; padding-inline: 0 8px; }
[data-studio-agent-form].ak-agent-form-workbench .af-section {
  padding: 24px;
  margin-bottom: 16px;
  border: 1px solid var(--agent-divider);
  border-radius: 12px;
  background: var(--agent-panel);
}
.ak-agent-form-workbench .af-section-head { margin-bottom: 20px; }
.ak-agent-form-workbench .af-field-label { font-size: 12px; font-weight: 400; }
.ak-agent-form-workbench .af-field { margin-block-end: 14px; }
.ak-agent-form-workbench :is(.af-input,.af-select,.af-textarea) { font-size: 12px; }
.ak-agent-form-workbench :is(.af-input,.af-select) { height: 32px; }
.ak-agent-form-workbench .af-textarea { height: 64px; min-height: 64px; line-height: 18px; }
.ak-agent-form-workbench .af-field[data-required] .af-field-label::before { content: "*"; color: var(--agent-danger-text); }
.ak-agent-form-description { width: calc(50% - 8px); }
.ak-agent-form-count { display: block; text-align: end; font-size: 11px; color: var(--agent-caption); }
.ak-agent-form-workbench .af-runtime-options { grid-template-columns: repeat(auto-fit,minmax(min(100%,140px),1fr)); gap: 8px; }
.ak-agent-form-workbench .af-btn.af-runtime-option { min-height: 62px; border-radius: 6px; }
.ak-agent-form-workbench .af-btn.af-runtime-option[aria-checked="true"] {
  border-color: var(--agent-blue); background: var(--agent-blue-wash); color: var(--agent-blue-text);
}
.ak-agent-form-workbench .af-runtime-option small { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ak-agent-form-workbench .af-runtime-option[aria-checked="true"] small { color: var(--agent-caption); }
.ak-agent-form-workbench .af-config-panel { padding: 0; border: 0; background: transparent; }
.ak-agent-field-head, .ak-agent-field-actions, .ak-agent-model-credentials {
  display: flex; align-items: center; gap: 6px; min-width: 0; flex-wrap: wrap;
}
.ak-agent-field-head { justify-content: space-between; min-height: 28px; }
.ak-agent-field-head .af-field-label { margin: 0; }
.ak-agent-field-actions .af-btn { min-height: 24px; padding: 0 4px; }
.ak-agent-model-credentials { justify-content: flex-end; }
.ak-agent-model-credentials > span { color: var(--agent-caption); font-size: 12px; }
.ak-agent-resource-entry .af-select { width: 100%; min-width: 0; }
.ak-agent-model-picker { position: relative; }
.ak-agent-model-picker > .ak-agent-icon { position: absolute; inset: 8px auto auto 10px; pointer-events: none; }
.ak-agent-model-picker:has(.ak-agent-icon) > .af-select { padding-inline-start: 32px; }
.ak-agent-resource-heading { font-size: 13px; margin-top: 0; }
[data-studio-agent-form].ak-agent-form-workbench .af-section.ak-platform-resource-picker { padding: 16px 0 0; margin: 10px 0 0; border: 0; border-top: 1px solid var(--agent-divider); border-radius: 0; }
.ak-agent-form-advanced > summary { color: var(--agent-blue-text); gap: 8px; }
.ak-agent-form-advanced > summary > span { color: var(--agent-caption); }
.ak-agent-form-workbench .af-footer { justify-content: flex-start; margin: 16px 0 0; padding-block: 12px; bottom: 0; }
.ak-agent-form-workbench .af-note { white-space: normal; }

@container studio-agent-workbench (max-width: 600px) {
  .ak-draft-empty { flex-direction: column; gap: 10px; padding: 20px 12px; min-height: 0; }
  .ak-workbench .ak-workbench-title { flex-basis: 50%; }
  .ak-workbench :is(.ak-workbench-heading,.ak-workbench-definition > .af-section,.ak-release-detail > .af-section,.ak-release-pipeline,.ak-release-history,.ak-publication-flow-card,.ak-publication-records) { padding: 16px; }
  .ak-workbench-fields { grid-template-columns: minmax(0, 1fr); }
  .ak-workbench-fields > div { gap: 10px; }
  .ak-workbench .ak-publication-steps > li:not(:last-child)::after { display: none; }
  .ak-observe-workbench > .ak-observe-table { padding: 16px; }
  .ak-observe-workbench .ak-observe-metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
}
@container studio-agent-workbench (440px < width <= 600px) {
  .ak-workbench .ak-publication-steps { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
}
@container studio-agent-workbench (max-width: 440px) {
  .ak-workbench .ak-workbench-viewline { flex-direction: column; align-items: stretch; }
  .ak-workbench-viewline .ak-workbench-actions { flex: 1 0 100%; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .ak-workbench-viewline .ak-workbench-actions .af-btn { min-height: 40px; padding-inline: 8px; }
  .ak-workbench-viewline .ak-workbench-actions .af-btn[data-variant="primary"] { grid-column: 1 / -1; }
  .ak-workbench-viewline .ak-workbench-target { flex: 1 0 100%; max-width: 100%; order: 1; }
  .ak-workbench > .studio-tabs > button { min-height: 36px; padding-inline: 10px; }
  .ak-workbench-run > .studio-chips > button { height: 36px; }
  .ak-observe-workbench-toolbar .ak-agent-tools { flex: 1 1 100%; }
  .ak-observe-workbench .ak-observe-metrics strong { font-size: 22px; }
  .ak-workbench .ak-publication-records .af-section-side { flex-basis: 100%; }
  .ak-workbench .ak-publication-records .ak-agent-tools { width: 100%; }
}
@container studio-agent-form (max-width: 720px) {
  .ak-agent-form-description { width: 100%; }
}
@container studio-agent-form (max-width: 440px) {
  [data-studio-agent-form].ak-agent-form-workbench .af-section { padding: 16px; }
  .ak-agent-form-workbench .af-step { overflow-wrap: anywhere; }
  .ak-agent-form-workbench .af-runtime-options { grid-template-columns: minmax(0, 1fr); }
  .ak-agent-form-workbench .af-footer { gap: 8px; }
  .ak-agent-form-workbench .af-footer .af-btn { min-height: 40px; }
}
@container studio-agent-directory (max-width: 704px) {
  .ak-agent-directory-scroll > .ak-agent-directory { display: block; min-width: 0; }
  .ak-agent-directory :is(thead, tbody) { display: block; }
  .ak-agent-directory colgroup { display: none; }
  .ak-agent-directory thead tr { display: flex; flex-wrap: wrap; border-bottom: 1px solid var(--agent-outline); background: var(--agent-surface); }
  .ak-agent-directory th { display: block; padding-block: 3px; border: 0; }
  .ak-agent-directory th:is(:first-child, :nth-child(3), :last-child) { position: absolute; clip-path: inset(50%); inline-size: 1px; block-size: 1px; padding: 0; overflow: hidden; }
  .ak-agent-directory th .ak-agent-column-heading::after { display: none; }
  .ak-agent-directory tbody tr { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 7px 12px; padding: 14px 12px 8px; }
  .ak-agent-directory tbody tr:not(:last-child) { border-bottom: 1px solid var(--agent-outline); }
  .ak-agent-directory td { display: block; height: auto; padding: 0; border: 0; overflow-wrap: anywhere; }
  .ak-agent-directory td:is(:first-child, :nth-child(2), :last-child) { grid-column: 1 / -1; }
  .ak-agent-mobile-label { display: block; color: var(--agent-caption); }
  .ak-agent-directory .ak-agent-row-status { display: flex; flex-wrap: wrap; gap: 4px 16px; }
  .ak-agent-directory .ak-agent-name strong, .ak-agent-directory .ak-agent-byline { overflow: visible; white-space: normal; overflow-wrap: anywhere; }
  .ak-agent-directory .ak-agent-name-line > button[aria-label] { opacity: 1; }
  .ak-agent-directory .ak-agent-name-line > .ak-agent-text-action { width: 27px; min-height: 34px; }
  .ak-agent-directory .ak-agent-row-actions .ak-agent-text-action { min-height: 36px; padding-inline: 8px; }
}
@media (max-width: 520px) {
  [data-studio-page="agents"] > [data-studio-shell-main] { padding-inline: max(12px, env(safe-area-inset-left), env(safe-area-inset-right)) !important; }
  .ak-agent-directory-tools { flex: 1 1 212px; }
  .ak-agent-directory-page .ak-agent-filters > button { padding-inline: 11px; }
  .ak-agent-directory-page .ak-agent-directory-pager .af-btn,
  .ak-workbench .ak-agent-directory-pager .af-btn { min-width: 30px; min-height: 34px; }
}
@media (max-width: 520px), (pointer: coarse) {
  .ak-agent-create, .ak-agent-runtime-link, .ak-agent-directory-tools .ak-agent-refresh,
  .ak-agent-directory-tools .ak-agent-search-box .ak-agent-search { height: 44px; }
  .ak-agent-directory-tools .ak-agent-search-box > .ak-agent-icon { inset-block-start: 14px; }
  .ak-agent-directory-tools .ak-agent-refresh { width: 44px; }
}
@media (pointer: coarse) {
  .ak-agent-directory .ak-agent-name-line > .ak-agent-text-action,
  .ak-agent-directory .ak-agent-row-actions .ak-agent-text-action { min-width: 44px; min-height: 44px; }
  :is(.ak-agent-form-workbench, .ak-agent-directory-page, .ak-workbench) :is(input:not([type="checkbox"]):not([type="radio"]), textarea, select:not(.ak-agent-table-filter select)),
  .ak-agent-directory-tools .ak-agent-search-box .ak-agent-search { font-size: 16px; }
  .ak-agent-directory .ak-agent-name-line > button[aria-label], .studio-automation-surface .studio-hover-action { opacity: 1; }
}

.ak-agent-rename { display: flex; min-width: 0; align-items: center; flex-wrap: wrap; gap: 4px; }
.ak-agent-rename input { min-width: 8ch; flex: 1 1 10ch; }
.af-btn.ak-agent-filter-trigger { min-width: 28px; min-height: 28px; padding: 0; }
.ak-agent-filter-trigger[data-active="true"] { background: var(--agent-blue-wash); }
.ak-agent-filter-options { display: grid; gap: 2px; min-width: 184px; padding: 8px; }
.ak-agent-filter-options > label { display: flex; align-items: center; gap: 8px; min-height: 32px; padding-inline: 10px; cursor: pointer; border-radius: 6px; font-size: 13px; }
.ak-agent-filter-options > label:hover { background: var(--agent-hover); }
.ak-agent-filter-options > label:has(input:checked) { color: var(--agent-blue-text); background: var(--agent-blue-wash); }
.ak-agent-filter-options > label input { margin: 0; accent-color: var(--agent-blue); }
.ak-agent-filter-options > .ak-workbench-row { justify-content: flex-end; margin-top: 6px; padding-top: 8px; border-top: 1px solid var(--agent-divider); }
.ak-breadcrumb { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; color: var(--dsw-alias-label-secondary); font-size: 12px; }
.ak-breadcrumb button { padding: 4px 0; border: 0; background: transparent; color: inherit; font: inherit; cursor: pointer; }
.ak-breadcrumb button:hover, .ak-breadcrumb button:focus-visible { text-decoration: underline; }
.ak-breadcrumb [aria-current] { overflow-wrap: anywhere; color: var(--dsw-alias-label-primary); }
@media (pointer: coarse) {
  .ak-breadcrumb button, .ak-expandable-text > button, .ak-agent-filter-options > label { min-height: 44px; }
}
.ak-release-history > .af-section-head > .af-section-side { min-width: 0; max-width: 100%; flex: 0 1 512px; }
.ak-release-filters { width: 100%; }
.ak-release-filters .ak-agent-search-box { flex: 1 1 236px; }
.ak-release-filters .ak-agent-search-box .ak-agent-search { width: 100%; }
.ak-release-identity { display: flex; align-items: center; gap: 4px; min-width: 108px; }
.ak-release-identity .af-btn[title="复制发布 ID"] { padding: 2px; flex: none; }
.ak-release-history .ak-release-identity .ak-publication-id { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: clamp(90px, 11vw, 160px); }
.ak-workbench-version-table .af-btn:is(.ak-publication-id,.ak-release-version-id) { color: var(--agent-blue-text); }
.ak-release-origin, .ak-release-live { display: inline-block; padding: 1px 6px; border-radius: 4px; font-size: 12px; white-space: nowrap; }
.ak-release-origin[data-source="studio"] { color: light-dark(#6941b8, #c8adff); background: light-dark(#f4efff, #392d53); }
.ak-release-origin[data-source="console"], .ak-release-live { color: var(--agent-blue-text); background: light-dark(#edf3ff, #233452); }
.ak-release-live { margin-inline-start: 6px; }
.ak-release-history .ak-workbench-version-table table { min-width: 680px; }
.ak-release-history .ak-workbench-version-table table[aria-label="云端发布记录"] { min-width: 780px; }
.ak-workbench-version-card .ak-workbench-version-table table { min-width: 620px; }
:is(.ak-release-history,.ak-workbench-version-card) .ak-workbench-version-table :is(th,td) { padding-inline: 10px; vertical-align: middle; }
.ak-workbench-version-table :is(.ak-release-version-id,.ak-publication-id) { display: inline-flex; justify-content: flex-start; text-align: start; white-space: normal; overflow-wrap: anywhere; min-width: 0; max-width: 160px; height: auto; padding: 4px 0; }
.ak-workbench-version-table .ak-release-version-id { flex-direction: column; align-items: flex-start; gap: 2px; }
.ak-workbench-version-table .ak-release-version-id small { font-size: 12px; }
.ak-version-steps > summary { cursor: pointer; color: var(--workbench-muted); padding: 10px 0; }
.ak-version-steps > summary:hover { color: var(--dsw-alias-label-primary); }
.ak-release-heading { gap: 8px 12px; }
.ak-release-detail .ak-release-warning { margin: 0; padding: 8px 14px; border-radius: 6px; background: var(--dsw-alias-state-warn-tertiary); }
.ak-release-heading .ak-breadcrumb { gap: 12px; color: var(--agent-caption); font-size: 14px; line-height: 20px; }
.ak-release-heading .ak-breadcrumb [aria-current] { font-size: 16px; font-weight: 500; color: var(--agent-body); }
.ak-release-detail .af-section-side { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 12px; }
.ak-workbench-version-table.ak-workbench-table-scroll td { vertical-align: middle; overflow-wrap: anywhere; }
.ak-workbench-version-table.ak-workbench-table-scroll :is(th,.ak-workbench-status,button:not(.ak-release-version-id,.ak-publication-id)) { white-space: nowrap; }
.ak-release-detail .ak-workbench-version-table td:first-child { min-width: 105px; max-width: 160px; }
.ak-release-traffic { display: inline-flex; align-items: center; gap: 8px; }
.ak-release-traffic progress { width: 80px; height: 6px; border: 0; border-radius: 4px; overflow: hidden; accent-color: var(--agent-blue); }
.ak-release-traffic progress::-webkit-progress-bar { background: var(--agent-divider); }
.ak-release-traffic progress::-webkit-progress-value { background: var(--agent-blue); border-radius: 4px; }
.ak-release-toolbar { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
.ak-release-toolbar .af-btn { height: 32px; border-radius: 6px; }
.ak-release-track { display: flex; margin: 22px 0 0; padding: 0; list-style: none; }
.ak-release-track > li { flex: 1; position: relative; min-width: 0; }
.ak-release-track > li:not(:last-child)::after {
  content: ""; position: absolute; z-index: 1; top: 16px; inset-inline-start: 100%; transform: translateX(-50%);
  width: min(32px, 18%); height: 2px; background: var(--agent-outline); pointer-events: none;
}
.ak-release-track > li:is([data-status="succeeded"],[data-status="success"],[data-status="built"],[data-status="rolled"])::after { background: var(--agent-green-dot); }
.ak-release-stage { display: grid; width: 100%; align-items: center; grid-template-columns: 32px minmax(0, 1fr); text-align: start; gap: 4px 10px; padding: 0 8px 8px 0;
  border: 0; border-radius: 8px; background: transparent; font: inherit; color: var(--agent-body); cursor: pointer; overflow-wrap: anywhere; }
div.ak-release-stage { cursor: default; }
button.ak-release-stage:hover { background: var(--agent-hover); }
.ak-release-stage:focus-visible { outline: 2px solid var(--agent-blue); }
.ak-release-stage strong { font-weight: 500; }
.ak-release-caption { color: var(--agent-caption); line-height: 18px; }
.ak-release-marker, .ak-release-marker:empty::after { corner-shape: round; }
.ak-release-marker { grid-row: span 2; display: grid; place-items: center; width: 32px; height: 32px; border: 1px solid var(--agent-outline); border-radius: 50%;
  font-size: 13px; line-height: 1; color: var(--agent-caption); background: var(--agent-surface); }
.ak-release-pipeline :is([data-status="succeeded"],[data-status="success"],[data-status="built"],[data-status="rolled"]) { --stage-color: var(--agent-success-text); }
.ak-release-pipeline [data-status="failed"] { --stage-color: var(--agent-danger-text); }
.ak-release-pipeline :is([data-status="running"],[data-status="publishing"],[data-status="rolling"]) { --stage-color: var(--agent-blue-text); }
.ak-release-pipeline [data-status] :is(.ak-release-stage strong, .ak-release-marker), .ak-release-pipeline .ak-workbench-row [data-status] {
  color: var(--stage-color, var(--agent-body));
}
.ak-release-pipeline .ak-release-marker { background: var(--agent-panel); }
.ak-release-pipeline:not([data-timeline]) :is([data-status="succeeded"],[data-status="success"],[data-status="built"],[data-status="rolled"]) .ak-release-marker { color: var(--agent-blue-text); border-color: var(--agent-blue); }
.ak-release-pipeline:not([data-timeline]) :is([data-status="running"],[data-status="publishing"],[data-status="rolling"]) .ak-release-marker { background: var(--agent-blue); color: var(--dsw-alias-label-primary-foreground); }
.ak-release-pipeline:not([data-timeline]) .ak-release-track > li:not(:last-child)::after { inset-inline-start: 83%; transform: none; width: 14%; }
.ak-release-track :is([data-status="running"],[data-status="publishing"],[data-status="rolling"],[data-status="failed"]) .ak-release-caption { color: var(--stage-color); }
.ak-release-marker:empty::after { content: ""; width: 11px; height: 11px; border-radius: 50%; border: 2px solid color-mix(in srgb, var(--agent-blue) 25%, transparent);
  border-block-start-color: var(--agent-blue); animation: af-spinner-rotate .9s linear infinite; }
@media (prefers-reduced-motion: reduce) { .ak-release-marker:empty::after { animation: none; } }
.ak-release-stage-detail { margin-top: 12px; padding: 16px; border: 1px solid var(--agent-divider); border-radius: 8px; color: var(--agent-caption); overflow-wrap: anywhere; }
.ak-release-stage-detail strong { color: var(--agent-heading); }
.ak-release-pipeline .ak-workbench-facts { margin: 4px 0 0; grid-template-columns: minmax(0,1fr); gap: 8px; }
.ak-release-pipeline .ak-workbench-facts > div { display: grid; grid-template-columns: 48px minmax(0,1fr); gap: 16px; }
.ak-release-pipeline .ak-workbench-facts dt { color: var(--agent-caption); }
.ak-release-pipeline .ak-workbench-facts dd { color: var(--agent-body); font: inherit; }
.ak-release-pipeline .ak-workbench-facts:empty { display: none; }
.ak-release-steps { padding-inline-start: 0; margin: 0; list-style: none; }
.ak-release-steps > li + li, .ak-workbench-facts + .ak-release-steps > li:first-child { margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--agent-divider); }
.ak-release-steps .af-btn { margin-inline-start: auto; }
.ak-release-pipeline[data-timeline] .ak-release-track { flex-direction: row; gap: 0; margin-top: 22px; }
.ak-release-pipeline[data-timeline] .ak-release-track > li { padding-inline-start: 0; }
.ak-release-pipeline[data-timeline] .ak-release-track > li:not(:last-child)::after {
  inset: 20px auto auto 100%; width: min(32px, 18%); height: 2px; transform: translateX(-50%);
}
.ak-release-pipeline[data-timeline] .ak-release-stage {
  min-height: 0; width: 100%; max-width: 100%; flex-direction: column; align-items: center; text-align: center; gap: 6px; padding: 4px 6px 8px;
}
.ak-release-pipeline[data-timeline] .ak-release-stage[aria-expanded]::after {
  content: ""; width: 6px; height: 6px; border: solid var(--agent-caption); border-width: 0 1px 1px 0; transform: translateY(-2px) rotate(45deg);
}
.ak-release-pipeline[data-timeline] .ak-release-stage[aria-expanded="true"]::after { transform: translateY(2px) rotate(225deg); }
.ak-release-pipeline[data-timeline] .ak-release-stage strong { color: var(--agent-heading); font-size: 14px; line-height: 20px; }
.ak-release-pipeline[data-timeline] .ak-release-marker {
  position: static; box-sizing: border-box; width: 32px; height: 32px; border: 1px solid var(--agent-outline);
  background: var(--agent-panel); font-size: 16px;
}
.ak-release-pipeline[data-timeline] li:is([data-status="success"],[data-status="succeeded"],[data-status="built"],[data-status="rolled"]) {
  --stage-color: var(--agent-success-text);
}
.ak-release-pipeline[data-timeline] .ak-release-track > li[data-status]::after { background: var(--stage-color, var(--agent-outline)); }
.ak-release-pipeline[data-timeline] li .ak-release-marker { border-color: var(--stage-color, var(--agent-outline)); }
@container studio-agent-workbench (max-width: 550px) {
  .ak-release-pipeline:not([data-timeline]) .ak-release-track { flex-direction: column; gap: 12px; margin-top: 12px; }
  .ak-release-pipeline:not([data-timeline]) .ak-release-track > li:not(:last-child)::after { width: 2px; height: 12px; inset-inline-start: 16px; top: 100%; }
  .ak-release-pipeline:not([data-timeline]) .ak-release-stage { gap: 2px 10px; padding-block: 5px; }
  .ak-release-marker { grid-row: span 2; }
  .ak-release-pipeline[data-timeline] .ak-release-track { flex-direction: column; gap: 12px; margin-top: 12px; }
  .ak-release-pipeline[data-timeline] .ak-release-track > li { padding-inline-start: 40px; }
  .ak-release-pipeline[data-timeline] .ak-release-track > li:not(:last-child)::after {
    inset: 40px auto 0 15px; width: 2px; height: auto; transform: none;
  }
  .ak-release-pipeline[data-timeline] .ak-release-stage { width: auto; max-width: 100%; flex-flow: row wrap; align-items: center; text-align: start; gap: 4px 12px; padding: 0; }
  .ak-release-pipeline[data-timeline] .ak-release-marker { position: absolute; inset: 0 auto auto -40px; }
  .ak-release-pipeline .ak-workbench-facts > div { gap: 8px; }
  .ak-release-stage-detail { padding: 10px; }
}
.ak-release-diff pre, .ak-release-steps pre { max-height: 280px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; }

/* Design review alignment. Keep controls on the same 24px rhythm as Figma. */
.ak-agent-form-workbench .af-section-title { font-size: 16px; line-height: 24px; }
.ak-agent-form-workbench .af-section-head { margin-bottom: 24px; }
.ak-agent-form-workbench :is(.af-input,.af-textarea,.af-select) { border-width: 1px; }
.ak-agent-form-workbench :is(.af-input,.af-textarea,.af-select):disabled {
  border-width: 1px;
  color: var(--agent-caption);
  background: var(--agent-surface);
  opacity: 1;
}
.ak-agent-form-workbench .af-runtime-option:disabled { color: var(--agent-caption); opacity: 1; }
.ak-agent-form-workbench .af-field[data-required] .af-field-label::before { color: var(--agent-danger-text); }
.ak-agent-form-workbench .af-footer { box-shadow: 0 -8px 16px color-mix(in srgb, var(--agent-canvas) 86%, transparent); }

.ak-agent-hub-navigation .studio-tabs,
.ak-agent-directory-page .ak-agent-filters,
.ak-workbench-viewline .studio-tabs { gap: 0; }
.ak-agent-hub-navigation .studio-tabs > button,
.ak-agent-directory-page .ak-agent-filters > button,
.ak-workbench-viewline .studio-tabs > button { border-radius: 6px; }
.ak-agent-hub-navigation .studio-tabs > button:hover,
.ak-agent-directory-page .ak-agent-filters > button:hover { background: var(--agent-hover); }
.ak-agent-create:not(:disabled):hover { background: var(--agent-blue-wash); color: var(--agent-blue-text); }
.ak-personal-menu:hover { background: var(--agent-hover); }
.ak-agent-row-name { position: relative; }
.ak-agent-rename {
  position: absolute;
  z-index: 3;
  inset: -10px auto auto -12px;
  width: min(360px, calc(100vw - 48px));
  box-sizing: border-box;
  padding: 12px;
  border: 1px solid var(--agent-outline);
  border-radius: 12px;
  background: var(--agent-panel);
  box-shadow: 0 12px 30px rgb(0 0 0 / .16);
}
.ak-agent-rename .af-input { flex: 1 1 100%; min-width: 0; }
.ak-agent-rename .af-btn { flex: none; }

.ak-workbench-refresh,
.ak-agent-refresh,
.ak-schedule-refresh,
.remote-list-refresh,
.ak-agent-field-actions .af-btn {
  width: 32px; min-width: 32px; height: 32px; min-height: 32px; padding: 0; border-radius: 6px;
  display: inline-grid; place-items: center;
}
.ak-workbench-refresh:not(:disabled):hover,
.ak-agent-refresh:not(:disabled):hover,
.ak-schedule-refresh:not(:disabled):hover,
.remote-list-refresh:not(:disabled):hover,
.ak-agent-field-actions .af-btn:not(:disabled):hover { background: var(--agent-hover); }
.ak-agent-refresh:focus-visible,
.ak-workbench-refresh:focus-visible,
.ak-schedule-refresh:focus-visible,
.remote-list-refresh:focus-visible { outline: 2px solid var(--agent-blue); outline-offset: 1px; }
.ak-agent-directory-page :is(.af-input, .af-select, .af-textarea):focus,
.ak-workbench :is(.af-input, .af-select, .af-textarea):focus,
.ak-agent-form-workbench :is(.af-input, .af-select, .af-textarea):focus,
.ak-observe-workbench :is(.af-input, .af-select, .af-textarea):focus {
  border-color: var(--agent-blue);
  outline: none;
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--agent-blue) 18%, transparent);
}
.ak-workbench-status[data-tone="warn"] { color: var(--agent-warn-text); }
.ak-workbench-status .ak-agent-status-dot { border-radius: 50%; }
.ak-workbench-id [role="status"] { margin-inline-start: 6px; color: var(--agent-blue-text); font-size: 12px; }
.ak-empty-illustration { border-radius: 12px; }
.ak-workbench-viewline .studio-tabs > button[aria-current="page"],
.ak-workbench-viewline .studio-tabs > button[aria-selected="true"] { box-shadow: none; }

/* Component-library controls used by Agent pages. */
body:has([data-studio-page="agents"]) :is(.studio-menu.ak-agent-create-menu, .studio-menu.ak-agent-detail-menu) {
  min-width: 176px;
  padding: 4px;
  border: 1px solid var(--agent-outline);
  border-radius: 8px;
  background: var(--agent-panel);
  color: var(--agent-body);
  box-shadow: 0 8px 24px rgb(11 11 15 / .14);
}
body:has([data-studio-page="agents"]) :is(.studio-menu.ak-agent-create-menu, .studio-menu.ak-agent-detail-menu) button {
  min-height: 32px;
  padding: 0 10px;
  border-radius: 6px;
  color: var(--agent-body);
  font-size: 12px;
  line-height: 20px;
}
body:has([data-studio-page="agents"]) :is(.studio-menu.ak-agent-create-menu, .studio-menu.ak-agent-detail-menu) button:not(:disabled):hover,
body:has([data-studio-page="agents"]) :is(.studio-menu.ak-agent-create-menu, .studio-menu.ak-agent-detail-menu) button:not(:disabled):focus-visible {
  background: var(--agent-hover);
}
[data-studio-page="agents"] :is(.ak-agent-directory-pager, .ak-people-pager, .ak-workbench-version-pagination, .ak-cloud-turn-pager, .ak-local-span-pager) {
  color: var(--agent-caption);
  font-size: 12px;
}
[data-studio-page="agents"] .ak-agent-directory-pager .af-btn,
[data-studio-page="agents"] .ak-workbench-version-pagination .af-btn,
[data-studio-page="agents"] .ak-cloud-turn-pager .af-btn,
[data-studio-page="agents"] .ak-local-span-pager button,
[data-studio-page="agents"] .ak-people-pager button {
  min-width: 32px;
  min-height: 32px;
  height: 32px;
  padding: 0 8px;
  border: 1px solid var(--agent-outline);
  border-radius: 6px;
  background: var(--agent-panel);
  color: var(--agent-body);
  font: inherit;
}
[data-studio-page="agents"] .ak-agent-directory-pager .af-btn[aria-current="page"],
[data-studio-page="agents"] :is(.ak-workbench-version-pagination, .ak-people-pager, .ak-cloud-turn-pager, .ak-local-span-pager) button[aria-current="page"] {
  border-color: var(--agent-blue);
  background: var(--agent-blue-wash);
  color: var(--agent-blue-text);
}
[data-studio-page="agents"] :is(.ak-agent-directory-pager, .ak-people-pager, .ak-workbench-version-pagination, .ak-cloud-turn-pager, .ak-local-span-pager) button:not(:disabled):hover {
  border-color: var(--agent-blue);
  background: var(--agent-hover);
}
[data-studio-page="agents"] .ak-agent-directory-pager .ak-agent-page-size,
[data-studio-page="agents"] .ak-agent-page-jump .af-input {
  height: 32px;
  border: 1px solid var(--agent-outline);
  border-radius: 6px;
  background: var(--agent-panel);
  color: var(--agent-body);
}
body:has([data-studio-page="agents"]) [data-studio-model-preview],
[data-studio-page="agents"] [role="tooltip"],
[data-studio-page="agents"] .studio-tooltip {
  z-index: 100;
  max-width: 320px;
  padding: 6px 8px;
  border: 1px solid var(--agent-outline);
  border-radius: 6px;
  background: var(--agent-heading);
  color: var(--agent-canvas);
  box-shadow: 0 6px 18px rgb(11 11 15 / .18);
  font-size: 12px;
  line-height: 18px;
}
[data-studio-page="agents"] .studio-help {
  border-color: var(--agent-outline);
  color: var(--agent-caption);
}
/* Keep the native caption and the modal scrim on the same tint. */
body:has([data-studio-page="agents"]) {
  --studio-agent-dim: #0b0b0f 38%;
  --studio-agent-panel: light-dark(#fff, #19191a);
}
html[data-windows-titlebar]:not([data-fullscreen]) .studio-dialog-backdrop:has(> [data-studio-dialog] > .ak-publication-confirm) {
  --studio-dialog-viewport: calc(100dvh - var(--dsh-windows-titlebar-height, 40px));
  padding-top: calc(var(--studio-dialog-gutter, 24px) + var(--dsh-windows-titlebar-height, 40px)) !important;
}
body:has([data-studio-page="agents"]) .studio-dialog-backdrop,
[data-studio-page="agents"] .studio-dialog-backdrop {
  background: color-mix(in srgb, transparent, var(--studio-agent-dim)) !important;
}
body:has([data-studio-page="agents"]) .studio-dialog-backdrop [data-studio-dialog],
[data-studio-page="agents"] .studio-dialog-backdrop [data-studio-dialog] {
  border: 1px solid var(--agent-outline) !important;
  border-radius: 12px !important;
  background: var(--agent-panel) !important;
  color: var(--agent-body);
  box-shadow: 0 16px 48px rgb(11 11 15 / .22) !important;
}
body:has([data-studio-page="agents"]) :is(dialog, [popover]),
[data-studio-page="agents"] :is(dialog, [popover]) {
  border: 1px solid var(--agent-outline);
  border-radius: 12px;
  background: var(--agent-panel);
  color: var(--agent-body);
  box-shadow: 0 16px 48px rgb(11 11 15 / .22);
}
body:has([data-studio-page="agents"]) dialog::backdrop,
[data-studio-page="agents"] dialog::backdrop {
  background: rgb(11 11 15 / .38);
}

/* Shared Agent controls follow the component-library geometry and palette. */
[data-studio-page="agents"] :is(.af-btn, .af-input, .af-select, .af-textarea) {
  border-radius: 6px;
}
[data-studio-page="agents"] .af-btn {
  min-height: 32px;
  border-width: 1px;
  border-radius: 6px;
  color: var(--agent-body);
}
[data-studio-page="agents"] .af-btn[data-variant="primary"] {
  border-color: transparent;
  background: var(--agent-blue);
  color: #fff;
}
[data-studio-page="agents"] .af-btn[data-variant="primary"]:not(:disabled):hover {
  background: var(--agent-blue-text);
}
[data-studio-page="agents"] .af-btn[data-variant="ghost"] {
  border-color: transparent;
  background: transparent;
}
[data-studio-page="agents"] .af-btn:disabled {
  color: var(--agent-caption);
}
[data-studio-page="agents"] :is(.af-input, .af-select, .af-textarea) {
  border: 1px solid var(--agent-outline);
  background-color: var(--agent-panel);
  color: var(--agent-body);
}
[data-studio-page="agents"] :is(.af-input, .af-select) { height: 32px; }
[data-studio-page="agents"] .af-textarea { min-height: 64px; padding: 8px 12px; }
[data-studio-page="agents"] :is(.af-input, .af-select, .af-textarea)::placeholder { color: var(--agent-caption); }
[data-studio-page="agents"] :is(.af-input, .af-select, .af-textarea):disabled {
  border-color: var(--agent-outline);
  background: var(--agent-surface);
  color: var(--agent-caption);
  opacity: 1;
}
[data-studio-page="agents"] :is(.af-input, .af-select, .af-textarea):focus {
  border-color: var(--agent-blue) !important;
  outline: none;
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--agent-blue) 18%, transparent);
}
[data-studio-page="agents"] :is(.ak-agent-refresh, .ak-workbench-refresh, .ak-schedule-refresh, .remote-list-refresh) {
  width: 32px;
  min-width: 32px;
  height: 32px;
  min-height: 32px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--agent-body);
}
[data-studio-page="agents"] :is(.ak-agent-refresh, .ak-workbench-refresh, .ak-schedule-refresh, .remote-list-refresh):not(:disabled):hover {
  background: var(--agent-hover);
}
[data-studio-page="agents"] :is(.ak-agent-refresh, .ak-workbench-refresh, .ak-schedule-refresh, .remote-list-refresh):focus-visible {
  outline: 2px solid var(--agent-blue);
  outline-offset: 1px;
}
@media (prefers-color-scheme: dark) {
  .ak-workbench .af-btn[data-variant="primary"],
  .ak-agent-form-workbench .af-btn[data-variant="primary"] { color: #fff; }
  .ak-workbench-viewline .studio-tabs { border: 0; }
}
`;
