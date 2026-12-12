import { BRAND } from '../theme.mjs';
import { isActiveCloudTurn } from '../../cloud-chat-contract.mjs';

const states = {
  starting: '正在启动', started: '运行中', running: '运行中', in_progress: '运行中', resuming: '恢复中', settling: '正在同步',
  pending: '排队中', queued: '排队中', waiting: '等待中', paused: '已暂停',
  waiting_for_approval: '等待审批', awaiting_input: '等待回答', waiting_for_input: '等待回答',
  unconfirmed: '结果待核对', completed: '已完成', success: '已完成', succeeded: '已完成',
  canceled: '已取消', cancelled: '已取消', aborted: '已中止', interrupted: '已中断', failed: '运行失败',
  error: '运行失败', resume_failed: '恢复失败', timed_out: '已超时', timeout: '已超时',
};

export function cloudTaskState(task) {
  if (!task) return null;
  const waiting = task.pending?.length > 0;
  const unknown = task.status === 'unconfirmed' || task.pending?.some(card => card.state === 'unconfirmed');
  const running = isActiveCloudTurn(task.status) || task.status === 'settling';
  const detachedInteraction = !waiting && ['waiting_for_approval', 'waiting_for_input', 'awaiting_input'].includes(task.status);
  const denied = task.status === 'failed' && task.failureStage === 'authorization';
  const label = unknown ? '结果待核对' : denied ? '授权未通过' : states[task.status] || '状态未知';
  const block = unknown ? '请先核对云端结果，避免重复发送' : waiting ? '请先处理待办，再发送新消息'
    : task.status === 'settling' ? '正在核对最新云端任务'
    : running && task.reconciled ? '上一轮云端任务尚未结束' : '';
  const hint = unknown ? '暂时无法确认云端是否已执行。请先刷新或查看云端记录，避免重复提交。'
    : denied ? '云端未授权这次请求。请先核对账号和权限，再发送新消息。'
    : waiting ? '请在这里处理当前任务。聊天输入框里的草稿会保留。'
    : detachedInteraction ? '本机连接已中断，无法在这里处理待办。请回到原任务入口审批或回答，再刷新任务。'
    : running && task.reconciled ? '与本机的连接已中断，云端任务尚未结束。请等待结果，勿重新发送。'
    : running ? '云端正在处理这条消息，离开会话后可以回来查看进度。'
    : task.reconciled && !task.answer && ['completed', 'succeeded', 'success'].includes(task.status)
      ? '云端已确认完成，暂时没有可核对的回复正文。可刷新任务或查看云端记录。'
      : task.reconciled ? '本机接收已中断。这里显示云端核对结果，原消息没有重发。' : '';
  return { label, block, hint, running, unknown };
}

// An opaque Host-issued key lives only as long as the verified question.
// Keep a bounded tab-local draft, never a second copy of the chat transcript.
export function createAnswerDrafts(window) {
  const key = 'agentkit-studio:cloud-question-drafts';
  let drafts = new Map();
  try { drafts = new Map(JSON.parse(window?.sessionStorage?.getItem(key) || '[]').slice(-10)); } catch {}
  const persist = () => {
    try {
      if (drafts.size) window?.sessionStorage?.setItem(key, JSON.stringify([...drafts]));
      else window?.sessionStorage?.removeItem(key);
    } catch { /* Storage can be disabled. Keep drafts in this window. */ }
  };
  return {
    read(card) {
      const saved = card.draftId && drafts.get(card.draftId);
      if (!saved || !card.questions) return {};
      return Object.fromEntries(card.questions.flatMap(({ id, multiSelect, options }) => {
        const value = saved[id];
        const valid = options.length && multiSelect
          ? Array.isArray(value) && value.length <= options.length && value.every(item => options.includes(item))
          : typeof value === 'string' && value.length <= 4000 && (!options.length || options.includes(value));
        return valid ? [[id, value]] : [];
      }));
    },
    save(card, answers) {
      if (!card.draftId) return;
      drafts.delete(card.draftId);
      drafts.set(card.draftId, answers);
      if (drafts.size > 10) drafts.delete(drafts.keys().next().value);
      persist();
    },
    remove(card) { if (drafts.delete(card.draftId)) persist(); },
  };
}

