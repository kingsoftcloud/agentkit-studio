import { readEvaluationCaseTrace } from '../services/evaluation-case-trace.mjs';

/** evaluations operations; authentication and lifetime belong to the dispatcher. */
export function createEvaluationRoutes({ studioEvaluationPromise, studioObservabilityPromise, listLocalBuildTargets, agentStorePromise, ctx }) {
    async function requireAgent(id) {
        if (typeof id !== 'string' || !id || !(await (await agentStorePromise).get(id)))
            throw Object.assign(new Error('本地 Agent 不存在，请刷新后重试。'), { code: 'EVALUATION_AGENT_NOT_FOUND' });
    }

    return async (endpoint, payload, signal) => {
        try {
            if (endpoint.startsWith('evaluations/')) {
                const evaluation = await studioEvaluationPromise;
                if (!evaluation)
                    return { ok: false, error: { code: 'EVALUATION_UNAVAILABLE', message: '评测模块未初始化', details: {} } };
                if (endpoint === 'evaluations/list') {
                    const value = payload?.page == null ? await evaluation.listRuns(payload || {}) : await evaluation.listRuns(payload, signal);
                    return { ok: true, value };
                }
                if (endpoint === 'evaluations/get')
                    return { ok: true, value: await evaluation.getRun(payload?.runId) };
                if (endpoint === 'evaluations/case-trace')
                    return { ok: true, value: await readEvaluationCaseTrace({ evaluation, observability: await studioObservabilityPromise,
                        listLocalBuildTargets, sessionQuery: () => ctx.get('sessionQuery') }, payload, signal) };
                if (endpoint === 'evaluations/case-output') {
                    signal?.throwIfAborted();
                    const result = await evaluation.getCaseOutput(payload?.runId, payload?.caseIndex, payload?.agentId);
                    signal?.throwIfAborted();
                    return { ok: true, value: result };
                }
                if (endpoint === 'evaluations/targets')
                    return { ok: true, value: await evaluation.listTargets({ builds: await listLocalBuildTargets() }) };
                if (endpoint === 'evaluations/evalsets')
                    return { ok: true, value: await evaluation.listEvalsets() };
                if (endpoint === 'evaluations/import')
                    return { ok: true, value: await evaluation.importEvalset({ content: payload?.content, fileName: payload?.fileName }) };
                if (endpoint === 'evaluations/agent-evalsets' || endpoint === 'evaluations/evalset') {
                    await requireAgent(payload?.agentId);
                    const value = endpoint === 'evaluations/agent-evalsets'
                        ? await evaluation.listEvalsets(payload) : await evaluation.getEvalset(payload);
                    return { ok: true, value };
                }
                if (endpoint === 'evaluations/agent-import' || endpoint === 'evaluations/delete-evalset') {
                    await requireAgent(payload?.agentId);
                    signal?.throwIfAborted();
                    const value = endpoint === 'evaluations/agent-import'
                        ? await evaluation.importEvalset(payload) : await evaluation.deleteEvalset(payload);
                    return { ok: true, value };
                }
                if (endpoint === 'evaluations/copy-evalset') {
                    await requireAgent(payload?.sourceAgentId);
                    await requireAgent(payload?.targetAgentId);
                    signal?.throwIfAborted();
                    return { ok: true, value: await evaluation.copyEvalset(payload) };
                }
                if (endpoint === 'evaluations/create') {
                    if (payload?.agentId && (payload.evalsetId || payload.evalsetFile) && !payload.evalsetRevision)
                        return { ok: false, error: { code: 'EVALSET_REVISION_REQUIRED', message: '请重新选择当前 Agent 的评测集版本。' } };
                    return { ok: true, value: await evaluation.createEvaluation(payload || {}) };
                }
            }
        }
        catch (error) {
            return { ok: false, error: { code: error?.code || 'STUDIO_LOCAL_FAILED', message: error instanceof Error ? error.message : String(error), details: error?.details || {} } };
        }
    };
}
