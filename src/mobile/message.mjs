import { createElement as h, memo, useEffect, useRef, useState } from 'react';
import { Lexer } from 'marked';
import { Icon } from './visuals.mjs';

// Only lex the source. Build a fixed set of React elements so links, images
// and HTML remain literal text even inside a nested list or a table cell.
function formatReply(text) {
  let remaining = 2048;
  function render(tokens, depth = 0) {
    remaining -= 1 + tokens.length;
    if (depth > 16 || remaining < 0) throw new RangeError('Reply formatting limit');
    const children = token => render(token.tokens, depth + 1);
    return tokens.map((token, key) => {
      switch (token.type) {
        case 'space': return null;
        case 'text': return token.tokens ? children(token) : token.text;
        case 'escape': return token.text;
        case 'br': return h('br', { key });
        case 'hr': return h('hr', { key });
        case 'codespan': return h('code', { key }, token.text);
        case 'code': return h('pre', { key }, h('code', null, token.text));
        case 'paragraph': return h('p', { key }, children(token));
        case 'heading': return h(token.depth < 3 ? 'h3' : 'h4', { key }, children(token));
        case 'blockquote': return h('blockquote', { key }, children(token));
        case 'strong': return h('strong', { key }, children(token));
        case 'em': return h('em', { key }, children(token));
        case 'del': return h('del', { key }, children(token));
        case 'checkbox': return token.checked ? '☑ ' : '☐ ';
        case 'list': return h(token.ordered ? 'ol' : 'ul', { key, start: token.ordered ? token.start : undefined },
          token.items.map((item, i) => h('li', { key: i }, children(item))));
        case 'table': {
          const row = (cells, i) => h('tr', { key: i }, cells.map((cell, column) =>
            h(cell.header ? 'th' : 'td', { key: column, scope: cell.header ? 'col' : undefined,
              'data-align': cell.align }, children(cell))));
          return h('div', { key, className: 'remote-table', role: 'region', 'aria-label': '回复表格', tabIndex: 0 },
            h('table', null, h('thead', null, row(token.header, 0)), h('tbody', null, token.rows.map(row))));
        }
        default: return token.raw;
      }
    });
  }
  return render(Lexer.lex(text, { gfm: true }));
}

const Reply = memo(function Reply({ text }) {
  // Bound work on streamed and restored history, including sparse GFM tables
  // where the lexer fills every row to the width of the header.
  if (text.length <= 32 * 1024) {
    const lines = text.split(/\r\n?|\n/);
    if (lines.length <= 512 && lines.every(line => line.split('|').length <= 33)) {
      try { return h('div', { className: 'remote-reply' }, formatReply(text)); }
      catch { /* Keep the complete, copyable source for unusual input. */ }
    }
  }
  return h('p', null, text);
});

export function MobileMessage({ event, name }) {
  const [feedback, setFeedback] = useState('');
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(event.text);
      setFeedback('已复制');
    } catch {
      setFeedback('请长按选择文字');
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setFeedback(''), 1800);
  };
  const isUser = event.role === 'user';
  return h('article', { className: 'studio-cloud-session-message', 'data-role': event.role },
    h('strong', null, isUser ? '你' : h(Icon, { name: 'cloud', size: 16 }), isUser ? null : name || 'Agent'),
    isUser ? h('p', null, event.text) : h(Reply, { text: event.text }),
    !isUser && navigator.clipboard?.writeText ? h('button', { type: 'button', className: 'remote-copy', onClick: copy,
      'aria-label': '复制回复' }, h(Icon, { name: feedback === '已复制' ? 'check' : 'copy', size: 16 }),
    h('span', { role: 'status' }, feedback)) : null);
}
