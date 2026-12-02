import assert from 'node:assert/strict';
import test from 'node:test';
import { createCloudDraftRestore } from '../src/client/pages/cloud-draft-restore.mjs';
import { createCloudReleaseComparison } from '../src/client/pages/cloud-release-comparison.mjs';
import { createCloudReleaseHistory } from '../src/client/pages/cloud-release-history.mjs';
import { createCloudSessionTurns } from '../src/client/pages/cloud-session-turns.mjs';
import { createDeploymentVerificationPanel } from '../src/client/pages/deployment-verification.mjs';
import { createCloudObservability } from '../src/host/services/cloud-observability.mjs';

function mount(create, hostRemote, props, options = {}) {
  let cursor, dirty = true, tree;
  const slots = [], effects = [];
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity).filter(child => child != null && child !== false) }),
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
    setProps(next) { props = next; dirty = true; },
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

test('cloud-only Agent verification history reads the exact Agent and never offers a write', async () => {
  const cloudAgentId = 'ar-selected';
  const row = { id: 'verification', cloudAgentId, source: 'cloud', status: 'passed', current: true,
    versionId: 'platform-v2', createdAt: '2026-12-02T02:10:38.731Z', runId: 'verified-run' };
  const reads = [];
  const view = mount(createDeploymentVerificationPanel, {
    cloudDeploymentVerifications: async id => {
      reads.push(id);
      return { cloudAvailable: true, items: [row, { ...row, id: 'other', cloudAgentId: 'ar-other', runId: 'other-run' }] };
    },
  }, { cloudAgentId });
  await view.settle();
  await view.button('业务验证').props.onClick(); await view.settle();
  assert.deepEqual(reads, [cloudAgentId]);
  assert.equal(view.contains('verified-run'), true);
  assert.equal(view.contains('other-run'), false);
  assert.equal(view.button('开始一次验证'), undefined);
  assert.equal(view.elements().some(node => node.type === 'form'), false);
});

test('unavailable cloud verification still shows local history and requires a refresh before submitting', async () => {
  const record = { id: 'dep-selected', cloudAgentId: 'ar-selected', buildId: 'build-selected', versionId: 'local-v2' };
  const view = mount(createDeploymentVerificationPanel, {
    deploymentVerifications: async () => ({ cloudUnavailable: true, items: [{
      id: 'verify-local', deploymentId: record.id, cloudAgentId: record.cloudAgentId, status: 'passed', runId: 'local-run',
    }] }),
    verifyDeployment: () => { throw Error('must not submit'); },
  }, { record });
  await view.settle();
  await view.button('业务验证').props.onClick(); await view.settle();
  for (const field of view.elements().filter(node => node.type === 'textarea')) field.props.onChange({ target: { value: '测试' } });
  await view.settle();
  assert.equal(view.contains('local-run'), true);
  assert.equal(view.contains('暂无法读取云端验证记录，请刷新后重试。'), true);
  assert.equal(view.button('开始一次验证').props.disabled, true);
});

function releaseFixture() {
  const record = { id: 'dep-candidate', cloudAgentId: 'ar-candidate', formalReleaseLogicalAgentId: 'ar-logical',
    buildId: 'build-candidate', versionId: 'local-v2', environment: 'isolated', region: 'cn-beijing-6', state: 'READY' };
  const item = { id: 'verification-exact', deploymentId: record.id, cloudAgentId: record.cloudAgentId, buildId: record.buildId,
    deploymentVersion: record.versionId, versionId: 'platform-v2', manifestSha256: '1'.repeat(64), environment: record.environment,
    status: 'passed', source: 'cloud', current: true, runId: 'verified-run' };
  const intent = { deploymentId: record.id, logicalAgentId: record.formalReleaseLogicalAgentId, verificationId: item.id };
  const ready = { state: 'ready', ...intent, candidateAgentId: record.cloudAgentId, buildId: item.buildId, versionId: item.versionId,
    manifestSha256: item.manifestSha256, environment: item.environment, expectedGeneration: 3, generation: 4, weight: 100, proof: 'review-proof' };
  const { proof, ...metadata } = ready;
  const pending = { ...metadata, state: 'pending', releaseId: 'rel-4' };
  return { record, item, ready, pending, intent, applied: { ...pending, state: 'applied' } };
}

