import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createProductDocumentEffects } from '../src/client/dsh/product-document.mjs';

const ICON_ROOT = new URL('../assets/kpc2-icons/font_3978367_inj3qwyca0i/', import.meta.url);

test('the packaged KPC2.0 font pack contains the visible, hidden, and delete glyphs used by Studio', async () => {
  const manifest = JSON.parse(await readFile(new URL('iconfont.json', ICON_ROOT), 'utf8'));
  const glyphs = Object.fromEntries(manifest.glyphs.map(glyph => [glyph.font_class, glyph.unicode]));
  assert.equal(manifest.font_family, 'kpc-font');
  assert.equal(glyphs['k-icon-visible'], 'e986');
  assert.equal(glyphs['k-icon-hidden'], 'e985');
  assert.equal(glyphs['k-icon-delete'], 'e990');
  const css = await readFile(new URL('iconfont.css', ICON_ROOT), 'utf8');
  assert.match(css, /\.kpc-font \{[^}]*font-family: "kpc-font" !important/s);
  assert.match(css, /\.k-icon-visible:before \{\s*content: "\\e986"/);
  assert.match(css, /\.k-icon-hidden:before \{\s*content: "\\e985"/);
  assert.match(css, /\.k-icon-delete:before \{\s*content: "\\e990"/);
  assert.equal((await readFile(new URL('iconfont.woff2', ICON_ROOT))).subarray(0, 4).toString('ascii'), 'wOF2');
});

test('SecretInput and the onboarding delete control use KPC2.0 font classes at their prior sizes', async () => {
  const primitives = await readFile(new URL('../src/client/components/primitives.mjs', import.meta.url), 'utf8');
  const onboardingForm = await readFile(new URL('../src/client/pages/onboarding-model-form.mjs', import.meta.url), 'utf8');
  const globalCss = await readFile(new URL('../src/client/styles/forms.css.mjs', import.meta.url), 'utf8');
  const onboardingCss = await readFile(new URL('../src/client/styles/onboarding-model-form.css.mjs', import.meta.url), 'utf8');
  assert.match(primitives, /kpc-font \$\{visible \? 'k-icon-hidden' : 'k-icon-visible'\}/);
  assert.match(primitives, /h\('i', \{ className: `kpc-font/);
  assert.match(onboardingForm, /className: 'kpc-font k-icon-delete'/);
  assert.match(globalCss, /\.studio-secret-input > button \.kpc-font \{[^}]*font-size: 18px/);
  assert.match(onboardingCss, /\.ako-remove \.kpc-font \{[^}]*font-size: 17px/);
});

test('the global Studio styles install and release the single KPC2.0 stylesheet link', () => {
  const head = { children: [], append(node) { this.children.push(node); node.isConnected = true; }, appendChild(node) { this.append(node); } };
  const document = { head, querySelector() { return undefined; }, createElement(kind) {
    const attributes = new Map();
    return { kind, attributes, rel: '', href: '', textContent: '', setAttribute: (key, value) => attributes.set(key, String(value)), remove() { head.children = head.children.filter(node => node !== this); this.isConnected = false; } };
  } };
  const window = {}; window.parent = window;
  const effects = createProductDocumentEffects({ window, document });
  const dispose = effects.installStudioFormStyles();
  const links = head.children.filter(node => node.kind === 'link');
  assert.equal(links.length, 1);
  assert.equal(links[0].rel, 'stylesheet');
  assert.equal(links[0].href, '/agentkit/assets/kpc2-icons/font_3978367_inj3qwyca0i/iconfont.css');
  assert.equal(links[0].attributes.get('data-agentkit-studio-kpc2-icons'), 'true');
  dispose();
  assert.equal(head.children.length, 0, 'the stylesheet link is released with the shared form styles');
});
