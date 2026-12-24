// The two sheets are bundled artwork. No catalog content or third-party URL is needed to paint a card.
const symbols = [
  'briefcase clipboard memo calendar tear-off-calendar pushpin spiral-notepad round-pushpin',
  'file-folder open-file-folder card-file-box card-index-dividers ledger notebook-with-decorative-cover closed-book blue-book',
  'green-book books bookmark-tabs receipt newspaper chart-increasing bar-chart pie-chart',
  'calculator triangular-ruler straight-ruler magnifying-glass-tilted-left telescope flashlight light-bulb crystal-ball',
  'laptop desktop-computer keyboard computer-mouse floppy-disk optical-disk movie-camera film-frames',
  'clapper-board video-camera camera camera-with-flash television studio-microphone microphone musical-note',
  'headphone loudspeaker megaphone artist-palette paintbrush fountain-pen pencil mobile-phone',
  'telephone-receiver open-mailbox-with-raised-flag envelope-with-arrow e-mail inbox-tray outbox-tray package shopping-bags',
  'rocket globe-with-meridians globe-showing-asia-australia compass world-map satellite satellite-antenna gear',
  'nut-and-bolt wrench screwdriver toolbox microscope binoculars test-tube funnel',
  'magnet robot electric-plug battery key shield fingerprint locked',
  'unlocked construction vertical-traffic-light stop-sign bell alarm-clock hourglass-not-done stopwatch',
  'graduation-cap school backpack office-building house factory classical-building cityscape',
  'high-speed-train airplane delivery-truck ship bus flag trophy sports-medal',
  'bullseye game-die puzzle-piece video-game bowling kite magic-wand sparkles',
  'star crown gem-stone fire sun cloud rainbow snowflake',
  'high-voltage busts-in-silhouette handshake waving-hand speaking-head eye speech-balloon thought-balloon',
  'incoming-envelope heart-hands banner masks treasure ribbon wrapped-gift scroll',
  'bookmark label paperclip link card-index pen open-book orange-book',
  'notebook printer scanner input-numbers coin money-bag credit-card balance-scale',
  'seedling potted-plant sunflower deciduous-tree cactus umbrella four-leaf-clover deadline',
  'code cone cursor check quote swap database upload',
  'hot-beverage teapot fork-and-knife chef bento-box shortcake cookie popcorn',
  'network desk-globe store hard-hat podium award invention planner',
].join(' ').split(' ');

function seed(item) {
  let hash = 0;
  for (const c of String(item.id || item.label || item.name)) hash = (Math.imul(hash, 31) + c.codePointAt(0)) >>> 0;
  return hash;
}

function sheet(h, name, rows, index, size) {
  return h('span', { 'aria-hidden': true, className: 'ak-illustration ak-' + name, style: {
    width: size, height: size, flex: 'none', display: 'inline-block', borderRadius: '25%',
    backgroundImage: 'url("/agentkit/assets/agent-workbench/library-' + name + '.webp")',
    backgroundSize: '1600% ' + (rows * 100) + '%',
    backgroundPosition: (100 * (index % 16) / 15) + '% ' + (100 * Math.floor(index / 16) / (rows - 1)) + '%',
  } });
}

const fallbacks = [
  [/招聘|人才|人力|面试|\bhr\b|resume/i, 'briefcase'], [/股票|投研|证券|财报|投[资顾]|stock|finance/i, 'chart-increasing'],
  [/销售|开店|选品|零售|电商|shop|store/i, 'store'], [/海报|图像|摄影|图片|image|photo/i, 'camera'],
  [/写作|文案|文章|创作|出版|编辑|书写|write|editor/i, 'fountain-pen'], [/音乐|音频|播客|music|audio/i, 'headphone'],
  [/助手|助理|机器人|automate|agent/i, 'robot'], [/学习|教[学育]|课程|学校|education|learn/i, 'graduation-cap'],
  [/计划|项目|管理|规划|project|planner/i, 'clipboard'], [/社交|社区|消息|对话|chat|messag/i, 'speech-balloon'],
  [/天气|气象|weather/i, 'sun'], [/地图|旅游|旅行|出行|travel|maps?/i, 'compass'],
  [/法[律务]|合规|合同|legal/i, 'balance-scale'], [/审计|安全|风险|security/i, 'shield'],
  [/云端|服务部署|cloud/i, 'cloud'], [/测试|检查|校对|审核|test|check/i, 'check'],
  [/笔记|日记|备忘|note/i, 'notebook'], [/产品|构思|策划|idea/i, 'light-bulb'],
  [/日历|日程|calendar/i, 'calendar'], [/表格|excel|sheet/i, 'calculator'], [/网页|网站|web/i, 'globe-with-meridians'],
  [/会议|记录|meeting/i, 'memo'], [/编程|代码|开发|git|code/i, 'laptop'], [/邮件|mail/i, 'incoming-envelope'],
  [/视频|video/i, 'clapper-board'], [/文档|文稿|阅读|doc/i, 'books'], [/搜索|检索|研究|search/i, 'magnifying-glass-tilted-left'],
  [/演示|报告|PPT|图表|统计|数据|data/i, 'bar-chart'], [/设计|创意|绘图|design/i, 'artist-palette'],
];

export function expertPortrait(h, agent, size) {
  if (!agent || agent.metadata?.local === false || agent.deployment) return null;
  const source = agent.metadata?.templateSource;
  // #23854: without an explicitly designed template portrait, the detail
  // avatar falls through to the one fixed product image — never a per-ID pick.
  if (!source || !Number.isInteger(source.portrait)) return null;
  return templateSymbol(h, { id: source.id || agent.metadata?.id || agent.id, portrait: source.portrait }, 'agent', size);
}

export function templateSymbol(h, item, kind = item.kind, size = 48) {
  // Catalogs can supply miniature brand marks. Never load arbitrary remote images or active SVG.
  if (typeof item.logo === 'string' && item.logo.length <= 8192
      && /^data:image\/webp;base64,[a-zA-Z0-9+/]+=*$/.test(item.logo)) {
    return h('img', { className: 'ak-illustration ak-brand', alt: '', width: size, height: size, src: item.logo });
  }
  if (kind === 'agent') {
    const portrait = Number.isInteger(item.portrait) && item.portrait >= 0 && item.portrait < 256
      ? item.portrait : seed(item) % 256;
    return sheet(h, 'portraits', 16, portrait, size);
  }
  const match = symbols.includes(item.icon) ? item.icon : fallbacks.find(([pattern]) => pattern.test(item.name))?.[1];
  const symbol = symbols.indexOf(match);
  const fallback = kind === 'mcp' ? 'link' : kind === 'team' ? 'busts-in-silhouette' : 'puzzle-piece';
  return sheet(h, 'symbols', 12, symbol < 0 ? symbols.indexOf(fallback) : symbol, size);
}
