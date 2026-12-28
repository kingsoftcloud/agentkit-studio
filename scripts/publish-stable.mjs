#!/usr/bin/env node
/** One signed version for both platforms, with a read-only native upgrade gate. */
import { execFile } from 'node:child_process';
import { join, resolve } from 'node:path';
import { mkdir, mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { parseArgs, promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createGlobalConfiguration } from '../src/global-config.mjs';
import { resolveKs3OriginCredentials, uploadKs3ReleaseArtifact } from '../src/ks3-release-store.mjs';
import { publish } from './desktop-release.mjs';
import { publishWindowsCandidate } from './publish-windows-candidate.mjs';
import { assertUpgrade, origin } from './stable-candidate-feed.mjs';
import { checkEvidence, checkLiveFeeds, signedInputs, stage, transferPair, verifyStagedFiles } from './stable-desktop-qualification.mjs';

const repo = 'kingsoftcloud/agentkit-studio';
const workflow = 'qualify-stable-candidate.yml';
const root = resolve(import.meta.dirname, '..');
const execute = promisify(execFile);
const run = async (command, args, options) => (await execute(command, args,
  { cwd: root, maxBuffer: 32 * 1024 * 1024, ...options })).stdout.trim();
const api = async path => JSON.parse(await run('gh', ['api', `repos/${repo}/${path}`]));
const json = async file => JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));

// Resolve one complete pair for all KS3 writes. Never inherit a workspace's
// account or put Host credentials into the environment of git, gh or pnpm.
export async function localReleaseEnvironment(env = process.env, home) {
  if (env.GITHUB_ACTIONS === 'true') throw Error('Run stable publication on the maintainer machine');
  for (const prefix of ['STUDIO_DOWNLOAD_PROD_KS3', 'DOWNLOAD_PROD_KS3', 'KS3', 'KSYUN']) {
    const access = env[prefix + '_ACCESS_KEY'];
    const secret = env[prefix + '_SECRET_KEY'];
    if (!access && !secret) continue;
    if (!access?.trim() || !secret?.trim()) throw Error('Incomplete KS3 credential pair: ' + prefix);
    return { STUDIO_DOWNLOAD_PROD_KS3_ACCESS_KEY: access, STUDIO_DOWNLOAD_PROD_KS3_SECRET_KEY: secret };
  }
  const { values, sources } = await createGlobalConfiguration({ env, home }).resolve();
  if (!values.cloudAccessKey || !values.cloudSecretKey || sources.cloudAccessKey !== sources.cloudSecretKey) {
    throw Error('A complete KS3 credential pair is required in the local Studio Host configuration');
  }
  return { STUDIO_DOWNLOAD_PROD_KS3_ACCESS_KEY: values.cloudAccessKey, STUDIO_DOWNLOAD_PROD_KS3_SECRET_KEY: values.cloudSecretKey };
}

function runId(value) {
  if (!/^[1-9][0-9]*$/.test(value || '')) throw Error('Expected a numeric GitHub Actions run ID');
  return value;
}

export function checkRun(record, source, file) {
  if (record.path !== '.github/workflows/' + file || record.head_sha !== source || record.head_branch !== 'main' ||
      record.event !== 'workflow_dispatch' || record.status !== 'completed' || record.conclusion !== 'success') {
    throw Error(`Expected a successful ${file} run on the selected main commit`);
  }
}

export async function verifyMain(source, allowDescendant = false, read = api) {
  const head = (await read('git/ref/heads/main')).object.sha;
  if (head !== source && (!allowDescendant || (await read(`compare/${source}...${head}`)).status !== 'ahead')) {
    throw Error('The selected commit is no longer main');
  }
  const result = await read(`actions/runs?branch=main&event=push&head_sha=${source}&per_page=100`);
  const runs = result.workflow_runs;
  if (!runs.some(item => item.path === '.github/workflows/ci.yml') || !runs.some(item => item.path === '.github/workflows/secret-patterns.yml')
      || runs.some(item => item.head_sha !== source || item.conclusion !== 'success')) throw Error('Main checks have not passed');
}

async function download(platform, id, { source, version, directory, cache }) {
  const mac = platform === 'macos';
  checkRun(await api(`actions/runs/${id}`), source, mac ? 'release-desktop.yml' : 'release-windows.yml');
  const dest = join(directory, platform);
  await run(process.execPath, [`scripts/prepare-${platform}-candidate.mjs`, '--run', id, '--repository', repo, '--source', source,
    '--version', version, '--output', dest, ...(cache ? ['--cache', cache] : []), ...(mac ? ['--channel', 'stable'] : ['--require-ui'])]);
  const { cacheHit, bytes } = await json(join(dest, 'provenance.json'));
  console.log(platform, cacheHit ? 'revalidated local archive' : 'verified download', bytes, 'bytes');
  const unpacked = join(dest, 'unpacked');
  await run('unzip', ['-q', join(dest, 'candidate.zip'), '-d', unpacked]);
  if (mac) await run('shasum', ['-a', '256', '-c', 'SHA256SUMS'], { cwd: unpacked });
  return unpacked;
}

