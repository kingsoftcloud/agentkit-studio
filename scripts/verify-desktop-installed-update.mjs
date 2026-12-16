/** Exercise a signed macOS app through the real Electron updater and retain evidence. */
import { execFile, spawn } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { mkdir, open, readFile, readdir, writeFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { join, resolve } from 'node:path'
import { tmpdir, homedir } from 'node:os'
import asar from '@electron/asar'
import { createHash } from 'node:crypto'
import { parseArgs } from 'node:util'
import { observeInstalledSuccessor, selectQualificationChannel } from './installed-update-successor.mjs'
import { installedStudioFingerprint } from './installed-studio-fingerprint.mjs'
import { verifyFeed } from './desktop-release.mjs'
import { nativeDownloadEvidence } from '../src/desktop-update-evidence.mjs'
import { assertCandidateRequested, directUpdaterToCandidate, identifyFeed, origin } from './stable-candidate-feed.mjs'

const run = promisify(execFile)
const STUDIO_ROOT = resolve(new URL('..', import.meta.url).pathname)

async function cacheDigest(path) {
  const hash = createHash('sha512'); let size = 0
  for await (const bytes of createReadStream(path)) { hash.update(bytes); size += bytes.length }
  return { size, sha512: hash.digest('base64') }
}

function required(value, name) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text) throw new Error(`${name} is required`)
  return text
}

async function plist(path, key) {
  return (await run('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', path])).stdout.trim()
}

async function appVersion(app) {
  const archive = join(app, 'Contents/Resources/app.asar')
  // Squirrel replaces this archive in place; do not reuse asar's cached header.
  asar.uncacheAll()
  const manifest = JSON.parse(asar.extractFile(archive, 'package.json').toString('utf8'))
  const plugin = asar.extractFile(archive, 'dsh/node_modules/@kingsoftcloud/agentkit-studio/src/index.mjs')
  const fingerprint = installedStudioFingerprint(archive);
  const version = await plist(join(app, 'Contents/Info.plist'), 'CFBundleShortVersionString')
  if (version !== manifest.version) throw new Error('bundle and archived package versions differ')
  return { version, commit: manifest.dshBuildCommit, studioEntrySha256: createHash('sha256').update(plugin).digest('hex'), ...fingerprint }
}

async function mountDmg(dmg, directory) {
  await mkdir(directory, { recursive: true })
  await run('/usr/bin/hdiutil', ['attach', '-nobrowse', '-readonly', '-mountpoint', directory, resolve(dmg)])
  try {
    const result = await run('/usr/bin/find', [directory, '-maxdepth', '2', '-name', '*.app', '-type', 'd'])
    const app = result.stdout.split('\n').map(value => value.trim()).find(Boolean)
    if (!app) throw new Error('DMG has no application bundle')
    return app
  } catch (error) {
    await run('/usr/bin/hdiutil', ['detach', directory, '-force']).catch(() => undefined)
    throw error
  }
}

async function waitForVersion(app, version, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  let last
  while (Date.now() < deadline) {
    try {
      last = await appVersion(app)
      if (last.version === version) return last
    } catch { /* updater may be replacing the bundle */ }
    await new Promise(resolveDelay => setTimeout(resolveDelay, 1000))
  }
  throw new Error(`installed app did not reach ${version}; last observed ${last?.version ?? 'unknown'}`)
}

