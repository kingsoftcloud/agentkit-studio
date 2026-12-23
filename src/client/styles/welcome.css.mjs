export default String.raw`
/* RC.2 lists all registered presets in Settings. Studio owns the generated
   revision and build presets and manages their lifecycle on the Agents page. */
li[data-agent-preset-id^="agentkit-studio-agent-"] { display: none !important; }

.ak-session-location {
  display: block;
  flex: none;
  color: var(--dsw-alias-label-secondary, #707783);
}
.ak-session-location[data-studio-location="cloud"] {
  color: var(--dsw-alias-state-info-primary, light-dark(#3566bd, #91b7ff));
}
.ak-session-location-detail, .ak-session-location-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
}
.ak-session-location-detail {
  align-self: flex-start;
  color: var(--dsw-alias-hovercard-label-secondary, inherit);
  font-size: 12px;
  line-height: 20px;
}
.ak-session-location-detail .ak-session-location { color: inherit; }
.ak-session-location-action {
  height: 28px;
  min-width: 28px;
  padding: 0 5px;
  border: 0;
  border-radius: 7px;
  color: var(--dsw-alias-label-secondary, #707783);
  font-size: 12px;
  background-color: transparent;
}
button.ak-session-location-action { cursor: pointer; }
button.ak-session-location-action:is(:hover, :focus-visible) {
  background-color: var(--dsw-alias-interactive-bg-hover, #0000000a);
}

/* The welcome group shares a single column inside the current conversation pane. */
[data-composer-seat]:has(.ak-welcome-mascot) {
  container: studio-welcome / inline-size;
  --ak-welcome-gradient: linear-gradient(105deg, #00dddd, #5370ff 56%, #712fff);
  --ak-welcome-surface: light-dark(#fff, #19191a);
  --dsh-composer-card-max-width: 640px;
  --dsh-composer-side-clearance: 0px;

  & div:has(> [data-slot="conversation.composer.bar"]) {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    width: min(640px, calc(100% - clamp(24px, 5%, 48px)));
    margin-inline: auto;
    padding: 0;
  }
  & div:has(> [data-slot="conversation.composer.bar"]) > div:first-child,
  & div:has(> [data-slot="conversation.composer.bar"]) > div:first-child > div:first-child,
  & div:has(> span > [data-slot="conversation.hero.brand.mark"]) {
    display: contents;
  }
  & div:has(> span > [data-slot="conversation.hero.brand.mark"]) + :empty { display: none; }
  & span:has(> [data-slot="conversation.hero.brand.mark"]) {
    grid-row: 1;
    justify-self: center;
  }
  & .ak-welcome-mascot-pair { display: block; width: clamp(64px, 12cqi, 80px); height: auto; }
  & .ak-welcome-mascot { display: block; width: 100%; height: auto; }
  & .ak-welcome-mascot-dark { display: none; aspect-ratio: 1; place-items: center; border-radius: 22%; color: #f8f9fa;
    background: linear-gradient(135deg, #00c8c8, #5370ff 56%, #712fff);
    box-shadow: 0 12px 30px rgb(83 112 255 / 35%); }
  & span:has(> [data-slot="conversation.hero.brand.mark"]) + span { display: none; }
  & div:has(> [data-slot="conversation.hero.workspace"]) {
    grid-row: 2;
    flex-wrap: wrap;
    align-self: end;
    min-width: 0;
    margin: 4px 0 8px;
    padding: 0 4px;
  }
  & .ak-welcome-heading {
    display: flex;
    flex: 0 0 100%;
    order: -1;
    align-items: baseline;
    justify-content: center;
    gap: 0;
    min-width: 0;
    margin: 0 0 clamp(12px, 2.5cqi, 20px);
    color: var(--dsw-alias-label-primary);
    font: 600 clamp(18px, 4.5cqi, 24px)/1.5 var(--dsw-font-family, system-ui, sans-serif);
  }
  & .ak-welcome-heading > span { flex: none; }
  & .ak-welcome-heading > .ak-welcome-name {
    flex: 0 1 auto;
    min-width: 0;
    max-width: 240px;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    color: #5370ff;
    background: var(--ak-welcome-gradient);
    background-clip: text;
    -webkit-text-fill-color: transparent;
  }
  & :is([data-slot="conversation.composer.bar"], [data-slot="conversation.input.dock"]) > * {
    grid-column: 1 / -1;
  }
  & [data-composer-card] {
    min-height: 128px;
    padding: 11px;
    gap: 8px;
    border: 1px solid transparent;
    border-radius: 18px;
    background: linear-gradient(var(--ak-welcome-surface), var(--ak-welcome-surface)) padding-box,
      linear-gradient(105deg, rgb(0 221 221 / 50%), rgb(83 112 255 / 50%) 56%, rgb(113 47 255 / 50%)) border-box;
    box-shadow: none;
  }
  & [data-composer-input] { min-height: 64px; padding: 0; }
  & [data-composer-placeholder] { inset: 0 0 auto; }
  & [data-input-scroll] + div { padding: 0; gap: 8px; }
  & div:has(> [data-slot="conversation.input.left"]) { gap: 4px; reading-flow: flex-visual; }
  & div:has(> [data-slot="conversation.input.left"]) > button[aria-haspopup="listbox"] {
    order: -2;
    width: 28px;
    height: 32px;
    background: transparent;
  }
  & [data-input-scroll] + div > div > button[aria-busy] {
    width: 32px;
    height: 32px;
    transform: none;
    background: var(--ak-welcome-gradient);
    &:disabled { opacity: 0.5; }
    &[aria-busy="false"] > svg > path:only-child { d: path("M14.34 1.67 9.9 14.34 8 8 1.67 6.1Z"); }
  }
}
body[data-ds-dark-theme] .ak-welcome-mascot-pair .ak-welcome-mascot-light { display: none; }
body[data-ds-dark-theme] .ak-welcome-mascot-pair .ak-welcome-mascot-dark { display: grid; }
body[data-ds-dark-theme] .ak-studio-mark { filter: brightness(1.18) saturate(1.15); }
.ak-welcome-agent { order: -1; display: inline-flex; align-items: center; min-width: 0; }
.studio-agent-trigger {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: min(22cqi, 148px);
  min-height: 32px;
  padding: 0 6px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.studio-agent-trigger span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.studio-agent-trigger svg { flex: none; }
.studio-agent-trigger:is(:hover, [aria-expanded="true"]) { background: var(--dsw-alias-interactive-bg-hover); }
.ak-agent-clear {
  display: inline-grid;
  place-items: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}
.ak-agent-clear:is(:hover, :focus-visible) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.studio-agent-picker[data-menu-popup] { width: min(264px, calc(100vw - 24px)); }
.ak-agent-choice { display: flex; align-items: center; gap: 8px; }
.ak-agent-choice > span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.ak-welcome-agent-notice { max-width: 28ch; color: var(--dsw-alias-state-error-primary); font-size: 12px; overflow-wrap: anywhere; }
@media (pointer: coarse) {
  [data-composer-seat]:has(.ak-welcome-mascot) {
    & .studio-agent-trigger, & [data-slot="conversation.input.permission"] button,
    & [data-slot="conversation.input.model"] button,
    & div:has(> [data-slot="conversation.hero.workspace"]) > span > button[aria-haspopup] { min-height: 44px; }
  }
}
@media (forced-colors: active) {
  [data-composer-seat]:has(.ak-welcome-mascot) [data-composer-card] { border-color: CanvasText; }
  [data-composer-seat] .ak-welcome-heading > .ak-welcome-name { -webkit-text-fill-color: CanvasText; }
}
`;
