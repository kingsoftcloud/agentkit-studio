import test from 'node:test';
import assert from 'node:assert/strict';
import { agentAvatarCell, createAgentAvatar, createAgentAvatarEditor, prepareAgentAvatar } from '../src/client/components/agent-avatar.mjs';

const id = 'ar-local-0123456789abcdef';
const avatarUrl = 'data:image/webp;base64,UklGRg==';
const createElement = (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity).filter(item => item != null && item !== false) });

function imageDocument() {
  const draws = [];
  const calls = [];
  const listeners = new Map();
  const bitmap = { width: 640, height: 480, close: () => calls.push('close') };
  const canvas = {
    getContext: type => type === '2d' ? { drawImage: (...args) => draws.push(args) } : null,
    toDataURL: (type, quality) => { calls.push([type, quality]); return avatarUrl; },
  };
  const document = {
    defaultView: { createImageBitmap: async file => { calls.push(file); return bitmap; } },
    createElement: tag => tag === 'canvas' ? canvas : null,
    addEventListener: (type, listener) => listeners.set(type, listener),
    removeEventListener: type => listeners.delete(type),
  };
  return { document, bitmap, canvas, draws, calls, listeners };
}

test('default agent avatars are stable across a local row and its linked deployment', () => {
  const Avatar = createAgentAvatar({ React: { createElement } });
  const local = Avatar({ agent: { metadata: { id } } });
  const linked = Avatar({ agent: { metadata: { id: 'ar-cloud-id' }, deployment: { agentId: id } } });
  assert.deepEqual(local.props.style, linked.props.style);
  assert.match(local.props.style.backgroundPosition, /^\d+(?:\.\d+)?% \d+(?:\.\d+)?%$/);
  // #23854: every default avatar is the same product-designated portrait.
  assert.equal(local.props.style.backgroundPosition, '0% 0%');
  const other = Avatar({ agent: { metadata: { id: 'ar-totally-different' } } });
  assert.equal(other.props.style.backgroundPosition, local.props.style.backgroundPosition);
  assert.deepEqual(local.children, []);
  assert.equal(local.props['aria-hidden'], 'true');
  const sample = Array.from({ length: 64 }, (_, index) => agentAvatarCell(`agent-${index}`));
  assert.equal(sample.every(cell => Number.isInteger(cell) && cell >= 0 && cell < 16), true);
  assert.ok(new Set(sample).size >= 12);
});

test('custom avatars only accept supported inline image data and preserve the default behind the image', () => {
  const Avatar = createAgentAvatar({ React: { createElement } });
  const custom = Avatar({ agent: { metadata: { id }, avatarUrl }, onClick() {} });
  assert.equal(custom.type, 'button');
  assert.equal(custom.props['aria-label'], '更换 Agent 头像');
  assert.equal(custom.children[0].props.src, avatarUrl);
  const target = { hidden: false };
  custom.children[0].props.onError({ currentTarget: target });
  assert.equal(target.hidden, true);
  for (const unsupported of ['https://example.net/avatar.png', 'data:image/svg+xml;base64,VGVzdA==', 'javascript:alert(1)']) {
    assert.deepEqual(Avatar({ agent: { avatarUrl: unsupported } }).children, []);
  }
});

test('local file preparation crops, resizes and releases the decoded bitmap', async () => {
  const fixture = imageDocument();
  const file = { type: 'image/jpeg', size: 184000 };
  assert.equal(await prepareAgentAvatar(file, fixture.document), avatarUrl);
  assert.equal(fixture.canvas.width, 224);
  assert.equal(fixture.canvas.height, 224);
  assert.deepEqual(fixture.draws, [[fixture.bitmap, 80, 0, 480, 480, 0, 0, 224, 224]]);
  assert.deepEqual(fixture.calls, [file, ['image/webp', 0.88], 'close']);
  await assert.rejects(prepareAgentAvatar({ type: 'image/svg+xml', size: 200 }, fixture.document), /PNG、JPEG 或 WebP/);
  await assert.rejects(prepareAgentAvatar({ type: 'image/png', size: 8 * 1024 ** 2 + 1 }, fixture.document), /8 MB/);
});

test('avatar editor previews before writing and restores the default on confirmation', async () => {
  const { document } = imageDocument();
  const slots = [];
  const effects = [];
  const pending = [];
  const writes = [];
  let cursor = 0;
  let current = { metadata: { id } };
  const React = {
    createElement,
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = initial;
      return [slots[index], value => { slots[index] = value; }];
    },
    useRef: initial => React.useState({ current: initial })[0],
    useEffect(effect, dependencies) {
      const index = cursor++;
      const previous = effects[index];
      if (!previous || dependencies.some((value, position) => value !== previous.dependencies[position])) {
        pending.push(() => { previous?.cleanup?.(); effects[index] = { dependencies, cleanup: effect() }; });
      }
    },
  };
  const Editor = createAgentAvatarEditor({ ui: { React, ResourceDialog: 'dialog' }, document,
    hostRemote: { setAgentAvatar: async (id, next, signal) => { writes.push([id, next, signal.aborted]); return { agentId: id, avatarUrl: next }; } } });
  const walk = node => node && typeof node === 'object'
    ? [node, ...(typeof node.type === 'function' ? [node.type(node.props)] : node.children).flatMap(walk)] : [];
  const render = () => {
    cursor = 0;
    const nodes = walk(Editor({ agent: current, onUpdated: result => { current = { ...current, avatarUrl: result.avatarUrl }; } }));
    for (const effect of pending.splice(0)) effect();
    return nodes;
  };
  const toggle = () => render().find(node => node.type === 'button' && node.props['aria-haspopup'] === 'dialog').props.onClick();
  const button = label => render().find(node => node.type === 'button' && node.children.includes(label));
  toggle();
  assert.equal(button('保存头像').props.disabled, true);
  const input = render().find(node => node.props.type === 'file');
  await input.props.onChange({ target: { files: [{ type: 'image/png', size: 120 }] } });
  assert.deepEqual(writes, []);
  assert.ok(render().some(node => node.type === 'img' && node.props.src === avatarUrl));
  button('保存头像').props.onClick();
  await Promise.resolve();
  assert.deepEqual(writes, [[id, avatarUrl, false]]);
  assert.equal(render().some(node => node.type === 'dialog'), false);
  toggle();
  button('恢复默认头像').props.onClick();
  await Promise.resolve();
  assert.deepEqual(writes.at(-1), [id, null, false]);
  assert.equal(render().some(node => node.type === 'img'), false);
});
