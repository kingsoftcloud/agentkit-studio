import test from 'node:test';
import assert from 'node:assert/strict';
import { ensureStudioTeamRuntime, usesOfficialTeamTools } from '../src/studio-team-runtime.mjs';

const MODULE = '@deepseek-ai/dsh-agent-team';
const TOOL_MODULE = '@deepseek-ai/dsh-tool-agent-team';

function subagentPrerequisites() {
  return {
    async startActivation() {}, async listDescendants() { return []; }, async resolveName() {},
    async sendMessage() {}, interrupt() {},
    getProvider(name) {
      return name === 'spawn' ? {
        name: 'spawn', inheritsParentContext: false, capabilities: { agentPreset: true },
        continuable: true,
      } : undefined;
    },
  };
}

/** Minimal Cordis-shaped context for the ownership decision. */
function fixture({ entries = [] } = {}) {
  const services = Object.create(null);
  services.subagents = subagentPrerequisites();
  const listeners = new Map();
  const mounted = [];
  const effects = [];
  const list = [...entries];
  const ctx = {
    loader: { await: async () => {}, entries: () => list },
    get: name => services[name],
    effect: fn => { const dispose = fn(); effects.push(dispose); return dispose; },
    on: (name, listener) => {
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name).push(listener);
      return () => {};
    },
    plugin: (plugin, config) => {
      const before = services.agentTeams;
      plugin({ get: name => services[name], provide: (name, value) => { services[name] = value; } });
      if (services.agentTeams === undefined && before !== undefined) services.agentTeams = before;
      const record = { config, disposed: false, async dispose() { record.disposed = true; delete services.agentTeams; } };
      mounted.push(record);
      return record;
    },
  };
  const fire = name => { for (const listener of listeners.get(name) || []) listener(); };
  return { ctx, services, mounted, list, fire, effects };
}

const noopLoad = async () => ({ default: sub => { sub.provide('agentTeams', { from: 'fallback' }); } });

test('mounts the Studio fallback with maxTasks only', async () => {
  const { ctx, services, mounted } = fixture();
  await ensureStudioTeamRuntime(ctx, { load: noopLoad });
  assert.equal(mounted.length, 1);
  assert.deepEqual(mounted[0].config, { maxTasks: 256 });
  assert.equal(services.agentTeams?.from, 'fallback');
});

test('loads the real TeamService module without a live provider', async () => {
  const module = await import('@deepseek-ai/dsh-agent-team');
  assert.equal(module.default, module.TeamService);
  assert.equal(typeof module.TeamService, 'function');
});

test('lets an enabled declared entry own the service without mounting a fallback', async () => {
  const { ctx, services, mounted, list } = fixture({ entries: [{ options: { name: MODULE }, disabled: false }] });
  const ready = ensureStudioTeamRuntime(ctx, { load: noopLoad });
  setTimeout(() => { services.agentTeams = { from: 'official' }; }, 10);
  await ready;
  assert.equal(mounted.length, 0);
  assert.equal(services.agentTeams.from, 'official');
  assert.equal(list.length, 1);
});

test('leaves an installed but disabled entry as the owner of the service name', async () => {
  const { ctx, mounted } = fixture({ entries: [{ options: { name: MODULE }, disabled: true }] });
  await ensureStudioTeamRuntime(ctx, { load: noopLoad });
  assert.equal(mounted.length, 0);
});

test('hands the service over when a later official entry is initialized', async () => {
  const { ctx, services, mounted, list, fire } = fixture();
  await ensureStudioTeamRuntime(ctx, { load: noopLoad });
  assert.equal(mounted.length, 1);
  list.push({ options: { name: MODULE }, disabled: false });
  fire('loader/entry-init');
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(mounted[0].disposed, true);
  assert.equal(services.agentTeams, undefined);
});

test('fails runtime readiness when the spawn prerequisite lacks independent presets', async () => {
  const { ctx, services } = fixture();
  const spawn = services.subagents.getProvider('spawn');
  services.subagents.getProvider = () => ({ ...spawn, capabilities: { agentPreset: false } });
  await assert.rejects(ensureStudioTeamRuntime(ctx, { load: noopLoad }), { code: 'TEAM_RUNTIME_UNAVAILABLE' });
});

test('rejects one-shot providers that cannot accept a reserved child ID', async () => {
  const { ctx, services } = fixture();
  const spawn = services.subagents.getProvider('spawn');
  services.subagents.getProvider = () => ({ ...spawn, continuable: undefined, async start() {} });
  await assert.rejects(ensureStudioTeamRuntime(ctx, { load: noopLoad }), { code: 'TEAM_RUNTIME_UNAVAILABLE' });
});

test('treats a declared official tool entry as the owner before plugin manager activation', async () => {
  const { ctx } = fixture({ entries: [{ options: { name: TOOL_MODULE }, disabled: false }] });
  assert.equal(await usesOfficialTeamTools(ctx), true);
});

test('reserves a disabled official tool entry for re-enable', async () => {
  const { ctx } = fixture({ entries: [{ options: { name: TOOL_MODULE }, disabled: true }] });
  assert.equal(await usesOfficialTeamTools(ctx), true);
});

test('reserves official tool ownership from enabled profile metadata before rows activate', async () => {
  const { ctx } = fixture();
  ctx.get = name => name === 'pluginManager' ? {
    async listBundles() {
      return [{ name: MODULE, installed: true, enabled: true,
        rows: [{ rowId: 'tool-agent-team', fiberPhase: 'selected' }] }];
    },
    async listPlugins() { return []; },
  } : undefined;
  assert.equal(await usesOfficialTeamTools(ctx), true);
});

test('recognizes the official tool entry by its composed row id', async () => {
  const { ctx } = fixture();
  ctx.get = name => name === 'pluginManager' ? {
    async listPlugins() { return [{ entryId: 'tool-agent-team', fiberPhase: 'active' }]; },
  } : undefined;
  assert.equal(await usesOfficialTeamTools(ctx), true);
});

// DSH reads the preset inventory inside listPlugins. That inventory can only
// settle once the very admission restoring this Team has finished mounting.
test('Team preset recovery never reads the inventory awaiting its own activation', async () => {
  for (const [entries, bundles, expected] of [
    [[{ options: { name: TOOL_MODULE }, disabled: false }], [], true],
    [[{ options: { name: TOOL_MODULE }, disabled: true }], [], true],
    [[], [{ name: MODULE, installed: true, enabled: true }], true],
    [[], [], false],
  ]) {
    const { ctx, services } = fixture({ entries });
    const activated = Promise.withResolvers();
    const blocked = Promise.withResolvers();
    services.pluginManager = {
      async listBundles() { return bundles; },
      async listPlugins() { blocked.resolve('circular inventory read'); await activated.promise; return []; },
    };
    const recovery = usesOfficialTeamTools(ctx, { composingPreset: true });
    try {
      assert.equal(await Promise.race([recovery, blocked.promise]), expected);
    } finally {
      activated.resolve();
      await recovery;
    }
  }
});

test('an official Loader declaration takes precedence over an unsettled manager', async () => {
  const { ctx, services } = fixture();
  ctx.loader.entries = function* () { yield { options: { name: TOOL_MODULE } }; };
  let reads = 0;
  services.pluginManager = {
    async listBundles() { reads++; return []; },
    async listPlugins() { reads++; return []; },
  };
  assert.equal(await usesOfficialTeamTools(ctx), true);
  assert.equal(reads, 0);
});
