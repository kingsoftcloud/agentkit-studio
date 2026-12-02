import { BuildError } from '../../studio-build.mjs';

const text = value => typeof value === 'string' ? value : undefined;
const reference = value => text(value) ?? text(value?.resourceId) ?? text(value?.id) ?? text(value?.name);
const references = values => Array.isArray(values) ? values.map(reference).filter(Boolean) : undefined;
const platformKinds = new Set(['knowledge-base', 'memory-instance', 'skill-space']);

/** Read the small definition projection without returning credentials or bundle bytes. */
function comparableDefinition({ spec, metadata }) {
  const bindings = spec.bindings || {};
  const resources = Array.isArray(bindings.plugins) ? bindings.plugins.flatMap(plugin => {
    const resource = plugin?.config?.binding?.resource;
    const id = reference(resource);
    return platformKinds.has(resource?.kind) && id ? [{ kind: resource.kind, id }] : [];
  }) : undefined;
  return {
    name: text(metadata.name), description: text(spec.description) ?? text(metadata.description),
    runtime: text(spec.runtime?.type), systemPrompt: text(spec.instructions?.system) ?? text(spec.prompt),
    taskPrompt: text(spec.instructions?.task),
    models: references(bindings.modelProfileIds ?? (bindings.modelProfileId ? [bindings.modelProfileId] : undefined)),
    mcpServers: references(bindings.mcpServers), skills: references(bindings.skills), tools: references(bindings.tools), resources,
    memoryEnabled: typeof spec.memory?.enabled === 'boolean' ? spec.memory.enabled : undefined,
  };
}

/** Frozen Build and operation routes; the Host owns admission and cancellation. */
export function createBuildRoutes({ studioBuildPromise, agentStorePromise, serverClientPromise, portableBundles }) {
  return async (endpoint, payload, signal) => {
    const serverClient = endpoint === 'builds/definition' ? undefined : await serverClientPromise;
    if (endpoint === 'builds/create' || endpoint === 'builds/list' || endpoint === 'builds/definition' || endpoint === 'builds/download' || endpoint === 'builds/export-portable' || endpoint === 'operations/list' || endpoint === 'operations/cancel') {
      const studio = await studioBuildPromise;
      try {
        if (endpoint === 'builds/create') {
          const { submitAgentBuild } = await import('../../build-operation.mjs');
          return { ok: true, value: await submitAgentBuild({ payload, localStore: await agentStorePromise, serverClient, ...studio, signal }) };
        }
        if (endpoint === 'builds/list') {
          const agentId = String(payload?.agentId || '').trim();
          if (!agentId) return { ok: true, value: { items: [] } };
          return { ok: true, value: { items: await studio.build.list(agentId) } };
        }
        if (endpoint === 'builds/definition') {
          const { agentId, buildId } = payload || {};
          if (typeof agentId !== 'string' || typeof buildId !== 'string') throw new BuildError('BUILD_DEFINITION_INVALID', '缺少有效的 Agent 或 Build 标识');
          const record = await studio.build.resolve(agentId, buildId);
          signal?.throwIfAborted();
          const revision = record?.metadata?.revision;
          if (record?.metadata?.id !== agentId || record.buildId !== buildId || !Number.isSafeInteger(revision) || revision < 1 || !record.spec) {
            throw new BuildError('BUILD_DEFINITION_INVALID', '冻结定义与所选构建不一致');
          }
          return { ok: true, value: { agentId, buildId, revision, definition: comparableDefinition(record) } };
        }
        if (endpoint === 'builds/export-portable') {
          try { return { ok: true, value: await portableBundles.prepare(String(payload?.agentId || ''), String(payload?.buildId || '')) }; }
          catch (error) { return { ok: false, error: { code: error?.code || 'PORTABLE_EXPORT_FAILED', message: error?.code?.startsWith('PORTABLE_') ? error.message : '运行包导出失败，请检查绑定的资源是否可读取', details: {} } }; }
        }
        if (endpoint === 'builds/download') return { ok: true, value: await studio.build.download(String(payload?.agentId || ''), String(payload?.buildId || '')) };
        if (endpoint === 'operations/list') {
          const items = await studio.operations.list({ resourceId: String(payload?.resourceId || '') || undefined, kind: String(payload?.kind || '') || undefined });
          return { ok: true, value: { items } };
        }
        const operation = await studio.operations.cancel(String(payload?.operationId || ''));
        return { ok: true, value: operation };
      } catch (error) {
        return { ok: false, error: {
          code: error?.code || 'STUDIO_OPERATION_FAILED',
          message: error instanceof Error ? error.message : String(error),
          details: error?.details || {},
        } };
      }
    }
  };
}