// This qualification runs an isolated signed installation. Drive the same
// updater preload contract exercised by Windows qualification.
async function driveUpdate(app, page, targetVersion, evidence, channel, staged) {
  await page.waitForFunction(() => Boolean(window.dshDesktop?.updates), undefined, {timeout:90000})
  await page.evaluate(selectQualificationChannel, channel)
  await page.evaluate(() => {
    window.__qualifyUpdateDialogSettled = false
    void window.dshDesktop.updates.open().finally(() => { window.__qualifyUpdateDialogSettled = true })
  })
  let readyOpened = false
  const deadline = Date.now() + 480000
  while (Date.now() < deadline) {
    for (const dialog of app.windows()) {
      if (dialog.url() !== 'dsh-app://shell/update-dialog.html') continue
      const view = await dialog.evaluate(() => window.dshUpdateDialog.status()).catch(() => null)
      if (!view) continue
      const download = view.buttons.findIndex(text => /Download update|下载更新/i.test(text))
      if (download >= 0) {
        await dialog.screenshot({path:join(evidence,'mac-update-available.png'), timeout:10000}).catch(() => {})
        await dialog.evaluate(index => window.dshUpdateDialog.status().then(state => window.dshUpdateDialog.respond(state.revision,index)), download)
        console.log('Native updater requested download')
        continue
      }
      if (view.message.includes(targetVersion) && /ready to install|准备就绪/i.test(view.message)) {
        const ranges = staged ? await assertCandidateRequested(app, 'mac-arm64', targetVersion) : undefined
        await dialog.screenshot({path:join(evidence,'mac-update-ready.png'),timeout:10000}).catch(() => {})
        await dialog.evaluate(() => window.dshUpdateDialog.status().then(state => window.dshUpdateDialog.respond(state.revision,0))).catch(() => {})
        console.log('Native updater confirmed installation and restart')
        return ranges
      }
      if (/could not|失败|cannot find channel|404/i.test(view.message)) throw new Error('Native updater displayed a failure')
    }
    const native = await page.evaluate(async () => ({state:await window.dshDesktop.updates.status(),settled:window.__qualifyUpdateDialogSettled}))
    if (native.state.phase === 'ready' && native.settled && !readyOpened) {
      readyOpened = true
      await page.evaluate(() => { void window.dshDesktop.updates.open() })
    }
    await new Promise(wait => setTimeout(wait, 500))
  }
  throw new Error('Native signed update was not downloaded and confirmed')
}

