export function breadcrumb(h, { parent, current, onBack, label, autoFocus }) {
  return h('nav', { className: 'ak-breadcrumb', 'aria-label': '面包屑' },
    h('button', { type: 'button', onClick: onBack, 'aria-label': label || ('返回' + parent), autoFocus }, parent),
    h('span', { 'aria-hidden': true }, '›'),
    h('span', { 'aria-current': 'page' }, current));
}
