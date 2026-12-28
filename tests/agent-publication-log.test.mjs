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
  assert.deepEqual(phases.map(node => node.props['data-progress']), ['done', 'failed', 'waiting', 'waiting']);
  view().find(node => node.type === 'button' && text(node).includes('开通访问')).props.onClick();
  assert.equal(alert(), undefined);
  assert.ok(view().some(node => node.type === 'p' && text(node) === '等待本阶段开始'));
  view().find(node => node.type === 'button' && text(node).includes('构建镜像')).props.onClick();
  assert.ok(view().some(node => node.type === 'strong' && text(node) === '预发环境 · cn-beijing-6'));
});

test('cloud deployment groups the reported substeps without fabricating receipt progress', async () => {
  const { cloudStages, publicationStage, pipelineTitle } = await import('../src/client/pages/release-stages.mjs');
  const stages = cloudStages({ Build: { Status: 'built' }, Deploy: { Steps: [
    { Title: '开始部署', Status: 'success' }, { Title: '准备阶段', Status: 'success' },
    { Title: '初始化容器', Status: 'success' }, { Title: '网络准备', Status: 'success' },
    { Title: '工作负载启动', Status: 'running' }, { Title: '健康检查', Status: 'pending' },
  ] }, Release: { Steps: [{ Title: '发布成功', Status: 'pending' }] } });
  assert.deepEqual(stages.map(item => item.Title), ['构建镜像', '准备资源', '启动服务', '开通访问']);
  assert.deepEqual(stages.map(item => item.Steps.length), [0, 2, 3, 2]);
  assert.equal(stages[2].Status, 'running');
  assert.equal(pipelineTitle(53000), '发布流水线 · 本次已耗时：53s');
  assert.equal(publicationStage({ stage: 'verify', cloudPhase: 'PENDING' }), 'deploy');
  assert.equal(publicationStage({ stage: 'verify', cloudPhase: 'DEPLOYING' }), 'start');
  assert.equal(publicationStage({ stage: 'verify', cloudPhase: 'HEALTH_CHECKING' }), 'verify');
});
