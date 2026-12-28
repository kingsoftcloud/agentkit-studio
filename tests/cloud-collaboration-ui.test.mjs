import assert from 'node:assert/strict';
import test from 'node:test';
import { createEvaluationPage } from '../src/client/pages/evaluation.mjs';
import { createAgentPublication } from '../src/client/pages/agent-publication.mjs';
import { createCloudDraftRestore } from '../src/client/pages/cloud-draft-restore.mjs';
import { createCloudAgentVersions } from '../src/client/pages/cloud-agent-versions.mjs';
import { createCloudReleaseViews } from '../src/client/pages/cloud-release-history.mjs';
import { createAgentPodLogs } from '../src/client/pages/agent-pod-logs.mjs';
import { createCloudSessionTurns } from '../src/client/pages/cloud-session-turns.mjs';
import { createDeploymentVerificationPanel } from '../src/client/pages/deployment-verification.mjs';
import { createCloudObservability } from '../src/host/services/cloud-observability.mjs';

function mount(create, hostRemote, props, options = {}) {
  let cursor, dirty = true, tree;
  const slots = [], effects = [];
  const React = {
    createElement: (type, props, ...children) => options.renderChild && type?.name === options.renderChild
      ? type(props)
      : { type, props: props || {}, children: children.flat(Infinity).filter(child => child != null && child !== false) },
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = initial;
      return [slots[index], update => { slots[index] = typeof update === 'function' ? update(slots[index]) : update; dirty = true; }];
    },
    useRef(initial) {
      const index = cursor++;
      return slots[index] ??= { current: initial };
    },
    useEffect(effect, dependencies) {
      const index = cursor++;
      const previous = slots[index];
      if (previous && dependencies.every((value, i) => Object.is(previous.dependencies[i], value))) return;
      effects.push(() => { previous?.cleanup?.(); slots[index] = { dependencies, cleanup: effect() }; });
    },
  };
  const Page = create({ ui: { React, EmptyState: 'empty-state', ResourceDialog: 'dialog' }, hostRemote, ...options });
  const visit = node => node && typeof node === 'object' ? [node, ...node.children.flatMap(visit)] : [];
  return {
    async settle() {
      await Promise.resolve();
      while (dirty) {
        dirty = false; cursor = 0;
        tree = Page(props);
        effects.splice(0).forEach(effect => effect());
        await Promise.resolve();
      }
    },
    elements: () => visit(tree),
    button: name => visit(tree).find(node => node.type === 'button' && node.children.includes(name)),
    contains: value => visit(tree).some(node => node.children.includes(value)),
  };
}

test('IAM revocation after preview blocks publication until another check and acknowledgement', async () => {
  let read = 0, writes = 0;
  const denial = '当前账号缺少云端部署所需的 IAM 角色 KsyunAgentEngineDefaultRole。';
  const view = mount(options => createAgentPublication(options).PublishConfirm, {
    async preparePublication(request) {
      if (++read === 2) throw Error(denial);
      return { ...request, previewId: String(read), resources: {} };
    },
    async publishAgent() {
      writes++;
      throw Object.assign(Error(denial), { code: 'DEPLOYMENT_IAM_ROLE_MISSING' });
    },
  }, { agentId: 'ar-local-0123456789abcdef', agentName: '助手', revision: 1, targets: [], initialTarget: null });
  await view.settle();
  view.elements().find(node => node.props.type === 'checkbox').props.onChange({ target: { checked: true } });
  await view.settle();
  await view.button('确认发布').props.onClick();
  await view.settle();
  assert.ok(view.contains(denial));
  assert.equal(view.button('确认发布').props.disabled, true);
  view.button('重新检查').props.onClick();
  await view.settle();
  await view.settle();
  assert.ok(view.contains(denial));
  assert.equal(view.button('确认发布').props.disabled, true);
  view.button('重新检查').props.onClick();
  await view.settle();
  assert.equal(view.elements().find(node => node.props.type === 'checkbox').props.checked, false);
  assert.equal(view.button('确认发布').props.disabled, true);
  assert.equal(writes, 1);
});

test('an imported draft displays the original target and requires a fresh matching preview before update', async () => {
  const sourceCloudAgentId = 'ar-remote-1', agentId = 'ar-local-0123456789abcdef';
  const input = { agentId, revision: 2, deploymentId: null, sourceCloudAgentId };
  const props = { agentId, agentName: '智能助手', revision: 2, targets: [], initialTarget: null, sourceCloudAgentId, onStarted() {} };
  const writes = [], reads = [];
  let target = 'ar-other';
  const view = mount(options => createAgentPublication(options).PublishConfirm, {
    async preparePublication(request) {
      reads.push(request);
      return { ...request, previewId: 'checked', cloudAgentId: target, resources: {}, platformVersionId: 'v1' };
    },
    async publishAgent(request) { writes.push(request); return { id: 'op-1' }; },
  }, props);
  await view.settle();
  await view.settle();
  assert.equal(view.button('确认发布').props.disabled, true);
  assert.equal(view.contains('创建云端实例'), false);
  target = sourceCloudAgentId;
  view.button('重新检查').props.onClick();
  await view.settle();
  assert.deepEqual(reads, [input, input]);
  assert.ok(view.contains('原地全量更新'));
  assert.ok(view.contains(sourceCloudAgentId));
  assert.equal(view.button('确认发布').props.disabled, true);
  view.elements().find(node => node.props.type === 'checkbox').props.onChange({ target: { checked: true } });
  await view.settle();
  assert.equal(writes.length, 0);
  await view.button('确认发布').props.onClick();
  assert.equal(writes.length, 1);
  const { requestId, ...published } = writes[0];
  assert.ok(requestId);
  assert.deepEqual(published, { ...input, previewId: 'checked' });
});

test('release instance records drop the header log shortcut and keep per-instance fields (#23868)', async () => {
  // renderChild invokes the nested Instances component inside the parent
  // render, so it shares this harness's hooks and effects.
  const view = mount(deps => {
    const { ReleaseHistory } = createCloudReleaseViews(deps);
    return props => { const detail = ReleaseHistory(props); return detail.type(detail.props); };
  }, {
    cloudReleaseDetail: async () => ({ AgentId: 'ar-a', ReleaseId: 'pub-a', VersionId: 'rev-a', Status: 'success',
      StartedAt: '2026-12-20T10:00:00+08:00', FinishedAt: '2026-12-20T10:03:00+08:00', DurationMs: 180000,
      Stages: [{ Title: '启动服务', Status: 'succeeded', SubSteps: [] }] }),
    runtimeInstances: async agentId => {
      assert.equal(agentId, 'ar-a');
      return { agentId, records: [{ name: 'pod-a', Version: 'v42', Status: 'running', CreatedAt: '2026-12-20T10:01:00Z', Restarts: 2 },
        { name: 'pod-b', Status: 'failed' }] };
    },
  }, { agentId: 'ar-a', selected: { ReleaseId: 'pub-a', VersionId: 'rev-a' }, onLogs: () => assert.fail('header log shortcut must be gone') },
  { renderChild: 'Instances' });
  const nodes = () => view.elements();
  await view.settle(); await new Promise(resolve => setImmediate(resolve)); await view.settle();
  for (let round = 0; round < 4 && !nodes().some(node => node.children.includes('pod-a')); round++) {
    await view.settle();
    await new Promise(resolve => setImmediate(resolve));
  }
  // No section-level log shortcut, and no bare fallback button either.
  assert.equal(nodes().some(node => node.type === 'button' && node.children.includes('查看日志')), false,
    'the section-level 查看日志 shortcut is removed');
  assert.equal(nodes().some(node => node.type === 'button' && node.children.includes('查看当前 Pod 日志')), false);
  assert.ok(nodes().some(node => node.children.includes('v42')));
  assert.ok(nodes().some(node => node.children.includes('pod-a')));
  assert.ok(nodes().some(node => node.children.includes('运行中')));
  assert.ok(nodes().some(node => node.children.includes('开始时间')));
  assert.equal(nodes().some(node => node.children.includes('重启次数')), false, 'restarts stay out of the table');
  const statusFilter = nodes().find(node => node.type === 'select' && node.props['aria-label'] === '筛选实例状态');
  assert.ok(statusFilter, 'the status dropdown exists');
  assert.deepEqual(statusFilter.children.map(node => node.children[0]), ['全部状态', '运行中', '已停止', '失败', '等待中', '停止中'],
    'options use the product status labels');
  statusFilter.props.onChange({ target: { value: 'stopped' } });
  await view.settle();
  assert.ok(view.contains('没有匹配的实例'));
  assert.ok(nodes().some(node => node.props['aria-label'] === '筛选实例状态'));
  view.button('清空筛选').props.onClick();
  await view.settle();
  assert.ok(view.contains('pod-a'));
  // Filtering keeps only matching instances.
  statusFilter.props.onChange({ target: { value: 'running' } });
  await view.settle();
  assert.equal(nodes().some(node => node.children.includes('pod-b')), false);
  statusFilter.props.onChange({ target: { value: 'all' } });
  await view.settle();
  assert.ok(nodes().some(node => node.children.includes('pod-b')));
  // Per-instance logs keep working.
  nodes().find(node => node.type === 'button' && node.children.includes('日志')).props.onClick();
  await view.settle();
  assert.equal(nodes().find(node => node.type?.name === 'AgentPodLogs')?.props.agentId, 'ar-a');
});

