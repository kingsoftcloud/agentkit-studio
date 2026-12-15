import { importedCloudAgentId, readCloudDeclarationDraft } from './agent-draft-recovery.mjs';
import { deploymentIdForRequest } from './deployment-store.mjs';
import { parseManagedRuntimeManifest } from './managed-runtime-manifest.mjs';
import { managedResourceBindings } from './managed-resource-contract.mjs';
import { managedDeclaration } from './deployment-versions.mjs';
import { verifyDeploymentStorage } from './deployment-storage.mjs';
import { portableError, sha256 } from './portable-resources.mjs';

export function importedDeclaration(remote) {
  const { runtime, manifest } = managedDeclaration(remote);
  try {
    const declaration = parseManagedRuntimeManifest(manifest, { runtimeName: runtime.Name, runtimeVersion: runtime.Version });
    return { model: declaration.model, bindings: managedResourceBindings(declaration.resources) };
  } catch {
    throw portableError('AGENT_RESTORE_DEFINITION_UNSUPPORTED', '原实例包含当前版本无法安全更新的资源配置，已停止发布。');
  }
}

// An imported draft has no local frozen build for the serving version. Bind an
// update to the original platform declaration, never to a similar name or region.
export async function inspectImportedTarget({ local, scopes, identity, store, client, images, defaultResources, signal }) {
  const { id: agentId, restoreSource: source } = local.metadata;
  const cloudAgentId = importedCloudAgentId(local.metadata, scopes);
  const conflict = row => row.state !== 'DELETED' && (row.state !== 'FAILED' || row.cloudAgentId)
    && (row.plan.agentId === agentId || (scopes.includes(row.plan.credentialScope) && row.cloudAgentId === cloudAgentId));
  if (!cloudAgentId || !identity.accountId || !identity.userUuid || (await store.list()).some(conflict)) {
    throw portableError('PUBLICATION_TARGET_REQUIRED', '无法确认唯一的原部署目标，请核对账号、区域和部署记录。');
  }
  await client.checkDeploymentPermission('update', cloudAgentId, { signal });
  const remote = (await client.forAgent(cloudAgentId).get({}, { signal })).data;
  const verified = readCloudDeclarationDraft({ cloudAgentId, remote, scope: scopes[0] });
  const { deployment, runtime } = managedDeclaration(remote);
  if (!remote.Basic.Name || runtime.Name !== local.spec.runtime.type || source.cloudVersionId !== verified.source.cloudVersionId
    || (source.manifestSha256 && source.manifestSha256 !== verified.manifestSha256)) {
    throw portableError('PUBLICATION_PREVIEW_CHANGED', '原云端实例已换版或运行时不匹配，请核对当前版本后重新生成草稿。');
  }
  if (runtime.StudioBundleArtifact || deployment.ManagedRuntimeConfig?.StudioBundleArtifact) {
    throw portableError('DEPLOYMENT_UPDATE_BUNDLED_UNSUPPORTED', '含运行包的云端实例暂不能从导入草稿原地更新。');
  }
  const declaration = importedDeclaration(remote);
  const { Resource, Scaling, Storage } = deployment;
  if (!Resource?.Cpu || !Resource.Memory || Scaling?.MinReplicas !== 1 || Scaling.MaxReplicas !== 1
    || (Storage !== null && !Storage?.SizeGi)) {
    throw portableError('DEPLOYMENT_RESOURCE_INVALID', '未能确认原实例的单副本规格及存储，请在云端核对。');
  }
  const resources = defaultResources({ cpu: Resource.Cpu, memoryGiB: Resource.Memory, storageGiB: Storage?.SizeGi ?? 0 });
  // Pin the exact serving image, even if the catalog default has moved on.
  const servingImage = { version: runtime.Version, image: runtime.ImageDigest || deployment.ArtifactPath };
  const { catalog, image } = await images.resolve(runtime.Name, undefined, { managed: true, servingImage, signal });
  if (catalog.region !== deployment.Region || (deployment.ArtifactPath && deployment.ArtifactPath !== image.image)) {
    throw portableError('DEPLOYMENT_PROVENANCE_MISMATCH', '原实例的区域或镜像与当前目录不一致，已停止更新。');
  }
  const key = 'import-' + sha256(JSON.stringify([scopes[0], cloudAgentId, agentId]));
  const plan = {
    adopted: true, agentId, name: remote.Basic.Name, agentName: verified.definition.metadata.name, deploymentType: 'ManagedRuntime',
    runtime: runtime.Name, runtimeVersion: image.version, image, resources, environment: catalog.environment, region: catalog.region,
    managedManifestSha256: verified.manifestSha256, credentialScope: scopes[0],
    identity: { kind: identity.kind, accountId: identity.accountId, userUuid: identity.userUuid, userName: identity.userName },
  };
  verifyDeploymentStorage(remote, { plan });
  const record = { id: deploymentIdForRequest(key), state: 'READY', plan, cloudAgentId,
    platformVersionId: source.cloudVersionId, manifestSha256: verified.manifestSha256 };
  return { key, record, catalog, image, ...declaration };
}
