import { failureStageLabels, normalizeFailureStage, traceIdentifier } from '../../cloud-chat-contract.mjs';

export function createRunFailureDetails({ React, navigator = globalThis.navigator }) {
  const { createElement: h, useState } = React;
  return function RunFailureDetails({ requestId, failureStage }) {
    const id = traceIdentifier(requestId);
    const stage = normalizeFailureStage(failureStage);
    const [copyStatus, setCopyStatus] = useState('');
    if (!id && !stage) return null;
    const copy = async () => {
      try { await navigator.clipboard.writeText(id); setCopyStatus('已复制'); }
      catch { setCopyStatus('可选中请求 ID 手动复制'); }
    };
    return h('div', { className: 'ak-run-failure-details' },
      stage ? h('span', null, '失败阶段 · ' + failureStageLabels[stage]) : null,
      id ? h('span', null, '请求 ID ', h('code', null, id), navigator?.clipboard?.writeText
        ? h('button', { type: 'button', className: 'studio-inline-action', 'aria-label': '复制请求 ID', onClick: copy }, '复制') : null) : null,
      copyStatus ? h('span', { role: 'status' }, copyStatus) : null);
  };
}
