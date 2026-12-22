import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentWorkbenchContext } from '../src/client/pages/agent-workbench-context.mjs';

const localId = 'ar-local-0123456789abcdef';
const createElement = (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity).filter(child => child != null && child !== false) });
const nodes = node => node && typeof node === 'object' ? [node, ...node.children.flatMap(nodes)] : [];

test('Context shows real memory configuration and scopes observational metrics to the local Agent', async () => {
  const states = [], reads = [], edits = [];
  let cursor = 0, effectArgs;
  const AgentContext = createAgentWorkbenchContext({
    ui: { React: { createElement,
      useState(initial) {
        const index = cursor++;
        if (!(index in states)) states[index] = initial;
        return [states[index], value => { states[index] = value; }];
      },
      useEffect(effect, args) {
        if (!effectArgs || args.some((value, index) => value !== effectArgs[index])) { effectArgs = args; effect(); }
      },
    } },
    hostRemote: { tracesOverview: async query => {
      reads.push(Object.fromEntries(new URLSearchParams(query)));
      return { totalRuns: 0, totalTokens: null, avgDurationMs: null };
    } },
  });
  const render = spec => {
    cursor = 0;
    return nodes(AgentContext({ agent: { metadata: { id: localId, local: true }, spec }, onEdit: id => edits.push(id) }));
  };
  const value = (tree, key) => tree.find(node => node.props.className === 'af-summary-row' && node.props.key === key)?.children[1]?.children[0];
  const local = { memory: { enabled: true, providerRef: 'local-default' }, context: { rollout: { memoryWrite: 'enabled' } } };
  const initial = render(local);
  assert.equal(value(initial, '记忆来源'), '本地记忆');
  assert.equal(value(initial, '写入开关'), '已开启');
  assert.ok(initial.some(node => node.children.includes('正在读取本机观测')));
  initial.find(node => node.type === 'button' && node.children.includes('编辑草稿')).props.onClick();
  assert.deepEqual(edits, [localId]);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(reads, [{ range: '7d', agentId: localId, executionLocation: 'local' }]);
  const cloud = render({ memory: { enabled: true, providerRef: 'binding://platform-memory-instance' } });
  assert.equal(value(cloud, '记忆来源'), '云端记忆库');
  assert.equal(value(cloud, '写入开关'), undefined);
  assert.equal(value(cloud, '留存运行数'), '0');
  assert.equal(value(cloud, '已记录 Token'), '— —');
});
