/** Durable HTTP presentation, owned by the original public DSH Session log.
 * This derivative record cannot admit, resume, or execute a Native turn. */
import { responsesRequestFingerprint as fingerprint } from './runtime-responses-contract.mjs';
import { HOSTED_HARNESS_VIEW_EVENT } from './harness-view-presentation.mjs';

export const FROZEN_RESPONSE_PROJECTION = 'agentkit.runtime-response-projection/v1';
export const FROZEN_RESPONSE_PROJECTION_EVENT = 'studio/runtime-response-projection';
const fail = code => Object.assign(new Error(code), { code, status: 409 });
const notJson = path => Object.assign(new Error(`RESPONSES_PROJECTION_NOT_JSON: ${path} is not lossless JSON`),
  { code: 'RESPONSES_PROJECTION_NOT_JSON', status: 409 });
const presentationTypes = new Set(['response.output_item.added', 'response.output_item.done',
  'response.content_part.added', 'response.content_part.done', 'response.output_text.delta', 'response.output_text.done',
  'response.reasoning_summary_text.delta', 'response.reasoning_summary_text.done',
  'response.function_call_arguments.done', 'response.resource_check', 'response.tool_result',
  'response.approval_resolved', 'response.question_resolved', HOSTED_HARNESS_VIEW_EVENT]);

/** Normalize one derivative record to the only shape the Session log keeps.
 *  DSH persists session events as lossless JSON: the append site detaches a
 *  value that survives a JSON round trip unchanged and rejects everything else,
 *  so a record this module writes must already live in that data model. An own
 *  `undefined` value is not JSON; it is also already invisible on the Responses
 *  wire (JSON.stringify drops it on the way out), so it is omitted here. A
 *  managed runtime has no Build id, which makes that the field this path
 *  normally drops. Every other value JSON would coerce (Date, NaN, -0) or
 *  reject (bigint, symbol, function, cycle, sparse array) fails with its own
 *  path and code at this boundary instead of at the Session append site.
 *  @param {unknown} value - candidate presentation record.
 *  @param {string} [path] - dotted path of the candidate, for the failure.
 *  @param {Set<object>} [ancestors] - containers on the current path.
 *  @returns {unknown} the JSON-normalized copy of `value`. */
function presentable(value, path = 'data', ancestors = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || Object.is(value, -0)) throw notJson(path);
    return value;
  }
  if (typeof value !== 'object') throw notJson(path);
  if (ancestors.has(value)) throw notJson(path);
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const copy = [];
      for (let index = 0; index < value.length; index++) {
        if (!Object.hasOwn(value, index)) throw notJson(`${path}[${index}]`);
        copy.push(presentable(value[index], `${path}[${index}]`, ancestors));
      }
      return copy;
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== null && prototype !== Object.prototype) throw notJson(path);
    const record = {};
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) continue;
      record[key] = presentable(item, `${path}.${key}`, ancestors);
    }
    return record;
  } finally { ancestors.delete(value); }
}

async function live(operation, signal) {
  signal.throwIfAborted();
  let abort;
  const canceled = new Promise((_, reject) => {
    abort = () => reject(signal.reason); signal.addEventListener('abort', abort, { once: true });
  });
  try {
    const value = await Promise.race([Promise.resolve().then(() => { signal.throwIfAborted(); return operation(); }), canceled]);
    signal.throwIfAborted(); return value;
  } finally { signal.removeEventListener('abort', abort); }
}

