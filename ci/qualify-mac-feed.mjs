// Check both public ZIPs over the real network. No macOS UI or signing material
// is needed here. The client rebuild proof travels in the signed build archive.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { prepareBaseline } from '../scripts/prepare-stable-baseline.mjs';
import { verifyFeed } from '../scripts/desktop-release.mjs';
import { identifyFeed, origin } from '../scripts/stable-candidate-feed.mjs';

const { BASELINE_VERSION: previous, TARGET_VERSION: version, GITHUB_SHA, STUDIO_REF } = process.env;
if (process.env.GITHUB_REF !== 'refs/heads/main' || !GITHUB_SHA || GITHUB_SHA !== STUDIO_REF) throw Error('Expected pinned main');
const root = '.artifacts/stable-check';
const directory = join(root, 'mac');
await mkdir(directory, { recursive: true });
const captureFeedPath = join(directory, 'staged.yml');
await prepareBaseline({ target: 'mac-arm64', previous, version, directory });
const zip = await verifyFeed({ staged: true, feedOrigin: origin, selectedChannel: 'stable', expectedVersion: version,
  output: directory, layout: 'studio', captureFeedPath });
const stagedFeed = identifyFeed(await readFile(captureFeedPath), 'mac-arm64', version);
const baseline = JSON.parse(await readFile(join(directory, 'baseline.json'), 'utf8'));
await writeFile(join(root, 'mac-feed.json'), JSON.stringify({ baseline, stagedFeed, zip }, null, 2), { flag: 'wx' });
