import { randomUUID } from 'node:crypto';
import { bindDshInvocationContext } from './dsh-invocation-context.mjs';
import { nativeCodexUsage } from './codex-usage.mjs';
/**
 * DSH LLM adapter for Studio-owned Agent revisions.
 *
 * The adapter keeps the official DSH Session/Conversation renderer and durable
 * event loop in charge. Studio only translates the assembled DSH request into
 * the AgentEngine/local-runtime stream and back into DSH text chunks.
 */
import { prepareLocalResourceContext, writeBoundMemory } from '../local-runtime.mjs';
import { studioCodexReasoningWire } from '../model-reasoning.mjs';
import { readSse } from '../sse.mjs';
import { streamDshLocalResponse } from './dsh-local-response.mjs';
import { CODEX_PROVIDER } from './codex-models.mjs';
import { HARNESS_SERVICE_MODEL_PROVIDER, NATIVE_ENGINE_EVENT, NATIVE_ENGINE_TEXT, NATIVE_ENGINE_TOOL_DRAFT, resolveWorkspaceHarnessModel } from './native-engine-runtime.mjs';
import { dshModelFailure } from '../model-failure.mjs';
import { dshUsageTotals, startDesktopRun } from '../telemetry/host-run.mjs';
import { createCodexToolRecorder, createResponsesToolRecorder } from './codex-tool-events.mjs';
import { gatewayHistory, isDshUserInput, isDshAgentNotice, textOf } from './dsh-messages.mjs';
import { nativeSessionRunOptions } from './dsh-native-run.mjs';
import { assertStudioRuntimeType, assertStudioRunBinding, isProcessRuntimeType } from '../runtime-contract.mjs';
import { resolveRuntimeBridge } from '../host/runtime-bridge.mjs';
import { createStudioWebTools } from './studio-public-web.mjs';
import { createUserQuestionTool } from './user-question-tool.mjs';
import { hasManagedApprovalRun, hasManagedRun, requestManagedApproval } from '../managed-runtime-approval.mjs';
import { ksxcChatFailure } from '../ksxc-auth-env.mjs';
import { cloudRouteUnavailable, cloudStreamGuard, MANAGED_CLOUD_MODEL, MANAGED_KSXC_MODEL, traceIdentifier } from '../cloud-chat-contract.mjs';
const ROUTE = 'agentkit-studio';
/**
 * Agent preset scopes dispatch `agent/request` before the root Agent loop
 * calls `llm.stream`. Keep the selected scope's transport context across that
 * boundary without exposing a Studio-specific model in the native picker.
 */
export function bindDshAgentRoute(sessionId, binding = {}, owner, scope) {
  const id = String(sessionId || '').trim();
  if (!id) return () => {};
  const runtime = String(binding.runtime || 'harness').trim();
  const local = binding.local === true;
  const buildId = String(binding.buildId || '').trim();
  const revision = Number(binding.agentRevision);
  if (local && !isProcessRuntimeType(runtime) && buildId && (!Number.isInteger(revision) || revision < 1)) {
    throw Object.assign(new Error('冻结 DSH Build 路由必须绑定正整数 Agent revision'), { code: 'RUN_IDENTITY_INVALID' });
  }
  const route = {
    agentId: String(binding.agentId || '').trim(),
    source: String(binding.source || '').trim(),
    agent: binding.agent,
    runtimeRecord: binding.runtimeRecord,
    runtime,
    local,
    buildId,
    agentRevision: binding.agentRevision,
    cloudVersionId: binding.cloudVersionId,
    toolAdapter: binding.toolAdapter,
    nativeTools: binding.nativeTools === true,
  };
  return resolveRuntimeBridge(owner).bindRoute(id, route, scope);
}
export function unbindDshAgentRoutes(agentId, owner) {
  resolveRuntimeBridge(owner).unbindAgentRoutes(agentId);
}
/**
 * Publish the Host-owned bridge to preset-scoped DSH plugins. The plugin uses
 * the `llm/stream` waterfall, so the durable DSH request keeps its original
 * provider/model (and the native model picker stays truthful) while only the
 * actual transport call is delegated to Studio.
 */
export function setDshRuntimeAdapter(adapter, owner) {
  return resolveRuntimeBridge(owner).setAdapter(adapter);
}
/**
 * Install the Host-owned executor used by the public DSH ToolRegistry bridge.
 * The registry lives in the DSH loop, while MCP credentials and transports
 * remain private to the Studio Host process.
 */
export function setDshResourceToolExecutor(executor, owner) {
  return resolveRuntimeBridge(owner).setResourceToolExecutor(executor);
}
export async function executeDshResourceTool(input = {}, owner) {
  return resolveRuntimeBridge(owner).executeResourceTool(input);
}
export function streamDshRuntime(options, { agentId, runtime, local, buildId, agentRevision, cloudVersionId, toolAdapter, nativeTools } = {}, owner, studioTurn) {
  const id = String(agentId || '').trim();
  if (!id) throw new Error('AgentKit Studio runtime bridge is unavailable');
  const runtimeType = assertStudioRuntimeType(runtime || 'harness');
  const sessionId = String(options.sessionId || '').trim();
  const frozenDshBuild = local === true && !isProcessRuntimeType(runtimeType) && Boolean(String(buildId || '').trim());
  const runId = String(options.runId || options.turnId || options.requestId || (frozenDshBuild ? `run_${randomUUID()}` : '')).trim();
  if (frozenDshBuild) {
    assertStudioRunBinding({ agentId: id, buildId, revision: agentRevision, sessionId, runId }, { agentId: id, sessionId });
  } else if (runId) {
    assertStudioRunBinding({ agentId: id, buildId, revision: agentRevision, sessionId, runId }, { agentId: id, sessionId });
  }
  const mode = local === true ? 'local' : 'cloud';
  return resolveRuntimeBridge(owner).stream(options, scoped => ({
    ...scoped,
    ...(runId ? { runId } : {}),
    studioSelectedModel: options.model,
    ...(options.provider === CODEX_PROVIDER ? { studioCodexModel: options.model } : {}),
    model: `${mode}:${id}`,
    studioRuntime: runtimeType,
    ...(buildId ? { buildId } : {}),
    ...(agentRevision ? {agentRevision} : {}),
    ...(cloudVersionId ? { cloudVersionId } : {}),
    ...(toolAdapter ? { studioToolAdapter: toolAdapter } : {}),
    ...(nativeTools ? { studioNativeTools: true } : {}),
    ...(studioTurn ? { studioTurn } : {}),
  }));
}
async function* observeTurn(start, turn, local) {
  // Usage frames are snapshots of this model request.
  let usage;
  try {
    for await (const chunk of start()) {
      if (turn.reportsLocalRun && chunk?.type === 'usage') usage = dshUsageTotals(chunk.usage) ?? usage;
      if (chunk?.type === 'finish' && chunk.reason?.kind === 'error') turn.failure(chunk.reason.failure);
      if (local && (chunk?.type === 'block-start' || chunk?.type === 'text-delta'
        || chunk?.type === 'finish' && ['stop', 'tool-calls', 'max-tokens'].includes(chunk.reason?.kind))) turn.local();
      yield chunk;
    }
  } catch (error) {
    turn.failure(error);
    throw error;
  } finally {
    if (usage) turn.addLocalUsage(usage);
  }
}
/** A single Host waterfall owns transport selection; unrelated LLM calls
 * (including titles) retain their original adapter and credentials. */
