import { templateSymbol } from '../components/template-symbols.mjs';
import teamStyles from '../styles/teams.css.mjs';

export function createTemplateSquare({ ui }) {
  const h = ui.React.createElement;
  function TemplateArtwork({ item, kind, size }) {
    return templateSymbol(h, item, kind, size);
  }
  function StudioTemplateSquare(props) {
    return h('div', { className: 'sq-page studio-template-surface' },
      h('style', null, teamStyles), h(ui.StudioTeamsPage, props));
  }
  return { TemplateArtwork, StudioTemplateSquare };
}
