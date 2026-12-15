import { createTemplateConnector } from '../components/template-connector.mjs';
import { createPersonalDirectory } from './personal-directory.mjs';
import peopleStyles from '../styles/people.css.mjs';

const pages = { experts: '我的专家', teams: '我的专家团', mine: '智能体管理' };
const storageKey = 'agentkit-studio:agents-view';

export function createExpertPages(context) {
  const { ui, hostRemote, window = globalThis.window } = context;
  const { React, AgentWorkspace } = ui;
  const { createElement: h, useState, useEffect, useRef } = React;
  const TemplateConnector = createTemplateConnector({ ui, hostRemote });
  const { PersonalDirectory, MyExperts } = createPersonalDirectory(context);

  function StudioAgentHub({ onNavigate, dshModel, initialView }) {
    const [view, setView] = useState(() => {
      let current = initialView;
      try { current ||= window.localStorage.getItem(storageKey); } catch {}
      return Object.hasOwn(pages, current) ? current : 'experts';
    });
    const [browse, setBrowse] = useState(false);
    const [seed, setSeed] = useState(null);
    const root = useRef(null);
    const choose = next => {
      setBrowse(false);
      setSeed(null);
      setView(next);
      try { window.localStorage.setItem(storageKey, next); } catch {}
    };
    useEffect(() => {
      const change = ({ detail }) => {
        if (Object.hasOwn(pages, detail)) choose(detail);
      };
      window.addEventListener('agentkit-studio:agent-view', change);
      return () => window.removeEventListener('agentkit-studio:agent-view', change);
    }, []);
    useEffect(() => {
      const frame = root.current?.closest('[data-studio-page-frame]');
      if (frame) frame.scrollTop = 0;
    }, [view, browse, seed]);

    const kind = view === 'teams' ? 'team' : 'agent';
    const personal = { initialKind: kind, dshModel, onNavigate, onCustomize: view === 'mine' ? undefined : setSeed,
      onDiscover: () => setBrowse(true), onReturn: () => setBrowse(false) };
    function content() {
      if (seed) return h(ui.AgentCreatePage, { creationSeed: seed,
        onBack: () => setSeed(null), onCreated: () => choose('experts') });
      if (browse) return h(ui.StudioTemplateSquare, { ...personal, scoped: pages[view], key: kind });
      if (view === 'teams') return h(ui.StudioTemplateSquare, { ...personal,
        savedTeams: true, onCreateExpert: () => choose('experts') });
      return h(AgentWorkspace, { key: view, directory: view === 'experts' ? MyExperts : undefined,
        onOpenCatalog: personal.onDiscover, onNavigate, dshModel, onCustomize: setSeed });
    }

    return h('div', { ref: root, className: 'studio-template-surface studio-agent-hub',
      'data-people-view': view, 'data-browsing': browse || undefined },
      h('style', null, peopleStyles),
      !seed && h('header', { className: 'ak-agent-hub-navigation', 'data-studio-header': true },
        h('nav', { className: 'ak-library-switch', 'aria-label': '智能体页面' },
          Object.entries(pages).map(([key, label]) => h('button', { key, type: 'button',
            'aria-pressed': view === key, onClick: () => choose(key) }, label))),
        h('div', { className: 'studio-page-actions' })),
      content());
  }
  return { StudioAgentHub, TemplateConnector, PersonalDirectory };
}
