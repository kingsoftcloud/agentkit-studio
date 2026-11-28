/** Capability metadata Studio's own DSH runtime adapters publish about a model. */
import { lookupModelCapabilities } from './model-capability-catalog.mjs';
import { reasoningProfileFor } from './model-reasoning.mjs';

export const RUNTIME_FALLBACK_CONTEXT_WINDOW = 128000;

/**
 * DSH reads `resolveModelInfo` for both the selector's reasoning levels and
 * compaction's `context.contextWindow`; an adapter that omits them shows no
 * effort levels and fails every model switch with `no context capacity`.
 * Levels follow Studio's provider table — the same source the settings page
 * uses — so all four runtimes offer identical choices. The models.dev catalog
 * only fills a context window the runtime itself does not disclose: its effort
 * lists are narrower than what the gateways accept (星流 answers all five
 * levels, Codex's App Server speaks the narrow Codex enum).
 */
export function studioRuntimeCapabilities(provider, modelName, advertisedContextWindow) {
  const table = reasoningProfileFor(provider);
  const contextWindow = advertisedContextWindow
    ?? lookupModelCapabilities({ provider, modelName })?.context ?? RUNTIME_FALLBACK_CONTEXT_WINDOW;
  const levels = table.levels;
  return { contextWindow, reasoning: {
    // Same display style as DSH's pi-ai adapter: capitalized level ids.
    efforts: levels.map(level => ({ id: level, name: `${level.charAt(0).toUpperCase()}${level.slice(1)}` })),
    defaultEffort: levels.includes(table.default) ? table.default : levels.at(-1),
  } };
}
