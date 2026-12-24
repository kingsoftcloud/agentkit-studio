import responsiveStyles from '../styles/responsive.css.mjs';
import automationStyles from '../styles/automation.css.mjs';
import formsStyles from '../styles/forms.css.mjs';
import pluginLayoutStyles from '../styles/plugin-layout.css.mjs';
import overviewStyles from '../styles/overview.css.mjs';
import agentFormStyles from '../styles/agent-form.css.mjs';
import agentWorkbenchStyles from '../styles/agent-workbench.css.mjs';
import agentThemeStyles from '../styles/agent-theme.css.mjs';
import welcomeStyles from '../styles/welcome.css.mjs';
import agentAvatarSheet from '../assets/agent-avatar-sheet.mjs';
import deliveryStyles from '../styles/delivery.css.mjs';
import observabilityStyles from '../styles/observability.css.mjs';
import localTraceFactsStyles from '../styles/local-trace-facts.css.mjs';
import traceComponentStyles from '../styles/trace-components.css.mjs';
import cloudTraceListStyles from '../styles/cloud-trace-list.css.mjs';
import cloudTraceDetailStyles from '../styles/cloud-trace-detail.css.mjs';
import localEvaluationCasesStyles from '../styles/local-evaluation-cases.css.mjs';
import dragRegionStyles from '../styles/drag-region.css.mjs';
import agentAvatarStyles from '../styles/agent-avatar.css.mjs';
import iconfontStyles from '../styles/iconfont.css.mjs';
import { leaseDocumentResource } from './document-resource.mjs';
import { AGENTKIT_STUDIO_BRAND as PRODUCT_BRAND, AGENTKIT_STUDIO_MARK_SVG as STUDIO_MARK_SVG } from '../../brand.js';

/** DSH's Windows preload marks the document element; the marker selects the shell. */
const WINDOWS_TITLEBAR_ATTRIBUTE = 'data-windows-titlebar';
/** DSH's desktop preloads mark the host platform on the document element. */
const PLATFORM_ATTRIBUTE = 'data-platform';
/** Marks the elements whose inline app-region the plugin owns, for verification. */
const WINDOW_REGION_ATTRIBUTE = 'data-studio-window-region';
/** Marks the plugin's one explicit Windows drag surface. */
const WINDOW_DRAG_STRIP_ATTRIBUTE = 'data-studio-window-drag-strip';
/** Marks the plugin's one explicit macOS title-band drag surface. */
const MACOS_DRAG_STRIP_ATTRIBUTE = 'data-studio-macos-drag-strip';

/**
 * Whether this document belongs to the Windows desktop shell.
 *
 * The preload marker is authoritative. The Electron/Windows user-agent pair is
 * the fallback for a plugin that boots before the marker lands; a plain browser
 * on Windows never matches the Electron half, so the web surface gains no
 * overlay and keeps its own click handling.
 * @param ownerDocument - document the product effects write to.
 * @returns true for the Windows desktop document only.
 */
function isWindowsDesktopDocument(ownerDocument) {
  const root = ownerDocument?.documentElement;
  if (root?.hasAttribute?.(WINDOWS_TITLEBAR_ATTRIBUTE)) return true;
  const userAgent = String(ownerDocument?.defaultView?.navigator?.userAgent || '');
  return /Electron/i.test(userAgent) && /Windows/i.test(userAgent);
}

/**
 * Whether this document belongs to the macOS desktop shell.
 *
 * `data-platform='darwin'` is the marker DSH's desktop preload sets
 * (`document.documentElement.dataset.platform = process.platform`); the
 * Electron/Mac user agent pair is the fallback for a plugin that boots before
 * the marker lands. A plain browser on macOS never matches the Electron half,
 * so the web surface gains no overlay and keeps its own click handling.
 * @param ownerDocument - document the product effects write to.
 * @returns true for the macOS desktop document only.
 */
function isMacDesktopDocument(ownerDocument) {
  const root = ownerDocument?.documentElement;
  if (root?.getAttribute?.(PLATFORM_ATTRIBUTE) === 'darwin') return true;
  const userAgent = String(ownerDocument?.defaultView?.navigator?.userAgent || '');
  return /Electron/i.test(userAgent) && /Macintosh|Mac OS X/i.test(userAgent);
}

