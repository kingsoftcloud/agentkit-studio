import assert from 'node:assert/strict';
import test from 'node:test';
import { applyStudioIdentity } from '../src/host/bootstrap.mjs';

const original = 'You are an AI agent powered by DeepSeek Harness.';

test('Studio changes the default identity and preserves the model template and other prompt content', async () => {
  const persona = 'You are a coding agent powered by the {{model}} model.';
  const prompt = {
    sections: [
      { name: 'harness:identity', text: original },
      { name: 'deployment:persona-prefix', text: persona },
      { name: 'workspace:instructions', text: original },
    ],
    variables: { model: 'custom-model' },
  };
  const result = await applyStudioIdentity(prompt, {}, async () => prompt);
  assert.deepEqual(result.sections.map(s => s.text), [
    'You are an AI agent powered by AgentKit Studio.', persona, original,
  ]);
  assert.equal(result.variables.model, 'custom-model');
});

test('Studio respects an omitted identity and a custom identity', async () => {
  for (const sections of [[], [{ name: 'harness:identity', text: 'You are a research assistant.' }]]) {
    const prompt = { sections };
    const expected = structuredClone(prompt);
    assert.deepEqual(await applyStudioIdentity(prompt, {}, async () => prompt), expected);
  }
});
