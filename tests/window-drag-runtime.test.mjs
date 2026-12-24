import test from 'node:test';
import assert from 'node:assert/strict';
import { createProductDocumentEffects } from '../src/client/dsh/product-document.mjs';

/* The window document effects: Windows leaves <html>/<body> at the initial
   app-region (a root no-drag guard would subtract the caption strip too) and
   mounts one explicit drag strip; macOS mounts one title-band strip for the
   Studio chrome pages. The strips must never cover the caption menu, the native
   window buttons or a control, and each platform stays untouched by the other. */

/** Minimal style declaration backed by a Map, mirroring the DOM API used here. */
class FakeStyle {
  constructor() { this.values = new Map(); }
  setProperty(name, value) { this.values.set(name, String(value)); }
  getPropertyValue(name) { return this.values.get(name) || ''; }
  removeProperty(name) { this.values.delete(name); }
  set cssText(text) {
    this.text = String(text);
    for (const declaration of this.text.split(';')) {
      const separator = declaration.indexOf(':');
      if (separator <= 0) continue;
      this.setProperty(declaration.slice(0, separator).trim(), declaration.slice(separator + 1).trim());
    }
  }
  get cssText() { return this.text || ''; }
}

/** Minimal element: attributes, inline style, children. */
class FakeElement {
  constructor(tagName) {
    this.tagName = tagName;
    this.attributes = new Map();
    this.style = new FakeStyle();
    this.children = [];
    this.parent = null;
    this.textContent = '';
  }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  hasAttribute(name) { return this.attributes.has(name); }
  removeAttribute(name) { this.attributes.delete(name); }
  append(child) { child.parent = this; this.children.push(child); }
  insertBefore(child, reference) {
    child.parent = this;
    const index = reference === null || reference === undefined ? -1 : this.children.indexOf(reference);
    if (index < 0) this.children.push(child);
    else this.children.splice(index, 0, child);
  }
  get firstChild() { return this.children[0] || null; }
  remove() {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter(candidate => candidate !== this);
    this.parent = null;
  }
}

/**
 * Build the document shape the product effects use.
 * @param options - preload markers, Electron UA, and whether a Studio chrome page is mounted.
 */
function createDocument({ windowsTitlebar = false, platform = '', userAgent = '', studioShell = false } = {}) {
  const head = new FakeElement('head');
  const body = new FakeElement('body');
  const root = new FakeElement('html');
  if (windowsTitlebar) root.setAttribute('data-windows-titlebar', '');
  if (platform) root.setAttribute('data-platform', platform);
  const shell = studioShell ? new FakeElement('main') : null;
  if (shell) { shell.setAttribute('data-studio-shell-main', 'true'); body.append(shell); }
  const document = {
    title: 'DeepSeek Harness',
    documentElement: root,
    head,
    body,
    createElement: tagName => new FakeElement(tagName),
    querySelector(selector) {
      if (selector === 'style[data-agentkit-studio-drag-region]') {
        return head.children.find(child => child.tagName === 'style'
          && child.getAttribute('data-agentkit-studio-drag-region') !== null) || null;
      }
      if (selector === '[data-studio-shell-main]') return shell;
      if (selector === 'title') return null;
      return null;
    },
    querySelectorAll() { return []; },
  };
  const window = { parent: null, navigator: { userAgent } };
  window.parent = window;
  window.document = document;
  document.defaultView = window;
  return { document, window, root, body, head };
}

/** The one strip the effect mounts, or undefined. */
function dragStrip(body) {
  return body.children.find(child => child.getAttribute('data-studio-window-drag-strip') !== null);
}

/** The one macOS title-band strip, or undefined. */
function macDragStrip(body) {
  return body.children.find(child => child.getAttribute('data-studio-macos-drag-strip') !== null);
}

/** Observer doubles that let a test drive the live caption-band re-measurement. */
function createObserverFakes() {
  const mutationObservers = [];
  const resizeObservers = [];
  class FakeMutationObserver {
    constructor(callback) {
      this.callback = callback;
      this.observations = [];
      mutationObservers.push(this);
    }
    observe(target, options) { this.observations.push({ target, options }); }
    disconnect() { this.observations.length = 0; }
    emit() { if (this.observations.length) this.callback([], this); }
  }
  class FakeResizeObserver {
    constructor(callback) {
      this.callback = callback;
      this.targets = new Set();
      resizeObservers.push(this);
    }
    observe(target) { this.targets.add(target); }
    unobserve(target) { this.targets.delete(target); }
    disconnect() { this.targets.clear(); }
    emit() {
      if (this.targets.size) this.callback([...this.targets].map(target => ({ target })), this);
    }
  }
  return { FakeMutationObserver, FakeResizeObserver, mutationObservers, resizeObservers };
}

