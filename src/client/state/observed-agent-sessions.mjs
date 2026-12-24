import { matchesLocalAgentPreset } from '../../harness-service-preset.mjs';

// Trace polling must include running sessions on every page.
export function runningAgentSessionIds(snapshot, agentId) {
  if (snapshot?.phase !== 'ready') return [];
  return snapshot.ids.filter(id => {
    const row = snapshot.byId[id];
    return row?.running && matchesLocalAgentPreset(row.projectionValues?.agentPreset, agentId);
  });
}

/** Follow DSH catalog order and list only Sessions with a recorded Studio Agent preset. */
export function recentAgentSessions(snapshot, agentId) {
  if (snapshot?.phase !== 'ready' || !/^ar-local-[a-f0-9]{16}$/.test(agentId || '')) return [];
  const sessions = [];
  for (const id of snapshot.ids) {
    const row = snapshot.byId[id];
    const preset = row?.projectionValues?.agentPreset;
    if (row?.id !== id || row.blank !== false || row.origin === 'subagent' || !matchesLocalAgentPreset(preset, agentId)) continue;
    sessions.push(row);
  }
  return sessions;
}