export function routeDshRuntime(options, next, owner, requestOrigin, { cloudAgentIdForSession, turnObservation } = {}) {
  const route = resolveRuntimeBridge(owner).getRoute(options?.sessionId);
  const cloudAgentId = cloudAgentIdForSession?.(options?.sessionId);
  // A title request carries the same SessionId as the business loop. The
  // running Host supplies DSH's object-identity marker; copied options or a
  // caller-authored `purpose`/metadata field cannot grant execution authority.
  if ((!route && !cloudAgentId && !turnObservation) || (requestOrigin && !requestOrigin(options))) return next();
  if (cloudAgentId && (!route || route.local || route.agentId !== cloudAgentId)) {
    const error = cloudRouteUnavailable();
    turnObservation?.failure(options.sessionId, error);
    throw error;
  }
  const turn = turnObservation?.forRequest(options.sessionId, route);
  turn?.stage(route?.local === false ? 'routing' : 'model');
  const bypass = !route || options.provider === 'ksxc' && route.local && route.runtime === 'dsh-native' && !route.buildId;
  const start = bypass ? next : () => streamDshRuntime(options, route, owner, turn);
  return turn ? observeTurn(start, turn, route?.local !== false) : start();
}
function isUserInput(message, includeTeamMessages = false) {
  return isDshUserInput(message) || (includeTeamMessages && isDshAgentNotice(message));
}

function lastUser(messages, includeTeamMessages = false) {
  const reversed = [...(Array.isArray(messages) ? messages : [])].reverse();
  return reversed.find(message => isUserInput(message, includeTeamMessages))
    || (includeTeamMessages ? reversed.find(message => message?.role === 'user') : undefined);
}

function cloudCancelledError(reason) {
  const detail = reason instanceof Error ? reason.message : String(reason || '');
  return Object.assign(new Error(detail && detail !== 'This operation was aborted' ? `云端 Agent 运行已取消：${detail}` : '云端 Agent 运行已取消'), {
    code: 'CLOUD_RUN_CANCELLED',
  });
}

async function* parseSse(body, signal) {
  if (signal?.aborted) throw cloudCancelledError(signal.reason);
  if (!body) return;
  const reader = body.getReader?.();
  if (!reader) return;
  const abort = () => { try { void reader.cancel?.(signal.reason); } catch {} };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    const chunks = {
      async *[Symbol.asyncIterator]() {
        for (;;) {
          if (signal?.aborted) throw cloudCancelledError(signal.reason);
          const { done, value } = await reader.read();
          if (signal?.aborted) throw cloudCancelledError(signal.reason);
          if (done) break;
          yield value;
        }
      },
    };
    yield* readSse(chunks, { repairDetachedResponseEvents: true });
  } catch (error) {
    if (signal?.aborted) throw cloudCancelledError(signal.reason);
    if (error instanceof SyntaxError) throw Object.assign(new Error('云端 Agent 流包含无效事件'), { code: 'CLOUD_STREAM_INVALID' });
    if (error?.code === 'UPSTREAM_STREAM_TRUNCATED') throw Object.assign(new Error('云端 Agent 流在事件结束前断开'), { code: 'CLOUD_STREAM_INCOMPLETE' });
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort);
    // A lifecycle terminal frame can precede the HTTP EOF by an arbitrary
    // delay. Release the unread transport without issuing a remote CancelRun.
    try { void reader.cancel().catch(() => {}); } catch {}
    try { reader.releaseLock?.(); } catch {}
  }
}

function createChunkState() {
  return {
    currentKind: '', currentPhase: '', currentIndex: -1, currentText: '', nextIndex: 0,
    toolNames: new Map(), toolStarted: new Set(), lastTextByKind: new Map(), finished: false,
  };
}

function closeCurrentBlock(state) {
  if (!state.currentKind || state.currentIndex < 0) return [];
  const index = state.currentIndex;
  const block = { type: state.currentKind, text: state.currentText };
  state.lastTextByKind.set(state.currentKind, state.currentText);
  state.currentKind = '';
  state.currentPhase = '';
  state.currentIndex = -1;
  state.currentText = '';
  return [{ type: 'block-end', index, block }];
}

function closeBlock(state, kind) {
  if (state.currentKind !== kind) return [];
  return closeCurrentBlock(state);
}

function appendBlock(state, kind, value, phase = '') {
  const text = String(value || '');
  if (!text) return [];
  const frames = [];
  if (state.currentKind !== kind || state.currentPhase !== phase) {
    frames.push(...closeCurrentBlock(state));
    const index = state.nextIndex++;
    state.currentKind = kind;
    state.currentPhase = phase;
    state.currentIndex = index;
    state.currentText = '';
    frames.push({ type: 'block-start', index, blockType: kind });
  }
  state.currentText += text;
  state.lastTextByKind.set(kind, state.currentText);
  frames.push({ type: kind === 'reasoning' ? 'reasoning-delta' : 'text-delta', index: state.currentIndex, text });
  return frames;
}

function appendSnapshot(state, kind, value) {
  const text = String(value || '');
  if (!text) return [];
  const previous = state.lastTextByKind.get(kind) || '';
  if (text === previous) return [];
  if (text.startsWith(previous)) return appendBlock(state, kind, text.slice(previous.length));
  if (state.currentKind === kind && state.currentText === previous) {
    // The provider's done/replace event is authoritative. Update the open
    // block without emitting the same full snapshot as a second delta.
    state.currentText = text;
    state.lastTextByKind.set(kind, text);
    return [];
  }
  return [...closeCurrentBlock(state), ...appendBlock(state, kind, text)];
}

function finishBlocks(state, kind = 'stop') {
  if (state.finished) return [];
  state.finished = true;
  return [...closeCurrentBlock(state), { type: 'finish', reason: { kind } }];
}

function appendNativeToolCall(state, call) {
  const id = String(call?.id || '').trim();
  const name = String(call?.name || '').trim();
  if (!id || !name) return [];
  const index = state.nextIndex++;
  return [
    ...closeCurrentBlock(state),
    { type: 'block-start', index, blockType: 'tool-call' },
    { type: 'tool-call-delta', index, id, name, argumentsDelta: String(call.arguments || '{}') },
    { type: 'block-end', index, block: { type: 'tool-call', id, name, arguments: String(call.arguments || '{}') } },
  ];
}

