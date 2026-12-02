const text = value => typeof value === 'string' ? value : undefined;
const reference = value => text(value) ?? text(value?.resourceId) ?? text(value?.id) ?? text(value?.name);
const references = values => Array.isArray(values) ? values.map(reference).filter(Boolean) : undefined;
const platformKinds = new Set(['knowledge-base', 'memory-instance', 'skill-space']);

/** A display allowlist for frozen definitions, used by both Build and Release comparisons. */
export function comparableDefinition({ spec, metadata }) {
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
