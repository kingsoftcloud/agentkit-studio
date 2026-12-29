import test from 'node:test';
import assert from 'node:assert/strict';
import { readClientSource } from './helpers/client-source.mjs';
const clientSource = await readClientSource();

test('model save synchronizes the DSH default model namespace', () => {
  assert.match(clientSource, /DSH_DEFAULT_MODEL_SETTINGS_NS\s*=\s*'agent-default-model'/);
  assert.match(clientSource, /settings\.mutate\(\s*DSH_DEFAULT_MODEL_SETTINGS_NS/);
  assert.match(clientSource, /path:\s*\['provider'\]/);
  assert.match(clientSource, /path:\s*\['model'\]/);
});

test('model settings hydrate gateway modality metadata and repair the DSH route', () => {
  assert.match(clientSource, /hydrateModelInputs\s*=\s*async\s*\(profiles,/);
  assert.match(clientSource, /hostRemote\.modelCatalog\(enabled\.id\)/);
  assert.match(clientSource, /input:\s*model\.input/);
  assert.match(clientSource, /dshModel\.applyProfiles\(\{ profiles: persistedProfiles/);
});