async function availableReleaseHistory(agentId) {
  return { agentId, routeSubmissionEnabled: true };
}

test('formal release shows exact evidence and waits for an observed publish result', async () => {
  const { record, item, ready, pending, intent, applied } = releaseFixture();
  const reads = [], writes = [], shown = [];
  let finishSubmit;
  const response = new Promise(resolve => { finishSubmit = resolve; });
  const view = mount(createDeploymentVerificationPanel, {
    cloudReleaseHistory: availableReleaseHistory,
    deploymentVerifications: async () => ({ cloudAvailable: true, items: [
      { ...item, id: 'local-run', source: undefined }, { ...item, id: 'old-run', buildId: 'old-build' }, item,
    ] }),
    previewDeploymentRelease: async payload => { reads.push(payload); return reads.length === 1 ? ready : applied; },
    submitDeploymentRelease: payload => { writes.push(payload); return response; },
  }, { record, releaseSubmissionEnabled: true, onViewRelease: (...args) => shown.push(args) });
  await view.settle();
  assert.equal(reads.length, 0);
  await view.button('业务验证').props.onClick(); await view.settle();
  assert.equal(reads.length, 0);
  assert.equal(view.button('确认发布'), undefined);
  await view.button('核对发布').props.onClick(); await view.settle();
  assert.deepEqual(reads, [intent]);
  assert.deepEqual(writes, []);
  for (const label of ['ar-logical', 'ar-candidate', 'platform-v2', 'build-candidate', 'isolated', '100%（全量发布）']) {
    assert.ok(view.contains(label), label);
  }
  assert.equal(view.contains(ready.proof), false);
  assert.equal(view.button('确认发布').props.disabled, true);
  await view.button('确认发布').props.onClick();
  assert.deepEqual(writes, []);
  view.elements().find(node => node.props.type === 'checkbox').props.onChange({ target: { checked: true } });
  await view.settle();
  const confirm = view.button('确认发布').props.onClick;
  const submitting = confirm();
  await confirm();
  await view.settle();
  assert.deepEqual(writes, [{ ...intent, proof: ready.proof }]);
  assert.equal(view.button('关闭').props.disabled, true);
  finishSubmit(pending); await submitting; await view.settle();
  assert.ok(view.contains('发布已提交，正在等待云端确认切流。'));
  assert.equal(view.contains('发布已生效，候选版本承接 100% 流量。'), false);
  assert.ok(view.contains(pending.releaseId));
  view.button('查看云端发布记录').props.onClick();
  assert.deepEqual(shown, [[record, pending]]);
  await confirm();
  assert.equal(writes.length, 1);
  await view.button('刷新发布状态').props.onClick(); await view.settle();
  assert.deepEqual(reads, [intent, intent]);
  assert.ok(view.contains('发布已生效，候选版本承接 100% 流量。'));
  assert.equal(writes.length, 1);
});

test('formal release remains unavailable without a capable endpoint and exact cloud evidence', async () => {
  const { record, item, ready } = releaseFixture();
  const oldClient = { deploymentVerifications: async () => ({ cloudAvailable: true, items: [item] }) };
  const newClient = { ...oldClient, cloudReleaseHistory: availableReleaseHistory, previewDeploymentRelease: async () => ready,
    submitDeploymentRelease: () => { throw new Error('must not submit'); } };
  const unavailable = [
    [oldClient, { record, releaseSubmissionEnabled: true }],
    [newClient, { record }],
    [{ ...newClient, cloudReleaseHistory: async agentId => ({ agentId, routeSubmissionEnabled: false }) },
      { record, releaseSubmissionEnabled: true }],
    [{ ...newClient, deploymentVerifications: async () => ({ cloudAvailable: true, items: [
      { ...item, id: 'old-build', buildId: 'previous-build' },
      { ...item, id: 'old-platform', deploymentVersion: 'local-v1' },
      { ...item, id: 'local', source: undefined },
      { ...item, id: 'stale', current: false },
      { ...item, id: 'failed', status: 'failed' },
    ] }) }, { record, releaseSubmissionEnabled: true }],
  ];
  for (const [client, props] of unavailable) {
    const view = mount(createDeploymentVerificationPanel, client, props);
    await view.settle();
    await view.button('业务验证').props.onClick(); await view.settle();
    assert.equal(view.button('核对发布'), undefined);
    assert.equal(view.button('确认发布'), undefined);
  }
});

