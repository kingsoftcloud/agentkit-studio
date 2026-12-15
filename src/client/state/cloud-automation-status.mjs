import { RUNTIME_LABELS } from '../theme.mjs';
import { cloudScheduleGuidance } from '../../cloud-schedule-guidance.mjs';

const unreadable = {
  permission: ['permission', '没有查看云端任务的权限', '请联系管理员授予当前账号查看此 Agent 自动化任务的权限。'],
  credentials: ['permission', '请检查云端凭证', '请在设置中更新 AK/SK，然后重新加载。'],
  billing: ['billing', '云端服务已欠费', '请结清费用后重新加载。'],
  agent: ['content', '当前 Agent 无法使用自动化', '请返回智能体列表，确认云端 Agent 仍然可用。'],
  unavailable: ['load', '云端自动化暂不可用', '当前环境尚未开放任务接口。'],
  load: ['load', '云端任务暂时无法读取', '请检查云端连接后重试。'],
};

export function cloudAutomationIssue(issue) {
  const [illustration, title, detail] = unreadable[issue] || unreadable.load;
  return { illustration, title, detail };
}

export function cloudAutomationEmpty({ query, history, ready, schedulerEnabled, runtime, unavailableReason }) {
  if (query.trim()) return { illustration: 'search', title: history ? '没有匹配的执行记录' : '没有匹配的任务', detail: '可以换个关键词，或清除搜索条件。' };
  if (history) return { illustration: 'content', title: '暂无执行记录', detail: '任务执行后，记录会出现在这里。' };
  if (ready) return { illustration: 'content', title: '暂无自动化任务', detail: '创建第一个定时任务，按计划运行这个 Agent。' };
  if (schedulerEnabled === false) return { illustration: 'content', title: '当前 Agent 尚未开放云端调度',
    detail: '请联系管理员确认当前账号和 Agent 的调度权限，开通后重新加载。' };
  const reason = cloudScheduleGuidance(unavailableReason);
  if (reason) return { illustration: 'content', ...reason };
  if (runtime === 'codex' || runtime === 'ksxc') return { illustration: 'content', title: '暂时无法新建自动化',
    detail: `当前云端环境尚未开放 ${RUNTIME_LABELS[runtime]} 的定时任务。请确认部署已就绪，并检查云端调度服务的版本。` };
  return { illustration: 'content', title: '暂时无法新建自动化',
    detail: '请在「云端运行」中确认部署已就绪，再重新加载。若仍不可用，请联系管理员检查调度服务。' };
}
