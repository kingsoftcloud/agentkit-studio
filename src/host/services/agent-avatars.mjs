const localId = /^ar-local-[a-f0-9]{16}$/;
const cloudId = /^ar-(?!local-)[A-Za-z0-9-]+$/;
const unavailable = () => Object.assign(new Error('当前工作区或云端范围内无法确认该 Agent'), { code: 'AGENT_AVATAR_AGENT_UNAVAILABLE' });
const agentIdOf = agent => agent?.metadata?.id || agent?.id;

/** Resolve a presentation identity using the same scoped receipt and Agent reads as the workbench. */
export function createAgentAvatars({ store, agentStorePromise, deployments, workbench }) {
  const scope = async () => (await deployments()).workbenchScope();
  const safeScope = () => scope().catch(() => null);
  const localAvatar = agentId => store.get('local', agentId);
  async function decorate(agent, cloudScope) {
    const id = agentIdOf(agent);
    if (!id) return agent;
    const linked = agent.source === 'studio-deployment' ? agent.deployment?.agentId : null;
    const avatarUrl = localId.test(id) ? await localAvatar(id)
      : linked && cloudScope ? await localAvatar(linked) : cloudScope ? await store.get(cloudScope, id) : null;
    return avatarUrl ? { ...agent, avatarUrl } : agent;
  }
  return {
    async catalog(result) {
      const cloudScope = result.items.some(agent => !localId.test(agentIdOf(agent))) ? await safeScope() : null;
      return { ...result, items: await Promise.all(result.items.map(agent => decorate(agent, cloudScope))) };
    },
    async list(result) {
      const cloudScope = result.items.some(row => row.cloudAgent && !row.localAgent) ? await safeScope() : null;
      return { ...result, items: await Promise.all(result.items.map(async row => {
        const localAgent = await decorate(row.localAgent);
        if (!row.agent) return { ...row, localAgent };
        const cloudAgent = localAgent?.avatarUrl && row.cloudAgent ? { ...row.cloudAgent, avatarUrl: localAgent.avatarUrl }
          : await decorate(row.cloudAgent, cloudScope);
        return { ...row, localAgent, cloudAgent, agent: localAgent || cloudAgent };
      })) };
    },
    async detail(result) {
      const { localAgent, cloudAgent, deployments: receipts, selectedDeploymentId } = result;
      const local = localAgent ? await decorate(localAgent) : null;
      const selected = receipts.find(receipt => receipt.id === selectedDeploymentId);
      const avatarUrl = selected?.agentId ? (selected.agentId === agentIdOf(local) ? local.avatarUrl || null : await localAvatar(selected.agentId))
        : cloudAgent ? (await decorate(cloudAgent, await safeScope())).avatarUrl || null : null;
      return { ...result, localAgent: local, cloudAgent: cloudAgent && avatarUrl ? { ...cloudAgent, avatarUrl } : cloudAgent,
        avatarUrl: local?.avatarUrl || avatarUrl };
    },
    async set({ agentId, avatarUrl } = {}, signal) {
      if (typeof agentId !== 'string' || (!localId.test(agentId) && !cloudId.test(agentId))) throw unavailable();
      let key = agentId, writeScope = 'local';
      if (localId.test(agentId)) {
        const agent = await (await agentStorePromise).get(agentId);
        if (agentIdOf(agent) !== agentId) throw unavailable();
      } else {
        const currentScope = await safeScope();
        if (!currentScope) throw unavailable();
        const detail = await workbench.get({ agentId }, signal).catch(() => {
          signal?.throwIfAborted();
          throw unavailable();
        });
        if (detail.cloudAgent?.metadata?.id !== agentId || currentScope !== await safeScope()) throw unavailable();
        const selected = detail.deployments.find(receipt => receipt.id === detail.selectedDeploymentId && receipt.cloudAgentId === agentId);
        key = selected?.agentId || agentId;
        if (!selected) writeScope = currentScope;
      }
      signal?.throwIfAborted();
      return { agentId, avatarUrl: await store.set(writeScope, key, avatarUrl) };
    },
  };
}
