export default String.raw`
:is([data-library-view="discover"], .studio-agent-hub) {
  --studio-page-inline-padding: clamp(16px, 2.1vw, 32px);
  --studio-page-max-width: 1540px;
  --studio-page-title-size: 20px;
  --ak-tint: var(--dsw-alias-interactive-bg-hover, #f4f4f5);
  --ak-line: color-mix(in srgb, currentColor 11%, transparent);
  --ak-subtle: color-mix(in srgb, currentColor 65%, transparent);
  --ak-soft: color-mix(in srgb, currentColor 5%, transparent);
  --ak-main: var(--dsw-alias-button-primary-fill, #1b1b1b);
  --ak-on-main: var(--dsw-alias-label-primary-foreground, white);
}
[data-library-view="discover"] [data-studio-header] {
  position: sticky; top: 0; z-index: 4; flex-wrap: wrap; padding-bottom: 16px;
  margin-bottom: 10px !important; background: var(--dsw-alias-bg-base, #fff);
}
[data-library-view="discover"] .studio-host-status { display: none; }
.ak-library-tools, .ak-library-tools nav, .ak-search, .ak-topics, .ak-intro, .ak-detail-actions, .ak-detail-top,
.ak-attribution, .ak-role, .ak-library .rl-hint, .ak-toast { display: flex; align-items: center; gap: 8px; }
.ak-library-tools { flex-wrap: wrap; min-width: 0; }
.ak-library-tools nav { gap: 6px; flex-wrap: wrap; }
.ak-library button, .ak-library-tools button {
  appearance: none; font: inherit; cursor: pointer; border: none; margin: 0; padding: 0;
  background: none; color: inherit; text-align: inherit;
}
.ak-library button:disabled, .ak-library-tools button:disabled { cursor: default; }
.ak-library button:focus-visible, .ak-library-tools button:focus-visible, .ak-search:focus-within {
  outline: 2px solid var(--dsw-alias-label-link, #467be3); outline-offset: 2px;
}
.ak-search, .ak-library-tools button {
  height: 32px; box-sizing: border-box; border-radius: 8px;
  border: 1px solid color-mix(in srgb, currentColor 15%, transparent);
}
.ak-search { padding: 0 9px; width: clamp(198px, 18vw, 284px); gap: 6px; }
.ak-search svg { flex-shrink: 0; opacity: .55; }
.ak-search input[type="search"] {
  height: 100%; width: 100%; min-width: 0; padding: 0; margin: 0; box-shadow: none; outline: none; background: transparent;
  color: inherit; font: inherit; font-size: 14px; border: 0;
}
.ak-search input::placeholder { color: color-mix(in srgb, currentColor 40%, transparent); }
.ak-library-tools button { padding: 0 14px; font-size: 14px; font-weight: 500; white-space: nowrap; }
.ak-library-tools button:hover, .ak-topics button:hover, .ak-library .ak-round:hover, .ak-library .ak-quiet:hover { background: var(--ak-soft); }
.ak-library-tools button[aria-pressed="true"] { background: var(--ak-main); color: var(--ak-on-main); border-color: transparent; }
.ak-library { container: ak-library / inline-size; font-size: 14px; }
.ak-shelves { display: grid; gap: 38px; grid-template-columns: minmax(0, 1fr); }
.ak-no-results { color: var(--sq-caption); text-align: center; margin-top: 12vh; }
.ak-no-results:not(:only-child) { display: none; }
.ak-shelf { min-width: 0; }
.ak-shelf h2, .ak-shelf h2 button {
  display: flex; align-items: center; gap: 7px; font-size: 17px; line-height: 24px; font-weight: 600;
}
.ak-shelf h2 { margin: 0 0 16px; }
.ak-shelf h2 button:hover { opacity: .7; }
.ak-shelf h2 .ak-to-mine { font-size: 13px; font-weight: 400; margin-inline-start: auto; gap: 3px; color: var(--sq-caption); }
.ak-library-tools .ak-return { display: inline-flex; align-items: center; gap: 6px; background: none; border-color: transparent; }
.ak-size { font-size: 14px; font-weight: 400; color: var(--sq-caption); }
.ak-topics { flex-wrap: wrap; margin: 0 0 22px; gap: 6px; }
.ak-topics button { padding: 6px 13px; font-size: 14px; border-radius: 8px; color: var(--sq-caption); }
.ak-topics button[aria-pressed="true"] { color: inherit; background: var(--ak-tint); font-weight: 500; }
.ak-library .rl-hint { gap: 12px; flex-wrap: wrap; margin: 0 0 20px; font-size: 13px; color: var(--sq-caption); }
.ak-library .rl-hint button, .ak-library .ak-no-results button, .ak-library .ak-error button, .ak-library .ak-toast button {
  text-decoration: underline; text-underline-offset: 3px; margin-left: 4px;
}
.ak-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; }
.ak-tile, .ak-placeholder {
  position: relative; min-width: 0; border-radius: 16px; box-sizing: border-box;
  border: 1px solid var(--ak-line); box-shadow: 0 6px 18px rgb(0 0 0 / .025);
  content-visibility: auto; contain-intrinsic-block-size: auto 112px;
}
.ak-tile { background: var(--sq-surface); transition: box-shadow .15s ease, border-color .15s ease; }
.ak-tile:hover, .ak-tile:focus-within {
  border-color: color-mix(in srgb, currentColor 19%, transparent); box-shadow: 0 7px 20px rgb(0 0 0 / .055);
}
.ak-tile .ak-tile-open {
  display: flex; align-items: flex-start; gap: 12px; width: 100%; padding: 20px 20px 18px;
  border-radius: inherit; box-sizing: border-box; text-align: left;
}
.ak-tile .ak-tile-open:focus-visible { outline-offset: -2px; }
.ak-tile-body { min-width: 0; flex: 1; }
.ak-tile-body > * { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.ak-tile-body strong { margin-right: 30px; font-size: 16px; font-weight: 600; line-height: 23px; }
.ak-tile-body > span { color: color-mix(in srgb, var(--sq-ink) 70%, var(--sq-surface)); font-size: 14px; line-height: 21px; margin-top: 5px; }
.ak-tile-body .ak-tile-meta { font-size: 13px; color: var(--sq-caption); }
.ak-illustration { flex: none; display: inline-block; object-fit: cover; border-radius: 25%; }
.ak-portraits { background-color: #ebedfa; }
.ak-brand { background: white; box-shadow: 0 0 0 1px rgb(0 0 0 / .07); }
.ak-symbols { background-repeat: no-repeat; }
.ak-tile .ak-tile-add, .ak-library .ak-round {
  display: grid; place-items: center; background: var(--ak-soft); border-radius: 7px; width: 24px; height: 24px;
}
.ak-tile .ak-tile-add { position: absolute; top: 20px; right: 20px; }
.ak-tile .ak-tile-add::before { content: ""; position: absolute; inset: -6px; }
.ak-tile .ak-tile-add:hover:not(:disabled) { background: var(--ak-main); color: var(--ak-on-main); }
.ak-placeholder {
  height: 114px; box-shadow: none;
  background: linear-gradient(var(--ak-soft),var(--ak-soft)) 20px 20px /48px 48px no-repeat,
    linear-gradient(var(--ak-soft),var(--ak-soft)) 80px 24px /32% 14px no-repeat,
    linear-gradient(var(--ak-soft),var(--ak-soft)) 80px 52px /56% 11px no-repeat,
    linear-gradient(var(--ak-soft),var(--ak-soft)) 80px 77px /28% 11px no-repeat;
}
.ak-library .ak-more { display: block; margin: 24px auto; color: var(--sq-caption); }
.ak-spin { display: inline-block; width: 12px; height: 12px; border-radius: 50%; border: 1.5px solid; border-right-color: transparent; animation: ak-spinner 1s linear infinite; }
@keyframes ak-spinner { to { transform: rotate(360deg); } }
.ak-created { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; margin: 0 0 20px; font-size: 14px; overflow-wrap: anywhere; }
.ak-created > span { margin-right: auto; }
.ak-toast {
  position: fixed; z-index: 10; left: 50%; bottom: 36px; transform: translateX(-50%); max-width: 85vw;
  background: var(--ak-main); color: var(--ak-on-main); padding: 10px 16px; border-radius: 10px; box-shadow: 0 8px 24px #0001;
}
.ak-detail {
  position: fixed; inset: 0; margin: auto; box-sizing: border-box;
  color: var(--sq-ink); background: var(--sq-surface); width: min(660px, 94vw);
  max-width: 96vw; max-height: 90vh; max-height: 90dvh; padding: 0; border: 1px solid var(--ak-line);
  border-radius: 20px; box-shadow: 0 26px 95px rgb(0 0 0 / .16); overflow: hidden;
}
.ak-detail::backdrop { background: rgb(0 0 0 / .28); }
.ak-detail-layout { display: flex; flex-direction: column; max-height: calc(90dvh - 2px); }
.ak-detail-top { justify-content: space-between; font-weight: 500; padding: 20px 24px 14px 28px; }
.ak-detail .ak-round { width: 28px; height: 28px; border-radius: 50%; background: none; }
.ak-detail-model { flex: 1; min-height: 0; padding: 8px 24px 24px; overflow-y: auto; }
.ak-detail-scroll { flex: 1 1 auto; min-height: 0; padding: 6px 28px 24px; overflow-y: auto; overscroll-behavior: contain; overflow-wrap: anywhere; }
.ak-intro { gap: 16px; margin-top: 2px; }
.ak-intro h2 { margin: 0 0 6px; font-size: 22px; line-height: 1.34; font-weight: 600; }
.ak-library .ak-caption, .ak-attribution { color: var(--sq-caption); font-size: 13px; font-weight: normal; }
.ak-detail-scroll section, .ak-detail-scroll details, .ak-attribution { margin-top: 24px; }
.ak-detail-scroll section details { margin-top: 10px; }
.ak-detail-scroll section h3 { font-size: 16px; font-weight: 600; line-height: 24px; margin: 0 0 10px; }
.ak-detail-scroll p, .ak-detail-scroll li { margin: 0; color: var(--sq-caption); font-size: 14px; line-height: 1.7; }
.ak-detail-scroll ol { padding-left: 20px; margin: 0; }
.ak-detail-scroll .ak-about { margin-top: 16px; color: var(--sq-ink); font-size: 15px; }
.ak-detail-scroll .ak-instructions { margin-top: 10px; white-space: pre-wrap; }
.ak-detail-scroll code { display: block; font-size: 13px; padding: 6px 0; }
.ak-detail-scroll summary { cursor: pointer; font-size: 14px; font-weight: 500; }
.ak-roles, .ak-prompts, .ak-setup { display: grid; gap: 9px; }
.ak-role { align-items: flex-start; gap: 12px; padding: 6px 0; }
.ak-role strong { font-size: 14px; font-weight: 550; }
.ak-role p { font-size: 13px; margin-top: 3px; }
.ak-lead { display: inline-block; font-size: 11px; font-weight: 500; padding: 2px 6px; background: var(--ak-soft); color: var(--sq-caption); margin-left: 6px; border-radius: 4px; }
.ak-prompts button {
  display: flex; justify-content: space-between; text-align: left; align-items: center; gap: 12px; border-radius: 12px;
  font-size: 14px; line-height: 1.65; padding: 12px 14px; background: var(--ak-soft);
}
.ak-prompts button:hover:not(:disabled) { background: var(--ak-line); }
.ak-prompts svg { flex: none; }
.ak-attribution a { color: inherit; }
.ak-detail-bottom { padding: 16px 28px 20px; border-top: 1px solid var(--ak-line); }
.ak-detail-actions { flex-wrap: wrap; }
.ak-detail-actions > span { margin-right: auto; }
.ak-library .ak-quiet, .ak-library .ak-accent {
  display: inline-flex; justify-content: center; align-items: center; height: 36px; padding: 0 16px;
  font-size: 14px; font-weight: 500; border-radius: 9px; border: 1px solid var(--ak-line);
}
.ak-library .ak-accent { background: var(--ak-main); color: var(--ak-on-main); border-color: transparent; }
.ak-library .ak-accent:hover { opacity: .88; }
.ak-library .ak-accent:disabled { opacity: .48; }
.ak-detail-bottom [role="status"] { font-size: 13px; margin-bottom: 10px; }
.ak-setup { border: 1px solid var(--ak-line); padding: 14px; border-radius: 12px; }
.ak-setup label { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.ak-setup select { width: min(70%, 290px); height: 34px; color: inherit; border: 1px solid var(--ak-line); border-radius: 8px; background: var(--sq-surface); }
.ak-error { padding: 6px 0 12px; font-size: 13px; color: var(--dsw-alias-label-error, #c24444); overflow-wrap: anywhere; }
@container ak-library (width < 930px) { .ak-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@container ak-library (width < 596px) { .ak-grid { grid-template-columns: minmax(0, 1fr); gap: 12px; } .ak-shelves { gap: 26px; } }
@container ak-library (width < 360px) {
  .ak-tile .ak-tile-open { gap: 10px; padding: 16px 14px; }
  .ak-tile .ak-tile-add { top: 16px; right: 12px; }
}
@media (max-width: 780px) {
  .ak-library-tools, .ak-search { width: 100%; }
  .ak-library-tools nav { gap: 5px; max-width: 100%; flex-wrap: nowrap; overflow-x: auto; }
  .ak-library-tools button { flex: 0 0 auto; padding: 0 clamp(4px, 2vw, 10px); font-size: 13px; }
  [data-library-view="discover"] [data-studio-header] { position: relative; gap: 12px !important; padding-bottom: 8px; }
  .ak-detail-scroll { padding-inline: 18px; }
  .ak-detail-top, .ak-detail-bottom { padding: 12px 18px; }
  .ak-detail-actions > span { width: 100%; }
}
@media (max-width: 480px) {
  .ak-library-tools nav { width: 100%; gap: 4px; }
  .ak-library-tools button { padding: 0 4px; flex: 1 0 auto; text-align: center; }
  .ak-topics { flex-wrap: nowrap; overflow-x: auto; }
  .ak-topics button { white-space: nowrap; }
}
@media (prefers-reduced-motion: reduce) { .ak-tile { transition: none; } .ak-spin { animation: none; } }
`;
