import { hostFetch } from '../../http-fetch.mjs';
import { isDirectStarFlowRole } from '../../routemind-endpoint.mjs';

const positive = value => Number.isSafeInteger(value) && value > 0;
const unavailableProfile = new Set(['MODEL_NOT_FOUND', 'MODEL_CREDENTIAL_MISSING', 'MODEL_URL_INVALID', 'ERR_INVALID_URL']);

async function takeoverQuote({ calibrations, envelope, evidence, sourceBinding, candidates, models, signal }) {
  if (!evidence || !sourceBinding || !positive(envelope?.inputTokens) || !positive(envelope?.sourceOutputTokens)) return null;
  // RouteMind prioritizes repeated reasoning cutoffs even if the most recent
  // committed observation is a failed verification of the same work.
  const trigger = evidence.pureCutoffsWithoutProgress >= 2 ? 'reasoning-cutoff' : 'verification-failure';
  const matches = calibrations.filter(entry => entry?.contract === 'routemind.takeover-calibration/v1'
    && entry.sourceBinding === sourceBinding && entry.trigger === trigger
    && entry.sourceOutputTokens === envelope.sourceOutputTokens);
  // The paired evidence must identify one compatible policy for this request.
  if (matches.length !== 1) return null;
  const [calibration] = matches;
  const sourceBindingMatch = /^routemind-balanced:([a-zA-Z0-9._-]+)\|(ep-[a-zA-Z0-9-]+)$/.exec(sourceBinding);
  if (!sourceBindingMatch) return null;
  const source = await models.profile(sourceBindingMatch[1]);
  if (source.id !== sourceBindingMatch[1] || source.modelName !== sourceBindingMatch[2]
    || positive(source.maxOutputTokens) && source.maxOutputTokens < envelope.sourceOutputTokens) return null;
  const quoted = await Promise.all([...candidates].map(async ([modelId, profileId]) => {
    const sample = calibration.candidates?.[modelId];
    const sourceInputLimit = sample?.maxSourceInputTokens === undefined ? sample?.maxInputTokens : sample.maxSourceInputTokens;
    const repairLimit = sample?.maxRepairModelCalls === undefined ? 2 : sample.maxRepairModelCalls;
    const timed = positive(sample?.firstActionMs) && positive(sample?.deliveryReserveMs);
    if (sample?.profileId !== profileId || !positive(sample.maxInputTokens)
      || !positive(sourceInputLimit) || sourceInputLimit < envelope.inputTokens || !positive(sample.maxOutputTokens)
      || !positive(sample.maxModelCalls) || sample.maxModelCalls > 32
      || !Number.isSafeInteger(repairLimit) || repairLimit < 0 || repairLimit > 2
      || envelope.remainingMs !== null && !timed
      || Number.isSafeInteger(envelope.remainingModelCalls) && sample.maxModelCalls + 1 > envelope.remainingModelCalls) return null;
    const repairRoom = Number.isSafeInteger(envelope.remainingModelCalls)
      ? envelope.remainingModelCalls - sample.maxModelCalls - 1 : Infinity;
    const maxRepairModelCalls = timed ? Math.min(repairLimit, repairRoom) : 0;
    let profile;
    try {
      profile = await models.profile(profileId);
    } catch (error) {
      signal?.throwIfAborted();
      if (unavailableProfile.has(error?.code)) return null;
      throw error;
    }
    if (profile.id !== profileId || profile.modelName !== modelId || !isDirectStarFlowRole(profile)) return null;
    const capacity = await models.capabilities(profile, signal);
    const { contextWindow } = capacity;
    if (!positive(contextWindow) || !positive(capacity.maxOutputTokens)
      || capacity.contextSource === 'default' && !positive(capacity.advertisedContextWindow)
      || capacity.outputSource === 'default' && !positive(capacity.advertisedMaxOutputTokens)) return null;
    const catalogOutput = capacity.advertisedMaxOutputTokens ?? capacity.maxOutputTokens;
    const inputHeadroom = Math.min(4096, Math.ceil(contextWindow * .01));
    const maxOutputTokens = Math.min(sample.maxOutputTokens, catalogOutput,
      contextWindow - sample.maxInputTokens - inputHeadroom,
      positive(profile.maxOutputTokens) ? profile.maxOutputTokens : Infinity,
      positive(envelope.explicitOutputTokens) ? envelope.explicitOutputTokens : Infinity);
    if (maxOutputTokens !== sample.maxOutputTokens) return null;
    const limits = { contextWindow, maxOutputTokens, maxInputTokens: sample.maxInputTokens, maxModelCalls: sample.maxModelCalls,
      maxRepairModelCalls, ...(timed ? { firstActionMs: sample.firstActionMs, deliveryReserveMs: sample.deliveryReserveMs } : {}),
      ...(calibration.compactionThinking === 'disabled' ? { disableSourceSummaryThinking: true } : {}) };
    // The strategy prices every automatic attempt, including the verification
    // repair reserve. The engine opens those repair calls only after failure.
    return [modelId, { limits, sample: { ...sample, maxModelCalls: limits.maxModelCalls + maxRepairModelCalls,
      estimatedTokens: { input: limits.maxInputTokens, output: limits.maxOutputTokens } } }];
  }));
  const targets = new Map(quoted.filter(Boolean));
  if (!targets.size) return null;
  return { targets, takeover: { ...calibration, remainingMs: envelope.remainingMs,
    candidates: Object.fromEntries([...targets].map(([id, quote]) => [id, quote.sample])) } };
}