const WINDOWS_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) AgentKitStudio/0.0.13 Chrome/140.0.0.0 Electron/40.0.0 Safari/537.36';
const MAC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) AgentKitStudio/0.0.13 Chrome/140.0.0.0 Electron/40.0.0 Safari/537.36';
const MAC_BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';

test('Windows leaves root/body untouched and mounts one blank native caption strip', () => {
  const { document, window, root, body, head } = createDocument({ windowsTitlebar: true, userAgent: WINDOWS_UA });
  const effects = createProductDocumentEffects({ window, document });
  const dispose = effects.installWindowDragRegion();

  assert.equal(root.style.getPropertyValue('-webkit-app-region'), '', 'a root no-drag guard would subtract the caption strip too');
  assert.equal(body.style.getPropertyValue('-webkit-app-region'), '');
  assert.equal(root.getAttribute('data-studio-window-region'), null);
  assert.equal(body.getAttribute('data-studio-window-region'), null);

  const style = head.children.find(child => child.getAttribute('data-agentkit-studio-drag-region') !== null);
  assert.ok(style, 'the drag sheet must still ship on Windows');

  const strip = dragStrip(body);
  assert.ok(strip, 'Windows lost its explicit drag surface');
  assert.equal(strip.style.getPropertyValue('-webkit-app-region'), 'drag', 'the OS owns caption movement; the strip must be a native drag region');
  assert.equal(strip.style.getPropertyValue('position'), 'fixed');
  assert.equal(strip.style.getPropertyValue('top'), '0');
  assert.equal(strip.style.getPropertyValue('left'), '320px');
  assert.equal(strip.style.getPropertyValue('right'), '160px');
  assert.equal(strip.style.getPropertyValue('height'), '40px');
  assert.equal(strip.style.getPropertyValue('background'), 'transparent');
  assert.equal(strip.getAttribute('aria-hidden'), 'true');
  assert.equal(strip.getAttribute('data-studio-window-region'), null);

  dispose();
  assert.equal(dragStrip(body), undefined, 'the strip outlived its owner');
  assert.equal(head.children.length, 0, 'the sheet outlived its owner');
  assert.equal(root.style.getPropertyValue('-webkit-app-region'), '');
  assert.equal(body.style.getPropertyValue('-webkit-app-region'), '');
});

test('macOS keeps its chrome rows and gains no Windows strip', () => {
  const { document, window, root, body, head } = createDocument({ platform: 'darwin', userAgent: MAC_UA, studioShell: true });
  const effects = createProductDocumentEffects({ window, document });
  const dispose = effects.installWindowDragRegion();

  assert.equal(root.style.getPropertyValue('-webkit-app-region'), '');
  assert.equal(body.style.getPropertyValue('-webkit-app-region'), '');
  assert.equal(root.getAttribute('data-studio-window-region'), null);
  assert.equal(dragStrip(body), undefined);
  assert.equal(macDragStrip(body), undefined, 'the Windows region installer must not mount the macOS strip');
  assert.equal(head.children.length, 1);

  const disposeMac = effects.installMacWindowDragStrip();
  assert.ok(macDragStrip(body));

  disposeMac();
  dispose();
});

