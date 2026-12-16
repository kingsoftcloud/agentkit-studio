import { scheduleIcon } from './cloud-automation.mjs';

// This is a read-only receipt. An interactive retry must start a new
// conversation and leave the text as a draft for the user to review.
export function createScheduleSession({ createElement: h, useState, useEffect }, hostRemote) {
  return function ScheduleSession({ item, agentId, taskPrompt, showResult, onNewChat, busy, onEdit }) {
    const { taskId, occurrenceId, sessionId, commandId, errorCode } = item;
    const [panel, setPanel] = useState('');
    const open = Boolean(panel);
    const [result, setResult] = useState(null);
    const [retry, setRetry] = useState(0);
    const interaction = errorCode === 'interaction_required';
    const canRead = !!(sessionId && commandId && occurrenceId && hostRemote.scheduleOccurrenceSession);
    useEffect(() => {
      if (!open || !canRead) return;
      const controller = new AbortController();
      setResult(null);
      hostRemote.scheduleOccurrenceSession(taskId, agentId, occurrenceId, controller.signal).then(session => {
        if (controller.signal.aborted) return;
        if (session?.sessionId !== sessionId || session.occurrenceId !== occurrenceId || !Array.isArray(session.messages)) {
          setResult({ error: true });
        } else setResult(session);
      }).catch(() => { if (!controller.signal.aborted) setResult({ error: true }); });
      return () => controller.abort();
    }, [open, canRead, agentId, taskId, occurrenceId, sessionId, retry]);
    if (!canRead && !interaction) return null;
    const question = result?.question;
    const original = result?.messages?.find(row => row.role === 'user')?.text;
    const reply = result?.messages?.findLast(row => row.role === 'assistant')?.text;
    const button = (label, onClick, props) => h('button', {
      type: 'button', className: 'af-btn', 'data-size': 'sm', onClick, ...props,
    }, props?.['data-action'] === 'chat' && scheduleIcon(h, 'chat', 14), label,
    props?.['data-action'] === 'draft' && scheduleIcon(h, 'next', 14));
    const toggle = (id, label) => button((panel === id ? '收起' : '查看') + label,
      () => setPanel(panel === id ? '' : id), { 'aria-expanded': panel === id, 'data-action': id });
    return h('div', { className: 'studio-schedule-session' },
      h('div', { className: 'studio-schedule-actions' },
        canRead && showResult && toggle('result', '执行结果'),
        canRead && toggle('chat', '会话'),
        interaction && onNewChat && button('在新对话中处理', () => onNewChat(original || taskPrompt), {
          'data-action': 'draft', disabled: busy, title: '将任务填入此云端 Agent 的新对话，补充信息后再发送。',
        }),
        interaction && onEdit && button('编辑任务', onEdit, { 'data-variant': 'ghost' })),
      open && canRead && h('section', {
        key: panel, className: 'studio-schedule-transcript', 'aria-label': panel === 'result' ? '本次执行结果' : '本次执行的云端会话',
      },
        !result ? h('span', { role: 'status' }, '正在读取会话…')
          : result.error ? h('div', { role: 'alert' }, '暂时无法读取这次会话。', button('重试', () => setRetry(retry + 1)))
            : panel === 'result' ? h('p', null, reply || '本次执行尚无可显示的文本回复。')
            : h('div', null,
              question && h('div', { className: 'studio-schedule-question' },
                h('strong', null, '当时的提问'), h('p', null, question.text),
                question.options.length > 0 && h('ul', null, question.options.map((option, index) => h('li', { key: index }, option)))),
              !question && !result.messages.length && h('span', null, '没有可显示的本次会话消息。'),
              result.messages.map((message, index) => h('div', { key: index },
                h('strong', null, message.role === 'user' ? '任务原文' : 'Agent 回复'), h('p', null, message.text)))),
        interaction && onNewChat && h('p', { className: 'af-note' },
          original ? '新对话只填入本次任务原文，补充信息后再发送。' : '新对话会填入当前任务的提示词，请核对后再发送。')));
  };
}
