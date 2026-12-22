/** Native continuation adapters. Caller owns the original platform run lease.
 * Never resend the business prompt or re-dispatch a completed MCP call.
 * An interrupted native turn is not claimed to remain an active native turn.
 */
export async function continueCodex({ journal, runId, waitId, call, result, rpc, completion }) {
  return journal.execute(runId + ':continuation', { waitId, callId: call.callId }, async () => {
    await rpc('thread/inject_items', { threadId: call.threadId, items: [
      { type: 'function_call', call_id: call.callId, name: call.tool, arguments: JSON.stringify(call.arguments) },
      { type: 'function_call_output', call_id: call.callId, output: JSON.stringify(result) },
    ] });
    const started = await rpc('turn/start', { threadId: call.threadId, input: [], parentTurnId: call.turnId, rootTurnId: call.turnId });
    const done = await completion;
    if (done.threadId !== call.threadId || done.turn.id !== started.turn.id || done.turn.status !== 'completed')
      throw Error('NATIVE_CONTINUATION_FAILED');
    return done;
  });
}

/** DSH closes default-loop interrupted turns while reopening its session.
 * Continue using an internal source within that same session. UI integration
 * must group this continuation under the original platform run, not a user send.
 */
export async function continueDeepSeek({ journal, runId, waitId, callId, result, agent, createMessage, flush }) {
  return journal.execute(runId + ':continuation', { waitId, callId }, async () => {
    agent.followup(createMessage({ source: { kind: 'mcp-oauth' }, content: [
      { type: 'text', text: `Result of pending ${callId}: ${JSON.stringify(result)}` },
    ] }));
    await agent.whenIdle();
    if (await flush(agent.session) !== true) throw Error('CONTINUATION_NOT_DURABLE');
    const end = agent.session.snapshotEvents().findLast(event => event.type === 'turn/end');
    if (end?.data?.reason?.kind !== 'completed') throw Error('NATIVE_CONTINUATION_FAILED');
    return { completed: true, nativeTurn: end.data.turn };
  });
}
