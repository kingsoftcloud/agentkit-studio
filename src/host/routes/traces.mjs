import { createCloudObservability } from '../services/cloud-observability.mjs';
import { readCloudAgentTracePage } from '../services/cloud-agent-traces.mjs';
import { AgentEngineError } from '../../server-client.mjs';
import { createCloudTurnDiagnosis } from '../services/cloud-turn-diagnosis.mjs';
import { readTraceConversation } from '../services/local-trace-conversation.mjs';

/** traces operations; authentication and lifetime belong to the dispatcher. */
export function createTraceRoutes({ studioObservabilityPromise, serverClientPromise, cloudObservationClientPromise, models, diagnosisFetch, ctx }) {
    const diagnoseTurn = createCloudTurnDiagnosis({ models, fetchImpl: diagnosisFetch });
    const cloud = createCloudObservability({ serverClientPromise, diagnoseTurn, studioObservabilityPromise });
    return async (endpoint, payload, signal) => {
        const diagnosis = endpoint === 'traces/cloud-turn-diagnosis';
        const cloudHistory = endpoint === 'traces/cloud-sessions' || endpoint === 'traces/cloud-turns' || diagnosis;
        const traceAction = endpoint === 'traces/cloud-agent-sessions' ? 'ListAgentSessions'
            : endpoint === 'traces/cloud-agent-traces' ? 'ListAgentTraces'
            : endpoint === 'traces/cloud-agent-trace' ? 'GetAgentTrace' : undefined;
        try {
            if (traceAction) {
                return { ok: true, value: await readCloudAgentTracePage(cloudObservationClientPromise, traceAction, payload, signal) };
            }
            if (endpoint === 'traces/cloud-turn-diagnosis') {
                return { ok: true, value: await cloud.diagnosis(payload, signal) };
            }
            if (cloudHistory) {
                const read = endpoint === 'traces/cloud-sessions' ? cloud.sessions : cloud.turns;
                return { ok: true, value: await read(payload, signal) };
            }
            if (endpoint.startsWith('traces/')) {
                const observability = await studioObservabilityPromise;
                if (!observability)
                    return { ok: false, error: { code: 'OBSERVABILITY_UNAVAILABLE', message: '观测模块未初始化', details: {} } };
                if (endpoint === 'traces/overview') {
                    const local = await observability.overview(payload || {});
                    if (payload?.executionLocation || String(payload?.includeCloudSummary) === 'false') return { ok: true, value: local };
                    try {
                        const serverClient = await serverClientPromise;
                        const cloud = await serverClient.getObservabilityOverview({ range: payload?.range || '24h' }, { signal });
                        const summary = cloud?.Summary || {};
                        return { ok: true, value: { ...local, cloud: { sessionCount: summary.SessionCount, tokenCount: summary.TokenCount, agentRuntimeCount: summary.AgentRuntimeCount, errorCount: summary.ErrorCount, errorRate: summary.ErrorRate } } };
                    }
                    catch {
                        return { ok: true, value: local };
                    }
                }
                if (endpoint === 'traces/list')
                    return { ok: true, value: await observability.list(payload || {}) };
                if (endpoint === 'traces/get')
                    return { ok: true, value: await observability.get(payload?.traceId) };
                if (endpoint === 'traces/conversation')
                    return { ok: true, value: await readTraceConversation(observability, () => ctx.get('sessionQuery'), payload, signal) };
                if (endpoint === 'traces/otlp')
                    return { ok: true, value: await observability.getOtlp(payload?.traceId) };
            }
        }
        catch (error) {
            if (traceAction) {
                signal?.throwIfAborted();
                if (error instanceof AgentEngineError) {
                    const details = { status: error.status };
                    if (error.reasonCode) details.reasonCode = error.reasonCode;
                    if (/^[A-Za-z0-9._:-]{1,128}$/.test(error.requestId)) details.requestId = error.requestId;
                    return { ok: false, error: { code: error.code, message: error.message, details } };
                }
                return { ok: false, error: { code: 'CLOUD_OBSERVATION_UNAVAILABLE', message: '暂时无法读取云端链路', details: {} } };
            }
            if (cloudHistory) {
                signal?.throwIfAborted();
                return { ok: false, error: {
                    code: error?.code || 'CLOUD_OBSERVATION_UNAVAILABLE',
                    message: diagnosis && error?.code?.startsWith('CLOUD_TURN_DIAGNOSIS_') ? error.message : '暂时无法读取云端观测，请检查连接和当前访问范围',
                    details: Number.isSafeInteger(error?.status) ? { status: error.status } : {},
                } };
            }
            return { ok: false, error: { code: error?.code || 'STUDIO_LOCAL_FAILED', message: error instanceof Error ? error.message : String(error), details: error?.details || {} } };
        }
    };
}