export function createRouteMindTakeover({ runId, active, gateway, models, takeoverCalibration, sourceBinding, fetchImpl = hostFetch }) {
  const calibrations = Array.isArray(takeoverCalibration) ? takeoverCalibration : takeoverCalibration ? [takeoverCalibration] : [];
  return async (request, signal) => {
    if (request.phase !== 'takeover' || request.runId !== runId || !calibrations.length || !await active()) return null;
    signal?.throwIfAborted();
    const routing = await gateway();
    if (!routing || !routing.local && !routing.apiKey) return null;
    const profiles = (await models.settings()).modelProfiles ?? [];
    const counts = new Map();
    for (const profile of profiles) if (profile.enabled !== false && isDirectStarFlowRole(profile)) {
      const id = profile.modelName;
      counts.set(id, counts.has(id) ? null : profile.id);
    }
    const candidates = new Map([...counts].filter(([, id]) => id).slice(0, 128));
    if (!candidates.size) return null;
    const quote = await takeoverQuote({ calibrations, envelope: request.envelope,
      evidence: request.evidence, sourceBinding, candidates, models, signal });
    if (!quote || !await active()) return null;
    const budgetMicros = quote.takeover.budgetMicros;
    const response = await fetchImpl(routing.baseUrl + '/strategy', { method: 'POST', redirect: 'error', signal,
      headers: { 'content-type': 'application/json', ...(routing.apiKey ? { Authorization: 'Bearer ' + routing.apiKey } : {}) },
      body: JSON.stringify({ phase: 'progress', availableModes: ['cascade'],
        runtimeCapabilities: ['compactContext', 'exclusiveHandoff', 'recoverReceipts'],
        progress: {
          failedEdits: request.evidence.failedEdits, pureCutoffsWithoutProgress: request.evidence.pureCutoffsWithoutProgress,
          ...(request.evidence.repeatedVerificationFailure ? { repeatedVerificationFailure: true } : {}),
        },
        takeover: quote.takeover,
        modelRequests: { takeover: { candidateIds: [...quote.targets.keys()], hasTools: true, budgetMicros } },
      }),
    });
    if (!response.ok) { await response.body?.cancel(); return null; }
    const decision = await response.json();
    const result = decision.roles?.takeover;
    if (decision.action !== 'cascade' || result?.status !== 'selected'
      || !Number.isSafeInteger(result.estimatedCostMicros)
      || result.estimatedCostMicros < 0 || result.estimatedCostMicros > budgetMicros
      || result.evidenceId !== quote.takeover.evidenceId) return null;
    const target = quote.targets.get(result.modelId);
    if (!target) return null;
    const profileId = candidates.get(result.modelId);
    const configured = await models.profile(profileId);
    if (configured.id !== profileId || configured.modelName !== result.modelId || !isDirectStarFlowRole(configured)
      || !await active()) return null;
    signal?.throwIfAborted();
    return { modelId: result.modelId, profileId, limits: target.limits };
  };
}