export function createProductDocumentEffects({ window = globalThis.window, document = globalThis.document, MutationObserver = globalThis.MutationObserver }) {
  function productDocument() {
    if (typeof document === 'undefined') return null;
    // DSH Web mounts global panels in a same-origin srcdoc frame. Browser
    // chrome belongs to the top-level document, so brand that document when
    // the embedding boundary permits it and otherwise stay frame-local.
    try {
      const parentDocument = window.parent && window.parent !== window ? window.parent.document : null;
      return parentDocument || document;
    } catch { return document; }
  }

  function adoptProductDocumentTitle() {
    const ownerDocument = productDocument();
    if (!ownerDocument) return () => {};
    return leaseDocumentResource(ownerDocument, 'agentkit-studio:title', () => {
    let previous = String(ownerDocument.title || ''), projected;
    const project = () => {
      const current = String(ownerDocument.title || '').trim();
      if (current === projected) return;
      previous = current;
      const base = current.split(' — ')[0].trim();
      const isDshBuildTitle = base.startsWith('DSH') || base === 'DeepSeek Harness';
      const next = base === PRODUCT_BRAND.name
        ? PRODUCT_BRAND.name
        : base && !isDshBuildTitle
          ? `${base} — ${PRODUCT_BRAND.name}`
          : PRODUCT_BRAND.name;
      projected = next;
      // Writing even an unchanged title queues another MutationObserver
      // callback and can keep the browser on the plugin boot screen forever.
      if (ownerDocument.title !== next) ownerDocument.title = next;
    };
    project();
    const title = ownerDocument.querySelector('title');
    const observer = title && typeof MutationObserver !== 'undefined' ? new MutationObserver(project) : null;
    observer?.observe(title, { childList: true, characterData: true, subtree: true });
    return () => { observer?.disconnect(); if (ownerDocument.title === projected) ownerDocument.title = previous; };
    });
  }

  function adoptProductDocumentBrand() {
    const ownerDocument = productDocument();
    if (!ownerDocument) return () => {};
    return leaseDocumentResource(ownerDocument, 'agentkit-studio:favicon', () => {
    const mark = encodeURIComponent(STUDIO_MARK_SVG);
    const href = `data:image/svg+xml,${mark}`;
    const existing = Array.from(ownerDocument.querySelectorAll('link[rel~="icon"]'));
    const links = existing.length ? existing : [ownerDocument.createElement('link')];
    const previous = links.map(link => ({ link, rel: link.rel, type: link.type, href: link.href }));
    links.forEach(link => { link.rel = 'icon'; link.type = 'image/svg+xml'; link.href = href; if (!link.isConnected) ownerDocument.head.append(link); });
    return () => previous.forEach(({ link, rel, type, href: previousHref }) => { if (!existing.length) link.remove(); else { link.rel = rel; link.type = type; link.href = previousHref; } });
      });
  }

  function installResponsiveStyles() {
    const ownerDocument = productDocument();
    if (!ownerDocument) return () => {};
    return leaseDocumentResource(ownerDocument, 'agentkit-studio:responsive', () => {
      if (ownerDocument.querySelector('style[data-agentkit-studio-responsive]')) return () => {};
      const style = ownerDocument.createElement('style');
      style.setAttribute('data-agentkit-studio-responsive', 'true');
      style.textContent = responsiveStyles;
      ownerDocument.head.append(style);
      return () => style.remove();
    });
  }

  function installStudioFormStyles() {
    const ownerDocument = productDocument();
    if (!ownerDocument) return () => {};
    return leaseDocumentResource(ownerDocument, 'agentkit-studio:forms', () => {
      if (ownerDocument.querySelector('style[data-agentkit-studio-forms]')) return () => {};
      const style = ownerDocument.createElement('style');
      style.setAttribute('data-agentkit-studio-forms', 'true');
      style.textContent = iconfontStyles + formsStyles + pluginLayoutStyles + overviewStyles + agentFormStyles + agentWorkbenchStyles + agentAvatarStyles
        + `.ak-agent-avatar{background-image:url("${agentAvatarSheet}")}` + deliveryStyles + observabilityStyles + agentThemeStyles + automationStyles
        + traceComponentStyles + localTraceFactsStyles + localEvaluationCasesStyles + cloudTraceListStyles + cloudTraceDetailStyles + welcomeStyles;
      ownerDocument.head.append(style);
      const kpc2Stylesheet = ownerDocument.createElement('link');
      kpc2Stylesheet.rel = 'stylesheet';
      kpc2Stylesheet.href = '/agentkit/assets/kpc2-icons/font_3978367_inj3qwyca0i/iconfont.css';
      kpc2Stylesheet.setAttribute('data-agentkit-studio-kpc2-icons', 'true');
      ownerDocument.head.append(kpc2Stylesheet);
      return () => { style.remove(); kpc2Stylesheet.remove(); };
    });
  }
  /**
   * Give the Windows window one explicit drag surface over the blank caption
   * band.
   *
   * Do NOT put `-webkit-app-region: no-drag` on <html> or <body>. App-region is
   * inherited and composed in DOM order: a root-wide no-drag region is carried
   * into later DSH subtrees and subtracts DSH's own full-width `.frame::before`
   * caption band. Leaving root/body neutral keeps that native band intact; this
   * late strip only re-adds the measured blank portion over it. DSH's caption
   * menu and controls carry their own no-drag boxes.
   *
   * Geometry: the strip is mounted over the blank 40px caption band, starting
   * after the measured DSH caption menu and ending where the native window
   * buttons begin. The menu moves with the sidebar state and changes width with
   * its locale, so a single startup measurement is not enough: a resize observer
   * follows the menu box, and a mutation observer re-measures when DSH mounts or
   * repositions it. Fullscreen is hidden by the sheet because the caption band
   * does not exist there.
   * @param ownerDocument - Windows desktop document to update.
   * @returns disposer removing the strip and its listeners.
   */
  function installWindowsWindowRegion(ownerDocument) {
    const root = ownerDocument.documentElement;
    if (!root) return () => {};
    let strip = null;
    let removeResize = null;
    let removeOverlayGeometry = null;
    let cancelFrame = null;
    let menuMutations = null;
    let menuResize = null;
    let trackedMenu = null;
    const view = ownerDocument.defaultView || null;
    if (ownerDocument.body) {
      strip = ownerDocument.createElement('div');
      strip.setAttribute(WINDOW_DRAG_STRIP_ATTRIBUTE, 'true');
      strip.setAttribute('aria-hidden', 'true');
      strip.style.cssText = 'position:fixed;top:0;left:320px;right:160px;height:40px;margin:0;padding:0;'
        + 'border:0;background:transparent;z-index:2147483000;-webkit-app-region:drag;app-region:drag';
      ownerDocument.body.append(strip);
      const readMenu = () => {
        const menu = ownerDocument.querySelector?.('[data-windows-menu]');
        const right = Number(menu?.getBoundingClientRect?.().right) || 0;
        return right > 0 ? { menu, right } : null;
      };
      const trackMenu = menu => {
        if (menu === trackedMenu) return;
        menuResize?.disconnect();
        trackedMenu = menu;
        if (typeof view?.ResizeObserver !== 'function') return;
        menuResize = new view.ResizeObserver(() => place());
        menuResize.observe(menu);
      };
      const place = () => {
        const width = Number(view?.innerWidth) || Number(root.clientWidth) || 0;
        if (!(width > 0)) return;
        const measured = readMenu();
        const menuRight = measured?.right || 0;
        if (measured) trackMenu(measured.menu);
        let rightEdge = width - 160;
        const overlay = view?.navigator?.windowControlsOverlay;
        if (overlay?.visible) {
          const area = overlay.getTitlebarAreaRect?.();
          if (area && Number(area.width) > 0 && Number.isFinite(Number(area.x))) rightEdge = Number(area.x) + Number(area.width);
        }
        rightEdge = Math.max(0, Math.min(width, rightEdge));
        let left = menuRight > 0 ? Math.ceil(menuRight + 1) : 320;
        if (rightEdge - left < 24) left = Math.max(0, rightEdge - 24);
        strip.style.setProperty('left', `${Math.round(left)}px`);
        strip.style.setProperty('right', `${Math.round(width - rightEdge)}px`);
      };
      place();
      if (typeof view?.addEventListener === 'function') {
        const onResize = () => place();
        view.addEventListener('resize', onResize);
        removeResize = () => view.removeEventListener?.('resize', onResize);
      }
      const overlay = view?.navigator?.windowControlsOverlay;
      if (typeof overlay?.addEventListener === 'function') {
        const onOverlayGeometry = () => place();
        overlay.addEventListener('geometrychange', onOverlayGeometry);
        removeOverlayGeometry = () => overlay.removeEventListener?.('geometrychange', onOverlayGeometry);
      }
      if (typeof view?.requestAnimationFrame === 'function') {
        let attempts = 0;
        const followMenu = () => {
          place();
          attempts += 1;
          if (attempts < 120 && !readMenu()) {
            cancelFrame = view.requestAnimationFrame(followMenu);
          }
        };
        cancelFrame = view.requestAnimationFrame(followMenu);
      }
      if (typeof MutationObserver === 'function') {
        menuMutations = new MutationObserver(() => { if (readMenu()) place(); });
        menuMutations.observe(ownerDocument.body, {
          childList: true,
          attributes: true,
          attributeFilter: ['style', 'class'],
        });
        menuMutations.observe(root, {
          subtree: true,
          attributes: true,
          attributeFilter: ['lang', 'data-sidebar-collapsed', 'data-rightbar-collapsed'],
        });
      }
    }
    return () => {
      if (cancelFrame !== null && typeof view?.cancelAnimationFrame === 'function') view.cancelAnimationFrame(cancelFrame);
      menuMutations?.disconnect();
      menuResize?.disconnect();
      removeOverlayGeometry?.();
      removeResize?.();
      strip?.remove();
    };
  }

  /**
   * Give the macOS window one explicit drag surface over the blank title band.
   *
   * DSH's macOS chrome rows only mark themselves (`data-window-drag`), and the
   * Studio chrome pages reserve the frame-top clearance, so the top ~40px band
   * above the Studio header is empty but had no marker of its own: the header
   * starts at 48px and the natural grab band stayed inert. This mounts the same
   * kind of fixed strip Windows uses, gated to the darwin desktop document.
   *
   * The strip is inserted *before* the React root on purpose. Chromium composes
   * app-regions from element geometry in document order, so a later drag box
   * beats an earlier no-drag hole. Prepending puts the sheet (and every control
   * after it — the sidebar toggle in DSH's shell.leading seat, right-panel
   * buttons, page controls that reach into the band) last in that composition:
   * a control that overlaps the band subtracts itself, and the strip never
   * swallows its click. `pointer-events:none` keeps the DOM hit test out of the
   * way as well, so only the window caption consumes input. `left:80px` clears
   * the traffic lights (`trafficLightPosition:{x:16,y:18}`, right edge ≈68px);
   * `right:0` is safe because macOS has no native right-hand window buttons and
   * the page header starts 48px down. Fullscreen is hidden by the drag sheet,
   * which matches the missing traffic lights.
   * @param ownerDocument - macOS desktop document to update.
   * @returns disposer restoring the document exactly.
   */
  function installMacWindowRegion(ownerDocument) {
    const parent = ownerDocument.body || ownerDocument.documentElement;
    if (!parent) return () => {};
    const strip = ownerDocument.createElement('div');
    strip.setAttribute(MACOS_DRAG_STRIP_ATTRIBUTE, 'true');
    strip.setAttribute(WINDOW_REGION_ATTRIBUTE, 'macos-drag');
    strip.setAttribute('aria-hidden', 'true');
    strip.style.cssText = 'position:fixed;top:0;left:80px;right:0;height:40px;margin:0;padding:0;'
      + 'border:0;background:transparent;pointer-events:none;z-index:2147483000;'
      + '-webkit-app-region:drag;app-region:drag';
    parent.insertBefore(strip, parent.firstChild || null);
    return () => strip.remove();
  }

  /**
   * Mount the macOS title-band drag strip for the duration of a Studio chrome
   * page. The native session page already owns DSH's conversation header drag;
   * it has no `[data-studio-shell-main]` band, so the strip is never mounted
   * over it and the two surfaces cannot stack. A browser document (no
   * `data-platform='darwin'`, no Electron) gets a no-op disposer.
   * @returns disposer removing the strip (no-op outside a Studio chrome page).
   */
  function installMacWindowDragStrip() {
    const ownerDocument = productDocument();
    if (!ownerDocument || !isMacDesktopDocument(ownerDocument)) return () => {};
    if (!ownerDocument.querySelector?.('[data-studio-shell-main]')) return () => {};
    return leaseDocumentResource(ownerDocument, 'agentkit-studio:macos-drag-strip',
      () => installMacWindowRegion(ownerDocument));
  }

  function installWindowDragRegion() {
    const ownerDocument = productDocument();
    if (!ownerDocument) return () => {};
    return leaseDocumentResource(ownerDocument, 'agentkit-studio:drag-region', () => {
      const disposers = [];
      if (!ownerDocument.querySelector('style[data-agentkit-studio-drag-region]')) {
        const style = ownerDocument.createElement('style');
        style.setAttribute('data-agentkit-studio-drag-region', 'true');
        style.textContent = dragRegionStyles;
        ownerDocument.head.append(style);
        disposers.push(() => style.remove());
      }
      if (isWindowsDesktopDocument(ownerDocument)) disposers.push(installWindowsWindowRegion(ownerDocument));
      return () => { while (disposers.length) disposers.pop()(); };
    });
  }
  return { productDocument, adoptProductDocumentTitle, adoptProductDocumentBrand, installResponsiveStyles, installStudioFormStyles,
    installWindowDragRegion, installMacWindowDragStrip };
}
