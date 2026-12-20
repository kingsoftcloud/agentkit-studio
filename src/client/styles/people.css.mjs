export default String.raw`
[data-studio-page="agents"]:has(.ak-personal, .ak-library, [data-agent-workspace-view="list"], .ak-runtime-catalog) {
  --studio-page-max-width: clamp(800px, 69cqi, 1160px);
  --studio-page-inline-padding: clamp(16px, 2.1vw, 32px);
}
.studio-agent-hub { container: ak-people / inline-size; }
.ak-runtime-nav {
  position: sticky; top: 0; z-index: 1; background: var(--agent-canvas);
  padding-block: calc(12px + var(--dsh-frame-top-clearance, 0px)) 16px;
}
.ak-runtime-nav .af-btn { margin-inline-start: -8px; padding-inline: 8px; gap: 6px; min-height: 36px; }
.ak-runtime-catalog .af-btn:focus-visible { outline: 2px solid var(--agent-blue); outline-offset: 2px; }
.ak-runtime-catalog > header { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.ak-runtime-catalog .ak-agent-refresh { width: 36px; height: 36px; padding: 0; }
.ak-runtime-catalog h1, .ak-runtime-catalog h2 { margin: 0; color: var(--agent-heading); font-weight: 600; }
.ak-runtime-catalog h1 { font-size: 24px; line-height: 36px; }
.ak-runtime-catalog h2 { font-size: 15px; line-height: 22px; }
.ak-runtime-catalog p { margin: 5px 0 0; font-size: 13px; line-height: 20px; color: var(--agent-caption); }
.ak-runtime-list {
  margin-top: 24px; padding-inline: 22px; border: 1px solid var(--agent-outline);
  border-radius: 14px; background: var(--agent-panel);
}
.ak-runtime-row {
  display: grid; align-items: center; grid-template-columns: auto 1fr 80px 106px; gap: 16px;
  padding-block: 24px; overflow-wrap: anywhere;
}
.ak-runtime-row + .ak-runtime-row { border-top: 1px solid var(--agent-divider); }
.ak-runtime-icon {
  display: grid; place-items: center; width: 42px; height: 42px; border-radius: 12px;
  color: var(--agent-blue-text); background: var(--agent-blue-wash);
}
[data-runtime="harness"] > .ak-runtime-icon { color: light-dark(#7445c5, #cab1ff); background: light-dark(#f4efff, #372951); }
[data-runtime="codex"] > .ak-runtime-icon { color: var(--agent-body); background: var(--agent-surface); }
[data-runtime="ksxc"] > .ak-runtime-icon { color: light-dark(#087c77, #6cdbcd); background: light-dark(#e5f7f4, #103e3c); }
.ak-runtime-row .af-btn { min-height: 34px; padding-inline: 8px; font-size: 13px; }
@container ak-people (width < 660px) {
  .ak-runtime-list { padding-inline: 16px; }
  .ak-runtime-row { grid-template-columns: auto minmax(0, 1fr) auto; gap: 12px; padding-block: 18px; }
  .ak-runtime-icon { width: 36px; height: 36px; align-self: start; }
  .ak-runtime-info { grid-column: 2 / -1; }
  .ak-runtime-row .ak-workbench-status { grid-column: 2; }
  .ak-runtime-row .af-btn { min-height: 38px; padding-inline: 12px; }
}
.studio-agent-hub:has([data-studio-agent-form]) > .ak-agent-hub-navigation { display: none; }
[data-studio-page="agents"] .studio-agent-hub > .ak-agent-hub-navigation {
  --header-space: clamp(28px, 14vh - 56px, 84px);
  padding-top: calc(var(--header-space) + var(--dsh-frame-top-clearance, 0px));
  padding-bottom: 16px;
}
@container ak-people (width >= 660px) {
  .studio-agent-hub:has(.ak-library) > .ak-agent-hub-navigation {
    position: sticky; top: calc(12px - var(--header-space)); z-index: 4; background: var(--agent-canvas);
  }
  .ak-agent-hub-switch .ak-search { width: clamp(198px, 18vw, 284px); }
}
.ak-agent-hub-title, .ak-agent-hub-switch {
  display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
}
.ak-agent-hub-title { margin-bottom: 24px; }
.ak-agent-hub-title h1 { margin: 0; font: inherit; font-size: 24px; line-height: 36px; font-weight: 600; color: var(--agent-heading); }
.ak-agent-hub-switch .studio-tabs { flex: none; }
.ak-agent-hub-switch .studio-tabs > button { min-width: 92px; }
.ak-agent-hub-navigation .studio-page-actions { min-width: 0; flex-wrap: wrap; }
.ak-personal-menu {
  display: inline-flex; align-items: center; gap: 4px; cursor: pointer; padding: 6px 8px; border-radius: 6px;
  background: transparent; border: 0; color: var(--agent-caption); font: inherit; font-size: 13px;
}
.ak-personal-menu .ak-agent-icon { filter: grayscale(1); }
.ak-personal-menu:is(:hover,[aria-expanded="true"]) { color: var(--agent-heading); background: var(--agent-surface); }
.ak-personal, .ak-people-tools { color: var(--agent-heading); font-size: 14px; }
.ak-personal :is(.ak-starters,.ak-person-card,.ak-people-pager,.ak-personal-loading) button, .ak-people-tools button {
  appearance: none; font: inherit; cursor: pointer; border: 0; padding: 0; background: none; color: inherit;
}
.ak-personal button:disabled { opacity: .55; cursor: default; }
.ak-people-tools, .ak-starters button, .ak-person-info, .ak-person-actions, .ak-people-pager, .ak-quick-footer {
  display: flex; gap: 8px; align-items: center; flex-wrap: wrap;
}
.ak-people-tools button, .ak-personal-search {
  display: inline-flex; align-items: center; gap: 6px; box-sizing: border-box; height: 32px;
  padding: 0 12px; border: 1px solid color-mix(in srgb, currentColor 14%, transparent); border-radius: 8px;
  white-space: nowrap; font-weight: 500;
}
.ak-people-tools button:hover, .ak-person-actions button:hover, .ak-people-pager button:hover { background: var(--agent-hover); }
.ak-people-tools button[data-variant="primary"] { color: var(--agent-canvas); background: var(--agent-heading); }
.ak-people-tools button[data-variant="primary"]:hover { opacity: .87; }
.ak-personal-search { width: clamp(160px, 16vw, 260px); padding: 0 9px; }
.ak-personal-search svg { flex: none; opacity: .55; }
.ak-personal-search input[type="search"] {
  min-width: 0; width: 100%; padding: 0; height: 100%; font: inherit; font-weight: 400; border: none;
  outline: none; background: transparent; color: inherit; box-shadow: none;
}
.ak-people-tools :focus-visible:not(input), .ak-personal-search:focus-within, .ak-personal button:focus-visible {
  outline: 2px solid var(--agent-blue); outline-offset: 2px;
}
.ak-starters, .ak-people-cards { display: grid; gap: 16px; grid-template-columns: repeat(2, minmax(0, 1fr)); }
.ak-people-cards, .ak-expert-starters { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.ak-starters { margin: 4px 0 36px; }
.ak-personal .ak-starters button, .ak-personal .ak-person-card {
  background: var(--agent-canvas); border: 1px solid color-mix(in srgb, currentColor 11%, transparent);
  padding: 20px; border-radius: 16px; text-align: start;
  box-shadow: 0 3px 12px rgb(0 0 0 / .025); transition: background .15s, border-color .15s;
}
.ak-personal .ak-starters button { gap: 14px; flex-wrap: nowrap; min-height: 102px; }
.ak-starters button > svg { margin-inline-start: auto; color: var(--agent-caption); flex: none; }
.ak-personal .ak-starters button:hover { background: var(--agent-hover); border-color: transparent; }
.ak-starter-icon {
  display: grid; place-items: center; border-radius: 14px; background: light-dark(#eef3ff, #203049);
  color: light-dark(#456ede, #acc5ff); width: 46px; height: 46px; flex: none;
}
.ak-starters button + button .ak-starter-icon {
  background: light-dark(#e5f8f1, #183e36); color: light-dark(#078763, #79d7bd);
}
.ak-starters button:nth-child(3) .ak-starter-icon {
  background: light-dark(#f3efff, #332b4e); color: light-dark(#7852d1, #ccb2ff);
}
:is(.ak-starters, .ak-person-info) strong { display: block; font-size: 16px; line-height: 1.5; font-weight: 600; }
:is(.ak-starters, .ak-person-info) small, .ak-person-card p, .ak-personal-loading {
  display: block; font-size: 13px; line-height: 1.6; margin-top: 4px; color: var(--dsw-alias-label-secondary);
}
.ak-person-card { display: flex; flex-direction: column; min-width: 0; gap: 14px; }
.ak-person-info { flex-wrap: nowrap; gap: 12px; text-align: start; }
.ak-person-info > span:last-child { overflow: hidden; }
.ak-person-info :is(strong,small) { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ak-person-info:hover strong { text-decoration: underline; text-underline-offset: 3px; }
.ak-person-card p {
  margin: 0; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical;
  overflow: hidden; min-height: 3.2em; font-size: 14px;
}
.ak-person-actions { margin-top: auto; justify-content: flex-end; gap: 4px; }
.ak-person-actions .sq-faces { margin-inline-end: auto; }
.ak-person-card .ak-person-actions button, .ak-people-pager button {
  display: inline-flex; align-items: center; gap: 6px; font-size: 13px; padding: 7px 10px; border-radius: 8px;
}
.ak-person-actions button[aria-haspopup] .ak-agent-icon { width: 13px; height: 13px; }
.ak-person-actions > button:last-child:not([aria-haspopup]) { background: var(--agent-surface); }
.ak-person-actions > button:last-child:not([aria-haspopup]):hover { background: var(--agent-heading); color: var(--agent-canvas); }
.ak-people-pager { margin-top: 20px; justify-content: center; font-size: 13px; }
.ak-personal-loading { text-align: center; margin: 12vh auto; }
.ak-personal .ak-personal-loading button { color: var(--agent-blue-text); }
.ak-saved { color: var(--agent-success-text); }
.ak-personal .sq-error { color: var(--agent-danger-text); overflow-wrap: anywhere; }
.ak-team-empty { padding-top: 4px; }
.ak-quick-expert { max-width: 720px; margin: 0 auto; padding-block: calc(24px + var(--dsh-frame-top-clearance, 0px)) 56px; }
.ak-quick-fields { margin: 36px auto; display: grid; gap: 22px; max-width: 600px; }
.ak-quick-fields h2 { font-size: 22px; margin: 0 0 4px; font-weight: 600; }
.ak-quick-fields :is(.af-input,.af-select,.af-textarea) { font: inherit; padding: 10px 12px; min-height: 42px; border-radius: 10px; }
.ak-quick-fields textarea { resize: vertical; }
.ak-model-hint { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; font-size: 13px; color: var(--agent-caption); }
.ak-quick-footer { justify-content: space-between; }
@container ak-people (width < 930px) {
  .ak-people-cards { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@container ak-people (width < 760px) {
  .ak-expert-starters { grid-template-columns: minmax(0, 1fr); gap: 10px; }
  .ak-personal .ak-expert-starters button { padding: 12px 16px; min-height: 74px; }
}
@container ak-people (width < 660px) {
  .ak-starters, .ak-people-cards { grid-template-columns: minmax(0, 1fr); gap: 12px; }
  .ak-personal .ak-starters button { min-height: 86px; padding: 16px; }
  .ak-agent-hub-title { margin-bottom: 16px; }
  [data-studio-page="agents"] .studio-agent-hub > .ak-agent-hub-navigation {
    --header-space: 20px; margin-bottom: 0 !important;
  }
  .ak-agent-hub-switch .studio-page-actions:not(:empty),
  .ak-agent-hub-switch :is(.ak-library-tools,.ak-people-tools) { width: 100%; }
  .ak-people-tools .ak-personal-search { flex: 1 1 156px; }
}
@container ak-people (width < 475px) {
  .ak-people-tools .ak-personal-search { flex-basis: 100%; }
  .ak-people-tools > button { flex: 1; justify-content: center; }
}
`;