test('a plain browser on Windows gets no strip and no inline override', () => {
  const { document, window, root, body } = createDocument({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36' });
  createProductDocumentEffects({ window, document }).installWindowDragRegion();

  assert.equal(root.style.getPropertyValue('-webkit-app-region'), '');
  assert.equal(body.style.getPropertyValue('-webkit-app-region'), '');
  assert.equal(dragStrip(body), undefined);
});

/* The macOS chrome pages reserve the frame-top clearance (forms.css), so the
   header starts 48px down and the band above it is empty. The shell mounts one
   fixed strip there; it must cover only that blank band and let every control
   subtract itself. */

test('macOS mounts one blank title-band strip before every app control', () => {
  const { document, window, root, body } = createDocument({ platform: 'darwin', userAgent: MAC_UA, studioShell: true });
  const dispose = createProductDocumentEffects({ window, document }).installMacWindowDragStrip();

  const strip = macDragStrip(body);
  assert.ok(strip, 'macOS chrome pages lost their title-band drag surface');
  assert.equal(body.children[0], strip, 'the strip must precede every app control so their no-drag subtracts');
  assert.equal(strip.style.getPropertyValue('-webkit-app-region'), 'drag');
  assert.equal(strip.style.getPropertyValue('position'), 'fixed');
  assert.equal(strip.style.getPropertyValue('top'), '0');
  assert.equal(strip.style.getPropertyValue('left'), '80px');
  assert.equal(strip.style.getPropertyValue('right'), '0');
  assert.equal(strip.style.getPropertyValue('height'), '40px');
  assert.equal(strip.style.getPropertyValue('background'), 'transparent');
  assert.equal(strip.style.getPropertyValue('pointer-events'), 'none');
  assert.equal(strip.getAttribute('aria-hidden'), 'true');
  assert.equal(strip.getAttribute('data-studio-window-region'), 'macos-drag');
  assert.equal(dragStrip(body), undefined, 'macOS must not mount the Windows caption strip');
  assert.equal(root.style.getPropertyValue('-webkit-app-region'), '');
  assert.equal(body.style.getPropertyValue('-webkit-app-region'), '');

  dispose();
  assert.equal(macDragStrip(body), undefined, 'the strip outlived its chrome page');
});

test('macOS leaves the native session page without a second strip', () => {
  const { document, window, body } = createDocument({ platform: 'darwin', userAgent: MAC_UA });
  createProductDocumentEffects({ window, document }).installMacWindowDragStrip();
  assert.equal(macDragStrip(body), undefined, 'the session page already owns DSH conversation-header drag');
});

test('a plain browser on macOS gets no strip', () => {
  const { document, window, body } = createDocument({ userAgent: MAC_BROWSER_UA, studioShell: true });
  createProductDocumentEffects({ window, document }).installMacWindowDragStrip();
  assert.equal(macDragStrip(body), undefined);
});

test('Windows gets no macOS strip', () => {
  const { document, window, body } = createDocument({ windowsTitlebar: true, userAgent: WINDOWS_UA, studioShell: true });
  createProductDocumentEffects({ window, document }).installMacWindowDragStrip();
  assert.equal(macDragStrip(body), undefined);
});

test('overlapping macOS mounts share one strip until the last owner releases', () => {
  const { document, window, body } = createDocument({ platform: 'darwin', userAgent: MAC_UA, studioShell: true });
  const effects = createProductDocumentEffects({ window, document });
  const first = effects.installMacWindowDragStrip();
  const second = effects.installMacWindowDragStrip();
  assert.equal(body.children.filter(child => child.getAttribute('data-studio-macos-drag-strip') !== null).length, 1);
  first();
  assert.ok(macDragStrip(body), 'the second owner still needs its drag surface');
  second();
  assert.equal(macDragStrip(body), undefined);
});

test('the Windows caption strip follows the live menu and window-controls bounds at narrow widths', () => {
  const { document, window, body } = createDocument({ windowsTitlebar: true, userAgent: WINDOWS_UA });
  const menu = { getBoundingClientRect: () => ({ left: 84, right: 182, top: 0, bottom: 40, width: 98, height: 40 }) };
  const query = document.querySelector.bind(document);
  document.querySelector = selector => selector === '[data-windows-menu]' ? menu : query(selector);
  const listeners = new Map();
  window.addEventListener = (name, fn) => listeners.set(name, fn);
  window.removeEventListener = (name, fn) => { if (listeners.get(name) === fn) listeners.delete(name); };
  window.innerWidth = 520;
  let controlsWidth = 383;
  window.navigator.windowControlsOverlay = { visible: true, getTitlebarAreaRect: () => ({ x: 0, y: 0, width: controlsWidth, height: 40 }) };
  const effects = createProductDocumentEffects({ window, document });
  const dispose = effects.installWindowDragRegion();
  const strip = dragStrip(body);
  assert.ok(strip);
  assert.equal(strip.style.getPropertyValue('left'), '183px', 'the strip starts after the measured DSH caption menu instead of the old 320px offset');
  assert.equal(strip.style.getPropertyValue('right'), '137px', 'the strip ends where the native window buttons begin');

  window.innerWidth = 700;
  controlsWidth = 563;
  listeners.get('resize')?.();
  assert.equal(strip.style.getPropertyValue('left'), '183px');
  assert.equal(strip.style.getPropertyValue('right'), '137px');
  assert.equal(listeners.has('resize'), true);
  dispose();
  assert.equal(listeners.has('resize'), false, 'the resize listener is released with the strip');
  assert.equal(dragStrip(body), undefined);
});

test('the Windows caption strip follows late-mounted menus, sidebar moves and wider locale labels', () => {
  const { document, window, body } = createDocument({ windowsTitlebar: true, userAgent: WINDOWS_UA });
  const { FakeMutationObserver, FakeResizeObserver, mutationObservers, resizeObservers } = createObserverFakes();
  window.ResizeObserver = FakeResizeObserver;
  window.innerWidth = 646;
  window.navigator.windowControlsOverlay = { visible: true, getTitlebarAreaRect: () => ({ x: 0, y: 0, width: 509, height: 40 }) };
  let menu = null;
  let menuBounds = { left: 84, right: 182, top: 0, bottom: 40 };
  const menuElement = { getBoundingClientRect: () => menuBounds };
  const query = document.querySelector.bind(document);
  document.querySelector = selector => selector === '[data-windows-menu]' ? menu : query(selector);
  const dispose = createProductDocumentEffects({ window, document, MutationObserver: FakeMutationObserver }).installWindowDragRegion();
  const strip = dragStrip(body);
  assert.ok(strip);
  assert.equal(strip.style.getPropertyValue('left'), '320px', 'before DSH mounts its menu the safe fallback remains');
  assert.equal(strip.style.getPropertyValue('right'), '137px');
  assert.equal(mutationObservers.length, 1);

  menu = menuElement;
  mutationObservers.at(-1).emit();
  assert.equal(strip.style.getPropertyValue('left'), '183px', 'a menu mounted after the startup polling window must move the strip');
  assert.equal(strip.style.getPropertyValue('right'), '137px');
  assert.equal(resizeObservers.length, 1);
  assert.ok(resizeObservers.at(-1).targets.has(menuElement), 'the mounted menu is observed for label-size changes');

  menuBounds = { left: 48, right: 146, top: 0, bottom: 40 };
  mutationObservers.at(-1).emit();
  assert.equal(strip.style.getPropertyValue('left'), '147px', 'opening the sidebar moves the menu left and must not leave the old 183px edge');

  menuBounds = { left: 48, right: 205, top: 0, bottom: 40 };
  resizeObservers.at(-1).emit();
  assert.equal(strip.style.getPropertyValue('left'), '206px', 'wider menu labels must push the strip start past the live menu');

  dispose();
  assert.equal(mutationObservers.at(-1).observations.length, 0, 'the menu mutation observer is released with the strip');
  assert.equal(resizeObservers.at(-1).targets.size, 0, 'the menu resize observer is released with the strip');
});

test('the Windows caption strip covers both blank areas from the captured 646px-wide window', () => {
  const { document, window, body } = createDocument({ windowsTitlebar: true, userAgent: WINDOWS_UA });
  const menu = { getBoundingClientRect: () => ({ left: 84, right: 182, top: 0, bottom: 40, width: 98, height: 40 }) };
  const query = document.querySelector.bind(document);
  document.querySelector = selector => selector === '[data-windows-menu]' ? menu : query(selector);
  window.innerWidth = 646;
  window.navigator.windowControlsOverlay = { visible: true, getTitlebarAreaRect: () => ({ x: 0, y: 0, width: 509, height: 40 }) };
  const dispose = createProductDocumentEffects({ window, document }).installWindowDragRegion();
  const strip = dragStrip(body);
  const left = Number.parseFloat(strip.style.getPropertyValue('left'));
  const right = window.innerWidth - Number.parseFloat(strip.style.getPropertyValue('right'));
  assert.equal(left, 183);
  assert.equal(right, 509);
  /* The screenshot is 969x902 physical pixels at 1.5x: the red annotation covers
     physical x=316..445 and the blue one x=581..741. Both resolve to CSS positions
     inside the strip; the old fixed left:320px left the red box completely dead. */
  assert.ok(left <= 316 / 1.5 && 445 / 1.5 <= right, 'the red annotation must be inside the caption drag strip');
  assert.ok(left <= 581 / 1.5 && 741 / 1.5 <= right, 'the blue annotation must be inside the caption drag strip');
  assert.ok(right <= 646 - 137, 'the strip must end before the native window controls');
  dispose();
});

test('the Windows caption strip re-measures when the window-controls overlay changes geometry', () => {
  const { document, window, body } = createDocument({ windowsTitlebar: true, userAgent: WINDOWS_UA });
  const menu = { getBoundingClientRect: () => ({ left: 84, right: 182, top: 0, bottom: 40, width: 98, height: 40 }) };
  const query = document.querySelector.bind(document);
  document.querySelector = selector => selector === '[data-windows-menu]' ? menu : query(selector);
  const listeners = new Map();
  window.navigator.windowControlsOverlay = {
    visible: true,
    getTitlebarAreaRect: () => ({ x: 0, y: 0, width: 509, height: 40 }),
    addEventListener: (name, fn) => listeners.set(name, fn),
    removeEventListener: (name, fn) => { if (listeners.get(name) === fn) listeners.delete(name); },
  };
  window.innerWidth = 646;
  const dispose = createProductDocumentEffects({ window, document }).installWindowDragRegion();
  const strip = dragStrip(body);
  assert.equal(strip.style.getPropertyValue('right'), '137px', 'the overlay reports where the native controls start');
  assert.equal(listeners.has('geometrychange'), true);
  window.navigator.windowControlsOverlay.getTitlebarAreaRect = () => ({ x: 0, y: 0, width: 520, height: 40 });
  listeners.get('geometrychange')?.();
  assert.equal(strip.style.getPropertyValue('right'), '126px', 'a changed overlay rect must move the strip end');
  dispose();
  assert.equal(listeners.has('geometrychange'), false, 'the overlay geometry listener is released with the strip');
});
