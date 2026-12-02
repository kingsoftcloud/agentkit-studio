import { join } from 'node:path';
/** Domain construction only; state belongs to this Host scope. */
export function createDeploymentServices({ storeDir: studioStoreDir, env: runtimeEnv, studioBuildPromise, agentStorePromise, resourceAdaptersPromise, configurationPromise, credentialsService, cloudEndpointOptions, getModels, getPortableBundles, runtimeFetch, ksxcAuthDrafts, serverClientPromise }) {
    let deploymentsPromise;
    const deployments = () => deploymentsPromise ||= Promise.all([import('../../studio-deployments.mjs'), import('../../server-client.mjs'), configurationPromise, studioBuildPromise, resourceAdaptersPromise, agentStorePromise])
        .then(([{ createStudioDeployments }, { createAgentEngineDeploymentClient }, configuration, studio, adapters, localStore]) => createStudioDeployments({
        storeDir: join(studioStoreDir, 'deployments'), ...studio, localStore, portableBundles: getPortableBundles(), models: getModels(), adapters, credentials: credentialsService, configuration, env: runtimeEnv,
        client: createAgentEngineDeploymentClient({ configuration, ...cloudEndpointOptions }), fetchImpl: runtimeFetch,
        ksxcAuthDrafts, serverClientPromise,
    }));
    return { deployments };
}
