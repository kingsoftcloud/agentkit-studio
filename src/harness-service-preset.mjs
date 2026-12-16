export const HARNESS_SERVICE_PRESET_SUFFIX = '-harness-service';

export function matchesLocalAgentPreset(preset, agentId) {
  if (typeof agentId !== 'string' || !/^ar-local-[a-f0-9]{16}$/.test(agentId) || typeof preset !== 'string') return false;
  const prefix = `agentkit-studio-agent-${agentId}-r`;
  if (!preset.startsWith(prefix)) return false;
  const version = preset.endsWith(HARNESS_SERVICE_PRESET_SUFFIX)
    ? preset.slice(prefix.length, -HARNESS_SERVICE_PRESET_SUFFIX.length) : preset.slice(prefix.length);
  return /^[1-9][0-9]{0,15}(?:-build_[a-f0-9]{20})?$/.test(version);
}
