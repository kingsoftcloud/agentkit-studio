import { agentIcon } from '../components/agent-table.mjs';
import { createTemplateConnector } from '../components/template-connector.mjs';
import { createPersonalDirectory } from './personal-directory.mjs';
import peopleStyles from '../styles/people.css.mjs';

const pages = { mine: '我的智能体', square: '智能体广场', experts: '我的专家', teams: '我的专家团' };
const tabs = ['mine', 'square'].map(id => ({ id, label: pages[id] }));

export function createExpertPages(context) {
  const { ui, hostRemote, window = globalThis.window } = context;
  const { React, AgentWorkspace, StudioSubnav, Menu, MenuItemButton } = ui;
  const { createElement: h, useState, useEffect, useRef } = React;
  const TemplateConnector = createTemplateConnector({ ui, hostRemote });
  const { PersonalDirectory, PersonalMenu, MyExperts } = createPersonalDirectory(context);

  function StudioAgentHub({ onNavigate, dshModel, initialView }) {
    const [view, setView] = useState(Object.hasOwn(pages, initialView) ? initialView : 'mine');
    const [menuOpen, setMenuOpen] = useState(false);
    const [browse, setBrowse] = useState(false);
    const [seed, setSeed] = useState(null);
    const root = useRef(null);
    const choose = next => {
      setMenuOpen(false);
      setBrowse(false);
      setSeed(null);
      setView(next);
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
      if (view === 'square') return h(ui.StudioTemplateSquare, { key: 'square', peopleOnly: true, dshModel, onNavigate });
      if (view === 'teams') return h(ui.StudioTemplateSquare, { key: 'teams', ...personal,
        savedTeams: true, onCreateExpert: () => choose('experts') });
      return h(AgentWorkspace, { key: view, directory: view === 'experts' ? MyExperts : undefined,
        onOpenCatalog: personal.onDiscover, onNavigate, dshModel, onCustomize: setSeed });
    }

    return h('div', { ref: root, className: 'studio-template-surface studio-agent-hub' },
      h('style', null, peopleStyles),
      !seed && h('header', { className: 'ak-agent-hub-navigation', 'data-studio-header': true },
        h('div', { className: 'ak-agent-hub-title' },
          h('h1', null, '智能体'),
          view !== 'mine' && h(Menu, { open: menuOpen, portal: true, align: 'end',
            listClassName: 'studio-menu', onClose: () => setMenuOpen(false),
            anchor: h('button', { type: 'button', className: 'ak-personal-menu', 'aria-haspopup': 'menu',
              'aria-expanded': menuOpen, onClick: () => setMenuOpen(open => !open) },
            view === 'square' ? '我的' : pages[view], agentIcon(h, 'chevron')) },
          ['experts', 'teams'].map(id => h(MenuItemButton, { key: id, onSelect: () => choose(id) }, pages[id])))),
        h('div', { className: 'ak-agent-hub-switch' },
          h(StudioSubnav, { variant: 'segmented', ariaLabel: '智能体页面', items: tabs,
            value: view === 'mine' ? 'mine' : 'square', onChange: choose }),
          h('div', { className: 'studio-page-actions' }))),
      content());
  }
  return { StudioAgentHub, TemplateConnector, PersonalDirectory, PersonalMenu };
}