test('a deleted publication target falls back to creating a new cloud instance', async () => {
  const agentId = 'ar-local-0123456789abcdef';
  const requests = [];
  const view = mount(options => createAgentPublication(options).PublishConfirm, {
    async preparePublication(request) {
      requests.push(request);
      if (request.deploymentId === 'dep-deleted') {
        throw Object.assign(new Error('云端实例已不存在'), { code: 'DEPLOYMENT_CLOUD_DELETED' });
      }
      return { ...request, deploymentId: null, previewId: 'create-preview', resources: {} };
    },
    async publishAgent() { return { id: 'op-1' }; },
  }, { agentId, agentName: '助手', revision: 1,
    targets: [{ id: 'dep-deleted', cloudAgentId: 'ar-deleted', region: 'cn-beijing-6' }], initialTarget: 'dep-deleted' });
  await view.settle();
  await view.settle();
  assert.deepEqual(requests.map(request => request.deploymentId), ['dep-deleted', null]);
  assert.ok(view.contains('原云端实例已不存在，已切换为创建新的云端实例，请确认后发布。'));
  assert.ok(view.contains('部署位置'));
});

test('the publication panel refreshes the submitted result once and reports the confirmed deployment only on success', async () => {
  for (const state of ['succeeded', 'failed', 'unknown']) {
    const item = { id: 'pub-new', agentId: 'ar-local-0123456789abcdef', revision: 3, state,
      createdAt: '2026-12-21T10:00:00Z', deploymentId: 'dep-new',
      ...(state === 'unknown' && { failure: { message: '等待运行版本确认' } }) };
    const completions = [];
    const view = mount(options => createAgentPublication(options).PublicationPanel, {
      agentPublications: async () => ({ items: [item], total: 1 }),
    }, { agentId: item.agentId, startedId: item.id, onComplete: (...args) => completions.push(args) });
    await view.settle();
    await view.settle();
    if (state === 'unknown') {
      assert.deepEqual(completions, []);
      assert.equal(view.elements().filter(node => node.children.includes(item.failure.message)).length, 1);
    } else assert.deepEqual(completions, [state === 'failed' ? [item.id] : [item.id, item.deploymentId]]);
  }
});

test('the publication status filter folds unconfirmed records into 发布中 (#23858)', async () => {
  // No item in the live "running" state: the panel must not leave a polling
  // timer behind in this offline harness.
  const items = [
    { id: 'pub-unknown', agentId: 'ar-local-0123456789abcdef', revision: 2, state: 'unknown', stage: 'verify', createdAt: '2026-12-21T10:00:00Z', deploymentId: 'dep_x', deploymentState: 'CREATE_UNKNOWN' },
    { id: 'pub-done', agentId: 'ar-local-0123456789abcdef', revision: 1, state: 'succeeded', createdAt: '2026-12-19T10:00:00Z', platformVersionId: 'v1', confirmedAt: '2026-12-19T10:05:00Z' },
    { id: 'pub-failed', agentId: 'ar-local-0123456789abcdef', revision: 1, state: 'failed', createdAt: '2026-12-18T10:00:00Z', failedAt: '2026-12-18T10:04:00Z' },
  ];
  const view = mount(options => createAgentPublication(options).PublicationPanel, {
    agentPublications: async () => ({ items, total: items.length }),
  }, { agentId: 'ar-local-0123456789abcdef' });
  await view.settle(); await view.settle();
  const filter = view.elements().find(node => node.type === 'select' && node.props['aria-label'] === '筛选发布状态');
  assert.ok(filter, 'status filter exists');
  assert.deepEqual(filter.children.map(node => node.children[0]), ['全部状态', '发布中', '发布成功', '发布失败'],
    '待核对云端结果 is no longer a separate option');
  // Stock records in the internal unknown state remain findable under 发布中…
  filter.props.onChange({ target: { value: 'running' } });
  await view.settle();
  let states = view.elements().filter(node => node.props['data-publication-state']).map(node => node.props['data-publication-state']);
  assert.deepEqual(states, ['unknown']);
  assert.ok(view.contains('待核对云端结果'), 'detail retains the actual uncertainty');
  const row = view.elements().find(node => node.props['data-publication-state'] === 'unknown');
  assert.match(JSON.stringify(row.children[1]), /发布中/);
  assert.doesNotMatch(JSON.stringify(row.children[1]), /待核对/);
  assert.ok(view.button('核对部署结果'), 'the reconciliation action survives');
  // …and the other filters stay exact.
  filter.props.onChange({ target: { value: 'succeeded' } });
  await view.settle();
  states = view.elements().filter(node => node.props['data-publication-state']).map(node => node.props['data-publication-state']);
  assert.deepEqual(states, ['succeeded']);
});

test('business verification submits the selected deployment version once and retains an unconfirmed run', async () => {
  const record = { id: 'dep-selected', cloudAgentId: 'ar-selected', buildId: 'build-selected', versionId: 'local-v2', environment: 'production' };
  const pending = { id: 'verify-current', deploymentId: record.id, cloudAgentId: record.cloudAgentId,
    buildId: record.buildId, deploymentVersion: record.versionId, current: false, status: 'unconfirmed', versionId: 'platform-v2', runId: 'runtime-response' };
  let resolveRun;
  const response = new Promise(resolve => { resolveRun = resolve; }), reads = [], writes = [];
  const view = mount(createDeploymentVerificationPanel, {
    deploymentVerifications: async id => { reads.push(id); return { items: [{ ...pending, deploymentId: 'foreign' }] }; },
    verifyDeployment: (input, signal) => { writes.push({ input, signal }); return response; },
  }, { record });
  await view.settle();
  await view.button('业务验证').props.onClick(); await view.settle();
  assert.deepEqual(reads, [record.id]);
  assert.equal(view.contains('runtime-response'), false);
  assert.equal(view.button('开始一次验证').props.disabled, true);
  const [input, expected] = view.elements().filter(node => node.type === 'textarea');
  input.props.onChange({ target: { value: '待测问题' } });
  expected.props.onChange({ target: { value: '固定答案' } });
  await view.settle();
  const { onSubmit } = view.elements().find(node => node.type === 'form').props;
  const run = onSubmit({ preventDefault() {} });
  await onSubmit({ preventDefault() {} });
  assert.equal(writes.length, 1);
  const { idempotencyKey, ...request } = writes[0].input;
  assert.match(idempotencyKey, /^studio-verification-[0-9a-f-]{36}$/);
  assert.deepEqual(request, { deploymentId: record.id, buildId: record.buildId, deploymentVersion: 'local-v2', input: '待测问题', expectedOutput: '固定答案' });
  resolveRun(pending);
  await run; await view.settle();
  assert.equal(view.contains('结果待核对'), true);
  assert.equal(view.contains('runtime-response'), true);
  assert.equal(view.elements().some(node => node.children.some(child => typeof child === 'string' && child.includes('当前版本 ·'))), false);
});

