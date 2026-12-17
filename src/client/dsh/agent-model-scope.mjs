import { CLOUD_PROVIDER } from '../../cloud-chat-contract.mjs';
import { selectSessionModel } from './session-entry.mjs';

export const isStudioPreset = preset => typeof preset === 'string' && preset.startsWith('agentkit-studio-agent-');

// This is a view of the shared catalog. The Session's committed preset, not
// the welcome picker's display state, owns the scope (including after restore).
export function scopeSessionModels(directory, host, preset, cwd) {
  if (!directory?.setModelScope) return;
  if (!isStudioPreset(preset)) {
    return directory.setModelScope({ accepts: provider => provider !== CLOUD_PROVIDER });
  }
  const request = new AbortController();
  const blocked = { accepts: () => false, saveDefault: false };
  let clear;
  async function load() {
    if (request.signal.aborted) return;
    clear = directory.setModelScope(blocked);
    try {
      const { models } = await host.presetModels(preset, cwd, request.signal);
      if (request.signal.aborted) return;
      clear = directory.setModelScope({
        accepts: (provider, model) => models.some(row => row.provider === provider && (model === undefined || row.model === model)),
        saveDefault: false,
      });
    } catch {
      if (request.signal.aborted) return;
      // Keep unrelated models hidden. Both the retry button and reopening the picker call load.
      clear = directory.setModelScope({ ...blocked, error: '读取 Agent 绑定模型失败', retry: load });
    }
  }
  void load();
  return () => { request.abort(); clear(); };
}

export async function restoreOrdinaryModel(remote, sessionId, previous) {
  const result = await remote.models.catalog();
  if (!result.ok) throw new Error(result.error.message);
  const { groups, default: preferred } = result.value;
  const available = groups.filter(group => group.id !== CLOUD_PROVIDER && group.models.length);
  const selection = [previous, preferred].find(route => route && available.some(group =>
    group.id === route.provider && group.models.some(model => model.id === route.model)))
    ?? (available.length && { provider: available[0].id, model: available[0].models[0].id });
  if (!selection) throw new Error('请先在设置中配置可用模型');
  const saved = await selectSessionModel(remote, { sessionId, ...selection, saveDefault: false });
  if (!saved.ok) throw new Error(saved.error.message);
}
