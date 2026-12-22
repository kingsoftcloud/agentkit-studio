import { SPAN_LABELS, isSegmentedCall } from './local-trace-event-data.mjs';
import { spanForest, spanTiming, timeRange } from './trace/span-model.mjs';
import { createSpanTree } from './trace/span-tree.mjs';

const OTEL_KINDS = ['UNSPECIFIED', 'INTERNAL', 'SERVER', 'CLIENT', 'PRODUCER', 'CONSUMER'];

function textAttribute(attributes, key) {
  const value = Array.isArray(attributes) ? attributes.find(entry => entry?.key === key)?.value : attributes?.[key];
  const text = value?.stringValue ?? value;
  return typeof text === 'string' ? text : undefined;
}

function spanRows(trace) {
  const items = [trace?.spans, trace?.trajectory, trace?.toolCalls].find(list => Array.isArray(list) && list.length) || [];
  const traceService = textAttribute(trace?.resource?.attributes ?? trace?.resource, 'service.name');
  const services = new Map();
  for (const resource of trace?.otlp?.resourceSpans || []) {
    const service = textAttribute(resource?.resource?.attributes, 'service.name');
    if (!service) continue;
    for (const scope of resource.scopeSpans || []) {
      for (const span of scope.spans || []) if (span?.spanId) services.set(span.spanId, service);
    }
  }
  const counts = new Map();
  for (const item of items) {
    const id = item?.spanId || item?.id || item?.callId;
    if (id) counts.set(id, (counts.get(id) || 0) + 1);
  }
  return items.filter(item => item != null).map((span, index) => {
    const id = span.spanId || span.id || span.callId;
    const name = String(span.name || span.spanName || span.event_type || span.type || (typeof span === 'string' ? span : 'Span'));
    const rawKind = textAttribute(span.attributes, 'openinference.span.kind') || span.kind;
    const kind = typeof rawKind === 'number' ? OTEL_KINDS[rawKind] : typeof rawKind === 'string' ? rawKind : undefined;
    const service = textAttribute(span.attributes, 'service.name') || (typeof span.serviceName === 'string' && span.serviceName)
      || services.get(id) || traceService;
    return {
      span, index, key: counts.get(id) === 1 ? id : index, id, parentId: span.parentSpanId || span.parentId, name, kind, service,
      title: [name, Object.hasOwn(SPAN_LABELS, name) && SPAN_LABELS[name], id].filter(Boolean).join(' · '),
      label: kind === 'AGENT' && name === 'run' ? 'Agent 运行'
        : isSegmentedCall(span) ? name + ' · ' + span.attributes.attempt : name,
      failed: span.status === 'ERROR', estimated: ['step', 'usage', 'item', 'card'].includes(span.attributes?.timing), groupOnly: span.groupOnly,
      ...spanTiming(span.startedAt ?? span.startTime ?? span.at, span.endedAt ?? span.endTime, span.durationMs),
    };
  });
}

export function createLocalTraceSpans(React) {
  const { createElement: h, useMemo, useState } = React;
  const SpanTree = createSpanTree(React);
  function TrajectoryTree({ trace, renderDetails }) {
    const [selectedKey, select] = useState(null);
    const { rows, roots, range, hasService } = useMemo(() => {
      const rows = spanRows(trace);
      return { rows, roots: spanForest(rows), range: timeRange(rows), hasService: rows.some(node => node.service) };
    }, [trace]);
    if (!rows.length) return h('p', null, '当前记录没有执行轨迹。');
    const selected = rows.find(row => row.key === selectedKey) || roots[0];
    return h('div', { className: 'ak-local-trajectory' },
      h('div', { className: 'ak-local-span-split' },
        h(SpanTree, { label: '执行轨迹', roots, range, hasService, total: rows.length,
          complete: !trace.provenance?.spansTruncated, selectedKey: selected.key, onSelect: select }),
        renderDetails && h('div', { className: 'ak-local-span-inspection', key: selected.key }, renderDetails(selected))));
  }
  return { TrajectoryTree };
}
