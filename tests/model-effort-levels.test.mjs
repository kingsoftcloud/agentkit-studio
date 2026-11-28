import test from 'node:test';
import assert from 'node:assert/strict';
import { nextReasoningLevels, createProbeAllJobs } from '../src/client/pages/model-settings-capability.mjs';
import { renderModelEffortSettings } from '../src/client/pages/model-settings-effort-probe.mjs';

test('manual level editing keeps canonical order and supports disabling every level', () => {
  assert.deepEqual(nextReasoningLevels(['low', 'high'], 'medium', true), ['low', 'medium', 'high']);
  assert.deepEqual(nextReasoningLevels(['low', 'high'], 'max', true), ['low', 'high', 'max']);
  assert.deepEqual(nextReasoningLevels(['low', 'medium', 'high'], 'medium', false), ['low', 'high']);
  assert.deepEqual(nextReasoningLevels(['low'], 'xhigh', true), ['low', 'xhigh']);
  assert.deepEqual(nextReasoningLevels(['low'], 'low', false), []);
  assert.deepEqual(nextReasoningLevels([], 'low', true), ['low']);
});

test('probe-all jobs include catalogued models so the catalog can be calibrated', () => {
  const profiles = [
    { id: 'listed', modelName: 'gpt-6.1-sol' },
    { id: 'manual', modelName: 'enterprise-model' },
    { id: 'empty', modelName: '' },
  ];
  const jobs = createProbeAllJobs({ profiles, lookupModelCapabilities: () => ({ context: 1050000 }), profileKey: profile => profile.id });
  assert.deepEqual(jobs.map(job => job.key), ['listed', 'manual']);
});

test('the effort renderer offers level checkboxes wired to the calibration callback', () => {
  const h = (tag, props, ...children) => ({ tag, props: props || {}, children: children.flat(Infinity) });
  const toggles = [];
  const tree = renderModelEffortSettings(h, {
    efforts: { low: 'low', high: 'high' }, value: 'high', levels: ['low', 'high'],
    canProbe: true, onToggleLevel: (level, checked) => toggles.push([level, checked]),
  });
  const find = (node, predicate, hits = []) => {
    if (!node || typeof node !== 'object') return hits;
    if (predicate(node)) hits.push(node);
    for (const child of node.children || []) find(child, predicate, hits);
    return hits;
  };
  const [row] = find(tree, node => node.props['data-model-effort-levels']);
  assert.ok(row, 'level checkbox row is rendered');
  const boxes = find(row, node => node.tag === 'input' && node.props.type === 'checkbox');
  assert.equal(boxes.length, 5);
  assert.deepEqual(boxes.map(box => box.props.checked), [true, false, true, false, false]);
  boxes[1].props.onChange({ target: { checked: true } });
  boxes[0].props.onChange({ target: { checked: false } });
  assert.deepEqual(toggles, [['medium', true], ['low', false]]);
  // Without the callback the row stays absent (other callers are unaffected).
  const plain = renderModelEffortSettings(h, { efforts: { low: 'low' }, value: '', canProbe: false });
  assert.equal(find(plain, node => node.props['data-model-effort-levels']).length, 0);
});
