import { createCatalogImage } from '../../../packages/expert-catalog/src/catalog-image.mjs';
import { templateSymbol } from '../components/template-symbols.mjs';

function createTemplateSquare({ ui, hostRemote, window = globalThis.window, CustomEvent = globalThis.CustomEvent }) {
  const { React, StudioSubnav } = ui;
  const { createElement: h, useState } = React;
  const useImage = createCatalogImage(React, hostRemote);
  function TemplateArtwork({ item, size = 54, kind = 'skill', detail = false }) {
    const { node, url } = useImage(item, detail);
    return h('span', { ref: node, style: { width: size, height: size, flex: 'none', display: 'inline-flex',
      borderRadius: size * 0.28, overflow: 'hidden' } }, url
      ? h('img', { src: url, alt: '', width: size, height: size, decoding: 'async', style: { objectFit: 'cover' } })
      : templateSymbol(h, item, kind, size));
  }
  function StudioTemplateSquare({ savedTeams, onNavigate, onChoose }) {
    const [kind, setKind] = useState('expert');
    const [query, setQuery] = useState('');
    const [collection, setCollection] = useState('studio');
    const [hasCollections, setHasCollections] = useState(false);
    function openLibrary(resourceKind) {
      try {
        window.localStorage.setItem('agentkit-studio:resource-kind', resourceKind);
        window.localStorage.setItem('agentkit-studio:resource-library-view', 'catalog');
      } catch {}
      onNavigate?.('studio-resources');
    }
    return h(
      "div",
      { className: "sq-page studio-template-surface" },
      h("style", null, `
      .sq-page{color:var(--dsw-alias-label-primary,#202124);max-width:1900px;margin:auto}.sq-nav{display:flex;gap:28px;margin:22px 30px 0;border-bottom:1px solid var(--dsw-alias-border-l3,#ececef);padding-bottom:13px}.sq-tab{display:flex;align-items:center;gap:8px;border:0;background:none;font:inherit;font-size:19px;font-weight:550;color:var(--dsw-alias-label-secondary,#777);cursor:pointer;padding:7px 0}.sq-tab[aria-selected=true]{color:var(--dsw-alias-label-primary,#202124)}.sq-tab span{font-size:23px}.sq-page>.rl-page,.sq-team-page{padding:22px 30px 40px}.sq-page .ec-page{padding-top:18px}.sq-page button:focus-visible{outline:2px solid #597896;outline-offset:3px}.sq-toolbar{display:flex;justify-content:space-between;align-items:center;gap:14px;margin:0 0 22px}.sq-btn{border:1px solid var(--dsw-alias-border-l3,#e7e8eb);border-radius:9px;padding:9px 14px;background:var(--dsw-alias-bg-layer-1,#fff);color:inherit;cursor:pointer;font:inherit;font-size:13px}.sq-btn.primary{background:#22252a;color:white;border-color:#22252a}.sq-muted{color:var(--dsw-alias-label-secondary,#777);font-size:12px;line-height:1.8}.sq-card-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(270px,100%),1fr));gap:16px}.sq-team-card{border:1px solid var(--dsw-alias-border-l3,#e7e8eb);border-radius:18px;padding:21px;background:var(--dsw-alias-bg-layer-1,#fff);position:relative}.sq-team-card:hover{box-shadow:0 8px 24px #2028380b}.sq-team-card h3{font-size:17px;margin:13px 0 8px}.sq-team-card p{min-height:42px;font-size:13px;line-height:1.7;color:var(--dsw-alias-label-secondary,#777)}.sq-team-mark{display:grid;place-items:center;width:50px;height:50px;border-radius:15px;font-size:26px;background:linear-gradient(145deg,#d8e8ff,#eae0fa);color:#5263a0}.sq-team-actions{display:flex;gap:8px;margin-top:18px}.sq-modal{box-sizing:border-box;width:min(856px,calc(100vw - 36px));max-height:calc(100dvh - 60px);border:1px solid var(--dsw-alias-border-l3,#eee);border-radius:23px;padding:28px;background:var(--dsw-alias-bg-layer-1,#fff);color:inherit;overflow:auto}.sq-modal::backdrop{background:#20243038;backdrop-filter:blur(5px)}.sq-modal h2{margin:0;font-size:22px}.sq-modal label{display:block;font-size:13px;margin:15px 0}.sq-modal input,.sq-modal textarea,.sq-modal select{display:block;width:100%;padding:10px 12px;margin-top:7px;background:var(--dsw-alias-bg-layer-1,#fff);color:inherit;border:1px solid var(--dsw-alias-border-l3,#ddd);border-radius:8px;font:inherit;box-sizing:border-box}.sq-modal textarea{resize:vertical;min-height:74px;line-height:1.7}.sq-member{border:1px solid var(--dsw-alias-border-l3,#e8e9ee);border-radius:13px;margin:14px 0;padding:16px;background:color-mix(in srgb,currentColor 2%,transparent)}.sq-member-row{display:grid;grid-template-columns:1fr 1fr;gap:12px}.sq-sticky{position:sticky;bottom:-28px;padding:15px 0;background:var(--dsw-alias-bg-layer-1,#fff);display:flex;justify-content:flex-end;gap:10px}.sq-error{color:#ab3b23;background:#fff0e9;border-radius:9px;padding:12px;font-size:13px}.sq-run-member{display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid var(--dsw-alias-border-l3,#eee);padding:11px 0;font-size:13px}.sq-result{white-space:pre-wrap;font:inherit;line-height:1.8;font-size:13px;max-height:360px;overflow:auto}.sq-run-task{border-radius:9px;padding:10px;background:color-mix(in srgb,currentColor 4%,transparent);margin:8px 0;font-size:13px}@media(max-width:650px){.sq-nav{gap:18px;margin-inline:16px}.sq-tab{font-size:16px}.sq-page>.rl-page,.sq-team-page{padding:18px 16px}.sq-member-row{grid-template-columns:1fr}}`),
      h('style', null, `
        .sq-page { max-width: 960px; padding: 0 clamp(24px, 4vw, 48px) 48px; }
        .sq-page .sq-nav { gap: 8px; flex-wrap: wrap; margin: 0 0 16px; padding: 0; border: 0; }
        .sq-page .sq-tab { height: 28px; padding: 0 10px; border-radius: 8px; font-size: 13px; font-weight: 400; color: var(--dsw-alias-label-tertiary, #999); }
        .sq-page .sq-tab span { font-size: 14px; }
        .sq-page .sq-tab:hover, .sq-page .sq-tab[aria-selected=true] { background: var(--dsw-alias-interactive-bg-hover, #f0f0f0); color: var(--dsw-alias-label-primary); }
        .sq-page > .rl-page, .sq-page .sq-team-page, .sq-page .ec-page { padding: 0; }
        .sq-page .ec-card, .sq-page .ec-collection, .sq-page .rl-card, .sq-page .sq-team-card { border: .5px solid var(--dsw-alias-border-l2, #e5e5e5); border-radius: var(--dsw-radius-xl, 16px); box-shadow: none; transform: none; }
        .sq-page .rl-card, .sq-page .sq-team-card, .sq-page .ec-card-main { padding: 16px; }
        .sq-page .ec-card { padding: 0; }
        .sq-page .ec-card h3, .sq-page .sq-team-card h3 { font-size: 14px; line-height: 20px; font-weight: 500; }
        .sq-page .ec-page h2 { font-size: 16px; font-weight: 500; }
        .sq-page .ec-card:hover, .sq-page .ec-collection:hover, .sq-page .rl-card:hover, .sq-page .sq-team-card:hover { box-shadow: none; transform: none; border-color: var(--dsw-alias-border-l3); }
        .sq-page .ec-categories { gap: 8px; }
        .sq-page .ec-category { height: 28px; padding: 0 10px; border-radius: 8px; font-size: 13px; font-weight: 400; }
        .sq-page .ec-category[aria-pressed=true] { font-weight: 400; background: var(--dsw-alias-interactive-bg-hover); }
        .sq-page .ec-sort { padding: 0; border: 0; gap: 8px; background: transparent; }
        .sq-page .ec-sort button { border-radius: 14px; box-shadow: none; }
        .sq-page .ec-button, .sq-page .sq-btn { min-height: 32px; padding: 0 12px; border-width: .5px; border-radius: 16px; font-size: 13px; line-height: 20px; }
        .sq-page .ec-button.primary, .sq-page .sq-btn.primary { background: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-label-primary-foreground); border-color: transparent; }
      `),
      h('style', null, `
        .sq-page .sq-discovery { display:flex; gap:12px; flex-wrap:wrap; align-items:center; margin:0 0 20px; }
        .sq-page .sq-discovery .af-input { width:auto; flex:1 1 176px; min-width:100px; max-width:340px; margin-left:auto; }
        .sq-page .sq-discovery select { width:auto; }
        .sq-page .sq-tools { display:flex; gap:6px; align-items:center; flex-wrap:wrap; font-size:13px; border-inline-start:1px solid var(--dsw-alias-border-l2); padding-inline-start:8px; }
        .sq-page .sq-tools button { background:none; color:var(--dsw-alias-label-primary); cursor:pointer; font:inherit; padding:4px 6px; border:0; }
        .sq-page .sq-tools button:hover { text-decoration: underline; }
        .sq-page .sq-team-card { display:flex; flex-direction:column; gap:10px; text-align:left; min-width:0; }
        .sq-page .sq-team-card .sq-team-actions { margin-top:auto; justify-content:space-between; align-items:center; }
        .sq-page .sq-team-title { display:flex; gap:12px; align-items:center; min-width:0; font-size:15px; overflow-wrap:anywhere; }
        .sq-page .sq-team-title strong { font-weight:550; }
        .sq-page .sq-team-card .sq-team-edit { background:transparent; border:0; cursor:pointer; color:var(--dsw-alias-label-secondary); font-size:13px; padding:6px 0; }
        .sq-page .sq-team-card .sq-team-edit:hover { text-decoration:underline; }
        .sq-page .sq-team-card h3,.sq-page .sq-team-card p { margin:0; }
        .sq-page .sq-team-card p { line-height:1.6; font-size:13px; color:var(--dsw-alias-label-secondary); }
        .sq-page .sq-team-card .sq-review { border:0; background:none; text-align:left; color:inherit; padding:0; font:inherit; cursor:pointer; display:grid; gap:12px; }
        .sq-page .sq-run-member { gap:10px; align-items:baseline; }
        .sq-page .sq-run-member strong { flex:none; }
        .sq-page .sq-team-role { display:grid; grid-template-columns:7.5em 1fr; align-items:baseline; gap:12px; padding:12px 0; border-bottom:1px solid var(--dsw-alias-border-l2); overflow-wrap:anywhere; font-size:13px; line-height:1.65; }
        .sq-page .sq-team-role strong { font-weight:500; }
        .sq-page .sq-team-role small { display:block; color:var(--dsw-alias-label-secondary); }
        .sq-page .sq-team-setup { margin-top:12px; display:grid; gap:10px; }
        @media(max-width:600px){
          .sq-page { padding:0 16px 28px; }
          .sq-page .sq-discovery { column-gap:6px; }
          .sq-page .sq-modal { padding:18px; }
          .sq-page .sq-sticky { bottom:-18px; }
          .sq-page .sq-discovery .af-input { order:2; margin:0; max-width:none; }
          .sq-page .sq-discovery select { order:3; }
          .sq-page .sq-team-role { grid-template-columns:1fr; gap:3px; }
          .sq-page .sq-team-role small { display:inline-block; margin-left:8px; }
        }
      `),
      !savedTeams && h('div', { className: 'sq-discovery' },
        h(StudioSubnav, { ariaLabel: '模板类型', value: kind, onChange: setKind,
          items: [{ id: 'expert', label: '专家' }, { id: 'team', label: '专家团' }] }),
        h('div', { className: 'sq-muted sq-tools' },
          h('button', { onClick: () => openLibrary('skill') }, '技能模板 ↗'),
          h('button', { onClick: () => openLibrary('mcp') }, '连接器模板 ↗')),
        h('input', { type: 'search', className: 'af-input', placeholder: '搜索专家或专家团', 'aria-label': kind === 'team' ? '搜索专家团模板' : '搜索专家',
          value: query, onChange: event => setQuery(event.target.value) }),
        hasCollections && h('select', { className: 'af-select studio-pick-quiet', 'aria-label': '模板来源', value: collection, onChange: e => setCollection(e.target.value) },
          h('option', { value: 'studio' }, 'Studio 精选'), h('option', { value: 'community' }, '社区模板'))),
      savedTeams || kind === 'team'
        ? h(ui.StudioTeamsPage, { key: savedTeams ? 'saved' : collection, savedTeams, collection, onCollections: setHasCollections, search: query,
          onDiscover: () => { setKind('team'); setQuery(''); onChoose('catalog'); } })
        : h(ui.ExpertCatalogPage, { key: collection, inline: true, collection, onCollections: setHasCollections, search: query, onSearch: setQuery })
    );
  }
  return { TemplateArtwork, StudioTemplateSquare };
}
export {
  createTemplateSquare
};