test('cloud runs list each page’s latest Turn first and search only loaded Session and Turn IDs', async () => {
  const agentId = 'ar-cloud-123';
  const scopes = [], copied = [];
  const view = mount(createCloudSessionTurns, {
    cloudSessions: async (_id, page, size) => {
      scopes.push([_id, page, size]);
      return { agentId, hasMore: page === 1, items: page === 1 ? [
        { sessionId: 'sess-failed', latest: { status: 'failed', runId: 'run-failed' } },
        { sessionId: 'sess-completed', latest: { status: 'completed', runId: 'run-completed' } },
        { sessionId: 'sess-awaiting', latest: null },
      ] : [{ sessionId: 'sess-later', latest: { status: 'failed', runId: 'run-later' } }] };
    },
  }, { agentId }, { navigator: { clipboard: { async writeText(id) { copied.push(id); } } } });
  await view.settle();
  const field = label => view.elements().find(node => node.props['aria-label'] === label);
  const abnormalToggle = () => view.elements().find(node => node.props.type === 'checkbox');
  const search = text => field('搜索本页 Turn ID 或 Session ID').props.onChange({ target: { value: text } });
  const tableCells = () => view.elements().filter(node => node.type === 'th').map(node => node.children[0]);
  const copyControls = () => view.elements().filter(node => node.props['aria-label']?.startsWith('复制 Turn ID'));

  assert.equal(abnormalToggle().props.checked, true);
  assert.deepEqual(tableCells(), ['Turn ID', 'Session ID', '状态', '异常信息', '时间', '耗时', '操作']);
  assert.ok(view.contains('搜索和筛选覆盖本页各会话的最近一轮及已读取的历史。更早的异常需按会话读取。'));
  assert.ok(view.contains('本页有 1 个会话的最近运行状态待核对。'));

  assert.ok(view.contains('run-failed'));
  assert.ok(view.button('查看异常 Turn'));
  assert.ok(!view.contains('run-completed'));
  search('RUN-FAILED'); await view.settle();
  await field('复制 Turn ID run-failed').props.onClick(); await view.settle();
  assert.deepEqual(copied, ['run-failed']);
  assert.ok(view.contains('已复制 Turn ID'));
  search('sess-completed'); await view.settle();
  assert.ok(!view.contains('run-completed'), 'search respects the current-page abnormal filter');
  abnormalToggle().props.onChange({ target: { checked: false } }); await view.settle();
  assert.ok(view.contains('run-completed'), 'a matching Session ID finds its latest Turn');
  search('sess-awaiting'); await view.settle();
  assert.ok(view.contains('sess-awaiting'));
  assert.equal(copyControls().length, 0, 'there is no copy action without an observed Turn ID');
  assert.deepEqual(scopes, [[agentId, 1, 20]], 'local search and status never fan out to cloud history');
  search(''); await view.settle();
  view.button('下一页').props.onClick(); await view.settle();
  assert.deepEqual(scopes, [[agentId, 1, 20], [agentId, 2, 20]]);
  assert.ok(view.contains('run-later'));
});

test('a past failure remains searchable behind a newer success only after explicit, per-session history consent', async () => {
  const agentId = 'ar-cloud-123', sessionId = 'sess-one', calls = [];
  const latest = { status: 'completed', runId: 'turn-success' };
  let permitted = true;
  const view = mount(createCloudSessionTurns, {
    cloudSessions: async () => ({ agentId, items: [{ sessionId, latest }, { sessionId: 'sess-two', latest: { ...latest, runId: 'other' } }] }),
    cloudTurns: async (agent, session) => {
      calls.push([agent, session]);
      if (!permitted) throw new Error('scope changed');
      return { agentId, sessionId, partial: true, source: 'runtime', items: [
        { ...latest, timeline: [] },
        { runId: 'turn-older', status: 'failed', durationMs: 400,
          timeline: [{ kind: 'run_status', status: 'failed', failureStage: 'model', errorCode: 'AUTH' }] },
      ] };
    },
    cloudTurnDiagnosis: () => assert.fail('Diagnosis requires user action'),
  }, { agentId });
  const field = label => view.elements().find(node => node.props['aria-label'] === label);
  const search = text => field('搜索本页 Turn ID 或 Session ID').props.onChange({ target: { value: text } });
  const close = () => view.elements().find(node => node.type === 'dialog').props.onClose();
  await view.settle();
  search('OLDER'); await view.settle();
  assert.equal(view.contains('turn-older'), false);
  field('查看指定会话的历史 Turn').props.onChange({ target: { value: sessionId } });
  await view.settle();
  assert.deepEqual(calls, []);
  view.button('读取并查看').props.onClick(); await view.settle();
  assert.deepEqual(calls, [[agentId, sessionId]]);
  assert.equal(field('选择云端 Turn').props.value, 'turn-older');
  assert.equal(view.elements().find(node => node.type?.name === 'TurnDiagnosis').props.partial, true);
  close(); await view.settle();
  assert.ok(view.contains('turn-older'));
  assert.ok(view.contains('模型请求 · AUTH'));
  assert.ok(view.contains('400 ms'));
  assert.ok(!view.contains('turn-success'));
  search(''); await view.settle();
  view.elements().find(node => node.props.type === 'checkbox').props.onChange({ target: { checked: false } });
  await view.settle();
  assert.equal(view.elements().filter(node => node.type === 'code' && node.children.includes('turn-success')).length, 1);
  permitted = false;
  view.button('查看异常 Turn').props.onClick(); await view.settle();
  assert.equal(calls.length, 2, 'reopening rechecks ownership');
  assert.ok(view.contains('scope changed'));
  close(); await view.settle();
  assert.ok(!view.contains('turn-older'));
  field('查看指定会话的历史 Turn').props.onChange({ target: { value: sessionId } });
  await view.settle();
  assert.ok(view.button('读取并查看'));
  assert.equal(calls.length, 2);
});

test('the local Span view rechecks Turn identity and renders only bounded, safe metadata on demand', async () => {
  const agentId = 'ar-cloud-123', sessionId = 'session', runId = 'run', traceId = 'local-trace';
  const calls = [];
  let invocation = 'other';
  const view = mount(createCloudSessionTurns, {
    cloudSessions: async () => ({ agentId, items: [{ sessionId, latest: { status: 'failed', runId } }] }),
    cloudTurns: async () => ({ agentId, sessionId, items: [
      { runId, status: 'failed', timeline: [], localTrace: { traceId, spanCount: 101, totalTokens: 17 } },
    ] }),
    trace: async id => {
      calls.push(id);
      return { agentId, sessionId: 'native', runId: 'resp_123', executionLocation: 'cloud', traceId,
        provenance: { cloudSessionId: sessionId, cloudInvocationId: invocation },
        spans: Array.from({ length: 101 }, (_, i) => ({ spanId: 'span-' + i, parentSpanId: 'root', durationMs: 10,
          name: i ? 'tool.started' : 'sensitive-name', attributes: { token: 'sensitive-token' } })) };
    },
  }, { agentId }, { renderChild: 'LocalTrace' });
  await view.settle();
  view.button('查看异常 Turn').props.onClick(); await view.settle();
  view.button('读取并查看').props.onClick(); await view.settle();
  assert.deepEqual(calls, []);
  assert.ok(view.contains(traceId));
  assert.ok(view.contains('17 Token'));
  await view.button('查看本机 Span').props.onClick(); await view.settle();
  assert.ok(!view.contains('span-0'));
  invocation = runId;
  await view.button('重试读取').props.onClick(); await view.settle();
  assert.deepEqual(calls, [traceId, traceId]);
  assert.ok(view.contains('span-0'));
  assert.ok(view.contains('span-99'));
  assert.ok(!view.contains('span-100'));
  assert.doesNotMatch(JSON.stringify(view.elements()), /sensitive-name|sensitive-token/);
});

