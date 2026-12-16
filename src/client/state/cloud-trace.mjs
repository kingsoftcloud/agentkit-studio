const statuses = {
  SUCCEEDED: ['成功', 'ok'], FAILED: ['失败', 'danger'], TIMEOUT: ['超时', 'warn'], CANCELLED: ['已取消', 'neutral'],
  QUEUED: ['排队中', 'neutral'], RUNNING: ['运行中', 'active'], UNKNOWN: ['未知', 'neutral'],
};

export function cloudRunStatus(value) {
  return Object.hasOwn(statuses, value) ? statuses[value] : statuses.UNKNOWN;
}

export function cloudObservationError(error, fallback) {
  const message = error?.message || fallback;
  const id = error?.details?.requestId;
  return typeof id === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(id) ? `${message}（请求 ID ${id}）` : message;
}
