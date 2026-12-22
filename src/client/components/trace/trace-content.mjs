// Only render values supplied by the caller. Fetching, redaction and session
// matching belong to the source that owns the data.
export function createTraceContent({ createElement: h, Fragment }) {
  function displayValue(value) {
    if (value == null) return '—';
    if (typeof value !== 'object') return String(value);
    const entries = Object.entries(value);
    return entries.length ? h('details', { className: 'ak-trace-subfields' },
      h('summary', null, entries.length + (Array.isArray(value) ? ' 项' : ' 个字段')), fields(entries)) : '空';
  }

  function fields(entries, className = 'ak-trace-fact-fields') {
    return h('dl', { className }, entries.map(([key, value], index) =>
      h('div', { key: index }, h('dt', null, key), h('dd', null, displayValue(value)))));
  }

  function messageText(message, index) {
    const { text, truncated, seq } = message;
    const content = typeof text === 'string' ? text || '（空字符串）' : JSON.stringify(text, null, 2);
    return h(Fragment, { key: seq ?? index },
      h('pre', { className: 'ak-span-message-text' }, content),
      truncated && h('small', null, '正文已截断。'));
  }

  function textField(label, messages, { missing, detail, className = 'ak-span-message' } = {}) {
    if (!messages.length && !missing) return null;
    return h('section', { className, 'aria-label': label }, h('h4', null, label),
      messages.length ? messages.map(messageText) : missing, detail);
  }

  function valueBlock(label, value, options) {
    return textField(label, value == null ? [] : [{ text: value }], options);
  }

  return { fields, textField, messageText, valueBlock };
}