test('an explicit diagnosis can be cancelled and never reuses a stale report after a failed refresh', async () => {
  const agentId = 'ar-cloud-123', sessionId = 'session', runId = 'run';
  const pending = [];
  const view = mount(createCloudSessionTurns, {
    cloudSessions: async () => ({ agentId, items: [{ sessionId, latest: { status: 'failed', runId } }] }),
    cloudTurns: async () => ({ agentId, sessionId, items: [{ runId, status: 'failed', timeline: [] }] }),
    cloudTurnDiagnosis: (request, signal) => new Promise((resolve, reject) => pending.push({ request, signal, resolve, reject })),
  }, { agentId }, { renderChild: 'TurnDiagnosis' });
  await view.settle();
  view.button('查看异常 Turn').props.onClick(); await view.settle();
  view.button('读取并查看').props.onClick(); await view.settle();
  assert.equal(pending.length, 0);
  const first = view.button('AI 辅助诊断').props.onClick(); await view.settle();
  assert.deepEqual(pending[0].request, { agentId, sessionId, runId });
  view.button('取消诊断').props.onClick(); await view.settle();
  assert.ok(pending[0].signal.aborted);
  const result = { rootCause: '不可确定根因', evidence: ['一次失败'], nextSteps: ['请核对日志'], partial: true };
  pending[0].resolve(result); await first; await view.settle();
  assert.ok(!view.contains(result.rootCause));
  const second = view.button('AI 辅助诊断').props.onClick();
  pending[1].resolve(result); await second; await view.settle();
  assert.ok(view.contains(result.rootCause));
  assert.ok(view.contains('当前事件不完整，诊断可能缺少关键依据。'));
  const third = view.button('重新分析').props.onClick();
  pending[2].reject(new Error('scope changed')); await third; await view.settle();
  assert.ok(!view.contains(result.rootCause));
  assert.ok(view.button('重试诊断'));
});

test('a verified latest cloud failure is visible by default and opens diagnosis for that exact Turn', async () => {
  const agentId = 'ar-cloud-123', sessionId = 'sess-current', runId = 'turn-current-failure';
  const updatedAt = '2026-12-02T02:10:38.731Z';
  const actions = [];
  const cloud = createCloudObservability({ serverClientPromise: Promise.resolve({
    async action(action, params) {
      actions.push([action, params]);
      if (action === 'ListSessions') return { data: { Sessions: [{
        AgentId: agentId, SessionId: sessionId, ActiveInvocationId: 'older-success', ActiveRunStatus: 'completed',
        LatestTurn: { InvocationId: runId, Status: 'failed', UpdatedAt: updatedAt },
      }], Total: 1 } };
      if (action === 'GetSession') return { data: { Session: { AgentId: agentId, SessionId: sessionId } } };
      if (action === 'ListSessionEvents') return { data: { SessionId: sessionId, DataSource: 'runtime', Events: [{
        EventType: 'run_status', SessionId: sessionId, InvocationId: runId, SeqId: 1, Timestamp: updatedAt,
        Metadata: { status: 'failed', error_code: 'CLOUD_RUN_FAILED' },
      }] } };
      assert.fail(`Unexpected Action ${action}`);
    },
  }) });
  let directoryRead, historyRead;
  const view = mount(createCloudSessionTurns, {
    cloudSessions: (id, page, pageSize, signal) => directoryRead = cloud.sessions({ agentId: id, page, pageSize }, signal),
    cloudTurns: (id, selectedSession, signal) => historyRead = cloud.turns({ agentId: id, sessionId: selectedSession }, signal),
    cloudTurnDiagnosis: () => assert.fail('Diagnosis requires explicit confirmation'),
  }, { agentId });
  await view.settle(); await directoryRead; await view.settle();
  assert.equal(view.contains(runId), true);
  assert.equal(view.contains('older-success'), false);
  assert.equal(view.contains('查看待核对会话'), false);
  assert.deepEqual(actions, [['ListSessions', { AgentId: agentId, Page: 1, PageSize: 20, IncludeLatestTurn: true }]]);
  view.button('查看异常 Turn').props.onClick(); await view.settle();
  assert.equal(actions.length, 1);
  view.button('读取并查看').props.onClick(); await view.settle(); await historyRead; await view.settle();
  assert.deepEqual(actions.slice(1).map(([name]) => name), ['GetSession', 'ListSessionEvents']);
  const diagnosis = view.elements().find(element => element.type?.name === 'TurnDiagnosis');
  assert.ok(diagnosis);
  assert.equal(diagnosis.props.agentId, agentId);
  assert.equal(diagnosis.props.sessionId, sessionId);
  assert.equal(diagnosis.props.runId, runId);
});

test('unclassified cloud sessions require opting in and exact history consent', async () => {
  const agentId = 'ar-cloud-123';
  const calls = [];
  const view = mount(createCloudSessionTurns, {
    cloudSessions: async (id, page, size) => {
      calls.push(['sessions', id, page, size]);
      return { agentId, items: [
        { sessionId: 'session-without-hint', latest: null },
        { sessionId: 'session-with-unclassified-status', latest: { status: 'unknown', runId: 'turn-unknown' } },
      ] };
    },
    cloudTurns: async (id, sessionId) => {
      calls.push(['turns', id, sessionId]);
      return { agentId, sessionId, items: [{ runId: 'run-now-verified', status: 'failed', timeline: [] }] };
    },
  }, { agentId });
  await view.settle();
  const coverageSwitch = view.elements().find(node => node.type === 'label'
    && node.children.some(child => child?.children?.includes('查看待核对会话'))).children[0];
  assert.equal(coverageSwitch.props.checked, false);
  assert.ok(view.contains('本页有 2 个会话的最近运行状态待核对。'));
  assert.ok(view.elements().some(node => node.type === 'empty-state' && node.props.title === '本页运行状态待核对'));
  assert.ok(!view.contains('session-without-hint'));
  coverageSwitch.props.onChange({ target: { checked: true } });
  await view.settle();
  assert.ok(view.contains('session-without-hint'));
  assert.ok(view.contains('session-with-unclassified-status'));
  assert.ok(view.contains('未知'));
  assert.deepEqual(calls, [['sessions', agentId, 1, 20]]);
  view.button('查看 Turn').props.onClick();
  await view.settle();
  assert.ok(view.button('读取并查看'));
  assert.deepEqual(calls, [['sessions', agentId, 1, 20]]);
  view.button('读取并查看').props.onClick();
  await view.settle();
  assert.deepEqual(calls, [['sessions', agentId, 1, 20], ['turns', agentId, 'session-without-hint']]);
  assert.ok(view.elements().some(node => node.type === 'option' && node.props.value === 'run-now-verified'));
});

test('cloud Turn copy is unavailable when the renderer has no clipboard', async () => {
  const agentId = 'ar-cloud-123';
  const view = mount(createCloudSessionTurns, {
    cloudSessions: async () => ({ agentId, items: [{ sessionId: 'session-1', latest: { runId: 'run-1', status: 'failed' } }] }),
  }, { agentId }, { navigator: {} });
  await view.settle();
  assert.equal(view.button('复制').props.disabled, true);
});

test('cloud Turn opens the exact session after confirmation and keeps a missing Turn explicit', async () => {
  const agentId = 'ar-cloud-123';
  const calls = [];
  const view = mount(createCloudSessionTurns, {
    cloudSessions: async (...args) => {
      calls.push(['sessions', ...args.slice(0, -1)]);
      return { agentId, items: [{ sessionId: 'session-1', latest: { status: 'failed', runId: 'run-1' } }] };
    },
    cloudTurns: async (...args) => {
      calls.push(['turns', ...args.slice(0, -1)]);
      return { agentId, sessionId: 'session-1', partial: true, items: [{ runId: 'run-other', status: 'completed', timeline: [] }] };
    },
  }, { agentId });
  await view.settle();
  view.button('查看异常 Turn').props.onClick();
  await view.settle();
  assert.deepEqual(calls, [['sessions', agentId, 1, 20]]);
  view.button('读取并查看').props.onClick();
  await view.settle();
  assert.deepEqual(calls.at(-1), ['turns', agentId, 'session-1']);
  assert.ok(view.contains('当前 Turn 的事件不可读取'));
  assert.ok(view.contains('云端当前仅返回部分事件。'));
});

