import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentPublicationLog } from '../src/client/pages/agent-publication-log.mjs';

test('the deployment failure is shown on its own phase, and verification remains pending to start', () => {
  let selected = null;
  const createElement = (type, props, ...children) => ({
    type, props: props || {}, children: children.flat(Infinity).filter(child => child != null && child !== false),
  });
  const render = createAgentPublicationLog({
    ui: { React: { createElement, useState: () => [selected, value => { selected = value; }] }, ResourceDialog: 'dialog' },
    hostRemote: {},
  });
  const props = {
    status: '发布失败', log: {
      id: 'op_example', revision: 2, state: 'failed', stage: 'deploy',
      createdAt: '2026-12-03T02:00:00Z', failedAt: '2026-12-03T02:00:14Z',
      events: [{ stage: 'build', at: '2026-12-03T02:00:01Z' }, { stage: 'deploy', at: '2026-12-03T02:00:04Z' }],
      mode: 'update', environment: 'pre-online', region: 'cn-beijing-6', buildId: 'build_example',
      failure: { code: 'DEPLOYMENT_PREVIEW_STALE', message: '云端运行版本已变化，请重新检查部署' },
    },
  };
  const nodes = node => typeof node === 'object' ? [node, ...node.children.flatMap(nodes)] : [];
  const text = node => typeof node === 'object' ? node.children.map(text).join(' ') : String(node);
  const view = () => nodes(render(props));
  const alert = () => view().find(node => node.props.role === 'alert');
  assert.match(text(alert()), /DEPLOYMENT_PREVIEW_STALE .*云端运行版本已变化/);
  assert.ok(view().some(node => node.type === 'strong' && text(node) === '14 秒'));
  const phases = view().filter(node => node.props['data-stage']);
  assert.deepEqual(phases.map(node => node.props['data-progress']), ['done', 'done', 'failed', 'waiting']);
  view().find(node => node.type === 'button' && text(node).includes('发布服务')).props.onClick();
  assert.equal(alert(), undefined);
  assert.ok(view().some(node => node.type === 'p' && text(node) === '等待本阶段开始'));
  view().find(node => node.type === 'button' && text(node).includes('发布检查')).props.onClick();
  assert.ok(view().some(node => node.type === 'strong' && text(node) === '预发环境 · cn-beijing-6'));
});