test('a first release can recheck unavailable capability without changing deployments', async () => {
  const { record: candidate, item, ready, intent } = releaseFixture();
  const record = { ...candidate, formalReleaseLogicalAgentId: undefined };
  const firstIntent = { ...intent, logicalAgentId: record.cloudAgentId };
  const historyReads = [], previews = [];
  const props = { record, logicalAgentId: record.cloudAgentId, releaseSubmissionEnabled: true };
  const view = mount(createDeploymentVerificationPanel, {
    deploymentVerifications: async id => {
      assert.equal(id, record.id);
      return { cloudAvailable: true, items: [item] };
    },
    cloudReleaseHistory: async id => {
      historyReads.push(id);
      if (historyReads.length === 1) throw Error('temporary failure');
      if (historyReads.length === 2) return availableReleaseHistory('ar-unrelated');
      return availableReleaseHistory(id);
    },
    previewDeploymentRelease: async payload => {
      previews.push(payload);
      return { ...ready, ...firstIntent, expectedGeneration: 0, generation: 1 };
    },
    submitDeploymentRelease: () => { throw Error('must preview before offering a write'); },
  }, props);
  await view.settle();
  assert.deepEqual(historyReads, []);
  await view.button('业务验证').props.onClick(); await view.settle();
  assert.equal(view.contains(item.runId), true);
  assert.equal(view.contains('暂无法核对发布能力，请刷新记录后重试。'), true);
  assert.equal(view.button('核对发布'), undefined);
  view.setProps({ ...props, record: { ...record } });
  await view.settle();
  assert.deepEqual(historyReads, [record.cloudAgentId]);
  await view.button('刷新记录').props.onClick(); await view.settle();
  assert.equal(view.button('核对发布'), undefined);
  await view.button('刷新记录').props.onClick(); await view.settle();
  assert.equal(view.contains('暂无法核对发布能力，请刷新记录后重试。'), false);
  assert.deepEqual(historyReads, Array(3).fill(record.cloudAgentId));
  assert.deepEqual(previews, []);
  await view.button('核对发布').props.onClick(); await view.settle();
  assert.deepEqual(previews, [firstIntent]);
  assert.equal(view.button('确认发布').props.disabled, false);
});

test('ambiguous submission and stale previews require a fresh scoped read', async () => {
  const { record, item, ready, pending } = releaseFixture();
  let readCount = 0, writes = 0;
  const view = mount(createDeploymentVerificationPanel, {
    cloudReleaseHistory: availableReleaseHistory,
    deploymentVerifications: async () => ({ cloudAvailable: true, items: [item] }),
    previewDeploymentRelease: async () => {
      readCount++;
      if (readCount === 1) return { ...ready, versionId: 'different-version' };
      if (readCount === 2) return { ...ready, expectedGeneration: 0, generation: 1 };
      return pending;
    },
    submitDeploymentRelease: async () => {
      writes++;
      throw Object.assign(new Error('云端发布结果待核对'), { code: 'STUDIO_RELEASE_UNCONFIRMED' });
    },
  }, { record, releaseSubmissionEnabled: true });
  await view.settle();
  await view.button('业务验证').props.onClick(); await view.settle();
  await view.button('核对发布').props.onClick(); await view.settle();
  assert.equal(view.button('确认发布'), undefined);
  await view.button('重新核对发布').props.onClick(); await view.settle();
  const confirm = view.button('确认发布').props.onClick;
  await confirm(); await view.settle();
  assert.equal(writes, 1);
  assert.equal(view.button('确认发布'), undefined);
  assert.ok(view.contains('云端发布结果待核对'));
  await confirm();
  assert.equal(writes, 1);
  await view.button('重新核对发布').props.onClick(); await view.settle();
  assert.equal(writes, 1);
  assert.ok(view.contains('发布已提交，正在等待云端确认切流。'));
});