test('restore previews first and commits the same source proof on explicit confirmation', async () => {
  const cloudAgentId = 'ar-cloud-123', deploymentId = 'dep_0123', localAgentId = 'ar-local-0123456789abcdef';
  const calls = [], landed = [];
  const view = mount(createCloudDraftRestore, {
    previewCloudDraftRestore: async (...args) => {
      calls.push(['preview', ...args.slice(0, -1)]);
      return { cloudAgentId, deploymentId, localAgentId, buildId: 'build-1', cloudVersionId: '1', proof: 'same-source-proof' };
    },
    restoreCloudDraft: async (...args) => {
      calls.push(['restore', ...args.slice(0, -1)]);
      return { cloudAgentId, deploymentId, localAgentId, revision: 3 };
    },
  }, { cloudAgentId, deploymentId, onRestored: row => landed.push(row) });
  await view.settle();
  await view.button('从云端恢复').props.onClick();
  await view.settle();
  assert.deepEqual(calls, [['preview', cloudAgentId, deploymentId]]);
  await view.button('恢复到当前工作区').props.onClick();
  await view.settle();
  assert.deepEqual(calls.at(-1), ['restore', cloudAgentId, deploymentId, 'same-source-proof']);
  assert.equal(landed[0].localAgentId, localAgentId);
});

test('rechecking a failed cloud draft drops the old preview and requires a new source proof', async () => {
  const cloudAgentId = 'ar-cloud-123', localAgentId = 'ar-local-0123456789abcdef';
  const source = { cloudAgentId, deploymentId: null, localAgentId };
  const commits = [], landed = [];
  const next = Promise.withResolvers();
  let checks = 0;
  const view = mount(createCloudDraftRestore, {
    previewCloudDraftRestore: async () => ++checks === 1
      ? { ...source, cloudVersionId: 'cloud-v1', proof: 'proof-1' }
      : next.promise,
    restoreCloudDraft: async (_cloudId, _deploymentId, proof) => {
      commits.push(proof);
      if (proof === 'proof-1') throw new Error('本地草稿恢复未完成');
      return { ...source, revision: 1 };
    },
  }, { cloudAgentId, deploymentId: null, onRestored: saved => landed.push(saved) });
  await view.settle();
  await view.button('生成本地草稿').props.onClick();
  await view.settle();
  await view.button('生成到当前工作区').props.onClick();
  await view.settle();
  const recheck = view.button('重新核对').props.onClick();
  await view.settle();
  assert.equal(view.contains('正在核对云端运行版本…'), true);
  assert.equal(view.contains('cloud-v1'), false);
  assert.equal(view.button('生成到当前工作区'), undefined);
  next.resolve({ ...source, cloudVersionId: 'cloud-v2', proof: 'proof-2' });
  await recheck;
  await view.settle();
  assert.equal(view.contains('cloud-v2'), true);
  await view.button('生成到当前工作区').props.onClick();
  assert.deepEqual(commits, ['proof-1', 'proof-2']);
  assert.equal(landed[0].localAgentId, localAgentId);
});

test('an original cloud declaration restored after rollback still requires local model and resource binding', async () => {
  const props = { cloudAgentId: 'ar-sample', deploymentId: 'dep-adopted' };
  const view = mount(createCloudDraftRestore, {
    previewCloudDraftRestore: async () => ({ ...props, kind: 'cloud-declaration', cloudVersionId: 'v1', proof: 'proof' }),
  }, props);
  await view.settle();
  await view.button('从云端恢复').props.onClick();
  await view.settle();
  assert.equal(view.contains('冻结构建'), false);
  assert.ok(view.contains('草稿包含名称、描述和系统提示词。运行前请在本地绑定模型与所需资源。'));
  assert.ok(view.button('生成到当前工作区'));
});

test('release history filters the returned page and opens its exact release', async () => {
  const selected = [], calls = [], copied = [];
  const args = { agentId: 'ar-a', cloud: { deployment: { observedVersionId: 'online' } }, onSelect: row => selected.push(row.ReleaseId) };
  const view = mount(deps => createCloudReleaseViews(deps).ReleaseHistory, {
    cloudReleaseHistory: async (id, page, size, signal) => {
      calls.push([id, page, size]); assert.ok(signal instanceof AbortSignal);
      return { Page: page, PageSize: size, Total: 13, Items: [
        { AgentId: id, ReleaseId: 'pub-a', ReleaseState: 'failed', ReleaseSource: 'studio', StartAt: '2026-02-02', VersionId: 'older' },
        { AgentId: id, ReleaseId: 'pub-b', ReleaseState: 'success', ReleaseSource: 'console', StartAt: '2026-01-01', VersionId: 'online' },
      ] };
    },
  }, args, { window: { navigator: { clipboard: { writeText: async id => copied.push(id) } } } });
  await view.settle(); await new Promise(resolve => setImmediate(resolve)); await view.settle();
  const ids = () => view.elements().filter(node => node.props.className?.includes('ak-publication-id')).map(node => node.children[0]);
  const sort = () => view.elements().find(node => node.props['aria-label'] === '按开始时间排序').props.onClick();
  assert.equal(view.elements().filter(node => node.type === 'th').length, 7);
  assert.equal(view.elements().filter(node => node.children.includes('线上')).length, 1);
  sort(); await view.settle();
  assert.deepEqual(ids(), ['pub-b', 'pub-a']);
  sort(); await view.settle();
  assert.deepEqual(ids(), ['pub-a', 'pub-b']);
  await view.elements().find(node => node.props['aria-label'] === '复制发布 ID pub-a').props.onClick();
  assert.deepEqual(copied, ['pub-a']);
  assert.deepEqual(selected, []);
  const search = view.elements().find(node => node.props.type === 'search');
  const filter = () => view.elements().find(node => node.props['aria-label'] === '本页发布状态');
  assert.ok(view.elements().find(node => node.type === 'th' && node.children[0]?.children?.[0] === '状态'));
  filter().props.onChange({ target: { value: 'failed' } });
  await view.settle();
  assert.ok(view.contains('pub-a'));
  assert.ok(view.contains('本地发布'));
  assert.equal(view.contains('pub-b'), false);
  search.props.onChange({ target: { value: 'pub-b' } });
  await view.settle();
  assert.ok(view.contains('本页没有匹配的发布记录'));
  filter().props.onChange({ target: { value: 'all' } });
  await view.settle();
  assert.equal(view.contains('pub-a'), false); assert.ok(view.contains('pub-b'));
  assert.ok(view.contains('云端发布'));
  assert.equal(view.button('查看发布详情'), undefined, 'the trailing action column is gone (#23868)');
  // Clicking the record ID opens the exact release.
  view.elements().find(node => node.type === 'button' && node.children.includes('pub-b')).props.onClick();
  assert.deepEqual(selected, ['pub-b']);
  assert.deepEqual(calls, [['ar-a', 1, 10]]);
});

test('the version drawer reuses the row rollback review and cannot submit a rollback by opening it', async () => {
  const requests = [];
  const view = mount(createCloudAgentVersions, {
    listCloudAgentVersions: async () => ({ Page: 1, PageSize: 10, TotalCount: 1,
      Versions: [{ VersionId: 'older', VersionName: 'v1', CanRollback: true }] }),
  }, { agentId: 'ar-a', observedVersionId: 'running', onRollback: request => requests.push(request),
    deployment: { id: 'deploy-a', cloudAgentId: 'ar-a', state: 'READY', versionId: 'receipt-2',
      versions: [{ id: 'receipt-1', platformVersionId: 'older' }] } });
  await view.settle(); await new Promise(resolve => setImmediate(resolve)); await view.settle();
  // #23868: the version identity itself opens the details.
  view.elements().find(node => node.type === 'button' && JSON.stringify(node.children).includes('older')).props.onClick();
  await view.settle();
  assert.equal(requests.length, 0);
  const dialog = view.elements().find(node => node.type === 'dialog');
  const action = dialog.children.flatMap(node => node.children).find(node => node.type === 'button' && node.children.includes('回滚至该版本'));
  action.props.onClick();
  await view.settle();
  assert.equal(view.elements().some(node => node.type === 'dialog'), false);
  assert.deepEqual(requests, [{ deploymentId: 'deploy-a', cloudAgentId: 'ar-a', versionId: 'receipt-1',
    platformVersionId: 'older', expectedPlatformVersionId: 'running', label: 'v1' }]);
});

