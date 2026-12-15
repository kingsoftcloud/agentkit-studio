export default String.raw`
[data-studio-page="agents"]:has(.ak-personal, .ak-library, [data-agent-workspace-view="list"]) {
  --studio-page-max-width: 1540px;
  --studio-page-inline-padding: clamp(16px, 2.1vw, 32px);
}
.studio-agent-hub { container: ak-people / inline-size; }
.studio-agent-hub:has([data-studio-agent-form]) > .ak-agent-hub-navigation { display: none; }
.studio-agent-hub:not([data-people-view="mine"]) {
  --dsw-alias-label-secondary: color-mix(in srgb, currentColor 64%, transparent);
  --dsw-alias-button-primary-fill: var(--agent-heading);
  --dsw-alias-label-primary-foreground: var(--agent-canvas);
}
.ak-agent-hub-navigation {
  position: sticky; top: 0; z-index: 4; display: flex; align-items: center; justify-content: space-between;
  flex-wrap: wrap; gap: 18px; margin-bottom: 10px; padding-bottom: 16px; background: var(--agent-canvas);
}
.ak-agent-hub-navigation .studio-page-actions { min-width: 0; flex-wrap: wrap; }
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
.ak-person-actions button:last-child { background: var(--agent-surface); }
.ak-person-actions button:last-child:hover { background: var(--agent-heading); color: var(--agent-canvas); }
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
  .ak-expert-starters { grid-template-columns: minmax(0, 1fr); gap: 10px; }
  .ak-personal .ak-expert-starters button { padding: 12px 16px; min-height: 74px; }
}
@container ak-people (width < 660px) {
  .ak-starters, .ak-people-cards { grid-template-columns: minmax(0, 1fr); gap: 12px; }
  .ak-personal .ak-starters button { min-height: 86px; padding: 16px; }
  .ak-agent-hub-navigation { position: static; }
  .ak-agent-hub-navigation .ak-library-switch { gap: 15px; flex-wrap: wrap; }
  .ak-agent-hub-navigation .ak-library-switch button { font-size: 16px; }
}
`;
