import { agentIcon } from './agent-table.mjs';
import { createFormKit } from './form-kit.mjs';

// Search and copy the same redacted rows. Line numbers refer to the unfiltered output.
export function createLogOutput(ui) {
  const { createElement: h, useEffect, useState } = ui.React;
  const { Button, Note } = createFormKit(ui);
  return function LogOutput({ lines, query = '' }) {
    const [feedback, setFeedback] = useState('');
    const needle = query.trim().toLowerCase();
    const rows = lines.map((line, index) => ({ line, index })).filter(({ line }) => !needle || line.toLowerCase().includes(needle));
    useEffect(() => {
      if (!feedback) return;
      const timer = setTimeout(() => setFeedback(''), 2200);
      return () => clearTimeout(timer);
    }, [feedback]);
    async function copy() {
      try {
        await navigator.clipboard.writeText(rows.map(({ line }) => line).join('\n'));
        setFeedback('已复制');
      } catch {
        setFeedback('复制失败，请手动选择日志内容。');
      }
    }
    return h('div', { className: 'ak-log-output' },
      h('div', { className: 'ak-log-output-bar' },
        h('span', null, needle ? '匹配 ' + rows.length + ' / ' + lines.length + ' 行' : '共 ' + lines.length + ' 行'),
        h('span', { role: 'status' }, feedback),
        Button({ variant: 'ghost', size: 'sm', disabled: !rows.length, onClick: copy, 'aria-label': '复制当前日志', title: '复制当前日志' },
          agentIcon(h, 'copy'))),
      rows.length ? h('ol', { className: 'ak-log-lines', tabIndex: 0, 'aria-label': '实例运行输出' },
        rows.map(({ line, index }) => h('li', { key: index, 'data-line': index + 1 }, line)))
        : Note({ role: 'status' }, '当前日志中没有匹配的内容。'));
  };
}
