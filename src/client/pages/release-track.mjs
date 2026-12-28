// Shared geometry for the local panel, its log drawer and the cloud release.
// Each surface owns its data, status mapping and click behavior.
export function releaseStageControl(h, { title, caption, phase, status, index, control }) {
  const symbol = phase === 'done'
    ? h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('path', { d: 'M3 8l3 3 7-7' }))
    : phase === 'failed' ? '×' : phase === 'unknown' ? '…' : phase === 'skipped' ? '–'
      : phase === 'running' ? null : index + 1;
  const label = title + ' · ' + status;
  return h(control ? 'button' : 'div', {
    className: 'ak-release-stage', 'data-phase': phase, title: label, 'aria-label': label,
    ...(control ? { type: 'button', ...control } : { role: 'group' }),
  },
  h('span', { className: 'ak-release-marker', 'aria-hidden': true }, symbol),
  h('strong', null, title),
  h('span', { className: 'ak-release-caption' }, caption));
}
