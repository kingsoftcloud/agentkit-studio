export default String.raw`
@font-face {
  font-family: AgentKitStarFlow;
  src: url('/agentkit/assets/iconfont/starflow.woff2') format('woff2'), url('/agentkit/assets/iconfont/starflow.woff') format('woff');
  font-display: block;
}
@font-face {
  font-family: AgentKitStarFlowColor;
  src: url('/agentkit/assets/iconfont/starflow-color.woff2') format('woff2'), url('/agentkit/assets/iconfont/starflow-color.woff') format('woff');
  font-display: block;
}
@font-face {
  font-family: AgentKitKpc;
  src: url('/agentkit/assets/iconfont/kpc.woff2') format('woff2'), url('/agentkit/assets/iconfont/kpc.woff') format('woff');
  font-display: block;
}
.ak-iconfont {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 16px;
  height: 16px;
  line-height: 1;
  font-style: normal;
  font-weight: normal;
  speak: never;
  text-rendering: auto;
  -webkit-font-smoothing: antialiased;
}
.ak-iconfont::before { display: block; }
.ak-iconfont-starflow { font-family: AgentKitStarFlow !important; }
.ak-iconfont-starflow-color { font-family: AgentKitStarFlowColor !important; }
.ak-iconfont-kpc { font-family: AgentKitKpc !important; }
.ak-iconfont-starflow.k-icon-agentengine::before { content: '\e63a'; }
.ak-iconfont-starflow.k-icon-agentdevelopmentplatform::before { content: '\e61a'; }
.ak-iconfont-starflow.k-icon-resouremanagement::before { content: '\e626'; }
.ak-iconfont-starflow.k-icon-agentplan::before { content: '\e661'; }
.ak-iconfont-starflow.k-icon-chat::before { content: '\e643'; }
.ak-iconfont-starflow.k-icon-history::before { content: '\e63d'; }
.ak-iconfont-starflow.k-icon-plus::before { content: '\e636'; }
.ak-iconfont-kpc.k-icon-home::before { content: '\e9ae'; }
.ak-iconfont-kpc.k-icon-refresh::before { content: '\e989'; }
.ak-iconfont-kpc.k-icon-copy::before { content: '\e971'; }
.ak-iconfont-kpc.k-icon-add::before { content: '\e970'; }
.ak-iconfont-kpc.k-icon-search::before { content: '\e97e'; }
.ak-iconfont-kpc.k-icon-edit::before { content: '\e98e'; }
.ak-iconfont-kpc.k-icon-settings::before { content: '\e992'; }
.ak-iconfont-button {
  width: 24px;
  height: 24px;
  border-radius: 6px;
}
`;
