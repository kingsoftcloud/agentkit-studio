export default String.raw`
.ak-trace-fact-view { display: grid; gap: 20px; min-width: 0; color: var(--observe-ink); font-size: 13px; }
.ak-trace-fact-section { min-width: 0; display: grid; gap: 10px; }
.ak-trace-fact-section h4, .ak-trace-fact-note { margin: 0; font-size: inherit; }
.ak-trace-fact-section h4 { font-weight: 600; }
.ak-trace-fact-note, .ak-trace-fact-view small, .ak-trace-fact-view time, .ak-trace-fact-view code { color: var(--observe-muted); }
.ak-trace-fact-view code, .ak-trace-fact-view time { font-size: 11px; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.ak-trace-fact-view summary { cursor: pointer; color: var(--observe-secondary); }
.ak-trace-fact-fields { margin: 0; min-width: 0; border-top: 1px solid var(--observe-line); }
.ak-trace-fact-fields > div { display: grid; grid-template-columns: minmax(85px, 30%) minmax(0, 1fr); gap: 12px; padding: 8px 2px; border-bottom: 1px solid var(--observe-line); }
.ak-trace-fact-fields dt, .ak-trace-fact-fields dd { margin: 0; overflow-wrap: anywhere; line-height: 1.5; }
.ak-trace-fact-fields dt { color: var(--observe-secondary); }
.ak-trace-subfields > dl, .ak-trace-event-data > dl { margin-top: 6px; }
.ak-trace-fact-action { min-height: 30px; min-width: 0; max-width: 100%; color: var(--observe-ink); background: var(--observe-surface); border: 1px solid var(--observe-line); border-radius: 6px; padding: 4px 8px; font: inherit; }
.ak-trace-fact-action { justify-self: start; cursor: pointer; }
.ak-trace-fact-view :is(select, summary, button):focus-visible { outline: 2px solid var(--observe-primary); outline-offset: 2px; }
.ak-trace-event-line { margin: 0; padding: 0; list-style: none; }
.ak-trace-event-line > li { position: relative; display: grid; justify-items: start; gap: 3px; min-width: 0; margin-left: 4px; padding: 0 0 15px 16px; border-left: 1px solid var(--observe-line); }
.ak-trace-event-line > li:last-child { padding-bottom: 0; border-color: transparent; }
.ak-trace-event-line > li::before { content: ''; position: absolute; left: -4px; top: 6px; width: 7px; height: 7px; border-radius: 50%; background: var(--observe-muted); }
.ak-trace-event-line > li:is([data-kind="run"], [data-kind="model"])::before { background: var(--observe-primary); }
.ak-trace-event-head { display: flex; width: 100%; align-items: baseline; flex-wrap: wrap; gap: 3px 8px; }
.ak-trace-event-head strong { font-weight: 500; overflow-wrap: anywhere; }
.ak-trace-event-head time { margin-inline-start: auto; }
.ak-trace-event-data { width: 100%; font-size: 12px; }
.ak-trace-span-inspector { align-content: start; gap: 14px; }
.ak-trace-span-inspector header { min-width: 0; }
.ak-trace-span-inspector header h4 { margin: 0 0 4px; font-size: 13px; font-weight: 600; overflow-wrap: anywhere; }
.ak-trace-span-inspector .ak-trace-fact-section { gap: 4px; }
.ak-trace-span-inspector .ak-trace-fact-section h4 { font-size: 12px; }
.ak-trace-span-inspector .ak-trace-fact-fields > div { grid-template-columns: minmax(50px, 32%) minmax(0, 1fr); gap: 8px; padding-block: 6px; font-size: 12px; }
.ak-trace-inspector-section > summary { font-size: 12px; font-weight: 500; }
.ak-trace-inspector-section[open] > summary { margin-bottom: 7px; }
.ak-event-feed { gap: 12px; container-type: inline-size; }
.ak-event-toolbar { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px 16px; }
.ak-event-toolbar h4 { margin: 0; font-size: 13px; font-weight: 600; }
.ak-event-toolbar [role=group] { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; }
.ak-event-toolbar button { display: inline-flex; align-items: baseline; gap: 6px; border: 1px solid transparent; border-radius: 5px; padding: 4px 8px; background: transparent; color: var(--observe-secondary); font: inherit; font-size: 12px; cursor: pointer; }
.ak-event-toolbar button span { font-size: 11px; font-variant-numeric: tabular-nums; color: var(--observe-muted); }
.ak-event-toolbar button:hover, .ak-event-toolbar button[aria-pressed=true] { background: var(--observe-selection); color: var(--observe-ink); }
.ak-event-toolbar button[aria-pressed=true] { border-color: var(--observe-selection-border); font-weight: 600; }
.ak-event-toolbar [data-filter=error] { color: var(--dsw-alias-state-error-primary, #b42318); }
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
.ak-event-main > time { padding-left: 12px; }
.ak-event-body { min-width: 0; }
.ak-event-head, .ak-event-trigger, .ak-event-fragment-head, .ak-event-usage { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 8px; }
.ak-event-head { min-height: 20px; }
.ak-event-head strong { font-weight: 600; overflow-wrap: anywhere; }
.ak-event-trigger { border: 0; border-radius: 3px; background: transparent; color: var(--observe-ink); padding: 0; font: inherit; cursor: pointer; min-height: 20px; }
.ak-event-trigger:hover strong { text-decoration: underline; text-underline-offset: 3px; }
.ak-event-trigger i { width: 5px; height: 5px; border-right: 1.5px solid var(--observe-muted); border-bottom: 1.5px solid var(--observe-muted); transform: rotate(-45deg); margin-inline: 1px 3px; }
.ak-event-trigger[aria-expanded=true] i { transform: rotate(45deg); }
.ak-event-count, .ak-event-source { font-size: 11px; color: var(--observe-secondary); }
.ak-event-count { line-height: 17px; padding-inline: 5px; border-radius: 3px; background: var(--observe-page); font-variant-numeric: tabular-nums; }
.ak-event-source { overflow-wrap: anywhere; }
.ak-event-preview, .ak-event-usage { display: block; color: var(--observe-secondary); font-size: 12px; line-height: 18px; overflow-wrap: anywhere; }
.ak-event-usage { display: flex; font-variant-numeric: tabular-nums; gap: 4px 10px; }
.ak-event-usage b { font-weight: 500; color: var(--observe-ink); }
.ak-event-usage-bar { flex: 0 0 48px; height: 5px; overflow: hidden; border-radius: 3px; background: light-dark(#d4c8e4, #65547b); }
.ak-event-usage-bar i { height: 100%; display: block; background: var(--pin-color); }
.ak-event-expanded { margin: 8px 0 0 calc(var(--offset-width) + var(--pin-width)); }
.ak-event-expanded > .ak-span-message, .ak-event-expanded > .ak-span-message-note { margin-bottom: 7px; }
.ak-event-fragments .ak-span-message { margin-top: 4px; }
.ak-event-fragments { margin: 0; padding: 0 8px 0 32px; border-radius: 5px; background: var(--observe-page); color: var(--observe-secondary); font-size: 12px; list-style: decimal; }
.ak-event-fragments > li { padding: 6px 0; }
.ak-event-fragments > li + li { border-top: 1px solid var(--observe-line); }
.ak-event-fragment-head { gap: 4px 12px; }
.ak-event-fragment-head button { margin-inline-start: auto; border: 0; background: none; padding: 2px; cursor: pointer; color: var(--observe-secondary); font: inherit; text-decoration: underline; text-underline-offset: 3px; }
.ak-event-expanded > .ak-trace-fact-action { margin-block-start: 4px; }
@container (max-width: 580px) {
  .ak-event-list { --offset-width: 70px; --pin-width: 15px; }
  .ak-event-main > time { font-size: 10px; padding-left: 5px; }
}
@container (max-width: 420px) {
  .ak-event-main { grid-template-columns: var(--offset-width) var(--pin-width) minmax(0, 1fr); }
  .ak-event-main > time { grid-column: 3; padding-left: 0; }
}
`;
