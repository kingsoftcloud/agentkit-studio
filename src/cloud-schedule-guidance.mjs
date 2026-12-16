// The same server reason can block setup or pause an existing task.
const guidance = new Map([
  ['schedule_access_denied', ['无法以原身份执行', '请用创建任务的账号登录，并确认仍有权运行这个 Agent。']],
  ['deployment_not_ready', ['云端部署尚未就绪', '请在「云端运行」中检查当前版本是否已部署并运行，然后重新加载。']],
  ['read_only_unavailable', ['当前版本无法只读执行', '请更新云端运行环境，确认支持只读执行和工具审批后再启用任务。']],
  ['ksxc_identity_required', ['需要使用个人身份', '请用自己的 IAM 用户凭证访问 KSXC，再创建定时任务。']],
  ['ksxc_connection_required', ['请检查 KSXC 连接', '请确认 Agent 的企业凭据，或在设置中重新连接自己的 KSXC 账号，再重新加载。']],
  ['ksxc_model_unavailable', ['当前模型不可用', '请检查 KSXC 模型权限，或为 Agent 选择有权使用的模型并重新部署。']],
  ['interaction_required', ['本次执行已结束', '运行中遇到提问或审批，无法在原执行中补答或确认。可在新对话中处理，或编辑任务后再执行。']],
  ['execution_result_unknown', ['暂时无法确认执行结果', '请先核对云端会话和执行记录，避免重复执行。系统没有自动重试。']],
  ['preflight_unavailable', ['运行环境检查失败', '本次任务尚未提交。请检查云端运行环境后重试。']],
  ['concurrency_forbid', ['已跳过本次执行', '上一次任务仍在运行。']],
  ['misfire_skipped', ['已跳过本次执行', '已超过本次任务的触发时间。']],
]);

export function cloudScheduleGuidance(code) {
  const entry = guidance.get(code);
  return entry && { title: entry[0], detail: entry[1] };
}
