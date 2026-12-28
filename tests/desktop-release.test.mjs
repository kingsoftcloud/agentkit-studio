import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { gzipSync } from 'node:zlib'
import { seedPreviousBlockmap } from '../scripts/desktop-previous-blockmap.mjs'

const run = promisify(execFile)
const root = new URL('..', import.meta.url).pathname

test('macOS clients following a stable release can use the last development blockmap', async t => {
  const output = await mkdtemp(join(tmpdir(), 'previous-map-'))
  t.after(() => rm(output, { recursive: true, force: true }))
  const origin = 'https://storage.example.org', version = '1.2.3', name = 'AgentKit-Studio-mac-arm64.zip'
  const key = 'studio/1.2.3/' + name + '.blockmap'
  const source = 'studio/1.2.3/develop/' + name
  const map = gzipSync(JSON.stringify({ files: [{ offset: 0, sizes: [21], checksums: ['a'] }] }))
  const objects = new Map([[source + '.blockmap', map]])
  const options = { origin, version, output, file: { url: origin + '/' + source, size: 21 },
    blockmap: 'studio/1.2.4/' + name + '.blockmap',
    read: async k => objects.get(k), send: async (k, path) => objects.set(k, await readFile(path)) }
  await seedPreviousBlockmap(options)
  assert.deepEqual(objects.get(key), map)
  objects.set(key, Buffer.from('existing stable build'))
  await seedPreviousBlockmap({ ...options, send: assert.fail })
  await seedPreviousBlockmap({ ...options, file: { url: origin + '/studio/1.2.3/' + name, size: 21 }, read: assert.fail })
})

test('macOS preserves a separate development map and never copies incorrect or external blockmaps', async t => {
  const output = await mkdtemp(join(tmpdir(), 'previous-map-'))
  t.after(() => rm(output, { recursive: true, force: true }))
  const origin = 'https://storage.example.org', version = '1.2.3', name = 'AgentKit-Studio-mac-arm64.zip'
  const url = `${origin}/studio/${version}/${name}`
  const key = `studio/${version}/develop/${name}.blockmap`
  const source = `studio/${version}/${name}.blockmap`
  const bytes = gzipSync(JSON.stringify({ version: '2', files: [{ offset: 0, sizes: [20, 10], checksums: ['a', 'b'] }] }))
  const objects = new Map([[source, bytes]])
  const options = { origin, version, output, file: { url, size: 30 }, blockmap: `studio/1.2.4/develop/${name}.blockmap`,
    read: async k => objects.get(k), send: async (k, path) => objects.set(k, await readFile(path)) }
  await seedPreviousBlockmap({ ...options, file: { url: 'https://other.example.org/' + name, size: 30 }, read: assert.fail })
  await seedPreviousBlockmap({ ...options, file: { url, size: 31 }, send: assert.fail })
  await seedPreviousBlockmap(options)
  assert.deepEqual(objects.get(key), bytes)
  objects.set(key, Buffer.from('standalone development build'))
  await seedPreviousBlockmap({ ...options, send: assert.fail })
  objects.delete(key)
  await assert.rejects(seedPreviousBlockmap({ ...options, send: async k => objects.set(k, Buffer.from('truncated')) }), /verification failed/)
})

test('desktop feed verifier checks public bytes and HTTP ranges', async t => {
  const version = '0.2.0-rc.2.20261012.1'
  const zipName = `deepseek-harness-${version}-mac-arm64.zip`
  const bytes = Buffer.from('signed zip bytes used by the feed verifier\n')
  const sha512 = createHash('sha512').update(bytes).digest('base64')
  let feed = Buffer.from(`version: ${version}\npath: https://127.0.0.1/binary/${zipName}\nsha512: ${sha512}\nfiles:\n  - url: http://127.0.0.1:PORT/dsh-desk/bin/mac-arm64/${zipName}\n    size: ${bytes.length}\n    sha512: ${sha512}\n`)
  const server = createServer((request, response) => {
    const path = request.url ?? ''
    const isFeed = path.endsWith('/preview-mac.yml')
    const isZip = path.endsWith(`/${zipName}`)
    if (!isFeed && !isZip) { response.writeHead(404); response.end(); return }
    const body = isFeed ? feed : bytes
    if (request.method === 'HEAD') { response.writeHead(200, { 'content-length': body.length, 'accept-ranges': 'bytes' }); response.end(); return }
    const range = request.headers.range
    if (isZip && range === 'bytes=0-0') { response.writeHead(206, { 'content-length': 1, 'content-range': `bytes 0-0/${body.length}`, 'accept-ranges': 'bytes' }); response.end(body.subarray(0, 1)); return }
    response.writeHead(200, { 'content-length': body.length, 'accept-ranges': 'bytes' }); response.end(body)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const origin = `http://127.0.0.1:${address.port}`
  feed = Buffer.from(feed.toString('utf8').replaceAll('PORT', String(address.port)))
  const output = await mkdtemp(join(tmpdir(), 'studio-feed-'))
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await rm(output, { recursive: true, force: true }) })
  const result = await run(process.execPath, ['scripts/desktop-release.mjs', 'verify-feed', '--origin', origin, '--layout', 'legacy', '--allow-loopback', '--channel', 'preview', '--version', version, '--output', output], { cwd: root })
  assert.match(result.stdout, /desktop feed verified/)
  const evidence = JSON.parse(await readFile(join(output, `feed-preview-${version}.json`), 'utf8'))
  assert.equal(evidence.range.status, 206)
  assert.equal(evidence.zipSha512, sha512)
})

