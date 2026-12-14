import { createTemplateConnector } from '../components/template-connector.mjs';
import { requestAgentDetail } from '../state/agent-detail-intent.mjs';
import { createExpertCatalogPage } from "../../../packages/expert-catalog/src/client.mjs";
import { createCatalogArtwork } from "../../../packages/expert-catalog/src/artwork.mjs";
function createExpertPages({ ui, hostRemote, actions, window = globalThis.window, CustomEvent = globalThis.CustomEvent }) {
  const { React, StudioSubnav, AgentCreatePage, AgentWorkspace } = ui;
  const { createElement: h, useState, useEffect, useRef } = React;
  const TemplateConnector = createTemplateConnector({ ui, hostRemote });
  const ExpertCatalogPage = createExpertCatalogPage(React, {
    TemplateConnector,
    onConfigureModel: () => window.dispatchEvent(new CustomEvent('agentkit-studio:credential-onboarding')),
    artwork: createCatalogArtwork(React),
    remote: hostRemote,
    CreatePage: AgentCreatePage,
    onSummoned: (agent, prompt) => actions.bindAgent({ agentId: agent.metadata.id, prompt, throwOnError: true }),
    onAgents: created => {
      const metadata = created?.metadata || created;
      if (metadata?.id) requestAgentDetail({ metadata: { ...metadata, local: true } }, window);
      window.dispatchEvent(new CustomEvent("agentkit-studio:navigate", { detail: "agents" }));
      window.dispatchEvent(new CustomEvent("agentkit-studio:agent-view", { detail: "mine" }));
    }
  });
  function StudioAgentHub({ onNavigate }) {
    const [view, setView] = useState(() => {
      try {
        const current = window.localStorage.getItem("agentkit-studio:agents-view");
        return ["catalog", "teams"].includes(current) ? current : "mine";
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
        if (["mine", "catalog", "teams"].includes(event.detail)) choose(event.detail);
      };
      window.addEventListener("agentkit-studio:agent-view", change);
      return () => window.removeEventListener("agentkit-studio:agent-view", change);
    }, []);
    return h('div', { className: 'studio-template-surface studio-agent-hub' },
      h('div', { className: 'ak-agent-hub-navigation' },
        h(StudioSubnav, { variant: 'segmented', ariaLabel: '智能体页面', value: view, onChange: choose,
          items: [{ id: 'mine', label: '我的智能体' }, { id: 'teams', label: '我的专家团' }, { id: 'catalog', label: '智能体广场' }] })),
      view === 'mine' ? h(AgentWorkspace, { onNavigate, onOpenCatalog: () => choose('catalog') })
        : h(ui.StudioTemplateSquare, { savedTeams: view === 'teams', onNavigate, onChoose: choose }));
  }
  return { ExpertCatalogPage, StudioAgentHub, TemplateConnector };
}
export {
  createExpertPages
};
