import { createTemplateConnector } from '../components/template-connector.mjs';
function createExpertPages({ ui, hostRemote, window = globalThis.window }) {
  const { React, StudioSubnav, AgentWorkspace } = ui;
  const { createElement: h, useState, useEffect } = React;
  const TemplateConnector = createTemplateConnector({ ui, hostRemote });
  function StudioAgentHub({ onNavigate }) {
    const [view, setView] = useState(() => {
      try {
        const current = window.localStorage.getItem("agentkit-studio:agents-view");
        return current === "teams" ? current : "mine";
      } catch {
        return "mine";
      }
    });
    const discover = kind => onNavigate('discover', kind);
    const choose = (next) => {
      if (next === 'catalog') return discover('agent');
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
          items: [{ id: 'mine', label: '我的智能体' }, { id: 'teams', label: '我的专家团' }] })),
      view === 'mine' ? h(AgentWorkspace, { onNavigate, onOpenCatalog: () => choose('catalog') })
        : h(ui.StudioTemplateSquare, { savedTeams: true, onDiscover: () => discover('team') }));
  }
  return { StudioAgentHub, TemplateConnector };
}
export {
  createExpertPages
};