test('confirmed failure exposes a retry preview and never resubmits on refresh', async () => {
  const { record, item, ready, pending, intent } = releaseFixture();
  const failed = { ...pending, state: 'failed', failedAt: '2026-12-02T02:00:00Z', failureCode: 'RELEASE_ROUTE_FENCED' };
  const retry = { ...ready, generation: 5, retryAfterReleaseId: failed.releaseId };
  const reads = [], writes = [];
  const view = mount(createDeploymentVerificationPanel, {
    cloudReleaseHistory: availableReleaseHistory,
    deploymentVerifications: async () => ({ cloudAvailable: true, items: [item] }),
    previewDeploymentRelease: async payload => {
      reads.push(payload);
      return payload.retryAfterReleaseId ? retry : failed;
    },
    submitDeploymentRelease: async payload => {
      writes.push(payload);
      return { ...pending, generation: 5, releaseId: 'rel-5', retryAfterReleaseId: failed.releaseId };
    },
  }, { record, releaseSubmissionEnabled: true });
  await view.settle();
  await view.button('业务验证').props.onClick(); await view.settle();
  await view.button('核对发布').props.onClick(); await view.settle();
  assert.ok(view.contains('云端已确认这次切流失败，线上流量保持原分配。'));
  assert.equal(view.button('确认发布'), undefined);
  await view.button('核对重试发布').props.onClick(); await view.settle();
  assert.deepEqual(reads, [intent, { ...intent, retryAfterReleaseId: failed.releaseId }]);
  assert.deepEqual(writes, []);
  assert.equal(view.button('确认发布').props.disabled, true);
  view.elements().find(node => node.props.type === 'checkbox').props.onChange({ target: { checked: true } });
  await view.settle();
  await view.button('确认发布').props.onClick(); await view.settle();
  assert.deepEqual(writes, [{ ...intent, retryAfterReleaseId: failed.releaseId, proof: retry.proof }]);
  assert.ok(view.contains('发布已提交，正在等待云端确认切流。'));
});

test('release history offers rollback only for a historical full applied version in an enabled environment', async () => {
  const agentId = 'ar-logical';
  const historical = { id: 'rel-old', buildId: 'build-old', generation: 1, status: 'applied',
    candidate: { versionId: 'old', manifestSha256: '3'.repeat(64) }, targets: [{ agentId: 'ar-old', versionId: 'old', weight: 100 }] };
  const effective = { ...historical, id: 'rel-active', generation: 3, buildId: 'build-active' };
  const canary = { ...historical, id: 'rel-canary', generation: 2, targets: [...historical.targets.slice(0, 1).map(row => ({ ...row, weight: 90 })),
    { agentId: 'ar-candidate', versionId: 'canary', weight: 10 }] };
  const history = { effectiveReleaseId: effective.id, generation: effective.generation, routeSubmissionEnabled: true,
    releases: [effective, canary, historical, { ...historical, generation: 4, id: 'rel-failed', status: 'failed' }] };
  const selected = [];
  const props = { cloudAgentId: agentId, prepareRollback: row => selected.push(row) };
  const view = mount(createCloudReleaseHistory, { cloudReleaseHistory: async () => history }, props);
  await view.settle();
  assert.equal(view.elements().filter(node => node.type === 'button' && node.children.includes('准备回滚到此版本')).length, 1);
  view.button('准备回滚到此版本').props.onClick();
  assert.deepEqual(selected, [historical]);
  history.releases = [{ ...effective, buildId: historical.buildId }, canary, historical];
  view.setProps({ ...props, refreshToken: 'same-effective-build' }); await view.settle();
  assert.equal(view.button('准备回滚到此版本'), undefined);
  history.releases = [effective, canary, historical];
  history.pendingReleaseId = 'rel-pending';
  view.setProps({ ...props, refreshToken: 'follow-up' }); await view.settle();
  assert.equal(view.button('准备回滚到此版本'), undefined);
});

const comparisonProps = { cloudAgentId: 'ar-logical', releaseId: 'rel-next', generation: 3, versionId: 'version-next' };
const comparisonBefore = { releaseId: 'rel-recorded-base', generation: 1, versionId: 'version-recorded-base', buildId: 'build-before', revision: 4 };
const comparisonAfter = { releaseId: 'rel-next', generation: 3, versionId: 'version-next', buildId: 'build-after', revision: 7 };
const comparisonResult = { releaseId: comparisonProps.releaseId, generation: comparisonProps.generation,
  before: comparisonBefore, after: comparisonAfter, changes: [] };

