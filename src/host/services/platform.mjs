import { createCloudRuntimeFetch } from '../../cloud-runtime-fetch.mjs';
/** Domain construction only; state belongs to this Host scope. */
export function createPlatformServices(ctx, { env: runtimeEnv, portableRuntime, managedRuntime, managedResourceContext, cloudEndpointOptions, configurationHome }) {
    const configurationPromise = import('../../global-config.mjs').then(({ createGlobalConfiguration }) => createGlobalConfiguration({
        env: runtimeEnv,
        home: configurationHome,
        inheritLegacy: !portableRuntime && !managedRuntime && runtimeEnv.AGENTKIT_STUDIO_INHERIT_LEGACY_CONFIG !== '0',
    }));
    const credentialsService = ctx.get('credentials');
    const serverClientPromise = managedRuntime
        ? import('../../managed-resource-client.mjs').then(({ createManagedResourceClient }) => createManagedResourceClient({ runtime: managedRuntime, env: runtimeEnv, getResourcePermit: () => managedResourceContext?.permit(), getResourceSignal: () => managedResourceContext?.signal() }))
        : configurationPromise.then(configuration => import('../../server-client.mjs').then(({ createAgentEngineClient }) => createAgentEngineClient({
        configuration, credentials: credentialsService,
        sessionToken: runtimeEnv.AGENTKIT_STUDIO_HOST_SESSION_TOKEN || '',
        serverUrl: runtimeEnv.AGENTKIT_STUDIO_HOST_URL || '',
        ...cloudEndpointOptions,
    })));
    const deploymentClientPromise = Promise.all([import('../../server-client.mjs'), configurationPromise])
        .then(([{ createAgentEngineDeploymentClient }, configuration]) => createAgentEngineDeploymentClient({ configuration, ...cloudEndpointOptions }));
    const cloudObservationClientPromise = managedRuntime ? null : Promise.all([import('../../server-client.mjs'), configurationPromise])
        .then(([{ createCloudObservationClient }, configuration]) => createCloudObservationClient({ configuration, ...cloudEndpointOptions }));
    const nativeDshConfig = !managedRuntime && !portableRuntime && runtimeEnv.AGENTKIT_STUDIO_NATIVE_DSH_CONFIG_FILE;
    let nativeDshCarrier;
    const getNativeDshCarrier = nativeDshConfig ? () => {
        if (!nativeDshCarrier) {
            const pending = import('./native-dsh-cloud.mjs').then(({ createNativeDshCloudCarrier }) => createNativeDshCloudCarrier(nativeDshConfig));
            nativeDshCarrier = pending;
            void pending.catch(() => { if (nativeDshCarrier === pending) nativeDshCarrier = undefined; });
        }
        return nativeDshCarrier;
    } : undefined;
    if (getNativeDshCarrier) {
        ctx.effect(() => () => nativeDshCarrier?.then(carrier => carrier.close(), () => {}), 'agentkit-studio: DEV native DSH carrier lifetime');
    }
    const runtimeFetch = createCloudRuntimeFetch({ configuration: configurationPromise });
    ctx.effect(() => () => runtimeFetch.close(), 'agentkit-studio: cloud runtime transport lifetime');
    return { configurationPromise, credentialsService, serverClientPromise, deploymentClientPromise, cloudObservationClientPromise, runtimeFetch, getNativeDshCarrier };
}