test('desktop feed verifier rejects example origins before network access', async () => {
  await assert.rejects(run(process.execPath, ['scripts/desktop-release.mjs', 'verify-feed', '--origin', 'https://updates.example.com', '--channel', 'preview', '--version', '0.2.0-rc.2.20261012.1'], { cwd: root }), /example domain/)
})

// The App embeds this path. An intact compatibility feed must not hide a missing
// canonical feed, including when both buckets contain the same ZIP bytes.
test('Studio verifier requests the packaged canonical feed and rejects a legacy-only publication', async t => {
  const version = '0.2.2-rc.1.20261018.3';
  const bytes = Buffer.from('canonical Studio ZIP');
  const sha512 = createHash('sha512').update(bytes).digest('base64');
  const requests = []; let canonical = true; let origin;
  const server = createServer((request, response) => {
    requests.push(request.url);
    if (request.url.endsWith('/preview-mac.yml')) {
      if (request.url.startsWith('/studio/') && !canonical) { response.writeHead(404); response.end(); return; }
      const body = `version: ${version}\nfiles:\n  - url: ${origin}/studio/${version}/AgentKit-Studio-mac-arm64.zip\n    size: ${bytes.length}\n    sha512: ${sha512}\n`;
      response.writeHead(200); response.end(body); return;
    }
    if (request.url !== `/studio/${version}/AgentKit-Studio-mac-arm64.zip`) { response.writeHead(404); response.end(); return; }
    if (request.headers.range) { response.writeHead(206, { 'accept-ranges': 'bytes', 'content-range': `bytes 0-0/${bytes.length}` }); response.end(bytes.subarray(0, 1)); return; }
    response.writeHead(200, { 'content-length': bytes.length }); response.end(request.method === 'HEAD' ? undefined : bytes);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  const output = await mkdtemp(join(tmpdir(), 'studio-canonical-feed-'));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await rm(output, { recursive: true, force: true }); });
  const args = ['scripts/desktop-release.mjs', 'verify-feed', '--origin', origin, '--allow-loopback', '--channel', 'preview', '--version', version, '--output', output];
  await run(process.execPath, args, { cwd: root });
  const report = JSON.parse(await readFile(join(output, `feed-preview-${version}.json`)));
  assert.equal(report.feedUrl, `${origin}/studio/feeds/mac-arm64/preview-mac.yml`);
  assert.equal(report.layout, 'studio');
  assert.ok(!requests.some(path => path.startsWith('/dsh-desk/')));
  canonical = false;
  await assert.rejects(run(process.execPath, args, { cwd: root }), /404/);
});

