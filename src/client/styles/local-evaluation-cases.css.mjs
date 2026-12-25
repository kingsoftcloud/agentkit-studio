export default String.raw`
.ak-set-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 12px; }
.ak-local-evaluation table[aria-label="评测集"] { width: 100%; min-width: 620px; table-layout: fixed; }
.ak-local-evaluation table[aria-label="评测集"] :is(th, td):nth-child(2),
.ak-local-evaluation table[aria-label="评测集"] :is(th, td):nth-child(3) { width: 12%; }
.ak-local-evaluation table[aria-label="评测集"] :is(th, td):last-child { width: 174px; }
.ak-eval-case-heading .af-select.ak-set-choice { width: auto; max-width: 100%; min-width: 0; margin-inline-end: auto; }
.ak-eval-case { display: grid; gap: 14px; container-type: inline-size; font-size: 13px; color: var(--observe-ink); }
.ak-eval-case > .studio-tabs { margin-bottom: 0; }
.ak-eval-case :is(h3,h4,p,pre,dl,dd) { margin: 0; }
.ak-eval-case h3 { font-size: 14px; font-weight: 600; }
.ak-eval-case h4 { font-size: 12px; font-weight: 600; }
.ak-eval-run-summary, .ak-eval-case-results { display: grid; min-width: 0; gap: 12px; }
.ak-eval-run-summary { padding: 14px 16px; border: 1px solid var(--observe-line); border-radius: 7px; }
.ak-eval-run-metrics, .ak-eval-run-facts { display: grid; gap: 10px 16px; }
.ak-eval-run-metrics { grid-template-columns: repeat(4, minmax(0, 1fr)); padding-bottom: 12px; border-bottom: 1px solid var(--observe-line); }
.ak-eval-run-facts { grid-template-columns: repeat(auto-fit, minmax(min(100%, 210px), 1fr)); }
.ak-eval-run-summary dt { color: var(--observe-secondary); font-size: 12px; }
.ak-eval-run-summary dd { overflow-wrap: anywhere; }
.ak-eval-run-metrics dd { margin-top: 3px; font-size: 17px; font-weight: 600; font-variant-numeric: tabular-nums; }
.ak-eval-run-facts > div { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 7px; align-items: baseline; }
.ak-eval-case-heading, .ak-eval-case section > header { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 12px; min-width: 0; }
.ak-eval-case-heading strong { overflow-wrap: anywhere; }
.ak-eval-case-heading small, .ak-eval-case section > header > :is(span,code), .ak-eval-note { font-size: 12px; color: var(--observe-secondary); line-height: 1.6; }
.ak-eval-case-list { table-layout: fixed; }
.ak-eval-case-list tbody tr { cursor: pointer; }
.ak-eval-case-list tbody tr:is(:hover,:focus-within) { background: var(--observe-page); }
.ak-eval-case .ak-eval-case-link { display: block; max-width: 100%; white-space: normal; }
.ak-eval-back::before { content: '‹'; margin-inline-end: 5px; }
.ak-eval-preview { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; white-space: pre-line; overflow: hidden; overflow-wrap: anywhere; }
.ak-eval-source { color: var(--observe-secondary); font-size: 11px; }
.ak-eval-case section > header code { overflow-wrap: anywhere; }
.ak-eval-case .ak-eval-error { color: light-dark(#a52f27,#ffa8a4); }
.ak-eval-sample, .ak-eval-checks, .ak-eval-io, .ak-eval-trace { display: grid; min-width: 0; gap: 11px; }
.ak-eval-input, .ak-eval-comparison > *, .ak-eval-sample { min-width: 0; padding: 14px 16px; border: 1px solid var(--observe-line); border-radius: 8px; }
.ak-eval-input { display: grid; gap: 10px; background: var(--observe-page); }
:is(.ak-eval-io, .ak-eval-assertion-pair) .ak-eval-value pre { padding: 0; background: transparent; }
.ak-eval-io h4 { font-size: 13px; line-height: 20px; }
.ak-eval-comparison .ak-eval-output { border-color: var(--observe-selection-border); background: var(--observe-selection); }
.ak-eval-comparison .ak-eval-output h4 { color: var(--observe-primary-ink); }
.ak-eval-sample > header { padding-bottom: 10px; border-bottom: 1px solid var(--observe-line); }
.ak-eval-sample > details { padding-top: 10px; border-top: 1px solid var(--observe-line); }
.ak-eval-checks { padding-block-start: 14px; border-top: 1px solid var(--observe-line); }
.ak-eval-value { display: grid; gap: 6px; min-width: 0; align-content: start; }
.ak-eval-output { min-width: 0; }
.ak-eval-output button { margin-top: 5px; }
.ak-eval-comparison, .ak-eval-assertion-pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.ak-eval-sample details pre { margin-top: 8px; font: 12px/1.6 ui-monospace, monospace; }
.ak-eval-sample-fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 360px), 1fr)); gap: 8px 24px; }
.ak-eval-sample-fields > div { display: grid; grid-template-columns: minmax(60px, 6em) minmax(0, 1fr); gap: 8px; }
.ak-eval-sample-fields.ak-set-rules > div { grid-template-columns: fit-content(55%) minmax(0, 1fr); gap: 16px; }
.ak-eval-sample-fields dt { color: var(--observe-secondary); }
.ak-eval-sample-fields :is(dd,dt) { overflow-wrap: anywhere; }
.ak-eval-sample summary, .ak-eval-checks summary { cursor: pointer; }
.ak-eval-checks > details { border: 1px solid var(--observe-line); border-radius: 5px; padding: 8px 11px; }
.ak-eval-checks summary { line-height: 1.7; }
.ak-eval-checks summary > :is(span,small) { margin-inline-start: 10px; }
.ak-eval-checks summary small, .ak-eval-checks details > code { font-size: 11px; color: var(--observe-secondary); }
.ak-eval-checks details > code { display: block; margin: 6px 0 10px; }
.ak-eval-assertion-pair { padding: 10px 0 4px; border-top: 1px solid var(--observe-line); }
.ak-eval-assertion-pair > * + * { padding-inline-start: 14px; border-inline-start: 1px solid var(--observe-line); }
.ak-eval-assertion-pair h4 { color: var(--observe-secondary); font-weight: 500; }
.ak-eval-assertion-pair pre { font: 13px/1.6 ui-monospace, monospace; }
@container (max-width: 560px) {
  .ak-eval-comparison, .ak-eval-assertion-pair { grid-template-columns: minmax(0, 1fr); }
  .ak-eval-assertion-pair > * + * { padding-inline-start: 0; border: 0; }
}
@container (max-width: 360px) { .ak-eval-run-metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
`;