test('release history exposes comparison per expanded row only when both Server and Host support it', async () => {
  const row = { id: comparisonProps.releaseId, generation: comparisonProps.generation, status: 'applied',
    candidate: { versionId: comparisonProps.versionId }, targets: [] };
  const second = { ...row, id: comparisonBefore.releaseId, generation: comparisonBefore.generation,
    candidate: { versionId: comparisonBefore.versionId } };
  const history = { generation: row.generation, effectiveReleaseId: row.id, releases: [row, second] };
  const reads = [];
  const view = mount(createCloudReleaseHistory, { cloudReleaseHistory: async () => history,
    cloudReleaseComparison: async id => reads.push(id) }, { cloudAgentId: comparisonProps.cloudAgentId });
  const cards = () => view.elements().filter(node => node.type === 'details');
  const compareComponents = () => view.elements().filter(node => node.type?.name === 'CloudReleaseComparison');
  await view.settle();
  assert.equal(cards()[0].props.onToggle, undefined);
  assert.deepEqual(compareComponents(), []);
  history.comparisonSupported = true;
  view.setProps({ cloudAgentId: comparisonProps.cloudAgentId, refreshToken: 'enabled' });
  await view.settle();
  assert.deepEqual(compareComponents(), []);
  const expand = async (index, open) => {
    const target = { open };
    cards()[index].props.onToggle({ target, currentTarget: target });
    await view.settle();
  };
  await expand(1, true);
  assert.deepEqual(compareComponents().map(node => node.props.releaseId), [second.id]);
  await expand(0, true);
  assert.deepEqual(compareComponents().map(node => node.props.releaseId), [row.id, second.id]);
  await expand(1, false);
  assert.deepEqual(compareComponents().map(node => node.props.releaseId), [row.id]);
  assert.deepEqual(reads, []);
});

test('comparison reads on click and shows the recorded baseline and grouped before/after values', async () => {
  const reads = [];
  const changes = [
    { group: '基本信息', label: '名称', before: '之前名称', after: '本次名称' },
    { group: '实例规格', label: 'CPU', before: '1 核', after: '2 核' },
    { group: '基本信息', label: '描述', before: null, after: '新增说明' },
  ];
  const view = mount(createCloudReleaseComparison, { cloudReleaseComparison: async (agentId, releaseId, signal) => {
    reads.push({ agentId, releaseId, signal });
    return { ...comparisonResult, changes, deploymentDetailsIncomplete: true };
  } }, comparisonProps);
  await view.settle();
  assert.deepEqual(reads, []);
  assert.equal(view.button('变更对比').props['aria-expanded'], false);
  view.button('变更对比').props.onClick();
  await view.settle();
  assert.deepEqual(reads.map(({ agentId, releaseId }) => [agentId, releaseId]), [[comparisonProps.cloudAgentId, comparisonProps.releaseId]]);
  assert.equal(view.button('收起变更对比').props['aria-expanded'], true);
  assert.deepEqual(view.elements().filter(node => node.type === 'h4').map(node => node.children[0]), ['基本信息', '实例规格']);
  assert.deepEqual(view.elements().filter(node => node.type === 'dt').map(node => node.children[0]), ['发布前', '本次']);
  for (const label of ['r4', 'r7', '之前名称', '本次名称', '1 核', '2 核', '—', '新增说明', '部分历史版本缺少已核对的实例规格。']) {
    assert.ok(view.contains(label), label);
  }
  view.button('收起变更对比').props.onClick();
  await view.settle();
  assert.equal(reads[0].signal.aborted, true);
  assert.equal(view.contains('之前名称'), false);
});

test('comparison distinguishes first release, missing definitions and no change', async () => {
  const scenarios = [
    [{ ...comparisonResult, before: null, changes: null }, ['无线上版本', 'r7', '发布前尚无生效版本可供对比。']],
    [{ ...comparisonResult, before: { ...comparisonBefore, revision: null }, after: { ...comparisonAfter, revision: null }, changes: null },
      [comparisonBefore.versionId, comparisonAfter.versionId, '发布前或本次缺少冻结的 Agent 定义，无法比较。']],
    [comparisonResult, ['r4', 'r7', '已记录的可对比配置一致。']],
  ];
  for (const [response, expected] of scenarios) {
    const view = mount(createCloudReleaseComparison, { cloudReleaseComparison: async () => response }, comparisonProps);
    await view.settle();
    view.button('变更对比').props.onClick();
    await view.settle();
    assert.ok(expected.every(text => view.contains(text)));
    assert.deepEqual(view.elements().filter(node => node.type === 'table'), []);
  }
});

