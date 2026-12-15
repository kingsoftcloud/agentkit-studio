/** Load the complete Studio package repeatedly in one real, isolated DSH profile. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHook } from 'node:async_hooks';
import { createServer } from 'node:http';
import { once } from 'node:events';

if (!process.env.AGENTKIT_DSH_ROOT || !process.env.DSH_HOME || !process.env.AGENTKIT_HOME) throw new Error('Specify isolated DSH source and homes');
// Default-bundle alignment is a profile-level side effect, not plugin-owned
// state: enabling a bundle loads a plugin that subscribes `loader/volatile-update`
// on the Host and is meant to outlive the Studio fiber that asked for it. This
// verification asserts that one load/dispose cycle returns every listener, route
// and timer, so it runs with the documented product switch that skips alignment
// (`AGENTKIT_STUDIO_DEFAULT_BUNDLES=0`). The alignment itself is covered by
// `tests/default-bundles.test.mjs` and by real Host startup.
process.env.AGENTKIT_STUDIO_DEFAULT_BUNDLES = '0';
// A temporary AGENTKIT_HOME alone still inherits ~/.agentengine/settings.json.
// Hold one real catalog read open per activation so teardown must cancel it.
process.env.AGENTKIT_STUDIO_INHERIT_LEGACY_CONFIG = '0';
let catalogRead;
const activeReads = new Set();
const catalog = createServer((request, response) => {
  request.resume();
  if (request.method !== 'POST' || request.url !== '/agentengine/api/v1/ListAgents') {
    response.writeHead(404).end();
    return;
  }
  activeReads.add(response);
  response.once('close', () => activeReads.delete(response));
  catalogRead?.resolve();
});
const root = resolve(process.env.AGENTKIT_DSH_ROOT);
const profile = process.env.STUDIO_VERIFY_PROFILE || 'studio-refactor';
const installed = join(resolve(process.env.DSH_HOME), 'profiles', profile, 'node_modules/@kingsoftcloud/agentkit-studio');
const installedSource = await realpath(installed);
const require = createRequire(join(root, 'apps/cli/package.json'));
const { loadLayeredEnv } = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-app-boot')).href);
const { runProfile } = await import(pathToFileURL(join(root, 'apps/cli/lib/profile-boot.js')).href);
const Studio = (await import(pathToFileURL(join(installed, 'src/index.mjs')).href)).default;
const bridgeApi = await import(pathToFileURL(join(installed, 'src/host/runtime-bridge.mjs')).href);
const scratch = await mkdtemp(join(tmpdir(), 'studio-full-lifecycle-'));
const overlay = join(scratch, 'disable-studio.yml');
await writeFile(overlay, '- id: agentkit-studio\n  disabled: true\n');
const resources = new Map();
let observedResources = 0;
const asyncHook = createHook({
  init(id, type) {
    if (['Timeout', 'TCPWRAP', 'TCPCONNECTWRAP', 'PIPEWRAP'].includes(type) && new Error().stack?.includes(`${installedSource}/src/`)) {
      resources.set(id, type); observedResources++;
    }
  },
  destroy(id) { resources.delete(id); },
});
const report = { evidence: 'real-built-dsh-full-installed-studio-plugin', fullStudioPlugin: true, cycles: [], passed: false };
const stdout = process.stdout.write.bind(process.stdout);
// The launcher URL carries an ephemeral token. Retain no native launch output.
process.stdout.write = (_chunk, ...args) => { args.find(value => typeof value === 'function')?.(); return true; };
let running;
const counts = ctx => ({
  listeners: Object.fromEntries(Object.entries(ctx.events._hooks).filter(([, value]) => value.length).map(([key, value]) => [key, value.length])),
  exactRoutes: ctx.webServer.exact.size,
  prefixRoutes: ctx.webServer.prefixes.size,
  studioResources: [...resources.values()].sort(),
});
const settle = async () => { await new Promise(resolve => setTimeout(resolve, 50)); };
try {
  catalog.listen(0, '127.0.0.1');
  await once(catalog, 'listening');
  process.env.AGENTENGINE_SERVER_URL = `http://127.0.0.1:${catalog.address().port}`;
  running = await runProfile({ profile, environment: loadLayeredEnv('dsh', root), patchFiles: [overlay], args: ['--no-open', '--port', '0', '--host', '127.0.0.1'] });
  const ctx = running.ctx;
  await settle();
  const baseline = counts(ctx);
  report.baseline = baseline;
  // Index injection renders for one Peer. DSH's remote-access snapshot subscriber
  // reads `peer.principal`, so collecting without a Peer throws on rc1+; the
  // browser Peer is the owner scope a rendered index page speaks for.
  assert.ok(ctx.connection?.browserPeer, 'lifecycle verification requires the web Connection browser Peer');
  const pagePeer = ctx.connection.browserPeer;
  asyncHook.enable();
  for (let index = 0; index < 20; index++) {
    catalogRead = Promise.withResolvers();
    const fiber = await ctx.plugin(Studio);
    assert.equal(fiber.state, 2, `full Studio cycle ${index} must activate`);
    const bridge = bridgeApi.resolveRuntimeBridge(ctx);
    assert.equal(bridge.diagnostics().closed, false);
    assert.equal(bridge.diagnostics().adapters, 1);
    assert.equal(bridge.diagnostics().executors, 1);
    assert.ok(ctx.webServer.prefixes.has('/agentkit'), 'complete Studio HTTP control-plane must be mounted');
    const boot = ctx.webServer.collectIndexInjections(pagePeer).filter(item => item.kind === 'global' && item.name === '__AGENTKIT_STUDIO__');
    assert.equal(boot.length, 1, 'desktop index collection must receive one Studio bootstrap value');
    assert.equal(boot[0].value.hostCompatibility.baseline.compatible, true);
    assert.equal(boot[0].value.hostCompatibility.contract.compatible, true);
    const timeout = setTimeout(() => catalogRead.reject(new Error('Studio did not start catalog recovery')), 5000);
    try { await catalogRead.promise; } finally { clearTimeout(timeout); }
    assert.equal(activeReads.size, 1, 'one live catalog request must belong to this registry');
    await fiber.dispose(); await fiber.dispose();
    await settle();
    assert.deepEqual(bridge.diagnostics(), { closed: true, adapters: 0, executors: 0, routes: 0, requests: 0 });
    const actual = counts(ctx);
    assert.deepEqual(actual, baseline, `full Studio cycle ${index} leaked owned listeners, routes or timers`);
    assert.equal(activeReads.size, 0, 'unloaded Studio must cancel its outstanding catalog request');
    assert.equal(ctx.webServer.collectIndexInjections(pagePeer).some(item => item.name === '__AGENTKIT_STUDIO__'), false, 'unloaded Studio must not inject stale bootstrap state');
    report.cycles.push({ cycle: index + 1, passed: true, resourcesReturnedToBaseline: true, catalogReadCancelled: true, desktopBootstrapCollectedAndRemoved: true });
  }
  report.passed = true;
  report.observedOwnedAsyncResources = observedResources;
} catch (error) {
  // The evidence file retains the message only; keep the stack in the job log so
  // a host-internal TypeError can be traced to its frame without a rerun.
  console.error(error.stack ?? error);
  report.failure = { code: String(error.code || 'ASSERTION_FAILED'), message: String(error.message).split(/\n/)[0].slice(0, 240) };
  process.exitCode = 1;
} finally {
  asyncHook.disable();
  catalog.close();
  catalog.closeAllConnections();
  await running?.shutdown.shutdown(process.exitCode || 0);
  process.stdout.write = stdout;
}
const output = resolve(process.argv[2] || '.artifacts/refactor/stage-1/studio-plugin-lifecycle.json');
await mkdir(dirname(output), { recursive: true });
await writeFile(output, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report));