async function* codexFrames(codexRuntime, options, onChunk, toolRecorder, recordEnginePresentation) {
  const state = createChunkState();
  const usage = { inputTokens: 0, outputTokens: 0 };
  let engineAttempt = null;
  for await (const chunk of codexRuntime.stream(options)) {
    if (chunk?.type === 'usage') {
      for (const [key, value] of Object.entries(chunk.usage)) usage[key] = (usage[key] || 0) + value;
    }
    onChunk?.(chunk, usage);
    if (chunk?.type === 'usage') yield { type: 'usage', usage: nativeCodexUsage(usage) };
    else if (chunk?.type === 'engine-event') {
      const event = chunk.event;
      if (engineAttempt && (event.kind === 'effect.settled' && event.category === 'model' || event.kind === 'run.terminal')) {
        recordEnginePresentation?.({ ...chunk, settledThinkingBlock: state.currentIndex });
        yield* closeBlock(state, 'reasoning');
        engineAttempt = null;
      } else recordEnginePresentation?.(chunk);
    }
    else if (chunk?.type === 'engine-tool-draft' || chunk?.type === 'engine-text') recordEnginePresentation?.(chunk);
    else if (chunk?.type === 'engine-thinking') {
      if (engineAttempt !== chunk.attemptId) yield* closeBlock(state, 'reasoning');
      engineAttempt = chunk.attemptId;
      yield* appendBlock(state, 'reasoning', chunk.text);
    }
    else if (chunk?.type === 'reasoning') yield* appendBlock(state, 'reasoning', chunk.text, chunk.phase || 'reasoning');
    else if (chunk?.type === 'tool') {
      // Codex tool calls are already recorded as an ignorable, native Chat
      // tool-card event by the recorder. Keep that card out of the Assistant
      // reasoning stream: the DSH Chat assembler can then render the model's
      // reasoning before and after the card as separate collapsible blocks,
      // instead of showing a synthetic "工具 … 正在调用/已完成" sentence in
      // the thinking text. A recorder is present only for a real DSH Session;
      // the fallback text remains useful for transport-only callers/tests.
      if (toolRecorder?.record(chunk)) {
        yield* closeCurrentBlock(state);
        continue;
      }
      const name = String(chunk.name || 'bound tool');
      const phase = chunk.phase === 'started' ? '正在调用' : chunk.phase === 'completed' ? '已完成' : '失败';
      // Synthetic tool status has no phase: the default keeps it in place.
      yield* appendBlock(state, 'reasoning', `工具 ${name} ${phase}。`, 'reasoning');
    }
    else if (chunk?.type === 'text') yield* appendBlock(state, 'text', chunk.text);
  }
  yield* finishBlocks(state);
}

function parseLocalRecord(record, state) {
  const line = String(record).split(/\r?\n/).find(item => item.startsWith('data:'));
  if (!line) return [];
  const raw = line.slice(5).trim();
  if (!raw || raw === '[DONE]') return [];
  let event;
  try { event = JSON.parse(raw); } catch { return []; }
  const item = event?.conversationItem;
  if (item?.kind === 'error') {
    const error = new Error(String(item.payload?.message || 'AgentKit Studio 本地运行失败'));
    error.code = item.payload?.code || 'STUDIO_LOCAL_RUNTIME_FAILED';
    error.details = item.payload?.details;
    throw error;
  }
  if (event?.runtimeEvent?.event_type === 'run.failed') {
    const error = new Error('AgentKit Studio 本地运行失败');
    error.code = 'STUDIO_LOCAL_RUNTIME_FAILED';
    throw error;
  }
  if (item?.kind === 'assistant_reasoning') return appendBlock(state, 'reasoning', item.payload?.operation === 'append' ? item.payload.text : '');
  if (item?.kind === 'assistant_text') return appendBlock(state, 'text', item.payload?.operation === 'append' ? item.payload.text : '');
  if (item?.kind === 'usage') {
    state.usage ||= { inputTokens: 0, outputTokens: 0 };
    for (const [key, value] of Object.entries(item.payload.usage)) state.usage[key] = (state.usage[key] || 0) + value;
    return [{ type: 'usage', usage: nativeCodexUsage(state.usage) }];
  }
  if (item?.kind === 'tool_call') {
    const callId = String(item.payload?.callId || '');
    const name = String(item.payload?.name || 'bound tool');
    if (callId) state.toolNames.set(callId, name);
    if (item.payload?.protocol === 'dsh') return appendNativeToolCall(state, { id: callId, name, arguments: item.payload?.arguments });
    return appendBlock(state, 'reasoning', `工具 ${name} 正在调用。`);
  }
  if (item?.kind === 'tool_result') {
    const callId = String(item.payload?.callId || '');
    const name = state.toolNames.get(callId) || 'bound tool';
    const phase = item.lifecycle === 'failed' ? '失败' : '已完成';
    return appendBlock(state, 'reasoning', `工具 ${name} ${phase}。`);
  }
  if (item?.kind === 'progress' && item.payload?.status === 'tool_calls') return finishBlocks(state, 'tool-calls');
  if (event?.runtimeEvent?.event_type === 'run.completed') return finishBlocks(state);
  return [];
}

function localFrames(handler, payload, context) {
  const state = createChunkState();
  return streamDshLocalResponse(handler, payload, context, record => parseLocalRecord(record, state));
}

const changedCloudItem = () => Object.assign(new Error('云端已接收的消息内容发生变化'), { code: 'CLOUD_STREAM_ITEM_CHANGED' });

// The same Responses item may first arrive by output index, then by item ID.
// Use an explicit pair to join them, never the visible text or arrival time.
function cloudTextItems() {
  const byId = new Map(), byIndex = new Map(), numbered = new Map();
  let next = 0, highest = -1;
  function identify(id, index) {
    if (id == null && index == null) return;
    const named = byId.get(id), indexed = byIndex.get(index);
    const item = named || indexed || { key: next++ };
    if (named && indexed && named !== indexed || id != null && item.id != null && item.id !== id
      || index != null && item.index != null && item.index !== index) throw changedCloudItem();
    if (id != null) { item.id = id; byId.set(id, item); }
    if (index != null) { item.index = index; byIndex.set(index, item); }
    return item.key;
  }
  function replay(sequence, key, text, replace) {
    if (!Number.isSafeInteger(sequence) || sequence < 0) return false;
    if (sequence <= highest) {
      const prior = numbered.get(sequence);
      if (!prior || prior.key !== key || prior.text !== text || prior.replace !== replace) throw changedCloudItem();
      return true;
    }
    highest = sequence;
    numbered.set(sequence, { key, text, replace });
    // Bound the replay window. A deeper rewind cannot safely be appended.
    if (numbered.size > 512) numbered.delete(numbered.keys().next().value);
    return false;
  }
  return { identify, replay };
}

