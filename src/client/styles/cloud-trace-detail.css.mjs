export default String.raw`
.ak-cloud-trace-detail { font-size: 12px; min-width: 0; padding-top: 12px; }
[data-platform="darwin"] .ak-cloud-trace-detail { padding-top: calc(12px + var(--dsh-frame-top-clearance, 0px)); }
.ak-cloud-trace-detail .ak-cloud-trace-head { margin-bottom: 12px; }
.ak-cloud-trace-head h1 { margin: 0; font-size: 15px; font-weight: 600; color: var(--agent-heading); }
.ak-cloud-trace-head, .ak-cloud-trace-head nav, .ak-cloud-trace-head > div, .ak-cloud-span-inspector header {
  display: flex; align-items: center; gap: 8px; min-width: 0;
}
.ak-cloud-trace-head, .ak-cloud-span-inspector header { justify-content: space-between; }
.ak-cloud-trace-head > div, .ak-cloud-trace-head nav > button { flex: none; }
.ak-cloud-trace-detail button.ak-cloud-span-link, .ak-cloud-trace-detail button.ak-cloud-span-toggle {
  min-width: 0; padding: 3px; border: 0; border-radius: 3px; background: transparent;
  color: var(--agent-blue-text); font: inherit; cursor: pointer;
}
.ak-cloud-trace-detail button.ak-cloud-span-link:hover { text-decoration: underline; }
.ak-cloud-trace-crumb { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.ak-cloud-trace-crumb::before { content: '›'; color: var(--observe-muted); padding-inline-end: 8px; }
.ak-cloud-trace-detail > p { margin: 0; color: var(--observe-secondary); }
.ak-cloud-trace-detail [role="alert"] { color: var(--observe-ink); }
.ak-cloud-span-scroll { overflow: auto; border: 1px solid var(--observe-line); border-radius: 8px; }
.ak-cloud-span-table { width: 100%; min-width: 550px; border-collapse: collapse; table-layout: fixed; font-size: 12px; }
.ak-cloud-span-table :is(th, td) { padding: 9px 12px; text-align: start; vertical-align: middle; }
.ak-cloud-span-table th { background: var(--observe-page); color: var(--observe-muted); font-weight: 500; }
.ak-cloud-span-table th:first-child { width: 44%; }
.ak-cloud-span-table th:nth-child(2) { width: 11%; }
.ak-cloud-span-table th:nth-child(3) { width: 18%; }
.ak-cloud-span-table td { border-top: 1px solid var(--observe-line); color: var(--observe-secondary); }
.ak-cloud-span-table tr[data-selected] { background: var(--observe-selection); }
.ak-cloud-span-table time, .ak-cloud-span-time { font-variant-numeric: tabular-nums; }
.ak-cloud-span-name { box-sizing: border-box; display: flex; align-items: center; gap: 5px; padding-inline-start: min(calc(var(--depth) * 14px), 40%); }
.ak-cloud-span-name .ak-cloud-span-link { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ak-cloud-span-toggle, .ak-cloud-span-leaf { display: inline-grid; place-items: center; flex: none; width: 18px; height: 20px; }
.ak-cloud-span-toggle i { width: 5px; height: 5px; border: solid var(--observe-muted); border-width: 1px 1px 0 0; transform: rotate(45deg); }
.ak-cloud-span-toggle[aria-expanded="true"] i { transform: rotate(135deg); }
.ak-cloud-span-name small { padding: 2px 5px; border-radius: 4px; background: var(--observe-page); color: var(--observe-secondary); font-size: 10px; }
.ak-cloud-span-name small[data-type="GENERATION"] { color: light-dark(#6a43a4, #dac5f7); background: light-dark(#f1eafa, #392b49); }
.ak-cloud-span-name small[data-type="AGENT"] { color: light-dark(#335a9b, #a9c8ff); background: light-dark(#edf4ff, #233755); }
.ak-cloud-span-relation { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-inline-start: 23px; color: var(--observe-muted); }
.ak-cloud-span-state, .ak-cloud-span-time { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
.ak-cloud-span-state::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: var(--observe-muted); }
.ak-cloud-span-state[data-tone="SUCCEEDED"]::before { background: var(--agent-green-dot); }
.ak-cloud-span-state:is([data-tone="WARNING"], [data-tone="WARN"], [data-tone="TIMEOUT"])::before { background: var(--agent-orange-dot); }
.ak-cloud-span-state:is([data-tone="ERROR"], [data-tone="FATAL"], [data-tone="FAILED"])::before { background: var(--agent-danger-text); }
.ak-cloud-span-state:is([data-tone="INFO"], [data-tone="RUNNING"])::before { background: var(--agent-blue); }
.ak-cloud-span-bar { width: clamp(22px, 4vw, 66px); height: 4px; border-radius: 4px; overflow: hidden; background: var(--observe-page); }
.ak-cloud-span-bar i { display: block; height: 100%; border-radius: inherit; background: var(--agent-blue); }
.ak-cloud-span-inspector { min-width: 0; padding: 12px 16px; border: 1px solid var(--observe-line); border-radius: 8px; }
.ak-cloud-span-inspector h4, .ak-cloud-span-inspector h5 { margin: 0; font-size: inherit; overflow-wrap: anywhere; }
.ak-cloud-span-inspector dl { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(235px, 100%), 1fr)); gap: 8px 14px; }
.ak-cloud-span-inspector dl > div { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 8px; }
.ak-cloud-span-inspector dt { color: var(--observe-muted); }
.ak-cloud-span-inspector dd { margin: 0; overflow-wrap: anywhere; }
.ak-cloud-span-content { display: grid; gap: 10px; margin-top: 12px; }
.ak-cloud-span-content pre { max-height: 260px; overflow: auto; margin: 4px 0 0; padding: 8px; border-radius: 4px;
  background: var(--observe-page); color: var(--observe-secondary); white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px; }

.ak-span-dialog { width: min(800px, calc(100% - 40px)); max-width: none; max-height: min(720px, calc(100dvh - 56px)); overflow: hidden; margin: auto; padding: 0; border: 0; border-radius: 12px; color: var(--observe-ink); background: var(--observe-surface); box-shadow: 0 14px 48px #10172826; font: inherit; }
.ak-span-dialog::backdrop { background: rgba(21, 28, 47, .36); }
.ak-span-shell { display: flex; flex-direction: column; box-sizing: border-box; max-height: inherit; padding: 0 24px; }
.ak-span-shell > header, .ak-span-shell > footer { flex: none; display: flex; align-items: center; justify-content: space-between; padding: 16px 0; gap: 12px; }
.ak-span-shell > header { border-bottom: 1px solid var(--observe-line); }
.ak-span-shell h3 { font-size: 15px; line-height: 20px; font-weight: 600; margin: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ak-span-shell > footer { border-top: 1px solid var(--observe-line); justify-content: flex-end; }
.ak-span-close { border: none; background: transparent; cursor: pointer; color: var(--observe-muted); padding: 0 4px; font-size: 20px; line-height: 20px; }
.ak-span-tabs { display: flex; flex: none; margin: 20px 0; align-self: flex-start; padding: 3px; background: var(--observe-page); border-radius: 7px; }
.ak-span-tabs button { padding: 5px 14px; border: 0; border-radius: 5px; background: transparent; font: inherit; line-height: 18px; color: var(--observe-secondary); cursor: pointer; }
.ak-span-tabs button[aria-selected="true"] { background: var(--observe-surface); box-shadow: 0 1px 3px #151c2f18; color: var(--agent-blue-text); font-weight: 500; }
.ak-span-body { flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior-y: contain; padding: 0 2px 20px; }
/* Keep the dialog on one scroll surface, including long inputs and outputs. */
.ak-span-body .ak-cloud-span-content { grid-template-columns: minmax(0, 1fr); }
.ak-span-body .ak-cloud-span-content pre { max-height: none; overflow: visible; }
.ak-span-body dl { margin: 0; display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 12px 26px; line-height: 22px; }
.ak-span-body dl > div { display: grid; grid-template-columns: 94px minmax(0,1fr); gap: 8px; }
.ak-span-body dt, .ak-span-body time { color: var(--observe-muted); }
.ak-span-body dd { margin: 0; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
.ak-span-body [aria-label="属性"] dl > div:nth-child(-n+2) { grid-column: 1/-1; }
.ak-span-body .ak-cloud-span-link { margin-top: 12px; }
.ak-span-body h5 { font-size: 12px; margin: 0; }
.ak-span-body ol { padding: 0; margin: 0; }
.ak-span-body li { display: flex; gap: 16px; padding-block: 10px; align-items: center; flex-wrap: wrap; }
.ak-span-body li + li { border-top: 1px solid var(--observe-line); }
.ak-span-body li strong { flex: 1; overflow-wrap: anywhere; font-weight: 500; }
.ak-span-empty { display: grid; justify-items: center; color: var(--observe-muted); }
.ak-span-empty .ak-empty-illustration { zoom: .75; }
@media (max-height: 480px) {
  .ak-span-dialog { max-height: calc(100dvh - 24px); }
  .ak-span-shell > header, .ak-span-shell > footer { padding-block: 8px; }
  .ak-span-tabs { margin-block: 8px; }
  .ak-span-body { padding-bottom: 8px; }
}
@media (max-width: 690px) {
  .ak-span-shell { padding: 0 16px; }
  .ak-span-body dl { grid-template-columns: minmax(0,1fr); gap: 8px; }
}
`;