test('comparison errors can retry and stale scoped reads cannot show another release', async () => {
  const pending = [];
  const view = mount(createCloudReleaseComparison, { cloudReleaseComparison: (agentId, releaseId, signal) => new Promise((resolve, reject) => {
    pending.push({ agentId, releaseId, signal, resolve, reject });
  }) }, comparisonProps);
  await view.settle();
  view.button('变更对比').props.onClick();
  await view.settle();
  assert.ok(view.contains('正在读取发布变更…'));
  pending[0].reject(new Error('credential details must stay private'));
  await view.settle();
  assert.ok(view.contains('暂时无法读取变更对比。'));
  assert.equal(view.contains('credential details must stay private'), false);
  view.button('重试').props.onClick();
  await view.settle();
  assert.equal(pending.length, 2);
  view.setProps({ ...comparisonProps, cloudAgentId: 'ar-another' });
  await view.settle();
  assert.equal(pending[1].signal.aborted, true);
  pending[1].resolve(comparisonResult);
  await view.settle();
  assert.equal(view.contains('r4'), false);
  assert.equal(pending.length, 2);
  view.button('变更对比').props.onClick();
  await view.settle();
  pending[2].resolve({ ...comparisonResult, after: { ...comparisonAfter, versionId: 'wrong-version' } });
  await view.settle();
  assert.ok(view.contains('暂时无法读取变更对比。'));
  assert.equal(view.contains('wrong-version'), false);
});

test('a verified rollback candidate can be explicitly confirmed during a promotion pause', async () => {
  const { record: candidate, item, ready, pending, intent } = releaseFixture();
  const rollbackToReleaseId = 'rel-historical';
  const record = { ...candidate, rollbackToReleaseId };
  const reads = [], writes = [];
  let response = { ...ready, rollbackToReleaseId: 'unexpected-history' };
  const view = mount(createDeploymentVerificationPanel, {
    cloudReleaseHistory: async agentId => ({ agentId, routeSubmissionEnabled: true, promotionPaused: true }),
    deploymentVerifications: async () => ({ cloudAvailable: true, items: [item] }),
    previewDeploymentRelease: async request => { reads.push(request); return response; },
    submitDeploymentRelease: async request => { writes.push(request); return { ...pending, rollbackToReleaseId }; },
  }, { record, releaseSubmissionEnabled: true });
  await view.settle();
  await view.button('业务验证').props.onClick(); await view.settle();
  assert.equal(view.button('核对发布'), undefined);
  await view.button('核对回滚').props.onClick(); await view.settle();
  assert.equal(view.button('确认回滚'), undefined);
  assert.deepEqual(writes, []);
  response = { ...ready, rollbackToReleaseId };
  await view.button('重新核对回滚').props.onClick(); await view.settle();
  assert.ok(view.contains(rollbackToReleaseId));
  assert.equal(view.button('确认回滚').props.disabled, true);
  assert.deepEqual(writes, []);
  view.elements().find(node => node.props.type === 'checkbox').props.onChange({ target: { checked: true } });
  await view.settle();
  await view.button('确认回滚').props.onClick(); await view.settle();
  assert.deepEqual(reads, Array(2).fill({ ...intent, rollbackToReleaseId }));
  assert.deepEqual(writes, [{ ...intent, rollbackToReleaseId, proof: ready.proof }]);
  assert.ok(view.contains('回滚已提交，正在等待云端确认切流。'));
});

