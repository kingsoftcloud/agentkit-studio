import { normalizeFailureStage, traceIdentifier, TURN_EXECUTION_EVENT } from '../../cloud-chat-contract.mjs';
import { createRunFailureDetails } from '../components/run-failure-details.mjs';

const KIND = 'agentkit-turn-execution';

function receipt(event) {
  if (event?.type !== TURN_EXECUTION_EVENT || event.ignorable !== true || !Number.isSafeInteger(event.seq)) return null;
  const data = event.data || {};
  if (data.status !== 'failed' || !traceIdentifier(data.traceId) || !traceIdentifier(data.runId)) return null;
  const requestId = traceIdentifier(data.requestId), errorCode = traceIdentifier(data.errorCode);
  const failureStage = normalizeFailureStage(data.failureStage);
  return requestId || errorCode || failureStage ? { traceId: data.traceId, requestId, errorCode, failureStage } : null;
}

export const turnExecutionDefinition = {
  kind: KIND, target: 'chat',
  match(event) { const data = receipt(event); return data ? { id: data.traceId, role: 'start' } : null; },
  start(_context, match) { return match; },
  buildViewNode({ state, key, id, current }) {
    if (!state) return null;
    const previous = current.get('chat');
    if (previous?.anchorSeq === state.event.seq && previous.location === state.location) return previous;
    return { key, id, kind: KIND, target: 'chat', anchorSeq: state.event.seq, location: state.location,
      visibility: 'visible', data: receipt(state.event) };
  },
};

export function mountTurnExecutionView(ctx, React) {
  const { createElement: h } = React;
  const FailureDetails = createRunFailureDetails({ React });
  function View({ node }) {
    const data = node.data;
    return h('div', { className: 'ak-turn-execution' },
      data.errorCode ? h('code', null, data.errorCode) : null,
      h(FailureDetails, { requestId: data.requestId, failureStage: data.failureStage }));
  }
  const dispose = ctx.uiConversation.events.register(turnExecutionDefinition);
  const renderer = ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({ name: 'conversation.chat.node', key: KIND }, View));
  return () => { renderer(); dispose(); };
}
