import { BRAND } from '../theme.mjs';

// Windows paints its native caption above the web view. The desktop preload
// observes body style changes and resolves this fill against the live palette.
const captions = new WeakMap();
const fillKey = '--studio-window-controls-fill';

export function syncAgentCaption(backdrop, drawer = false) {
  const doc = backdrop?.ownerDocument;
  if (!doc?.documentElement.hasAttribute('data-windows-titlebar') || !doc.querySelector('[data-studio-page="agents"]')) return;
  const { style } = doc.body;
  let caption = captions.get(doc);
  if (!caption) {
    caption = { original: style.getPropertyValue(fillKey), priority: style.getPropertyPriority(fillKey), layers: [] };
    captions.set(doc, caption);
  }
  const layer = { drawer };
  const paint = () => {
    // The right drawer covers the controls. A modal dims the surface beneath it.
    let fill = 'var(--dsw-specific-sidebar-fill)';
    for (const item of caption.layers) {
      fill = item.drawer ? 'var(--studio-agent-panel)' : 'color-mix(in srgb, ' + fill + ', var(--studio-agent-dim))';
    }
    style.setProperty(fillKey, fill);
  };
  caption.layers.push(layer);
  paint();
  return () => {
    const index = caption.layers.indexOf(layer);
    if (index < 0) return;
    caption.layers.splice(index, 1);
    if (caption.layers.length) paint();
    else {
      style.setProperty(fillKey, caption.original, caption.priority);
      captions.delete(doc);
    }
  };
}

const syncDrawerCaption = backdrop => syncAgentCaption(backdrop, true);

export function createResourceDialog({ React, buttonStyle }) {
  const { createElement: h } = React;
  function ResourceDialog({ title, detail, children, onClose, wide = false, placement, manageFocus = false }) {
    const right = placement === 'right';
    const trapsKeys = right || manageFocus;
    const handleKeys = event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); return; }
      if (event.key !== 'Tab') return;
      const controls = [...event.currentTarget.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]')]
        .filter(control => control.tabIndex >= 0);
      const first = controls[0], last = controls[controls.length - 1];
      if (event.shiftKey ? event.target === first : event.target === last) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }
    };
    return h('div', {
      role: 'presentation',
      className: 'studio-dialog-backdrop',
      ref: right ? syncDrawerCaption : syncAgentCaption,
      onMouseDown: event => { if (event.target === event.currentTarget) onClose(); },
      style: { position: 'fixed', inset: 0, zIndex: 50, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)',
        placeItems: right ? 'stretch end' : 'center', padding: right ? 0 : 'var(--studio-dialog-gutter, 24px)',
        background: right ? 'rgba(15, 23, 42, 0.38)' : 'rgba(7, 14, 24, 0.46)' },
    }, h('section', {
      role: 'dialog', 'aria-modal': 'true', 'aria-label': title, 'data-studio-dialog': 'true',
      'data-studio-dialog-placement': right ? 'right' : undefined,
      onKeyDown: trapsKeys ? handleKeys : undefined,
      style: right ? undefined : { boxSizing: 'border-box', width: `min(${wide ? 920 : 680}px, 100%)`,
        maxHeight: 'min(760px, calc(var(--studio-dialog-viewport, 100vh) - 2 * var(--studio-dialog-gutter, 24px)))',
        overflow: 'auto', overscrollBehavior: 'contain', border: '1px solid ' + BRAND.border, borderRadius: '16px',
        padding: 'var(--studio-dialog-padding, 20px)', background: BRAND.surface, boxShadow: '0 22px 70px rgba(7, 14, 24, 0.28)' },
    }, h('div', { className: right ? 'ak-observe-drawer-header' : undefined, style: right ? undefined : { display: 'flex', justifyContent: 'space-between', gap: '12px', alignItems: 'flex-start', marginBottom: '16px' } },
      h('div', { style: { minWidth: 0, overflowWrap: 'anywhere' } },
        h('h2', { style: right ? undefined : { margin: 0, color: BRAND.ink, fontSize: 'var(--studio-dialog-title-size, 18px)' } }, title),
        detail ? h('p', { style: right ? undefined : { margin: '6px 0 0', color: BRAND.inkMuted, fontSize: '12px', lineHeight: 1.5 } }, detail) : null),
      // The drawer's close button overlaps the macOS window drag strip.
      h('button', { type: 'button', 'aria-label': '关闭', 'data-studio-no-drag': right || undefined,
        onClick: onClose, autoFocus: trapsKeys || undefined, style: right ? undefined : { ...buttonStyle(), padding: '5px 9px', fontSize: '14px' } }, '×')),
      right ? h('div', { className: 'ak-observe-drawer-body' }, children) : children));
  }
  return ResourceDialog;
}
