/** Recover persisted Studio definitions through DSH's public preset registry. */
import { isManagedRuntimeType } from './runtime-contract.mjs';
import { cloudAgentIdFromSessionPreset } from './cloud-chat-contract.mjs';
import { dshPresetEligibility } from './agent-preset-admission.mjs';

/** Admit the exact cloud preset persisted on a cold session, even if unlisted. */
export async function restoreCloudSessionPreset(presetId, admission, deployments) {
  const agentId = cloudAgentIdFromSessionPreset(presetId);
  if (!agentId || !admission?.registry) return;
  const options = { requestedPresetId: presetId, allowUnavailableResources: true };
  // Only a stored session may need the display definition of a deleted
  // deployment. Match the exact version. connect() still rejects new turns.
  if (deployments) {
    const catalog = await (await deployments()).agents.recover({ agentId });
    const agent = catalog.items.find(row => row.deployment?.state === 'DELETED'
      && dshPresetEligibility(row).presetId === presetId);
    if (agent) return admission.ensure(agentId, { ...options, agent });
  }
  await admission.ensure(agentId, options);
}

export async function restoreLocalPresets({store,build,admission,warn=console.warn}) {
  const rows = new Map();
  for (const current of await store.list()) {
    const id = current.metadata.id;
    await store.captureRevision(current);
    for (const item of await build.list(id)) {
      try {
        const frozen = await build.resolve(id,item.id);
        frozen.metadata = {...current.metadata,...frozen.metadata,local:true};
        rows.set(`${id}:${item.id}`,frozen);
        // Existing builds are verified, durable evidence for pre-history
        // revisions; never reconstruct a lost definition from a transcript.
        await store.captureRevision(frozen);
      } catch(error) { warn(`[agentkit-studio] persisted Build revision skipped (${id}):`,error?.message || error); }
    }
    for (const revision of await store.listRevisions(id)) rows.set(`${id}:r${revision.metadata.revision}`,revision);
  }
  for (const record of rows.values()) {
    try {
      await admission.ensure(record.metadata.id, { agent: record, allowUnavailableResources: true });
    }
    catch(error) { warn(`[agentkit-studio] preset restore skipped (${record.metadata.id}:r${record.metadata.revision}):`,error?.message || error); }
  }
}

/** Await local recovery on either registry arrival order; cloud recovery stays independent. */
export function createStartupReconciler({ store, build, deployments, managedAgents, getAdmission, warn = console.warn }) {
  const pending = new WeakMap();
  return {
    run(admission = getAdmission(), signal) {
      if (!admission?.registry || signal?.aborted) return Promise.resolve();
      if (pending.has(admission)) return pending.get(admission);
      const recovery = (async () => {
        try {
          await restoreLocalPresets({ store: await store, build: (await build).build, admission, warn });
        } catch (error) { warn('[agentkit-studio] local revision recovery failed:', error?.code || 'RECOVERY_FAILED'); }
        if (signal?.aborted) return;
        void deployments().then(async service => {
          if (signal?.aborted) return;
          const catalog = await service.agents.recover({ includeDeleted: false });
          for (const agent of catalog.items || []) {
            if (signal?.aborted) return;
            try { await admission.ensure(agent.metadata.id, { agent }); }
            catch (error) { warn('[agentkit-studio] cloud preset restore skipped:', error?.code || 'RECOVERY_FAILED'); }
          }
        }).catch(error => warn('[agentkit-studio] cloud preset recovery unavailable:', error?.code || 'RECOVERY_FAILED'));
        // API-created ManagedRuntime agents have no Studio deployment receipt,
        // but their persisted DSH Session still references a dynamic preset.
        // Re-admit only the exact normalized rows supported by the catalog;
        // failures remain warnings and never block local startup.
        if (typeof managedAgents === 'function') void managedAgents(signal).then(async result => {
          for (const agent of result?.items || []) {
            if (signal?.aborted) return;
            if (agent?.source !== 'agentengine-managed-runtime' || agent.managedRuntime !== true
              || !isManagedRuntimeType(String(agent.spec?.runtime?.type || '').toLowerCase())) continue;
            try { await admission.ensure(agent.metadata.id, { agent }); }
            catch (error) { warn('[agentkit-studio] ManagedRuntime preset restore skipped:', error?.code || 'RECOVERY_FAILED'); }
          }
        }).catch(error => {
          if (!signal?.aborted) warn('[agentkit-studio] ManagedRuntime preset recovery unavailable:', error?.code || 'RECOVERY_FAILED');
        });
      })().finally(() => { pending.delete(admission); });
      pending.set(admission, recovery);
      return recovery;
    },
  };
}