export function createFrozenResponseProjection({ getService }) {
  async function sessionFor(request, signal, required) {
    const controller = getService('sessionController');
    if (!await live(() => controller.projections({ sessionId: request.sessionId }, signal), signal)) {
      if (required) throw fail('RESPONSES_PROJECTION_SESSION_UNAVAILABLE');
      return null;
    }
    const resolved = await live(() => controller.resolveAgent(request.sessionId), signal);
    if (resolved.error) throw resolved.error;
    const session = resolved.agent?.session;
    if (session?.id !== request.sessionId || typeof session.snapshotEvents !== 'function'
      || typeof session.append !== 'function') throw fail('RESPONSES_PROJECTION_HOST_UNAVAILABLE');
    return session;
  }
  function validatePresentation(data, request) {
    const response = data.response;
    if (data.format !== FROZEN_RESPONSE_PROJECTION || data.agentId !== request.agentId
      || data.buildId !== request.buildId || data.responseId !== request.responseId
      || !response || response.object !== 'response' || response.status !== 'completed'
      || response.id !== request.responseId
      || response.metadata?.agentkit?.agentId !== request.agentId
      || response.metadata?.agentkit?.buildId !== request.buildId
      || !Number.isSafeInteger(response.created_at) || !Array.isArray(response.output)
      || !Array.isArray(data.events) || data.events.some(event => !event || !presentationTypes.has(event.type)
        || !event.data || typeof event.data !== 'object' || Array.isArray(event.data))) throw fail('RESPONSES_PROJECTION_INVALID');
    return response;
  }
  function validate(data, request) {
    const response = validatePresentation(data, request);
    if (data.requestFingerprint !== fingerprint(request)) throw fail('RUNTIME_REQUEST_CONFLICT');
    if (response.model !== request.model
      || response.session_id !== (request.publicSessionId || request.conversationId)
      || response.conversation?.id !== request.conversationId) throw fail('RESPONSES_PROJECTION_INVALID');
    return structuredClone({ response, events: data.events });
  }
  const matchesRun = (event, request) => event.type === FROZEN_RESPONSE_PROJECTION_EVENT && event.data?.requestId === request.runId;
  const changedVersion = (request, recorded, current) => !request.buildId && current?.versionId && recorded?.versionId
    && (recorded.versionId !== current.versionId || recorded.manifestSha256 !== current.manifestSha256);
  function reissue(response, request) {
    return { ...response, id: request.responseId, session_id: request.publicSessionId || request.conversationId,
      conversation: { id: request.conversationId }, metadata: { ...response.metadata,
        agentkit: { ...response.metadata.agentkit, ...request.metadata.agentkit } } };
  }
  function storedRecord(session, request) {
    const rows = session.snapshotEvents().filter(event => matchesRun(event, request));
    if (!rows.length) return null;
    if (rows.length !== 1) throw fail('RESPONSES_PROJECTION_INVALID');
    return rows[0].data;
  }
  function read(session, request) {
    const data = storedRecord(session, request);
    if (!data) return null;
    const recorded = data.response?.metadata?.agentkit;
    const current = request.metadata?.agentkit;
    if (changedVersion(request, recorded, current)) {
      // The native invocation survives a managed update. Reissue the public
      // handles for the current deployment and retain the original delivery.
      const original = validate(data, { ...request, responseId: data.responseId, conversationId: data.response.conversation?.id });
      return { response: reissue(original.response, request), events: original.events };
    }
    return validate(data, request);
  }
  async function readPersisted(request, signal) {
    const persistence = getService('sessionPersistence');
    const stat = await persistence.stat(request.sessionId, { signal });
    if (!stat || (request.nativeCreatedAt && new Date(stat.header.createdAt).toISOString() !== request.nativeCreatedAt)) return null;
    const handle = await persistence.open(request.sessionId, 'read', { signal });
    try {
      let data = null;
      for (let offset = 0; offset < (stat.eventCount ?? Infinity); offset += 128) {
        signal.throwIfAborted();
        const { events } = await handle.read(offset, 128, { signal });
        for (const event of events) {
          if (!matchesRun(event, request)) continue;
          if (data) throw fail('RESPONSES_PROJECTION_INVALID');
          data = event.data;
        }
        if (events.length < 128) break;
      }
      return data;
    } finally { await handle.close(); }
  }
  return {
    contract: FROZEN_RESPONSE_PROJECTION,
    async load(request, signal) {
      request = structuredClone(request);
      const session = await sessionFor(request, signal, false);
      return session ? read(session, request) : null;
    },
    async retrieve(request, signal) {
      const data = await readPersisted(request, signal);
      if (!data) return null;
      const recorded = data.response?.metadata?.agentkit;
      const current = request.metadata.agentkit;
      if (changedVersion(request, recorded, current)) {
        const original = validatePresentation(data, { ...request, responseId: data.responseId });
        return structuredClone(reissue(original, request));
      }
      if (data.responseId !== request.responseId) return null;
      if (recorded?.versionId !== current.versionId || recorded?.manifestSha256 !== current.manifestSha256) return null;
      return structuredClone(validatePresentation(data, request));
    },
    async save(request, response, events, signal) {
      request = structuredClone(request); response = structuredClone(response); events = structuredClone(events);
      const session = await sessionFor(request, signal, true);
      const persistence = getService('sessions');
      if (typeof persistence?.flush !== 'function') throw fail('RESPONSES_PROJECTION_PERSISTENCE_UNAVAILABLE');
      const previous = read(session, request);
      const data = presentable({ format: FROZEN_RESPONSE_PROJECTION, agentId: request.agentId, buildId: request.buildId,
        requestId: request.runId, responseId: request.responseId, requestFingerprint: fingerprint(request), response, events });
      const value = previous ?? validate(data, request);
      signal.throwIfAborted();
      if (!previous) session.append(FROZEN_RESPONSE_PROJECTION_EVENT, { ...data, ...value }, { ignorable: true });
      const flushed = await live(() => persistence.flush(session), signal);
      if (flushed !== true) throw fail('RESPONSES_PROJECTION_NOT_DURABLE');
      return structuredClone(value);
    },
  };
}
