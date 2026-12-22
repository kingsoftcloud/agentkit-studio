import { randomUUID } from 'node:crypto';
import { recordCodexObservation } from './codex-observation.mjs';

export const CODEX_TOOL_EVENT = 'agentkit/codex-tool';

/**
 * Codex commandExecution items own the lifecycle, but their `aggregatedOutput`
 * is sanitized for sandbox denials ("Command denied by sandbox"). The
 * model-visible `function_call_output` from the opt-in raw Responses events
 * carries the actual executor output, so command results take their content from
 * it whenever it is available. Raw events also cover exec startup errors that
 * never produce a commandExecution item. Never expose message/reasoning items.
 */
// Codex's unified exec surface: `exec_command` starts a command and
// `write_stdin` continues one that already yielded its session. Both return the
// same leading metadata, so both must be observed or a continued command loses
// its output and the turn stalls on the missing result.
const CODEX_COMMAND_TOOLS = new Set(['exec_command', 'write_stdin']);

export function createCodexCommandFallback(runtime = 'codex') {
  const calls = new Map(), native = new Map();
  return {
    observeRaw(item) {
      if (!item?.call_id) return;
      if (item.type === 'function_call' && CODEX_COMMAND_TOOLS.has(item.name) && (!item.namespace || item.namespace === 'functions')) {
        if (!calls.has(item.call_id)) calls.set(item.call_id, { arguments: item.arguments, name: item.name });
      } else if (item.type === 'function_call_output' && calls.has(item.call_id)) {
        calls.get(item.call_id).output = item.output;
      }
    },
    observeNative(chunk) {
      if (chunk?.type === 'tool') native.set(chunk.id, chunk.phase);
    },
    rawOutput(id) {
      const output = calls.get(id)?.output;
      return typeof output === 'string' ? output : undefined;
    },
    *flush() {
      for (const [id, call] of calls) {
        const phase = native.get(id);
        if (phase === 'completed' || phase === 'failed') continue;
        const text = typeof call.output === 'string' ? call.output : '';
        // Parse only the executor's leading metadata, not command stdout which
        // may itself contain text such as "Process exited with code 1".
        const exited = /^(?:Chunk ID: [^\n]+\n)?Wall time: [^\n]+\nProcess exited with code (-?\d+)\n/.exec(text);
        // A command that outlives its yield budget is not a failure: Codex
        // answers "Process running with session ID <n>" and keeps the process
        // alive so the model continues it by session id. Treating that as an
        // unknown outcome aborted the whole turn, which is why every command
        // longer than the 30s yield budget surfaced as a 300s run failure.
        const running = /^.*?Process running with session ID (\d+)\n/m.exec(text);
        const exitCode = exited ? Number(exited[1]) : null;
        const sessionId = running ? Number(running[1]) : null;
        const rejected = /^exec_command failed:|^Error parsing function call:/.test(text);
        const known = exitCode !== null || rejected || sessionId !== null;
        const failed = rejected || (sessionId === null && (exitCode === null || exitCode !== 0));
        const status = sessionId !== null ? 'running' : known ? (failed ? 'failed' : 'completed') : 'unknown';
        const tool = { type: 'tool', id, name: call.name === 'write_stdin' ? `${runtime}/write_stdin` : `${runtime}/command`, arguments: call.arguments ?? {} };
        if (!phase) yield { ...tool, phase: 'started' };
        yield { ...tool, phase: failed ? 'failed' : 'completed', result: {
          content: [{ type: 'text', text }],
          structuredContent: { status, exitCode, ...(sessionId !== null ? { sessionId } : {}), source: 'codex-raw-command-result' },
        }, ...(failed ? { error: {
          code: known ? 'CODEX_TOOL_FAILED' : 'CODEX_TOOL_OUTCOME_UNKNOWN',
          message: known ? `Codex 命令执行失败${exitCode !== null ? `（exit ${exitCode}）` : ''}` : '未收到 Codex 命令的确定执行状态；请查看返回结果。',
        } } : {}) };
      }
      calls.clear(); native.clear();
    },
  };
}

/** Public App Server ThreadItem facts; Codex remains the executor.
 * `output` is the model-visible function_call_output for command items, which
 * replaces the sanitized aggregatedOutput when present. */
export function codexItemToolChunk(item, phase, runtime = 'codex', output, itemTime) {
  if (!item?.id || !['mcpToolCall', 'commandExecution', 'fileChange'].includes(item.type)) return null;
  const command = item.type === 'commandExecution', files = item.type === 'fileChange';
  const failed = item.status !== 'completed' || Boolean(item.error || item.result?.isError)
    || (command && typeof item.exitCode === 'number' && item.exitCode !== 0);
  const result = command ? {
    content: [{ type: 'text', text: String(output ?? item.aggregatedOutput ?? '') }],
    structuredContent: { status: item.status, exitCode: item.exitCode ?? null, durationMs: item.durationMs ?? null },
  } : files ? { structuredContent: { status: item.status, changes: item.changes || [] } } : item.result ?? null;
  return { type: 'tool', phase: phase === 'started' ? 'started' : failed ? 'failed' : 'completed',
    ...(Number.isSafeInteger(itemTime) && { itemTime }),
    id: String(item.id), name: command ? `${runtime}/command` : files ? `${runtime}/file-change` : `${item.server}/${item.tool}`,
    arguments: command ? { command: item.command, cwd: item.cwd } : files ? { changes: item.changes || [] } : item.arguments ?? {},
    ...(phase === 'started' ? {} : { result, ...(failed ? { error: item.error || { message: `Codex ${item.type}: ${item.status}${command && item.exitCode != null ? ` (exit ${item.exitCode})` : ''}` } } : {}) }),
  };
}