test('a native lane verifies its own feed file and refuses unknown lanes before network access', async t => {
  const version = '0.2.2-rc.1.20261105.2';
  const bytes = Buffer.from('native stable lane ZIP');
  const sha512 = createHash('sha512').update(bytes).digest('base64');
  const requests = []; let origin;
  let subdirectory = '';
  const server = createServer((request, response) => {
    requests.push({ url: request.url, method: request.method });
    const zip = `/studio/${version}/${subdirectory}AgentKit-Studio-mac-arm64.zip`;
    if (['/studio/feeds/mac-arm64/stable-mac.yml', '/studio/feeds/mac-arm64/develop-mac.yml'].includes(request.url)) {
      const body = `version: ${version}\nfiles:\n  - url: ${origin}${zip}\n    size: ${bytes.length}\n    sha512: ${sha512}\n`;
      response.writeHead(200, { 'content-length': Buffer.byteLength(body) }); response.end(body); return;
    }
    if (request.url !== zip) { response.writeHead(404); response.end(); return; }
    if (request.headers.range) { response.writeHead(206, { 'accept-ranges': 'bytes', 'content-range': `bytes 0-0/${bytes.length}` }); response.end(bytes.subarray(0, 1)); return; }
    response.writeHead(200, { 'content-length': bytes.length }); response.end(request.method === 'HEAD' ? undefined : bytes);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  const output = await mkdtemp(join(tmpdir(), 'studio-stable-feed-'));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await rm(output, { recursive: true, force: true }); });
  await run(process.execPath, ['scripts/desktop-release.mjs', 'verify-feed', '--origin', origin, '--allow-loopback', '--channel', 'stable', '--version', version, '--output', output], { cwd: root });
  const report = JSON.parse(await readFile(join(output, `feed-stable-${version}.json`)));
  assert.equal(report.channel, 'stable');
  assert.equal(report.feedUrl, `${origin}/studio/feeds/mac-arm64/stable-mac.yml`);
  assert.ok(!requests.some(request => request.url.endsWith('/preview-mac.yml')));
  const verify = channel => run(process.execPath, ['scripts/desktop-release.mjs', 'verify-feed', '--origin', origin, '--allow-loopback', '--channel', channel, '--version', version, '--output', output], { cwd: root });
  await verify('develop'); // A new development feed can initially point at the stable build.
  subdirectory = 'develop/';
  await verify('develop');
  assert.ok(requests.some(request => request.url === `/studio/${version}/develop/AgentKit-Studio-mac-arm64.zip`));
  await assert.rejects(verify('stable'), /ZIP URL escapes/);
  await assert.rejects(run(process.execPath, ['scripts/desktop-release.mjs', 'verify-feed', '--origin', origin, '--allow-loopback', '--channel', 'beta', '--version', version], { cwd: root }),
    /channel must be one of nightly, stable, develop, latest, preview/);
});

test('the public download alias requires explicit stable before requesting credentials', async () => {
  await assert.rejects(run(process.execPath, ['scripts/publish-download-alias.mjs'], {
    cwd: root, env: { HOME: tmpdir() },
  }), /only accepts the stable channel/);
  await assert.rejects(run(process.execPath, ['scripts/publish-download-alias.mjs', '--channel', 'develop'], {
    cwd: root, env: { PATH: process.env.PATH, HOME: tmpdir() },
  }), /only accepts the stable channel/);
});

