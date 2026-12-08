/** Per-request resource permits stay outside provider input and durable state. */
import { AsyncLocalStorage } from 'node:async_hooks';

const denied = () => Object.assign(new Error('托管记忆请求缺少可信业务授权'), { code: 'MANAGED_RESOURCE_PERMIT_REQUIRED', status: 403 });
const ksxcDenied = () => Object.assign(new Error('KSXC 需要当前用户的托管调用许可。'), { code: 'KSXC_CALLER_PERMIT_REQUIRED', status: 403 });
const ksxcExplicitRequired = () => Object.assign(new Error('此 Agent 尚未配置显式 KSXC 凭据。'), { code: 'KSXC_EXPLICIT_AUTH_REQUIRED', status: 403 });
const agentKeyInvocations = new AsyncLocalStorage();

export function isManagedAgentKeyInvocation() {
  return agentKeyInvocations.getStore()?.active === true;
}

// mem0 bindings do not carry a Host resource permit on older servers.
const MEM0_PERMIT_PLACEHOLDER = 'mem0-no-permit-needed';

export function createManagedResourceContext(runtime) {
  const storage = new AsyncLocalStorage();
  const memoryRef = runtime.declaration?.resources?.memory;
  const memoryId = memoryRef?.id;
  const isMem0 = memoryRef?.memory_type === 'mem0';
  const ksxc = runtime.identity.runtimeName === 'ksxc';
  const invalid = ksxc ? ksxcDenied : denied;
  return {
    async run({ headers, subjectDigest, storageSubjectDigest = subjectDigest, signal, agentKeyCaller = false } = {}, invoke) {
      if (agentKeyCaller && !ksxc) throw ksxcDenied();
      if (!memoryId && !ksxc) return invoke();
      if (ksxc && !/^[a-f0-9]{64}$/.test(subjectDigest || '')) throw ksxcDenied();
      const permit = headers?.['x-agentengine-resource-permit'];
      if (!permit && isMem0 && !ksxc) {
        if (signal?.aborted) throw denied();
        // Backward-compatible fallback when an older control-plane does not
        // issue a permit header for mem0 bindings. When a permit IS provided,
        // it is validated and forwarded below just like ksmem.
        const context = { permit: MEM0_PERMIT_PLACEHOLDER, subjectDigest, active: true, signal };
        try { return await storage.run(context, invoke); }
        finally { context.active = false; }
      }
      if (storageSubjectDigest !== subjectDigest && (!agentKeyCaller || !/^[a-f0-9]{64}$/.test(storageSubjectDigest || ''))) throw invalid();
      if (agentKeyCaller && !permit) throw ksxcExplicitRequired();
      let claims;
      try {
        if (typeof permit !== 'string' || permit.length > 4096 || !/^drp1\.[A-Za-z0-9_-]+\.[a-f0-9]{64}$/.test(permit)) throw invalid();
        claims = JSON.parse(Buffer.from(permit.split('.')[1], 'base64url').toString('utf8'));
      } catch { throw invalid(); }
      // This is consistency checking, not signature verification. Only the
      // control-plane resource endpoint verifies the signature and grants access.
      const ksxcFormat = agentKeyCaller ? 'agentengine.ksxc-agent-caller/v1' : 'agentengine.ksxc-caller/v1';
      if (!(ksxc ? claims?.format === ksxcFormat
        : ['agentengine.dsh-memory-permit/v1', 'agentengine.dsh-memory-permit/v2'].includes(claims?.format))
        || claims.agent_id !== runtime.identity.agentId
        || claims.version_id !== runtime.identity.versionId || claims.manifest_sha256 !== runtime.identity.manifestSha256
        || (claims.memory_id ?? undefined) !== (agentKeyCaller ? undefined : memoryId) || claims.subject_digest !== subjectDigest
        || !Number.isSafeInteger(claims.expires_at) || claims.expires_at <= Date.now() / 1000 || signal?.aborted) throw invalid();
      if (agentKeyCaller && (claims.memory_id !== null || !/^[a-f0-9]{32}$/.test(claims.credential_generation || ''))) throw ksxcDenied();
      if (claims.format.endsWith('/v2') && (claims.partition_version !== 'v2'
        || typeof claims.subject_ref !== 'string' || !/^aeu_[a-f0-9]{64}$/.test(claims.subject_ref)
        || typeof claims.resource_account_id !== 'string' || !claims.resource_account_id.trim())) throw denied();
      const context = { permit, storageSubjectDigest, active: true, signal, agentKeyCaller };
      try { return await agentKeyInvocations.run(agentKeyCaller ? context : undefined, () => storage.run(context, invoke)); }
      finally { context.active = false; }
    },
    permit() {
      const context = storage.getStore();
      if (!memoryId || !context?.active || context.agentKeyCaller || context.signal?.aborted) throw denied();
      return context.permit;
    },
    ksxcPermit(userId) {
      const context = storage.getStore();
      if (!ksxc || !context?.active || context.signal?.aborted || userId !== `aeu_${context.storageSubjectDigest}`) throw ksxcDenied();
      return context.permit;
    },
    signal() {
      const context = storage.getStore();
      if (!context?.active) throw denied();
      return context.signal;
    },
  };
}
