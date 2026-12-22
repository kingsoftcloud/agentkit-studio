import test from 'node:test';
import assert from 'node:assert/strict';
import shellSource from '../src/client/styles/forms.css.mjs';
import overviewSource from '../src/client/styles/overview.css.mjs';
import peopleSource from '../src/client/styles/people.css.mjs';
import librarySource from '../src/client/styles/library.css.mjs';
import agentThemeSource from '../src/client/styles/agent-theme.css.mjs';
import { chatIcon } from '../src/client/components/chat-icon.mjs';

test('Studio pages share the native plugin page geometry', () => {
  for (const source of [shellSource, overviewSource, librarySource]) {
    assert.match(source, /--studio-page-max-width:\s*960px/);
    assert.match(source, /--studio-page-inline-padding:\s*clamp\(24px, 4vw, 48px\)/);
  }
  assert.match(peopleSource, /--studio-page-max-width:\s*(?:960px|clamp\(800px, 69cqi, 1160px\))/);
  assert.match(peopleSource, /--studio-page-inline-padding:\s*(?:clamp\(24px, 4vw, 48px\)|clamp\(16px, 2.1vw, 32px\))/);
  assert.match(shellSource, /--studio-page-title-size:\s*20px/);
  assert.match(shellSource, /--studio-page-title-line-height:\s*28px/);
  assert.match(shellSource, /--studio-page-top-inset:\s*28px/);
  assert.match(agentThemeSource, /\.ak-workbench-chat-action\s*\{\s*gap:\s*0/);
  assert.match(agentThemeSource, /\.ak-workbench > \.ak-workbench-back[\s\S]*?font-size:\s*var\(--studio-page-title-size, 20px\)/);
});

test('Figma chat icon inherits the active theme color', () => {
  const h = (type, props, ...children) => ({ type, props, children });
  const icon = chatIcon(h, 16);
  assert.equal(icon.type, 'svg');
  assert.equal(icon.props.fill, 'currentColor');
  assert.equal(icon.props['data-icon'], 'chat');
  assert.equal(icon.children.length, 1);
  assert.equal(icon.children[0].length, 4);
  assert.equal(icon.children[0][3].props.fillRule, 'evenodd');
});
