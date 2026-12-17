/** Shared managed resource references. Credential resolution stays in the Host. */
import { platformBinding } from './platform-resource-bindings.mjs';
import { isMaskedSecret } from './secret-mask.mjs';

export const MANAGED_RESOURCE_CONTRACT = 'agentengine.resources/v1';
const fields = new Set(['knowledge_base', 'memory', 'skill_space', 'skill_spaces', 'mcp_servers']);
const mapping = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = () => { throw Object.assign(new Error('Invalid managed resource references'), { code: 'MANAGED_RESOURCE_INVALID' }); };
const blockedHeaders = new Set(['host', 'connection', 'content-length', 'transfer-encoding', 'accept', 'content-type', 'mcp-protocol-version', 'mcp-session-id', '__proto__', 'constructor', 'prototype']);

function validateMcpEnvRefs(envRefs) {
  if (!mapping(envRefs) || Object.keys(envRefs).length > 16) fail();
  const names = new Set();
  for (const [header, name] of Object.entries(envRefs)) {
    const key = header.toLowerCase();
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(header) || blockedHeaders.has(key) || names.has(key)) fail();
    // Only caller-supplied MCP credentials cross into the managed Host.
    if (typeof name !== 'string' || !/^MCP_[A-Z0-9_]{1,124}$/.test(name) || !/(KEY|TOKEN|SECRET|PASSWORD)/.test(name)) fail();
    names.add(key);
  }
}

