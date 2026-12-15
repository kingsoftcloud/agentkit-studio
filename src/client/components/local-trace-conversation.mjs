import { attributes, canShowEventBody, hasEventBody, isTurnTextEvent, matchesEventTurn } from './local-trace-event-data.mjs';

export function createLocalTraceConversation(React, hostRemote) {
  const { createElement: h, useEffect, useState } = React;

  // One lookup per view serves its expanded events or selected Span.
  function useTraceConversation(traceId, agentId, enabled = true) {
    const [conversation, setConversation] = useState(null);
    const [failed, setFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
      if (!enabled || !traceId || !agentId) return;
      const controller = new AbortController();
      setFailed(false);
      async function load() {
        try {
          const result = await hostRemote.traceConversation(traceId, agentId, controller.signal);
          if (result?.traceId !== traceId || result.agentId !== agentId || !Array.isArray(result.messages)) throw new Error();
          if (!controller.signal.aborted) setConversation(result);
        } catch {
          if (!controller.signal.aborted) setFailed(true);
        }
      }
      void load();
      return () => controller.abort();
    }, [traceId, agentId, enabled, attempt]);
    return { conversation: conversation && conversation.traceId === traceId && conversation.agentId === agentId ? conversation : null,
      failed, retry: () => setAttempt(n => n + 1) };
  }

  function textField(label, messages) {
    if (!messages.length) return null;
    return h('section', { className: 'ak-span-message', 'aria-label': label }, h('h4', null, label),
      messages.map((message, i) => h('div', { key: message.seq ?? i },
        h('p', { className: 'ak-span-message-text' }, message.text),
        message.truncated && h('small', null, '正文已截断。'))));
  }

  function recordedBody(source, input, data) {
    const label = input ? '输入' : data.operation === 'snapshot' ? '输出快照' : data.operation === 'append' ? '输出片段' : '输出';
    return textField(source + label, [{ text: data.text || '（空文本）', truncated: data.truncated }]);
  }

  function turnMessages({ conversation, failed, retry }, input, output, fragmentNote) {
    if (!conversation) return h('div', { className: 'ak-span-message-note', role: 'status' },
      failed ? '读取本轮正文失败。' : '正在读取本轮正文…',
      failed && h('button', { className: 'ak-trace-fact-action', type: 'button', onClick: retry }, '重试'));
    const messages = conversation.messages.filter(m => typeof m?.text === 'string' && m.text.length);
    const users = messages.filter(m => m.role === 'user'), replies = messages.filter(m => m.role === 'assistant');
    return h(React.Fragment, null,
      input && textField('本轮用户输入', users),
      fragmentNote && h('p', { className: 'ak-span-message-note' }, fragmentNote),
      output && textField('本轮最终回复', replies),
      !(input && users.length || output && replies.length)
        && h('p', { className: 'ak-span-message-note' }, output && !input ? '本机没有可关联的最终回复。' : '本机没有可关联的本轮正文。'),
      conversation.truncated && input && h('small', null, '当前仅展示部分输入记录。'));
  }

  function SpanTurnText({ node, ...turn }) {
    if (node.kind === 'AGENT' && node.span.exchange) {
      return h(React.Fragment, null,
        textField('本轮用户输入', node.span.exchange.inputs),
        textField('本轮最终回复', node.span.exchange.replies),
        node.span.summaryOnly && h('p', { className: 'ak-span-message-note' }, '仅有本轮记录，缺少分步调用信息。'));
    }
    if (['LLM', 'TOOL'].includes(node.kind) && node.span.attributes?.step) {
      const bodies = [...(node.span.inputs || []), ...(node.span.outputs || [])];
      return h(React.Fragment, null, bodies.map((body, i) =>
        h(React.Fragment, { key: i }, textField(body.label, [body]))),
        !bodies.length && h('p', { className: 'ak-span-message-note' },
          turn.failed ? '读取本轮正文失败。' : turn.conversation ? '本机没有可关联的调用正文。' : '正在读取调用正文…',
          turn.failed && h('button', { type: 'button', className: 'ak-trace-fact-action', onClick: turn.retry }, '重试')));
    }
    const root = node.name === 'run' && !node.parentId;
    const input = node.name === 'turn.input', output = node.name === 'turn.text';
    if (!root && !input && !output) return null;
    const data = attributes(node.span.attributes);
    if ((input || output) && typeof data.text === 'string') {
      return recordedBody('Span ', input, data);
    }
    if (output && node.id) {
      const body = turn.conversation?.eventBodies?.find(body => body.spanId === node.id);
      if (body) return recordedBody('会话', false, body);
    }
    const note = output && (Number.isSafeInteger(data.chars) && data.chars >= 0
      ? '此 Span 记录了 ' + data.chars + ' 个字符，未能从会话匹配对应片段。' : '本机会话没有可匹配的输出片段。');
    return turnMessages(turn, root || input, root || output, note);
  }

  function recordedEventBody(event) {
    if (event.sessionBody && !hasEventBody(event)) return recordedBody('会话', false, event.sessionBody);
    return recordedBody('事件', event.type === 'turn.input', event.payload);
  }

  function EventTurnText({ group, trace, ...turn }) {
    if (!isTurnTextEvent(group.type)) return null;
    const missing = group.events.filter(event => !canShowEventBody(event)).length;
    if (!missing) return group.events.length === 1 ? recordedEventBody(group.events[0]) : null;
    if (trace && (!trace.traceId || !trace.agentId || !group.events.every(event => matchesEventTurn(event, trace, turn.conversation?.turn)))) {
      return h('p', { className: 'ak-span-message-note' }, '本机没有可关联到此事件的正文。');
    }
    const output = group.type === 'turn.text';
    const note = output && (group.events.length === 1 ? '本机会话没有可匹配的输出片段。' : '有 ' + missing + ' 条输出记录未能从会话匹配对应片段。');
    return turnMessages(turn, !output, output, note);
  }

  return { useTraceConversation, SpanTurnText, EventTurnText, recordedEventBody };
}