async function dispatch({ source, version, previous }) {
  const url = await run('gh', ['workflow', 'run', workflow, '-R', repo, '-r', 'main',
    '-f', 'studio_ref=' + source, '-f', 'baseline_version=' + previous, '-f', 'target_version=' + version]);
  console.log(url);
  const id = url.match(/\/actions\/runs\/(\d+)\/?$/)?.[1];
  if (!id) throw Error('Could not identify the qualification run. Resume with --qualification-run once it succeeds');
  await run('gh', ['run', 'watch', id, '--repo', repo, '--exit-status', '--interval', '20', '--compact']);
  return id;
}

// Re-running just one OS keeps the other OS's earlier successful receipt.
// Distinct names prevent gh from unpacking failed and passing attempts together.
export function qualificationArtifact(artifacts, target) {
  const prefix = 'stable-check-' + target + '-';
  const [latest] = artifacts.filter(a => a.name.startsWith(prefix) && /^[1-9]\d*$/.test(a.name.slice(prefix.length)))
    .sort((a, b) => Number(b.name.slice(prefix.length)) - Number(a.name.slice(prefix.length)));
  if (!latest || latest.expired) throw Error('Latest qualification evidence unavailable for ' + target);
  return latest.name;
}

async function nativeEvidence(id, source, output, macDirectory) {
  const record = await api(`actions/runs/${runId(id)}`);
  checkRun(record, source, workflow);
  const dest = await mkdtemp(join(output, `qualification-${id}-`));
  await writeFile(join(dest, 'run.json'), JSON.stringify(record, null, 2));
  const win = join(dest, 'win-x64');
  const { artifacts } = await api(`actions/runs/${id}/artifacts?per_page=100`);
  await run('gh', ['run', 'download', id, '--repo', repo, '--name', qualificationArtifact(artifacts, 'win-x64'), '-D', win]);
  const mac = await json(join(win, 'mac-feed.json'));
  return {
    baselines: { 'mac-arm64': mac.baseline, 'win-x64': await json(join(win, 'baseline.json')) },
    mac, client: await json(join(macDirectory, 'client-source-proof.json')),
    windows: await json(join(win, 'windows-online-update.json')),
    successor: await json(join(win, 'windows-updated-app.json')),
    cleanup: await json(join(win, 'windows-update-cleanup.json')),
  };
}

async function refreshDownloadAlias(env) {
  return JSON.parse(await run(process.execPath, ['scripts/publish-download-alias.mjs', '--origin', origin, '--channel', 'stable', '--stable-promotion'], { env }));
}

export async function publishFeeds(input, current, output, refreshAlias = refreshDownloadAlias, environment = process.env) {
  const mac = await publish({ candidate: input.mac, feedOrigin: origin, selectedChannel: 'stable', reuseAssets: true, environment,
    expectedPreviousVersion: current['mac-arm64'], layout: 'studio', storageOrigin: origin, mode: 'incremental',
    compatibilityOrigin: origin, compatEnabled: true, compatLayouts: ['studio', 'legacy'] });
  await writeFile(join(output, 'mac-publication.json'), JSON.stringify(mac, null, 2));
  const win = await publishWindowsCandidate({ ...input.win, reuseAssets: true, environment });
  await writeFile(join(output, 'win-publication.json'), JSON.stringify(win, null, 2));
  const alias = await refreshAlias(environment);
  const macUrl = origin + '/studio/latest/AgentKit-Studio-mac-arm64.zip';
  const winUrl = origin + '/studio/latest/AgentKit-Studio-win-x64.exe';
  if (alias.stage !== 'alias-updated' || alias.mac?.version !== input.version || alias.win?.version !== input.version ||
      alias.mac.dmg !== macUrl.replace(/\.zip$/, '.dmg') || alias.mac.url !== macUrl || alias.win.url !== winUrl ||
      alias.mac.blockmap !== macUrl + '.blockmap' || alias.win.blockmap !== winUrl + '.blockmap' ||
      alias.mac.sha512 !== input.feeds['mac-arm64'].sha512 || alias.win.sha512 !== input.feeds['win-x64'].sha512) {
    throw Error('Download links do not point to the two verified stable files');
  }
  await writeFile(join(output, 'alias.json'), JSON.stringify(alias, null, 2));
}

async function checkPromotion(input, evidence, request = fetch, verify = verifyMain) {
  checkEvidence(input, evidence);
  await verifyStagedFiles(input.files, request);
  const current = await checkLiveFeeds(input, evidence, request);
  // Only finish an existing promotion if main has advanced. Both live
  // feeds have already matched either the exact candidate or the tested baseline.
  await verify(input.source, Object.values(current).includes(input.version));
  return current;
}

