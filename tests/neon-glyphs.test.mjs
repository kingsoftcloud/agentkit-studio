import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { createNeonGlyphs } from '../src/client/components/neon-glyphs.mjs';
import glyphStyles from '../src/client/styles/neon-glyphs.css.mjs';

const source = await readFile(new URL('../src/client/components/neon-glyphs.mjs', import.meta.url), 'utf8');

test('NeonGlyphs is an injected factory rather than a second React or browser module', () => {
  const React = { createElement: () => null, useEffect: () => {}, useRef: () => ({ current: null }), useState: () => [0, () => {}] };
  const window = { requestAnimationFrame: () => 0, cancelAnimationFrame: () => {}, ResizeObserver: class {}, IntersectionObserver: class {}, Element: class {}, matchMedia: () => ({ matches: false }) };
  const Component = createNeonGlyphs({ React, window, document: {} });
  assert.equal(typeof Component, 'function');
  assert.match(source, /export function createNeonGlyphs/);
  assert.doesNotMatch(source, /from ['"]react['"]/);
  assert.doesNotMatch(source, /^['"]use client['"]/m);
  assert.doesNotMatch(source, /export default/);
});

test('NeonGlyphs keeps its WebGL renderer, decorative canvas and cleanup path', () => {
  assert.match(source, /getContext\('webgl2'/);
  assert.match(source, /aria-hidden/);
  assert.match(source, /ResizeObserver/);
  assert.match(source, /IntersectionObserver/);
  assert.match(source, /WEBGL_lose_context/);
  assert.match(source, /document\.hidden/);
  assert.match(source, /prefers-reduced-motion/);
  assert.match(source, /softwareWebGL/);
  assert.match(source, /swiftshader/i, 'software WebGL falls back to the CSS backdrop');
  assert.match(glyphStyles, /\.neon-glyphs-container\s*\{[^}]*height: 100%/);
  assert.match(glyphStyles, /\.neon-glyphs-canvas\s*\{[^}]*position: absolute/);
});