function directMcp(item) {
  if (Object.keys(item).some(key => !['id', 'endpoint', 'transport', 'env_refs', 'auth_mode', 'description', 'oauth'].includes(key))) fail();
  if (['auth_mode', 'description', 'oauth'].some(key => Object.hasOwn(item, key))) {
    if (item.auth_mode !== 'oauth' || Object.hasOwn(item, 'env_refs') || (item.transport || 'http') !== 'http'
      || !/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(item.id)
      || typeof item.description !== 'string' || !item.description.length || item.description.length > 4096) fail();
    const options = item.oauth;
    if (!mapping(options) || Object.keys(options).some(key => !['scopes', 'client_id'].includes(key))
      || (Object.hasOwn(options, 'client_id') && (typeof options.client_id !== 'string' || !options.client_id.length || options.client_id.length > 256))
      || !Array.isArray(options.scopes) || !options.scopes.length || options.scopes.length > 32
      || options.scopes.some(scope => typeof scope !== 'string' || !/^[\x21\x23-\x5b\x5d-\x7e]{1,256}$/.test(scope))) fail();
  }
  if (typeof item.endpoint !== 'string' || item.endpoint.length > 2048 || !/^[\x21-\x7e]+$/.test(item.endpoint)
    || !/^https?:\/\/[^/]/.test(item.endpoint) || /[\\?#]/.test(item.endpoint)) fail();
  let endpoint;
  try { endpoint = new URL(item.endpoint); } catch { fail(); }
  if (!endpoint.hostname || !/^[A-Za-z0-9_.:[\]-]+$/.test(endpoint.hostname) || endpoint.username || endpoint.password || endpoint.port === '0') fail();
  if (Object.hasOwn(item, 'transport') && !['http', 'sse'].includes(item.transport)) fail();
  if (Object.hasOwn(item, 'env_refs')) validateMcpEnvRefs(item.env_refs);
}

export function validateManagedResources(value) {
  function reference(item, { memory = false } = {}) {
    const allowed = ['id', 'region', ...(memory ? ['memory_type', 'ksmem_scene_id'] : [])];
    if (!mapping(item) || !Object.hasOwn(item, 'id') || Object.keys(item).some(key => !allowed.includes(key))) fail();
    if (typeof item.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(item.id)) fail();
    if (Object.hasOwn(item, 'region') && (typeof item.region !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(item.region))) fail();
    if (Object.hasOwn(item, 'memory_type') && !['ksmem', 'mem0'].includes(item.memory_type)) fail();
    if (Object.hasOwn(item, 'ksmem_scene_id')) {
      if (item.memory_type === 'mem0') fail();
      if (typeof item.ksmem_scene_id !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(item.ksmem_scene_id)) fail();
    }
  }
  if (!mapping(value) || Object.keys(value).some(key => !fields.has(key))) fail();
  if (Object.hasOwn(value, 'skill_space') && Object.hasOwn(value, 'skill_spaces')) fail();
  for (const [key, item] of Object.entries(value)) {
    if (key === 'knowledge_base' && mapping(item) && !Array.isArray(item)) {
      // Single binding with optional additional_dataset_ids / additional_retrievals for multi-KB.
      const allowed = ['id', 'region', 'additional_dataset_ids', 'additional_retrievals'];
      if (Object.keys(item).some(k => !allowed.includes(k))) fail();
      if (typeof item.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(item.id)) fail();
      if (Object.hasOwn(item, 'region') && (typeof item.region !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(item.region))) fail();
      const allIds = new Set([item.id]);
      if (Object.hasOwn(item, 'additional_dataset_ids')) {
        if (!Array.isArray(item.additional_dataset_ids) || item.additional_dataset_ids.length > 9) fail();
        for (const dsId of item.additional_dataset_ids) {
          if (typeof dsId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(dsId)) fail();
          if (allIds.has(dsId)) fail();
          allIds.add(dsId);
        }
      }
      if (Object.hasOwn(item, 'additional_retrievals')) {
        if (!mapping(item.additional_retrievals)) fail();
        for (const [dsId, policy] of Object.entries(item.additional_retrievals)) {
          if (typeof dsId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(dsId)) fail();
          if (!allIds.has(dsId)) fail();
          if (!mapping(policy) || Object.keys(policy).some(k => k !== 'custom_instruction')) fail();
          if (!Object.hasOwn(policy, 'custom_instruction') || typeof policy.custom_instruction !== 'string' || policy.custom_instruction.length > 4096) fail();
        }
      }
      continue;
    }
    if (!['mcp_servers', 'skill_spaces', 'knowledge_base'].includes(key)) { reference(item, { memory: key === 'memory' }); continue; }
    const maxItems = key === 'mcp_servers' ? 64 : 16;
    if (!Array.isArray(item) || item.length > maxItems) fail();
    const ids = new Set();
    for (const binding of item) {
      if (key === 'mcp_servers' && mapping(binding) && Object.hasOwn(binding, 'endpoint')) {
        reference({ id: binding.id });
        directMcp(binding);
      } else if (key === 'mcp_servers' && mapping(binding) && Object.hasOwn(binding, 'env_refs')) {
        // Platform MCPs are resolved by the Server resource proxy. They use an
        // ID-only binding while still declaring the explicitly forwarded API
        // key header for the managed Host.
        if (Object.keys(binding).some(field => !['id', 'region', 'env_refs'].includes(field))) fail();
        if (typeof binding.id !== 'string' || !binding.id.startsWith('mcp-')) fail();
        reference({ id: binding.id, ...(Object.hasOwn(binding, 'region') ? { region: binding.region } : {}) });
        validateMcpEnvRefs(binding.env_refs);
      } else reference(binding);
      if (ids.has(binding.id)) fail();
      ids.add(binding.id);
    }
  }
  return structuredClone(value);
}

export function managedResourceBindings(resources) {
  if (resources === undefined) return {};
  const refs = validateManagedResources(resources);
  const plugins = [];
  const entries = [['knowledge-base', refs.knowledge_base], ['memory-instance', refs.memory],
    ...(refs.skill_space ? [['skill-space', refs.skill_space]] : (refs.skill_spaces || []).map(ref => ['skill-space', ref]))];
  for (const [kind, ref] of entries) {
    if (!ref) continue;
    const items = Array.isArray(ref) ? ref : [ref];
    for (const item of items) {
      const binding = platformBinding(kind, item.id, { items: [item], connectionRef: 'agentengine-server',
        pluginRef: '@kingsoftcloud/agentkit-studio/platform-resources', componentId: kind, pluginSnapshotDigest: 'platform-resources-v1' });
      if (kind === 'skill-space' && refs.skill_spaces) binding.config.binding.id = `platform-skill-space-${item.id}`;
      if (kind === 'knowledge-base' && Array.isArray(refs.knowledge_base)) binding.config.binding.id = `platform-knowledge-base-${item.id}`;
      plugins.push(binding);
    }
  }
  return { ...(plugins.length ? { plugins } : {}), ...(refs.mcp_servers?.length ? {
    mcpServers: refs.mcp_servers.map(({ id, endpoint, transport, env_refs, ...metadata }) => endpoint
      ? { resourceId: id, endpointUrl: endpoint, transport: transport || 'http', ...(env_refs ? { envRefs: env_refs } : {}),
        ...(metadata.auth_mode === 'oauth' ? {authMode: 'oauth', description: metadata.description, oauth: metadata.oauth} : {}) }
      : { resourceId: id, ...metadata, ...(env_refs ? { envRefs: env_refs } : {}) }),
  } : {}) };
}

/** Only explicitly bound caller credentials may cross into a managed Host. */
export function managedResourceCredentialNames(resources) {
  if (resources === undefined) return [];
  const refs = validateManagedResources(resources);
  return [...new Set((refs.mcp_servers || []).flatMap(item => Object.values(item.env_refs || {})))].sort();
}

export function validManagedMcpCredential(value) {
  return typeof value === 'string' && Boolean(value.trim()) && value.length <= 8192
    && /^[\x20-\x7e]+$/.test(value) && !isMaskedSecret(value);
}
