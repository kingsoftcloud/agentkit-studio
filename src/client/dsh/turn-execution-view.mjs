import { normalizeFailureStage, traceIdentifier, TURN_EXECUTION_EVENT } from '../../cloud-chat-contract.mjs';
import { createRunFailureDetails } from '../components/run-failure-details.mjs';

const KIND = 'agentkit-turn-execution';
const locations = { local: '本机', cloud: '云端', none: '待确认' };
const outcomes = { completed: '已完成', failed: '失败', canceled: '已取消' };

function receipt(event) {
  if (event?.type !== TURN_EXECUTION_EVENT || event.ignorable !== true || !Number.isSafeInteger(event.seq)) return null;
  const data = event.data || {};
  if (!traceIdentifier(data.traceId) || !traceIdentifier(data.runId) || !Object.hasOwn(locations, data.executionLocation)
    || !Object.hasOwn(outcomes, data.status)) return null;
  return { traceId: data.traceId, sessionId: traceIdentifier(data.sessionId), runId: data.runId, executionLocation: data.executionLocation, status: data.status,
    requestId: traceIdentifier(data.requestId), failureStage: normalizeFailureStage(data.failureStage),
    errorCode: traceIdentifier(data.errorCode) };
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
    return h('div', { className: 'ak-turn-execution', 'data-studio-turn-execution': data.executionLocation,
      'data-session-id': data.sessionId, 'data-run-id': data.runId, 'data-run-status': data.status, 'data-trace-id': data.traceId },
      h('span', null, `执行位置 · ${locations[data.executionLocation]} · ${outcomes[data.status]}`),
      data.errorCode ? h('code', null, data.errorCode) : null,
      data.status === 'failed' ? h(FailureDetails, { requestId: data.requestId, failureStage: data.failureStage }) : null);
  }
  const dispose = ctx.uiConversation.events.register(turnExecutionDefinition);
  const renderer = ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({ name: 'conversation.chat.node', key: KIND }, View));
  return () => { renderer(); dispose(); };
}
