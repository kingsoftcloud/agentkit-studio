import { createFormKit } from '../components/form-kit.mjs';
import { createLogOutput } from '../components/log-output.mjs';
import { DEPLOYMENT_LABELS, deploymentLocationLabel } from '../state/deployment.mjs';
import { operationalDate } from '../state/operational-data.mjs';
import { releaseStages as publicationStages, publicationStage } from './release-stages.mjs';
export { publicationStages };

const stageLabels = { done: '已完成', running: '进行中', waiting: '未开始', failed: '失败', unknown: '待核对' };

export function publicationStepState(record, index) {
  const current = Math.max(0, publicationStages.findIndex(([id]) => id === publicationStage(record)));
  if (record?.state === 'succeeded' || index < current) return 'done';
  if (index > current) return 'waiting';
  if (record?.state === 'failed' || record?.state === 'unknown') return record.state;
  return 'running';
}

function duration(start, end) {
  const seconds = Math.floor((Date.parse(end) - Date.parse(start)) / 1000);
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  if (seconds === 0) return '不到 1 秒';
  return seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}

export function publicationTrack(ui, record, selected, onSelect) {
  const { createElement: h } = ui.React;
  const active = record && record.state !== 'succeeded' ? Math.max(0, publicationStages.findIndex(([id]) => id === publicationStage(record))) : -1;
  return h('ol', { className: 'ak-publication-steps', 'aria-label': onSelect ? '发布日志阶段' : '发布阶段' },
    publicationStages.map(([id, label, description], index) => {
      const phase = record ? publicationStepState(record, index) : 'waiting';
      const props = { key: id, 'data-stage': id, 'data-progress': phase, 'aria-current': !onSelect && index === active ? 'step' : undefined };
      const node = h('span', { className: 'ak-publication-node', 'aria-hidden': true },
        phase === 'running' ? h('span', { className: 'af-spinner' }) : phase === 'done'
          ? h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' },
            h('path', { d: 'M3 8l3 3 7-7' }))
          : phase === 'failed' ? '!' : phase === 'unknown' ? '…' : index + 1);
      const title = h('strong', null, label);
      const caption = phase === 'running' ? record.stepLabel || description : description;
      const detail = h('small', null, onSelect ? stageLabels[phase] : caption);
      return onSelect
        ? h('li', props, h('button', { type: 'button', 'aria-current': id === selected ? 'step' : undefined, onClick: () => onSelect(id) }, node, title, detail))
        : h('li', props, node, title, detail);
    }));
}

function stageDetails(log, stage) {
  const timestamps = new Map((log.events || []).map(event => [event.stage, event.at]));
  const buildAt = timestamps.get('build');
  const deployAt = timestamps.get('deploy');
  switch (stage) {
    case 'build':
      return {
        entries: [
          [log.createdAt, 'Studio 已登记发布请求'],
          ...(buildAt ? [[buildAt, '开始准备本次发布的冻结定义']] : []),
          ...(log.buildId ? [[deployAt, log.buildReused ? '已复用现有冻结构建' : '已取得冻结构建']] : []),
        ],
        facts: [['部署位置', deploymentLocationLabel(log)],
          ['发布方式', ({ create: '首次创建云端实例', update: '原地更新当前实例' })[log.mode]],
          ['草稿版本', `r${log.revision}`], ['构建版本', log.buildId]],
      };
    case 'deploy':
      return {
        entries: [
          ...(deployAt ? [[deployAt, '开始核对冻结构建与目标实例']] : []),
          ...(log.submittedAt ? [[log.submittedAt, '部署任务已提交给 Studio Host']] : []),
        ],
        facts: [['云端 Agent ID', log.cloudAgentId], ['部署回执', log.deploymentId], ['运行镜像', log.image]],
      };
    case 'start':
      return {
        entries: log.checkedAt ? [[log.checkedAt, log.stepLabel || 'Studio 已读取云端实例状态']] : [],
        facts: [['云端 Agent ID', log.cloudAgentId], ['目标运行版本', log.targetPlatformVersionId],
          ['运行镜像', log.image], ['最近核对状态', DEPLOYMENT_LABELS[log.deploymentState]]],
      };
    case 'verify':
      return {
        entries: log.state === 'succeeded'
          ? [[log.confirmedAt, '目标运行版本已核对，发布已生效']]
          : log.checkedAt ? [[log.checkedAt, 'Studio 已读取云端部署状态']] : [],
        facts: [['发布前运行版本', log.previousPlatformVersionId],
          [log.platformVersionId ? '运行版本' : '目标运行版本', log.platformVersionId || log.targetPlatformVersionId],
          ['最近核对状态', log.checkedAt && DEPLOYMENT_LABELS[log.deploymentState]]],
      };
  }
}