export async function* cloudFrames(body, signal, { onEvent, runtime } = {}) {
  const state = createChunkState();
  const textItems = new Map(), items = cloudTextItems();
  let activeTextKey;
  const textFrames = (kind, event, snapshot = false, done = false) => {
    const identity = items.identify(event.item_id, event.output_index);
    const text = String((done ? event.text : event.delta) || '');
    const key = JSON.stringify([kind, identity, event.content_index ?? event.summary_index ?? 0]);
    if (!done && items.replay(event.sequence_number, key, text, snapshot)) return [];
    if (identity === undefined) return [
      ...(snapshot ? appendSnapshot(state, kind, text) : appendBlock(state, kind, text)),
      ...(done ? closeBlock(state, kind) : []),
    ];
    const previous = textItems.get(key) || '';
    if (done && typeof event.text !== 'string') return activeTextKey === key ? closeBlock(state, kind) : [];
    if (snapshot && text === previous) {
      return done && activeTextKey === key ? closeBlock(state, kind) : [];
    }
    const frames = [];
    if (snapshot && textItems.has(key) && activeTextKey !== key) {
      throw changedCloudItem();
    }
    if (snapshot && !text.startsWith(previous)) {
      // A correction can replace an open block, but a late snapshot must never
      // overwrite another item's block or append an already displayed answer.
      if (activeTextKey !== key || state.currentKind !== kind || state.currentText !== previous) {
        throw changedCloudItem();
      }
      frames.push(...appendSnapshot(state, kind, text));
    } else {
      if (activeTextKey !== key) {
        frames.push(...closeCurrentBlock(state));
        activeTextKey = key;
      }
      frames.push(...appendBlock(state, kind, snapshot ? text.slice(previous.length) : text));
    }
    textItems.set(key, snapshot ? text : previous + text);
    if (done) frames.push(...closeBlock(state, kind));
    return frames;
  };
  let completed = false;
  for await (const event of parseSse(body, signal)) {
    if (signal?.aborted) throw cloudCancelledError(signal.reason);
    const type = String(event?.type || event?.event || '');
    if (await onEvent?.(event)) continue;
    if (/^response\.(failed|error)$/i.test(type) || /^error$/i.test(type)) {
      if (runtime === 'ksxc') {
        const failure = ksxcChatFailure(event?.ReasonCode, event?.error?.code, event?.response?.error?.code, event?.Message);
        if (failure) throw Object.assign(new Error(failure.message), failure);
      }
      const detail = String(event?.error?.message || event?.message || '云端 Agent 运行失败').slice(0, 500);
      throw Object.assign(new Error(detail), { code: 'CLOUD_RUN_FAILED' });
    }
    if (/^response\.incomplete$/i.test(type)) {
      throw Object.assign(new Error('云端 Agent 流未完整结束'), { code: 'CLOUD_STREAM_INCOMPLETE' });
    }
    if (/^response\.cancel(?:ed|led)$/i.test(type)) throw cloudCancelledError();
    if (/^response\.completed$/i.test(type)) {
      completed = true;
      const finalText = event.response?.output_text ?? event.output_text;
      if (typeof finalText === 'string' && !state.lastTextByKind.has('text')) yield* appendBlock(state, 'text', finalText);
      const usage = event.response?.usage || event.usage;
      if (usage && ['input_tokens', 'output_tokens'].every(key => Number.isSafeInteger(usage[key]) && usage[key] >= 0)) {
        yield { type: 'usage', usage: nativeCodexUsage({ inputTokens: usage.input_tokens, outputTokens: usage.output_tokens,
          cachedInputTokens: usage.input_tokens_details?.cached_tokens || 0, reasoningTokens: usage.output_tokens_details?.reasoning_tokens }) };
      }
      break;
    }
    const item = event?.item || event?.output_item || event?.response?.output_item || event?.data?.item || {};
    if (type === 'response.output_item.added' && ['message', 'reasoning'].includes(item.type)) {
      items.identify(item.id, event.output_index);
    }
    const callId = String(event?.call_id || event?.callId || item?.call_id || item?.callId || item?.id || '').trim();
    const toolName = String(event?.name || event?.tool_name || item?.name || item?.function?.name || item?.function?.function?.name || state.toolNames.get(callId) || '').trim();
    const itemType = String(item?.type || event?.tool_type || '').toLowerCase();
    const toolEvent = Boolean(toolName) && (itemType.includes('tool') || itemType.includes('call') || type.includes('tool') || type.includes('function_call'));
    if (toolEvent) {
      if (callId) state.toolNames.set(callId, toolName);
      const start = /output_item\.added|tool[_/.]call|function_call_arguments\.delta/i.test(type);
      const finish = /output_item\.done|tool[_/.]result|function_call_output/i.test(type);
      const failed = /fail|error/i.test(String(event?.status || item?.status || '')) || Boolean(event?.error || item?.error);
      if (start && (!callId || !state.toolStarted.has(callId))) {
        if (callId) state.toolStarted.add(callId);
        yield* appendBlock(state, 'reasoning', `工具 ${toolName} 正在调用。`);
      }
      if (finish) yield* appendBlock(state, 'reasoning', `工具 ${toolName} ${failed ? '失败' : '已完成'}。`);
      continue;
    }
    if (type.includes('reasoning_summary_text.delta')) {
      yield* textFrames('reasoning', event, event.replace === true);
    } else if (type.includes('output_text.delta')) {
      yield* textFrames('text', event, event.replace === true);
    } else if (type.includes('reasoning_summary_text.done')) {
      yield* textFrames('reasoning', event, true, true);
    } else if (type.includes('output_text.done')) {
      yield* textFrames('text', event, true, true);
    }
    else {
      const reasoning = event?.reasoning_content || event?.reasoning;
      const text = event?.delta || event?.output_text?.delta || event?.response?.output_text?.delta;
      if (reasoning) yield* appendBlock(state, 'reasoning', reasoning);
      if (text) yield* appendBlock(state, 'text', text);
    }
  }
  if (signal?.aborted) throw cloudCancelledError(signal.reason);
  if (!completed) throw Object.assign(new Error('云端 Agent 流未收到 response.completed'), { code: 'CLOUD_STREAM_INCOMPLETE' });
  yield* finishBlocks(state);
}

async function syncCodexTrace(observability, { traceId, sessionId, agentId, agentName, startedAt, status, events }) {
  if (typeof observability?.syncTrace !== 'function') return;
  await observability.syncTrace({
    traceId,
    sessionId,
    agentId,
    agentName,
    status,
    startedAt,
    completedAt: new Date().toISOString(),
    events,
  }).catch(error => console.warn('[agentkit-studio] Codex trace sync failed:', error?.message || error));
}