async function main() {
  if (process.platform !== 'darwin') throw new Error('real macOS installed-update qualification requires macOS')
  const { values } = parseArgs({ options: {
    app: { type: 'string' }, 'data-home': { type: 'string' }, 'require-differential': { type: 'boolean' }, staged: { type: 'boolean' },
    dmg: { type: 'string' }, origin: { type: 'string' }, channel: { type: 'string' }, version: { type: 'string' },
    'expected-commit': { type: 'string' }, evidence: { type: 'string' }, timeout: { type: 'string' },
    'expected-studio-sha256': { type: 'string' }, 'retain-file': { type: 'string', multiple: true },
    'expected-studio-package-sha256': { type: 'string' },
    layout: { type: 'string' }, 'storage-origin': { type: 'string' }, 'require-full': { type: 'boolean' }, 'updater-cache': { type: 'string' },
    'successor-observation': { type: 'string' }, 'user-data-dir': { type: 'string' },
    'native-profile': { type: 'boolean' }, 'retain-session-title': { type: 'string', multiple: true },
  } })
  const dmg = values.app ? undefined : required(values.dmg, '--dmg')
  const feedOrigin = required(values.origin, '--origin')
  const selectedChannel = required(values.channel, '--channel')
  const targetVersion = required(values.version, '--version')
  const timeoutMs = Number(values.timeout ?? '300000')
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 30_000 || timeoutMs > 900_000) throw new Error('--timeout must be 30000..900000')
  const evidenceRoot = resolve(values.evidence ?? join(STUDIO_ROOT, '.artifacts', 'desktop-release', `installed-${Date.now()}`))
  await mkdir(evidenceRoot, { recursive: true, mode: 0o700 })
  const root = await (await import('node:fs/promises')).mkdtemp(join(tmpdir(), 'agentkit-studio-installed-'))
  const mount = join(root, 'mount')
  const install = values.app ? resolve(values.app) : join(root, 'AgentKit Studio.app')
  // Squirrel/LaunchServices restarts without command-line flags or inherited env.
  // Qualification of a real distribution must use the same native directories on both sides.
  const automated = process.env.GITHUB_ACTIONS === 'true' && process.env.RUNNER_OS === 'macOS' && (!values.app || values.staged)
  if (values.staged && (!automated || selectedChannel !== 'stable' || feedOrigin !== origin || values.layout !== 'studio' ||
      !values['updater-cache'] || !values['require-differential'] || values['require-full'] || values['storage-origin'])) {
    throw new Error('Staged updates require the stable differential check on a disposable macOS runner')
  }
  const nativeProfile = automated || values['native-profile']
  if (nativeProfile && (values['user-data-dir'] || values['data-home'])) throw new Error('--native-profile cannot be combined with custom data directories')
  const userData = nativeProfile ? join(homedir(), 'Library/Application Support/@deepseek-ai/dsh-desktop')
    : values['user-data-dir'] ? resolve(values['user-data-dir']) : join(root, 'user-data')
  const harnessHome = nativeProfile ? join(homedir(), '.dsh')
    : values['data-home'] ? resolve(values['data-home']) : join(root, 'dsh-home')
  const retainedSessionTitles = values['retain-session-title'] || []
  const journals = join(evidenceRoot, 'journals')
  await mkdir(userData, { recursive: true }); await mkdir(harnessHome, { recursive: true }); await mkdir(journals, { recursive: true })
  const markerPath = join(harnessHome, `p1-1-marker-${process.pid}.txt`)
  await writeFile(markerPath, 'retained across update\n', { mode: 0o600 })
  const feedArgs = [join(STUDIO_ROOT, 'scripts/desktop-release.mjs'), 'verify-feed', '--origin', feedOrigin,
    '--channel', selectedChannel, '--version', targetVersion, '--output', evidenceRoot]
  if (values.layout) feedArgs.push('--layout', values.layout)
  if (values['storage-origin']) feedArgs.push('--storage-origin', values['storage-origin'])
  let stagedFeed
  if (values.staged) {
    const captureFeedPath = join(evidenceRoot, 'staged-mac.yml')
    await verifyFeed({ staged: true, feedOrigin, selectedChannel, expectedVersion: targetVersion, output: evidenceRoot, layout: 'studio', captureFeedPath })
    stagedFeed = identifyFeed(await readFile(captureFeedPath), 'mac-arm64', targetVersion)
  } else await run(process.execPath, feedArgs)
  const cacheBefore = values['updater-cache'] ? await cacheDigest(values['updater-cache']) : undefined
  const mounted = values.app ? install : await mountDmg(dmg, mount)
  const appName = await plist(join(mounted, 'Contents/Info.plist'), 'CFBundleName')
  const appId = await plist(join(mounted, 'Contents/Info.plist'), 'CFBundleIdentifier')
  if (appId !== 'com.kingsoftcloud.agentkit-studio') throw new Error(`unexpected App ID ${appId}`)
  await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', mounted])
  await run('/usr/sbin/spctl', ['--assess', '--type', 'execute', '--verbose=4', mounted])
  if (!values.app) {
    await run('/usr/bin/ditto', [mounted, install])
    await run('/usr/bin/hdiutil', ['detach', mount, '-force'])
  }
  const before = await appVersion(install)
  const retention = await Promise.all((values['retain-file'] || []).map(async path => {
    const bytes = await readFile(resolve(path));
    return { path: resolve(path), bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
  }));
  if (before.version === targetVersion) throw new Error(`baseline app is already ${targetVersion}; qualification requires a strictly newer feed version`)
  const executable = join(install, 'Contents/MacOS', await plist(join(install, 'Contents/Info.plist'), 'CFBundleExecutable'))
  const logPath = join(evidenceRoot, 'electron.log')
  const log = await open(logPath, 'a', 0o600)
  // Electron's early single-instance setup requires this option as one argument.
  // Use an isolated profile for existing bundles too, unless an explicit retained
  // profile was supplied for consecutive update and rollback qualification.
  const args = nativeProfile ? [] : [`--user-data-dir=${userData}`]
  const env = { ...process.env, DSH_HOME: harnessHome, DSH_DESKTOP_UPDATE_JOURNAL_DIR: journals }
  let child, ranges
  try {
    if (automated) {
      // ShipIt relaunches via LaunchServices. Share the journal with that process
      // on the disposable runner without requiring any debug flags in the successor.
      await run('/bin/launchctl', ['setenv', 'DSH_DESKTOP_UPDATE_JOURNAL_DIR', journals])
      const { _electron } = await import('@playwright/test')
      const app = await _electron.launch({ executablePath: executable, args, env, timeout: 120000 })
      child = app.process()
      for (const stream of [child.stdout, child.stderr]) {
        stream?.on('data', bytes => { void log.write(bytes).catch(() => {}) })
      }
      if (values.staged) await directUpdaterToCandidate(app, 'mac-arm64', targetVersion, evidenceRoot)
      ranges = await driveUpdate(app, await app.firstWindow({timeout:120000}), targetVersion, evidenceRoot, selectedChannel, values.staged)
    } else {
      child = spawn(executable, args, { env, stdio: ['ignore', log.fd, log.fd], detached: true })
      console.log(`Real app launched at ${install}; use its visible update controls to download and restart. Evidence: ${evidenceRoot}`)
      child.unref()
    }
    await writeFile(join(evidenceRoot, 'run.json'), JSON.stringify({ root, install, userData, harnessHome, pid: child.pid, before, targetVersion, markerPath, journals, logPath }, null, 2))
    const after = await waitForVersion(install, targetVersion, timeoutMs)
    const installedAt = Date.now()
    const restartDeadline = Date.now() + 180_000
    let restarted = false
    let successorReadiness
    while (Date.now() < restartDeadline) {
      const entries = (await readdir(journals)).filter(name => name.endsWith('.jsonl'))
      for (const name of entries) {
        const events = (await readFile(join(journals, name), 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
        if (events.some(event => event.version === targetVersion && event.event === 'workspace-ready')) restarted = true
      }
      if (restarted && !retainedSessionTitles.length) { successorReadiness = { kind: 'successor-workspace-journal' }; break }
      successorReadiness = await observeInstalledSuccessor({ file: values['successor-observation'] || join(evidenceRoot, 'successor-ui.json'), install, originalPid: child.pid, installedAt, retainedSessionTitles })
      if (successorReadiness) { restarted = true; break }
      await new Promise(done => setTimeout(done, 1000))
    }
    if (!restarted || retainedSessionTitles.length && !successorReadiness) throw new Error('updated version did not restart and reach workspace-ready with retained sessions')
    await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', install])
    await run('/usr/sbin/spctl', ['--assess', '--type', 'execute', '--verbose=4', install])
    const marker = await readFile(markerPath, 'utf8')
    if (marker !== 'retained across update\n') throw new Error('DSH_HOME marker was not retained')
    if (values['expected-commit'] !== undefined && after.commit !== values['expected-commit']) throw new Error(`updated app commit ${after.commit ?? 'unknown'} does not match expected rollback commit`)
    if (values['expected-studio-sha256'] && after.studioSourceSha256 !== values['expected-studio-sha256']) throw new Error('installed Studio sources do not match the signed target')
    if (values['expected-studio-package-sha256'] && after.studioPackageSha256 !== values['expected-studio-package-sha256']) throw new Error('installed Studio package does not match the signed target')
    const retainedFiles = [];
    for (const original of retention) {
      const current = await readFile(original.path);
      if (!current.subarray(0, original.bytes.length).equals(original.bytes)) throw new Error(`persisted data changed or disappeared: ${original.path}`);
      retainedFiles.push({ path: original.path, bytesBefore: original.bytes.length, bytesAfter: current.length, sha256Before: original.sha256, originalBytesRetained: true });
    }
    const journalEvidence = join(evidenceRoot, 'journals')
    const logText = await readFile(logPath, 'utf8')
    const transfers = [...logText.matchAll(/Full: ([\d,.]+) KB, To download: ([\d,.]+) KB \(([^)]+)\)/g)].map(match => ({ fullKB: Number(match[1].replaceAll(',', '')), downloadedKB: Number(match[2].replaceAll(',', '')), percent: match[3] }))
    const differential = transfers.some(item => item.downloadedKB < item.fullKB) && !/Cannot download differentially|falling back to full download/.test(logText)
    if (values['require-differential'] && !differential) throw new Error('no successful differential download in real updater log')
    const fullDownload = !differential && /Cannot download differentially|falling back to full download/.test(logText)
    if (values['require-full'] && !fullDownload) throw new Error('real updater did not perform the full-download fallback')
    let verifiedCache
    if (values['updater-cache']) {
      const cacheAfter = await cacheDigest(values['updater-cache'])
      const feed = JSON.parse(await readFile(join(evidenceRoot, `feed-${selectedChannel}-${targetVersion}.json`), 'utf8'))
      if (cacheAfter.size !== feed.zipBytes || cacheAfter.sha512 !== feed.zipSha512 || cacheBefore.sha512 === cacheAfter.sha512) throw new Error('updater cache does not contain the newly downloaded signed ZIP')
      verifiedCache = { before: cacheBefore, after: cacheAfter, targetVerified: true }
    }
    const journalFiles = (await readdir(journalEvidence)).filter(name => name.endsWith('.jsonl'))
    const journalEvents = new Set()
    const downloadStates = []
    let detectedTarget = false
    for (const name of journalFiles) {
      for (const line of (await readFile(join(journalEvidence, name), 'utf8')).split('\n').filter(Boolean)) {
        const receipt = JSON.parse(line)
        const { event } = receipt
        if (typeof event === 'string') journalEvents.add(event)
        if (automated && event === 'state' && receipt.pid === child.pid && receipt.targetVersion === targetVersion) {
          if (receipt.phase === 'available') detectedTarget = true
          downloadStates.push(receipt)
        }
      }
    }
    for (const event of ['started', 'check-requested', 'download-requested', 'install-confirmed']) {
      if (!(event === 'check-requested' && detectedTarget) && !journalEvents.has(event)) throw new Error(`update journal is missing ${event}`)
    }
    const downloadEvidence = stagedFeed && nativeDownloadEvidence({ log: logText, states: downloadStates, fullBytes: stagedFeed.size, ranges })
    if (values.staged && downloadEvidence.kind !== 'native-differential') throw new Error('Missing completed native differential progress')
    const report = { schemaVersion: 1, accepted: true, realElectron: true, appId, appName, before, after, stagedFeed, downloadEvidence,
      restarted: true, successorReadiness, signatureVerifiedAfter: true, differential, fullDownload, verifiedCache, transfers, logPath,
      retainedFiles, retainedSessionTitles,
      targetVersion, origin: feedOrigin, channel: selectedChannel, dataRetained: true, journalEvents: [...journalEvents].sort(), journals: journalEvidence, installedApp: install,
      completedAt: new Date().toISOString() }
    await writeFile(join(evidenceRoot, 'installed-update.json'), `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 })
    console.log(`installed update accepted: ${join(evidenceRoot, 'installed-update.json')}`)
  } catch (error) {
    await writeFile(join(evidenceRoot, 'failed-update.json'), JSON.stringify({ accepted: false, error: error.message, install, root, before, targetVersion }, null, 2))
    throw error
  } finally {
    if (automated) await run('/bin/launchctl', ['unsetenv', 'DSH_DESKTOP_UPDATE_JOURNAL_DIR']).catch(() => undefined)
    await log.close()
    // Retain failed installs and journal/log evidence for diagnosis; never delete an installed application.
    if (!values.app) await run('/usr/bin/pkill', ['-TERM', '-f', `${install}/Contents/MacOS/`]).catch(() => undefined)
  }
}

main().catch(error => { console.error(`installed update failed: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1 })
