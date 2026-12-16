import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { dshTurnTraceId } from './dsh-turn-observation.mjs';

function optionalService(promise, name) {
  return promise.catch(error => {
    console.warn(`[agentkit-studio] ${name} init failed:`, error?.message || error);
    return null;
  });
}

/** Local schedules and evaluations use the current admission from
 * their owning Host. Registrations and shutdown remain in bootstrap.
 */
export function createAutomationServices(ctx, {
  storeDir, agentStorePromise, studioBuildPromise, listLocalBuildTargets,
  deployments, configurationPromise, deploymentClientPromise, getAdmission, hostCompatibility,
}) {
  const getService = name => ctx.get(name);
  const assertHostCompatible = () => hostCompatibility?.require('automation');
  const runnerModule = import('../../native-automation-runner.mjs');
  const studioSchedulerPromise = optionalService(Promise.all([
    import('../../studio-scheduler.mjs'), runnerModule,
  ]).then(([{ createStudioScheduler }, { createNativeAutomationRunner }]) => createStudioScheduler({
    storeDir: join(storeDir, 'scheduler'),
    runner: createNativeAutomationRunner({
      getService, assertHostCompatible,
      admit: async agentId => {
        const local = await (await agentStorePromise).get(agentId);
        if (!local) throw Object.assign(new Error('本地自动化目标不存在；云端计划请在云端自动化中创建'), { code: 'SCHEDULE_AGENT_NOT_LOCAL' });
        return getAdmission().ensure(agentId, { agent: local });
      },
    }),
  })), 'scheduler');

  const studioObservabilityPromise = optionalService(
    import('../../studio-observability.mjs').then(({ createStudioObservability }) =>
      createStudioObservability({ storeDir: join(storeDir, 'traces') })),
    'observability',
  );

  const studioEvaluationPromise = optionalService(Promise.all([
    import('../../studio-evaluation.mjs'), runnerModule,
  ]).then(([{ createStudioEvaluation }, { createNativeAutomationRunner }]) => createStudioEvaluation({
    storeDir: join(storeDir, 'evaluations'), listBuilds: listLocalBuildTargets,
    resolveTarget: async locator => {
      const target = (await listLocalBuildTargets()).find(build => build.id === locator);
      if (!target) throw Object.assign(new Error('评测 Build 不存在，请选择已完成的本地构建'), { code: 'EVALUATION_TARGET_NOT_FOUND' });
      await (await studioBuildPromise).build.resolve(target.agentId, target.id);
      return target;
    },
    runner: async request => createNativeAutomationRunner({
      getService, assertHostCompatible, traceIdForTurn: dshTurnTraceId,
      admit: async (agentId, buildId) => {
        const local = await (await agentStorePromise).get(agentId);
        const frozen = await (await studioBuildPromise).build.resolve(agentId, buildId);
        return getAdmission().ensure(agentId, {
          agent: { ...frozen, metadata: { ...local.metadata, ...frozen.metadata, local: true } },
        });
      },
    })({
      ...request, sessionId: `eval-session-${randomUUID()}`,
      occurrenceId: `eval-request-${randomUUID()}`,
    }),
  })), 'evaluation');

  const cloudSchedulesPromise = import('../../cloud-schedules.mjs').then(({ createCloudSchedules }) => createCloudSchedules({
    agents: async () => (await deployments()).agents,
    client: () => deploymentClientPromise,
    resolveConfiguration: async () => (await configurationPromise).resolve(),
  }));
  return {
    studioSchedulerPromise, studioObservabilityPromise, studioEvaluationPromise,
    cloudSchedulesPromise,
  };
}