// The resume preview and the actual promotion apply the same read-only checks.
export async function promote(input, evidence, { request, verify, publishBoth = publishFeeds } = {}) {
  const current = await checkPromotion(input, evidence, request, verify);
  await publishBoth(input, current, input.output);
}

async function main() {
  const { values } = parseArgs({ options: {
    ...Object.fromEntries(['mac-run', 'win-run', 'studio-ref', 'version', 'expected-previous-version', 'output', 'qualification-run', 'channel']
      .map(key => [key, { type: 'string' }])), 'stage-only': { type: 'boolean' }, 'dry-run': { type: 'boolean' },
    'no-cache': { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) {
    console.log(`pnpm publish-desktop-stable --channel stable --mac-run ID --win-run ID --studio-ref SHA --version NEW --expected-previous-version OLD
  --channel stable         Required for all writes, including staging and resume.
                           Upload from this machine to KS3, run the native upgrade gate and publish both feeds and downloads.
                           Use a complete release credential pair or the local Studio Host configuration.
  --dry-run                Verify inputs without dispatching or publishing.
  --stage-only             Upload and verify versioned files without changing public feeds.
  --qualification-run ID   Resume using a completed native check of these exact files.
  --no-cache               Do not read or retain verified local archives.
  --output DIR             Keep release evidence here.`);
    return;
  }
  const readOnlyPreview = values['dry-run'] && values.channel === undefined;
  if (values.channel !== 'stable' && !readOnlyPreview) {
    throw Error('Stable publication requires explicit --channel stable. Use publish-locally.mjs for development.');
  }
  const { 'studio-ref': source, version, 'expected-previous-version': previous, 'qualification-run': resume } = values;
  assertUpgrade(previous, version);
  if (!/^[a-f0-9]{40}$/.test(source || '')) throw Error('--studio-ref must be the full main commit SHA');
  if (resume !== undefined) {
    runId(resume);
    if (values['stage-only']) throw Error('Cannot stage and resume at the same time');
  }
  const macRun = runId(values['mac-run']), winRun = runId(values['win-run']);
  const environment = values['dry-run'] ? undefined : await localReleaseEnvironment();
  const lock = join(tmpdir(), 'studio-stable-publication.lock');
  if (environment) await mkdir(lock, { mode: 0o700 });
  try {
    await publishStable({ source, version, previous, macRun, winRun, resume, values, environment });
  } finally {
    if (environment) await rmdir(lock);
  }
}

async function publishStable({ source, version, previous, macRun, winRun, resume, values, environment }) {
  await run('git', ['diff', '--exit-code', '--quiet', source, '--', 'scripts', 'src', 'ci', 'dsh-pin.json', '.github/workflows']);
  await verifyMain(source, Boolean(resume));
  if (!process.env.GH_TOKEN) process.env.GH_TOKEN = await run('gh', ['auth', 'token']);
  const output = resolve(values.output || join(root, '.artifacts', 'stable-release', version));
  const directory = await mkdtemp(join(tmpdir(), 'studio-stable-'));
  try {
    const cache = values['no-cache'] ? undefined : join(root, '.artifacts', 'stable-archives', version);
    const options = { source, version, previous, directory, cache };
    const [macDirectory, windows] = await transferPair([['macos', macRun], ['windows', winRun]],
      ([platform, id]) => download(platform, id, options));
    const input = await signedInputs({ ...options, macDirectory, winDirectory: join(windows, 'windows-release'),
      winProof: join(windows, 'windows-proof', 'windows-install.json') });
    input.output = output;
    await mkdir(output, { recursive: true });
    const plan = { source, version, previous, macRun, winRun, feeds: input.feeds, keys: input.files.map(file => file.key) };
    await writeFile(join(output, 'plan.json'), JSON.stringify(plan, null, 2));
    console.log(JSON.stringify(plan, null, 2));
    if (!resume) await checkLiveFeeds(input);
    if (values['dry-run']) {
      if (resume) await checkPromotion(input, await nativeEvidence(resume, source, output, macDirectory));
      return;
    }
    const credentials = resolveKs3OriginCredentials(environment, origin);
    if (!resume) {
      await stage(input, object => uploadKs3ReleaseArtifact({ ...credentials, ...object }));
      if (values['stage-only']) {
        await verifyStagedFiles(input.files);
        await checkLiveFeeds(input);
        console.log('Staged and verified versioned objects. Public feeds unchanged.');
        return;
      }
    }
    const id = resume || await dispatch(input);
    const evidence = await nativeEvidence(id, source, output, macDirectory);
    await promote(input, evidence, { publishBoth: (input, current, output) =>
      publishFeeds(input, current, output, refreshDownloadAlias, environment) });
    console.log(`Published verified stable ${version} from qualification ${id}. Evidence: ${output}`);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
