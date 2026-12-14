// Minimal contract fixtures for an unbound expert and two resource bindings.
// These are not distributable content and are excluded from both packages.
function example(id, requirement) {
  const memory = requirement === 'memory-instance';
  return {
    id, kind: 'agent', name: id, version: '1.0.0', categoryId: 'test', description: 'Test description',
    tags: [], examples: ['A', 'B'], deliverable: 'Test output', origin: { type: 'original', license: 'Apache-2.0' },
    runtimes: ['dsh-native', 'harness', 'codex'], recommendedRuntime: 'dsh-native',
    requirements: requirement ? [{ kind: requirement, required: true, label: requirement }] : [],
    spec: { runtime: { type: 'dsh-native' }, description: 'Test description',
      instructions: { system: 'Fixture role', task: 'Fixture method' },
      bindings: { tools: [], mcpServers: [], skills: [], plugins: [], policyTemplate: 'strict' },
      memory: { enabled: memory, recall: { enabled: memory }, write: { mode: 'explicit_only' } } },
  };
}
export const seed = {
  schemaVersion: 1, revision: 'test', categories: [{ id: 'test', name: 'Test' }],
  items: [example('fullstack-engineer'), example('knowledge-assistant', 'knowledge-base'), example('personal-writer', 'memory-instance')],
};
