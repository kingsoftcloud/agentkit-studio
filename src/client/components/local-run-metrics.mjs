const exact = value => Number.isFinite(value) ? value.toLocaleString() : '—';
const timestamp = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  second: '2-digit', fractionalSecondDigits: 3, hourCycle: 'h23',
});
const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 2 });

export function localRunShare(count, total) {
  const share = count / total;
  if (count > 0 && share < 0.0001) return '<0.01%';
  if (count < total && share > 0.9999) return '>99.99%';
  return percent.format(share);
}

export function localRunCount(value) {
  if (value >= 1_000_000_000) return exact(value / 1_000_000) + 'm';
  if (value >= 1_000_000) return exact(value / 1_000) + 'k';
  return exact(value);
}

export function localRunMetrics(h, label, metrics) {
  return h('div', { className: 'ak-observe-metrics', 'aria-label': label }, metrics.map(([name, value, detail, fullValue]) =>
    h('article', { key: name }, h('div', null, name),
      h('strong', { title: Number.isFinite(fullValue) ? exact(fullValue) : undefined }, value),
      h('small', null, detail))));
}

export function localTraceSummary(h, trace, status, location) {
  const usage = trace.tokenUsage || trace.usage;
  const { toolCalls, toolResults, omittedEvents, spansTruncated } = trace.provenance || {};
  const input = usage?.inputTokens, output = usage?.outputTokens;
  const hasCount = count => Number.isSafeInteger(count) && count >= 0;
  const combined = hasCount(input) && hasCount(output) ? input + output : null;
  const total = trace.totalTokens ?? usage?.totalTokens ?? combined;
  const hasDistribution = combined > 0 && combined === total;
  const breakdown = [['input', '输入', input], ['output', '输出', output]];
  const ms = trace.durationMs;
  const duration = Number.isFinite(ms) ? (ms >= 1000 ? exact(ms / 1000) + ' s' : exact(ms) + ' ms') : '—';
  const time = value => {
    if (value == null || value === '') return null;
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? h('time', { dateTime: date.toISOString() }, timestamp.format(date)) : String(value);
  };
  const fields = (title, rows) => {
    const entries = rows.filter(([, value]) => value != null && value !== '');
    return entries.length > 0 && h('section', { 'aria-label': title }, h('h4', null, title),
      h('dl', null, entries.map(([label, value]) => h('div', { key: label }, h('dt', null, label), h('dd', null, value)))));
  };
  const ids = [['Agent ID', trace.agentId || trace.AgentId], ['Session ID', trace.sessionId || trace.SessionId], ['Run ID', trace.runId || trace.RunId]];
  return h('div', { className: 'ak-local-trace-summary', 'data-trace-view': 'summary' },
    h('dl', { className: 'ak-summary-metrics', 'aria-label': '运行概况' },
      h('div', null, h('dt', null, '运行状态'), h('dd', null, status || '—')),
      h('div', null, h('dt', null, '耗时'), h('dd', { title: Number.isFinite(ms) ? ms + ' ms' : undefined }, duration)),
      h('div', { className: 'ak-summary-tokens' }, h('dt', null, 'Token 总量'), h('dd', null, exact(total),
        hasDistribution && h('span', { className: 'ak-summary-token-bar', 'aria-hidden': true },
          h('i', { style: { width: (100 * input / combined) + '%' } })),
        (hasCount(input) || hasCount(output)) && h('ul', { className: 'ak-summary-token-breakdown', 'aria-label': 'Token 用量分布' },
          breakdown.map(([kind, label, count]) => h('li', { key: kind, 'data-kind': kind },
            h('span', null, label), h('b', null, hasCount(count) ? exact(count) : '—'),
            hasDistribution && h('small', null, localRunShare(count, total)))))))),
    h('div', { className: 'ak-summary-details' },
      fields('运行信息', [['执行位置', location], ['开始时间', time(trace.startedAt)], ['结束时间', time(trace.completedAt)],
        ['工具调用', hasCount(toolCalls) && hasCount(toolResults) ? exact(toolCalls) + ' 次，收到 ' + exact(toolResults) + ' 个结果' : null],
        ['明细上限', omittedEvents > 0 || spansTruncated ? '仅保留部分明细，汇总包含整轮统计。' : null]]),
      fields('关联标识', ids.map(([label, id]) => [label, id && h('code', null, id)]))));
}
