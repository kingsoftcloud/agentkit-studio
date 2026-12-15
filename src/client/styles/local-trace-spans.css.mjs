export default String.raw`
.ak-span-message { display: grid; min-width: 0; gap: 4px; }
.ak-span-message h4 { margin: 0; font-size: 12px; font-weight: 600; }
.ak-span-message-text { margin: 0; padding: 7px 9px; border-radius: 4px; background: var(--observe-page); color: var(--observe-ink); font-size: 12px; line-height: 1.6; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; max-height: 32vh; overflow-y: auto; }
.ak-span-message-note { margin: 0; font-size: 11px; line-height: 1.5; color: var(--observe-secondary); overflow-wrap: anywhere; }
.ak-span-message-note button { margin-inline-start: 6px; }
.ak-local-trajectory { min-width: 0; container-type: inline-size; color: var(--observe-ink); font: inherit; font-size: 12px; font-variant-numeric: tabular-nums; }
.ak-local-span-split { display: grid; grid-template-columns: minmax(0, 1fr) minmax(184px, 26%); align-items: start; }
.ak-local-span-scroll { min-width: 0; max-height: 66vh; overflow: auto; }
.ak-local-span-inspection { min-width: 0; border-inline-start: 1px solid var(--observe-line); padding-inline-start: 14px; margin-inline-start: 10px; }
.ak-local-span-table { width: 100%; table-layout: fixed; border-collapse: separate; border-spacing: 0; font-size: inherit; text-align: start; }
.ak-local-span-table th, .ak-local-span-table td { padding: 5px 6px; border-bottom: 1px solid var(--observe-line); box-sizing: border-box; }
.ak-local-span-table th { height: 30px; position: sticky; top: 0; z-index: 1; background: var(--observe-page); text-align: start; font-weight: 500; color: var(--observe-muted); white-space: nowrap; }
.ak-local-span-table th:first-child { width: 45%; }
.ak-local-span-table th:nth-child(3) { width: 93px; }
.ak-local-span-table[data-service] th:first-child { width: 37%; }
.ak-local-span-table[data-service] th:last-child { width: 18%; }
.ak-local-span-table th small { margin-inline-start: 5px; font-size: 10px; }
.ak-local-span-table td { height: 35px; vertical-align: middle; color: var(--observe-secondary); }
.ak-local-span-table tr[data-depth] { cursor: pointer; }
.ak-local-span-table tbody tr[data-depth]:hover { background: var(--observe-page); }
.ak-local-span-table tbody tr[data-selected] { background: var(--observe-selection); }
.ak-local-span-table tbody tr[data-selected] td:first-child { box-shadow: inset 2px 0 var(--observe-primary); }
.ak-local-span-table td time { white-space: nowrap; font-size: 11px; }
.ak-local-span-service { white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
.ak-local-span-name { display: flex; align-items: center; gap: 4px; min-width: 0; padding-inline-start: min(calc(var(--depth) * 12px), 35%); }
.ak-local-span-name > button { margin: 0; padding: 0; border: 0; border-radius: 3px; background: transparent; font: inherit; color: var(--observe-ink); cursor: pointer; }
.ak-local-span-name > button:focus-visible, .ak-local-span-pager button:focus-visible { outline: 2px solid var(--observe-primary); outline-offset: 1px; }
button.ak-local-span-toggle, .ak-local-span-leaf { flex: none; width: 16px; height: 24px; display: grid; place-items: center; box-sizing: border-box; }
button.ak-local-span-toggle:hover { background: var(--observe-line); }
.ak-local-span-toggle i { width: 6px; height: 6px; border: solid var(--observe-muted); border-width: 1.5px 1.5px 0 0; transform: rotate(45deg); }
.ak-local-span-toggle[aria-expanded="true"] i { transform: translateY(-1px) rotate(135deg); }
.ak-local-span-leaf::before { content: ''; height: 1px; width: 7px; background: var(--observe-muted); opacity: .65; }
.ak-local-span-select { min-width: 0; text-align: start; }
.ak-local-span-select strong { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.ak-local-span-kind { flex: none; max-width: 42%; white-space: nowrap; text-overflow: ellipsis; overflow: hidden; font-size: 9px; font-weight: 500; line-height: 15px; padding-inline: 4px; border-radius: 3px; color: light-dark(#6546a0, #cdb7ff); background: light-dark(#f0ebfa,#352b48); }
.ak-local-span-kind[data-kind="TOOL"] { color: light-dark(#167351,#76dcb0); background: light-dark(#e1f6ed,#183d31); }
.ak-local-span-kind[data-kind="AGENT"] { color: var(--observe-primary); background: color-mix(in srgb,var(--observe-primary) 10%,transparent); }
.ak-local-span-kind[data-kind="STEP"] { color: var(--observe-secondary); background: var(--observe-page); }
.ak-local-span-error { color: light-dark(#c73737,#ff9898); font-size: 11px; flex: none; }
.ak-local-span-scale, .ak-local-span-values { display: flex; align-items: baseline; justify-content: space-between; gap: 4px 8px; flex-wrap: wrap; }
.ak-local-span-scale small { color: var(--observe-muted); }
.ak-local-waterfall { --bar: var(--observe-primary); padding: 2px 0; }
.ak-local-waterfall[data-kind="STEP"] { --bar: light-dark(#7886a0,#a5b1c9); }
.ak-local-waterfall[data-kind="LLM"] { --bar: light-dark(#8557cc,#b99af5); }
.ak-local-waterfall[data-kind="TOOL"] { --bar: light-dark(#17936b,#54d7ae); }
.ak-local-span-values { justify-content: flex-start; font-size: 11px; line-height: 16px; white-space: nowrap; }
.ak-local-span-values > span:first-child { color: var(--observe-ink); font-weight: 500; }
.ak-local-span-self { margin-inline-start: auto; color: var(--observe-secondary); }
.ak-local-span-track { position: relative; height: 6px; margin-top: 4px; border-radius: 2px; overflow: hidden; background: color-mix(in srgb,var(--observe-muted) 14%,transparent); }
.ak-local-span-track::after { content: ''; position: absolute; inset: 0; background: repeating-linear-gradient(90deg,transparent 0 calc(25% - 1px),var(--observe-surface) calc(25% - 1px) 25%); opacity: .45; }
.ak-local-span-track i { position: absolute; top: 0; height: 100%; max-width: 100%; min-width: 2px; border-radius: 2px; background: var(--bar); }
.ak-local-waterfall[data-estimated] i { background-image: repeating-linear-gradient(120deg,transparent 0 4px,#ffffff50 4px 6px); }
.ak-local-span-pager { display: flex; align-items: center; justify-content: flex-end; flex-wrap: wrap; gap: 8px; color: var(--observe-muted); font-size: 11px; }
.ak-local-span-pager button { border: 1px solid var(--observe-line); border-radius: 4px; background: var(--observe-surface); color: var(--observe-secondary); font: inherit; cursor: pointer; }
.ak-local-span-pager button:disabled { opacity: .5; cursor: default; }
@container (max-width: 680px) {
  .ak-local-span-split { grid-template-columns: minmax(0, 1fr); gap: 14px; }
  .ak-local-span-inspection { border-inline-start: 0; margin-inline-start: 0; padding-inline-start: 0; border-top: 1px solid var(--observe-line); padding-top: 12px; }
  .ak-local-span-scroll { max-height: 46vh; }
}
@container (max-width: 440px) {
  .ak-local-span-table { min-width: 335px; }
  .ak-local-span-table[data-service] { min-width: 430px; }
  .ak-local-span-name { gap: 2px; }
  .ak-local-span-scale small, .ak-local-span-self { margin-inline-start: 0; }
}
`;