test('the download page stays on the previous pair until both stable feeds agree', async t => {
  const home = await mkdtemp(join(tmpdir(), 'studio-alias-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  // Let the real CLI read and publish against an isolated in-memory bucket.
  const fixture = `
    let latest
    process.argv.push('--channel', 'stable')
    if (process.env.STRICT_ALIAS) process.argv.push('--stable-promotion')
    globalThis.fetch = async (url, {method = 'GET', body, headers} = {}) => {
      if (process.env.STRICT_ALIAS && headers?.authorization && !headers.authorization.startsWith('KSS selected:')) {
        throw Error('used an unrelated credential to update the download page')
      }
      const {origin, pathname} = new URL(url)
      if (pathname.endsWith('.yml')) {
        const mac = pathname.endsWith('-mac.yml')
        const version = mac ? '1.2.4' : process.env.WIN_VERSION
        const file = mac ? 'mac-arm64.zip' : 'win-x64.exe'
        return Response.json({version, files:[{url: origin + '/studio/' + version + '/' + file, size: 42}]})
      }
      if (process.env.WIN_VERSION !== '1.2.4') throw Error('premature alias access')
      if (method === 'HEAD') return new Response(null, {headers:{etag:'"same"', 'content-length':'42'}})
      if (pathname !== '/studio/latest/latest.json') throw Error('unexpected write')
      if (method === 'PUT') latest = JSON.parse(body.toString())
      return Response.json(latest)
    }
    await import('./scripts/publish-download-alias.mjs')
  `
  const publish = async (version, extra = {}) => {
    const { stdout } = await run(process.execPath, ['--input-type=module', '-e', fixture], {
      cwd: root, env: { HOME: home, DSH_HOME: home, WIN_VERSION: version, KSYUN_ACCESS_KEY: 'fixture', KSYUN_SECRET_KEY: 'fixture', ...extra },
    })
    return JSON.parse(stdout)
  }
  assert.equal((await publish('1.2.3')).stage, 'alias-waiting-for-stable')
  const result = await publish('1.2.4')
  assert.equal(result.stage, 'alias-updated')
  assert.equal(result.mac.version, '1.2.4')
  assert.equal(result.win.version, '1.2.4')
  for (const prefix of ['KS3', 'DOWNLOAD_PROD_KS3', 'STUDIO_DOWNLOAD_PROD_KS3']) {
    const strict = await publish('1.2.4', { STRICT_ALIAS: '1', [prefix + '_ACCESS_KEY']: 'selected', [prefix + '_SECRET_KEY']: 'fixture' })
    assert.equal(strict.stage, 'alias-updated')
  }
})

test('the stable publisher needs explicit stable for staging, promotion and resume', async () => {
  const preview = (...args) => run(process.execPath, ['scripts/publish-stable.mjs', ...args], { cwd: root, env: { HOME: tmpdir() } })
  for (const args of [[], ['--stage-only'], ['--qualification-run', '123'], ['--channel', 'develop']]) {
    await assert.rejects(preview(...args), /--channel stable/)
  }
  for (const args of [['--dry-run'], ['--channel', 'stable']]) {
    await assert.rejects(preview(...args), /must be newer than the installed baseline/)
  }
})

test('single-platform commands still cannot advance explicit stable', async () => {
  for (const platform of ['mac', 'win']) {
    await assert.rejects(run(process.execPath, ['scripts/publish-locally.mjs', platform, '--channel', 'stable', '--version', '1.2.4',
      '--expected-previous-version', '1.2.3'], { cwd: root, env: { HOME: tmpdir() } }), /publish-desktop-stable/)
  }
})

test('local Windows publishing defaults to develop and cannot implicitly update the website', async () => {
  const preview = (...args) => run(process.execPath, ['scripts/publish-locally.mjs', ...args, '--dry-run'],
    { cwd: root, env: { HOME: tmpdir(), GH_TOKEN: 'fixture', STUDIO_PRODUCT_CHANNEL: 'stable' } })
  const result = await preview('win', '--run', '123', '--studio-ref', 'a'.repeat(40), '--version', '1.2.4', '--expected-previous-version', '1.2.3')
  assert.equal(JSON.parse(result.stdout).channel, 'develop')
  await assert.rejects(preview('alias'), /only accepts the stable channel/)
})

test('the local macOS publisher previews legacy feeds only for opted-in stable releases', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'studio-mac-stable-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const record = JSON.stringify({ version: '1.2.3' })
  await writeFile(join(directory, 'mac-arm64-release.json'), record)
  await writeFile(join(directory, 'SHA256SUMS'), createHash('sha256').update(record).digest('hex') + '  mac-arm64-release.json\n')
  await writeFile(join(directory, 'stable-mac.yml'), record)
  const preview = async (...args) => {
    const { stdout } = await run(process.execPath, ['scripts/publish-locally.mjs', 'mac', '--candidate', directory, '--dry-run', ...args],
      { cwd: root, env: { HOME: directory, GH_TOKEN: 'fixture' } })
    return JSON.parse(stdout.slice(stdout.indexOf('{')))
  }
  await assert.rejects(preview(), /develop-mac.yml/)
  await writeFile(join(directory, 'develop-mac.yml'), record)
  assert.equal((await preview()).channel, 'develop')
  assert.equal((await preview('--channel', 'stable')).legacyFeeds, false)
  assert.equal((await preview('--channel', 'stable', '--legacy-feeds')).legacyFeeds, true)
  await assert.rejects(preview('--channel', 'develop', '--legacy-feeds'), /only.*macOS stable/)
})
test('manual feed imports cannot promote development assets into the stable lane', async t => {
  const origin = 'https://127.0.0.1:9';
  const output = await mkdtemp(join(tmpdir(), 'studio-dev-mirror-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  const input = join(output, 'develop-mac.yml');
  await writeFile(input, JSON.stringify({ version: '1.2.3', files: [{ url: origin + '/studio/1.2.3/develop/AgentKit-Studio-mac-arm64.zip', size: 4, sha512: 'digest' }] }));
  await assert.rejects(run(process.execPath, ['scripts/desktop-release.mjs', 'mirror-feed', '--origin', origin, '--channel', 'stable',
    '--allow-loopback', '--layout', 'studio', '--version', '1.2.3', '--from-file', input, '--output', output], { cwd: root, env: { PATH: process.env.PATH, HOME: output } }),
  /develop cannot be mirrored/);
});

test('feed mirroring requires exactly one source before touching the network', async () => {
  const origin = 'http://127.0.0.1:9';
  const baseArgs = ['scripts/desktop-release.mjs', 'mirror-feed', '--origin', origin, '--allow-loopback', '--channel', 'latest', '--version', '0.2.2-rc.1.20261105.2'];
  await assert.rejects(run(process.execPath, baseArgs, { cwd: root }), /requires exactly one of --from-channel or --from-file/);
  await assert.rejects(run(process.execPath, [...baseArgs, '--from-channel', 'preview', '--from-file', 'feed.yml'], { cwd: root }),
    /requires exactly one of --from-channel or --from-file/);
  await assert.rejects(run(process.execPath, [...baseArgs, '--from-channel', 'beta'], { cwd: root }), /--from-channel must be one of nightly, stable, develop, latest, preview/);
});
