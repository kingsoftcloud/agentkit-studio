// The Host owns submission, retries and cancellation. Only acknowledge a
// follow-up once the Host has actually put it in the current turn's inbox.
function waitingStep({ timeline, legacy }) {
  const turn = timeline.turns.get(timeline.turnOrder.at(-1));
  const step = turn?.steps.at(-1);
  if (turn?.status !== 'open' || step?.status !== 'open' || legacy.runningCalls.length) return;
  const assistant = step.data.get('assistant-step');
  if (assistant && (assistant.status !== 'running' || assistant.blocks.length)) return;
  return step.start?.seq;
}

export function createTurnWaitStatus({ createElement: h, useEffect, useState }) {
  const notice = text => h('div', { role: 'status', style: {
    boxSizing: 'border-box', width: 'calc(100% - 32px)', maxWidth: 'var(--dsh-composer-card-max-width)',
    margin: '0 auto', padding: '4px 16px', fontSize: '12px', lineHeight: 1.5, opacity: 0.8,
  } }, text);

  function SlowStep() {
    const [slow, setSlow] = useState(false);
    useEffect(() => {
      const timer = setTimeout(() => setSlow(true), 30_000);
      return () => clearTimeout(timer);
    }, []);
    return slow ? notice('当前步骤已等待 30 秒以上，暂未收到回复。') : null;
  }

  return function TurnWaitStatus({ sessionId, useSession, useProjection, useChat }) {
    const running = useSession(s => s.running && s.openState === 'open' && !s.removed);
    const pending = useProjection('inbox', inbox =>
      inbox?.['next-step']?.some(item => item?.source?.kind === 'user'));
    const step = useChat?.(waitingStep);
    if (!running) return null;
    if (pending) return notice('已收到补充消息，等当前步骤结束后处理，无需重发。');
    return step == null ? null : h(SlowStep, { key: sessionId + ':' + step });
  };
}
