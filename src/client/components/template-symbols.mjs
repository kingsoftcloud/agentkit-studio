// Small, local illustrations give the grid a stable identity without a network round trip.
const colors = [
  ['#e8eeff', '#405cc2'], ['#def5ed', '#10765e'], ['#fff0d8', '#a9620b'],
  ['#efeafe', '#7551bc'], ['#fae7ec', '#b24868'], ['#e1f2fb', '#2474a3'],
];
const shapes = [
  [/日历|日程|calendar/i, 0, 'M4 6h16v15H4zM8 3v5m8-5v5M4 11h16m-12 5h1m3 0h1'],
  [/会议|记录|meeting/i, 0, 'M4 4h16v12h-7l-6 5v-5H4zM8 8h8m-8 4h5'],
  [/对账|表格|excel|table|sheet/i, 1, 'M3 4h18v16H3zM3 9h18M9 9v11m3-5 2 2 4-4'],
  [/反馈|工单|调研|feedback/i, 3, 'M3 3h13v10H9l-4 3v-3H3zM10 17h5l4 4v-4h2V8h-2M7 7h5'],
  [/验收|检查|测试|qa\b/i, 0, 'M8 5H5v16h14V5h-3M9 3h6v4H9zM8 13l3 3 5-5'],
  [/比选|决策|方案|decision/i, 2, 'M12 3v17M4 6h16M8 21h8M5 7l-3 7h6L5 7zm14 0-3 7h6l-3-7z'],
  [/发布|上线|release/i, 1, 'M8 16 3 21m7-6-5-5 5-1C14 3 17 3 21 3c0 5-1 8-6 11l-1 5-4-4zm5-7 1 1'],
  [/周报|汇报|报告|report/i, 3, 'M3 20h18M5 16v-5m6 5V8m6 8V4M4 7l6-4'],
  [/复盘|故障|诊断|incident/i, 4, 'M3 10a9 9 0 1 1 2 8M3 5v5h5m4-3v5l4 2'],
  [/接口|API|协议/i, 5, 'M8 5H4v14h4m8-14h4v14h-4M9 12h6m-3-3 3 3-3 3'],
  [/代码|审查|开发|编程|Svelte|code|git/i, 0, 'M7 7l-5 5 5 5m10-10 5 5-5 5M14 4l-4 16'],
  [/校审|校对|编辑|写作|文案|写稿|撰写/i, 2, 'M15 5l4 4M4 20l4-1L21 6l-3-3L5 16zM13 20h7'],
  [/搜索|检索|研究|资料|Context7|search/i, 1, 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0zm-2 5 6 6M7 10h6'],
  [/文档|文稿|阅读|learn|doc/i, 5, 'M12 6C9 4 6 4 3 5v14q5-2 9 1 4-3 9-1V5q-5-2-9 1zm0 0v14M6 9h2m8 0h2'],
  [/数据|统计|图表|财务|分析|data/i, 1, 'M4 20V4m0 16h16M7 15l4-5 3 3 6-7m-5 0h5v5'],
];
const fallback = {
  team: 'M3 20a6 6 0 0 1 12 0m-2-12a4 4 0 1 1-8 0 4 4 0 0 1 8 0zm3-3a4 4 0 0 1 0 7m1 3q4 1 4 5',
  skill: 'M12 2l2.5 7.5L22 12l-7.5 2.5L12 22l-2.5-7.5L2 12l7.5-2.5z',
  mcp: 'M10 8l3-3a5 5 0 0 1 7 7l-3 3M14 16l-3 3a5 5 0 0 1-7-7l3-3m2 6 6-6',
};
export function templateSymbol(h, item, kind, size) {
  const match = shapes.find(([pattern]) => pattern.test(item.name));
  const [paper, ink] = colors[match?.[1] ?? item.id.length % colors.length];
  return h('svg', { width: size, height: size, viewBox: '0 0 40 40', 'aria-hidden': true },
    h('rect', { width: 40, height: 40, rx: 12, fill: paper }),
    h('path', { d: 'M27 0h1a12 12 0 0 1 12 12v8Q29 19 27 0Z', fill: ink, opacity: .09 }),
    h('path', { d: match?.[2] || fallback[kind], transform: 'translate(8 8)', stroke: ink,
      fill: 'none', strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round' }));
}
