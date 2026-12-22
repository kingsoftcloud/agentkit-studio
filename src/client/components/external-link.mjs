export const KSYUN_API_KEY_URL = 'https://starflow.console.ksyun.com/#/apiKey';

export function externalLink(h, href, label) {
  return h('a', { className: 'studio-external-link', href, target: '_blank', rel: 'noopener noreferrer' },
    label, h('svg', { 'aria-hidden': true, width: 12, height: 12, viewBox: '0 0 16 16', fill: 'none' },
      h('path', { d: 'M4 12 12 4M5 4h7v7', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' })));
}
