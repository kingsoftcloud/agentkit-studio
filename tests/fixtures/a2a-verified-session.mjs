import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Real Host registries and Session lifecycle. Each verifier supplies its own durability barrier. */
export async function createA2aVerificationSession(source, { preset, seed, approval = false }) {
  const require = createRequire(join(source, 'packages/core/agent-loop/package.json'));
  const load = path => import(pathToFileURL(join(source, 'packages', path, 'lib/index.js')).href);
  const { Context } = await import(pathToFileURL(require.resolve('@deepseek-ai/cordis')).href);
  const { createLiveSession, MemorySessionDataService } = await load('test-support/agent-loop-testkit');
  const ctx = new Context();
  try {
    await ctx.plugin(MemorySessionDataService);
    await ctx.plugin((await load('core/session-store')).default);
    await ctx.plugin((await load('session/session-projection')).default);
    await ctx.plugin((await load('core/agent')).default);
    // These fixtures only read a recorded preset, without composing plugins.
    ctx.provide('loader', {});
    await ctx.plugin((await load('preset/agent-preset-registry')).default);
    if (approval) await ctx.plugin((await load('interaction/user-approval')).default);
    const history = await ctx.sessionData.register({
      key: 'a2aLog', stateVersion: 1, stateSchema: { parse: value => value },
      init: () => [], apply: (state, event) => [...state, event],
    });
    const session = await createLiveSession(ctx, { id: 'session', meta: { agentPreset: preset }, seed });
    return { ctx, session, log: () => history.stateOf(session) };
  } catch (error) {
    await ctx.fiber.dispose();
    throw error;
  }
}
