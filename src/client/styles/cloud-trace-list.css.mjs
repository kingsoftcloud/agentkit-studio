export default String.raw`
.ak-cloud-traces .ak-observe-workbench-toolbar > select { width: auto; min-width: 100px; }
.ak-cloud-trace-abnormal { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; font-size: 12px; }
.ak-cloud-trace-abnormal input { margin: 0; accent-color: var(--agent-blue-text); }
.ak-cloud-scope { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; font-size: 12px; color: var(--agent-caption); }
.ak-cloud-scope span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ak-cloud-scope button { flex: none; }
.ak-cloud-trace-search { display: flex; position: relative; margin-inline-start: auto; width: min(230px, 100%); }
.ak-cloud-trace-search .af-input { width: 100%; padding-inline-end: 35px; }
.ak-cloud-trace-search button { position: absolute; inset: 1px 1px 1px auto; display: grid; place-items: center; width: 32px; border: 0; border-radius: var(--studio-button-radius, 6px); background: transparent; cursor: pointer; }
.ak-cloud-traces .ak-workbench-table-scroll { max-width: 100%; overflow-x: auto; }
.ak-cloud-traces .ak-observe-table .studio-tbl { width: 100%; min-width: 710px; table-layout: fixed; }
.ak-cloud-traces th:first-child { width: 22%; }
.ak-cloud-traces th:nth-last-child(-n+2) { width: 18%; }
.ak-cloud-traces .ak-cloud-session-table th:first-child { width: 44%; }
.ak-cloud-traces .ak-cloud-session-table th:nth-last-child(-n+2) { width: 28%; }
.ak-cloud-session-title { max-width: min(30vw, 310px); }
.ak-observed-session h2 { margin: 0; font-size: 14px; line-height: 20px; font-weight: 600; }
.ak-observed-session .ak-workbench-card { container-type: inline-size; padding: 16px 20px; border: 1px solid var(--workbench-divider); border-radius: 10px; }
.ak-observed-session > .ak-workbench-row { margin: 24px 0 12px; gap: 8px 14px; }
.ak-session-facts { display: grid; grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); gap: 10px 24px; margin: 14px 0 0; font-size: 12px; line-height: 20px; }
.ak-session-facts > div { display: grid; grid-template-columns: 72px minmax(0, 1fr); gap: 10px; }
.ak-session-facts dt { color: var(--agent-caption); }
.ak-session-facts dd { margin: 0; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
@container (max-width: 680px) { .ak-session-facts { grid-template-columns: 1fr; } }
.ak-cloud-session-hint { flex: 1; color: var(--agent-caption); font-size: 12px; }
.ak-cloud-traces td { overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
.ak-cloud-traces td small, .ak-cloud-trace-link { display: block; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ak-cloud-traces td small { color: var(--agent-caption); line-height: 1.5; }
.ak-cloud-trace-link { background: transparent; border: 0; padding: 2px 0; font: inherit; text-align: start; cursor: pointer; color: var(--agent-blue-text); }
.ak-cloud-trace-link:hover { text-decoration: underline; }
.ak-cloud-id { display: flex; align-items: center; gap: 4px; }
.ak-cloud-copy { border-radius: var(--studio-button-radius, 6px); flex: none; padding: 2px; border: none; background: transparent; color: var(--agent-caption); cursor: pointer; opacity: 0; }
.ak-cloud-traces tr:hover .ak-cloud-copy, .ak-cloud-copy:focus-visible { opacity: 1; }
.ak-cloud-traces th { white-space: nowrap; }
.ak-cloud-traces th[aria-sort] { color: var(--agent-blue-text); }
.ak-cloud-traces th .ak-agent-table-filter, .ak-cloud-traces th .ak-agent-table-sort { vertical-align: middle; }
.ak-cloud-tokens { cursor: help; font-variant-numeric: tabular-nums; }
.ak-cloud-traces [data-tone="active"] { --status-dot: var(--agent-blue); }
.ak-cloud-traces [data-anomaly="QUALITY_ANOMALY"] { color: var(--agent-warn-text) !important; }
.ak-cloud-traces [data-anomaly="SYSTEM_FAILURE"] { color: var(--agent-danger-text) !important; }
.ak-cloud-trace-message { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 10px; padding: 24px 12px; color: var(--agent-caption); }
.ak-cloud-trace-message[role="alert"] { color: var(--agent-danger-text); }
@media (max-width: 680px) {
  .ak-cloud-trace-search { flex: 1 1 140px; }
}
`;
