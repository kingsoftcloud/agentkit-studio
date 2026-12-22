import { createKsxcRoute } from './ksxc.mjs';
import { createHostRoutes } from './host.mjs';
import { createTemplateRoutes } from './templates.mjs';
import { createResourceRoutes } from './resources.mjs';
import { createCredentialDeleteRoute, createCredentialRoute } from './credentials.mjs';
import { createBuildRoutes } from './builds.mjs';
import { createDeploymentRoutes } from './deployments.mjs';
import { createModelRoutes } from './models.mjs';
import { createAgentRoutes } from './agents.mjs';
import { createSkillRoutes } from './skills.mjs';
import { createPluginRoutes } from './plugins.mjs';
import { createStarHarnessRoutes } from './star-harness.mjs';
import { createSessionRoutes } from './sessions.mjs';
import { createScheduleRoutes } from './schedules.mjs';
import { createTraceRoutes } from './traces.mjs';
import { createEvaluationRoutes } from './evaluations.mjs';
import { createServerActionRoutes } from './server.mjs';
import { createIntegrationServices } from '../services/integrations.mjs';
import { handleStudioMobileRemote } from '../services/mobile-remote.mjs';

/** Each domain captures only its declared dependencies from this Host. */
export function createStudioRoutes(ctx, services) {
  const deps = { ...createIntegrationServices(ctx), ...services, ctx };
  const resources = createResourceRoutes(deps);
  const credentials = createCredentialRoute(deps);
  const deleteCredential = createCredentialDeleteRoute(deps);
  const builds = createBuildRoutes(deps);
  const models = createModelRoutes(deps);
  const templates = createTemplateRoutes(deps);
  return Object.freeze({
    templates, platform: templates, teams: templates, 'team-templates': templates, 'template-resources': templates, 'template-workflows': templates,
    host: createHostRoutes(deps),
    resources, mcp: resources,
    credentials: (endpoint, payload) => endpoint === 'delete' ? deleteCredential(payload) : credentials(payload),
    builds, operations: builds,
    deployments: createDeploymentRoutes(deps),
    models, settings: models,
    agents: createAgentRoutes(deps),
    skills: createSkillRoutes(deps),
    plugins: createPluginRoutes(deps),
    ksxc: createKsxcRoute(deps.ksxc, () => ctx.emit('llm/models-updated', 'ksxc'), deps),
    'star-harness': createStarHarnessRoutes(deps.starHarness),
    'mobile-remote': (endpoint, payload, signal, admission) => handleStudioMobileRemote({
      mobileRemote: deps.mobileRemote, ...admission, endpoint, payload, signal,
    }),
    sessions: createSessionRoutes(deps),
    schedules: createScheduleRoutes(deps),
    traces: createTraceRoutes(deps),
    evaluations: createEvaluationRoutes(deps),
    server: createServerActionRoutes(deps),
  });
}
