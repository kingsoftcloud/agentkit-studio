/** Match the DSH headless completion boundary before shutting down a Team. */
export async function waitForTeamIdle(lead, subagents) {
  // The 0.2.x seed Host predates the subagent tree join.
  if (!subagents?.waitForTreeWork) return lead.whenIdle();
  while (true) {
    await lead.whenIdle();
    const seq = lead.session.seq;
    // Settlement can wake the lead even if the child already left the tree.
    if (!await subagents.waitForTreeWork(lead)
      && lead.status === 'idle' && lead.session.seq === seq) return;
  }
}
