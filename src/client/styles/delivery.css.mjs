export default String.raw`
/* Build and deployment surfaces built on the shared af-* form primitives. */
[data-studio-delivery] { container-type: inline-size; container-name: studio-delivery; max-width: 960px; margin: 0 auto; color: var(--dsw-alias-label-primary); font-size: 14px; line-height: 22px; min-width: 0; }
[data-studio-delivery] [data-studio-heading] { margin-bottom: 20px; align-items: center; }
[data-studio-delivery] .af-section { padding: 0; margin-bottom: 24px; border: 0; }
[data-studio-delivery] .af-section-title { font-size: 13px; font-weight: 500; color: var(--dsw-alias-label-secondary); }
[data-studio-delivery] .af-section-head { margin-bottom: 8px; }
.ad-subject { margin-bottom: 28px; }
[data-studio-delivery] .ad-agent-picker { width: 180px; max-width: 100%; height: 32px; text-overflow: ellipsis; }
[data-delivery-step] > .af-section-head .af-section-title { display: inline-flex; align-items: center; gap: 10px; color: var(--dsw-alias-label-primary); font-size: 14px; }
.ad-step-number { display: inline-grid; place-items: center; box-sizing: border-box; width: 22px; height: 22px; border: .5px solid var(--dsw-alias-border-l3); border-radius: 50%; color: var(--dsw-alias-label-tertiary); font-size: 12px; font-weight: 400; }
.ad-step-number[data-current] { background: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-label-primary-foreground); border-color: transparent; }
.ad-step-number[data-done] { color: var(--dsw-alias-state-success-primary); border-color: var(--dsw-alias-border-l3); }
.ad-step-dimmed > .ad-panel > :is(.studio-srow,.studio-cfoot) { opacity: .55; }
[data-studio-delivery] .af-note { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.ad-panel { padding: 0 16px; border: .5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-xl,16px); }
.ad-panel > .af-row { box-sizing: border-box; min-height: 56px; padding: 12px 0; }
.ad-panel > .af-row:last-child { border-bottom: 0; }
[data-studio-delivery] .af-row-title { font-size: 14px; line-height: 22px; }
[data-studio-delivery] .af-row-desc { font-size: 12px; line-height: 18px; }
[data-studio-delivery] .af-row-control { min-width: 0; max-width: min(55%,360px); }
[data-studio-delivery] .af-row-control :is(.af-select,.af-input) { height: 32px; max-width: 360px; min-width: 0; width: 100%; text-overflow: ellipsis; }
[data-studio-delivery] .af-btn { height: 32px; padding: 0 12px; border-radius: 12px; font-size: 13px; }
[data-studio-delivery] .af-btn[data-size="sm"] { height: 28px; padding: 0 10px; border-radius: 8px; font-size: 12px; }
[data-studio-delivery] .af-btn.ad-build-primary[data-variant="primary"]:disabled { background: var(--dsw-alias-button-primary-fill,#0b0b0d) !important; color: var(--dsw-alias-label-primary-foreground,#fff) !important; }
[data-studio-delivery] .af-btn[data-variant="ghost"] { border-color: transparent; background: transparent; }
[data-studio-delivery] .studio-cfoot { justify-content: flex-end; margin: 0 -16px; padding: 12px 16px; }
.ad-panel > :is(.af-details,.ad-actions,.af-note) { margin-block: 12px; }
[data-studio-delivery] :is(.af-input,.af-select,.af-btn,.af-switch):focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)); outline-offset: 1px; }

/* static, non-editable values (fixed storage, runtime of the selected agent) */
.ad-value { font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-primary); text-align: right; }
.ad-value-sub { display: block; margin-top: 2px; font-size: 12px; color: var(--dsw-alias-label-tertiary); }
.ad-actions { display: flex; align-items: center; justify-content: flex-end; gap: 8px; flex-wrap: wrap; margin-top: 16px; }
.ad-rollback-picker { width: 260px; max-width: 100%; margin: 8px; }
.ad-head-actions { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }

/* build history */
.ad-table { width: 100%; border-collapse: collapse; font-size: 13px; }
.ad-table th { padding: 8px 12px; text-align: left; font-size: 12px; font-weight: 500; line-height: 18px; color: var(--dsw-alias-label-tertiary); border-bottom: .5px solid var(--dsw-alias-border-l2); background: transparent; }
.ad-table th:first-child { border-top-left-radius: var(--dsw-radius-sm,8px); }
.ad-table th:last-child { border-top-right-radius: var(--dsw-radius-sm,8px); }
.ad-table td { padding: 9px 12px; border-bottom: .5px solid var(--dsw-alias-border-l2); vertical-align: middle; }
.ad-table tr:last-child td { border-bottom: 0; }
.ad-table tr[data-selected="true"] td { background: var(--dsw-alias-interactive-bg-hover); }
.ad-table-cell-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.ad-table-scroll { overflow-x: auto; }
.ad-records-table { width: 100%; min-width: 640px; }
.ad-local-records { width: 100%; }
.ad-records-table td { vertical-align: middle; }
.ad-records-table .ad-record-actions { flex-wrap: nowrap; margin: 0; }
.ad-records-table .ad-record-title { font-size: 13px; }
.ad-records-table .ad-record-meta { display: block; max-width: 260px; }
.ad-record-scope > .studio-tabs { flex-wrap: wrap; gap: 4px; padding: 0; margin-bottom: 16px; background: transparent; }
.ad-record-scope > .studio-tabs > button { height: 28px; padding: 0 10px; border-radius: 8px; color: var(--dsw-alias-label-tertiary); font-size: 13px; }
/* This scope re-declares the tab label color after the generic .studio-tabs
   hover rule, so the neutral hover surface would otherwise land under the
   tertiary label. Restore the hover color with a matching scope. */
.ad-record-scope > .studio-tabs > button:not([aria-selected="true"]):hover { color: var(--dsw-alias-label-primary); }
.ad-record-scope > .studio-tabs > button[aria-selected="true"] { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-module-platform); box-shadow: none; }
.ad-radio { display: inline-flex; align-items: center; gap: 8px; white-space: nowrap; cursor: pointer; }

/* checked deployment plan */
.ad-preview { margin: 0 0 24px; padding: 16px 16px 0; border: .5px solid var(--dsw-alias-border-l2); border-radius: 16px; background: var(--dsw-alias-bg-layer-1); }
.ad-preview .af-summary { margin-bottom: 16px; }
.ad-checks { display: flex; flex-wrap: wrap; gap: 12px 24px; padding: 0; margin: 16px 0; list-style: none; font-size: 13px; }
.ad-preview-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 4px; font-size: 14px; font-weight: 500; }
.ad-warnings { margin: 10px 0 0; padding-left: 18px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
.ad-warnings > li + li { margin-top: 2px; }
.ad-warnings > li { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }

/* deployment records */
.ad-list { border: .5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md,12px); overflow: hidden; }
.ad-record { padding: 14px 16px; border-top: .5px solid var(--dsw-alias-border-l2); }
.ad-record:first-child { border-top: 0; }
.ad-record-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.ad-record-title { font-size: 14px; font-weight: 500; line-height: 22px; }
.ad-record-meta { margin: 4px 0 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); overflow-wrap: anywhere; }
.ad-record-failure { color: var(--dsw-alias-state-error-primary,#b42318); }
.ad-record-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 10px; }
.ad-detail { display: grid; grid-template-columns: max-content minmax(0,1fr); gap: 8px 20px; margin: 12px 0 0; padding: 12px 14px; border-radius: var(--dsw-radius-md,12px); background: var(--dsw-alias-bg-module-platform, var(--dsw-alias-bg-layer-2)); font-size: 12px; line-height: 18px; }
.ad-detail dt { color: var(--dsw-alias-label-tertiary); }
.ad-detail dd { margin: 0; overflow-wrap: anywhere; }
.ad-log { margin: 12px 0 0; padding: 12px 14px; max-height: 280px; overflow: auto; border-radius: var(--dsw-radius-md,12px); background: var(--dsw-alias-bg-module-platform, var(--dsw-alias-bg-layer-2)); white-space: pre-wrap; overflow-wrap: anywhere; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; line-height: 18px; }
.ad-pager { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 12px 16px; border-top: .5px solid var(--dsw-alias-border-l2); font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
.ad-pager-actions { display: flex; align-items: center; gap: 8px; }

/* Agent detail embeds Delivery inside its existing tab panel. */
[data-studio-delivery].ad-embedded {
  --ad-accent: var(--ak-agent-primary,#5370ff);
  --ad-accent-fill: color-mix(in srgb,var(--ad-accent) 88%,#1d2340);
  --ad-accent-label: color-mix(in srgb,var(--ad-accent),var(--dsw-alias-label-primary) 35%);
  --ad-accent-bg: var(--ak-agent-selection,color-mix(in srgb,var(--ad-accent) 9%,var(--dsw-alias-bg-layer-1)));
  --ad-surface: var(--ak-agent-surface,var(--dsw-alias-bg-layer-1));
  --ad-subtle: var(--ak-agent-page,var(--dsw-alias-bg-module-platform));
  --ad-line: var(--ak-agent-line,var(--dsw-alias-border-l2));
  max-width: none;
  margin: 0;
}
.ad-embedded .ad-delivery-progress { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 4px; margin: 0 0 22px; padding: 4px; border: 1px solid var(--ad-line); border-radius: 12px; background: var(--ad-subtle); list-style: none; }
.ad-embedded[data-guided-delivery] .ad-delivery-progress { grid-template-columns: repeat(3,minmax(0,1fr)); }
.ad-embedded .ad-delivery-progress li { display: flex; align-items: center; gap: 8px; min-width: 0; padding: 7px 12px; border: 1px solid transparent; border-radius: 8px; color: var(--dsw-alias-label-secondary); font-size: 13px; font-weight: 500; }
.ad-embedded .ad-delivery-progress li[aria-current="step"] { border-color: var(--ak-agent-blue-border,var(--ad-line)); background: var(--ad-accent-bg); color: var(--ad-accent-label); }
.ad-embedded .ad-progress-index { display: inline-grid; flex: none; place-items: center; width: 21px; height: 21px; border: 1px solid var(--dsw-alias-border-l3); border-radius: 50%; font-size: 11px; }
.ad-embedded li[aria-current="step"] .ad-progress-index { border-color: transparent; background: var(--ad-accent-fill); color: #fff; }
.ad-embedded .ad-step-number { display: none; }
.ad-embedded .af-section { margin-bottom: 20px; }
.ad-embedded .af-section-head { gap: 8px 12px; margin-bottom: 10px; }
.ad-embedded .af-section-title { color: var(--dsw-alias-label-primary); font-size: 14px; font-weight: 600; }
.ad-embedded .ad-panel, .ad-embedded .ad-preview { border-color: var(--ad-line); border-radius: 12px; background: var(--ad-surface); }
.ad-embedded .ad-panel > .af-row { min-height: 52px; padding-block: 10px; }
.ad-embedded .af-btn[data-variant="primary"]:not(:disabled) { --dsw-alias-button-primary-fill: var(--ad-accent-fill); --dsw-alias-button-primary-hover: var(--ak-agent-primary-hover,#4261e8); --dsw-alias-label-primary-foreground: #fff; }
.ad-embedded .af-switch input:checked { background: var(--ad-accent-fill); }
.ad-embedded .ad-radio input { accent-color: var(--ad-accent-fill); }
.ad-embedded .ad-record-header-actions .af-switch { font-size: 12px; }
.ad-embedded :is(.ad-table-scroll,.ad-local-records) { border: 1px solid var(--ad-line); border-radius: 10px; background: var(--ad-surface); }
.ad-embedded .studio-tbl th { padding-block: 10px; background: var(--ad-subtle); color: var(--dsw-alias-label-secondary); font-size: 12px; font-weight: 500; }
.ad-embedded .studio-tbl td { padding-block: 10px; }
.ad-embedded .studio-tbl tbody tr:last-child td { border-bottom: 0; }
.ad-embedded .studio-tbl [data-selected="true"] td { background: var(--ad-accent-bg); }
.ad-embedded .ad-table-scroll + .ad-pager { border-top: 0; padding-inline: 0; }

@container studio-delivery (max-width: 820px) {
  [data-studio-delivery] .af-row { flex-wrap: wrap; gap: 6px; }
  [data-studio-delivery] .af-row-control { width: 100%; max-width: 100%; justify-content: flex-start; }
  [data-studio-delivery] .af-row-control .af-select,
  [data-studio-delivery] .af-row-control .af-input { width: 100%; min-width: 0; }
  [data-studio-delivery] .af-value { text-align: left; }
  [data-studio-delivery] .af-section-head { flex-wrap: wrap; }
  [data-studio-delivery] .ad-actions { justify-content: flex-start; }
  [data-studio-delivery] .ad-head-actions { width: 100%; justify-content: space-between; }
}
@container studio-delivery (max-width: 640px) {
  .ad-detail { grid-template-columns: minmax(0,1fr); }
  .ad-table { font-size: 12px; }
  .ad-table th, .ad-table td { padding: 8px; }
  .ad-pager { flex-direction: column; align-items: flex-start; }
}
`;
