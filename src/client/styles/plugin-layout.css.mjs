export default String.raw`
/* The DSH workspace fills the pane. Keep the header on Studio's centered
   column without resizing either the plugin navigation or its detail pane. */
[data-plugin-panel] [data-plugin-body] > [data-plugin-bar]:has([data-plugin-header-part="tabs"]) {
  padding-inline-end: var(--plugin-market-inset);
}
[data-plugin-panel] [data-plugin-bar] > header {
  max-width: 960px;
}

/* Keep action labels while both tabs and the split button fit. DSH uses
   accessible icon buttons below this width. */
@container (336px <= width < 600px) {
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
`;
