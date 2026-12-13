/** Node.js support matrix inherited from the DSH 0.3.0 runtime.
 *
 * DSH accepts Node 24 starting at 24.22.3 and Node 26 starting at 26.13.1;
 * later majors are accepted by the same >=26.13.1 range. These minimums also
 * include the October 2026 Brotli and TLS security fixes.
 */
const FIXED_MINIMUMS = Object.freeze({
  24: Object.freeze([22, 3]),
  26: Object.freeze([13, 1]),
});

export const NODE_VERSION_GUIDANCE = 'Node.js 24.22.3+（24.x）或 26.13.1+（26.x 及更新主版本）';

/** Parse `v22.23.4` / `22.23.4` into [major, minor, patch]. */
export function parseNodeVersion(version) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/u.exec(String(version).trim());
  if (!match) throw new Error(`无法解析 Node.js 版本：${version}`);
  return match.slice(1, 4).map(Number);
}

export function nodeVersionSupported(version) {
  const [major, minor, patch] = parseNodeVersion(version);
  const minimum = FIXED_MINIMUMS[major];
  if (minimum === undefined) return major > 26;
  const [minimumMinor, minimumPatch] = minimum;
  return minor > minimumMinor || (minor === minimumMinor && patch >= minimumPatch);
}

export function nodeVersionSummary(version) {
  return `Node.js ${version}（DSH 基线 24.22.3 / 26.13.1）`;
}