test('switching the deployment aborts a release preview and clears stale controls', async () => {
  const { record, item, ready } = releaseFixture();
  let finishPreview, signal;
  const response = new Promise(resolve => { finishPreview = resolve; });
  const view = mount(createDeploymentVerificationPanel, {
    cloudReleaseHistory: availableReleaseHistory,
    deploymentVerifications: async () => ({ cloudAvailable: true, items: [item] }),
    previewDeploymentRelease: (_, provided) => { signal = provided; return response; },
    submitDeploymentRelease: () => { throw new Error('must not submit'); },
  }, { record, releaseSubmissionEnabled: true });
  await view.settle();
  await view.button('业务验证').props.onClick(); await view.settle();
  const inspecting = view.button('核对发布').props.onClick();
  await view.settle();
  view.setProps({ record: { ...record, id: 'another-deployment' }, releaseSubmissionEnabled: true });
  await view.settle();
  assert.equal(signal.aborted, true);
  finishPreview(ready); await inspecting; await view.settle();
  assert.equal(view.button('确认发布'), undefined);
  assert.equal(view.contains(ready.versionId), false);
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
  assert.deepEqual(tableCells(), ['Turn ID', 'Session ID', '状态', 'Turn 更新时间', '操作']);
  assert.ok(view.contains('每页最多读取 20 个会话，展示云端目录返回的最近 Turn。搜索和筛选仅作用于本页。'));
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

test('released draft restore is discoverable only with a scoped release and confirms that exact generation', async () => {
  const cloudAgentId = 'ar-cloud-123', localAgentId = 'ar-local-0123456789abcdef';
  const release = { cloudAgentId, type: 'release', releaseId: 'release-42', releaseGeneration: 7,
    localAgentId, buildId: 'build-frozen', cloudVersionId: 'platform-v2', environment: 'pre-online', proof: 'release-proof' };
  const discovered = Promise.withResolvers(), reads = [], writes = [], landed = [];
  const view = mount(createCloudDraftRestore, {
    previewReleaseDraftRestore: async id => {
      reads.push(id);
      return reads.length === 1 ? discovered.promise : release;
    },
    restoreReleaseDraft: async (id, proof) => {
      writes.push([id, proof]);
      return { ...release, revision: 3 };
    },
  }, { cloudAgentId, sourceType: 'release', onRestored: value => landed.push(value) });
  await view.settle();
  assert.deepEqual(reads, [cloudAgentId]);
  assert.equal(view.button('从已发布版本恢复'), undefined);
  discovered.resolve(release);
  await discovered.promise; await view.settle();
  await view.button('从已发布版本恢复').props.onClick(); await view.settle();
  assert.deepEqual(reads, [cloudAgentId, cloudAgentId]);
  assert.equal(view.contains('当前生效发布'), true);
  assert.equal(view.contains('第 7 代'), true);
  assert.deepEqual(writes, []);
  await view.button('恢复到当前工作区').props.onClick();
  assert.deepEqual(writes, [[cloudAgentId, 'release-proof']]);
  assert.equal(landed[0].localAgentId, localAgentId);

  const unmatched = mount(createCloudDraftRestore, {
    previewReleaseDraftRestore: async () => ({ ...release, cloudAgentId: 'ar-other' }),
  }, { cloudAgentId, sourceType: 'release', onRestored: () => assert.fail('wrong scope') });
  await unmatched.settle();
  assert.equal(unmatched.button('从已发布版本恢复'), undefined);
});

test('a linked deployment is offered for restore only when the Release Actions are unregistered', async () => {
  const cloudAgentId = 'ar-cloud-123', deploymentId = 'dep_0123';
  for (const code of ['AGENT_RESTORE_SOURCE_UNAVAILABLE', 'AGENT_RESTORE_RELEASE_NOT_APPLIED', 'AGENT_RESTORE_RELEASE_UNSUPPORTED']) {
    const reads = [];
    const view = mount(createCloudDraftRestore, {
      previewReleaseDraftRestore: async () => { throw Object.assign(new Error('release preview failed'), { code }); },
      previewCloudDraftRestore: async (agent, deployment) => {
        reads.push([agent, deployment]);
        return { cloudAgentId, deploymentId, localAgentId: 'ar-local-0123456789abcdef', proof: 'legacy-proof' };
      },
    }, { cloudAgentId, deploymentId, sourceType: 'release', onRestored: () => assert.fail('preview must not restore') });
    await view.settle();
    assert.deepEqual(reads, []);
    if (code === 'AGENT_RESTORE_RELEASE_UNSUPPORTED') {
      await view.button('从云端恢复').props.onClick();
      await view.settle();
      assert.deepEqual(reads, [[cloudAgentId, deploymentId]]);
      assert.ok(view.contains('当前已验证部署'));
    } else {
      assert.equal(view.button('从云端恢复'), undefined);
      if (code === 'AGENT_RESTORE_RELEASE_NOT_APPLIED') {
        assert.ok(view.button('从已发布版本恢复').props.disabled);
        assert.ok(view.contains('当前 Agent 暂无可恢复的线上版本。'));
      }
    }
  }
});
