import { HARNESS_SERVICE_PRESET_SUFFIX } from '../../harness-service-preset.mjs';

/** Follow DSH catalog order and list only Sessions with a recorded Studio Agent preset. */
export function recentAgentSessions(snapshot, agentId) {
  if (snapshot?.phase !== 'ready' || !/^ar-local-[a-f0-9]{16}$/.test(agentId || '')) return [];
  const prefix = `agentkit-studio-agent-${agentId}-r`;
  const sessions = [];
  for (const id of snapshot.ids) {
    const row = snapshot.byId[id];
    const preset = row?.projectionValues?.agentPreset;
    if (row?.id !== id || row.blank !== false || row.origin === 'subagent' || typeof preset !== 'string' || !preset.startsWith(prefix)) continue;
    const version = preset.endsWith(HARNESS_SERVICE_PRESET_SUFFIX)
      ? preset.slice(prefix.length, -HARNESS_SERVICE_PRESET_SUFFIX.length) : preset.slice(prefix.length);
    if (!/^[1-9][0-9]{0,15}(?:-build_[a-f0-9]{20})?$/.test(version)) continue;
    sessions.push(row);
    if (sessions.length === 5) break;
  }
  return sessions;
}
