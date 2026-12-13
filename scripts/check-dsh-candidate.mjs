/** Compare a locally verified DSH tag with the current Studio pin without installing or executing candidate code. */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dshPatchRoot, dshPin } from './dsh-pin.mjs';
import { rehearsePatches } from './rehearse-dsh-patches.mjs';

const packages = {
  dsh: 'apps/cli',
  'dsh-agent-team': 'packages/team/agent-team',
  'dsh-api-gateway': 'packages/api/gateway',
  'dsh-util-values': 'packages/util/values',
  cordis: 'vendor/cordis',
};
const versionPattern = /^\d+\.\d+\.\d+(?:-[\da-z]+(?:\.[\da-z]+)*)?$/;

async function publication(name, version, request, nodeRange) {
  try {
    const url = 'https://registry.npmjs.org/' + name.replace('/', '%2f') + '/' + version;
    const response = await request(url, { signal: AbortSignal.timeout(12000), redirect: 'error' });
    if (response.status === 404) return 'missing';
    if (!response.ok) return 'unavailable';
    const metadata = await response.json();
    if (name === '@deepseek-ai/dsh' && metadata.engines?.node !== nodeRange) return 'invalid';
    return metadata.name === name && metadata.version === version
      && /^sha512-[A-Za-z0-9+/]{86}==$/.test(metadata.dist?.integrity) ? 'published' : 'invalid';
  } catch {
    return 'unavailable';
  }
}

export async function checkDshCandidate({ checkout, tag, patches = dshPatchRoot, request = fetch }) {
  if (!tag?.startsWith('dsh-v') || !versionPattern.test(tag.slice(5))) throw new Error('expected a DSH release tag');
  const git = (...args) => execFileSync('git', args, { cwd: checkout, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const resolveTag = () => git('rev-parse', '--verify', 'refs/tags/' + tag + '^{commit}');
  const commit = resolveTag();
  const version = tag.slice(5);
  const read = path => JSON.parse(git('show', commit + ':' + path));
  const root = read('package.json');
  if (root.name !== '@deepseek-ai/dsh-root' || root.version !== version || typeof root.engines?.node !== 'string' || !root.engines.node.trim()) {
    throw new Error('DSH root metadata does not match the release tag');
  }
  const inputs = Object.entries(packages).map(([key, dir]) => {
    const name = '@deepseek-ai/' + key;
    const pkg = read(dir + '/package.json');
    if (pkg.name !== name || typeof pkg.version !== 'string' || !versionPattern.test(pkg.version) || (key !== 'cordis' && pkg.version !== version)) {
      throw new Error('candidate package identity or version mismatch for ' + name);
    }
    if (key === 'dsh' && pkg.engines?.node !== root.engines.node) throw new Error('DSH CLI and root Node ranges differ');
    return { name, version: pkg.version };
  });
  const report = await rehearsePatches({ checkout, commit, patches });
  const publications = await Promise.all(inputs.map(async entry => ({
    ...entry, status: await publication(entry.name, entry.version, request, root.engines.node),
  })));
  if (resolveTag() !== commit || git('rev-parse', 'HEAD') !== commit || git('status', '--porcelain', '--untracked-files=normal')) {
    throw new Error('candidate changed during publication check');
  }
  return {
    tag, nodeRange: root.engines.node, nodeRangeChanged: root.engines.node !== dshPin.nodeRange, publications,
    publicationPassed: publications.every(entry => entry.status === 'published'),
    reviewPatches: report.upstreamFileCount === null ? null
      : report.patches.filter(result => result.upstreamFiles.length || result.upstreamTests.length).map(result => result.id),
    ...report,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [checkout, tag, ...extra] = process.argv.slice(2);
  if (!checkout || !tag || extra.length) throw new Error('usage: check-dsh-candidate.mjs <clean-checkout> <dsh-vX.Y.Z[-rc.N]>');
  const report = await checkDshCandidate({ checkout, tag });
  console.log(JSON.stringify(report, null, 2));
  if (!report.sourceCheckPassed || !report.publicationPassed || report.reviewPatches === null) process.exitCode = 1;
}
