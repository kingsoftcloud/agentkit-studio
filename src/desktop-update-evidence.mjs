/** Classify native desktop download evidence without treating a differential plan as a completed transfer. */
export function nativeDownloadEvidence({ log, states, fullBytes, ranges }) {
  if (/Cannot download differentially|fall(?:ing )?back to full download/i.test(log)) return { kind: 'full-fallback' };
  const plan = /Full:\s*([0-9,.]+)\s*KB,\s*To download:\s*([0-9,.]+)\s*KB\s*\(([0-9.]+)%\)/.test(log);
  const completed = states.findLast(state => state.phase === 'verifying');
  if (!plan || !completed || !Number.isSafeInteger(fullBytes)) return { kind: 'not-established' };
  // On macOS the final progress event can count extra bytes. When the updater
  // exposes completed 206 responses, count their payloads against the journal.
  let transferredBytes = completed.transferredBytes;
  if (ranges) {
    transferredBytes = 0;
    for (const range of ranges) {
      const parts = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range);
      if (!parts) return { kind: 'not-established' };
      const [, start, end, size] = parts.map(Number);
      if (size !== fullBytes || start > end || end >= size) return { kind: 'not-established' };
      transferredBytes += end - start + 1;
    }
  }
  if (!Number.isSafeInteger(transferredBytes) || transferredBytes <= 0 || transferredBytes >= fullBytes ||
      transferredBytes !== completed.totalDownloadBytes) return { kind: 'not-established' };
  return { kind: 'native-differential', transferredBytes, fullBytes,
    ratioPercent: Number((100 * transferredBytes / fullBytes).toFixed(2)), actualCompletedProgress: true };
}