test('version details compare a second version to the selected baseline without replacing it', async () => {
  function VersionDiff() {}
  const view = mount(createCloudAgentVersions, {
    listCloudAgentVersions: async () => ({ Page: 1, PageSize: 10, TotalCount: 2,
      Versions: [{ VersionId: 'old', VersionName: 'v1' }, { VersionId: 'new', VersionName: 'v2' }] }),
  }, { agentId: 'ar-a' }, { VersionDiff });
  const open = async id => {
    view.elements().find(node => node.type === 'button' && node.children.some(child => child.type === 'small' && child.children.includes(id))).props.onClick();
    await view.settle();
  };
  await view.settle();
  await open('old');
  view.button('设为对比基准').props.onClick();
  await view.settle();
  await open('old');
  assert.equal(view.button('与基准版本对比'), undefined);
  view.elements().find(node => node.type === 'dialog').props.onClose();
  await view.settle();
  await open('new');
  view.button('与基准版本对比').props.onClick();
  await view.settle();
  const diff = view.elements().find(node => node.type === VersionDiff);
  assert.deepEqual([diff.props.agentId, diff.props.from, diff.props.to], ['ar-a', 'old', 'new']);
  assert.ok(!view.elements().some(node => node.type === 'dialog'));
  diff.props.onClose();
  await view.settle();
  assert.ok(view.contains('基准版本：v1'));
});

test('version diffs retain direction, highlight Unicode text, and hide credentials including a bare field value', async () => {
  let invalid = true;
  const view = mount(deps => createCloudReleaseViews(deps).VersionDiff, {
    cloudVersionDiff: async (agentId, from, to, page, size) => ({
      AgentId: agentId, FromVersionId: invalid ? 'foreign' : from, ToVersionId: to, Page: page, PageSize: size, Total: 3,
      Changes: [{ Field: 'prompt', Kind: 'text', Before: '回答'.repeat(5000) + '🍎。', After: '回答'.repeat(5000) + '🍊。' },
        { Field: 'model.apiKey', Before: 'fixture-old-key', After: 'fixture-new-key' },
        { Field: 'runtime', Kind: 'json', Before: { authorization: 'fixture-auth' }, After: { engine: 'codex' } }],
    }),
  }, { agentId: 'ar-a', from: 'v1', to: 'v2' });
  await view.settle(); await new Promise(resolve => setImmediate(resolve)); await view.settle();
  assert.ok(view.button('重试'));
  assert.equal(view.elements().some(node => node.type === 'mark'), false);
  invalid = false; view.button('重试').props.onClick();
  await view.settle(); await new Promise(resolve => setImmediate(resolve)); await view.settle();
  assert.deepEqual(view.elements().filter(node => node.type === 'mark').map(node => node.children[0]), ['🍎','🍊']);
  const rendered = view.elements().flatMap(node => node.children.filter(child => typeof child === 'string')).join(' ');
  assert.match(rendered, /\[redacted\]/);
  assert.doesNotMatch(rendered, /fixture-old-key|fixture-new-key|fixture-auth/);
});

test('release detail keeps the selected operation, phase evidence and historical baseline separate', async () => {
  const calls = [];
  const view = mount(deps => {
    const { ReleaseHistory } = createCloudReleaseViews(deps);
    return props => { const detail = ReleaseHistory(props); return detail.type(detail.props); };
  }, {
    cloudReleaseDetail: async (agentId, releaseId, signal) => {
      calls.push([agentId, releaseId]); assert.ok(signal instanceof AbortSignal);
      return { AgentId: agentId, ReleaseId: releaseId, Build: { Status: 'built', VersionName: 'v3' },
        Deploy: { Status: 'failed', Strategy: 'replace', Steps: [{ Title: '初始化容器', Code: 'init_container', DurationMs: 0,
          Retryable: false, ErrorCode: 'IMAGE_UNAVAILABLE', ErrorDetail: { apiKey: 'hidden-test-value' } }] }, Release: null };
    },
  }, { agentId: 'ar-a', selected: { ReleaseId: 'pub-b', VersionId: 'v3', ParentVersionId: 'parent' } });
  await view.settle(); await new Promise(resolve => setImmediate(resolve)); await view.settle();
  assert.deepEqual(calls, [['ar-a','pub-b']]);
  for (const label of ['初始化容器', 'IMAGE_UNAVAILABLE', '0 ms', '否', '暂无阶段记录']) assert.ok(view.contains(label), label);
  assert.equal(view.button('查看此次发布的版本差异'), undefined);
  assert.doesNotMatch(JSON.stringify(view.elements()), /hidden-test-value/);
});

test('release detail reads the activation header for a stages-only response and excludes a different version', async () => {
  const render = version => mount(deps => {
    const { ReleaseHistory } = createCloudReleaseViews(deps);
    return props => { const detail = ReleaseHistory(props); return detail.type(detail.props); };
  }, {
    cloudReleaseDetail: async () => ({
      AgentId: 'ar-a', ReleaseId: 'pub-a', VersionId: version, Actor: 'release-operator',
      Status: 'failed', DurationMs: 0, StartedAt: '2026-12-12T10:20:00+08:00', FinishedAt: null,
      Stages: [{ Title: '开通访问', Status: 'pending', SubSteps: [] }],
    }),
  }, { agentId: 'ar-a', selected: { ReleaseId: 'pub-a', VersionId: 'rev-a', Publisher: 'before-refresh', ReleaseState: 'publishing' } });
  for (const version of ['rev-a', 'rev-b']) {
    const view = render(version);
    await view.settle(); await new Promise(resolve => setImmediate(resolve)); await view.settle();
    for (const label of ['release-operator', '开通访问', '0 ms', '本次发布失败。当前服务状态请查看「云端运行」。']) {
      assert.equal(view.contains(label), version === 'rev-a', label);
    }
    assert.equal(view.contains('before-refresh'), version !== 'rev-a');
  }
});

test('an earlier successful release does not inherit a later deployment failure for the same version', async () => {
  const view = mount(deps => {
    const { ReleaseHistory } = createCloudReleaseViews(deps);
    return props => { const detail = ReleaseHistory(props); return detail.type(detail.props); };
  }, {
    cloudReleaseDetail: async () => ({
      AgentId: 'ar-a', ReleaseId: 'first', VersionId: 'rev-a', Status: 'success', Actor: 'operator-one', DurationMs: 8753,
      Stages: [{ Title: '启动服务', Status: 'failed', SubSteps: [{ Code: 'init_container', Status: 'failed' }] }],
    }),
    listCloudAgentVersions: async () => ({
      Page: 1, PageSize: 10, TotalCount: 1, Versions: [{ VersionId: 'rev-a', ReleaseId: 'retry', Spec: '2 核' }],
    }),
  }, { agentId: 'ar-a', selected: { ReleaseId: 'first', VersionId: 'rev-a', VersionName: '标签 A', ReleaseState: 'success' } });
  for (let i = 0; i < 3; i++) { await view.settle(); await new Promise(resolve => setImmediate(resolve)); }
  for (const label of ['发布成功', 'operator-one', '标签 A', 'rev-a', '2 核', '查看目标版本的部署步骤']) assert.ok(view.contains(label), label);
  for (const label of ['本次发布失败。当前服务状态请查看「云端运行」。', '8753 ms']) assert.equal(view.contains(label), false, label);
});