/** Create the one provider route mounted by the AgentKit Studio host. */
export function createDshRuntimeAdapter({ cloudClient, cloudRuntime, localHandler, codexRuntime, ksxcRuntime, ksxcDesktopUser, ksxcModelAccess, nativeEngineRuntime, publicWebSearch, publicWebFetch, resolveHarnessModel, resolveCodexModel, resolveModelMetadata, codexResourceContext, resourceAdapter, resolveResourceUser, observability, attachments, permissionModeForSession, requestNativeApproval, AdapterBase, bridge } = {}) {
  const processAdapters = new Map([['codex', codexRuntime], ['ksxc', ksxcRuntime], ['native-engine', nativeEngineRuntime]]);
  const adapter = {
    managedHarnessModel(cwd) { return nativeEngineRuntime?.managedModelSelection?.(cwd); },
    providerInfo(provider) { return { id: provider, name: 'AgentKit Studio Runtime' }; },
    async resolveModel(provider, model) {
      const resolved = typeof resolveModelMetadata === 'function' ? await resolveModelMetadata(provider, model).catch(() => null) : null;
      return { provider, id: model, name: model, modalities: resolved?.input?.includes('image') ? ['text', 'image'] : ['text'] };
    },
    async prepareCall(provider, model) {
      const metadata = await this.resolveModel(provider, model);
      return { model: metadata, stream: options => this.stream(options) };
    },
    async *stream(options = {}) {
      const routed = resolveRuntimeBridge(bridge).getRoute(options.sessionId);
      if ([MANAGED_CLOUD_MODEL, MANAGED_KSXC_MODEL].includes(options.model) && !routed) throw cloudRouteUnavailable();
      if (options.provider === CODEX_PROVIDER && !routed && !options.studioRuntime) throw Object.assign(new Error('请先绑定 Codex Agent，再选择 Codex 模型。'), { code: 'CODEX_AGENT_REQUIRED' });
      const model = String(options.model || '');
      const separator = model.indexOf(':');
      const mode = routed ? (routed.local ? 'local' : 'cloud') : separator > 0 ? model.slice(0, separator) : 'cloud';
      const agentId = routed?.agentId || (separator > 0 ? model.slice(separator + 1) : model);
      const runtime = routed?.runtime || options.studioRuntime;
      const ksxcModel = options.provider === 'ksxc';
      if (mode === 'local' && runtime === 'ksxc' && (!routed || !ksxcModel)) {
        throw Object.assign(new Error('请绑定 KSXC Agent，并从当前企业账号的模型目录选择模型。'), { code: 'KSXC_AGENT_MODEL_REQUIRED' });
      }
      const ksxcGateway = ksxcModel && runtime !== 'ksxc';
      if (ksxcGateway && (mode !== 'local' || !ksxcModelAccess || !isProcessRuntimeType(runtime))) {
        throw Object.assign(new Error('当前运行时无法使用 Studio 桌面的 KSXC 企业模型。'), { code: 'KSXC_HOST_UNAVAILABLE' });
      }
      if (mode === 'local' && runtime === 'harness') throw Object.assign(new Error('Native Harness requires the whole-turn execution port.'), { code: 'STUDIO_NATIVE_TURN_REQUIRED' });
      const toolAdapter = options.studioToolAdapter || routed?.toolAdapter;
      const nativeTools = options.studioNativeTools === true || routed?.nativeTools === true;
      const buildId = String(options.buildId || routed?.buildId || '').trim();
      const agentRevision = routed?.agentRevision || options.agentRevision;
      const toolAgent = routed?.agent || options.agent;
      const user = lastUser(options.messages, nativeTools);
      const input = textOf(user).trim();
      const hasImage = Array.isArray(user?.content) && user.content.some(block => block?.type === 'image' && block.offloaded !== true);
      if (!agentId) throw Object.assign(new Error('请先绑定 Agent，再发送消息'), { code: 'STUDIO_AGENT_REQUIRED' });
      if (!input && !hasImage) throw Object.assign(new Error('请输入文字或添加图片后发送'), { code: 'STUDIO_INPUT_REQUIRED' });
      const userId = resolveResourceUser
        ? await resolveResourceUser({ agentId, sessionId: String(options.sessionId || '') })
        : runtime === 'ksxc' ? ksxcDesktopUser : String(options.userId || options.metadata?.userId || options.user?.id || '');
      if (mode === 'local') {
        if (typeof toolAgent?.session?.id === 'string' && toolAgent.session.id.trim()) bindDshInvocationContext(toolAgent, {
          userId: runtime === 'ksxc' ? userId : String(options.userId || options.metadata?.userId || options.user?.id || 'studio-anonymous'),
          runnerType: isProcessRuntimeType(runtime) ? runtime : 'dsh-native',
        });
        // Both engines own their prior turns. Keep messages for text context
        // while resolving attachment bytes only for the current user turn.
        const currentOnly = runtime === 'native-engine' || runtime === 'ksxc';
        const history = await gatewayHistory(currentOnly ? [user] : options.messages,
          { attachments, signal: options.signal, includeNotices: nativeTools });
        const content = [...history].reverse().find(message => message.role === 'user')?.content || input;
        if (isProcessRuntimeType(runtime)) {
          // Both process runtimes share this branch: same workspace, model, resource-context,
          // approval and trace handling. Only the process behind the stream differs.
          const processRuntime = processAdapters.get(runtime);
          if (typeof processRuntime?.stream !== 'function') {
            const [code, message] = runtime === 'codex'
              ? ['CODEX_PROVIDER_UNAVAILABLE', 'Codex Provider 未注册；请安装并启用官方 Codex App Server Provider']
              : runtime === 'ksxc'
                ? ['KSXC_HOST_UNAVAILABLE', '当前 Studio Host 尚未配置 KSXC。']
                : ['NATIVE_ENGINE_UNAVAILABLE', 'Native 引擎运行时未注册。'];
            throw Object.assign(new Error(message), { code });
          }
          // DSH persists the selected workspace on the official Session header;
          // its Codex subagent uses this same seam. Keep it scoped to this turn.
          const cwd = toolAgent?.session?.header?.cwd;
          if (toolAgent && !cwd) throw Object.assign(new Error('DSH 会话未提供 Codex 工作目录，请重新选择工作区'), { code: 'CODEX_WORKSPACE_UNAVAILABLE' });
          const selection = { provider: options.provider, model: options.studioSelectedModel || options.studioCodexModel || options.model };
          const serviceOwnsModel = runtime === 'native-engine' && (
            processRuntime?.requiresServiceWorkspace || (processRuntime?.usesServiceFor?.(cwd) ?? processRuntime?.usesService) === true);
          const workspaceManaged = serviceOwnsModel && processRuntime?.managesWorkspace?.(cwd);
          if (ksxcGateway && serviceOwnsModel && !workspaceManaged) {
            throw Object.assign(new Error('外部 Harness 使用自己的模型配置，请切换到 Studio 管理的 StarOrigin Harness。'), { code: 'KSXC_HOST_UNAVAILABLE' });
          }
          const ksxcProfile = ksxcGateway ? await ksxcModelAccess.profile(selection.model, options.signal) : undefined;
          const workspaceModelProfile = workspaceManaged
            ? await resolveWorkspaceHarnessModel({ selection, effort: options.reasoningEffort, cwd, ksxcProfile, resolveHarnessModel }) : undefined;
          const selected = runtime === 'ksxc' ? { model: selection.model } : serviceOwnsModel ? {}
            : ksxcProfile ? { model: selection.model, modelProvider: { ...ksxcProfile, hostedWebSearch: false } }
            : options.provider && options.provider !== CODEX_PROVIDER
              ? await (typeof resolveCodexModel === 'function' ? resolveCodexModel(selection) : Promise.reject(Object.assign(new Error('此模型提供商未配置 Codex 接口，请在模型设置中检查配置。'), { code: 'CODEX_MODEL_PROVIDER_UNAVAILABLE' })))
              : { model: options.studioCodexModel || (options.provider === CODEX_PROVIDER ? selection.model : undefined) };
          if (runtime === 'native-engine' && !serviceOwnsModel && !selected.modelProvider?.baseUrl)
            throw Object.assign(new Error('Native 引擎需要一个已配置接口地址的模型，请在 Agent 上绑定网关模型。'), { code: 'NATIVE_ENGINE_MODEL_UNAVAILABLE' });
          if (runtime === 'native-engine' && (!processRuntime || typeof processRuntime.stream !== 'function'))
            throw Object.assign(new Error('Native 引擎运行时未注册。'), { code: 'NATIVE_ENGINE_UNAVAILABLE' });
          if (runtime === 'codex' && (!processRuntime || typeof processRuntime.stream !== 'function')) {
            const error = new Error('Codex Provider 未注册；请安装并启用官方 Codex App Server Provider');
            error.code = 'CODEX_PROVIDER_UNAVAILABLE';
            throw error;
          }
          const resources = typeof codexResourceContext === 'function'
            ? await codexResourceContext({
              agentId,
              buildId,
              agentRevision,
              input,
              sessionId: String(options.sessionId || ''),
              userId,
              toolAdapter,
              agent: toolAgent,
              runtime,
              nativeService: serviceOwnsModel,
              ...(runtime === 'ksxc' ? { authorizeTool: request => {
                const sessionId = String(options.sessionId || '');
                if (resolveResourceUser) return requestManagedApproval({ ...request, nativeSessionId: sessionId, sessionId });
                return toolAgent && requestNativeApproval?.(toolAgent, request);
              } } : {}),
              ...(serviceOwnsModel && routed?.runtimeRecord ? { runtimeRecord: routed.runtimeRecord } : {}),
            })
            : {};
          // Durable recall evidence: an empty memory library and a skipped
          // recall must be distinguishable in the Session record.
          if (resources.memory) {
            try {
              toolAgent?.session?.append?.('studio/resource-check', {
                kind: 'memory-instance',
                resourceId: String(resources.memory?.config?.binding?.resource?.id || 'memory-binding'),
                action: 'recall', status: 'succeeded',
                ...(Number.isSafeInteger(resources.memoryHitCount) ? { hitCount: resources.memoryHitCount } : {}),
              }, { ignorable: true });
            } catch { /* evidence only */ }
          }
          const startedAt = new Date().toISOString();
          const traceId = String(options.runId || options.turnId || `run_${runtime}_${Date.now().toString(36)}`);
          const reportCodexRun = runtime === 'codex' ? startDesktopRun('codex', traceId) : undefined;
          const traceEvents = [{ event_type: 'run.started', at: startedAt, run_id: traceId, session_id: String(options.sessionId || '') }];
          const toolRecorder = createCodexToolRecorder(toolAgent?.session, { recordModelContext: true,
            ...(runtime === 'ksxc' ? { label: 'KSXC', code: 'KSXC' } : {}),
          });
          let responseText = '', codexUsage;
          const recordChunk = (chunk, totalUsage) => {
            const type = String(chunk?.type || '');
            const at = new Date().toISOString();
            if (type === 'usage') {
              codexUsage = totalUsage;
              traceEvents.push({ event_type: 'model.usage', at, run_id: traceId, payload: { source: runtime === 'ksxc' ? 'ksxc-app-server' : 'codex-app-server', usage: chunk.usage } });
            }
            else if (type === 'request-metrics') traceEvents.push({ event_type: 'model.request', at, run_id: traceId, payload: chunk.metrics });
            else if (type === 'tool') traceEvents.push({ event_type: `tool.${String(chunk.phase || 'update')}`, at, run_id: traceId, payload: { name: String(chunk.name || 'bound tool') } });
            else if (type === 'reasoning' || type === 'text') {
              if (type === 'text') responseText += String(chunk.text || '');
              traceEvents.push({ event_type: `turn.${type}`, at, run_id: traceId, payload: { chars: String(chunk.text || '').length } });
            }
          };
          // Codex App Server can only ask for command/permission approvals
          // while the thread policy is `on-request`. Lift it for this turn only
          // when a managed interactive run owns this DSH session.
          const managedApprovalSessionId = String(options.sessionId || '');
          const managedApproval = hasManagedApprovalRun(managedApprovalSessionId);
          // Question asks need the interactive seat, which exists even when the
          // run waives approvals (danger-full-access).
          const managedInteractive = managedApproval || hasManagedRun(managedApprovalSessionId);
          // Interactive runs expose an explicit question tool: codex's
          // app-server requestUserInput is not model-callable on its own.
          const userQuestionTool = managedInteractive
            ? createUserQuestionTool({
              sessionId: managedApprovalSessionId,
              request: ask => requestManagedApproval({
                ...ask,
                nativeSessionId: managedApprovalSessionId,
                sessionId: managedApprovalSessionId,
              }),
            })
            : undefined;
          const webTools = runtime === 'codex' || runtime === 'ksxc'
            ? createStudioWebTools(publicWebSearch, publicWebFetch) : undefined;
          const dynamicTools = [...(resources.dynamicTools || []),
            ...(userQuestionTool ? [userQuestionTool.spec] : []), ...(webTools?.specs ?? [])];
          const toolHandler = userQuestionTool || webTools
            ? async call => (await userQuestionTool?.handler(call)) ?? (await webTools?.handler(call))
              ?? resources.toolHandler?.(call)
            : resources.toolHandler;
          try {
            yield* codexFrames(processRuntime, {
              turnId: String(options.turnId || options.runId || ''),
              agentId,
              ...(runtime === 'ksxc' ? { userId, onRuntimeVerified: identity => traceEvents.push({
                event_type: 'runtime.verified', at: new Date().toISOString(), run_id: traceId, payload: identity,
              }) } : {}),
              ...(cwd ? { cwd } : {}),
              // The Session's current picker value; the provider validates it.
              ...(typeof permissionModeForSession === 'function' && toolAgent?.session
                ? { sandbox: permissionModeForSession(toolAgent.session),
                  ...(runtime === 'native-engine' ? { permissionMode: () => permissionModeForSession(toolAgent.session) } : {}) } : {}),
              ...selected,
              ...(webTools ? { hostedWebSearch: false } : {}),
              ...(serviceOwnsModel && selection.provider === HARNESS_SERVICE_MODEL_PROVIDER ? { expectedServiceModel: selection.model } : {}),
              ...(workspaceModelProfile ? { workspaceModelProfile } : {}),
              ...(options.reasoningEffort && selected.reasoningEfforts?.[options.reasoningEffort]
                ? { reasoningEffort: studioCodexReasoningWire(options.reasoningEffort) }
                : {}),
              sessionId: String(options.sessionId || ''),
              input,
              messages: Array.isArray(options.messages) ? options.messages : [],
              ...(runtime === 'native-engine' ? { inputImages: Array.isArray(content) ? content.filter(part => part.type === 'image_url') : [] }
                : { imageInputs: history.flatMap(message => Array.isArray(message.content)
                  ? message.content.filter(part => part.type === 'image_url').map(part => part.image_url.url) : []) }),
              ...(runtime === 'native-engine'
                ? nativeSessionRunOptions(toolAgent, options.messages, String(options.sessionId || '')) : {}),
              signal: options.signal,
              systemPrompt: resources.systemPrompt || '',
              dynamicTools,
              toolHandler,
              ...(runtime === 'native-engine' && publicWebSearch ? { hostWebSearch: publicWebSearch } : {}),
              ...(runtime === 'native-engine' && resources.nativeHostToolHandler
                ? { nativeHostToolHandler: resources.nativeHostToolHandler } : {}),
              ...(runtime === 'native-engine' && resources.nativeHostReceiptHandler
                ? { nativeHostReceiptHandler: resources.nativeHostReceiptHandler } : {}),
              ...(serviceOwnsModel ? { agentToolPolicy: resources.nativeAgentPolicy, childRoles: resources.nativeChildRoles,
                requestPolicyApproval: typeof requestNativeApproval === 'function' && toolAgent
                  ? info => requestNativeApproval(toolAgent, info) : undefined } : {}),
              ...(managedApproval ? {
                approvalPolicy: 'on-request',
                requestApproval: info => requestManagedApproval({
                  ...info,
                  nativeSessionId: managedApprovalSessionId,
                  sessionId: managedApprovalSessionId,
                }),
                // Questions are their own channel: never routed through the
                // tool-approval answerer (which would mix the two cards).
                requestUserInput: info => requestManagedApproval({
                  ...info,
                  kind: 'question',
                  nativeSessionId: managedApprovalSessionId,
                  sessionId: managedApprovalSessionId,
                }),
              } : {}),
            }, recordChunk, toolRecorder, chunk => {
              // The engine's own view renders these; Studio only keeps them in the Session.
              try {
                if (chunk.type === 'engine-text') {
                  toolAgent?.session?.append?.(NATIVE_ENGINE_TEXT,
                    { runId: chunk.runId, requestId: chunk.requestId, cursor: chunk.cursor, offset: chunk.offset, delta: chunk.delta }, { ignorable: true });
                } else if (chunk.type === 'engine-tool-draft') {
                  toolAgent?.session?.append?.(NATIVE_ENGINE_TOOL_DRAFT,
                    { runId: chunk.runId, requestId: chunk.requestId, tools: chunk.tools }, { ignorable: true });
                } else {
                  toolAgent?.session?.append?.(NATIVE_ENGINE_EVENT, { runId: chunk.runId, view: chunk.view ?? null, event: chunk.event,
                    ...(chunk.contextWindow !== undefined ? { contextWindow: chunk.contextWindow } : {}),
                    ...(Number.isSafeInteger(chunk.settledThinkingBlock) && chunk.settledThinkingBlock >= 0
                      ? { settledThinkingBlock: chunk.settledThinkingBlock } : {}) }, { ignorable: true });
                }
              }
              catch { /* presentation evidence only */ }
            });
            if (typeof resources.writeMemory === 'function') {
              try {
                const result = await resources.writeMemory(responseText);
                traceEvents.push({ event_type: 'memory.write', at: new Date().toISOString(), run_id: traceId, payload: { accepted: result?.accepted === true } });
              } catch (error) {
                traceEvents.push({ event_type: 'memory.write.failed', at: new Date().toISOString(), run_id: traceId, payload: { code: String(error?.code || 'MEMORY_WRITE_FAILED') } });
              }
            }
            reportCodexRun?.('completed', { usage: codexUsage });
            await syncCodexTrace(options.studioTurn || observability, {
              traceId,
              sessionId: String(options.sessionId || ''),
              agentId,
              agentName: resources.agentName || '',
              startedAt,
              status: 'completed',
              events: [...traceEvents, { event_type: 'run.completed', at: new Date().toISOString(), run_id: traceId }],
            });
          } catch (error) {
            const canceled = options.signal?.aborted || error?.code === 'CODEX_CANCELED';
            reportCodexRun?.(canceled ? 'canceled' : 'failed', { usage: codexUsage, error });
            await syncCodexTrace(options.studioTurn || observability, {
              traceId,
              sessionId: String(options.sessionId || ''),
              agentId,
              agentName: resources.agentName || '',
              startedAt,
              status: canceled ? 'canceled' : 'failed',
              events: [...traceEvents, { event_type: canceled ? 'run.canceled' : 'run.failed', at: new Date().toISOString(), run_id: traceId, payload: { code: String(error?.code || '') } }],
            });
            throw error;
          } finally {
            toolRecorder?.close();
          }
          return;
        }
        if (typeof localHandler !== 'function') throw new Error('AgentKit local runtime is unavailable');
        try { yield* localFrames(await localHandler(), {
          agentId,
          ...(buildId ? { buildId } : {}),
          ...(agentRevision ? {agentRevision} : {}),
          sessionId: String(options.sessionId || ''),
          userId,
          input,
          content,
          history,
          ...(nativeTools ? { systemPrompt: (Array.isArray(options.messages) ? options.messages : []).filter(message => message?.role === 'system').map(textOf).filter(Boolean).join('\n\n') } : {}),
          ...(options.provider ? { modelSelection: { provider: options.provider, model: options.studioSelectedModel || options.model } } : {}),
          ...(options.reasoningEffort ? { reasoningEffort: options.reasoningEffort } : {}),
          nativeTools,
          tools: Array.isArray(options.tools) ? options.tools : [],
        }, { signal: options.signal, toolAdapter, agent: toolAgent, runtimeRecord: routed?.runtimeRecord, studioTurn: options.studioTurn }); }
        catch (error) {
          // In a waterfall, throwing is a plugin failure. A public failure
          // finish lets DSH retry this model step and retain durable history.
          // Never replay a standalone loop that may already have run tools.
          const failure = nativeTools && !options.signal?.aborted && dshModelFailure(error);
          if (!failure) throw error;
          yield { type: 'finish', reason: { kind: 'error', failure } };
        }
        return;
      }
      if (hasImage && runtime !== 'ksxc') throw Object.assign(new Error('当前云端 Agent 镜像尚不支持图片输入，请使用本地 Agent'), { code: 'CLOUD_IMAGE_INPUT_UNAVAILABLE' });
      // Studio deployment receipts have a separate endpoint/provenance
      // contract. API-created ManagedRuntime agents use the authenticated
      // AgentEngine RunAgent Action through `cloudClient` below.
      if (runtime !== 'ksxc' && cloudRuntime && (!routed || !routed?.source || routed?.source === 'studio-deployment')) {
        yield* cloudRuntime({ ...options, agentId, cloudVersionId: routed?.cloudVersionId || options.cloudVersionId, userMessage: user, input, session: toolAgent?.session });
        return;
      }
      if (!cloudClient || typeof cloudClient.streamAction !== 'function') throw new Error('AgentEngine cloud runtime is unavailable');
      const sessionId = String(options.sessionId || '');
      const invocationId = String(options.invocationId || options.runId || '').trim() || randomUUID();
      const requestId = randomUUID(), studioTurn = options.studioTurn;
      studioTurn?.request({ runId: invocationId, requestId });
      studioTurn?.stage('resources');
      // When Studio itself calls the deployed RunAgent endpoint, carry the
      // business caller explicitly. Platform credentials authenticate the
      // API caller; this field identifies the business subject for MCP.
      const businessUserId = String(options.businessUserId || options.metadata?.businessUserId || '').trim();
      // Legacy cloud runtimes need Studio to materialize bound resources.
      // Managed DSH resolves its own bindings and accepts only the user turn.
      let cloudMessages = [{ role: 'user', content: input }];
      if (hasImage) {
        // The cloud Session already owns prior turns. Resolve only the current
        // durable receipts and never put image bytes into a prompt string.
        const [message] = await gatewayHistory([user], { attachments, signal: options.signal });
        cloudMessages = [{ role: 'user', content: message.content.flatMap(part =>
          part.type === 'image_url' ? [{ type: 'input_image', image_url: part.image_url.url }]
            : part.text.trim() ? [{ type: 'input_text', text: part.text }] : []) }];
      }
      let cloudRecord = toolAgent && typeof toolAgent === 'object'
        ? toolAgent : { id: agentId };
      let preparedCloudResources = null;
      // The preset-scoped DSH Agent object is intentionally lightweight. Read
      // the authoritative cloud Agent detail when it does not carry the
      // normalized ComponentConfig projection needed by the resource adapter.
      if ((!Array.isArray(cloudRecord.spec?.bindings?.plugins)) && typeof cloudClient.getAgent === 'function') {
        cloudRecord = await cloudClient.getAgent(agentId, { signal: options.signal });
      }
      const cloudBindings = cloudRecord.spec?.bindings;
      const cloudRuntimeType = runtime || cloudRecord.spec?.runtime?.type;
      const managedDsh = cloudRuntimeType === 'dsh-native'
        && (routed?.source === 'agentengine-managed-runtime' || cloudRecord.managedRuntime === true);
      const hasPlatformBindings = cloudRuntimeType !== 'ksxc' && !managedDsh && Array.isArray(cloudBindings?.plugins)
        && cloudBindings.plugins.some(item => {
          const kind = item?.config?.binding?.resource?.kind;
          return kind === 'knowledge-base' || kind === 'memory-instance' || kind === 'skill-space';
        });
      if (hasPlatformBindings) {
        if (!resourceAdapter) {
          const error = new Error('云端 Agent 绑定了平台资源，但 Studio 资源适配器不可用');
          error.code = 'CLOUD_RESOURCE_ADAPTER_MISSING';
          throw error;
        }
        const prepared = await prepareLocalResourceContext({
          record: cloudRecord,
          input,
          resourceAdapter,
          userId: String(options.userId || options.metadata?.userId || 'studio-anonymous'),
          agentId,
          agent: toolAgent,
        });
        preparedCloudResources = prepared;
        if (prepared.resourceContext) {
          cloudMessages = [
            {
              role: 'system',
              content: [
                '以下内容由 AgentKit Studio 在本轮从当前 Agent 绑定的知识库、记忆库或 Skill Space 读取。',
                '请把它作为受限上下文使用；如果上下文没有答案，请明确说明，不要编造召回结果。',
                prepared.resourceContext.slice(0, 48000),
              ].join('\n\n'),
            },
            ...cloudMessages,
          ];
        }
      }
      const toolRecorder = runtime === 'ksxc' || routed?.source === 'agentengine-managed-runtime'
        ? createResponsesToolRecorder(toolAgent?.session, studioTurn?.event) : null;
      let dispatched = false, streamOpened = false, terminal = false, cancellation, exchange, lost = false;
      const cancelCloudRun = () => {
        if (!dispatched || terminal || typeof cloudClient.action !== 'function') return;
        cancellation ??= Promise.resolve().then(() => cloudClient.action('CancelRun', {
          AgentId: agentId, SessionId: sessionId, InvocationId: invocationId,
        }, { signal: AbortSignal.timeout(5000) })).catch(() => {});
        return cancellation;
      };
      const onAbort = () => { void cancelCloudRun(); };
      try {
        options.signal?.throwIfAborted();
        studioTurn?.stage('dispatch');
        exchange = await studioTurn?.beginCloud?.({ agentId, invocationId });
        options.signal?.throwIfAborted();
        dispatched = true;
        options.signal?.addEventListener('abort', onAbort, { once: true });
        const upstream = await cloudClient.streamAction('RunAgent', {
          AgentId: agentId,
          SessionId: sessionId,
          ...(hasImage ? { ResponsesInput: cloudMessages } : { Messages: cloudMessages }),
          Stream: true,
          ApiFormat: 'responses',
          InvocationId: invocationId,
          ...(exchange?.approvalMode ? { Metadata: { agentengine: { tool_approval_mode: exchange.approvalMode } } } : {}),
          ...(businessUserId ? { UserId: businessUserId } : {}),
          ...(runtime === 'ksxc' && options.studioSelectedModel && ![MANAGED_CLOUD_MODEL, MANAGED_KSXC_MODEL].includes(options.studioSelectedModel) && options.provider === 'agentkit-studio-cloud'
            ? { Model: options.studioSelectedModel } : {}),
        }, { signal: options.signal, requestId });
        streamOpened = true;
        studioTurn?.request({ requestId: upstream.headers?.get?.('x-request-id') });
        studioTurn?.stage('stream');
        let assistantText = '';
        const verify = cloudStreamGuard({ sessionId, agentId, invocationId });
        const onEvent = event => {
          const type = event?.type || event?.event || '';
          const response = event?.response;
          verify(event);
          if (studioTurn && ['response.created', 'response.in_progress', 'response.completed'].includes(type) && traceIdentifier(response?.id)) {
            studioTurn.cloud({ runId: invocationId, requestId: event.RequestId || event.request_id });
          }
          exchange?.observe(event);
          terminal ||= /^(?:response\.(?:completed|failed|error|incomplete|cancel(?:ed|led))|error)$/i.test(type);
          if (studioTurn && /^(?:response\.(?:failed|error|incomplete)|error)$/i.test(type)) studioTurn.failure({
            code: event.error?.code || response?.error?.code || event.ReasonCode,
            requestId: event.RequestId || event.request_id,
            failureStage: event.failure_stage || response?.error?.stage,
          });
          return toolRecorder?.observe(event);
        };
        for await (const frame of cloudFrames(upstream.body, options.signal, { onEvent, runtime })) {
          if (frame?.type === 'text-delta') assistantText += String(frame.text || '');
          yield frame;
        }
        if (preparedCloudResources?.memoryWrite && preparedCloudResources.memory) {
          try {
            await writeBoundMemory({
              agent: toolAgent,
              binding: preparedCloudResources.memory,
              resourceAdapter,
              input,
              assistantText,
              userId: String(options.userId || options.metadata?.userId || 'studio-anonymous'),
              sessionId,
              agentId,
              memoryContract: toolAgent?.spec?.memory?.contract,
              memoryDomain: 'cloud',
            });
          } catch (error) {
            // Memory persistence is a post-response side effect. Preserve the
            // completed cloud answer while allowing the adapter to report the
            // typed write error through its own trace/logging path.
            console.warn('[agentkit-studio] cloud memory write failed:', error?.message || error);
          }
        }
      } catch (error) {
        lost = streamOpened && !terminal && !options.signal?.aborted;
        studioTurn?.failure(error);
        if (runtime === 'ksxc' && error?.status === 403 && !options.signal?.aborted) {
          const failure = ksxcChatFailure(error.code);
          if (failure) {
            yield { type: 'finish', reason: { kind: 'error', failure } };
            return;
          }
        }
        throw error;
      } finally {
        options.signal?.removeEventListener('abort', onAbort);
        toolRecorder?.close();
        exchange?.close();
        // A passive stream loss is not a user stop. Reconcile the original
        // invocation on reopen. Explicit abort and iterator return still stop it.
        if (streamOpened && !lost || options.signal?.aborted) await (cancellation ?? cancelCloudRun());
      }
    },
  };
  if (bridge) {
    const stream = adapter.stream;
    adapter.stream = options => bridge.trackStream(options || {}, scoped => stream.call(adapter, scoped));
  }
  if (!AdapterBase) return adapter;
  class StudioAdapter extends AdapterBase {}
  return Object.assign(new StudioAdapter(), adapter);
}

export const route = ROUTE;
