import { createElement as h } from 'react';

const paths = {
  studio: 'M4.5 4h15A1.5 1.5 0 0 1 21 5.5v10a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 15.5v-10A1.5 1.5 0 0 1 4.5 4ZM8 20h8m-4-3v3',
  cloud: 'M7 18.5a5 5 0 0 1-.4-10 6 6 0 0 1 11.5.9 4.6 4.6 0 0 1-.7 9.1Z',
  phone: 'M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2ZM11 19h2',
  qr: 'M3 8V4a1 1 0 0 1 1-1h4m8 0h4a1 1 0 0 1 1 1v4m0 8v4a1 1 0 0 1-1 1h-4m-8 0H4a1 1 0 0 1-1-1v-4M7 7h3v3H7Zm7 0h3v3h-3Zm-7 7h3v3H7Zm7 0h.5v3H17m0-3h.1',
  settings: 'm10 3 .5-1h3l.7 2.2 2.6 1.5L19 5l2 3.4-1.7 1.6v4L21 15.6 19 19l-2.2-.7-2.6 1.5-.7 2.2h-3l-.7-2.2-2.6-1.5L5 19l-2-3.4L4.7 14v-4L3 8.4 5 5l2.2.7 2.6-1.5ZM15.3 12a3.3 3.3 0 1 1-6.6 0 3.3 3.3 0 0 1 6.6 0Z',
  lock: 'M6.5 10h11a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 19.5v-8A1.5 1.5 0 0 1 6.5 10ZM8 10V7a4 4 0 0 1 8 0v3m-4 4v2.5',
  shield: 'm12 2 8 3v6c0 5-4 9-8 11-4-2-8-6-8-11V5Zm-3.5 9.8 2.3 2.4 4.8-5',
  chat: 'M8 18H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-5l-5 3Zm0-9h8m-8 4h5',
  refresh: 'M20 4v5h-5m-11 11v-5h5m11-6a8.4 8.4 0 0 0-15.6-.8M4 15a8.4 8.4 0 0 0 15.6.8',
  plus: 'M12 5v14M5 12h14',
  right: 'm9 6 6 6-6 6',
  next: 'M4 12h16m-6-6 6 6-6 6',
  up: 'M12 20V4m-7 7 7-7 7 7',
  back: 'm15 5-7 7 7 7',
  close: 'M6 6l12 12M6 18 18 6',
  switch: 'M4 8h16l-4-4M20 16H4l4 4',
  search: 'M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0ZM16 16l5 5',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v5l3.5 2',
  exit: 'M11 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5m-1-8h11l-4-4m4 4-4 4',
  share: 'M8 9H5v12h14V9h-3m-4 5V3m-4 4 4-4 4 4',
  check: 'm5 12 4 4L19 6',
  copy: 'M9 9h11v12H9ZM5 16H4V3h11v2',
  link: 'm9 15 6-6m-4-2 2.3-2.3a4.25 4.25 0 0 1 6 6L17 13M7 11l-2.3 2.3a4.25 4.25 0 0 0 6 6L13 17',
  edit: 'M15 5l4 4M4 20l4.5-1 12-12a1.5 1.5 0 0 0 0-2L19 3.5a1.5 1.5 0 0 0-2 0l-12 12Z',
  offline: 'M3 3l18 18M2 8q2-2 4-2.5m4-1q6-1 12 3.5M5 12q2-2 5-2.5m6 .5 3 2M8.5 16q3.5-3 7 0m-3.5 3h.01',
};

export function Icon({ name, size = 20 }) {
  return h('svg', { className: 'remote-icon', 'aria-hidden': true, width: size, height: size,
    viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.85,
    strokeLinecap: 'round', strokeLinejoin: 'round' }, h('path', { d: paths[name] }));
}

// A small illustration shared by the first-run guide and the last connection.
export function Devices({ compact = false }) {
  const rect = (x, y, width, height, rx, fill, extra = {}) => h('rect', { x, y, width, height, rx, fill, ...extra });
  const line = (d, stroke, strokeWidth = 2, extra = {}) => h('path', { d, stroke, strokeWidth, fill: 'none',
    strokeLinecap: 'round', strokeLinejoin: 'round', ...extra });
  const gradient = (id, a, b) => h('linearGradient', { id, x1: '0%', y1: '0%', x2: '100%', y2: '100%' },
    h('stop', { stopColor: a }), h('stop', { offset: 1, stopColor: b }));
  const id = compact ? 'resume' : 'guide';
  return h('svg', { viewBox: '0 0 226 160', 'aria-hidden': true, className: 'remote-illustration' },
    h('defs', null, gradient(id + '-shell', '#fbfdff', '#9fbbff'), gradient(id + '-screen', '#78acff', '#345fec'),
      gradient(id + '-phone', '#435fa9', '#142963')),
    h('ellipse', { cx: 116, cy: 137, rx: 90, ry: 9, fill: '#2757cc', opacity: .1 }),
    line('M26 62C8 91 32 133 102 143S213 101 205 70C199 45 161 29 123 27', '#82a5ff', 1.6, { strokeDasharray: '3 6' }),
    h('g', { transform: 'translate(32 42) skewY(-6)' },
      rect(6, 4, 131, 83, 10, '#7596e6'), rect(3, 1, 131, 83, 10, 'url(#' + id + '-shell)', { stroke: '#fff', strokeWidth: 1.4 }),
      rect(9, 7, 119, 71, 6, 'url(#' + id + '-screen)'),
      line('M-1 86h139l9 5a5 5 0 0 1-5 5H0a5 5 0 0 1-5-5z', '#7896de', 1, { fill: '#a7bef6' }),
      rect(-6, 84, 154, 7, 3.5, '#f9fbff'), rect(53, 84, 27, 3, 1.5, '#c2d2fa'),
      rect(24, 21, 72, 39, 7, '#fff', { opacity: .93 }),
      line('m34 33 5 5-5 5m10 0h8', '#3660ed', 3),
      line('M60 33h24m-24 9h15', '#aac2ff', 3)),
    h('g', { transform: 'translate(139 50) rotate(9 28 47)' },
      rect(2, 1, 53, 94, 12, '#7093e4'), rect(0, 0, 53, 94, 12, 'url(#' + id + '-phone)', { stroke: '#ecf4ff', strokeWidth: 2 }),
      rect(4, 4, 45, 86, 9, '#f8fbff'), rect(19, 6, 15, 4, 2, '#173064'),
      rect(9, 23, 23, 11, 4, '#d2e2ff'), rect(21, 39, 23, 11, 4, '#4b76f5'),
      rect(9, 55, 30, 11, 4, '#d2e2ff'), rect(18, 84, 17, 2.5, 1.25, '#93a9cf')),
    h('g', { transform: 'translate(114 -4) scale(2.45)' },
      line(paths.cloud, '#fff', .8, { fill: '#eaf4ff' }), line('m9 13 2 2 4-4', '#315ee6', 1.4)),
    line('M34 14v12m-6-6h12m154 7v9m-4.5-4.5h9', '#79a1fc', 2.5),
    h('circle', { cx: 209, cy: 91, r: 4.5, fill: '#31cab3' }));
}