test('Pod log search keeps line numbers and refuses results for another time range', async () => {
  const ranges = [];
  const view = mount(createAgentPodLogs, {
    async runtimeLogs(agentId, instance, signal, release, range) {
      assert.equal(release, undefined);
      ranges.push(range.endTime - range.startTime);
      return { agentId, instance, instances: [instance], lines: ['ready', 'Job complete', 'waiting'],
        range: ranges.at(-1) === 7 * 86400000 ? { ...range, endTime: range.endTime - 1 } : range };
    },
  }, { agentId: 'ar-a', initialInstance: 'pod-a' }, { renderChild: 'LogOutput' });
  await view.settle();
  view.button('暂停跟随').props.onClick();
  await view.settle();
  assert.equal(ranges[0], 86400000);
  const reads = ranges.length;
  view.elements().find(node => node.props.type === 'search').props.onChange({ target: { value: 'job' } });
  await view.settle();
  assert.deepEqual(view.elements().filter(node => node.type === 'li').map(node => [node.props['data-line'], ...node.children]),
    [[2, 'Job complete']]);
  assert.equal(ranges.length, reads);
  view.button('近7天').props.onClick();
  await view.settle();
  assert.equal(ranges.at(-1), 7 * 86400000);
  assert.ok(view.elements().some(node => node.props.role === 'alert'));
  assert.equal(view.contains('Job complete'), false);
});

test('release detail follows server progress, keeps failure evidence and opens the selected step log window', async () => {
  const started = '2026-12-08T10:00:00+08:00', ended = '2026-12-08T10:00:45+08:00';
  const delivery = {
    AgentId: 'ar-a', ReleaseId: 'pub-b', VersionId: 'rev-a', Status: 'failed', Actor: 'operator',
    StartedAt: started, FinishedAt: ended, DurationMs: 45000,
    Stages: [
      { Code: 'build', Title: '构建对象', Description: '打包代码为运行镜像', Status: 'succeeded',
        Progress: { Index: 1, Total: 1, Title: '构建' }, SubSteps: [{ Code: 'build', Title: '构建', Status: 'succeeded' }] },
      { Code: 'provision', Title: '准备资源', Description: '分配云端部署资源', Status: 'succeeded' },
      { Code: 'startup', Title: '启动服务', Status: 'failed', Progress: { Index: 1, Total: 3, Title: '初始化容器' },
        SubSteps: [{ Code: 'init_container', Title: '初始化容器', StartedAt: ended, FinishedAt: ended,
          Status: 'failed', Message: '代码包校验失败', ErrorCode: 'CODE_CHECKSUM_MISMATCH', Detail: 'code_checksum' },
        { Code: 'network_prepare', Title: '网络准备', Status: 'skipped' }, { Code: 'workload_start', Title: '工作负载启动', Status: 'skipped' }] },
      { Code: 'access', Title: '开通访问', Status: 'failed', SubSteps: [
        { Code: 'release', Title: '发布失败', Status: 'failed', Detail: { token: 'hidden-log-token' } }] },
    ],
  };
  const mountRelease = () => mount(deps => {
    const { ReleaseHistory } = createCloudReleaseViews(deps);
    return props => { const detail = ReleaseHistory(props); return detail.type(detail.props); };
  }, { cloudReleaseDetail: async () => delivery, runtimeLogs: () => assert.fail('must not read logs until requested') },
  { visible: false, agentId: 'ar-a', selected: { ReleaseId: 'pub-b', VersionId: 'rev-a' }, onLogs: () => assert.fail('should not open the current Pod') });
  const view = mountRelease();
  await view.settle(); await new Promise(resolve => setImmediate(resolve)); await view.settle();
  for (const label of ['发布流水线 · 本次已耗时：45s', '构建对象', '打包代码为运行镜像', '准备资源', '启动服务', '开通访问',
    '1/3 · 初始化容器', '代码包校验失败', 'CODE_CHECKSUM_MISMATCH', 'code_checksum', '已跳过']) assert.ok(view.contains(label), label);
  assert.equal(view.contains('1/1 · 构建'), false);
  const click = label => view.elements().find(row => row.props['aria-label'] === label).props.onClick();
  click('查看日志 · 初始化容器');
  await view.settle();
  const logs = view.elements().find(node => node.type?.name === 'AgentPodLogs');
  assert.equal(logs.props.agentId, 'ar-a');
  assert.deepEqual(logs.props.release, { stepCode: 'init_container', startTime: Date.parse(started), endTime: Date.parse(ended) });
  view.elements().find(node => node.type === 'dialog').props.onClose();
  click('开通访问 · 失败');
  await view.settle();
  assert.ok(view.contains('发布失败'));
  assert.doesNotMatch(JSON.stringify(view.elements()), /hidden-log-token/);
  view.button('查看日志').props.onClick();
  await view.settle();
  assert.deepEqual(view.elements().find(node => node.type?.name === 'AgentPodLogs').props.release,
    { stepCode: undefined, startTime: Date.parse(started), endTime: Date.parse(ended) });

  delivery.Status = 'publishing';
  delivery.Stages[2] = { Code: 'startup', Title: '启动服务', Status: 'running', Progress: { Index: 2, Total: 4, Title: '注入配置与环境变量' } };
  delivery.Stages[3] = { Code: 'access', Title: '开通访问', Status: 'pending' };
  const running = mountRelease();
  await running.settle(); await new Promise(resolve => setImmediate(resolve)); await running.settle();
  assert.ok(running.contains('2/4 · 注入配置与环境变量'));
  assert.equal(running.contains('代码包校验失败'), false);
  assert.equal(running.contains('查看目标版本的部署步骤'), false);
});

test('settled release details retain the main failure with or without child steps', async () => {
  for (const SubSteps of [[], [{ Title: '健康检查', Status: 'failed', Message: '实例未就绪' }]]) {
    const view = mount(deps => {
      const { ReleaseHistory } = createCloudReleaseViews(deps);
      return props => { const detail = ReleaseHistory(props); return detail.type(detail.props); };
    }, { cloudReleaseDetail: async () => ({ AgentId: 'ar-a', ReleaseId: 'pub-a', VersionId: 'v1', Status: 'failed',
      Stages: [{ Title: '部署服务', Status: 'failed', Message: '部署超时', ErrorCode: 'TIMEOUT',
        Detail: { token: 'private-fixture' }, SubSteps }] }) },
    { agentId: 'ar-a', selected: { ReleaseId: 'pub-a', VersionId: 'v1' } });
    await view.settle(); await new Promise(resolve => setImmediate(resolve)); await view.settle();
    assert.ok(view.contains('部署超时') && view.contains('TIMEOUT'));
    assert.equal(view.contains('实例未就绪'), Boolean(SubSteps.length));
    assert.doesNotMatch(JSON.stringify(view.elements()), /private-fixture/);
    view.elements().find(node => node.props['aria-expanded'] === true).props.onClick();
    await view.settle();
    assert.equal(view.contains('TIMEOUT'), false);
  }
});

test('release pipeline uses the returned stages and labels a version parent separately from release history', async () => {
  const calls = [];
  let opened = false;
  const view = mount(deps => {
    const { ReleaseHistory } = createCloudReleaseViews(deps);
    return props => { const detail = ReleaseHistory(props); return detail.type(detail.props); };
  }, {
    cloudReleaseDetail: async () => ({
      AgentId: 'ar-a', ReleaseId: 'pub_rev-2', VersionId: 'rev-2', Actor: 'other-activation', Status: 'failed',
      Deploy: { Status: 'failed', Steps: [{ Code: 'legacy-step' }] },
      Stages: [{ Title: '启动服务', Status: 'failed', Progress: { Index: 1, Total: 1, Title: '初始化' },
        SubSteps: [{ Code: 'init_container', Title: '初始化', Status: 'failed' }] }],
    }),
    listCloudAgentVersions: async (id, page) => {
      calls.push([id, page]);
      return { Page: page, PageSize: 1, TotalCount: 2, Versions: [page === 1 ? { VersionId: 'rev-3' }
        : { VersionId: 'rev-2', ParentVersionId: 'rev-1', Spec: '2 核' }] };
    },
  }, { agentId: 'ar-a', selected: { ReleaseId: 'pub-a', VersionId: 'rev-2' }, onLogs: () => { opened = true; } });
  for (let i = 0; i < 3; i++) { await view.settle(); await new Promise(resolve => setImmediate(resolve)); }
  assert.deepEqual(calls, [['ar-a', 1], ['ar-a', 2]]);
  for (const label of ['启动服务', '1/1 · 初始化', '2 核']) assert.ok(view.contains(label), label);
  assert.equal(view.contains('INIT_CONTAINER_FAILED'), false);
  assert.equal(view.contains('legacy-step'), false);
  view.button('查看当前运行日志').props.onClick();
  assert.equal(opened, true);
  assert.equal(view.contains('other-activation'), false);
  assert.equal(view.contains('服务中断，请重试或人工恢复。'), false);
  view.button('与前序版本对比').props.onClick();
  await view.settle();
  const diff = view.elements().find(node => node.type?.name === 'VersionDiff');
  assert.deepEqual([diff.props.from, diff.props.to], ['rev-1', 'rev-2']);
});

