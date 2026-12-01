import { createExpertCatalogPage } from "../../../packages/expert-catalog/src/client.mjs";
import { createCatalogArtwork } from "../../../packages/expert-catalog/src/artwork.mjs";
import { seed } from "../../../packages/expert-catalog/src/seed.mjs";
function createExpertPages({ ui, hostRemote, actions, window = globalThis.window, CustomEvent = globalThis.CustomEvent }) {
  const { React, BRAND, inputStyle, buttonStyle, pagerButtonStyle, Pill, StudioSubnav, AgentCreatePage, AgentWorkspace, McpResourceDialog, EmptyState } = ui;
  const { createElement: h, useState, useEffect, useRef } = React;
  const ExpertCatalogPage = createExpertCatalogPage(React, {
    artwork: createCatalogArtwork(React),
    remote: hostRemote,
    initialCatalog: seed,
    CreatePage: AgentCreatePage,
    onSummoned: (agent) => actions.bindAgent({ agentId: agent.metadata.id, throwOnError: true }),
    onResources: (kind, query = "") => window.dispatchEvent(new CustomEvent("agentkit-studio:catalog-kind", { detail: { kind, query } })),
    onAgents: () => {
      window.dispatchEvent(new CustomEvent("agentkit-studio:navigate", { detail: "agents" }));
      window.dispatchEvent(new CustomEvent("agentkit-studio:agent-view", { detail: "mine" }));
    }
  });
  function StudioAgentHub({ onNavigate }) {
    const [view, setView] = useState(() => {
      try {
        return window.localStorage.getItem("agentkit-studio:agents-view") === "catalog" ? "catalog" : "mine";
      } catch {
        return "mine";
      }
    });
    const choose = (next) => {
      setView(next);
      try {
        window.localStorage.setItem("agentkit-studio:agents-view", next);
      } catch {
      }
    };
    useEffect(() => {
      const change = (event) => {
        if (["mine", "catalog"].includes(event.detail)) choose(event.detail);
      };
      window.addEventListener("agentkit-studio:agent-view", change);
      return () => window.removeEventListener("agentkit-studio:agent-view", change);
    }, []);
    return h(
      "div",
      { className: "studio-template-surface studio-agent-hub ak-agent-hub", 'data-studio-page-frame': true },
      h(
        "div",
        { className: 'ak-agent-hub-toolbar', 'data-studio-drag-region': 'true' },
        h('header', { 'data-studio-header': true, className: 'ak-agent-hub-nav' },
          h('div', { className: 'studio-page-actions' }, ui.HostStatusPill ? h(ui.HostStatusPill) : null),
          h(StudioSubnav, { variant: 'segmented', value: view, onChange: choose, items: [{ id: 'mine', label: '我的智能体' }, { id: 'catalog', label: '模板广场' }] }))
      ),
      view === 'catalog' ? h(ui.StudioTemplateSquare) : h('div', { 'data-agentkit-studio': 'product-application', className: 'ak-agent-hub-body' }, h(AgentWorkspace, { onNavigate }))
    );
  }
  return { ExpertCatalogPage, StudioAgentHub };
}
export {
  createExpertPages
};
