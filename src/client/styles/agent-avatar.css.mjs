export default String.raw`
.ak-agent-avatar {
  position: relative; display: inline-grid; flex: none; place-items: center; padding: 0; overflow: hidden;
  border: .5px solid var(--dsw-alias-border-l3); border-radius: 16%; box-sizing: border-box; vertical-align: middle;
  background: var(--dsw-alias-bg-layer-2) url("/agentkit/assets/agent-workbench/agent-default.svg") center / 36px 36px no-repeat;
}
.ak-agent-avatar img { width: 100%; height: 100%; object-fit: cover; background: var(--dsw-alias-bg-layer-2); }
button.ak-agent-avatar { cursor: pointer; }
button.ak-agent-avatar::after { content: '✎'; position: absolute; right: 3px; bottom: 3px; width: 18px; height: 18px; display: grid; place-items: center; border-radius: 50%; background: rgb(7 14 24 / 60%); color: #fff; font-size: 13px; }
button.ak-agent-avatar:is(:hover,:focus-visible)::after { background: rgb(7 14 24 / 86%); }
button.ak-agent-avatar:focus-visible, .ak-agent-avatar-picker input:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)); outline-offset: 2px; }
.ak-agent-avatar-editor { flex: none; }
.ak-agent-avatar-chooser { display: flex; align-items: center; flex-wrap: wrap; gap: 16px; margin-bottom: 16px; }
.ak-agent-avatar-picker { display: grid; gap: 5px; min-width: 0; color: var(--dsw-alias-label-primary); font-size: 13px; }
.ak-agent-avatar-picker input { width: 100%; color: var(--dsw-alias-label-secondary); font: inherit; }
.ak-agent-avatar-picker small { color: var(--dsw-alias-label-tertiary); font-size: 12px; }
.ak-agent-avatar-actions { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: 8px; }
`;