test('global evaluation polling keeps the page and a late detail read cannot reopen a closed run', async () => {
  let poll, resolveDetail;
  const pending = new Promise(resolve => { resolveDetail = resolve; });
  const runs = Array.from({ length: 15 }, (_, index) => ({ id: 'evaluation-' + index, agentId: 'local', status: index ? 'partial' : 'running' }));
  const view = mount(options => createEvaluationPage({ ...options, ui: { ...options.ui, OperationalPager: 'pager',
    OperationalTable: 'table', inputStyle: () => ({}), buttonStyle: () => ({}), operationalStatus: String } }), {
    evaluationTargets: async () => [], evaluationSets: async () => [], evaluationRuns: async () => runs,
    evaluationRun: () => pending,
  }, {}, { window: { setInterval(callback) { poll = callback; return 1; }, clearInterval() {} }, document: { hidden: false } });
  const find = type => view.elements().find(node => node.type === type);
  await view.settle();
  find('pager').props.onChange(1); await view.settle();
  await poll(); await view.settle();
  assert.equal(find('pager').props.page, 1);
  const row = find('table').props.rows[0];
  find('table').props.onRowClick(row); await view.settle();
  find('dialog').props.onClose(); await view.settle();
  resolveDetail(row); await view.settle();
  assert.equal(find('dialog'), undefined);
  const status = view.elements().find(node => node.props['aria-label'] === '评测状态筛选');
  status.props.onChange({ target: { value: 'attention' } }); await view.settle();
  assert.equal(find('table').props.rows.length, 12);
  assert.equal(find('pager').props.total, 14);
});

test('missing delivery APIs show only version summaries and never downgrade access failures', async () => {
  const summaries = [{ VersionId: 'v1', Summary: 'old', ReleaseId: 'release-1' },
    { VersionId: 'v2', Summary: 'new', ReleaseId: 'release-2' }];
  let reads = 0, code = 'CLOUD_ACCESS_DENIED';
  const unavailable = async () => { throw Object.assign(Error('hidden'), { code }); };
  const host = {
    cloudReleaseHistory: unavailable, cloudVersionDiff: unavailable, cloudReleaseDetail: unavailable,
    listCloudAgentVersions: async (id, page, signal, size) => {
      assert.equal(id, 'ar-a'); assert.equal(size, 10); assert.equal(signal.aborted, false);
      reads++;
      return { Page: page, PageSize: size, TotalCount: 2, Versions: summaries };
    },
  };
  const settle = async view => { await view.settle(); await new Promise(resolve => setImmediate(resolve)); await view.settle(); };
  const history = mount(deps => createCloudReleaseViews(deps).ReleaseHistory, host, { agentId: 'ar-a' });
  await settle(history);
  assert.ok(history.button('重试')); assert.equal(reads, 0);
  code = 'SERVER_ACTION_NOT_REGISTERED';
  history.button('重试').props.onClick();
  await settle(history);
  assert.equal(reads, 1);
  assert.ok(history.contains('release-2'));
  assert.ok(!history.contains('发布成功'));
  const diff = mount(deps => createCloudReleaseViews(deps).VersionDiff, host,
    { agentId: 'ar-a', from: 'v1', to: 'v2', versions: summaries });
  await settle(diff);
  assert.ok(diff.contains('old') && diff.contains('new'));
  assert.ok(!diff.contains('所选版本没有配置差异'));
  const detail = mount(deps => {
    const { ReleaseHistory } = createCloudReleaseViews(deps);
    return props => { const page = ReleaseHistory(props); return page.type(page.props); };
  }, host, { agentId: 'ar-a', selected: summaries[1] });
  await settle(detail);
  assert.ok(detail.contains('new'));
  assert.ok(!detail.contains('暂无阶段记录'));
});

test('a stale imported draft offers regeneration after the cloud declaration changed', async () => {
  const message = '原云端实例已换版或运行时不匹配，请核对当前版本后重新生成草稿。';
  let regenerated = 0;
  const view = mount(options => createAgentPublication(options).PublishConfirm, {
    async preparePublication() {
      throw Object.assign(new Error(message), { code: 'PUBLICATION_PREVIEW_CHANGED' });
    },
  }, { agentId: 'ar-local-0123456789abcdef', agentName: '助手', revision: 2, targets: [], initialTarget: null,
    sourceCloudAgentId: 'ar-cloud-1', onRegenerateDraft() { regenerated++; } });
  for (let i = 0; i < 4; i++) await view.settle();
  assert.ok(view.contains(message));
  const button = view.button('重新生成草稿');
  assert.ok(button);
  button.props.onClick();
  assert.equal(regenerated, 1);
});

test('first publication shows only location, resources and consent even with bound tools', async () => {
  const view = mount(options => createAgentPublication(options).PublishConfirm, {
    async preparePublication(request) {
      return { ...request, previewId: 'test', releaseId: 'runtime-v1', environment: 'pre-online', region: 'cn-beijing-6',
        resources: { cpu: 2, memoryGiB: 4, replicas: 1, storageGiB: 20 },
        comparison: { candidate: { revision: 2, model: 'deepseek-v4.1-flash', bindings: { tools: ['search'] } } } };
    },
  }, { agentId: 'agent', agentName: '助手', revision: 2, targets: [], initialTarget: null }, { renderChild: 'PublicationComparison' });
  await view.settle();
  assert.equal(view.elements().find(node => node.type === 'dialog').props.title, '服务发布确认：助手');
  for (const text of ['部署位置', '预发环境 · cn-beijing-6', '实例资源', '2 核 · 4 GiB · 1 副本 · 20 GiB 云盘']) {
    assert.ok(view.contains(text), text);
  }
  for (const text of ['运行时版本', 'runtime-v1', 'deepseek-v4.1-flash', 'search', '当前云端', '执行权限']) {
    assert.equal(view.contains(text), false, text);
  }
  assert.equal(view.button('确认发布').props.disabled, true);
  view.elements().find(node => node.props.type === 'checkbox').props.onChange({ target: { checked: true } });
  await view.settle();
  assert.equal(view.button('确认发布').props.disabled, false);
});

test('existing deployments retain both comparison columns even without a running snapshot', async () => {
  for (const running of [null, { revision: 1, model: 'old' }]) {
    const review = mount(options => createAgentPublication(options).PublishConfirm, {
      async preparePublication(request) {
        return { ...request, previewId: 'test', comparison: { running, candidate: { revision: 2, model: 'new' } } };
      },
    }, { agentId: 'agent', agentName: '助手', revision: 2, targets: [], initialTarget: 'deployment' }, { renderChild: 'PublicationComparison' });
    await review.settle();
    assert.ok(review.contains('原地全量更新'));
    assert.ok(review.contains('当前云端'));
    assert.ok(review.contains('待发布'));
    assert.ok(review.contains('new'));
    assert.ok(review.contains(running ? 'old' : '待核对'));
    assert.equal(review.contains('尚未部署'), false);
    if (running) assert.ok(review.elements().some(node => node.props['data-changed']));
  }
});
