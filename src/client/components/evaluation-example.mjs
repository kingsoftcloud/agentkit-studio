import { createAgentTableControls } from './agent-table.mjs';
import { createFormKit } from './form-kit.mjs';

const formats = [{ id: 'yaml', label: 'YAML' }, { id: 'json', label: 'JSON' }];
const fields = [
  ['name', '可选', '评测集标识，最长 128 个字符。由英文字母、数字、点、短横线或下划线组成，以字母或数字开头。省略时使用文件名。'],
  ['description', '可选', '评测集说明，可填写评测目的和适用场景。'],
  ['cases', '必填', '用例数组，包含 1 至 1,000 条用例。'],
  ['cases[].id', '可选', '用例标识，建议在评测集内唯一。省略时按顺序生成。'],
  ['cases[].input', '必填', '发送给 Agent 的问题或任务。'],
  ['cases[].expectedOutput', '按需', '参考答案。选择“参考答案匹配”时必填，兼容 reference_output 和 expected_output。'],
  ['cases[].assertions', '按需', '使用默认评估器时，至少填写一条断言。type 指定检查规则，value 为目标值。示例使用 response.contains 检查回复是否包含 7天。'],
  ['cases[].metadata', '可选', '样本的附加信息，例如分类、来源。'],
];

// Keep the browser preview and both downloads in sync without shipping a YAML parser.
export function evaluationExampleText(format) {
  const name = 'returns-qa';
  const id = 'return-period';
  const input = '订单签收后 7 天内可退货。退货期限是多久？请只回复数字和单位，不加空格。';
  const expectedOutput = '7天';
  const rule = { type: 'response.contains', value: expectedOutput };
  if (format === 'json') return JSON.stringify({ name, cases: [{ id, input, expectedOutput, assertions: [rule] }] }, null, 2);
  return `name: ${name}
cases:
  - id: ${id}
    input: ${input}
    expectedOutput: ${expectedOutput}
    assertions:
      - type: ${rule.type}
        value: ${rule.value}`;
}

async function downloadExample(format, content) {
  const name = `returns-qa.${format}`;
  const mediaType = `application/${format}`;
  const url = URL.createObjectURL(new Blob([content], { type: mediaType + ';charset=utf-8' }));
  const files = window.dshDesktop?.fileActions;
  if (files?.save) {
    try { await files.save({ url, name, mediaType, mode: 'saveAs' }); }
    finally { URL.revokeObjectURL(url); }
    return;
  }
  const link = document.createElement('a');
  link.download = name;
  link.href = url;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function createEvaluationExample(ui) {
  const { React: { createElement: h, useState }, ResourceDialog, StudioSubnav } = ui;
  const { Button, TextArea, Note } = createFormKit(ui);
  const { Table } = createAgentTableControls(ui);
  return function EvaluationExample({ onClose }) {
    const [format, setFormat] = useState('yaml');
    const [error, setError] = useState('');
    const content = evaluationExampleText(format);
    async function download() {
      setError('');
      try { await downloadExample(format, content); }
      catch { setError('无法保存示例，请检查保存位置后重试。'); }
    }
    return h(ResourceDialog, { title: '评测集数据示例', detail: '下载示例并替换用例内容，再从评测集页面导入。文件大小上限为 1 MiB。', placement: 'right', onClose },
      h('div', { className: 'ak-observe-workbench-toolbar' },
        h(StudioSubnav, { items: formats, value: format, onChange: setFormat, variant: 'segmented', ariaLabel: '示例格式' }),
        Button({ variant: 'primary', onClick: download }, `下载 ${format.toUpperCase()} 示例`)),
      h('div', { className: 'ak-local-eval-form' },
        error && Note({ role: 'alert', tone: 'danger' }, error),
        TextArea({ key: format, 'aria-label': '文件预览', readOnly: true, rows: 9, 'data-mono': true, value: content }),
        Table({ label: '评测集字段说明', rows: fields, rowKey: row => row[0],
          columns: [['字段', row => h('code', null, row[0])], ['要求', row => row[1]], ['说明', row => row[2]]] })));
  };
}
