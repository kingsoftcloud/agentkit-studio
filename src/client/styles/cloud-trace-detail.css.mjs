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
.ak-cloud-trace-crumb { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.ak-cloud-trace-crumb::before { content: '›'; color: var(--observe-muted); padding-inline-end: 8px; }
.ak-cloud-trace-detail > p { margin: 0; color: var(--observe-secondary); }
.ak-cloud-trace-detail [role="alert"] { color: var(--observe-ink); }
.ak-cloud-trace-detail .ak-trace-span-scroll { max-height: none; border: 1px solid var(--observe-line); border-radius: 8px; }
.ak-cloud-trace-detail .ak-trace-span-table { min-width: 632px; }
.ak-cloud-trace-detail .ak-trace-span-table :is(th, td) { padding: 8px 12px; }
.ak-cloud-trace-detail .ak-trace-span-table th:first-child { width: 36%; }
.ak-cloud-trace-detail .ak-trace-span-table th:nth-child(2) { width: 82px; }
.ak-cloud-trace-detail .ak-trace-span-table th:nth-child(3) { width: auto; }
.ak-cloud-trace-detail .ak-trace-span-table th:last-child { width: 156px; }
.ak-cloud-trace-detail .ak-trace-span-table tr:last-child td { border-bottom: 0; }
.ak-cloud-trace-detail tr[data-depth] { cursor: default; }
.ak-cloud-span-inspector { container-type: inline-size; min-width: 0; padding: 16px 20px; border: 1px solid var(--observe-line); border-radius: 8px; }
.ak-cloud-span-inspector h4 { margin: 0; font-size: inherit; overflow-wrap: anywhere; }
.ak-cloud-span-inspector header button { flex: none; }
.ak-cloud-span-inspector dl { margin: 12px 0; line-height: 20px; }
.ak-cloud-span-inspector dl:first-of-type { display: flex; flex-wrap: wrap; gap: 8px 32px; }
.ak-cloud-span-inspector dl:first-of-type > div { display: flex; gap: 8px; }
.ak-cloud-span-inspector dl + dl {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px 24px;
  padding-top: 12px;
  border-top: 1px solid var(--observe-line);
}
@container (max-width: 684px) {
  .ak-cloud-span-inspector dl + dl { grid-template-columns: minmax(0, 1fr); }
}
.ak-cloud-span-inspector dt { color: var(--observe-muted); }
.ak-cloud-span-inspector dd { margin: 0; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
.ak-cloud-span-content { display: grid; gap: 10px; margin-top: 12px; }

.ak-span-dialog { width: min(800px, calc(100% - 40px)); max-width: none; max-height: min(720px, calc(100dvh - 56px)); overflow: hidden; margin: auto; padding: 0; border: 0; border-radius: 12px; color: var(--observe-ink); background: var(--observe-surface); box-shadow: 0 14px 48px #10172826; font: inherit; }
.ak-span-dialog::backdrop { background: rgba(21, 28, 47, .36); }
.ak-span-shell { display: flex; flex-direction: column; box-sizing: border-box; max-height: inherit; padding: 0 24px; }
.ak-span-shell > header, .ak-span-shell > footer { flex: none; display: flex; align-items: center; justify-content: space-between; padding: 16px 0; gap: 12px; }
.ak-span-shell > header { border-bottom: 1px solid var(--observe-line); }
.ak-span-shell h3 { font-size: 15px; line-height: 20px; font-weight: 600; margin: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ak-span-shell > footer { border-top: 1px solid var(--observe-line); justify-content: flex-end; }
.af-btn.ak-span-close { padding: 0 4px; font-size: 20px; line-height: 20px; }
.ak-span-shell > .studio-tabs { flex: none; margin: 20px 0; align-self: flex-start; }
.ak-span-body { container-type: inline-size; font-size: 12px; flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior-y: contain; padding: 0 2px 20px; }
/* Keep the dialog on one scroll surface, including long inputs and outputs. */
.ak-span-body .ak-cloud-span-content { grid-template-columns: minmax(0, 1fr); }
.ak-span-body .ak-cloud-span-content pre { max-height: none; overflow: visible; }
.ak-span-body dl { margin: 0; display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 12px 26px; line-height: 22px; }
.ak-span-body dl > div { display: grid; grid-template-columns: 94px minmax(0,1fr); gap: 8px; }
.ak-span-body dt { color: var(--observe-muted); }
.ak-span-body dd { margin: 0; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
.ak-span-body [aria-label="属性"] dl > div:nth-child(-n+2) { grid-column: 1/-1; }
.ak-span-body .ak-cloud-span-link { margin-top: 12px; }
.ak-span-empty { display: grid; justify-items: center; color: var(--observe-muted); }
.ak-span-empty .ak-empty-illustration { zoom: .75; }
@media (max-height: 480px) {
  .ak-span-dialog { max-height: calc(100dvh - 24px); }
  .ak-span-shell > header, .ak-span-shell > footer { padding-block: 8px; }
  .ak-span-shell > .studio-tabs { margin-block: 8px; }
  .ak-span-body { padding-bottom: 8px; }
}
@media (max-width: 690px) {
  .ak-span-shell { padding: 0 16px; }
  .ak-span-body dl { grid-template-columns: minmax(0,1fr); gap: 8px; }
}
`;
