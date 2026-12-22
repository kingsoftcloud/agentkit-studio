import z from '@deepseek-ai/schemastery';
import { piAiEndpoint } from '../../model-endpoint.mjs';

export const name = 'agentkit-model-registry';
export const inject = ['llm', 'loader'];
export const Config = z.object({ disabled: z.dict(z.array(z.string())).default({}).volatile() });

// Keep model definitions in the native provider document, even when all
// models on a route are disabled. Only the live adapter sees the selection.
export function apply(ctx, { disabled }) {
  ctx.inject(['settings'], scope => {
    scope.effect(() => scope.settings.configure({ auto: false }, ctx.fiber));
  });
  ctx.on('internal/config', (fiber, next) => {
    const raw = next();
    if (fiber.entry?.options.id !== 'llm-pi-ai' || !raw?.providers) return raw;
    let providers;
    const paused = disabled.get();
    for (const [route, profile] of Object.entries(raw.providers)) {
      if (!profile?.models?.length) continue;
      // Older Studio bridges persisted the versioned engine URL. Only
      // correct the live pi-ai adapter, keeping the user's file intact.
      const baseURL = route.startsWith('agentkit-studio-') && profile.baseURL
        ? piAiEndpoint(profile.baseURL, profile.api) : profile.baseURL;
      const ids = paused[route];
      const models = ids?.length ? profile.models.filter(model => !ids.includes(model.id)) : profile.models;
      if (models.length === profile.models.length && baseURL === profile.baseURL) continue;
      providers ??= { ...raw.providers };
      if (models.length) providers[route] = { ...profile, baseURL, models };
      else delete providers[route];
    }
    return providers ? { ...raw, providers } : raw;
  }, { global: true });
  ctx.on('loader/volatile-update', async () => {
    // Only this row changes on toggle. Reproject pi-ai's original config
    // through the same path as a cold start without writing it to disk.
    for (const entry of ctx.loader.entries()) {
      if (entry.options.id === 'llm-pi-ai' && entry.fiber?.uid != null)
        await entry.fiber.update(entry.fiber.config, true);
    }
  });
  ctx.provide('studioModelRegistry', { native: ctx.llm });
}
