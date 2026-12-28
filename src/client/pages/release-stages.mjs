// UI stages are independent of the host's durable check/build/deploy/verify events.
export const releaseStages = [
  ['build', '构建镜像', '打包代码为运行镜像'],
  ['deploy', '准备资源', '分配云端部署资源'],
  ['start', '启动服务', '启动容器并注入配置'],
  ['verify', '开通访问', '切换流量并对外可用'],
];

export function publicationStage(record) {
  if (record?.state === 'succeeded') return 'verify';
  if (!record || ['check', 'build'].includes(record.stage)) return 'build';
  if (record.stage === 'deploy' || ['PENDING', 'PREPARING'].includes(record.cloudPhase)
      || record.deploymentState === 'PROVISIONING') return 'deploy';
  if (['READY', 'HEALTH_CHECK', 'HEALTH_CHECKING'].includes(record.cloudPhase)
      || record.deploymentState === 'READY') return 'verify';
  return 'start';
}

export function pipelineTitle(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '发布流水线';
  const seconds = Math.round(ms / 1000);
  return '发布流水线 · 本次已耗时：' + (seconds >= 60 ? Math.floor(seconds / 60) + 'm' : '')
    + (seconds < 60 || seconds % 60 ? seconds % 60 + 's' : '');
}

export function publicationTitle(record) {
  if (!record) return pipelineTitle();
  const end = record.confirmedAt || record.failedAt;
  const until = !end && record.state === 'running' ? Date.now() : Date.parse(end || record.checkedAt);
  return pipelineTitle(until - Date.parse(record.createdAt));
}

export function cloudStages(data) {
  if (data?.Stages?.length) return data.Stages;
  const steps = data?.Deploy?.Steps || [];
  const group = step => {
    const key = [step.Code, step.Title].join(' ');
    if (/健康检查|发布成功|health.?check|publish.?success/i.test(key)) return 'verify';
    if (/初始化容器|网络准备|工作负载启动|init.?container|network|workload/i.test(key)) return 'start';
    return 'deploy';
  };
  // Older responses only mark the parent as failed. Preserve its diagnostic
  // fields on the failing substep's stage instead of hiding them in preparation.
  const failure = steps.find(step => step.Status === 'failed' || step.ErrorCode || step.ErrorDetail);
  const failedStage = data?.Deploy?.Status === 'failed' && failure ? group(failure) : null;
  return releaseStages.map(([Code, Title, Description]) => {
    const phase = failedStage === Code ? data.Deploy
      : { build: data?.Build, deploy: failedStage ? undefined : data?.Deploy, verify: data?.Release }[Code];
    const members = steps.filter(step => group(step) === Code);
    const all = [...members, ...(Code === 'build' ? data?.Build?.Steps || [] : Code === 'verify' ? data?.Release?.Steps || [] : [])];
    const active = all.find(item => item.Status === 'failed') || all.find(item => item.Status === 'running');
    const status = active?.Status || (all.length && all.every(item => ['success', 'succeeded', 'skipped'].includes(item.Status))
      ? 'succeeded' : 'pending');
    return { ...phase, Title, Code, Description: phase?.Description || Description, Steps: all,
      Status: phase?.Status || status,
      missing: !phase && !all.length };
  });
}
