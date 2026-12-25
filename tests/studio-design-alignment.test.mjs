import test from 'node:test';
import assert from 'node:assert/strict';
import shellSource from '../src/client/styles/forms.css.mjs';
import overviewSource from '../src/client/styles/overview.css.mjs';
import peopleSource from '../src/client/styles/people.css.mjs';
import librarySource from '../src/client/styles/library.css.mjs';
import agentThemeSource from '../src/client/styles/agent-theme.css.mjs';
import peopleWelcomeSource from '../src/client/styles/welcome.css.mjs';
import { chatIcon } from '../src/client/components/chat-icon.mjs';
import { createStudioPrimitives } from '../src/client/components/primitives.mjs';

test('Studio pages share the native plugin page geometry', () => {
  for (const source of [shellSource, overviewSource, librarySource]) {
    assert.match(source, /--studio-page-max-width:\s*960px/);
    assert.match(source, /--studio-page-inline-padding:\s*clamp\(24px, 4vw, 48px\)/);
  }
  assert.doesNotMatch(peopleSource, /clamp\(800px, 69cqi, 1160px\)/, 'the Agent hub must not widen beyond the native page column');
  assert.match(peopleSource, /padding-top:\s*calc\(var\(--studio-page-top-inset, 28px\) \+ var\(--dsh-frame-top-clearance, 0px\)\)/);
  assert.match(peopleSource, /font-size:\s*var\(--studio-page-title-size, 20px\)/);
  assert.match(peopleSource, /line-height:\s*var\(--studio-page-title-line-height, 28px\)/);
  assert.match(peopleSource, /font-weight:\s*500/);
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

test('welcome switches to the Figma dark mascot and Studio marks stay identifiable', () => {
  const h = (type, props, ...children) => ({ type, props, children });
  assert.match(peopleWelcomeSource, /\.ak-welcome-mascot-pair \{ display: block; width: clamp\(64px, 12cqi, 80px\)/);
  assert.match(peopleWelcomeSource, /\.ak-welcome-mascot-dark \{ display: none; \}/);
  assert.match(peopleWelcomeSource, /body\[data-ds-dark-theme\] \.ak-welcome-mascot-light \{ display: none; \}/);
  assert.match(peopleWelcomeSource, /body\[data-ds-dark-theme\] \.ak-welcome-mascot-dark \{ display: block; \}/);
  const primitives = createStudioPrimitives({ React: { createElement: h } });
  assert.equal(primitives.StudioMark({ title: '' }).props.className, 'ak-studio-mark');
});

test('Agent header stays below the scrim and nested dialogs restore Windows caption fill on last close', async () => {
  const { createResourceDialog } = await import('../src/client/components/resource-dialog.mjs');
  const Dialog = createResourceDialog({ React: { createElement: (type, props) => ({ type, props }) }, buttonStyle: () => ({}) });
  const { props } = Dialog({ title: '确认发布至云端' });
  const z = agentThemeSource.match(/\.ak-workbench > \.ak-workbench-back\s*\{[^}]*z-index:\s*(\d+)/);
  assert.ok(z && Number(z[1]) < props.style.zIndex);
  const values = new Map([['--studio-window-controls-fill', 'original']]);
  const style = { getPropertyPriority: () => '', getPropertyValue: key => values.get(key), setProperty: (key, value) => values.set(key, value) };
  const doc = { body: { style }, documentElement: { hasAttribute: () => false }, querySelector: () => true };
  assert.equal(props.ref({ ownerDocument: doc }), undefined);
  doc.documentElement.hasAttribute = key => key === 'data-windows-titlebar';
  const drawer = Dialog({ title: '发布日志', placement: 'right' }).props.ref({ ownerDocument: doc });
  assert.equal(values.get('--studio-window-controls-fill'), 'var(--studio-agent-panel)');
  const modal = props.ref({ ownerDocument: doc });
  assert.match(values.get('--studio-window-controls-fill'), /--studio-agent-panel.*--studio-agent-dim/);
  modal();
  assert.equal(values.get('--studio-window-controls-fill'), 'var(--studio-agent-panel)');
  drawer();
  assert.equal(values.get('--studio-window-controls-fill'), 'original');
  const first = props.ref({ ownerDocument: doc }), second = props.ref({ ownerDocument: doc });
  first();
  assert.match(values.get('--studio-window-controls-fill'), /--studio-agent-dim/);
  second();
  assert.equal(values.get('--studio-window-controls-fill'), 'original');
});
