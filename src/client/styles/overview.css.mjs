export default String.raw`
[data-studio-page="overview"] {
  container: studio-overview / inline-size;
  --studio-page-inline-padding: clamp(16px, 2.1vw, 32px);
  --studio-page-title-size: 24px;
  --studio-page-title-line-height: 36px;
}
[data-studio-page="overview"] .studio-page { --studio-page-max-width: clamp(860px, 74cqi, 1160px); }
[data-studio-page="overview"] [data-studio-header] { flex-wrap: wrap; }
.studio-overview { color: var(--agent-body); font-size: 14px; line-height: 1.55; }
.studio-overview :is(h2, p, ol), .studio-overview-actions button { margin: 0; }
.studio-overview h2 { color: var(--agent-heading); font-size: 16px; line-height: 24px; font-weight: 600; }
.studio-overview :is(button, summary), .studio-overview-actions button {
  color: inherit; cursor: pointer; font: inherit; background: transparent; border: none; padding: 0;
}
.studio-overview :is(button, summary):focus-visible, .studio-overview-actions button:focus-visible {
  outline: 2px solid var(--agent-blue); outline-offset: 2px;
}
.studio-overview button:disabled { cursor: default; opacity: .6; }
.studio-overview svg, .studio-overview-actions svg { flex: none; }
.studio-overview-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.studio-overview-actions button, .studio-overview .studio-overview-row-action {
  display: inline-flex; align-items: center; justify-content: center; flex: none; gap: 6px;
  min-height: 34px; border: 1px solid var(--agent-outline); border-radius: 9px; padding: 5px 12px;
  color: var(--agent-body); font-size: 13px; font-weight: 500; line-height: 20px;
}
.studio-overview-actions button:hover, .studio-overview .studio-overview-row-action:enabled:hover { background: var(--agent-hover); }
.studio-overview-actions button[data-primary] {
  background: var(--dsw-alias-button-primary-fill); border-color: transparent; color: var(--dsw-alias-label-primary-foreground);
}
.studio-overview-actions button[data-primary]:hover { background: var(--dsw-alias-button-primary-hover); }
.studio-overview-panel, .studio-overview-metrics, .studio-overview .studio-start-card {
  min-width: 0; border: 1px solid var(--agent-outline); border-radius: 16px; background: var(--agent-panel);
}
.studio-overview-metrics {
  display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); margin-bottom: 16px; padding: 8px;
}
.studio-overview-metrics > * { min-width: 0; position: relative; text-align: start; }
.studio-overview .studio-overview-metrics > * { padding: 10px clamp(12px, 1.6cqi, 24px); border-radius: 10px; }
.studio-overview-metrics > * + *::before {
  content: ""; position: absolute; inset: 14px auto 14px 0; border-inline-start: 1px solid var(--agent-divider);
}
.studio-overview-metrics button:hover { background: var(--agent-hover); }
.studio-overview-metrics span { display: flex; align-items: center; gap: 4px; color: var(--agent-caption); font-size: 13px; }
.studio-overview-metrics strong {
  display: block; margin-top: 4px; font-size: 24px; line-height: 32px; font-weight: 600; font-variant-numeric: tabular-nums; color: var(--agent-heading);
}
.studio-overview-grid { display: grid; grid-template-columns: minmax(0, 1.55fr) minmax(310px, 1fr); gap: 16px; }
.studio-overview-column { min-width: 0; display: grid; align-content: start; gap: 16px; }
.studio-overview-panel { padding: 18px 20px; }
.studio-overview-panel-heading, .studio-overview-health-row, .studio-overview .studio-start-checks > summary {
  display: flex; justify-content: space-between; align-items: center; gap: 12px;
}
.studio-overview-panel-heading { margin-bottom: 10px; }
.studio-overview-period { font-size: 13px; color: var(--agent-caption); }
.studio-overview .studio-overview-link {
  display: inline-flex; align-items: center; gap: 3px; flex: none; color: var(--agent-caption); font-size: 13px;
  line-height: 20px; min-height: 26px; border-radius: 4px;
}
.studio-overview .studio-overview-link:hover, .studio-overview-health-row .studio-overview-link,
.studio-overview-compact-empty .studio-overview-link { color: var(--agent-blue-text); }
.studio-overview-health-row { font-size: 13px; min-height: 38px; }
.studio-overview-health-row > span:first-child { color: var(--agent-caption); }
.studio-overview-cloud, .studio-overview-native { padding: 14px 16px; margin-top: 12px; border-radius: 12px; }
.studio-overview-cloud {
  border: 1px solid color-mix(in srgb, var(--agent-blue) 20%, var(--agent-panel));
  background: color-mix(in srgb, var(--agent-blue-wash) 55%, var(--agent-panel));
}
.studio-overview-native { background: var(--agent-surface); }
.studio-overview-cloud strong, .studio-overview-native strong { display: flex; align-items: center; gap: 8px; font-weight: 600; color: var(--agent-heading); }
.studio-overview-cloud strong svg { color: var(--agent-blue); }
.studio-overview-cloud p, .studio-overview-native p, .studio-overview-guide-list p { margin-top: 5px; font-size: 13px; line-height: 21px; }
.studio-overview-cloud .studio-overview-link { margin-top: 8px; color: var(--agent-blue-text); font-weight: 500; }
.studio-overview-cloud .studio-overview-link:hover, .studio-overview-health-row .studio-overview-link:hover,
.studio-overview-compact-empty .studio-overview-link:hover { text-decoration: underline; text-underline-offset: 3px; }
.studio-start-checks { margin-top: 16px; padding-top: 12px; border-top: 1px solid var(--agent-divider); color: var(--agent-caption); font-size: 13px; }
.studio-start-checks > summary { min-height: 24px; }
.studio-start-checks > summary:hover { color: var(--agent-heading); }
.studio-start-checks > summary::-webkit-details-marker { display: none; }
.studio-start-checks[open] > summary svg { transform: rotate(90deg); }
.studio-overview-agent-row, .studio-overview-activity-row, .studio-overview-guide-list li,
.studio-overview .studio-overview-agent-detail { min-width: 0; display: flex; align-items: center; gap: 12px; text-align: start; }
.studio-overview-agent-row, .studio-overview-activity-row, .studio-overview-guide-list li { padding: 12px 0; }
.studio-overview-agent-row:last-child, .studio-overview-activity-row:last-child { padding-bottom: 4px; }
.studio-overview-agent-row + .studio-overview-agent-row, .studio-overview-activity-row + .studio-overview-activity-row,
.studio-overview-guide-list li + li { border-top: 1px solid var(--agent-divider); }
.studio-overview .studio-overview-agent-detail { flex: 1; border-radius: 6px; }
.studio-overview-agent-detail:enabled:hover strong { color: var(--agent-blue-text); }
.studio-overview-row-icon, .studio-overview-guide-number, .studio-start-card > span {
  display: grid; place-items: center; flex: none; width: 36px; height: 36px; border-radius: 11px; background: var(--agent-surface);
}
.studio-overview-agent-detail .studio-overview-row-icon, .studio-overview-guide-number, .studio-start-card > span {
  color: var(--agent-blue-text); background: var(--agent-blue-wash);
}
.studio-overview-row-main { flex: 1; min-width: 0; }
.studio-overview-row-main > * { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.studio-overview-row-main strong { color: var(--agent-heading); font-weight: 500; }
.studio-overview-row-meta, .studio-overview-schedule-time { color: var(--agent-caption); font-size: 12px; }
.studio-overview-row-meta { margin-top: 2px; }
.studio-overview .studio-overview-row-action { min-height: 28px; padding: 3px 10px; }
.studio-overview-compact-empty { min-height: 68px; display: grid; justify-items: center; align-content: center; gap: 6px; color: var(--agent-caption); font-size: 13px; }
.studio-overview-onboarding { margin-bottom: 18px; }
.studio-start-cards { margin-top: 12px; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
.studio-overview .studio-start-card { display: grid; grid-template-columns: auto 1fr auto; gap: 3px 12px; text-align: start; align-items: center; padding: 18px 16px; }
.studio-start-card:hover { border-color: var(--agent-blue); }
.studio-start-card > span { grid-area: 1 / 1 / 3; }
.studio-start-card > svg { grid-area: 1 / 3 / 3; color: var(--agent-caption); }
.studio-start-card strong, .studio-overview-guide-list strong { font-weight: 600; color: var(--agent-heading); }
.studio-start-card small, .studio-overview-guide-list p { font-size: 13px; color: var(--agent-caption); }
.studio-overview-guide-list { padding: 0; list-style: none; }
.studio-overview-guide-list li { align-items: flex-start; }
.studio-overview-guide-number { font-size: 12px; font-weight: 600; width: 24px; height: 24px; border-radius: 50%; }
@container studio-overview (max-width: 805px) {
  .studio-overview-grid { grid-template-columns: 1fr; }
  .studio-overview .studio-start-card { padding: 14px 12px; gap: 6px; }
  .studio-start-card > span { grid-area: 1 / 1; }
  .studio-start-card > svg { grid-area: 1 / 3; }
  .studio-start-card small { grid-column: 1 / -1; }
  .studio-overview-column { display: contents; }
  .studio-overview-column:last-child > :first-child { order: -1; }
}
@container studio-overview (max-width: 620px) {
  .studio-start-cards { grid-template-columns: 1fr; gap: 8px; }
  .studio-overview .studio-start-card { padding: 10px 14px; gap: 1px 10px; }
  .studio-start-card > span, .studio-start-card > svg { grid-row: 1 / 3; }
  .studio-start-card small { grid-column: 2; }
  .studio-overview-metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .studio-overview-metrics > :nth-child(odd)::before { display: none; }
  .studio-overview-panel { padding: 16px; }
  .studio-overview-actions { gap: 6px; }
  .studio-overview-actions button { padding-inline: 9px; }
}
@container studio-overview (max-width: 410px) {
  .studio-overview-actions svg, .studio-overview-agent-row .studio-overview-row-icon { display: none; }
  .studio-overview-agent-row, .studio-overview-activity-row { gap: 8px; }
  .studio-overview .studio-overview-metrics > * { padding-inline: 8px; }
}
@media (pointer: coarse) {
  .studio-overview-actions button, .studio-overview .studio-overview-link,
  .studio-overview .studio-overview-row-action, .studio-overview .studio-start-checks > summary { min-height: 44px; }
}
`;
