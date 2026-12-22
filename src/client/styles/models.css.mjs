export default String.raw`
[data-shortcut-modal="settings"] > div:has(.ak-models) {
  padding-block-end: 0;
  scroll-padding-block: 56px 82px;
}
.ak-models {
  --accent: var(--studio-settings-accent, #495fdf);
  --link: var(--studio-settings-link, #4056d3);
  --success: #137656;
  --surface: var(--dsw-alias-bg-layer-2);
  --line: color-mix(in srgb, var(--dsw-alias-label-primary) 9%, transparent);
  --border: color-mix(in srgb, var(--dsw-alias-label-primary) 14%, transparent);
  --muted: var(--dsw-alias-label-secondary);
  --faint: color-mix(in srgb, var(--dsw-alias-label-primary) 3%, var(--surface));
  --tint: color-mix(in srgb, var(--accent) 9%, var(--surface));
  container-type: inline-size; color: var(--dsw-alias-label-primary); font-size: 13px;
  line-height: 1.55; overflow-wrap: anywhere;
}
body[data-ds-dark-theme] .ak-models { --link: var(--studio-settings-link, #a2b2ff); --success: #5cd8ac; }
.ak-models fieldset { border: 0; min-width: 0; padding: 0; margin: 0; }
.ak-models :is(.ak-line, .ak-row, .ak-option) { display: flex; align-items: center; gap: 10px; min-width: 0; }
.ak-models .ak-flex { min-width: 0; flex: 1; }
.ak-models .ak-muted, .ak-models .ak-url, .ak-models .ak-ready { color: var(--muted); font-size: 12px; font-weight: 400; }
.ak-models .ak-url, .ak-models .ak-title { white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
.ak-models .ak-ready { display: inline-flex; align-items: center; gap: 3px; color: var(--success); }
.ak-models strong { font-weight: 500; font-size: 13px; }
.ak-models .ak-btn, .ak-models input:not([type=checkbox]), .ak-models .ak-select select {
  color: inherit; font: inherit; border: 1px solid var(--border); background: var(--surface);
  border-radius: 7px; padding: 6px 11px; min-width: 0; box-sizing: border-box;
}
.ak-models input:not([type=checkbox]), .ak-models .ak-select select { height: 34px; width: 100%; }
.ak-models .ak-select { position: relative; display: flex; min-width: 0; }
.ak-models .ak-select select { appearance: none; cursor: pointer; padding-right: 32px; text-overflow: ellipsis; }
.ak-models .ak-select > svg { position: absolute; right: 10px; top: 50%; transform: translateY(-50%); pointer-events: none; color: var(--muted); }
.ak-models input[readonly] { background: var(--faint); color: var(--muted); }
.ak-models .ak-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 4px; cursor: pointer;
  white-space: nowrap; font-weight: 500; font-size: 12px; line-height: 18px; transition: background .12s, color .12s;
}
.ak-models .ak-btn:hover:enabled { background: var(--faint); }
.ak-models .ak-btn:disabled { opacity: .52; cursor: default; }
.ak-models :is(.ak-btn,input,select):focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.ak-models .ak-btn.ak-primary { background: var(--accent); border-color: transparent; color: white; padding-inline: 13px; }
.ak-models .ak-btn.ak-primary:hover:enabled { background: #4057da; }
.ak-models .ak-btn:is(.ak-tab,.ak-title,.ak-provider,.ak-dots,.ak-link,.ak-guide,.ak-back) { border: 0; padding: 0; background: transparent; }
.ak-models .ak-btn:is(.ak-link,.ak-provider:hover,.ak-guide:hover,.ak-title:hover,.ak-back:hover) { color: var(--link); }
.ak-models .ak-btn:is(.ak-link,.ak-provider,.ak-guide,.ak-title,.ak-back):hover:enabled { background: transparent; }
.ak-models .ak-header { gap: 22px; height: 56px; border-bottom: 1px solid var(--line); }
.ak-models .ak-header h2 { margin: 0; font-size: 16px; font-weight: 550; }
.ak-models .ak-btn.ak-tab { height: 100%; font-size: 15px; color: var(--muted); border-radius: 0; border-bottom: 2px solid transparent; }
.ak-models .ak-tab:hover:enabled { background: transparent; color: inherit; }
.ak-models .ak-tab[aria-pressed=true] { color: inherit; border-color: var(--accent); font-weight: 550; }
.ak-models .ak-filter { padding: 16px 0 12px; border-bottom: 1px solid var(--line); }
.ak-models .ak-filter .ak-select { width: min(220px, 70%); }
.ak-models .ak-row { padding: 10px 7px; min-height: 63px; border-bottom: 1px solid var(--line); box-sizing: border-box; }
.ak-models .ak-row:hover, .ak-models .ak-row:focus-within { background: var(--faint); }
.ak-models .ak-row[data-off=true] > .ak-flex { opacity: .5; }
.ak-models .ak-btn.ak-title { display: block; font-size: 14px; font-weight: 500; line-height: 21px; max-width: 100%; text-align: left; }
.ak-models .ak-badge { color: var(--link); font-size: 11px; padding: 0 6px; border-radius: 5px; white-space: nowrap;
  background: var(--tint); border: 1px solid color-mix(in srgb, var(--accent) 22%, transparent); }
.ak-models .ak-btn.ak-provider, .ak-models .ak-btn.ak-guide { font-size: 12px; color: var(--muted); font-weight: 400; white-space: normal; }
.ak-models .ak-btn.ak-guide { margin-block: 20px 24px; }
.ak-models .ak-btn.ak-dots { width: 28px; height: 28px; color: var(--muted); }
.ak-models .ak-btn.ak-dots:is(:hover,[aria-expanded=true]) { background: var(--line); }
.ak-models .ak-switch[aria-checked=true] { background: var(--accent); }
.ak-models .ak-switch:disabled { opacity: .78; }
.ak-model-menu[role=menu] { min-width: 144px; }
.ak-models .ak-form .ak-header { gap: 12px; background: var(--surface); position: sticky; top: 0; z-index: 2; }
.ak-models .ak-back { color: var(--muted); padding-right: 12px; border-right: 1px solid var(--border); border-radius: 0; }
.ak-models .ak-form-body { display: grid; grid-template-columns: minmax(0,1fr); gap: 16px; margin: 18px 0 20px; }
.ak-models .ak-field, .ak-models .ak-limit { display: grid; gap: 6px; min-width: 0; font-size: 13px; font-weight: 500; }
.ak-models :is(input,select) { font-weight: 400; }
.ak-models .ak-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.ak-models .ak-line input:not([type=checkbox]) { flex: 1; }
.ak-models .ak-line input[type=number] {
  width: 104px; flex: none; height: 31px; text-align: right; font-variant-numeric: tabular-nums;
}
.ak-models input[type=number]::-webkit-inner-spin-button { display: none; }
.ak-models .ak-options { border: 1px solid var(--line); border-radius: 10px; padding: 3px 12px; }
.ak-models .ak-candidate { padding: 10px 0; scroll-margin: 65px; }
.ak-models .ak-candidate + .ak-candidate { border-top: 1px solid var(--line); }
.ak-models .ak-candidate label, .ak-models details label { display: flex; gap: 9px; align-items: center; cursor: pointer; }
.ak-models .ak-candidate .ak-field { display: grid; }
.ak-models input[type=checkbox] { flex: none; width: 14px; height: 14px; margin: 0; appearance: auto; accent-color: var(--accent); }
.ak-models .ak-candidate .ak-detail { margin-top: 12px; background: var(--faint); border-radius: 8px; padding: 15px; }
.ak-models .ak-candidate .ak-grid { grid-template-columns: 1fr auto; align-items: end; }
.ak-models .ak-candidate .ak-grid .ak-link { height: 34px; }
.ak-models .ak-detail .ak-grid { margin-bottom: 18px; }
.ak-models .ak-limit { margin-bottom: 15px; }
.ak-models .ak-segment { border: 1px solid var(--border); border-radius: 7px; display: inline-flex; padding: 2px; background: var(--surface); }
.ak-models .ak-segment .ak-btn { border: 0; border-radius: 5px; padding: 3px 10px; font-weight: 400; color: var(--muted); }
.ak-models .ak-segment .ak-btn[aria-pressed=true] { background: var(--accent); color: white; }
.ak-models .ak-option { padding: 14px 0; border-top: 1px solid var(--line); }
.ak-models .ak-option .ak-muted { display: block; margin-top: 2px; }
.ak-models .ak-btn.ak-chip { border-radius: 6px; padding: 4px 10px; }
.ak-models .ak-chip[aria-pressed=true] { color: var(--link); background: var(--tint); border-color: var(--accent); opacity: 1; }
.ak-models details { margin-top: 5px; font-size: 12px; color: var(--muted); }
.ak-models details .ak-line { gap: 18px; padding-block: 12px 2px; flex-wrap: wrap; }
.ak-models summary { cursor: pointer; }
.ak-models .ak-footer, .ak-models .ak-confirm, .ak-models .ak-feedback {
  position: sticky; bottom: 0; z-index: 1; padding: 12px 0; background: var(--surface); border-top: 1px solid var(--line);
}
.ak-models .ak-empty { padding: 64px 0; display: grid; justify-items: center; gap: 10px; }
.ak-models .ak-empty > svg { color: var(--muted); }
.ak-models .ak-confirm, .ak-models .ak-feedback { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; justify-content: space-between; }
.ak-models .ak-feedback { margin-top: 12px; font-size: 12px; color: var(--muted); }
.ak-models .ak-footer .ak-feedback { position: static; padding: 0 0 8px; border: 0; margin: 0; }
.ak-models .ak-feedback[role=alert], .ak-models .ak-btn.ak-danger { color: var(--dsw-alias-state-error-primary, #dc4646); }
@container (max-width: 500px) {
  .ak-models .ak-grid { grid-template-columns: minmax(0,1fr); }
  .ak-models .ak-limit .ak-line, .ak-models .ak-option { flex-wrap: wrap; }
  .ak-models .ak-limit .ak-segment { flex-basis: 100%; justify-content: space-between; }
  .ak-models .ak-candidate label .ak-muted, .ak-models .ak-row > .ak-muted, .ak-models .ak-option .ak-muted { display: none; }
  .ak-models .ak-line, .ak-models .ak-row { gap: 7px; }
  .ak-models .ak-tab + .ak-tab { margin-inline-start: 6px; }
  .ak-models .ak-segment .ak-btn { padding-inline: 7px; }
}
`;
