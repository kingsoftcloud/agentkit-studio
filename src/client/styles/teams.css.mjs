export default String.raw`
.sq-page {
  --sq-surface: var(--dsw-alias-bg-base, #fff);
  --sq-ink: var(--dsw-alias-label-primary, #191919);
  --sq-caption: var(--dsw-alias-label-secondary, #666);
  --sq-border: var(--dsw-alias-border-l3, #e9e9e9);
  color: var(--sq-ink);
}
.sq-toolbar, .sq-team-title, .sq-team-actions, .sq-run-member, .sq-sticky {
  display: flex; gap: 12px; align-items: center; justify-content: space-between;
}
.sq-toolbar { margin-bottom: 20px; }
.sq-toolbar h2 { display: flex; gap: 12px; align-items: center; margin: 0; font-size: 19px; font-weight: 600; }
.sq-btn, .sq-team-edit {
  padding: 0 14px; min-height: 32px; border-radius: 8px; border: 1px solid var(--sq-border);
  font: inherit; font-size: 13px; color: inherit; cursor: pointer; background: var(--sq-surface);
}
.sq-btn.primary { background: var(--dsw-alias-button-primary-fill, #191919); color: var(--dsw-alias-label-primary-foreground, white); border-color: transparent; }
.sq-btn:disabled { cursor: default; opacity: .48; }
.sq-muted, .sq-team-card p { color: var(--sq-caption); font-size: 13px; line-height: 1.6; }
.sq-card-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(280px, 100%), 1fr)); gap: 16px; }
.sq-team-card { display: flex; flex-direction: column; gap: 10px; padding: 18px; min-width: 0; overflow-wrap: anywhere; border-radius: 16px; border: 1px solid var(--sq-border); }
.sq-team-title { justify-content: flex-start; font-size: 16px; }
.sq-team-card p { margin: 0; flex: 1; }
.sq-team-actions { flex-wrap: wrap; }
.sq-team-edit { color: var(--sq-caption); border: 0; padding: 0; }
.sq-team-edit:hover { text-decoration: underline; }
.sq-error { color: var(--dsw-alias-label-error, #c14343); font-size: 13px; overflow-wrap: anywhere; }
.sq-modal {
  position: fixed; inset: 0; margin: auto; width: min(620px, 94vw); max-height: 86vh; padding: 24px;
  background: var(--sq-surface); color: var(--sq-ink); border: 1px solid var(--sq-border); border-radius: 20px;
  box-shadow: 0 12px 60px rgb(0 0 0 / .12); overflow: auto; overflow-wrap: anywhere; font-size: 14px;
}
.sq-modal::backdrop { background: rgb(0 0 0 / .28); }
.sq-modal :is(input, textarea, select) {
  display: block; margin: 6px 0 14px; width: 100%; padding: 10px; color: inherit; font: inherit;
  border: 1px solid var(--sq-border); background: var(--sq-surface); border-radius: 8px; box-sizing: border-box;
}
.sq-field { display: block; font-weight: 500; min-width: 0; }
.sq-field :is(input,textarea,select) { font-weight: 400; }
.sq-task { margin-top: 22px; }
.sq-modal .sq-task textarea { min-height: 152px; padding: 14px; border-radius: 12px; margin-top: 10px; }
.sq-task-actions, .sq-roster summary { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.sq-task-actions { justify-content: space-between; }
.sq-task-actions .sq-btn { min-height: 36px; margin-inline-start: auto; }
.sq-task-actions .sq-muted { font-size: 12px; }
.sq-roster summary { cursor: pointer; padding: 4px 0; list-style: none; font-size: 14px; }
.sq-roster summary::-webkit-details-marker { display: none; }
.sq-roster-action { font-size: 13px; margin-inline-start: auto; color: var(--sq-caption); }
.sq-roster-action::after { content: ''; display: inline-block; width: 6px; height: 6px; margin: 0 3px 3px 9px;
  border: solid currentColor; border-width: 0 1.5px 1.5px 0; transform: rotate(45deg); }
.sq-roster[open] .sq-roster-action::after { transform: rotate(-135deg); margin-bottom: 0; }
.sq-faces { display: flex; align-items: center; }
.sq-faces > span { display: flex; border-radius: 50%; overflow: hidden; border: 2px solid var(--sq-surface); background: var(--sq-surface); }
.sq-faces > span + span { margin-inline-start: -7px; }
.sq-assignment { display: flex; gap: 10px; align-items: flex-start; margin: 16px 0 4px; }
.sq-assignment small { margin-inline-start: 7px; color: var(--sq-caption); }
.sq-assignment p { font-size: 13px; line-height: 1.6; margin: 4px 0; color: var(--sq-caption); }
.sq-modal textarea { min-height: 78px; resize: vertical; line-height: 1.65; }
.sq-member, .sq-run-member, .sq-run-task { margin-top: 14px; border-top: 1px solid var(--sq-border); padding-top: 14px; }
.sq-member-row { display: grid; gap: 8px; grid-template-columns: 1fr 1fr auto; align-items: center; }
.sq-sticky { position: sticky; bottom: -24px; margin-top: 14px; padding: 16px 0; justify-content: flex-end; background: var(--sq-surface); }
.sq-result { white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; line-height: 1.7; }
@media (max-width: 600px) {
  .sq-modal { padding: 16px; }
  .sq-sticky { bottom: -16px; }
  .sq-member-row { grid-template-columns: 1fr; }
}
`;
