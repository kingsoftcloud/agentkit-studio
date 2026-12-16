const belongs = (data, agentId) => data && typeof data === 'object' && !Array.isArray(data) && (!data.AgentId || data.AgentId === agentId);

// Versions are creation-ordered. An older one can be current after a rollback.
export async function* cloudVersionPages(hostRemote, agentId, signal) {
  for (let page = 1; ; page++) {
    const result = await hostRemote.listCloudAgentVersions(agentId, page, signal, 100);
    if (!belongs(result, agentId) || result.Page !== page || !Number.isSafeInteger(result.PageSize) || result.PageSize < 1
      || !Number.isSafeInteger(result.TotalCount) || result.TotalCount < 0 || !Array.isArray(result.Versions)
      || !result.Versions.every(row => belongs(row, agentId) && typeof row.VersionId === 'string' && row.VersionId)) {
      throw Error('无法核对云端版本与所选智能体。');
    }
    if (signal.aborted) return;
    yield result.Versions;
    if (!result.Versions.length || page * result.PageSize >= result.TotalCount || signal.aborted) return;
  }
}
