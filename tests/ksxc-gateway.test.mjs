import test from 'node:test';
import assert from 'node:assert/strict';
import { createKsxcGatewayStatus } from '../src/host/services/ksxc-gateway.mjs';
import { createKsxcVisibility } from '../src/client/dsh/ksxc-visibility.mjs';

const companyConfig = { baseUrl: 'http://mgw.proxy.ksyun.com', code: 'kc' };
const response = status => ({ status, body: null });
const flush = async () => { for (let index = 0; index < 10; index++) await Promise.resolve(); };

test('gateway probing uses an unauthenticated model-catalog HEAD and accepts HTTP auth responses', async () => {
  const calls = [];
  const gateway = createKsxcGatewayStatus({ companyConfig, now: () => 123, fetchImpl: async (url, options) => {
    calls.push({ url: String(url), options });
    return response(401);
  } });
  assert.deepEqual(await gateway.status(), { reachable: true, checkedAt: 123 });
  assert.deepEqual(await gateway.status(), { reachable: true, checkedAt: 123 });
  assert.equal(calls.length, 1, 'the immediate second read uses the cached probe');
  assert.equal(calls[0].url, 'http://mgw.proxy.ksyun.com/cli/models');
  assert.equal(calls[0].options.method, 'HEAD');
  assert.equal(calls[0].options.redirect, 'manual');
  assert.equal(calls[0].options.headers['X-KSC-COMPANY-CODE'], 'kc');
  assert.equal(calls[0].options.headers.Authorization, undefined);
});

test('gateway probing reports network failures and refreshes after the cache expires', async () => {
  let now = 100;
  let calls = 0;
  const gateway = createKsxcGatewayStatus({ companyConfig, now: () => now, cacheMs: 10, fetchImpl: async () => {
    calls++;
    if (calls === 1) throw new Error('connect ETIMEDOUT');
    return response(405);
  } });
  assert.deepEqual(await gateway.status(), { reachable: false, checkedAt: 100 });
  now += 11;
  assert.deepEqual(await gateway.status(), { reachable: true, checkedAt: 111 });
  assert.equal(calls, 2);
});

test('KSXC starts hidden and follows gateway reachability and offline events without stale reveals', async () => {
  let current = { supported: true, gateway: { reachable: false } };
  let poll;
  const statusOptions = [], events = [];
  const window = Object.assign(new EventTarget(), {
    setInterval(callback) { poll = callback; return 1; },
    clearInterval() {},
  });
  const visibility = createKsxcVisibility({ window, CustomEvent,
    hostRemote: { ksxcStatus: async (_signal, options) => { statusOptions.push(options); return current; } } });
  const unsubscribe = visibility.subscribe(() => events.push(visibility.getSnapshot()));
  const dispose = visibility.start();
  assert.equal(visibility.getSnapshot(), false, 'KSXC must not flash before the first result');
  await flush();
  assert.deepEqual(events, []);

  const reachable = { supported: true, gateway: { reachable: true } };
  current = reachable;
  poll(); await flush();
  assert.deepEqual(events, [true]);

  current = { supported: true, gateway: { reachable: false } };
  poll(); await flush();
  assert.deepEqual(events, [true, false]);

  const late = Promise.withResolvers();
  current = late.promise;
  poll();
  window.dispatchEvent(new Event('offline'));
  late.resolve(reachable);
  await flush();
  assert.equal(visibility.getSnapshot(), false);
  const count = statusOptions.length;
  poll(); await flush();
  assert.equal(statusOptions.length, count);

  current = reachable;
  window.dispatchEvent(new Event('online'));
  await flush();
  assert.equal(statusOptions.at(-1).refresh, true);
  assert.ok(statusOptions.every(options => options.gatewayOnly === true));
  window.dispatchEvent(new Event('offline'));
  assert.deepEqual(events, [true, false, true, false]);
  unsubscribe();
  dispose();
  window.dispatchEvent(new Event('online'));
  assert.equal(statusOptions.length, count + 1);
});
