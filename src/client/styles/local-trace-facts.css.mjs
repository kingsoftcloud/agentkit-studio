export default String.raw`
.ak-trace-fact-view { display: grid; gap: 20px; min-width: 0; color: var(--observe-ink); font-size: 13px; }
.ak-trace-fact-section { min-width: 0; display: grid; gap: 10px; }
.ak-trace-fact-section h4, .ak-trace-fact-note { margin: 0; font-size: inherit; }
.ak-trace-fact-section h4 { font-weight: 600; }
.ak-trace-fact-note, .ak-trace-fact-view small, .ak-trace-fact-view time, .ak-trace-fact-view code { color: var(--observe-muted); }
.ak-trace-fact-view code, .ak-trace-fact-view time { font-size: 11px; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.ak-trace-fact-view summary { cursor: pointer; color: var(--observe-secondary); }
.ak-trace-fact-view .ak-trace-fact-fields { margin: 0; min-width: 0; border-top: 1px solid var(--observe-line); }
.ak-trace-fact-view .ak-trace-fact-fields > div { display: grid; grid-template-columns: minmax(85px, 30%) minmax(0, 1fr); gap: 12px; padding: 8px 2px; border-bottom: 1px solid var(--observe-line); }
.ak-trace-fact-view :is(dt, dd) { margin: 0; overflow-wrap: anywhere; line-height: 1.5; }
.ak-trace-fact-view dt { color: var(--observe-secondary); }
.ak-trace-subfields > dl { margin-top: 6px; }
.ak-trace-fact-action { justify-self: start; max-width: 100%; }
.ak-trace-fact-view :is(select, summary, button):focus-visible { outline: 2px solid var(--observe-primary); outline-offset: 2px; }
.ak-trace-span-inspector { container-type: inline-size; align-content: start; gap: 14px; }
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
.ak-event-toolbar button span { font-size: 11px; font-variant-numeric: tabular-nums; color: var(--observe-muted); }
.ak-event-toolbar button:hover, .ak-event-toolbar button[aria-pressed=true] { background: var(--observe-selection); color: var(--observe-ink); }
.ak-event-toolbar button[aria-pressed=true] { border-color: var(--observe-selection-border); font-weight: 600; }
.ak-event-toolbar [data-filter=error] { color: var(--dsw-alias-state-error-primary, #b42318); }
.ak-event-preview, .ak-event-usage { display: block; color: var(--observe-secondary); font-size: 12px; line-height: 18px; overflow-wrap: anywhere; }
.ak-event-usage { display: flex; font-variant-numeric: tabular-nums; gap: 4px 10px; }
.ak-event-usage b { font-weight: 500; color: var(--observe-ink); }
.ak-event-usage-bar { flex: 0 0 48px; height: 5px; overflow: hidden; border-radius: 3px; background: light-dark(#d4c8e4, #65547b); }
.ak-event-usage-bar i { height: 100%; display: block; background: var(--pin-color); }
.ak-event-expanded > .ak-span-message, .ak-event-expanded > .ak-span-message-note { margin-bottom: 7px; }
.ak-event-fragments .ak-span-message { margin-top: 4px; }
.ak-event-fragments { margin: 0; padding: 0 8px 0 32px; border-radius: 5px; background: var(--observe-page); color: var(--observe-secondary); font-size: 12px; list-style: decimal; }
.ak-event-fragments > li { padding: 6px 0; }
.ak-event-fragments > li + li { border-top: 1px solid var(--observe-line); }
.ak-event-fragment-head { gap: 4px 12px; }
.ak-event-fragment-head button { margin-inline-start: auto; }
.ak-event-expanded > .ak-trace-fact-action { margin-block-start: 4px; }
.ak-local-trajectory { min-width: 0; container-type: inline-size; color: var(--observe-ink); font: inherit; font-size: 12px; font-variant-numeric: tabular-nums; }
.ak-local-span-split { display: grid; grid-template-columns: minmax(0, 1fr) minmax(184px, 26%); align-items: start; }
.ak-local-span-inspection { min-width: 0; border-inline-start: 1px solid var(--observe-line); padding-inline-start: 14px; margin-inline-start: 10px; }
@container (max-width: 680px) {
  .ak-local-span-split { grid-template-columns: minmax(0, 1fr); gap: 14px; }
  .ak-local-span-inspection { border-inline-start: 0; margin-inline-start: 0; padding-inline-start: 0; border-top: 1px solid var(--observe-line); padding-top: 12px; }
  .ak-local-trajectory .ak-trace-span-scroll { max-height: 46vh; }
}
@container (max-width: 440px) {
  .ak-local-trajectory .ak-trace-span-table { min-width: 335px; }
  .ak-local-trajectory .ak-trace-span-table[data-service] { min-width: 430px; }
  .ak-trace-span-name { gap: 2px; }
  .ak-trace-span-scale small, .ak-trace-span-self { margin-inline-start: 0; }
}
`;
