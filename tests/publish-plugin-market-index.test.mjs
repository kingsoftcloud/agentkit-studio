import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import test from 'node:test';
import { publishPluginMarketIndex } from '../scripts/publish-plugin-market-index.mjs';

const url = 'https://agentkit.ks3-cn-beijing.ksyuncs.com/studio/plugin-market/index.json';
const etag = '"before-review"';
const previous = '{"format":1,"title":"Studio Plugins","plugins":[]}';
const candidate = Buffer.from(JSON.stringify({
  format: 1, title: 'Studio Plugins', plugins: [{
    name: 'studio-test-plugin', versions: [{ version: '1.0.0', publishTimestamp: 1_700_000_000, source: { type: 'npm' } }],
  }],
}));
const environment = { STUDIO_PLUGIN_MARKET_KS3_ACCESS_KEY: 'test-access', STUDIO_PLUGIN_MARKET_KS3_SECRET_KEY: 'test-secret' };

function publicIndex(body, value = etag) {
  return new Response(body, { headers: { etag: value } });
}

function publisher(responses, options = {}) {
  const requests = [];
  const run = () => publishPluginMarketIndex({ candidate, etag, environment, ...options, now: () => new Date('2026-12-03T00:00:00Z'),
    fetchImpl: async (address, init) => {
      assert.equal(address, url);
      assert.equal(init.redirect, 'error');
      requests.push(init);
      assert.ok(responses.length, 'unexpected KS3 request');
      const response = responses.shift();
      if (response instanceof Error) throw response;
      return response;
    },
  });
  return { run, requests };
}

test('publishes the reviewed bytes once with a signed conditional PUT and verifies the anonymous response', async () => {
  const { run, requests } = publisher([publicIndex(previous), new Response(null), publicIndex(candidate, '"after"')]);
  const result = await run();
  assert.deepEqual(result, { url, status: 'published', plugins: 1, sha256: createHash('sha256').update(candidate).digest('hex') });
  assert.deepEqual(requests.map(request => request.method), ['GET', 'PUT', 'GET']);
  assert.equal(requests[0].headers, undefined);
  assert.equal(requests[2].headers, undefined);
  const put = requests[1];
  assert.deepEqual(put.body, candidate);
  assert.equal(put.headers['If-Match'], etag);
  assert.equal(put.headers['Content-Type'], 'application/json');
  assert.equal(put.headers['Cache-Control'], 'no-cache');
  assert.equal(put.headers['x-kss-acl'], 'public-read');
  const md5 = createHash('md5').update(candidate).digest('base64');
  assert.equal(put.headers['Content-MD5'], md5);
  const message = `PUT\n${md5}\napplication/json\nThu, 03 Dec 2026 00:00:00 GMT\nx-kss-acl:public-read\n/agentkit/studio/plugin-market/index.json`;
  const signature = createHmac('sha1', environment.STUDIO_PLUGIN_MARKET_KS3_SECRET_KEY).update(message).digest('base64');
  assert.equal(put.headers.Authorization, `KSS test-access:${signature}`);
});

test('dry runs and idempotent retries only read the public index', async () => {
  const dryRun = publisher([publicIndex(previous)], { dryRun: true, environment: {} });
  assert.equal((await dryRun.run()).status, 'ready');
  assert.deepEqual(dryRun.requests.map(request => request.method), ['GET']);
  const retry = publisher([publicIndex(candidate, '"after"')], { environment: {} });
  assert.equal((await retry.run()).status, 'already-published');
  assert.deepEqual(retry.requests.map(request => request.method), ['GET']);
});

test('ETag mismatches stop publication before and during a concurrent write', async () => {
  const changed = publicIndex(previous, '"changed"');
  const preflight = publisher([changed]);
  await assert.rejects(preflight.run(), /changed after this candidate was generated/u);
  assert.deepEqual(preflight.requests.map(request => request.method), ['GET']);
  const conflict = publisher([publicIndex(previous), new Response(null, { status: 412 }), publicIndex(previous, '"changed"')]);
  await assert.rejects(conflict.run(), /changed after this candidate was generated/u);
  assert.deepEqual(conflict.requests.map(request => request.method), ['GET', 'PUT', 'GET']);
});

test('an unavailable upload response succeeds only when public bytes match', async () => {
  const uncertain = publisher([publicIndex(previous), new Error('connection closed'), publicIndex(candidate, '"after"')]);
  assert.equal((await uncertain.run()).status, 'verified-after-upload');
  assert.deepEqual(uncertain.requests.map(request => request.method), ['GET', 'PUT', 'GET']);
  const different = publisher([publicIndex(previous), new Response(null), publicIndex(previous)]);
  await assert.rejects(different.run(), /does not match the reviewed candidate/u);
});

test('missing credentials and invalid candidates cannot write KS3', async () => {
  const missing = publisher([publicIndex(previous)], { environment: {} });
  await assert.rejects(missing.run(), /Configure STUDIO_PLUGIN_MARKET_KS3_ACCESS_KEY/u);
  assert.deepEqual(missing.requests.map(request => request.method), ['GET']);
  const invalid = publisher([], { candidate: Buffer.from(previous) });
  await assert.rejects(invalid.run(), /must contain at least one plugin/u);
  const wildcard = publisher([], { etag: '*' });
  await assert.rejects(wildcard.run(), /must contain a single quoted ETag/u);
});