export function createAgentPublicationLog({ ui, hostRemote }) {
  const LogOutput = createLogOutput(ui);
  const { React: { createElement: h, useEffect, useRef, useState }, ResourceDialog } = ui;
  const { Button, Note, Summary } = createFormKit(ui);
  const summary = rows => {
    const populated = rows.filter(([, value]) => value);
    return populated.length ? Summary({ rows: populated }) : null;
  };

  function InstanceLogs({ deploymentId }) {
    const [result, setResult] = useState(null);
    const request = useRef(null);
    useEffect(() => () => request.current?.abort(), []);

    async function read() {
      if (request.current) return;
      const controller = new AbortController();
      request.current = controller;
      setResult({ loading: true });
      try {
        const data = await hostRemote.deploymentLogs(deploymentId, controller.signal);
        if (data?.deploymentId !== deploymentId || !Array.isArray(data.lines) || !data.lines.every(line => typeof line === 'string')) {
          throw new Error('实例日志与所选部署不一致');
        }
        if (!controller.signal.aborted) setResult({ lines: data.lines });
      } catch (error) {
        if (!controller.signal.aborted) setResult({ error: error?.message || '实例日志暂不可读取' });
      } finally {
        request.current = null;
      }
    }

    return h('section', { className: 'ak-publication-instance-log', 'aria-label': '云端实例日志' },
      h('div', { className: 'ak-publication-log-title' },
        h('h4', null, '云端实例日志'),
        Button({ size: 'sm', variant: 'outline', onClick: read, disabled: result?.loading },
          result?.loading ? '读取中…' : result?.error ? '重试读取' : result?.lines ? '刷新日志' : '读取实例日志')),
      Note(null, '显示当前实例的运行输出。'),
      result?.error ? Note({ role: 'alert', tone: 'warn' }, result.error) : null,
      result?.lines?.length ? h(LogOutput, { lines: result.lines })
        : result?.lines ? Note({ role: 'status' }, '当前实例没有可读取的日志') : null);
  }

  return function AgentPublicationLog({ log, status, onClose }) {
    const [selected, select] = useState(null);
    const index = Math.max(0, publicationStages.findIndex(([id]) => id === (selected || publicationStage(log))));
    const [stage, name] = publicationStages[index];
    const step = publicationStepState(log, index);
    const { entries, facts } = step === 'waiting' ? { entries: [], facts: [] } : stageDetails(log, stage);
    const finishedAt = log.confirmedAt || log.failedAt;
    const failure = stage === publicationStage(log) ? log.failure : null;
    if (failure) facts.push(['云端操作', failure.action], ['HTTP 状态', failure.status], ['请求 ID', failure.requestId]);
    return h(ResourceDialog, { title: '发布日志', detail: [log.agentName, `草稿 r${log.revision}`].filter(Boolean).join(' · '), placement: 'right', onClose },
      h('div', { className: 'ak-publication-log' },
        h('div', { className: 'ak-publication-log-title' }, h('strong', { role: 'status' }, status), h('code', null, log.id)),
        summary([['开始时间', operationalDate(log.createdAt)], ['结束时间', finishedAt && operationalDate(finishedAt)],
          ['耗时', duration(log.createdAt, finishedAt)]]),
        h('div', { className: 'ak-publication-log-grid' },
          publicationTrack(ui, log, stage, select),
          h('section', { className: 'ak-publication-log-stage', 'aria-label': name },
            h('h3', null, name),
            step !== 'waiting' ? summary(facts) : null,
            entries.length ? h('ol', { className: 'ak-publication-log-entries' }, entries.map(([at, message]) =>
              h('li', { key: message }, at ? h('time', { dateTime: at }, operationalDate(at)) : null, h('span', null, message)))) : null,
            failure?.message ? Note({ role: 'alert', tone: log.state === 'failed' ? 'danger' : 'warn' },
              log.failedAt ? h('time', { dateTime: log.failedAt }, operationalDate(log.failedAt) + ' ') : null,
              failure.code ? h('code', null, failure.code + ' ') : null, failure.message) : null,
            !entries.length && !failure?.message ? Note(null, step === 'waiting' ? '等待本阶段开始' : '正在等待状态回报') : null,
            ['deploy', 'start'].includes(stage) && log.deploymentId && log.cloudAgentId && hostRemote.deploymentLogs
              ? h(InstanceLogs, { key: log.deploymentId, deploymentId: log.deploymentId }) : null))));
  };
}
