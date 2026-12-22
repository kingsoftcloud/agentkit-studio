export default String.raw`
.ak-span-message { display: grid; min-width: 0; gap: 4px; }
.ak-span-message h4 { margin: 0; font-size: 12px; font-weight: 600; }
.ak-span-message-text { margin: 0; padding: 7px 9px; border-radius: 4px; background: var(--observe-page); color: var(--observe-ink); font: inherit; font-size: 12px; line-height: 1.6; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; max-height: 32vh; overflow-y: auto; }
.ak-span-message-note { margin: 0; font-size: 11px; line-height: 1.5; color: var(--observe-secondary); overflow-wrap: anywhere; }
.ak-span-message-note button { margin-inline-start: 6px; }
.ak-trace-span-scroll { min-width: 0; max-height: 66vh; overflow: auto; }
.ak-trace-span-table { font-variant-numeric: tabular-nums; width: 100%; table-layout: fixed; border-collapse: separate; border-spacing: 0; font-size: inherit; text-align: start; }
.ak-trace-span-table th, .ak-trace-span-table td { padding: 5px 6px; border-bottom: 1px solid var(--observe-line); box-sizing: border-box; }
.ak-trace-span-table th { height: 30px; position: sticky; top: 0; z-index: 1; background: var(--observe-page); text-align: start; font-weight: 500; color: var(--observe-muted); white-space: nowrap; }
.ak-trace-span-table th:first-child { width: 45%; }
.ak-trace-span-table th:nth-child(3) { width: 93px; }
.ak-trace-span-table[data-service] th:first-child { width: 37%; }
.ak-trace-span-table[data-service] th:last-child { width: 18%; }
.ak-trace-span-table th small { font-size: 10px; }
.ak-trace-span-table td { height: 35px; vertical-align: middle; color: var(--observe-secondary); }
.ak-trace-span-table tr[data-depth] { cursor: pointer; }
.ak-trace-span-table tbody tr[data-depth]:hover { background: var(--observe-page); }
.ak-trace-span-table tbody tr[data-selected] { background: var(--observe-selection); }
.ak-trace-span-table tbody tr[data-selected] td:first-child { box-shadow: inset 2px 0 var(--observe-primary); }
.ak-trace-span-table td time { white-space: nowrap; font-size: 11px; }
.ak-trace-span-service { white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
.ak-trace-span-name { display: flex; align-items: center; gap: 4px; min-width: 0; padding-inline-start: min(calc(var(--depth) * 12px), 35%); }
.ak-trace-span-name > button[data-variant=ghost] { padding: 0; border: 0; border-radius: 3px; font: inherit; color: var(--observe-ink); }
.ak-trace-span-name > button:focus-visible, .ak-trace-span-pager button:focus-visible { outline: 2px solid var(--observe-primary); outline-offset: 1px; }
button.ak-trace-span-toggle, .ak-trace-span-leaf { flex: none; width: 16px; height: 24px; display: grid; place-items: center; box-sizing: border-box; }
button.ak-trace-span-toggle:hover { background: var(--observe-line); }
.ak-trace-span-toggle i { width: 6px; height: 6px; border: solid var(--observe-muted); border-width: 1.5px 1.5px 0 0; transform: rotate(45deg); }
.ak-trace-span-toggle[aria-expanded="true"] i { transform: translateY(-1px) rotate(135deg); }
.ak-trace-span-leaf::before { content: ''; height: 1px; width: 7px; background: var(--observe-muted); opacity: .65; }
.ak-trace-span-select { display: block; height: auto; min-width: 0; text-align: start; }
.ak-trace-span-relation { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-inline-start: 20px; color: var(--observe-muted); }
.ak-trace-span-select strong { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.ak-trace-span-kind { flex: none; max-width: 42%; white-space: nowrap; text-overflow: ellipsis; overflow: hidden; font-size: 9px; font-weight: 500; line-height: 15px; padding-inline: 4px; border-radius: 3px; color: light-dark(#6546a0, #cdb7ff); background: light-dark(#f0ebfa,#352b48); }
.ak-trace-span-kind[data-kind="TOOL"] { color: light-dark(#167351,#76dcb0); background: light-dark(#e1f6ed,#183d31); }
.ak-trace-span-kind[data-kind="AGENT"] { color: var(--observe-primary); background: color-mix(in srgb,var(--observe-primary) 10%,transparent); }
.ak-trace-span-kind:is([data-kind="STEP"],[data-kind="SPAN"],[data-kind="INTERNAL"],[data-kind="EVENT"]) { color: var(--observe-secondary); background: var(--observe-page); }
.ak-trace-span-error { color: light-dark(#c73737,#ff9898); font-size: 11px; flex: none; }
.ak-trace-span-scale, .ak-trace-span-values { display: flex; align-items: baseline; justify-content: space-between; gap: 4px 8px; flex-wrap: wrap; }
.ak-trace-span-scale small { color: var(--observe-muted); }
.ak-trace-waterfall { --bar: var(--observe-primary); padding: 2px 0; }
.ak-trace-waterfall[data-kind="STEP"] { --bar: light-dark(#7886a0,#a5b1c9); }
.ak-trace-waterfall:is([data-kind="LLM"],[data-kind="GENERATION"]) { --bar: light-dark(#8557cc,#b99af5); }
.ak-trace-waterfall[data-kind="TOOL"] { --bar: light-dark(#17936b,#54d7ae); }
.ak-trace-span-values { justify-content: flex-start; font-size: 11px; line-height: 16px; white-space: nowrap; }
.ak-trace-span-values > span:first-child { color: var(--observe-ink); font-weight: 500; }
.ak-trace-span-self { margin-inline-start: auto; color: var(--observe-secondary); }
.ak-trace-span-track { position: relative; height: 6px; margin-top: 4px; border-radius: 2px; overflow: hidden; background: color-mix(in srgb,var(--observe-muted) 14%,transparent); }
.ak-trace-span-track::after { content: ''; position: absolute; inset: 0; background: repeating-linear-gradient(90deg,transparent 0 calc(25% - 1px),var(--observe-surface) calc(25% - 1px) 25%); opacity: .45; }
.ak-trace-span-track i { position: absolute; top: 0; height: 100%; max-width: 100%; min-width: 2px; border-radius: 2px; background: var(--bar); }
.ak-trace-waterfall[data-estimated] i { background-image: repeating-linear-gradient(120deg,transparent 0 4px,#ffffff50 4px 6px); }
.ak-trace-span-pager { display: flex; align-items: center; justify-content: flex-end; flex-wrap: wrap; gap: 8px; color: var(--observe-muted); font-size: 11px; }
.ak-event-list { --offset-width: 76px; --pin-width: 18px; list-style: none; border-top: 1px solid var(--observe-line); margin: 0; padding: 0; }
.ak-event-list > li { --pin-color: var(--observe-muted); position: relative; padding-block: 11px; border-bottom: 1px solid var(--observe-line); }
.ak-event-list > li[data-family=model] { --pin-color: light-dark(#8053b1, #cba3f0); }
.ak-event-list > li[data-family=turn] { --pin-color: light-dark(#3d74ac, #8cbcf0); }
.ak-event-list > li[data-family=tool] { --pin-color: light-dark(#916421, #efbe77); }
.ak-event-list > li[data-event-type="run.completed"] { --pin-color: light-dark(#338264, #82cab0); }
.ak-event-list > li[data-failed] { --pin-color: var(--dsw-alias-state-error-primary, #b42318); }
.ak-event-main { display: grid; grid-template-columns: var(--offset-width) var(--pin-width) minmax(0, 1fr) auto; align-items: baseline; gap: 0; }
.ak-event-pin { position: relative; align-self: start; margin-top: 6px; width: 8px; height: 8px; border-radius: 50%; background: var(--pin-color); z-index: 1; }
.ak-event-list > li::before { content: ''; position: absolute; top: 0; bottom: -1px; left: calc(var(--offset-width) + 3.5px); border-left: 1px solid var(--observe-line); }
.ak-event-list > li:first-child::before { top: 21px; }
.ak-event-list > li:last-child::before { bottom: auto; height: 21px; }
.ak-event-list > li:only-child::before { display: none; }
.ak-event-offset, .ak-event-main > time, .ak-event-fragments time { font: 11px/20px ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--observe-muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
.ak-event-offset { white-space: normal; overflow-wrap: anywhere; padding-right: 4px; }
.ak-event-main > time { padding-left: 12px; }
.ak-event-body { min-width: 0; }
.ak-event-head, .ak-event-trigger, .ak-event-fragment-head, .ak-event-usage { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 8px; }
.ak-event-head { min-height: 20px; }
.ak-event-head strong { min-width: 0; font-weight: 600; overflow-wrap: anywhere; }
.ak-event-trigger { max-width: 100%; height: auto; white-space: normal; text-align: start; border: 0; border-radius: 3px; background: transparent; color: var(--observe-ink); padding: 0; font: inherit; cursor: pointer; min-height: 20px; }
.ak-event-trigger:hover strong { text-decoration: underline; text-underline-offset: 3px; }
.ak-event-trigger i { width: 5px; height: 5px; border-right: 1.5px solid var(--observe-muted); border-bottom: 1.5px solid var(--observe-muted); transform: rotate(-45deg); margin-inline: 1px 3px; }
.ak-event-trigger[aria-expanded=true] i { transform: rotate(45deg); }
.ak-event-count, .ak-event-source { font-size: 11px; color: var(--observe-secondary); }
.ak-event-count { line-height: 17px; padding-inline: 5px; border-radius: 3px; background: var(--observe-page); font-variant-numeric: tabular-nums; }
.ak-event-source { overflow-wrap: anywhere; }
.ak-event-expanded { margin: 8px 0 0 calc(var(--offset-width) + var(--pin-width)); }
@container (max-width: 580px) {
  .ak-event-list { --offset-width: 70px; --pin-width: 15px; }
  .ak-event-main > time { font-size: 10px; padding-left: 5px; }
}
@container (max-width: 420px) {
  .ak-event-list { --offset-width: 0px; }
  .ak-event-main { grid-template-columns: var(--pin-width) minmax(0, 1fr) auto; }
  .ak-event-pin { grid-area: 1 / 1 / 3 / 2; }
  .ak-event-body { grid-area: 1 / 2 / 2 / 4; }
  .ak-event-offset { grid-area: 2 / 2; }
  .ak-event-main > time { grid-area: 2 / 3; padding-left: 4px; }
}
`;