/** Native model observations and optional tool cards; neither dispatches DSH tools. */
export function createCodexToolRecorder(session, { label = 'Codex', code = 'CODEX', recordModelContext = false } = {}) {
  if (typeof session?.append !== 'function') return null;
  const runId = randomUUID();
  const callId = id => id ? runId + ':' + id : undefined;
  const calls = new Map();
  let turnStartedAt, modelIndex = 1;
  return {
    callId,
    startTurn(time) { turnStartedAt = time; },
    finishModel() { modelIndex++; },
    record(chunk) {
      if (chunk?.type !== 'tool' || !chunk.id || !chunk.name) return false;
      const key = String(chunk.id);
      const previous = calls.get(key);
      if (previous?.settled || (previous && chunk.phase === 'started')) return true;
      if (!['started', 'completed', 'failed'].includes(chunk.phase)) return false;
      const args = chunk.arguments ?? previous?.arguments ?? {};
      const data = {
        callId: callId(key), name: String(chunk.name), phase: chunk.phase,
        // Command output can arrive at turn end. Retain the native item clock,
        // independently of when its user-visible card can be committed.
        ...(turnStartedAt && { turnStartedAt, modelIndex: previous?.modelIndex ?? modelIndex,
          itemTime: chunk.itemTime ?? Date.now() }),
        arguments: typeof args === 'string' ? args : JSON.stringify(args),
        ...(chunk.phase === 'started' ? {} : {
          content: toolContent(chunk.result),
          ...(chunk.phase === 'failed' ? { error: { name: 'ToolError', code: chunk.error?.code === 'CODEX_TOOL_OUTCOME_UNKNOWN' ? `${code}_TOOL_OUTCOME_UNKNOWN` : `${code}_TOOL_FAILED`, reason: String(chunk.error?.message || `${label} 工具执行失败`) } } : {}),
        }),
      };
      const observationSeq = recordModelContext ? recordCodexObservation(session, data, previous?.observationSeq) : undefined;
      calls.set(key, { ...data, observationSeq, settled: chunk.phase !== 'started' });
      session.append(CODEX_TOOL_EVENT, data, { ignorable: true });
      return true;
    },
    close() {
      for (const call of calls.values()) {
        if (call.settled) continue;
        const data = {
          callId: call.callId, name: call.name, arguments: call.arguments,
          phase: 'failed', content: [{ type: 'text', text: `运行已结束，未收到 ${label} 的工具完成结果；实际执行结果尚未确认。` }],
          error: { name: 'Interrupted', code: `${code}_TOOL_OUTCOME_UNKNOWN` },
        };
        if (recordModelContext) call.observationSeq = recordCodexObservation(session, data, call.observationSeq);
        session.append(CODEX_TOOL_EVENT, data, { ignorable: true });
        call.settled = true;
      }
    },
  };
}

/** Project remotely executed Responses calls into the same persisted tool cards. */
export function createResponsesToolRecorder(session, traceTool, { render = true } = {}) {
  const recorder = render ? createCodexToolRecorder(session, { label: '云端', code: 'CLOUD' }) : null;
  const consume = !render || Boolean(recorder);
  const calls = new Map();
  const items = new Map();
  return {
    observe(event) {
      const type = event.type || event.event;
      const item = event.item;
      if (type === 'response.output_item.added' && item?.type === 'function_call' && item.call_id && item.name) {
        if (!calls.has(item.call_id)) {
          const call = { id: item.call_id, name: item.name, arguments: item.arguments };
          calls.set(call.id, call);
          if (item.id) items.set(item.id, call);
          traceTool?.('tool.started', { callId: call.id, name: call.name });
          recorder?.record({ type: 'tool', ...call, phase: 'started' });
        }
        return consume;
      }
      if (type === 'response.function_call_arguments.done') {
        const call = items.get(event.item_id);
        if (call && typeof event.arguments === 'string') call.arguments = event.arguments;
        return consume;
      }
      if (type === 'response.output_item.done' && item?.type === 'function_call') {
        // This closes the call item. The separate result carries the execution outcome.
        const call = calls.get(item.call_id);
        if (call && typeof item.arguments === 'string') call.arguments = item.arguments;
        return consume;
      }
      if (type === 'response.tool_result') {
        const call = calls.get(event.call_id);
        const phase = event.is_error === true ? 'failed' : 'completed';
        traceTool?.(`tool.${phase}`, { callId: event.call_id, name: call?.name });
        if (call) recorder?.record({ type: 'tool', ...call, phase, result: { content: event.output } });
        return consume;
      }
      return false;
    },
    close() { recorder?.close(); },
  };
}

function toolContent(result) {
  const content = result?.content || result?.contentItems;
  const blocks = Array.isArray(content) ? content.map(item => ({ type: 'text', text: typeof item?.text === 'string' ? item.text : JSON.stringify(item) })) : [];
  if (result?.structuredContent != null) blocks.push({ type: 'text', text: JSON.stringify(result.structuredContent, null, 2) });
  if (!blocks.length && result != null) blocks.push({ type: 'text', text: JSON.stringify(result, null, 2) });
  return blocks.map(block => ({ ...block, text: block.text.length > 100_000 ? `${block.text.slice(0, 100_000)}\n[展示内容已截断]` : block.text }));
}
