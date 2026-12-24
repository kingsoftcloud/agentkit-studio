export default String.raw`
/* Keep the host sidebar and measured header on the same content edges. */
section[data-plugin-panel] {
  --plugin-page-inset: clamp(16px, 4vw, 48px);
  --card-icon-size: 48px;
  --card-head-gap: 14px;
}
[data-plugin-panel] [data-plugin-body] > [data-plugin-bar] {
  /* The scrollport already excludes its scrollbar. Adding it back moves the
     centered header half a scrollbar to the right on non-overlay systems. */
  width: calc(100% + 2 * var(--plugin-page-inset));
}
[data-plugin-panel] [data-plugin-bar] > header,
[data-plugin-panel] [data-plugin-body] > :has(> [data-plugin-group]) {
  max-width: 960px;
}
[data-plugin-panel] [data-plugin-body] > :has(> [data-plugin-group]) {
  gap: 38px;
}
[data-plugin-panel] [data-plugin-group] > ul {
  gap: 3px;
}
[data-plugin-panel] [data-plugin-group] > ul > li > div:first-child > span[aria-hidden="true"] {
  box-sizing: border-box;
}

/* Use the remaining pane width, including when the sidebar is resized.
   The host measures both states and interpolates between them on scroll. */
@container (width < 600px) {
  [data-plugin-panel] [data-plugin-bar]:not([data-compact]) [data-plugin-toolbar] {
    flex-basis: 100%;
  }
  [data-plugin-panel] [data-plugin-toolbar] button:not([aria-haspopup]) {
    width: auto;
    padding-inline: 12px;
  }
  [data-plugin-panel] [data-plugin-toolbar] button > span:last-child {
    display: inline;
  }
  [data-plugin-panel] [data-plugin-toolbar] {
    gap: 8px;
  }
}
@container (width < 280px) {
  [data-plugin-panel] [data-plugin-toolbar] > button:not([aria-haspopup]) {
    width: 32px;
    padding-inline: 0;
  }
  [data-plugin-panel] [data-plugin-toolbar] > button > span:last-child {
    display: none;
  }
}
`;
