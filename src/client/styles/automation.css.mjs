export default String.raw`
/* Cloud schedules live in the Agent workbench. Dialogs can render in a portal. */
.studio-automation-surface[data-cloud-agent-automation] {
  container: automation / inline-size;
  color: var(--agent-body);
  font-size: 13px;
}
:where(.ak-schedule-top,.ak-schedule-bar,.ak-schedule-head,.ak-schedule-foot,.ak-schedule-templates) button:where(:not([role="switch"])) {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  background: transparent; color: inherit; padding: 0; border: 0; border-radius: 7px;
  min-height: 30px; font: inherit; cursor: pointer;
}
:is(.ak-schedule-top,.ak-schedule-bar,.ak-schedule-card,.ak-executions,.ak-schedule-templates) :is(button,summary):focus-visible {
  outline: 2px solid var(--agent-blue, var(--dsw-alias-state-business-primary)); outline-offset: 2px;
}
:is(.ak-schedule-top,.ak-schedule-bar,.ak-schedule-head,.ak-schedule-foot,.ak-executions,.ak-schedule-templates) svg { flex-shrink: 0; }
.ak-schedule-top, .ak-schedule-bar, .ak-schedule-status, .ak-schedule-tools, .ak-schedule-modes,
.ak-schedule-title, .ak-schedule-controls, .ak-schedule-foot, .ak-schedule-templates, .ak-execution-meta, .ak-execution-state {
  display: flex; align-items: center; gap: 10px;
}
.ak-schedule-top, .ak-schedule-bar, .ak-schedule-status, .ak-schedule-foot, .ak-execution-meta { flex-wrap: wrap; }
.ak-schedule-status { margin-right: auto; color: var(--agent-caption); font-size: 12px; gap: 4px 14px; }
.ak-schedule-status > .studio-st { font-weight: 500; color: var(--agent-body); }
.ak-schedule-top .ak-schedule-create { background: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-label-primary-foreground); padding: 0 13px; min-height: 34px; font-weight: 500; }
.ak-schedule-top .ak-schedule-create:not(:disabled):hover { filter: brightness(.94); }
.ak-schedule-top .ak-schedule-refresh, .ak-schedule-controls .ak-schedule-more { color: var(--agent-caption); width: 30px; }
.ak-schedule-top .ak-schedule-refresh:hover, .ak-schedule-controls .ak-schedule-more:hover, .ak-schedule-controls .ak-schedule-more[aria-expanded=true] { background: var(--agent-hover); color: var(--agent-heading); }
.ak-schedule-bar { justify-content: space-between; margin: 14px 0 16px; gap: 10px; }
.ak-schedule-views { display: inline-flex; gap: 20px; }
.ak-schedule-views button { position: relative; color: var(--agent-caption); border-radius: 2px; padding: 3px 0 7px; font-size: 14px; }
.ak-schedule-views button[aria-pressed=true], .ak-schedule-views button:hover { color: var(--agent-heading); font-weight: 500; }
.ak-schedule-views button[aria-pressed=true]::after { content: ''; background: var(--agent-blue); height: 2px; position: absolute; inset: auto 0 0; border-radius: 2px; }
.ak-schedule-views span { background: var(--agent-surface); padding: 0 6px; border-radius: 6px; color: var(--agent-caption); font-size: 12px; line-height: 19px; }
.ak-schedule-search { display: flex; gap: 7px; align-items: center; box-sizing: border-box; height: 32px; border: 1px solid var(--agent-outline); border-radius: 8px; padding: 0 10px; color: var(--agent-caption); min-width: 0; }
.ak-schedule-search:focus-within { border-color: var(--agent-blue); }
.ak-schedule-search input[type="search"] { width: 170px; min-width: 0; padding: 0; border: none; background: transparent; color: var(--agent-body); font: inherit; outline: none; }
.ak-schedule-search input::placeholder { color: var(--agent-caption); }
.ak-schedule-modes { gap: 1px; background: var(--agent-surface); padding: 3px; border-radius: 8px; }
.ak-schedule-modes button { min-height: 26px; width: 31px; border-radius: 5px; color: var(--agent-caption); }
.ak-schedule-modes button:hover { color: var(--agent-heading); }
.ak-schedule-modes button[aria-pressed=true] { background: var(--agent-panel); color: var(--agent-blue-text); box-shadow: 0 1px 3px #0b10200d; }
.ak-schedule-templates { flex-wrap: wrap; gap: 8px; font-size: 13px; color: var(--dsw-alias-label-secondary); }
.ak-schedule-templates button { padding: 0 11px; border: 1px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-primary); }
.ak-schedule-templates button:hover { background: var(--dsw-alias-interactive-bg-hover); }
.ak-schedule-card, .studio-automation-surface > .ak-executions {
  container: schedule-card / inline-size; min-width: 0; background: var(--agent-panel);
  border-radius: 12px; border: 1px solid var(--agent-outline);
}
.ak-schedule-head { display: grid; grid-template-columns: auto minmax(0,1fr) auto; gap: 2px 12px; align-items: center; padding: 16px 18px 0; }
.ak-schedule-clock { display: grid; place-items: center; width: 36px; height: 36px; border-radius: 10px; background: var(--agent-blue-wash); color: var(--agent-blue-text); align-self: start; margin-top: 1px; grid-row: 1 / 3; }
.ak-schedule-title { gap: 8px; min-width: 0; }
.ak-schedule-title button { font-size: 15px; line-height: 22px; font-weight: 600; min-height: 24px; color: var(--agent-heading); text-align: left; overflow-wrap: anywhere; }
.ak-schedule-title button:hover { color: var(--agent-blue-text); }
.ak-schedule-label { flex: none; color: var(--agent-caption); font-size: 11px; line-height: 19px; padding: 0 7px; background: var(--agent-surface); border-radius: 6px; }
.ak-schedule-label[data-state="attention"] { color: light-dark(#995308,#fac77a); background: light-dark(#fff3df,#442d14); }
.ak-schedule-label[data-state="scheduled"] { color: light-dark(#15714b,#7bd9b1); background: light-dark(#e9f8f1,#123b2b); }
.ak-schedule-label[data-state="running"] { color: var(--agent-blue-text); background: var(--agent-blue-wash); }
.ak-schedule-controls { gap: 14px; }
.ak-schedule-controls .ak-schedule-run { padding: 0 10px; border: 1px solid var(--agent-outline); color: var(--agent-body); font-size: 12px; }
.ak-schedule-controls button:disabled { opacity: .5; cursor: not-allowed; }
.ak-schedule-controls .ak-schedule-run:not(:disabled):hover { background: var(--agent-hover); color: var(--agent-heading); }
.ak-schedule-controls .studio-task-switch { padding: 0; }
.ak-schedule-controls .studio-task-switch:not([aria-checked=true]) { background: light-dark(#b8becb,#565864); }
.ak-schedule-delete { color: var(--dsw-alias-state-error, light-dark(#b62e31,#ff9999)); }
.ak-schedule-head .ak-schedule-prompt { grid-column: 2 / -1; margin: 0; font-size: 13px; line-height: 21px; color: var(--agent-body); overflow: hidden; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow-wrap: anywhere; }
.ak-schedule-card > .af-note { margin: 10px 18px 0; }
.ak-schedule-foot { padding: 5px 18px 12px 66px; gap: 4px 12px; color: var(--agent-caption); font-size: 12px; font-variant-numeric: tabular-nums; }
.ak-schedule-due::before, .ak-schedule-last::before { display: inline-block; content: ''; height: 10px; width: 1px; background: var(--agent-outline); margin-right: 12px; }
.ak-schedule-foot button { color: var(--agent-blue-text); margin-inline-start: auto; gap: 3px; }
.ak-schedule-foot button[aria-expanded=true] svg, .ak-execution-info[open] summary svg { transform: rotate(180deg); }
.ak-schedule-card .studio-task-history { border-top: 1px solid var(--agent-divider); padding: 0 18px; }
.ak-schedule-card .studio-task-history > :not(.ak-executions) { padding: 10px 0; }
.ak-executions { margin: 0; list-style: none; padding: 0; font-size: 13px; }
.studio-automation-surface > .ak-executions { padding: 0 18px; }
.ak-execution { position: relative; padding: 16px 0; overflow-wrap: anywhere; }
.ak-execution + .ak-execution { border-top: 1px solid var(--agent-divider); }
.ak-execution-task { display: block; padding-right: 90px; color: var(--agent-heading); font-size: 14px; margin-bottom: 6px; font-weight: 500; }
.ak-execution-meta { gap: 4px 14px; font-size: 12px; color: var(--agent-caption); padding-right: 84px; font-variant-numeric: tabular-nums; }
.ak-execution-state { gap: 7px; color: var(--agent-caption); font-weight: 500; font-size: 13px; }
.ak-execution-state svg { border-radius: 50%; background: var(--agent-surface); }
.ak-execution-state[data-state="succeeded"] { color: light-dark(#08774c,#7edbb4); }
.ak-execution-state[data-state="failed"] { color: light-dark(#bd362f,#ffa19b); }
.ak-execution-state:not([data-state="clock"]) svg { color: var(--agent-panel); background: light-dark(#1ba76f,#7edbb4); stroke-width: 3; padding: 1px; }
.ak-execution-state[data-state="failed"] svg { background: light-dark(#dc4d45,#ffa19b); }
.ak-execution-info > summary { position: absolute; top: 16px; right: 0; display: flex; align-items: center; gap: 4px; font-size: 12px; color: var(--agent-caption); cursor: pointer; list-style: none; }
.ak-execution-info > summary:hover { color: var(--agent-blue-text); }
.ak-execution-info[open] .ak-workbench-facts { margin: 12px 0 0; padding: 14px; background: var(--agent-surface); border-radius: 8px; grid-template-columns: repeat(auto-fit,minmax(min(260px,100%),1fr)); }
.ak-execution-info dd { font-family: ui-monospace, monospace; font-size: 12px; }
.ak-execution .ak-schedule-guidance { margin: 7px 0 0 21px; line-height: 21px; color: var(--agent-body); }
.ak-execution .studio-schedule-session { margin-left: 21px; }
.ak-execution .studio-schedule-actions { margin: 12px 0 0; gap: 8px; }
.ak-execution .studio-schedule-actions .af-btn { font-size: 12px; height: 29px; border-radius: 7px; display: inline-flex; align-items: center; gap: 5px; padding: 0 10px; }
.ak-execution .studio-schedule-actions button[aria-expanded=true] { background: var(--agent-blue-wash); border-color: transparent; color: var(--agent-blue-text); }
.ak-execution .studio-schedule-actions .af-btn[data-action="draft"] { border-color: transparent; color: var(--agent-blue-text); background: var(--agent-blue-wash); }
.ak-execution .studio-schedule-actions .af-btn[data-action="draft"]:hover { background: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-label-primary-foreground); }
.ak-execution .studio-schedule-transcript {
  background: light-dark(#f8f9fc,#222328); border: 1px solid var(--agent-divider); border-radius: 10px;
  padding: 16px 18px; margin: 12px 0 0; max-height: min(52vh,520px); font-size: 13px; line-height: 1.7; color: var(--agent-body);
}
.ak-execution .studio-schedule-transcript strong { font-size: 12px; color: var(--agent-caption); font-weight: 500; }
.ak-execution .studio-schedule-transcript p { margin: 4px 0 14px; }
.ak-execution .studio-schedule-transcript > p:only-child { margin: 0; }
.ak-execution .studio-schedule-transcript > .af-note { margin: 12px 0 0; border-top: 1px solid var(--agent-outline); padding-top: 10px; font-size: 12px; color: var(--agent-caption); }
.ak-execution .studio-schedule-question { background: light-dark(#fff4df,#402e19); color: light-dark(#71410c,#ffe0ad); padding: 12px 14px; margin: 0 0 14px; }
.ak-execution .studio-schedule-question strong { color: inherit; font-weight: 600; }
.ak-execution .studio-schedule-question p { margin: 2px 0 4px; }
.ak-execution .studio-schedule-question ul { display: flex; align-items: center; flex-wrap: wrap; gap: 2px 12px; margin: 0; padding: 0; font-size: 12px; list-style: none; }
.ak-execution .studio-schedule-question li::before { content: '•'; margin-right: 5px; }
@container automation (max-width: 630px) {
  .ak-schedule-status { max-width: calc(100% - 160px); }
  .ak-schedule-status > span:last-child { display: none; }
  .ak-schedule-bar { margin-top: 8px; }
}
@container automation (max-width: 485px) {
  .ak-schedule-tools { width: 100%; }
  .ak-schedule-search { flex: 1; }
  .ak-schedule-search input[type="search"] { width: 100%; }
}
@container schedule-card (max-width: 560px) {
  .ak-schedule-head { padding: 14px 14px 0; grid-template-columns: auto minmax(0,1fr); gap: 8px; }
  .ak-schedule-controls { grid-column: 1 / -1; grid-row: 3; gap: 12px; }
  .ak-schedule-controls .ak-schedule-run { margin-right: auto; }
  .ak-schedule-clock { grid-row: 1; width: 30px; height: 30px; }
  .ak-schedule-head .ak-schedule-prompt { grid-column: 1 / -1; }
  .ak-schedule-foot { padding: 10px 14px 12px; column-gap: 8px; }
  .ak-schedule-last { display: none; }
  .ak-schedule-card .studio-task-history { padding: 0 14px; }
  .ak-execution .ak-schedule-guidance, .ak-execution .studio-schedule-session { margin-left: 0; }
  .ak-execution .studio-schedule-transcript { padding: 12px; }
}
@container schedule-card (max-width: 355px) {
  .ak-schedule-due { order: 1; width: 100%; }
  .ak-schedule-due::before { content: none; }
  .ak-execution-meta { flex-direction: column; align-items: flex-start; padding-right: 0; }
  .ak-execution-state { padding-right: 84px; }
}
`;
