import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { lookupModelCapabilities, setModelCapabilityCatalog } from '../src/model-capability-catalog.mjs';
import { admitModelCapabilities } from '../src/model-capabilities.mjs';
import { MODEL_CATALOG as BUNDLED_CATALOG } from '../src/model-catalog-data/catalog.mjs';

const gateway = { baseUrl: 'https://studio-gateway.example/v1', provider: 'custom' };
const reseller = { baseUrl: 'https://reseller.example/v1', provider: 'custom' };
const fixture = {
  reseller: {
    api: reseller.baseUrl,
    models: { 'glm-5.3': { context: 64000, toggle: true } },
  },
  zhipuai: {
    models: {
      'glm-4.5': { context: 131072 },
      'glm-4.6': { context: 204800 },
      'glm-5.3': { context: 1000000, output: 131072, efforts: ['low', 'high', 'max'] },
      'glm-5.3-flash': { image: true },
    },
  },
  'moonshotai-cn': {
    models: { 'kimi-k3.1-pro-highspeed': { image: true } },
  },
  deepseek: {
    models: { 'deepseek-v4-flash': { context: 1048576, efforts: ['low', 'high', 'max'] } },
  },
};

before(() => setModelCapabilityCatalog(fixture));
after(() => setModelCapabilityCatalog(BUNDLED_CATALOG));

test('the bundled snapshot contains usable model capability entries', () => {
  const isCapacity = value => Number.isSafeInteger(value) && value > 0;
  const providers = Object.entries(BUNDLED_CATALOG);
  assert.ok(providers.length > 0, 'the bundled catalog is empty');
  for (const [providerId, { models }] of providers) {
    const entries = Object.entries(models);
    assert.ok(entries.length > 0, `${providerId} has no models`);
    for (const [modelId, { context, output, efforts, toggle, image }] of entries) {
      const label = `${providerId}/${modelId}`;
      if (context !== undefined) assert.ok(isCapacity(context), `${label} has an invalid context limit`);
      if (output !== undefined) assert.ok(isCapacity(output), `${label} has an invalid output limit`);
      if (efforts !== undefined) {
        assert.ok(Array.isArray(efforts) && efforts.length > 0
          && efforts.every(effort => typeof effort === 'string' && effort), `${label} has invalid reasoning efforts`);
      }
      if (toggle !== undefined) assert.equal(toggle, true, `${label} has an invalid reasoning toggle`);
      if (image !== undefined) assert.equal(image, true, `${label} has an invalid image capability`);
      assert.ok([context, output, efforts, toggle, image].some(value => value !== undefined),
        `${label} has no capability data`);
    }
  }
});

test('an exact endpoint match wins over the original vendor', () => {
  const hit = lookupModelCapabilities({ ...reseller, modelName: 'glm-5.3' });
  assert.equal(hit.providerId, 'reseller');
  assert.equal(hit.toggle, true);
  assert.equal(hit.context, 64000);
});

test('a private gateway resolves glm against the original vendor, not a reseller', () => {
  const hit = lookupModelCapabilities({ ...gateway, modelName: 'glm-5.3' });
  assert.equal(hit.providerId, 'zhipuai');
  assert.deepEqual(hit.efforts, ['low', 'high', 'max']);
  assert.equal(hit.context, 1000000);
  assert.equal(hit.output, 131072);
  assert.equal(hit.image, false);
});

test('vision-capable models are marked as such', () => {
  assert.equal(lookupModelCapabilities({ ...gateway, modelName: 'glm-5.3-flash' }).image, true);
  assert.equal(lookupModelCapabilities({ ...gateway, modelName: 'kimi-k3.1-pro-highspeed' }).image, true);
});

test('same-family minor versions match the family entry, distinct models do not', () => {
  // deepseek-v4.1-flash is a minor release in the v4 line: it shares the family facts.
  const hit = lookupModelCapabilities({ ...gateway, modelName: 'deepseek-v4.1-flash' });
  assert.equal(hit.providerId, 'deepseek');
  assert.equal(hit.context, 1048576);
  assert.deepEqual(hit.efforts, ['low', 'high', 'max']);
  assert.equal(lookupModelCapabilities({ ...gateway, modelName: 'deepseek-v4.1-flash-1017' }).providerId, 'deepseek');
  // glm-4.5 and glm-4.6 are distinct models, each resolved exactly (not merged).
  assert.equal(lookupModelCapabilities({ ...gateway, modelName: 'glm-4.5' }).context, 131072);
  assert.equal(lookupModelCapabilities({ ...gateway, modelName: 'glm-4.6' }).context, 204800);
  assert.equal(lookupModelCapabilities({ ...gateway, modelName: 'glm-4.7' }), null);
});

test('an unknown model returns null instead of guessing', () => {
  assert.equal(lookupModelCapabilities({ ...gateway, modelName: 'no-such-model-xyz' }), null);
});

test('the catalog fills capacities the gateway does not report', () => {
  const fact = admitModelCapabilities({ ...gateway, modelName: 'glm-5.3' }, null);
  assert.equal(fact.contextWindow, 1000000);
  assert.equal(fact.advertisedContextWindow, 1000000);
  assert.equal(fact.advertisedMaxOutputTokens, 131072);
});

test('vendor-reported capacities still win over the catalog', () => {
  const fact = admitModelCapabilities({ ...gateway, modelName: 'glm-5.3' }, { context_length: 128000, max_output_tokens: 4096 });
  assert.equal(fact.contextWindow, 128000);
  assert.equal(fact.maxOutputTokens, 4096);
});