export function createCloudTask({ React, buttonStyle, hostRemote, drafts }) {
  const { createElement: h, useEffect, useRef, useState } = React;
  const row = { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 };
  const muted = { color: BRAND.inkMuted, fontSize: 13, margin: 0 };
  const button = (label, onClick, disabled = false, primary = false) => h('button', {
    type: 'button', disabled, onClick, style: { ...buttonStyle(primary ? 'primary' : 'outline'), opacity: disabled ? 0.55 : 1 },
  }, label);

  function Interaction({ card, identity, refresh, focus }) {
    const [answers, setAnswers] = useState(() => drafts.read(card));
    const answer = id => Object.hasOwn(answers, id) ? answers[id] : undefined;
    const [notice, setNotice] = useState('');
    const claim = useRef(false), mounted = useRef(false);
    useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    const disabled = !card.actionable || Boolean(notice) || !hostRemote.cloudChatInteraction;
    const update = (id, value) => {
      const next = { ...answers, [id]: value };
      drafts.save(card, next);
      setAnswers(next);
    };
    async function decide(action) {
      if (disabled || claim.current) return;
      claim.current = true;
      focus();
      setNotice('正在提交…');
      try {
        const result = await hostRemote.cloudChatInteraction({ ...identity, interactionId: card.id, runId: card.runId,
          revision: card.revision, action, ...(action === 'submit' ? { answers } : {}) });
        if (result?.accepted) drafts.remove(card);
        if (mounted.current) setNotice(result?.accepted ? '已提交，正在同步任务。' : '结果待核对，请勿重复提交。');
      } catch {
        if (mounted.current) setNotice('未能确认结果，请刷新任务，勿重复提交。');
      }
      if (mounted.current) refresh();
    }
    const question = ({ id, question, options, multiSelect }) => {
      const value = answer(id);
      return h('fieldset', { key: id, disabled, style: { border: 0, padding: 0, minWidth: 0, margin: 0 } },
        h('legend', { style: { padding: 0, marginBottom: 8, fontWeight: 600 } }, question),
        options.length ? h('div', { style: row }, options.map(option => h('label', { key: option,
          style: { ...row, border: '1px solid ' + BRAND.border, borderRadius: 8, padding: '7px 12px' } },
        h('input', { type: multiSelect ? 'checkbox' : 'radio', name: card.id + '-' + id,
          checked: multiSelect ? (value || []).includes(option) : value === option,
          onChange: event => update(id, !multiSelect ? option : event.target.checked
            ? [...(value || []), option] : value.filter(entry => entry !== option)) }), option)))
          : h('textarea', { value: value || '', maxLength: 4000, 'aria-label': question, rows: 3,
            onChange: event => update(id, event.target.value), style: { width: '100%', boxSizing: 'border-box', resize: 'vertical',
              padding: 10, borderRadius: 8, background: BRAND.surface, color: BRAND.ink, border: '1px solid ' + BRAND.border } }));
    };
    return h('div', { style: { display: 'grid', gap: 12, borderTop: '1px solid ' + BRAND.border, paddingTop: 14 } },
      card.kind === 'question' ? card.questions.map(question) : h('div', null,
        h('strong', null, '请求使用工具 · ', card.name), card.reason ? h('p', { style: { margin: '6px 0 0' } }, card.reason) : null),
      disabled ? h('p', { role: 'status', style: muted }, notice || (card.state === 'unconfirmed' ? '提交结果待核对，请勿重复操作。'
        : card.state === 'submitting' ? '正在提交…' : '当前云端未开放此操作，请在原任务入口处理。'))
        : card.kind === 'question' ? h('div', { style: row }, button('提交回答', () => decide('submit'),
          !card.questions.every(({ id }) => Array.isArray(answer(id)) ? answer(id).length : answer(id)?.trim()), true))
          : h('div', { style: row }, button('拒绝', () => decide('reject')), button('仅允许这一次', () => decide('approve'), false, true)));
  }

  return function CloudTask({ task, identity, refresh, acknowledge, acknowledged }) {
    const state = cloudTaskState(task);
    const section = useRef(null);
    const focus = () => section.current?.focus({ preventScroll: true });
    useEffect(() => {
      const doc = section.current?.ownerDocument;
      // DSH can focus the composer as soon as the running turn settles.
      // Keep Escape and typing inside this modal until the user closes it.
      const restoreFocus = () => {
        const active = doc?.activeElement;
        if (active && (active === doc.body || active.isContentEditable && !active.closest('[role="dialog"]'))) focus();
      };
      restoreFocus();
      doc?.addEventListener('focusin', restoreFocus);
      return () => doc?.removeEventListener('focusin', restoreFocus);
    }, [task]);
    return h('section', { 'aria-label': '当前云端任务', ref: section, tabIndex: -1,
      style: { display: 'grid', gap: 12, padding: 16, marginBottom: 16, border: '1px solid ' + BRAND.border,
      color: BRAND.ink, fontSize: 14, background: BRAND.canvas, borderRadius: 12, lineHeight: 1.6, overflowWrap: 'anywhere' } },
    h('div', { style: { ...row, justifyContent: 'space-between' } },
      h('strong', { role: 'status', style: { color: state.block ? BRAND.signal : BRAND.ink } }, state.label),
      button('刷新任务', refresh)),
    state.hint ? h('p', { style: muted }, state.hint) : null,
    task.pending?.map(card => h(Interaction, { key: JSON.stringify([identity.sessionId, card.runId, card.id, card.revision, card.draftId]),
      card, identity: { ...identity, invocationId: task.invocationId }, refresh, focus })),
    task.answer ? h('div', null, h('strong', null, '本轮云端回复'),
      h('div', { style: { whiteSpace: 'pre-wrap', maxHeight: 300, overflow: 'auto' } }, task.answer)) : null,
    task.status === 'unconfirmed' && !acknowledged ? h('div', { style: row }, button('我已核对，允许发送新消息', acknowledge)) : null,
    task.invocationId ? h('small', { style: muted }, '任务 ID · ', task.invocationId) : null);
  };
}
