import { join } from 'node:path';
import { releaseAgentPresets } from '../../agent-preset-admission.mjs';
/** Domain construction only; state belongs to this Host scope. */
export function createDeploymentServices({ storeDir: studioStoreDir, env: runtimeEnv, studioBuildPromise, agentStorePromise, resourceAdaptersPromise, configurationPromise, credentialsService, cloudEndpointOptions, getModels, getPortableBundles, runtimeFetch, ksxcAuthDrafts, serverClientPromise, getAdmission }) {
    let deploymentsPromise;
    const deployments = () => deploymentsPromise ||= Promise.all([import('../../studio-deployments.mjs'), import('../../server-client.mjs'), configurationPromise, studioBuildPromise, resourceAdaptersPromise, agentStorePromise])
        .then(([{ createStudioDeployments }, { createAgentEngineDeploymentClient }, configuration, studio, adapters, localStore]) => createStudioDeployments({
        storeDir: join(studioStoreDir, 'deployments'), ...studio, localStore, portableBundles: getPortableBundles(), models: getModels(), adapters, credentials: credentialsService, configuration, env: runtimeEnv,
        client: createAgentEngineDeploymentClient({ configuration, ...cloudEndpointOptions }), fetchImpl: runtimeFetch,
        ksxcAuthDrafts, serverClientPromise,
        onDeleted: agentId => releaseAgentPresets(getAdmission, agentId, { local: false }),
    }));
    return { deployments };
}
